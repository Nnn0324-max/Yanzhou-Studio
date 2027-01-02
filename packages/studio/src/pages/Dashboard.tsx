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
  Film,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { SkeletonRows } from "../components/primitives";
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

function BookMenu({ bookId, bookTitle, chaptersWritten, isWriting, onWriteNext, nav, t, onOpenChange }: {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly chaptersWritten: number;
  readonly isWriting: boolean;
  readonly onWriteNext: () => void;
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
          className={`inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-[var(--paper)]/80 text-[var(--ink)] backdrop-blur-sm transition-opacity hover:bg-[var(--paper)] disabled:opacity-40 ${
            open ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          }`}
        >
          <MoreVertical size={15} aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="bottom" className="w-48">
          <DropdownMenuItem disabled={isWriting} onClick={onWriteNext}>
            <Zap size={14} />
            <span>{chaptersWritten === 0 ? tr("开始写第 1 章", "Write Ch. 1") : t("dash.writeNext")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => nav.toBook(bookId)}>
            <BookOpen size={14} />
            <span>{tr("创作对话", "Writing chat")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => nav.toBookSettings(bookId)}>
            <Settings size={14} />
            <span>{tr("章节目录", "Chapters")}</span>
          </DropdownMenuItem>
          {nav.toTruth && (
            <DropdownMenuItem onClick={() => nav.toTruth?.(bookId)}>
              <BookOpen size={14} />
              <span>{t("book.truthFiles")}</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => nav.toAnalytics(bookId)}>
            <BarChart2 size={14} />
            <span>{t("dash.stats")}</span>
          </DropdownMenuItem>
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
    status === "active" ? tr("创作中", "Writing") :
    status === "paused" ? t("book.statusPaused") :
    status === "outlining" ? t("book.statusOutlining") :
    status === "completed" ? t("book.statusCompleted") :
    status === "dropped" ? t("book.statusDropped") :
    status;

  const libraryErrorBanner = libraryErrors.length > 0 && (
    <div className="rounded-[20px] bg-[var(--color-status-warning-surface)] px-4 py-3 text-xs text-[var(--color-status-warning-text)]" role="status" data-testid="library-errors">
      <div className="font-medium">
        {tr(
          `有 ${libraryErrors.length} 个作品目录无法读取，其余作品仍可正常打开：`,
          `${libraryErrors.length} book directory(ies) could not be read:`,
        )}
      </div>
      <ul className="mt-1 space-y-0.5">
        {libraryErrors.map((item) => (
          <li key={item.id} className="break-anywhere"><span className="font-mono">{item.id}</span>：{item.error}</li>
        ))}
      </ul>
    </div>
  );

  const WATER_COVERS = [
    "linear-gradient(155deg, rgba(84,174,166,0.40) 0%, rgba(162,210,206,0.24) 52%, rgba(28,108,112,0.20) 100%)",
    "linear-gradient(155deg, rgba(86,144,202,0.38) 0%, rgba(160,194,220,0.24) 55%, rgba(29,92,143,0.24) 100%)",
    "linear-gradient(155deg, rgba(168,162,144,0.36) 0%, rgba(206,204,194,0.24) 55%, rgba(92,108,114,0.20) 100%)",
    "linear-gradient(155deg, rgba(110,138,186,0.38) 0%, rgba(176,192,216,0.24) 52%, rgba(44,72,118,0.22) 100%)",
  ];

  const coverGradientFor = (id: string) => {
    let hash = 0;
    for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) | 0;
    return WATER_COVERS[Math.abs(hash) % WATER_COVERS.length]!;
  };

  if (!allBooks.length && films.length === 0) {
    const starterPrompts = [
      {
        tag: "都市悬疑",
        title: "退潮旧账本",
        brief: "落魄账房在退潮码头捡到明日账本，失踪名单下一页正是自己。",
      },
      {
        tag: "东方玄幻",
        title: "残卷问道",
        brief: "旧书肆学徒修补无名残经，每补一页便有一位失踪剑修重现。",
      },
      {
        tag: "历史权谋",
        title: "盐铁密档",
        brief: "大雪封城前夜，小吏从焚毁盐引中拼出暗账，牵出朝堂旧局。",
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
      <div className="flex min-h-[calc(100vh-80px)] flex-col justify-center py-4">
        {libraryErrorBanner}
        <div className="mx-auto w-full max-w-[680px] space-y-5">
          <div className="yz-paper-island px-9 py-10 text-center">
            <p className="text-xs font-medium tracking-[0.16em] text-[var(--blue)]">
              {tr("砚舟小说工作台", "YANZHOU STUDIO")}
            </p>
            <h1 className="reading-font-serif mt-2 text-[26px] font-bold text-[var(--ink)]">
              {tr("铺开第一张稿纸", "Start Your First Manuscript")}
            </h1>
            <p className="mx-auto mt-2.5 max-w-[390px] text-[13.5px] leading-6 text-[var(--sub)]">
              {tr("写下一段故事立意，四步完成设定与大纲；正文生成中随时可阅读、修改与定稿。", "Begin with a premise—build settings and outline in four steps, then write and edit live.")}
            </p>
            <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => (nav.toBookCreateForm ? nav.toBookCreateForm() : nav.toBookCreate())}
                className="yz-btn yz-btn-primary h-10 px-6 text-[13.5px]"
                data-action="create-book"
              >
                <Plus size={15} aria-hidden="true" />
                {t("nav.newBook")}
              </button>
              <button type="button" onClick={nav.toBookCreate} className="yz-btn yz-btn-secondary h-10 px-5 text-[13.5px]">
                {tr("对话创建", "Create via chat")}
              </button>
            </div>
          </div>

          <div className="space-y-2.5">
            <div className="px-2 text-xs font-medium text-[var(--sub)]">
              {tr("或从一个灵感起点试试", "Or try a starter premise")}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {starterPrompts.map((item) => (
                <button
                  key={item.title}
                  type="button"
                  onClick={() => startWithTemplate(item)}
                  className="yz-island group rounded-[20px] p-4 text-left transition-transform hover:-translate-y-0.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="reading-font-serif text-[14px] font-semibold text-[var(--ink)] group-hover:text-[var(--blue)]">{item.title}</span>
                    <span className="rounded-full bg-[var(--soft)] px-2.5 py-0.5 text-[10px] text-[var(--sub)]">{item.tag}</span>
                  </div>
                  <p className="mt-2 text-[12px] leading-5 text-[var(--sub)]">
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
    <div className="yz-island min-h-[calc(100vh-28px)] p-6 pb-20 sm:p-8 sm:pb-20 space-y-6">
      {libraryErrorBanner}

      {!hasServices && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[20px] bg-[var(--paper)] px-4 py-3 text-xs">
          <span className="text-[var(--ink)]">{tr("还没有配置 AI 模型，配好一个服务商或本机引擎即可开始创作。", "Configure an AI model or local engine to start writing.")}</span>
          <button type="button" onClick={nav.toServices} className="yz-btn yz-btn-secondary h-8 text-xs">
            {tr("去配置", "Configure")}
          </button>
        </div>
      )}

      {activeTaskCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[20px] bg-[var(--tint)] px-4 py-2.5 text-xs text-[var(--blue)]">
          <span className="tabular-nums font-medium">
            {tr(`当前有 ${activeTaskCount} 个后台任务正在运行`, `${activeTaskCount} background task(s) running`)}
          </span>
          <a href="#/creation" className="font-medium hover:underline underline-offset-4">
            {tr("前往创作现场 →", "Open Studio →")}
          </a>
        </div>
      )}

      {/* Bookshelf Header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h1 className="reading-font-serif text-[24px] font-bold text-[var(--ink)]">{tr("书架", "Bookshelf")}</h1>
          <span className="text-xs text-[var(--sub)] tabular-nums">
            {tr(`共 ${filteredBooks.length} 部作品 · 累计 ${statusCounts.totalChapters} 章`, `${filteredBooks.length} works · ${statusCounts.totalChapters} ch`)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center rounded-full bg-[var(--soft)] px-3.5 focus-within:ring-2 focus-within:ring-[var(--blue)]/30">
            <Search size={14} className="shrink-0 text-[var(--sub)]" aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={tr("搜索作品或题材…", "Search works…")}
              aria-label={tr("搜索作品", "Search works")}
              className="yz-cmd-input h-9 w-40 border-0 bg-transparent pl-2 text-xs text-[var(--ink)] outline-none placeholder:text-[var(--sub)] sm:w-48"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={tr("清空搜索", "Clear search")}
                onClick={() => setSearchQuery("")}
                className="inline-flex size-5 items-center justify-center rounded-full text-[var(--sub)] hover:text-[var(--ink)]"
              >
                <X size={12} aria-hidden="true" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => (nav.toBookCreateForm ? nav.toBookCreateForm() : nav.toBookCreate())}
            className="yz-btn yz-btn-primary h-9 px-4 text-xs"
            data-action="create-book"
          >
            <Plus size={14} aria-hidden="true" />
            {t("nav.newBook")}
          </button>
          <button type="button" onClick={nav.toBookCreate} className="yz-btn yz-btn-secondary h-9 px-4 text-xs">
            {tr("对话创建", "Create via chat")}
          </button>
        </div>
      </header>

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
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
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
                  className={`rounded-full px-3.5 py-1 transition-colors ${
                    statusFilter === tab.id
                      ? "bg-[var(--tint)] font-medium text-[var(--blue)]"
                      : "text-[var(--sub)] hover:bg-[var(--soft)] hover:text-[var(--ink)]"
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
            /* 2:3 封面卡片书架：无封面时用水色底 + 竖排宋体书名，原有操作收进卡片右上菜单 */
            <div
              className="grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5"
              role="list"
              aria-label={t("dash.title")}
              data-testid="library-grid"
            >
              {visibleBooks.map((book) => {
                const activeTask = activeTaskByBookId.get(book.id);
                const isWriting = writingBooks.has(book.id) || activeTaskBookIds.has(book.id) || startingBookIds.includes(book.id);
                const readingMem = getBookReadingMemory(book.id);
                const resumeChapter = readingMem?.lastChapterNumber ?? Math.max(1, book.chaptersWritten || 1);
                const openBookTarget = () => {
                  if (nav.toChapter) nav.toChapter(book.id, resumeChapter);
                  else nav.toBook(book.id);
                };
                return (
                  <div
                    key={book.id}
                    role="listitem"
                    className="group relative flex flex-col gap-2.5"
                  >
                    <div className="relative aspect-[2/3] w-full overflow-hidden rounded-[20px] bg-[var(--paper)] shadow-[var(--shadow-card)] transition-shadow duration-200 group-hover:shadow-[0_14px_30px_rgba(16,42,54,0.16)] group-hover:ring-1 group-hover:ring-[var(--blue)]/25">
                      <button
                        type="button"
                        onClick={openBookTarget}
                        className="relative flex h-full w-full items-center justify-center p-5 text-center"
                        style={{ background: coverGradientFor(book.id) }}
                        title={tr(`打开《${book.title}》第 ${resumeChapter} 章`, `Open "${book.title}" Ch. ${resumeChapter}`)}
                      >
                        <span aria-hidden="true" className="pointer-events-none absolute inset-y-4 left-3.5 w-px bg-[var(--ink)]/12" />
                        <span aria-hidden="true" className="pointer-events-none absolute inset-y-6 left-5 w-px bg-[var(--ink)]/06" />

                        <span
                          className="reading-font-serif text-[20px] font-bold tracking-[0.18em] text-[var(--ink)] leading-snug max-h-[76%] overflow-hidden"
                          style={{ writingMode: "vertical-rl", textOrientation: "upright" }}
                        >
                          {book.title}
                        </span>

                        <span className="absolute bottom-3 left-3.5 rounded-full bg-[var(--paper)]/85 px-2.5 py-0.5 text-[10px] font-medium text-[var(--sub)]">
                          {localizeGenre(book.genre, uiLang)}
                        </span>

                        {isWriting && (
                          <span className="absolute top-3 left-3 inline-flex items-center gap-1 rounded-full bg-[var(--paper)]/90 px-2.5 py-0.5 text-[10px] font-medium text-[var(--blue)]">
                            <Loader2 size={10} className="animate-spin" />
                            {tr("创作中", "Writing")}
                          </span>
                        )}
                      </button>

                      <div className="absolute top-2.5 right-2.5 z-10">
                        <BookMenu
                          bookId={book.id}
                          bookTitle={book.title}
                          chaptersWritten={book.chaptersWritten}
                          isWriting={isWriting}
                          onWriteNext={() => {
                            if (book.chaptersWritten === 0 && nav.toChapter) {
                              nav.toChapter(book.id, 1);
                            } else {
                              void handleWriteNext(book.id, book.title);
                            }
                          }}
                          nav={nav}
                          t={t}
                          onOpenChange={(isOpen) => setMenuOpenBookId(isOpen ? book.id : null)}
                        />
                      </div>
                    </div>

                    <div className="px-1 space-y-0.5">
                      <button
                        type="button"
                        onClick={openBookTarget}
                        className="block w-full truncate text-left text-[14px] font-semibold text-[var(--ink)] hover:text-[var(--blue)]"
                      >
                        {book.title}
                      </button>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--sub)] tabular-nums">
                        <span>
                          {book.chaptersWritten > 0 && readingMem?.lastChapterNumber
                            ? tr(`已写 ${book.chaptersWritten} 章 · 上次停在第 ${readingMem.lastChapterNumber} 章`, `${book.chaptersWritten} ch · Ch.${readingMem.lastChapterNumber}`)
                            : book.chaptersWritten > 0
                              ? tr(`已写 ${book.chaptersWritten} 章`, `${book.chaptersWritten} ch`)
                              : readingMem?.lastChapterNumber
                                ? tr(`上次停在第 ${readingMem.lastChapterNumber} 章`, `Continue Ch.${readingMem.lastChapterNumber}`)
                                : tr("准备写第 1 章", "Ready for Ch. 1")}
                        </span>
                        <span>{bookStatusLabel(book.status)}</span>
                      </div>
                      {activeTask && (
                        <div className="pt-1 flex items-center gap-1.5 text-[11px] text-[var(--blue)]">
                          <Loader2 size={11} className="animate-spin shrink-0" />
                          <span className="truncate">{activeTask.phase || activeTask.execution.label}</span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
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
