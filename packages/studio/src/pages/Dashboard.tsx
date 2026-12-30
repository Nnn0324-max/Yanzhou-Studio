import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchJson, useApi, postApi, invalidateApiPaths } from "../hooks/use-api";
import { useNewSSEMessages } from "../hooks/use-sse";
import type { SSEMessage } from "../hooks/use-sse";
import { useServiceStore } from "../store/service";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { useColors } from "../hooks/use-colors";
import { deriveActiveBookIds, shouldRefetchBookCollections } from "../hooks/use-book-activity";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FeedbackFooter } from "../components/FeedbackLink";
import { notify } from "../store/ui-feedback";
import { useTaskCenterStore } from "../store/task-center";
import {
  PAGE_SIZE,
  DASHBOARD_SSE_REFRESH_DEBOUNCE_MS,
  filterBooks,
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

function BookMenu({ bookId, bookTitle, nav, t, onDelete, onOpenChange }: {
  readonly bookId: string;
  readonly bookTitle: string;
  readonly nav: Nav;
  readonly t: TFunction;
  readonly onDelete: () => void;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpenRaw] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenRaw(next);
    onOpenChange?.(next);
  };
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open]);

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    setConfirmDelete(false);
    setOpen(false);
    try {
      await fetchJson(`/books/${bookId}`, { method: "DELETE" });
      invalidateApiPaths(["/api/v1/books", `/api/v1/books/${bookId}`]);
      notify({ kind: "success", title: `作品《${bookTitle}》已删除`, detail: "作品目录已从作品库移除。" });
      onDelete();
    } catch (error) {
      notify({ kind: "error", title: "删除作品失败", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="p-3 rounded-xl text-muted-foreground hover:text-primary hover:bg-primary/10 hover:scale-105 active:scale-95 transition-all cursor-pointer"
      >
        <MoreVertical size={18} />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1 w-44 bg-card border border-border rounded-xl shadow-lg shadow-primary/5 py-1 z-50 fade-in">
          <button
            onClick={() => { setOpen(false); nav.toBookSettings(bookId); }}
            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-foreground hover:bg-secondary/50 transition-colors cursor-pointer"
          >
            <Settings size={14} className="text-muted-foreground" />
            {t("book.settings")}
          </button>
          <a
            href={`/api/v1/books/${bookId}/export?format=txt`}
            download
            onClick={() => setOpen(false)}
            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-sm text-foreground hover:bg-secondary/50 transition-colors cursor-pointer"
          >
            <Download size={14} className="text-muted-foreground" />
            {t("book.export")}
          </a>
          <div className="border-t border-border/50 my-1" />
          <button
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
        onConfirm={handleDelete}
        onCancel={() => setConfirmDelete(false)}
      />
    </div>
  );
}

export function Dashboard({ nav, sse, theme, t }: { nav: Nav; sse: { messages: ReadonlyArray<SSEMessage> }; theme: Theme; t: TFunction }) {
  const c = useColors(theme);
  const [menuOpenBookId, setMenuOpenBookId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [startingBookIds, setStartingBookIds] = useState<ReadonlyArray<string>>([]);
  const { data, loading, error, refetch } = useApi<{ books: ReadonlyArray<DashboardBookSummary>; errors?: ReadonlyArray<LibraryLoadError> }>("/books");
  const writingBooks = useMemo(() => deriveActiveBookIds(sse.messages), [sse.messages]);
  const taskCenterTasks = useTaskCenterStore((s) => s.tasks);
  const activeTaskBookIds = useMemo(() => deriveActiveTaskBookIds(taskCenterTasks), [taskCenterTasks]);
  const refreshTimerRef = useRef<number | null>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const serviceStoreServices = useServiceStore((s) => s.services);
  const fetchServices = useServiceStore((s) => s.fetchServices);
  useEffect(() => { void fetchServices(); }, [fetchServices]);
  const hasServices = serviceStoreServices.some((s) => s.connected);

  const logEvents = useMemo(() => sse.messages.filter((m) => m.event === "log").slice(-8), [sse.messages]);
  const progressEvent = useMemo(() => sse.messages.filter((m) => m.event === "llm:progress").slice(-1)[0], [sse.messages]);

  const scheduleRefetch = useCallback(() => {
    if (refreshTimerRef.current !== null) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      void refetch({ force: true, background: true });
    }, DASHBOARD_SSE_REFRESH_DEBOUNCE_MS);
  }, [refetch]);

  useEffect(() => () => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  // 游标消费全部新 SSE 事件，同一批里多个完成/日志事件不会漏掉，刷新合并为一次。
  useNewSSEMessages(sse.messages, (recent) => {
    if (shouldRefetchBookCollections(recent)) scheduleRefetch();
  });

  const allBooks = data?.books ?? [];
  const libraryErrors = data?.errors ?? [];
  const filteredBooks = useMemo(() => filterBooks(allBooks, searchQuery), [allBooks, searchQuery]);
  const visibleBooks = filteredBooks.slice(0, visibleCount);
  const remainingBooks = Math.max(0, filteredBooks.length - visibleBooks.length);

  useEffect(() => {
    setVisibleCount(PAGE_SIZE);
  }, [searchQuery, allBooks.length]);

  useEffect(() => {
    if (remainingBooks <= 0) return undefined;
    const sentinel = loadMoreRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisibleCount((current) => nextVisibleBookCount(current, filteredBooks.length));
      }
    }, { rootMargin: "200px" });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [remainingBooks, filteredBooks.length]);

  const handleWriteNext = async (bookId: string, title: string) => {
    if (startingBookIds.includes(bookId) || writingBooks.has(bookId) || activeTaskBookIds.has(bookId)) return;
    setStartingBookIds((current) => [...current, bookId]);
    try {
      await postApi(`/books/${bookId}/write-next`);
      notify({
        kind: "info",
        title: `《${title}》已开始写下一章`,
        detail: "任务在后台继续执行，可进入「创作现场」查看实时产物。",
        action: { label: "进入创作现场", href: "#/creation" },
      });
      void useTaskCenterStore.getState().refresh();
    } catch (e) {
      notify({ kind: "error", title: "写下一章失败", detail: e instanceof Error ? e.message : "Write failed" });
    } finally {
      setStartingBookIds((current) => current.filter((id) => id !== bookId));
    }
  };

  if (loading && !data) return (
    <div className="flex flex-col items-center justify-center py-32 space-y-4">
      <div className="w-8 h-8 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
      <span className="text-sm text-muted-foreground animate-pulse">Gathering manuscripts...</span>
    </div>
  );

  if (error && !data) return (
    <div className="flex flex-col items-center justify-center py-20 bg-destructive/5 border border-destructive/20 rounded-2xl">
      <AlertCircle className="text-destructive mb-4" size={32} />
      <h2 className="text-lg font-semibold text-destructive">Failed to load library</h2>
      <p className="text-sm text-muted-foreground mt-1">{error}</p>
      <button
        type="button"
        onClick={() => void refetch({ force: true })}
        className="mt-4 rounded-lg border border-border/60 bg-card px-4 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
      >
        重试
      </button>
    </div>
  );

  if (!allBooks.length) {
    return (
      <div className="flex flex-col fade-in">
        {libraryErrors.length > 0 && (
          <div className="mb-6 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-800">
            有 {libraryErrors.length} 个作品目录无法读取（{libraryErrors.map((item) => item.id).join("、")}），其余作品不受影响。
          </div>
        )}
        <div className="flex flex-col items-center justify-center min-h-[60vh] text-center">
          <div className="w-20 h-20 rounded-full bg-primary/5 flex items-center justify-center mb-8">
            <BookOpen size={40} className="text-primary/20" />
          </div>
          <h2 className="font-serif text-3xl italic text-foreground/80 mb-3">{t("dash.noBooks")}</h2>
          <p className="text-sm text-muted-foreground max-w-xs leading-relaxed mb-10">
            {t("dash.createFirst")}
          </p>
          <button
            onClick={nav.toBookCreate}
            className="group flex items-center gap-2 px-8 py-3.5 rounded-xl text-sm font-bold bg-primary text-primary-foreground hover:scale-105 active:scale-95 transition-all shadow-lg shadow-primary/20"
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
    <div className="space-y-8">
      {!hasServices && (
        <div className="rounded-lg border border-border/60 bg-card px-5 py-4 flex items-center justify-between gap-4">
          <div>
            <div className="text-sm font-medium">还没有配置 AI 模型</div>
            <div className="text-xs text-muted-foreground mt-0.5">配好一个服务商才能开始创作</div>
          </div>
          <button
            onClick={nav.toServices}
            className="px-4 py-2 text-xs rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors shrink-0"
          >
            去配置
          </button>
        </div>
      )}

      {libraryErrors.length > 0 && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs leading-relaxed text-amber-800" role="status" data-testid="library-errors">
          <div className="flex items-start gap-2">
            <AlertCircle size={14} className="mt-0.5 shrink-0" />
            <div>
              <div className="font-medium">有 {libraryErrors.length} 个作品目录无法读取，其余作品仍可正常打开：</div>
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
          <h1 className="font-serif text-4xl mb-2">{t("dash.title")}</h1>
          <p className="text-sm text-muted-foreground">{t("dash.subtitle")}</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/60" />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="搜索书名或类型…"
              aria-label="搜索作品"
              className="w-48 rounded-lg border border-border/60 bg-card py-2 pl-8 pr-7 text-sm outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/10"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setSearchQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <button
            onClick={nav.toBookCreate}
            className="group flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-primary text-primary-foreground hover:scale-105 active:scale-95 transition-all shadow-lg shadow-primary/20"
          >
            <Plus size={16} />
            {t("nav.newBook")}
          </button>
        </div>
      </div>

      {filteredBooks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          没有匹配“{searchQuery}”的作品。
          <button type="button" onClick={() => setSearchQuery("")} className="ml-2 text-primary hover:underline">清空搜索</button>
        </div>
      ) : (
        <div className="grid gap-6" data-testid="library-grid">
          {visibleBooks.map((book) => {
            const isWriting = writingBooks.has(book.id) || activeTaskBookIds.has(book.id) || startingBookIds.includes(book.id);
            return (
              <div
                key={book.id}
                className={`paper-sheet group relative rounded-2xl fade-in ${menuOpenBookId === book.id ? "z-50" : ""}`}
                style={{ contentVisibility: "auto", containIntrinsicSize: "160px" }}
              >
                <div className="p-8 flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-3 mb-3">
                      <div className="p-2 rounded-lg bg-primary/5 text-primary">
                        <BookOpen size={20} />
                      </div>
                      <button
                        onClick={() => nav.toBook(book.id)}
                        className="font-serif text-2xl hover:text-primary transition-all text-left truncate block font-medium hover:underline underline-offset-4 decoration-primary/30"
                      >
                        {book.title}
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-y-2 gap-x-4 text-[13px] text-muted-foreground font-medium">
                      <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-secondary/50">
                        <span className="uppercase tracking-wider">{book.genre}</span>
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
                        <span className="px-1.5 py-0.5 rounded border border-primary/20 text-primary text-[10px] font-bold">EN</span>
                      )}
                      {book.fanficMode && (
                        <span className="flex items-center gap-1 text-purple-500">
                          <Zap size={12} />
                          <span className="italic">{book.fanficMode}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0 ml-6">
                    {isWriting && (
                      <a
                        href="#/creation"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs font-medium text-primary hover:bg-primary/15 transition-colors"
                      >
                        <Activity size={14} /> 查看创作现场
                      </a>
                    )}
                    <button
                      onClick={() => void handleWriteNext(book.id, book.title)}
                      disabled={isWriting}
                      className={`flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-bold transition-all shadow-sm ${
                        isWriting
                          ? "bg-primary/20 text-primary cursor-wait animate-pulse"
                          : "bg-secondary text-foreground hover:bg-primary hover:text-primary-foreground hover:shadow-lg hover:shadow-primary/20 hover:scale-105 active:scale-95"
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
                      onClick={() => nav.toAnalytics(book.id)}
                      className="p-3 rounded-xl bg-secondary text-muted-foreground hover:text-primary hover:bg-primary/10 hover:border-primary/30 hover:shadow-md hover:scale-105 active:scale-95 transition-all border border-border/50 shadow-sm"
                      title={t("dash.stats")}
                    >
                      <BarChart2 size={18} />
                    </button>
                    <BookMenu
                      bookId={book.id}
                      bookTitle={book.title}
                      nav={nav}
                      t={t}
                      onDelete={() => void refetch({ force: true })}
                      onOpenChange={(isOpen) => setMenuOpenBookId(isOpen ? book.id : null)}
                    />
                  </div>
                </div>

                {/* Enhanced progress indicator */}
                {isWriting && (
                  <div className="absolute bottom-0 left-0 right-0 h-1 bg-secondary overflow-hidden">
                    <div className="h-full bg-primary w-1/3 animate-[progress_2s_ease-in-out_infinite]" />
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
            加载更多（剩余 {remainingBooks} 本）
          </button>
          <span className="text-xs text-muted-foreground/70">已显示 {visibleBooks.length} / {filteredBooks.length} 本</span>
        </div>
      )}

      {/* Modern writing progress panel */}
      {writingBooks.size > 0 && logEvents.length > 0 && (
        <div className="glass-panel rounded-2xl p-8 border-primary/20 bg-primary/[0.02] shadow-2xl shadow-primary/5 fade-in">
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-lg bg-primary text-primary-foreground shadow-lg shadow-primary/20">
                <Flame size={18} className="animate-pulse" />
              </div>
              <div>
                <h3 className="text-sm font-bold uppercase tracking-widest text-primary"> Manuscript Foundry</h3>
                <p className="text-xs text-muted-foreground mt-0.5">Real-time LLM generation tracking</p>
              </div>
            </div>
            {progressEvent && (
              <div className="flex items-center gap-4 text-xs font-bold text-primary px-4 py-2 rounded-full bg-primary/10 border border-primary/20">
                <div className="flex items-center gap-2">
                  <Clock size={12} />
                  <span>{Math.round(((progressEvent.data as { elapsedMs?: number })?.elapsedMs ?? 0) / 1000)}s</span>
                </div>
                <div className="w-px h-3 bg-primary/20" />
                <div className="flex items-center gap-2">
                  <Zap size={12} />
                  <span>{((progressEvent.data as { totalChars?: number })?.totalChars ?? 0).toLocaleString()} Chars</span>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 font-mono text-xs bg-black/5 dark:bg-black/20 p-6 rounded-xl border border-border/50 max-h-[200px] overflow-y-auto scrollbar-thin">
            {logEvents.map((msg, i) => {
              const d = msg.data as { tag?: string; module?: string; message?: string };
              return (
                <div key={i} className="flex gap-3 leading-relaxed">
                  <span className="text-primary/60 font-bold shrink-0">[{d.tag ?? d.module}]</span>
                  <span className="text-muted-foreground">{d.message}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <FeedbackFooter />

      <style>{`
        @keyframes progress {
          0% { transform: translateX(-100%); }
          100% { transform: translateX(300%); }
        }
      `}</style>
    </div>
  );
}
