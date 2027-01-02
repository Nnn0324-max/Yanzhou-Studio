import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deleteApi, postApi, useApi } from "../hooks/use-api";
import { useSSE, useSSELifecycleEvents, useSSESubscription } from "../hooks/use-sse";
import type { SSEMessage } from "../hooks/use-sse";
import { useServiceStore } from "../store/service";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { tr } from "../lib/app-language";
import { deriveActiveBookIds, shouldRefetchBookCollections } from "../hooks/use-book-activity";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FeedbackFooter } from "../components/FeedbackLink";
import { notify } from "../store/ui-feedback";
import { useTaskCenterStore } from "../store/task-center";
import { getBookReadingMemory } from "../lib/reading-memory";
import {
  PAGE_SIZE,
  DASHBOARD_SSE_REFRESH_DEBOUNCE_MS,
  filterBooks,
  localizeGenre,
  nextVisibleBookCount,
  deriveActiveTaskBookIds,
  type DashboardBookSummary,
  type LibraryLoadError,
} from "./dashboard-state";
import {
  Plus,
  BookOpen,
  BarChart2,
  Zap,
  Clock,
  AlertCircle,
  MoreVertical,
  Flame,
  Trash2,
  Settings,
  Download,
  Search,
  X,
  Activity,
  Film,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { PageHeader, StatusBadge, SkeletonRows, type StatusTone } from "../components/primitives";
import { Loader2 } from "lucide-react";

interface Nav {
  toBook: (id: string) => void;
  toBookSettings: (id: string) => void;
  toAnalytics: (id: string) => void;
  toBookCreate: () => void;
  toServices: () => void;
  toBookCreateForm?: () => void;
  toTruth?: (id: string) => void;
  toChapter?: (bookId: string, chapterNumber: number) => void;
}

function BookMenu({ bookId, bookTitle, nav, t, onOpenChange }: {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly nav: Nav;
  readonly t: TFunction;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpenRaw] = useState(false);
  const setOpen = useCallback((next: boolean) => {
    setOpenRaw(next);
    onOpenChange?.(next);
  }, [onOpenChange]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);

  const handleDelete = async () => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setConfirmDelete(false);
    setOpen(false);
    try {
      await deleteApi(`/books/${encodeURIComponent(bookId)}`);
      notify({
        kind: "success",
        title: tr(`作品《${bookTitle}》已删除`, `Book "${bookTitle}" deleted`),
        detail: tr("作品目录已从作品库移除。", "The book directory was removed from your library."),
      });
    } catch (error) {
      notify({
        kind: "error",
        title: tr("删除作品失败", "Failed to delete book"),
        detail: error instanceof Error ? error.message : String(error),
      });
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          disabled={deleting}
          aria-label={tr(`更多操作：${bookTitle}`, `More actions for ${bookTitle}`)}
          title={tr(`更多操作：${bookTitle}`, `More actions for ${bookTitle}`)}
          data-no-press
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-50"
        >
          <MoreVertical size={15} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="bottom" className="w-44">
          <DropdownMenuItem onClick={() => nav.toBookSettings(bookId)}>
            <Settings size={14} />
            <span>{t("book.settings")}</span>
          </DropdownMenuItem>
          {nav.toTruth && (
            <DropdownMenuItem onClick={() => nav.toTruth?.(bookId)}>
              <BookOpen size={14} />
              <span>{t("book.truthFiles")}</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            render={<a href={`/api/v1/books/${encodeURIComponent(bookId)}/export?format=txt`} download />}
          >
            <Download size={14} />
            <span>{t("book.export")} TXT</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmDelete(true)}>
            <Trash2 size={14} />
            <span>{t("book.deleteBook")}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ConfirmDialog
        open={confirmDelete}
        title={t("book.deleteBook")}
        message={`${t("book.confirmDelete")}\n\n"${bookTitle}"`}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onConfirm={() => void handleDelete()}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}

/** 局部订阅实时日志/进度流，仅在书架激活且有后台写作时挂载。 */
function FoundryLiveLog({ active }: { readonly active: boolean }) {
  const sse = useSSE("/api/v1/events", { enabled: active });
  const logEvents = useMemo(
    () => sse.messages.filter((m) => m.event === "log").slice(-8),
    [sse.messages],
  );
  const progressEvent = useMemo(
    () => sse.messages.filter((m) => m.event === "llm:progress").slice(-1)[0],
    [sse.messages],
  );

  if (logEvents.length === 0) return null;

  const progressData = (progressEvent?.data ?? null) as { elapsedMs?: number; totalChars?: number } | null;

  return (
    <section className="mt-4 overflow-hidden rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] px-3 py-2 text-xs">
        <span className="font-medium text-foreground">{tr("实时创作日志", "Live generation log")}</span>
        {progressData && (
          <div className="flex items-center gap-3 tabular-nums text-muted-foreground">
            <span>{Math.round((progressData.elapsedMs ?? 0) / 1000)}s</span>
            <span>{(progressData.totalChars ?? 0).toLocaleString()} {tr("字", "Chars")}</span>
          </div>
        )}
      </div>
      <div className="max-h-44 overflow-y-auto bg-well px-3 py-2 font-mono text-xs leading-5">
        {logEvents.map((msg) => {
          const d = (msg.data ?? {}) as { tag?: string; module?: string; message?: string };
          return (
            <div key={msg.seq} className="flex gap-2.5">
              <span className="shrink-0 text-ink-accent">[{d.tag ?? d.module ?? "log"}]</span>
              <span className="min-w-0 break-anywhere text-muted-foreground">{d.message ?? ""}</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function Dashboard({
  nav,
  t,
  active = true,
}: {
  nav: Nav;
  sse?: { messages: ReadonlyArray<SSEMessage> };
  theme: Theme;
  t: TFunction;
  active?: boolean;
}) {
  const uiLang: "zh" | "en" = t("dash.title") === "Books" ? "en" : "zh";
  const [menuOpenBookId, setMenuOpenBookId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "completed" | "paused">("all");
  const [workTab, setWorkTab] = useState<"books" | "films">("books");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [startingBookIds, setStartingBookIds] = useState<ReadonlyArray<string>>([]);
  const startingBookIdsRef = useRef<Set<string>>(new Set());
  const dirtyWhileHiddenRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  const { data, loading, error, refetch } = useApi<{ books: ReadonlyArray<DashboardBookSummary>; errors?: ReadonlyArray<LibraryLoadError> }>("/books");
  const { data: filmsData } = useApi<{ films: ReadonlyArray<{ projectId: string; title: string }> }>("/interactive-films");
  const lifecycle = useSSELifecycleEvents("/api/v1/events", true);
  const writingBooks = useMemo(() => deriveActiveBookIds(lifecycle.messages), [lifecycle.messages]);
  const taskCenterTasks = useTaskCenterStore((s) => s.tasks);
  const activeTaskBookIds = useMemo(() => deriveActiveTaskBookIds(taskCenterTasks), [taskCenterTasks]);
  const activeTaskCount = useMemo(
    () => taskCenterTasks.filter((task) => task.execution.status === "running" || task.execution.status === "processing").length,
    [taskCenterTasks],
  );
  const refreshTimerRef = useRef<number | null>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const serviceStoreServices = useServiceStore((s) => s.services);
  const fetchServices = useServiceStore((s) => s.fetchServices);

  useEffect(() => {
    if (active) void fetchServices();
  }, [active, fetchServices]);

  const hasServices = serviceStoreServices.some((s) => s.connected);

  const scheduleRefetch = useCallback(() => {
    if (!activeRef.current) {
      dirtyWhileHiddenRef.current = true;
      return;
    }
    if (refreshTimerRef.current !== null) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      if (!activeRef.current) {
        dirtyWhileHiddenRef.current = true;
        return;
      }
      void refetch({ force: true, background: true });
    }, DASHBOARD_SSE_REFRESH_DEBOUNCE_MS);
  }, [refetch]);

  useEffect(() => {
    if (active && dirtyWhileHiddenRef.current) {
      dirtyWhileHiddenRef.current = false;
      void refetch({ force: true, background: true });
    }
  }, [active, refetch]);

  useEffect(() => () => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  const handleLifecycleEvent = useCallback((recent: SSEMessage) => {
    if (shouldRefetchBookCollections(recent)) scheduleRefetch();
  }, [scheduleRefetch]);

  useSSESubscription(handleLifecycleEvent, { lifecycleOnly: true });

  const allBooks = data?.books ?? [];
  const films = filmsData?.films ?? [];
  const libraryErrors = data?.errors ?? [];
  const statusCounts = useMemo(() => {
    let activeCount = 0;
    let completedCount = 0;
    let pausedCount = 0;
    let totalChapters = 0;
    for (const book of allBooks) {
      totalChapters += book.chaptersWritten ?? 0;
      if (book.status === "completed") completedCount += 1;
      else if (book.status === "paused" || book.status === "dropped") pausedCount += 1;
      else activeCount += 1;
    }
    return { all: allBooks.length, active: activeCount, completed: completedCount, paused: pausedCount, totalChapters };
  }, [allBooks]);
  const activeTaskByBookId = useMemo(() => {
    const map = new Map<string, (typeof taskCenterTasks)[number]>();
    for (const task of taskCenterTasks) {
      if ((task.execution.status === "running" || task.execution.status === "processing") && task.bookId) {
        if (!map.has(task.bookId)) map.set(task.bookId, task);
      }
    }
    return map;
  }, [taskCenterTasks]);
  const filteredBooks = useMemo(() => {
    const searched = filterBooks(allBooks, searchQuery);
    if (statusFilter === "all") return searched;
    return searched.filter((book) => {
      if (statusFilter === "completed") return book.status === "completed";
      if (statusFilter === "paused") return book.status === "paused" || book.status === "dropped";
      return book.status !== "completed" && book.status !== "paused" && book.status !== "dropped";
    });
  }, [allBooks, searchQuery, statusFilter]);
  const visibleBooks = filteredBooks.slice(0, visibleCount);
  const remainingBooks = Math.max(0, filteredBooks.length - visibleBooks.length);

  // 仅在搜索词或筛选变化时重置分页数量，避免新增/删除书籍时折叠用户已展开的列表。
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, statusFilter]);

  useEffect(() => {
    if (!active || remainingBooks <= 0) return undefined;
    const sentinel = loadMoreRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisibleCount((current) => nextVisibleBookCount(current, filteredBooks.length));
      }
    }, { rootMargin: "200px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [active, remainingBooks, filteredBooks.length]);

  const handleWriteNext = async (bookId: string, title: string) => {
    if (startingBookIdsRef.current.has(bookId) || writingBooks.has(bookId) || activeTaskBookIds.has(bookId)) return;
    startingBookIdsRef.current.add(bookId);
    setStartingBookIds([...startingBookIdsRef.current]);
    try {
      await postApi(`/books/${encodeURIComponent(bookId)}/write-next`);
      notify({
        kind: "info",
        title: tr(`《${title}》已开始写下一章`, `Started writing next chapter for "${title}"`),
        detail: tr(
          "任务在后台继续执行，可进入「创作现场」查看实时产物。",
          "Task continues in the background. Open Creation Studio to inspect live output.",
        ),
        action: { label: tr("进入创作现场", "Open Studio"), href: "#/creation" },
      });
      void useTaskCenterStore.getState().refresh();
    } catch (e) {
      notify({
        kind: "error",
        title: tr("写下一章失败", "Failed to write next chapter"),
        detail: e instanceof Error ? e.message : "Write failed",
      });
    } finally {
      startingBookIdsRef.current.delete(bookId);
      setStartingBookIds([...startingBookIdsRef.current]);
    }
  };

  if (loading && !data) {
    return (
      <div className="space-y-4 pt-2" role="status">
        <span className="sr-only">{tr("正在加载作品库…", "Gathering manuscripts…")}</span>
        <div className="h-8 w-56 rounded-md bg-well" />
        <SkeletonRows count={5} />
      </div>
    );
  }

  if (error && !data) return (
    <div role="alert" className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-status-danger-surface)] px-5 py-5 text-danger-text">
      <h2 className="text-[15px] font-semibold">{tr("加载作品库失败", "Failed to load library")}</h2>
      <p className="mt-1 text-xs break-anywhere">{error}</p>
      <button
        type="button"
        onClick={() => void refetch({ force: true })}
        className="yz-btn yz-btn-outline mt-3"
      >
        {tr("重试", "Retry")}
      </button>
    </div>
  );

  const bookStatusLabel = (status: string): string =>
    status === "active" ? t("book.statusActive") :
    status === "paused" ? t("book.statusPaused") :
    status === "outlining" ? t("book.statusOutlining") :
    status === "completed" ? t("book.statusCompleted") :
    status === "dropped" ? t("book.statusDropped") :
    status;

  const bookStatusTone = (status: string): StatusTone =>
    status === "active" ? "success" :
    status === "paused" ? "warning" :
    status === "completed" ? "info" :
    "neutral";

  const libraryErrorBanner = libraryErrors.length > 0 && (
    <div className="yz-notice yz-notice-warning" role="status" data-testid="library-errors">
      <div className="font-medium">
        {tr(
          `有 ${libraryErrors.length} 个作品目录无法读取，其余作品仍可正常打开：`,
          `${libraryErrors.length} book directory(ies) could not be read. Other books still open normally:`,
        )}
      </div>
      <ul className="mt-1 space-y-0.5">
        {libraryErrors.map((item) => (
          <li key={item.id} className="break-anywhere"><span className="font-mono">{item.id}</span>：{item.error}</li>
        ))}
      </ul>
    </div>
  );

  const overviewStrip = (allBooks.length > 0 || films.length > 0) && (
    <div
      className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-[4px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-2 text-xs text-muted-foreground"
      data-testid="library-overview"
    >
      <span>
        {tr("全部作品", "Works")}{" "}
        <strong className="font-semibold tabular-nums text-foreground">{allBooks.length}</strong>
      </span>
      <span aria-hidden="true" className="text-[var(--color-border-default)]">·</span>
      <span>
        {tr("连载创作中", "Active")}{" "}
        <strong className="font-semibold tabular-nums text-foreground">{statusCounts.active}</strong>
      </span>
      <span aria-hidden="true" className="text-[var(--color-border-default)]">·</span>
      <span>
        {tr("累计章节", "Chapters")}{" "}
        <strong className="font-semibold tabular-nums text-foreground">{statusCounts.totalChapters.toLocaleString()}</strong>
      </span>
      {films.length > 0 && (
        <>
          <span aria-hidden="true" className="text-[var(--color-border-default)]">·</span>
          <span>
            {tr("互动影游", "Interactive Films")}{" "}
            <strong className="font-semibold tabular-nums text-foreground">{films.length}</strong>
          </span>
        </>
      )}
    </div>
  );

  if (!allBooks.length && films.length === 0) {
    const starterPrompts = [
      {
        tag: "都市悬疑",
        title: "退潮旧账本",
        brief: "近未来雾港城，落魄账房在退潮码头捡到一本标注明日日期的蓝皮账本，里面写着明天失踪者的名字，下一页正是他自己。",
      },
      {
        tag: "东方玄幻",
        title: "残卷问道",
        brief: "边城旧书肆学徒修补一卷无名残经时，发现每补完一页，城中就有一位早已失踪的剑修重现人间。",
      },
      {
        tag: "历史权谋",
        title: "盐铁密档",
        brief: "大雪封城前夜，一名微末度支小吏在焚毁的盐引灰烬中拼出半张军粮暗账，牵出朝堂三派二十年旧局。",
      },
    ];
    const startWithTemplate = (item: (typeof starterPrompts)[number]) => {
      try {
        window.localStorage.setItem(
          "yanzhou:book-wizard-draft.v1",
          JSON.stringify({
            version: 1,
            step: 1,
            brief: item.brief,
            title: "",
            titleSuggestions: [],
            genreTags: [item.tag],
            customGenre: "",
            platform: "tomato",
            targetChapters: "200",
            chapterWordCount: "3000",
            fanficEnabled: false,
            fanficCanonText: "",
            settings: {
              protagonist: { value: "", locked: false, visible: true },
              supporting: { value: "", locked: false, visible: true },
              worldRules: { value: "", locked: false, visible: true },
              coreConflict: { value: "", locked: false, visible: true },
            },
            volumeOutline: "",
            chapterIntents: [
              { id: "ch-1", title: "第一章", intent: "" },
              { id: "ch-2", title: "第二章", intent: "" },
              { id: "ch-3", title: "第三章", intent: "" },
            ],
            createdBookId: null,
            failedStep: null,
            lastError: null,
            updatedAt: Date.now(),
          }),
        );
      } catch {
        // ignore storage errors
      }
      if (nav.toBookCreateForm) nav.toBookCreateForm();
      else nav.toBookCreate();
    };

    return (
      <div className="flex min-h-[calc(100vh-148px)] flex-col justify-center py-6">
        {libraryErrorBanner}
        <div className="mx-auto w-full max-w-[660px] space-y-6">
          <div className="paper-sheet px-8 py-9 text-center">
            <p className="text-xs font-medium tracking-wider text-ink-accent">
              {tr("砚舟小说工作台", "YANZHOU WRITING STUDIO")}
            </p>
            <h1 className="mt-2 text-[22px] font-semibold text-foreground">
              {tr("铺开第一张稿纸", "Start Your First Manuscript")}
            </h1>
            <p className="mx-auto mt-2 max-w-[460px] text-[13px] leading-6 text-muted-foreground">
              {tr("只需写下一段故事立意，四步完成设定与大纲；生成正文的同时可随时阅读、微调与定稿。", "Begin with a short premise—build settings and outline in four clear steps, then draft and edit live.")}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
              <button
                type="button"
                onClick={() => (nav.toBookCreateForm ? nav.toBookCreateForm() : nav.toBookCreate())}
                className="yz-btn yz-btn-primary h-9 px-5"
                data-action="create-book"
              >
                <Plus size={15} aria-hidden="true" />
                {t("nav.newBook")}
              </button>
              <button type="button" onClick={nav.toBookCreate} className="yz-btn yz-btn-outline h-9 px-4">
                {tr("对话共创", "Create via chat")}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="px-1 text-xs font-medium text-muted-foreground">
              {tr("或从一个灵感起点试试：", "Or try a quick premise starter:")}
            </div>
            <div className="grid gap-2.5 sm:grid-cols-3">
              {starterPrompts.map((item) => (
                <button
                  key={item.title}
                  type="button"
                  onClick={() => startWithTemplate(item)}
                  className="group rounded-[4px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] p-3.5 text-left transition-colors hover:border-[var(--color-border-focus)] hover:bg-selected/35"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground group-hover:text-ink-accent">{item.title}</span>
                    <span className="rounded-[4px] bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">{item.tag}</span>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[11px] leading-5 text-muted-foreground">
                    {item.brief}
                  </p>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {libraryErrorBanner}

      {!hasServices && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2 text-xs">
          <span className="text-foreground">{tr("还没有配置 AI 模型，配好一个服务商才能开始创作", "No AI model configured yet. Configure a provider to start writing.")}</span>
          <button type="button" onClick={nav.toServices} className="yz-btn yz-btn-secondary h-7 text-xs">
            {tr("去配置", "Configure")}
          </button>
        </div>
      )}

      {activeTaskCount > 0 && (
        <div className="yz-notice yz-notice-info flex flex-wrap items-center justify-between gap-2">
          <span className="tabular-nums">
            {tr(`当前有 ${activeTaskCount} 个后台任务正在运行`, `${activeTaskCount} background task(s) currently running`)}
          </span>
          <a href="#/creation" className="font-medium text-ink-accent hover:underline underline-offset-4">
            {tr("前往创作现场", "Open Creation Studio")}
          </a>
        </div>
      )}

      <PageHeader
        title={t("dash.title")}
        count={tr(`共 ${filteredBooks.length} 部作品`, `${filteredBooks.length} books`)}
        actions={
          <>
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <input
                type="search"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={tr("搜索作品名或题材…", "Search title or genre…")}
                aria-label={tr("搜索作品", "Search books")}
                className="yz-input h-8 w-44 pl-8 pr-7 sm:w-52"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label={tr("清空搜索", "Clear search")}
                  title={tr("清空搜索", "Clear search")}
                  onClick={() => setSearchQuery("")}
                  className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => (nav.toBookCreateForm ? nav.toBookCreateForm() : nav.toBookCreate())}
              className="yz-btn yz-btn-primary h-8"
              data-action="create-book"
            >
              <Plus size={15} aria-hidden="true" />
              {t("nav.newBook")}
            </button>
            <button type="button" onClick={nav.toBookCreate} className="yz-btn yz-btn-outline h-8">
              {tr("对话创建", "Chat")}
            </button>
          </>
        }
      />

      {overviewStrip}

      {films.length > 0 && (
        <div className="flex items-center gap-1 border-b border-[var(--color-border-subtle)] pb-2 text-xs" role="tablist" aria-label={tr("作品类型", "Work type")}>
          <button
            type="button"
            role="tab"
            aria-selected={workTab === "books"}
            onClick={() => setWorkTab("books")}
            className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
              workTab === "books"
                ? "bg-selected text-accent-foreground"
                : "text-muted-foreground hover:bg-secondary hover:text-foreground"
            }`}
          >
            {tr("小说作品", "Books")}
            <span className="ml-1.5 tabular-nums opacity-75">{allBooks.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workTab === "films"}
            onClick={() => setWorkTab("films")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium transition-colors ${
              workTab === "films"
                ? "bg-selected text-accent-foreground"
                : "text-muted-foreground hover:bg-secondary hover:text-foreground"
            }`}
          >
            <Film size={13} aria-hidden="true" />
            {tr("互动影游", "Interactive Films")}
            <span className="ml-0.5 tabular-nums opacity-75">{films.length}</span>
          </button>
        </div>
      )}

      {workTab === "films" && films.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-testid="films-grid">
          {films.map((film) => (
            <button
              key={film.projectId}
              type="button"
              onClick={() => {
                window.location.hash = `#/studio/film/${encodeURIComponent(film.projectId)}`;
              }}
              className="group flex flex-col items-start gap-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] p-4 text-left shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--color-border-default)] hover:bg-secondary/40"
            >
              <div className="flex w-full items-center gap-2">
                <Film size={16} className="shrink-0 text-ink-accent" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-foreground group-hover:text-ink-accent">
                  {film.title}
                </span>
              </div>
              <span className="text-xs text-muted-foreground">{tr("打开互动影游工作台 →", "Open film studio →")}</span>
            </button>
          ))}
        </div>
      ) : (
        <>
          {allBooks.length > 1 && (
            <div className="flex flex-wrap items-center gap-1 border-b border-[var(--color-border-subtle)] pb-2 text-xs">
              {(
                [
                  { id: "all", label: tr("全部", "All"), count: statusCounts.all },
                  { id: "active", label: tr("创作中", "Active"), count: statusCounts.active },
                  { id: "completed", label: tr("已完结", "Completed"), count: statusCounts.completed },
                  { id: "paused", label: tr("暂停", "Paused"), count: statusCounts.paused },
                ] as const
              ).filter((tab) => tab.id === "all" || tab.count > 0).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  aria-pressed={statusFilter === tab.id}
                  className={`rounded-md px-2.5 py-1 transition-colors ${
                    statusFilter === tab.id
                      ? "bg-selected font-medium text-accent-foreground"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  }`}
                >
                  {tab.label}
                  <span className="ml-1 tabular-nums opacity-75">{tab.count}</span>
                </button>
              ))}
            </div>
          )}

          {filteredBooks.length === 0 ? (
            <div className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-8 text-xs text-muted-foreground">
              <span>
                {searchQuery
                  ? tr(`没有匹配“${searchQuery}”的作品。`, `No books match "${searchQuery}".`)
                  : tr("当前筛选条件下暂无作品。", "No books match the current filter.")}
              </span>
              <button
                type="button"
                onClick={() => { setSearchQuery(""); setStatusFilter("all"); }}
                className="ml-3 text-ink-accent hover:underline"
              >
                {tr("查看全部作品", "Show all")}
              </button>
            </div>
          ) : (
            <div className="overflow-hidden rounded-[4px] border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] shadow-[var(--shadow-sm)]" data-testid="library-grid">
              <div
                aria-hidden="true"
                className="grid grid-cols-[minmax(0,1fr)_56px_88px_192px] items-center border-b border-[var(--color-border-default)] bg-rail/60 text-xs font-medium text-muted-foreground lg:grid-cols-[minmax(0,1fr)_112px_64px_96px_192px]"
              >
                <span className="px-4 py-2.5 text-left">{tr("作品名", "Title")}</span>
                <span className="hidden px-3 py-2.5 text-left lg:block">{tr("题材", "Genre")}</span>
                <span className="px-2 py-2.5 text-right">{t("dash.chapters")}</span>
                <span className="px-2 py-2.5 text-left">{t("book.status")}</span>
                <span className="px-3 py-2.5 text-right">{t("book.curate")}</span>
              </div>
              <div role="list" aria-label={t("dash.title")}>
                {visibleBooks.map((book) => {
                  const activeTask = activeTaskByBookId.get(book.id);
                  const isWriting = writingBooks.has(book.id) || activeTaskBookIds.has(book.id) || startingBookIds.includes(book.id);
                  const readingMem = getBookReadingMemory(book.id);
                  const resumeChapter = readingMem?.lastChapterNumber ?? (book.chaptersWritten > 0 ? book.chaptersWritten : null);
                  return (
                    <div
                      key={book.id}
                      role="listitem"
                      className="border-b border-[var(--color-border-subtle)] last:border-b-0 transition-colors hover:bg-[var(--color-action-secondary)]/35"
                    >
                      <div className="grid grid-cols-[minmax(0,1fr)_56px_88px_192px] items-center lg:grid-cols-[minmax(0,1fr)_112px_64px_96px_192px]">
                        <div className="min-w-0 px-4 py-3.5">
                          <div className="flex min-w-0 items-center gap-2">
                            <button
                              type="button"
                              onClick={() => nav.toBook(book.id)}
                              title={book.title}
                              className="min-w-0 max-w-full truncate text-left text-[15px] font-semibold text-foreground transition-colors hover:text-ink-accent"
                            >
                              {book.title}
                            </button>
                            {book.language === "en" && (
                              <span className="shrink-0 rounded-[4px] border border-[var(--color-border-default)] px-1 text-xs text-muted-foreground">EN</span>
                            )}
                            {book.fanficMode && (
                              <span className="shrink-0 rounded-[4px] bg-selected px-1.5 text-xs text-accent-foreground">{book.fanficMode}</span>
                            )}
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                            <span className="lg:hidden">{localizeGenre(book.genre, uiLang)}</span>
                            {resumeChapter && nav.toChapter && (
                              <button
                                type="button"
                                onClick={() => nav.toChapter?.(book.id, resumeChapter)}
                                className="rounded-[4px] bg-selected px-1.5 py-0.5 font-medium text-ink-accent hover:underline underline-offset-2"
                              >
                                {tr(`继续第 ${resumeChapter} 章`, `Continue Ch.${resumeChapter}`)}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => nav.toBookSettings(book.id)}
                              className="rounded-[4px] bg-secondary/60 px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                            >
                              {tr("章节目录", "Chapters")}
                            </button>
                            {nav.toTruth && (
                              <button
                                type="button"
                                onClick={() => nav.toTruth?.(book.id)}
                                className="rounded-[4px] bg-secondary/60 px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                              >
                                {tr("设定文件", "Lore")}
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="hidden min-w-0 px-3 py-3.5 text-xs text-muted-foreground lg:block">
                          <span className="block truncate" title={localizeGenre(book.genre, uiLang)}>{localizeGenre(book.genre, uiLang)}</span>
                        </div>
                        <div className="px-2 py-3.5 text-right text-xs tabular-nums text-foreground">{book.chaptersWritten}</div>
                        <div className="px-2 py-3.5">
                          <StatusBadge tone={bookStatusTone(book.status)}>{bookStatusLabel(book.status)}</StatusBadge>
                        </div>
                        <div className="px-3 py-3">
                          <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                            {isWriting ? (
                              <button type="button" disabled className="yz-btn yz-btn-secondary h-7 cursor-wait px-2 text-xs" data-no-press>
                                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                                {t("dash.writing")}
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  if (book.chaptersWritten === 0 && nav.toChapter) {
                                    nav.toChapter(book.id, 1);
                                  } else {
                                    void handleWriteNext(book.id, book.title);
                                  }
                                }}
                                disabled={isWriting}
                                className="yz-btn yz-btn-secondary h-7 px-2.5 text-xs"
                                data-action="book-write-next"
                              >
                                <Zap size={12} aria-hidden="true" />
                                {book.chaptersWritten === 0 ? tr("开始写第 1 章", "Write Ch. 1") : t("dash.writeNext")}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => nav.toAnalytics(book.id)}
                              title={t("dash.stats")}
                              aria-label={t("dash.stats")}
                              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[4px] px-2 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                            >
                              <BarChart2 size={13} aria-hidden="true" />
                              <span className="hidden xl:inline">{tr("统计", "Stats")}</span>
                            </button>
                            <BookMenu
                              bookId={book.id}
                              bookTitle={book.title}
                              nav={nav}
                              t={t}
                              onOpenChange={(isOpen) => setMenuOpenBookId(isOpen ? book.id : null)}
                            />
                          </div>
                        </div>
                      </div>
                      {isWriting && (
                        <div className="mx-4 mb-3 flex items-center justify-between gap-2 border-l-2 border-[var(--color-action-primary)] bg-rail/60 px-2.5 py-1 text-xs text-muted-foreground">
                          <span className="flex min-w-0 items-center gap-1.5 truncate">
                            <Activity size={12} className="shrink-0 text-ink-accent" aria-hidden="true" />
                            <span className="truncate">
                              {activeTask
                                ? `${activeTask.execution.label} · ${activeTask.phase ?? activeTask.execution.phase ?? tr("正在执行", "Running")}`
                                : tr("后台任务正在生成正文…", "Background task generating content…")}
                            </span>
                          </span>
                          <a href="#/creation" className="shrink-0 font-medium text-ink-accent hover:underline underline-offset-2">
                            {tr("查看创作现场 →", "Open Studio →")}
                          </a>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {remainingBooks > 0 && (
            <div ref={loadMoreRef} className="flex flex-wrap items-center justify-center gap-3 py-2">
              <button
                type="button"
                onClick={() => setVisibleCount((current) => nextVisibleBookCount(current, filteredBooks.length))}
                className="yz-btn yz-btn-outline"
              >
                {tr(`加载更多（剩余 ${remainingBooks} 本）`, `Load more (${remainingBooks} remaining)`)}
              </button>
              <span className="text-xs tabular-nums text-muted-foreground">
                {tr(`已显示 ${visibleBooks.length} / ${filteredBooks.length} 本`, `Showing ${visibleBooks.length} / ${filteredBooks.length}`)}
              </span>
            </div>
          )}
        </>
      )}

      {active && (writingBooks.size > 0 || activeTaskBookIds.size > 0) && (
        <FoundryLiveLog active={active} />
      )}
    </div>
  );
}
