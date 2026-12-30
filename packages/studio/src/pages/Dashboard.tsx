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
} from "lucide-react";

interface Nav {
  toBook: (id: string) => void;
  toBookSettings: (id: string) => void;
  toAnalytics: (id: string) => void;
  toBookCreate: () => void;
  toServices: () => void;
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
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open, setOpen]);

  const handleDelete = async () => {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setConfirmDelete(false);
    setOpen(false);
    try {
      // deleteApi 自动清理缓存并广播 /api/v1/books 失效，避免二次手动 refetch。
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
    <div ref={menuRef} className="relative">
      <button
        type="button"
        disabled={deleting}
        aria-label={tr(`更多操作：${bookTitle}`, `More actions for ${bookTitle}`)}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="p-2.5 sm:p-3 rounded-xl text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors cursor-pointer disabled:opacity-50"
      >
        <MoreVertical size={18} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 w-44 bg-card border border-border rounded-xl shadow-lg shadow-primary/5 py-1 z-50 fade-in">
          <button
            type="button"
            onClick={() => { setOpen(false); nav.toBookSettings(bookId); }}
            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-foreground hover:bg-secondary/50 transition-colors cursor-pointer"
          >
            <Settings size={14} className="text-muted-foreground" />
            {t("book.settings")}
          </button>
          <a
            href={`/api/v1/books/${encodeURIComponent(bookId)}/export?format=txt`}
            download
            onClick={() => setOpen(false)}
            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-foreground hover:bg-secondary/50 transition-colors cursor-pointer"
          >
            <Download size={14} className="text-muted-foreground" />
            {t("book.export")}
          </a>
          <div className="border-t border-border/50 my-1" />
          <button
            type="button"
            onClick={() => { setOpen(false); setConfirmDelete(true); }}
            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-destructive hover:bg-destructive/10 transition-colors cursor-pointer"
          >
            <Trash2 size={14} />
            {t("book.deleteBook")}
          </button>
        </div>
      )}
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
    </div>
  );
}

/** 局部订阅实时日志/进度流，仅在书架激活且有后台写作时挂载，避免整页重渲染。 */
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
    <div className="glass-panel rounded-2xl p-6 md:p-8 border-primary/20 bg-primary/[0.02] shadow-2xl shadow-primary/5 fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-primary text-primary-foreground shadow-lg shadow-primary/20">
            <Flame size={18} className="animate-pulse" />
          </div>
          <div>
            <h3 className="text-sm font-bold uppercase tracking-widest text-primary">
              {tr("实时创作工坊", "Manuscript Foundry")}
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {tr("实时追踪后台生成日志", "Real-time LLM generation tracking")}
            </p>
          </div>
        </div>
        {progressData && (
          <div className="flex items-center gap-4 text-xs font-bold text-primary px-4 py-2 rounded-full bg-primary/10 border border-primary/20">
            <div className="flex items-center gap-2">
              <Clock size={12} />
              <span>{Math.round((progressData.elapsedMs ?? 0) / 1000)}s</span>
            </div>
            <div className="w-px h-3 bg-primary/20" />
            <div className="flex items-center gap-2">
              <Zap size={12} />
              <span>{(progressData.totalChars ?? 0).toLocaleString()} {tr("字", "Chars")}</span>
            </div>
          </div>
        )}
      </div>

      <div className="space-y-2 font-mono text-xs bg-black/5 dark:bg-black/25 p-5 rounded-xl border border-border/50 max-h-[200px] overflow-y-auto">
        {logEvents.map((msg) => {
          const d = (msg.data ?? {}) as { tag?: string; module?: string; message?: string };
          return (
            <div key={msg.seq} className="flex gap-3 leading-relaxed">
              <span className="text-primary/70 font-bold shrink-0">[{d.tag ?? d.module ?? "log"}]</span>
              <span className="text-muted-foreground break-words min-w-0">{d.message ?? ""}</span>
            </div>
          );
        })}
      </div>
    </div>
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
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [startingBookIds, setStartingBookIds] = useState<ReadonlyArray<string>>([]);
  const startingBookIdsRef = useRef<Set<string>>(new Set());
  const dirtyWhileHiddenRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  const { data, loading, error, refetch } = useApi<{ books: ReadonlyArray<DashboardBookSummary>; errors?: ReadonlyArray<LibraryLoadError> }>("/books");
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
  const libraryErrors = data?.errors ?? [];
  const filteredBooks = useMemo(() => filterBooks(allBooks, searchQuery), [allBooks, searchQuery]);
  const visibleBooks = filteredBooks.slice(0, visibleCount);
  const remainingBooks = Math.max(0, filteredBooks.length - visibleBooks.length);

  // 仅在搜索词变化时重置分页数量，避免新增/删除书籍时折叠用户已展开的列表。
  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery]);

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

  if (loading && !data) return (
    <div className="flex flex-col items-center justify-center py-32 space-y-4">
      <div className="w-8 h-8 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
      <span className="text-sm text-muted-foreground animate-pulse">{tr("正在加载作品库…", "Gathering manuscripts…")}</span>
    </div>
  );

  if (error && !data) return (
    <div className="flex flex-col items-center justify-center py-20 bg-destructive/5 border border-destructive/20 rounded-2xl px-6 text-center">
      <AlertCircle className="text-destructive mb-4" size={32} />
      <h2 className="text-lg font-semibold text-destructive">{tr("加载作品库失败", "Failed to load library")}</h2>
      <p className="text-sm text-muted-foreground mt-1 break-words">{error}</p>
      <button
        type="button"
        onClick={() => void refetch({ force: true })}
        className="mt-4 rounded-lg border border-border/60 bg-card px-4 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
      >
        {tr("重试", "Retry")}
      </button>
    </div>
  );

  if (!allBooks.length) {
    return (
      <div className="flex flex-col fade-in">
        {libraryErrors.length > 0 && (
          <div className="mb-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
            {tr(
              `有 ${libraryErrors.length} 个作品目录无法读取（${libraryErrors.map((item) => item.id).join("、")}），其余作品不受影响。`,
              `${libraryErrors.length} book directory(ies) could not be read (${libraryErrors.map((item) => item.id).join(", ")}). Other books are unaffected.`,
            )}
          </div>
        )}
        <div className="flex flex-col items-center justify-center min-h-[60vh] text-center">
          <div className="w-20 h-20 rounded-full bg-primary/5 flex items-center justify-center mb-8">
            <BookOpen size={40} className="text-primary/25" />
          </div>
          <h2 className="font-serif text-3xl italic text-foreground/80 mb-3">{t("dash.noBooks")}</h2>
          <p className="text-sm text-muted-foreground max-w-xs leading-relaxed mb-10">
            {t("dash.createFirst")}
          </p>
          <button
            type="button"
            onClick={nav.toBookCreate}
            className="group flex items-center gap-2 px-8 py-3.5 rounded-xl text-sm font-bold bg-primary text-primary-foreground hover:scale-105 transition-transform shadow-lg shadow-primary/20"
          >
            <Plus size={18} />
            {t("nav.newBook")}
          </button>
        </div>
        <FeedbackFooter />
      </div>
    );
  }

  return (
    <div className="space-y-7">
      {!hasServices && (
        <div className="rounded-lg border border-border/60 bg-card px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium">{tr("还没有配置 AI 模型", "No AI model configured yet")}</div>
            <div className="text-xs text-muted-foreground mt-0.5">{tr("配好一个服务商才能开始创作", "Configure a provider to start writing")}</div>
          </div>
          <button
            type="button"
            onClick={nav.toServices}
            className="px-4 py-2 text-xs rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors shrink-0"
          >
            {tr("去配置", "Configure")}
          </button>
        </div>
      )}

      {activeTaskCount > 0 && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-medium text-primary">
            <Activity size={15} className="animate-pulse shrink-0" />
            <span>
              {tr(
                `当前有 ${activeTaskCount} 个后台任务正在运行`,
                `${activeTaskCount} background task(s) currently running`,
              )}
            </span>
          </div>
          <a
            href="#/creation"
            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-card px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 transition-colors"
          >
            {tr("前往创作现场", "Open Creation Studio")}
          </a>
        </div>
      )}

      {libraryErrors.length > 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-800 dark:text-amber-200" role="status" data-testid="library-errors">
          <div className="flex items-start gap-2">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <div>
              <div className="font-medium">
                {tr(
                  `有 ${libraryErrors.length} 个作品目录无法读取，其余作品仍可正常打开：`,
                  `${libraryErrors.length} book directory(ies) could not be read. Other books still open normally:`,
                )}
              </div>
              <ul className="mt-1 space-y-0.5">
                {libraryErrors.map((item) => (
                  <li key={item.id}><span className="font-mono">{item.id}</span>：{item.error}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border/40 pb-6">
        <div>
          <h1 className="font-serif text-3xl lg:text-4xl mb-2">{t("dash.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("dash.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/60" />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={tr("搜索书名或类型…", "Search title or genre…")}
              aria-label={tr("搜索作品", "Search books")}
              className="w-44 sm:w-48 rounded-lg border border-border/60 bg-card py-2 pl-8 pr-7 text-sm outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/10"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label={tr("清空搜索", "Clear search")}
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={nav.toBookCreate}
            className="group flex items-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl text-sm font-bold bg-primary text-primary-foreground hover:opacity-95 transition-opacity shadow-lg shadow-primary/20 whitespace-nowrap"
          >
            <Plus size={16} />
            {t("nav.newBook")}
          </button>
        </div>
      </div>

      {filteredBooks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          {tr(`没有匹配“${searchQuery}”的作品。`, `No books match "${searchQuery}".`)}
          <button type="button" onClick={() => setSearchQuery("")} className="ml-2 text-primary hover:underline">
            {tr("清空搜索", "Clear search")}
          </button>
        </div>
      ) : (
        <div className="grid gap-5" data-testid="library-grid">
          {visibleBooks.map((book) => {
            const isWriting = writingBooks.has(book.id) || activeTaskBookIds.has(book.id) || startingBookIds.includes(book.id);
            const isMenuOpen = menuOpenBookId === book.id;
            const genreLabel = localizeGenre(book.genre, uiLang);
            return (
              <div
                key={book.id}
                className={`paper-sheet group relative rounded-2xl fade-in ${isMenuOpen ? "z-50" : ""}`}
                // 菜单展开时禁用 contentVisibility，防止下拉菜单被 contain:paint 裁切。
                style={isMenuOpen ? undefined : { contentVisibility: "auto", containIntrinsicSize: "152px" }}
              >
                <div className="p-5 md:p-7 flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-3 mb-2.5">
                      <div className="p-2 rounded-lg bg-primary/5 text-primary shrink-0">
                        <BookOpen size={19} />
                      </div>
                      <button
                        type="button"
                        onClick={() => nav.toBook(book.id)}
                        className="font-serif text-xl md:text-2xl hover:text-primary transition-colors text-left truncate block font-medium hover:underline underline-offset-4 decoration-primary/30 min-w-0"
                      >
                        {book.title}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-y-2 gap-x-3.5 text-[13px] text-muted-foreground font-medium">
                      <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-secondary/60 text-foreground/80">
                        <span className={uiLang === "en" ? "uppercase tracking-wider" : ""}>{genreLabel}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Clock size={14} />
                        <span>{book.chaptersWritten} {t("dash.chapters")}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <div className={`w-2 h-2 rounded-full ${
                          book.status === "active" ? "bg-emerald-500" :
                          book.status === "paused" ? "bg-amber-500" :
                          "bg-muted-foreground"
                        }`} />
                        <span>{
                          book.status === "active" ? t("book.statusActive") :
                          book.status === "paused" ? t("book.statusPaused") :
                          book.status === "outlining" ? t("book.statusOutlining") :
                          book.status === "completed" ? t("book.statusCompleted") :
                          book.status === "dropped" ? t("book.statusDropped") :
                          book.status
                        }</span>
                      </div>
                      {book.language === "en" && (
                        <span className="px-1.5 py-0.5 rounded border border-primary/25 text-primary text-[10px] font-bold">EN</span>
                      )}
                      {book.fanficMode && (
                        <span className="flex items-center gap-1 text-purple-600 dark:text-purple-400">
                          <Zap size={12} />
                          <span className="italic">{book.fanficMode}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-2.5 shrink-0">
                    {isWriting && (
                      <a
                        href="#/creation"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-medium text-primary hover:bg-primary/15 transition-colors whitespace-nowrap"
                      >
                        <Activity size={14} />
                        {tr("查看创作现场", "View Studio")}
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleWriteNext(book.id, book.title)}
                      disabled={isWriting}
                      className={`flex items-center gap-2 px-4 md:px-5 py-2.5 rounded-xl text-sm font-bold transition-colors shadow-sm whitespace-nowrap ${
                        isWriting
                          ? "bg-primary/15 text-primary cursor-wait"
                          : "bg-secondary text-foreground hover:bg-primary hover:text-primary-foreground hover:shadow-lg hover:shadow-primary/20"
                      }`}
                    >
                      {isWriting ? (
                        <>
                          <div className="w-4 h-4 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
                          {t("dash.writing")}
                        </>
                      ) : (
                        <>
                          <Zap size={16} />
                          {t("dash.writeNext")}
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => nav.toAnalytics(book.id)}
                      className="p-2.5 sm:p-3 rounded-xl bg-secondary text-muted-foreground hover:text-primary hover:bg-primary/10 border border-border/50 shadow-sm transition-colors"
                      title={t("dash.stats")}
                      aria-label={t("dash.stats")}
                    >
                      <BarChart2 size={18} />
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

                {isWriting && (
                  <div className="absolute bottom-0 left-0 right-0 h-1 bg-secondary overflow-hidden rounded-b-2xl">
                    <div className="h-full bg-primary w-1/3 animate-progress-bar" />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {remainingBooks > 0 && (
        <div ref={loadMoreRef} className="flex flex-col items-center gap-2 py-4">
          <button
            type="button"
            onClick={() => setVisibleCount((current) => nextVisibleBookCount(current, filteredBooks.length))}
            className="rounded-lg border border-border/60 bg-card px-5 py-2 text-sm font-medium hover:bg-secondary/60 transition-colors"
          >
            {tr(`加载更多（剩余 ${remainingBooks} 本）`, `Load more (${remainingBooks} remaining)`)}
          </button>
          <span className="text-xs text-muted-foreground/70">
            {tr(`已显示 ${visibleBooks.length} / ${filteredBooks.length} 本`, `Showing ${visibleBooks.length} / ${filteredBooks.length}`)}
          </span>
        </div>
      )}

      {active && (writingBooks.size > 0 || activeTaskBookIds.size > 0) && (
        <FoundryLiveLog active={active} />
      )}

      <FeedbackFooter />
    </div>
  );
}
