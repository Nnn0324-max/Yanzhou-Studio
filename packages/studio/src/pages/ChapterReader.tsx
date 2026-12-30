import { useEffect, useRef, useState } from "react";
import { fetchJson, useApi, postApi } from "../hooks/use-api";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { useColors } from "../hooks/use-colors";
import { ChapterWorkspacePanel } from "../components/ChapterWorkspacePanel";
import { notify } from "../store/ui-feedback";
import {
  ChevronLeft,
  Check,
  X,
  List,
  RotateCcw,
  BookOpen,
  CheckCircle2,
  XCircle,
  Hash,
  Type,
  Clock,
  Pencil,
  Save,
  Eye,
} from "lucide-react";

interface ChapterData {
  readonly chapterNumber: number;
  readonly filename: string;
  readonly content: string;
}

interface Nav {
  toBook: (id: string) => void;
  toDashboard: () => void;
}

const DRAFT_DEBOUNCE_MS = 600;

export function ChapterReader({ bookId, chapterNumber, nav, theme, t }: {
  bookId: string;
  chapterNumber: number;
  nav: Nav;
  theme: Theme;
  t: TFunction;
}) {
  const c = useColors(theme);
  const { data, loading, error, refetch } = useApi<ChapterData>(
    `/books/${bookId}/chapters/${chapterNumber}`,
  );
  const [editing, setEditing] = useState(false);
  const [editContent, setEditContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);
  const desktop = document.documentElement.dataset.desktop === "true";
  const draftUrl = `/desktop/drafts/${encodeURIComponent(bookId)}/${chapterNumber}`;
  const [draftStatus, setDraftStatus] = useState("");

  // 草稿保存采用“按序队列 + 修订号”：
  // - 切章/卸载/保存前都会立即冲刷待写内容，不再丢弃 600ms 防抖窗口内的最后输入；
  // - 写回原文（撤销修改）会作为一个有序的 DELETE 操作入队，而不是直接跳过，
  //   避免旧草稿在之后被优先恢复；
  // - 正式保存期间继续接受输入；只有保存期间没有新输入时才退出编辑态，
  //   否则保留更新后的草稿，绝不丢失保存期间键入的字符。
  const draftQueueRef = useRef<Promise<void>>(Promise.resolve());
  const timerRef = useRef<number | null>(null);
  const editContentRef = useRef("");
  const originalContentRef = useRef("");
  const lastQueuedContentRef = useRef<string | null>(null);
  const revisionRef = useRef(0);
  const editingRef = useRef(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const draftStatusRef = useRef("");
  const editSessionRef = useRef(0);

  useEffect(() => {
    originalContentRef.current = data?.content ?? "";
  }, [data?.content]);

  const setDraftStatusSafe = (message: string) => {
    draftStatusRef.current = message;
    if (mountedRef.current) setDraftStatus(message);
  };

  const enqueueDraftOp = (content: string): Promise<void> => {
    if (!desktop) return Promise.resolve();
    if (lastQueuedContentRef.current === content) return draftQueueRef.current;
    lastQueuedContentRef.current = content;
    const original = originalContentRef.current;
    const session = editSessionRef.current;
    draftQueueRef.current = draftQueueRef.current.catch(() => undefined).then(async () => {
      try {
        if (content === original) {
          await fetchJson(draftUrl, { method: "DELETE" });
          if (mountedRef.current && editSessionRef.current === session && editingRef.current) {
            setDraftStatusSafe(content === editContentRef.current ? "已恢复为原文，草稿已清除" : "草稿已自动保存");
          }
        } else {
          await fetchJson(draftUrl, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content }) });
          if (mountedRef.current && editSessionRef.current === session && editingRef.current) {
            setDraftStatusSafe(content === editContentRef.current ? "草稿已自动保存" : "草稿已自动保存");
          }
        }
      } catch {
        // 允许后续重试：失败的内容不视为已入队。
        if (lastQueuedContentRef.current === content) lastQueuedContentRef.current = null;
        if (mountedRef.current) setDraftStatusSafe("草稿保存失败，请稍后重试或手动保存章节");
      }
    });
    return draftQueueRef.current;
  };

  const flushDraftNow = (): Promise<void> => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!desktop || !editingRef.current) return draftQueueRef.current;
    const latest = editContentRef.current;
    if (lastQueuedContentRef.current === latest) return draftQueueRef.current;
    return enqueueDraftOp(latest);
  };

  const scheduleDraftSave = (content: string) => {
    if (!desktop) return;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void enqueueDraftOp(editContentRef.current);
    }, DRAFT_DEBOUNCE_MS);
    // 切页/关闭前若防抖还没触发，在 pagehide 用 keepalive 请求兜底。
    void content;
  };

  // 卸载：立即冲刷最后一次输入（不取消待写草稿）。
  useEffect(() => {
    mountedRef.current = true;
    const onPageHide = () => {
      if (!desktop || !editingRef.current) return;
      const latest = editContentRef.current;
      if (latest === originalContentRef.current) {
        void fetch(draftUrl, { method: "DELETE", keepalive: true }).catch(() => undefined);
      } else {
        void fetch(draftUrl, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: latest }),
          keepalive: true,
        }).catch(() => undefined);
      }
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("pagehide", onPageHide);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      // 关键修复：切章/切页/卸载时把防抖窗口内的最后输入立刻写入草稿队列。
      if (editingRef.current && desktop) {
        const latest = editContentRef.current;
        if (lastQueuedContentRef.current !== latest) void enqueueDraftOp(latest);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftUrl, desktop]);

  const handleStartEdit = async () => {
    if (!data) return;
    editSessionRef.current += 1;
    const session = editSessionRef.current;
    originalContentRef.current = data.content;
    let restored: string | null = null;
    if (desktop) {
      const draft = await fetchJson<{ content: string | null }>(draftUrl).catch(() => null);
      if (session !== editSessionRef.current) return;
      restored = draft?.content ?? null;
    }
    const nextContent = restored ?? data.content;
    editContentRef.current = nextContent;
    lastQueuedContentRef.current = restored; // 已落盘的草稿无需重复写入
    revisionRef.current = 0;
    editingRef.current = true;
    setEditContent(nextContent);
    setDraftStatusSafe(restored != null ? "已恢复上次编辑草稿" : "");
    setEditing(true);
  };

  const handleCancelEdit = async () => {
    editingRef.current = false;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setEditing(false);
    setEditContent("");
    editContentRef.current = "";
    if (desktop) {
      await draftQueueRef.current;
      lastQueuedContentRef.current = null;
      await fetchJson(draftUrl, { method: "DELETE" }).catch(() => undefined);
    }
    setDraftStatusSafe("");
  };

  const handleSave = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    const contentToSave = editContentRef.current;
    const revisionAtSave = revisionRef.current;
    const session = editSessionRef.current;
    try {
      // 先把防抖中的草稿落盘（有序队列），再做正式写入。
      if (desktop && lastQueuedContentRef.current !== contentToSave) {
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        await enqueueDraftOp(contentToSave);
      } else {
        await draftQueueRef.current;
      }
      await fetchJson(`/books/${bookId}/chapters/${chapterNumber}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: contentToSave }),
      });
      if (session !== editSessionRef.current) return;
      originalContentRef.current = contentToSave;
      const hasNewerInput = revisionRef.current !== revisionAtSave;
      if (!hasNewerInput) {
        editingRef.current = false;
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (desktop) {
          // 与已有草稿写入严格有序：先完成旧写入，再删除草稿，防止删除后又被旧队列写回。
          lastQueuedContentRef.current = contentToSave;
          await draftQueueRef.current;
          lastQueuedContentRef.current = null;
          await fetchJson(draftUrl, { method: "DELETE" }).catch(() => undefined);
        }
        setEditing(false);
        setEditContent("");
        editContentRef.current = "";
        setDraftStatusSafe("");
        notify({ kind: "success", title: `第 ${chapterNumber} 章已保存`, detail: "章节已写入作品文件。" });
      } else {
        // 保存期间用户继续输入：不退出编辑态，把更新后的内容重新排入草稿队列。
        const latest = editContentRef.current;
        lastQueuedContentRef.current = contentToSave;
        void enqueueDraftOp(latest);
        setDraftStatusSafe("已保存到作品；保存期间的新输入已保留为草稿");
        notify({ kind: "success", title: "已保存，保存期间的新输入已保留", detail: "草稿会自动继续保存，可再次点击保存写入最新内容。" });
      }
      refetch();
      setWorkspaceRevision((revision) => revision + 1);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Save failed";
      if (desktop) {
        // 正式保存失败时确保最新输入仍写入草稿。
        const latest = editContentRef.current;
        lastQueuedContentRef.current = null;
        void enqueueDraftOp(latest);
        setDraftStatusSafe("正式保存失败，最新内容仍保留在草稿中");
      }
      notify({ kind: "error", title: "章节保存失败", detail: message });
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  if (loading && !data) return (
    <div className="flex flex-col items-center justify-center py-32 space-y-4">
      <div className="w-8 h-8 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
      <span className="text-sm text-muted-foreground">{t("reader.openingManuscript")}</span>
    </div>
  );

  if (error) return <div className="text-destructive p-8 bg-destructive/5 rounded-xl border border-destructive/20">Error: {error}</div>;
  if (!data) return null;

  // Split markdown content into title and body
  const lines = data.content.split("\n");
  const titleLine = lines.find((l) => l.startsWith("# "));
  const title = titleLine?.replace(/^#\s*/, "") ?? `Chapter ${chapterNumber}`;
  const body = lines
    .filter((l) => l !== titleLine)
    .join("\n")
    .trim();

  const handleApprove = async () => {
    try {
      await postApi(`/books/${bookId}/chapters/${chapterNumber}/approve`);
      notify({ kind: "success", title: `第 ${chapterNumber} 章已通过审核` });
      nav.toBook(bookId);
    } catch (e) {
      notify({ kind: "error", title: "审核通过失败", detail: e instanceof Error ? e.message : "Approve failed" });
    }
  };

  const handleReject = async () => {
    try {
      await postApi(`/books/${bookId}/chapters/${chapterNumber}/reject`);
      notify({ kind: "success", title: `第 ${chapterNumber} 章已退回` });
      nav.toBook(bookId);
    } catch (e) {
      notify({ kind: "error", title: "退回章节失败", detail: e instanceof Error ? e.message : "Reject failed" });
    }
  };

  const paragraphs = body.split(/\n\n+/).filter(Boolean);

  return (
    <div className="w-full space-y-10 fade-in">
      {/* Navigation & Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
        <nav className="flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
          <button
            onClick={nav.toDashboard}
            className="hover:text-primary transition-colors flex items-center gap-1"
          >
            {t("bread.books")}
          </button>
          <span className="text-border">/</span>
          <button
            onClick={() => nav.toBook(bookId)}
            className="hover:text-primary transition-colors truncate max-w-[120px]"
          >
            {bookId}
          </button>
          <span className="text-border">/</span>
          <span className="text-foreground flex items-center gap-1">
            <Hash size={12} />
            {chapterNumber}
          </span>
        </nav>

        <div className="flex gap-2">
          <button
            onClick={() => nav.toBook(bookId)}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary text-muted-foreground rounded-xl hover:text-foreground hover:bg-secondary/80 transition-all border border-border/50"
          >
            <List size={14} />
            {t("reader.backToList")}
          </button>

          {/* Edit / Preview toggle */}
          {editing ? (
            <>
              <button
                onClick={handleSave}
                disabled={saving}
                data-testid="chapter-save"
                className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-primary text-primary-foreground rounded-xl hover:scale-105 active:scale-95 transition-all shadow-sm disabled:opacity-50"
              >
                {saving ? <div className="w-3.5 h-3.5 border-2 border-primary-foreground/20 border-t-primary-foreground rounded-full animate-spin" /> : <Save size={14} />}
                {saving ? t("book.saving") : t("book.save")}
              </button>
              <button
                onClick={handleCancelEdit}
                className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary text-muted-foreground rounded-xl hover:text-foreground transition-all border border-border/50"
              >
                <Eye size={14} />
                {t("reader.preview")}
              </button>
            </>
          ) : (
            <button
              onClick={handleStartEdit}
              className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary text-muted-foreground rounded-xl hover:text-primary hover:bg-primary/10 transition-all border border-border/50"
            >
              <Pencil size={14} />
              {t("reader.edit")}
            </button>
          )}

          <button
            onClick={handleApprove}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-emerald-500/10 text-emerald-600 rounded-xl hover:bg-emerald-500 hover:text-white transition-all border border-emerald-500/20 shadow-sm"
          >
            <CheckCircle2 size={14} />
            {t("reader.approve")}
          </button>
          <button
            onClick={handleReject}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-destructive/10 text-destructive rounded-xl hover:bg-destructive hover:text-white transition-all border border-destructive/20 shadow-sm"
          >
            <XCircle size={14} />
            {t("reader.reject")}
          </button>
        </div>
      </div>

      <ChapterWorkspacePanel
        key={`${chapterNumber}-${workspaceRevision}`}
        bookId={bookId}
        chapterNumber={chapterNumber}
        t={t}
        onChapterChanged={refetch}
        onChapterDeleted={() => nav.toBook(bookId)}
      />

      {/* Manuscript Sheet */}
      <div className="paper-sheet rounded-2xl p-8 md:p-16 lg:p-24 shadow-2xl shadow-primary/5 min-h-[80vh] relative overflow-hidden">
        {/* Physical Paper Details */}
        <div className="absolute top-0 left-8 w-px h-full bg-primary/5 hidden md:block" />
        <div className="absolute top-0 right-8 w-px h-full bg-primary/5 hidden md:block" />

        <header className="mb-16 text-center">
          <div className="flex items-center justify-center gap-2 text-muted-foreground/30 mb-8 select-none">
            <div className="h-px w-12 bg-border/40" />
            <BookOpen size={20} />
            <div className="h-px w-12 bg-border/40" />
          </div>
          <h1 className="text-4xl md:text-5xl font-serif font-medium italic text-foreground tracking-tight leading-tight">
            {title}
          </h1>
          <div className="mt-8 flex items-center justify-center gap-4 text-[10px] font-bold uppercase tracking-[0.2em] text-muted-foreground/60">
            <span>{t("reader.manuscriptPage")}</span>
            <span className="text-border">·</span>
            <span>{chapterNumber.toString().padStart(2, '0')}</span>
          </div>
        </header>

        {desktop && editing && (draftStatus || saving) && (
          <div role="status" className={`pb-2 text-xs ${draftStatus.includes("失败") ? "text-destructive" : "text-muted-foreground"}`}>
            {saving ? "正在保存章节…（仍可继续输入，保存期间的新输入不会丢失）" : draftStatus}
          </div>
        )}
        {editing ? (
          <textarea
            value={editContent}
            onChange={(e) => {
              const value = e.target.value;
              editContentRef.current = value;
              revisionRef.current += 1;
              setEditContent(value);
              // 写回原文时也排入有序清理（DELETE），而不是跳过保存。
              scheduleDraftSave(value);
            }}
            className="w-full min-h-[60vh] bg-transparent font-serif text-lg leading-[1.8] text-foreground/90 focus:outline-none resize-none border border-border/30 rounded-lg p-6 focus:border-primary/40 focus:ring-2 focus:ring-primary/10 transition-all"
            autoFocus
            spellCheck={false}
          />
        ) : (
          <article className="prose prose-zinc dark:prose-invert max-w-none">
            {paragraphs.map((para, i) => (
              <p key={i} className="font-serif text-lg md:text-xl leading-[1.8] text-foreground/90 mb-8 first-letter:text-2xl first-letter:font-bold first-letter:text-primary/40">
                {para}
              </p>
            ))}
          </article>
        )}

        <footer className="mt-24 pt-12 border-t border-border/20 flex flex-col items-center gap-6 text-center">
          <div className="flex items-center gap-4 text-xs font-medium text-muted-foreground">
             <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary/50">
               <Type size={14} className="text-primary/60" />
               <span>{body.length.toLocaleString()} {t("reader.characters")}</span>
             </div>
             <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-secondary/50">
               <Clock size={14} className="text-primary/60" />
               <span>{Math.ceil(body.length / 500)} {t("reader.minRead")}</span>
             </div>
          </div>
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground/40 font-bold">{t("reader.endOfChapter")}</p>
        </footer>
      </div>

      {/* Footer Navigation */}
      <div className="flex justify-between items-center py-8">
        {chapterNumber > 1 ? (
          <button
            onClick={() => nav.toBook(bookId)}
            className="flex items-center gap-2 text-sm font-bold text-muted-foreground hover:text-primary transition-all group"
          >
            <RotateCcw size={16} className="group-hover:-rotate-45 transition-transform" />
            {t("reader.chapterList")}
          </button>
        ) : (
          <div />
        )}
      </div>
    </div>
  );
}
