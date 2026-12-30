import { fetchJson, invalidateApiPaths, postApi, putApi, useApi } from "../hooks/use-api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { useNewSSEMessages, type SSEMessage } from "../hooks/use-sse";
import { useColors } from "../hooks/use-colors";
import { deriveBookActivity, shouldRefetchBookView } from "../hooks/use-book-activity";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { notify } from "../store/ui-feedback";
import {
  BOOK_SSE_REFRESH_DEBOUNCE_MS,
  EMPTY_BOOK_SETTINGS_DRAFT,
  describeBatchApproveResult,
  describeBookSettings,
  type BatchApproveResult,
  type BookSettingsDraft,
  type BookStatus,
} from "./book-detail-state";
import {
  ChevronLeft,
  Zap,
  FileText,
  CheckCheck,
  BarChart2,
  Download,
  Search,
  Wand2,
  Eye,
  Database,
  Check,
  X,
  ShieldCheck,
  RotateCcw,
  RefreshCw,
  Sparkles,
  Trash2,
  Save,
  Hand,
  Settings2
} from "lucide-react";

interface ChapterMeta {
  readonly number: number;
  readonly title: string;
  readonly status: string;
  readonly wordCount: number;
}

interface BookData {
  readonly book: {
    readonly id: string;
    readonly title: string;
    readonly genre: string;
    readonly status: string;
    readonly chapterWordCount: number;
    readonly targetChapters?: number;
    readonly language?: string;
    readonly fanficMode?: string;
  };
  readonly chapters: ReadonlyArray<ChapterMeta>;
  readonly nextChapter: number;
}

type ReviseMode = "spot-fix" | "polish" | "rewrite" | "rework" | "anti-detect";
type ExportFormat = "txt" | "md" | "epub" | "docx";

type BookActionFeedback = string | { readonly title: string; readonly detail?: string };

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

interface Nav {
  toDashboard: () => void;
  toChapter: (bookId: string, num: number) => void;
  toAnalytics: (bookId: string) => void;
  toTruth: (bookId: string) => void;
}

function translateChapterStatus(status: string, t: TFunction): string {
  const map: Record<string, () => string> = {
    "ready-for-review": () => t("chapter.readyForReview"),
    "approved": () => t("chapter.approved"),
    "drafted": () => t("chapter.drafted"),
    "needs-revision": () => t("chapter.needsRevision"),
    "imported": () => t("chapter.imported"),
    "audit-failed": () => t("chapter.auditFailed"),
  };
  return map[status]?.() ?? status;
}

const STATUS_CONFIG: Record<string, { color: string; icon: React.ReactNode }> = {
  "ready-for-review": { color: "text-amber-500 bg-amber-500/10", icon: <Eye size={12} /> },
  approved: { color: "text-emerald-500 bg-emerald-500/10", icon: <Check size={12} /> },
  drafted: { color: "text-muted-foreground bg-muted/20", icon: <FileText size={12} /> },
  "needs-revision": { color: "text-destructive bg-destructive/10", icon: <RotateCcw size={12} /> },
  imported: { color: "text-blue-500 bg-blue-500/10", icon: <Download size={12} /> },
};

export function BookDetail({
  bookId,
  nav,
  theme,
  t,
  sse,
}: {
  bookId: string;
  nav: Nav;
  theme: Theme;
  t: TFunction;
  sse: { messages: ReadonlyArray<SSEMessage> };
}) {
  const c = useColors(theme);
  const { data, loading, error, refetch, mutate } = useApi<BookData>(`/books/${bookId}`);
  const [writeRequestPending, setWriteRequestPending] = useState(false);
  const [draftRequestPending, setDraftRequestPending] = useState(false);
  const [approving, setApproving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [pendingChapterActions, setPendingChapterActions] = useState<ReadonlyArray<string>>([]);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState<BookSettingsDraft>(EMPTY_BOOK_SETTINGS_DRAFT);
  const [settingsSaved, setSettingsSaved] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("txt");
  const [exportApprovedOnly, setExportApprovedOnly] = useState(false);
  const [bookActionPending, setBookActionPending] = useState<string | null>(null);
  // Auto (pipeline self-reviews) vs manual (write the draft and stop; you
  // run audit / revise / approve as checkpoint actions). This is scoped to
  // the current book, with project-level mode as the inherited default.
  const [reviewMode, setReviewMode] = useState<"auto" | "manual">("auto");
  const writeRequestPendingRef = useRef(false);
  const draftRequestPendingRef = useRef(false);
  const pendingChapterActionsRef = useRef<Set<string>>(new Set());
  const bookActionPendingRef = useRef<string | null>(null);
  const refreshTimerRef = useRef<number | null>(null);
  useEffect(() => {
    void fetchJson<{ mode?: string }>(`/books/${encodeURIComponent(bookId)}/chapter-review-mode`)
      .then((r) => setReviewMode(r.mode === "manual" ? "manual" : "auto"))
      .catch(() => undefined);
  }, [bookId]);
  const activity = useMemo(() => deriveBookActivity(sse.messages, bookId), [bookId, sse.messages]);
  const writing = writeRequestPending || activity.writing;
  const drafting = draftRequestPending || activity.drafting;
  const latestPersistedChapter = data ? data.nextChapter - 1 : 0;

  const refreshBookInBackground = useCallback(() => {
    void refetch({ force: true, background: true });
  }, [refetch]);

  const scheduleBookRefresh = useCallback(() => {
    if (refreshTimerRef.current !== null) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      refreshBookInBackground();
    }, BOOK_SSE_REFRESH_DEBOUNCE_MS);
  }, [refreshBookInBackground]);

  const handleBookSseMessage = useCallback((message: SSEMessage) => {
    const payload = message.data as { bookId?: string } | null;
    if (payload?.bookId !== bookId) return;

    if (message.event === "write:start") {
      writeRequestPendingRef.current = false;
      setWriteRequestPending(false);
      return;
    }

    if (message.event === "draft:start") {
      draftRequestPendingRef.current = false;
      setDraftRequestPending(false);
      return;
    }

    if (shouldRefetchBookView(message, bookId)) {
      writeRequestPendingRef.current = false;
      draftRequestPendingRef.current = false;
      setWriteRequestPending(false);
      setDraftRequestPending(false);
      scheduleBookRefresh();
    }
  }, [bookId, scheduleBookRefresh]);

  useNewSSEMessages(sse.messages, handleBookSseMessage);

  // Keep-alive keeps this component mounted, so a pending debounce timer can
  // outlive the visible route: clear it on unmount or when the book changes.
  useEffect(() => () => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, [bookId]);

  useEffect(() => {
    if (!settingsSaved) return;
    const timer = window.setTimeout(() => setSettingsSaved(false), 3000);
    return () => window.clearTimeout(timer);
  }, [settingsSaved]);

  const isChapterActionPending = (chapterNum: number, action: string) =>
    pendingChapterActions.includes(`${chapterNum}:${action}`);
  const isChapterBusy = (chapterNum: number) =>
    pendingChapterActions.some((key) => key.startsWith(`${chapterNum}:`));

  const runChapterAction = async (chapterNum: number, action: string, task: () => Promise<void>) => {
    const key = `${chapterNum}:${action}`;
    if (pendingChapterActionsRef.current.has(key)) return;
    pendingChapterActionsRef.current.add(key);
    setPendingChapterActions([...pendingChapterActionsRef.current]);
    try {
      await task();
    } catch (e) {
      notify({ kind: "error", title: "操作失败", detail: errorMessage(e, "未知错误") });
    } finally {
      pendingChapterActionsRef.current.delete(key);
      setPendingChapterActions([...pendingChapterActionsRef.current]);
    }
  };

  const handleWriteNext = async () => {
    if (writeRequestPendingRef.current || activity.writing || activity.drafting) return;
    writeRequestPendingRef.current = true;
    setWriteRequestPending(true);
    try {
      await postApi(`/books/${bookId}/write-next`);
    } catch (e) {
      writeRequestPendingRef.current = false;
      setWriteRequestPending(false);
      notify({ kind: "error", title: "写下一章失败", detail: errorMessage(e, "未知错误") });
    }
  };

  const handleDraft = async () => {
    if (draftRequestPendingRef.current || activity.writing || activity.drafting) return;
    draftRequestPendingRef.current = true;
    setDraftRequestPending(true);
    try {
      await postApi(`/books/${bookId}/draft`);
    } catch (e) {
      draftRequestPendingRef.current = false;
      setDraftRequestPending(false);
      notify({ kind: "error", title: "生成草稿失败", detail: errorMessage(e, "未知错误") });
    }
  };

  const handleToggleReviewMode = async () => {
    const next = reviewMode === "manual" ? "auto" : "manual";
    setReviewMode(next);
    try {
      await fetchJson(`/books/${encodeURIComponent(bookId)}/chapter-review-mode`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: next }),
      });
    } catch (e) {
      setReviewMode(reviewMode); // revert on failure
      notify({ kind: "error", title: "切换审查模式失败", detail: errorMessage(e, "未知错误") });
    }
  };

  const handleDeleteBook = async () => {
    setConfirmDeleteOpen(false);
    if (deleting) return;
    setDeleting(true);
    try {
      await fetchJson(`/books/${bookId}`, { method: "DELETE" });
      invalidateApiPaths(["/api/v1/books"]);
      notify({
        kind: "success",
        title: "已删除",
        ...(data ? { detail: `作品《${data.book.title}》已删除` } : {}),
      });
      nav.toDashboard();
    } catch (e) {
      notify({ kind: "error", title: "删除作品失败", detail: errorMessage(e, "未知错误") });
    } finally {
      setDeleting(false);
    }
  };

  const handleRewrite = async (chapterNum: number) => {
    if (isChapterBusy(chapterNum)) return;
    const brief = window.prompt(
      data?.book.language === "en"
        ? "Optional rewrite brief for this run only. Leave blank to use existing focus."
        : "可选：输入这次重写要遵循的补充想法。留空则沿用现有 focus。",
      "",
    );
    if (brief === null) return;
    await runChapterAction(chapterNum, "rewrite", async () => {
      try {
        await fetchJson(`/books/${bookId}/rewrite/${chapterNum}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ brief: brief.trim() || undefined }),
        });
        refreshBookInBackground();
      } catch (e) {
        notify({ kind: "error", title: `第 ${chapterNum} 章重写失败`, detail: errorMessage(e, "未知错误") });
      }
    });
  };

  const handleRevise = async (chapterNum: number, mode: ReviseMode) => {
    if (isChapterBusy(chapterNum)) return;
    const brief = window.prompt(
      data?.book.language === "en"
        ? "Optional revise brief for this run only. Leave blank to use existing focus."
        : "可选：输入这次修订要遵循的补充想法。留空则沿用现有 focus。",
      "",
    );
    if (brief === null) return;
    await runChapterAction(chapterNum, "revise", async () => {
      try {
        await fetchJson(`/books/${bookId}/revise/${chapterNum}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode, brief: brief.trim() || undefined }),
        });
        refreshBookInBackground();
      } catch (e) {
        notify({ kind: "error", title: `第 ${chapterNum} 章修订失败`, detail: errorMessage(e, "未知错误") });
      }
    });
  };

  const handleSync = async (chapterNum: number) => {
    if (isChapterBusy(chapterNum)) return;
    const brief = window.prompt(
      data?.book.language === "en"
        ? "Optional sync brief for interpreting the edited chapter body. Leave blank to sync directly from the text."
        : "可选：输入这次同步时要遵循的补充说明。留空则直接按正文同步。",
      "",
    );
    if (brief === null) return;
    await runChapterAction(chapterNum, "sync", async () => {
      try {
        await fetchJson(`/books/${bookId}/resync/${chapterNum}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ brief: brief.trim() || undefined }),
        });
        refreshBookInBackground();
      } catch (e) {
        notify({ kind: "error", title: `第 ${chapterNum} 章同步失败`, detail: errorMessage(e, "未知错误") });
      }
    });
  };

  const handleSaveSettings = async () => {
    if (!data || savingSettings) return;
    const view = describeBookSettings(data.book, settingsDraft);
    if (!view.canSave) return;
    setSavingSettings(true);
    try {
      await putApi(`/books/${bookId}`, view.body);
      // Keep the freshly saved values visible immediately; putApi's cache
      // invalidation revalidates the book and shelf in the background.
      mutate((current) => {
        if (!current) return current;
        const nextBook = {
          ...current.book,
          ...(typeof view.body.chapterWordCount === "number"
            ? { chapterWordCount: view.body.chapterWordCount }
            : {}),
          ...(typeof view.body.targetChapters === "number"
            ? { targetChapters: view.body.targetChapters }
            : {}),
          ...(typeof view.body.status === "string" ? { status: view.body.status } : {}),
        };
        return { ...current, book: nextBook };
      });
      setSettingsDraft(EMPTY_BOOK_SETTINGS_DRAFT);
      setSettingsSaved(true);
    } catch (e) {
      notify({ kind: "error", title: "保存设置失败", detail: errorMessage(e, "未知错误") });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleApproveAll = async () => {
    if (!data || approving) return;
    const reviewable = data.chapters.filter((ch) => ch.status === "ready-for-review");
    if (reviewable.length === 0) return;
    setApproving(true);
    try {
      const result = await fetchJson<BatchApproveResult>(`/books/${bookId}/chapters/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ numbers: reviewable.map((ch) => ch.number) }),
      });
      const feedback = describeBatchApproveResult({
        approved: Array.isArray(result.approved) ? result.approved : [],
        failed: Array.isArray(result.failed) ? result.failed : [],
      });
      notify(feedback);
      // One invalidation for the whole batch: useApi coalesces it into a
      // single background refetch of the shelf and this book.
      invalidateApiPaths(["/api/v1/books", `/api/v1/books/${bookId}`]);
    } catch (e) {
      notify({ kind: "error", title: "批量通过失败", detail: errorMessage(e, "未知错误") });
    } finally {
      setApproving(false);
    }
  };

  const runBookAction = async (key: string, action: () => Promise<BookActionFeedback>) => {
    if (bookActionPendingRef.current === key) return;
    bookActionPendingRef.current = key;
    setBookActionPending(key);
    try {
      const message = await action();
      const feedback = typeof message === "string" ? { title: message } : message;
      notify({
        kind: "success",
        title: feedback.title,
        ...(feedback.detail ? { detail: feedback.detail } : {}),
      });
      refreshBookInBackground();
    } catch (e) {
      notify({ kind: "error", title: "操作失败", detail: errorMessage(e, "未知错误") });
    } finally {
      if (bookActionPendingRef.current === key) bookActionPendingRef.current = null;
      setBookActionPending((current) => (current === key ? null : current));
    }
  };

  const handleEvaluate = async () => {
    await runBookAction("eval", async () => {
      const result = await fetchJson<{
        qualityScore: number;
        totalChapters: number;
        totalWords: number;
        auditPassRate: number;
        avgAiTellDensity: number;
        hookResolveRate: number;
      }>(`/books/${bookId}/eval`);
      return {
        title: `${t("book.evaluate")}: ${result.qualityScore}/100`,
        detail: [
          `${t("dash.chapters")}: ${result.totalChapters}`,
          `${t("book.words")}: ${result.totalWords.toLocaleString()}`,
          `Audit: ${result.auditPassRate}%`,
          `AI tells: ${result.avgAiTellDensity}/1k`,
          `Hooks: ${result.hookResolveRate}%`,
        ].join(" · "),
      };
    });
  };

  const handleConsolidate = async () => {
    await runBookAction("consolidate", async () => {
      const result = await fetchJson<{ archivedVolumes?: number; retainedChapters?: number }>(`/books/${bookId}/consolidate`, {
        method: "POST",
      });
      return data?.book.language === "en"
        ? `Consolidated ${result.archivedVolumes ?? 0} volume(s). Retained ${result.retainedChapters ?? 0} recent chapter summaries.`
        : `已归并 ${result.archivedVolumes ?? 0} 个卷摘要，保留最近 ${result.retainedChapters ?? 0} 条章节摘要。`;
    });
  };

  const handleReviseFoundation = async () => {
    const feedback = window.prompt(
      data?.book.language === "en"
        ? "Foundation revision feedback. This rewrites the book foundation, not chapter body."
        : "输入重修基础设定的反馈。此操作会重写基础设定，不直接改正文。",
      "",
    );
    if (!feedback?.trim()) return;
    await runBookAction("revise-foundation", async () => {
      await fetchJson(`/books/${bookId}/foundation/revise`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ feedback }),
      });
      return data?.book.language === "en" ? "Foundation revised." : "基础设定已重修。";
    });
  };

  const handlePlan = async () => {
    const context = window.prompt(
      data?.book.language === "en"
        ? "Optional planning context for the next chapter."
        : "可选：下一章规划补充说明。",
      "",
    );
    if (context === null) return;
    await runBookAction("plan", async () => {
      const result = await fetchJson<{ chapterNumber?: number; title?: string }>(`/books/${bookId}/plan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: context.trim() || undefined }),
      });
      return data?.book.language === "en"
        ? `Planned chapter ${result.chapterNumber ?? "?"}: ${result.title ?? ""}`
        : `已计划第 ${result.chapterNumber ?? "?"} 章：${result.title ?? ""}`;
    });
  };

  const handleCompose = async () => {
    const context = window.prompt(
      data?.book.language === "en"
        ? "Optional compose context for the next chapter."
        : "可选：下一章组装补充说明。",
      "",
    );
    if (context === null) return;
    await runBookAction("compose", async () => {
      const result = await fetchJson<{ chapterNumber?: number; title?: string }>(`/books/${bookId}/compose`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ context: context.trim() || undefined }),
      });
      return data?.book.language === "en"
        ? `Composed chapter ${result.chapterNumber ?? "?"}: ${result.title ?? ""}`
        : `已组装第 ${result.chapterNumber ?? "?"} 章：${result.title ?? ""}`;
    });
  };

  const handleRepairState = async (chapterNum: number) => {
    await runBookAction(`repair-state-${chapterNum}`, async () => {
      await fetchJson(`/books/${bookId}/repair-state/${chapterNum}`, { method: "POST" });
      return data?.book.language === "en" ? `Chapter ${chapterNum} state repaired.` : `第 ${chapterNum} 章状态已修复。`;
    });
  };

  const handleApproveChapter = async (chapterNum: number) => {
    await runChapterAction(chapterNum, "approve", async () => {
      try {
        await postApi(`/books/${bookId}/chapters/${chapterNum}/approve`);
        notify({ kind: "success", title: `第 ${chapterNum} 章已通过` });
      } catch (e) {
        notify({ kind: "error", title: `第 ${chapterNum} 章通过失败`, detail: errorMessage(e, "未知错误") });
      }
    });
  };

  const handleRejectChapter = async (chapterNum: number) => {
    await runChapterAction(chapterNum, "reject", async () => {
      try {
        await postApi(`/books/${bookId}/chapters/${chapterNum}/reject`);
        notify({ kind: "success", title: `第 ${chapterNum} 章已拒绝` });
      } catch (e) {
        notify({ kind: "error", title: `第 ${chapterNum} 章拒绝失败`, detail: errorMessage(e, "未知错误") });
      }
    });
  };

  const handleAuditChapter = async (chapterNum: number) => {
    await runChapterAction(chapterNum, "audit", async () => {
      try {
        const auditResult = await fetchJson<{ passed?: boolean; issues?: unknown[] }>(
          `/books/${bookId}/audit/${chapterNum}`,
          { method: "POST" },
        );
        if (auditResult.passed) {
          notify({ kind: "success", title: `第 ${chapterNum} 章审核通过` });
        } else {
          notify({
            kind: "error",
            title: `第 ${chapterNum} 章审核未通过`,
            detail: `${auditResult.issues?.length ?? 0} 个问题`,
          });
        }
        refreshBookInBackground();
      } catch (e) {
        notify({ kind: "error", title: `第 ${chapterNum} 章审核失败`, detail: errorMessage(e, "未知错误") });
      }
    });
  };

  const handleExportSave = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const result = await fetchJson<{ path?: string; chapters?: number }>(`/books/${bookId}/export-save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ format: exportFormat, approvedOnly: exportApprovedOnly }),
      });
      // smoke-windows.cjs asserts on this native dialog and reads the saved
      // path from its second line; keep the success alert, use toast for errors.
      alert(`${t("common.exportSuccess")}\n${result.path}\n(${result.chapters} ${t("dash.chapters")})`);
    } catch (e) {
      notify({ kind: "error", title: "导出失败", detail: errorMessage(e, "未知错误") });
    } finally {
      setExporting(false);
    }
  };

  if (loading && !data) return (
    <div className="flex flex-col items-center justify-center py-32 space-y-4">
      <div className="w-8 h-8 border-2 border-primary/20 border-t-primary rounded-full animate-spin" />
      <span className="text-sm text-muted-foreground">{t("common.loading")}</span>
    </div>
  );

  if (!data) return error
    ? <div className="text-destructive p-8 bg-destructive/5 rounded-xl border border-destructive/20">Error: {error}</div>
    : null;

  const { book, chapters } = data;
  const totalWords = chapters.reduce((sum, ch) => sum + (ch.wordCount ?? 0), 0);
  const reviewCount = chapters.filter((ch) => ch.status === "ready-for-review").length;

  const settingsView = describeBookSettings(book, settingsDraft);

  const exportHref = `/api/v1/books/${bookId}/export?format=${exportFormat}${exportApprovedOnly ? "&approvedOnly=true" : ""}`;

  return (
    <div className="space-y-8 fade-in">
      {error && (
        <div
          role="alert"
          className="text-destructive p-4 text-sm bg-destructive/5 rounded-xl border border-destructive/20"
        >
          Error: {error}
        </div>
      )}
      {/* Breadcrumbs */}
      <nav className="flex items-center gap-2 text-[13px] font-medium text-muted-foreground">
        <button
          onClick={nav.toDashboard}
          className="hover:text-primary transition-colors flex items-center gap-1"
        >
          <ChevronLeft size={14} />
          {t("bread.books")}
        </button>
        <span className="text-border">/</span>
        <span className="text-foreground">{book.title}</span>
      </nav>

      {/* Header Section */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 border-b border-border/40 pb-8">
        <div className="space-y-2">
          <div className="flex items-center gap-3">
            <h1 className="text-4xl font-serif font-medium">{book.title}</h1>
            {book.language === "en" && (
              <span className="px-1.5 py-0.5 rounded border border-primary/20 text-primary text-[10px] font-bold">EN</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground font-medium">
            <span className="px-2 py-0.5 rounded bg-secondary/50 text-foreground/70 uppercase tracking-wider text-xs">{book.genre}</span>
            <div className="flex items-center gap-1.5">
              <FileText size={14} />
              <span>{chapters.length} {t("dash.chapters")}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Zap size={14} />
              <span>{totalWords.toLocaleString()} {t("book.words")}</span>
            </div>
            {book.fanficMode && (
              <span className="flex items-center gap-1 text-purple-500">
                <Sparkles size={12} />
                <span className="italic">fanfic:{book.fanficMode}</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleWriteNext}
            disabled={writing || drafting}
            className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold bg-primary text-primary-foreground rounded-xl hover:scale-105 active:scale-95 transition-all shadow-lg shadow-primary/20 disabled:opacity-50"
          >
            {writing ? <div className="w-4 h-4 border-2 border-primary-foreground/20 border-t-primary-foreground rounded-full animate-spin" /> : <Zap size={16} />}
            {writing ? t("dash.writing") : t("book.writeNext")}
          </button>
          <button
            onClick={handleDraft}
            disabled={writing || drafting}
            className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold bg-secondary text-foreground rounded-xl hover:bg-secondary/80 transition-all border border-border/50 disabled:opacity-50"
          >
            {drafting ? <div className="w-4 h-4 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" /> : <Wand2 size={16} />}
            {drafting ? t("book.drafting") : t("book.draftOnly")}
          </button>
          <button
            onClick={handleToggleReviewMode}
            title={reviewMode === "manual"
              ? "手动审查：写完即停，由你点 审稿/修订/通过（更快、更可控）。点此切回自动。"
              : "自动审查：写完自动审校并按需重写（更省心，但更慢）。点此切到手动·写完即停。"}
            className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-secondary/60 text-foreground rounded-xl border border-border/50 hover:bg-secondary transition-all"
          >
            {reviewMode === "manual" ? <Hand size={16} /> : <Settings2 size={16} />}
            {reviewMode === "manual" ? "审查：手动·写完即停" : "审查：自动"}
          </button>
          <button
            onClick={() => setConfirmDeleteOpen(true)}
            disabled={deleting}
            className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold bg-destructive/10 text-destructive rounded-xl hover:bg-destructive hover:text-white transition-all border border-destructive/20 disabled:opacity-50"
          >
            {deleting ? <div className="w-4 h-4 border-2 border-destructive/20 border-t-destructive rounded-full animate-spin" /> : <Trash2 size={16} />}
            {deleting ? t("common.loading") : t("book.deleteBook")}
          </button>
        </div>
      </div>

      {(writing || drafting || activity.lastError) && (
        <div
          className={`rounded-2xl border px-4 py-3 text-sm ${
            activity.lastError
              ? "border-destructive/30 bg-destructive/5 text-destructive"
              : "border-primary/20 bg-primary/[0.04] text-foreground"
          }`}
        >
          {activity.lastError ? (
            <span>
              {t("book.pipelineFailed")}: {activity.lastError}
            </span>
          ) : writing ? (
            <span>{t("book.pipelineWriting")}</span>
          ) : (
            <span>{t("book.pipelineDrafting")}</span>
          )}
        </div>
      )}

      {/* Tool Strip */}
      <div className="flex flex-wrap items-center gap-2 py-1">
          {reviewCount > 0 && (
            <button
              onClick={handleApproveAll}
              disabled={approving}
              className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-emerald-500/10 text-emerald-600 rounded-lg hover:bg-emerald-500/20 transition-all border border-emerald-500/20 disabled:opacity-50"
            >
              {approving
                ? <div className="w-3.5 h-3.5 border-2 border-emerald-600/20 border-t-emerald-600 rounded-full animate-spin" />
                : <CheckCheck size={14} />}
              {t("book.approveAll")} ({reviewCount})
            </button>
          )}
          <button
            onClick={() => nav.toTruth(bookId)}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-all border border-border/50"
          >
            <Database size={14} />
            {t("book.truthFiles")}
          </button>
          <button
            onClick={() => nav.toAnalytics(bookId)}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-all border border-border/50"
          >
            <BarChart2 size={14} />
            {t("book.analytics")}
          </button>
          <button
            onClick={handleEvaluate}
            disabled={bookActionPending === "eval"}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-all border border-border/50 disabled:opacity-50"
          >
            <Search size={14} />
            {bookActionPending === "eval" ? t("common.loading") : t("book.evaluate")}
          </button>
          <button
            onClick={handleConsolidate}
            disabled={bookActionPending === "consolidate"}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-all border border-border/50 disabled:opacity-50"
          >
            <Database size={14} />
            {bookActionPending === "consolidate" ? t("common.loading") : t("book.consolidate")}
          </button>
          <button
            onClick={handleReviseFoundation}
            disabled={bookActionPending === "revise-foundation"}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-all border border-border/50 disabled:opacity-50"
          >
            <Sparkles size={14} />
            {bookActionPending === "revise-foundation" ? t("common.loading") : t("book.reviseFoundation")}
          </button>
          <button
            onClick={handlePlan}
            disabled={bookActionPending === "plan"}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-all border border-border/50 disabled:opacity-50"
          >
            <FileText size={14} />
            {bookActionPending === "plan" ? t("common.loading") : t("book.planNext")}
          </button>
          <button
            onClick={handleCompose}
            disabled={bookActionPending === "compose"}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-all border border-border/50 disabled:opacity-50"
          >
            <Wand2 size={14} />
            {bookActionPending === "compose" ? t("common.loading") : t("book.composeNext")}
          </button>
          <div className="flex items-center gap-2">
            <select
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as ExportFormat)}
              className="px-2 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg border border-border/50 outline-none"
            >
              <option value="txt">TXT</option>
              <option value="md">MD</option>
              <option value="epub">EPUB</option>
              <option value="docx">Word (.docx)</option>
            </select>
            <label className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground cursor-pointer select-none">
              <input
                type="checkbox"
                checked={exportApprovedOnly}
                onChange={(e) => setExportApprovedOnly(e.target.checked)}
                className="rounded border-border/50"
              />
              {t("book.approvedOnly")}
            </label>
            <button
              onClick={handleExportSave}
              disabled={exporting}
              className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-all border border-border/50 disabled:opacity-50"
            >
              {exporting
                ? <div className="w-3.5 h-3.5 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" />
                : <Download size={14} />}
              {t("book.export")}
            </button>
          </div>
      </div>

      {/* Book Settings */}
      <div className="paper-sheet rounded-2xl border border-border/40 shadow-sm p-6">
        <h2 className="text-sm font-bold uppercase tracking-widest text-muted-foreground mb-4">{t("book.settings")}</h2>
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">{t("create.wordsPerChapter")}</label>
            <input
              type="number"
              min={1}
              step={1}
              value={settingsView.wordCountValue}
              onChange={(e) => {
                setSettingsSaved(false);
                setSettingsDraft((draft) => ({ ...draft, wordCount: e.target.value }));
              }}
              disabled={savingSettings}
              aria-invalid={settingsView.wordCountInvalid}
              className={`px-3 py-2 text-sm rounded-lg border bg-secondary/30 outline-none focus:border-primary/50 w-32 ${
                settingsView.wordCountInvalid ? "border-destructive/60" : "border-border/50"
              }`}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">{t("create.targetChapters")}</label>
            <input
              type="number"
              min={1}
              step={1}
              value={settingsView.targetChaptersValue}
              onChange={(e) => {
                setSettingsSaved(false);
                setSettingsDraft((draft) => ({ ...draft, targetChapters: e.target.value }));
              }}
              disabled={savingSettings}
              aria-invalid={settingsView.targetChaptersInvalid}
              className={`px-3 py-2 text-sm rounded-lg border bg-secondary/30 outline-none focus:border-primary/50 w-32 ${
                settingsView.targetChaptersInvalid ? "border-destructive/60" : "border-border/50"
              }`}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground">{t("book.status")}</label>
            <select
              value={settingsView.statusValue}
              onChange={(e) => {
                setSettingsSaved(false);
                setSettingsDraft((draft) => ({ ...draft, status: e.target.value as BookStatus }));
              }}
              disabled={savingSettings}
              className="px-3 py-2 text-sm rounded-lg border border-border/50 bg-secondary/30 outline-none focus:border-primary/50 disabled:opacity-50"
            >
              <option value="active">{t("book.statusActive")}</option>
              <option value="paused">{t("book.statusPaused")}</option>
              <option value="outlining">{t("book.statusOutlining")}</option>
              <option value="completed">{t("book.statusCompleted")}</option>
              <option value="dropped">{t("book.statusDropped")}</option>
            </select>
          </div>
          <button
            onClick={handleSaveSettings}
            disabled={savingSettings || !settingsView.canSave}
            title={!settingsView.canSave && settingsView.dirty ? "请填写有效的正整数" : undefined}
            className="flex items-center gap-2 px-4 py-2 text-sm font-bold bg-primary text-primary-foreground rounded-lg hover:scale-105 active:scale-95 transition-all disabled:opacity-50 disabled:hover:scale-100"
          >
            {savingSettings ? <div className="w-4 h-4 border-2 border-primary-foreground/20 border-t-primary-foreground rounded-full animate-spin" /> : <Save size={14} />}
            {savingSettings ? t("book.saving") : t("book.save")}
          </button>
          {(settingsView.wordCountInvalid || settingsView.targetChaptersInvalid) && (
            <span role="alert" className="text-xs font-medium text-destructive pb-2">
              每章字数与目标章节数必须为正整数
            </span>
          )}
          {settingsSaved && !settingsView.dirty && (
            <span role="status" className="text-xs font-medium text-emerald-600 pb-2">
              已保存设置
            </span>
          )}
        </div>
      </div>

      {/* Chapters Table */}
      <div className="paper-sheet rounded-2xl overflow-hidden border border-border/40 shadow-xl shadow-primary/5">
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-muted/30 border-b border-border/50">
                <th className="text-left px-6 py-4 font-bold text-[11px] uppercase tracking-widest text-muted-foreground w-16">#</th>
                <th className="text-left px-6 py-4 font-bold text-[11px] uppercase tracking-widest text-muted-foreground">{t("book.manuscriptTitle")}</th>
                <th className="text-left px-6 py-4 font-bold text-[11px] uppercase tracking-widest text-muted-foreground w-28">{t("book.words")}</th>
                <th className="text-left px-6 py-4 font-bold text-[11px] uppercase tracking-widest text-muted-foreground w-36">{t("book.status")}</th>
                <th className="text-right px-6 py-4 font-bold text-[11px] uppercase tracking-widest text-muted-foreground">{t("book.curate")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30">
              {chapters.map((ch, index) => {
                const staggerClass = `stagger-${Math.min(index + 1, 5)}`;
                return (
                <tr key={ch.number} className={`group hover:bg-primary/[0.02] transition-colors fade-in ${staggerClass}`}>
                  <td className="px-6 py-4 text-muted-foreground/60 font-mono text-xs">{ch.number.toString().padStart(2, '0')}</td>
                  <td className="px-6 py-4">
                    <button
                      onClick={() => nav.toChapter(bookId, ch.number)}
                      className="font-serif text-lg font-medium hover:text-primary transition-colors text-left"
                    >
                      {ch.title || t("chapter.label").replace("{n}", String(ch.number))}
                    </button>
                  </td>
                  <td className="px-6 py-4 text-muted-foreground font-medium tabular-nums text-xs">{(ch.wordCount ?? 0).toLocaleString()}</td>
                  <td className="px-6 py-4">
                    <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-tight ${STATUS_CONFIG[ch.status]?.color ?? "bg-muted text-muted-foreground"}`}>
                      {STATUS_CONFIG[ch.status]?.icon}
                      {translateChapterStatus(ch.status, t)}
                    </div>
                  </td>
                  <td className="px-6 py-4 text-right">
                    <div className="flex gap-1.5 justify-end opacity-0 group-hover:opacity-100 transition-opacity">
                      {ch.status === "ready-for-review" && (
                        <>
                          <button
                            onClick={() => handleApproveChapter(ch.number)}
                            disabled={isChapterActionPending(ch.number, "approve")}
                            className="p-2 rounded-lg bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500 hover:text-white transition-all shadow-sm disabled:opacity-50"
                            title={t("book.approve")}
                          >
                            <Check size={14} />
                          </button>
                          <button
                            onClick={() => handleRejectChapter(ch.number)}
                            disabled={isChapterActionPending(ch.number, "reject")}
                            className="p-2 rounded-lg bg-destructive/10 text-destructive hover:bg-destructive hover:text-white transition-all shadow-sm disabled:opacity-50"
                            title={t("book.reject")}
                          >
                            <X size={14} />
                          </button>
                        </>
                      )}
                      <button
                        onClick={() => handleAuditChapter(ch.number)}
                        disabled={isChapterActionPending(ch.number, "audit")}
                        className="p-2 rounded-lg bg-secondary text-muted-foreground hover:text-primary hover:bg-primary/10 transition-all shadow-sm disabled:opacity-50"
                        title={t("book.audit")}
                      >
                        {isChapterActionPending(ch.number, "audit")
                          ? <div className="w-3.5 h-3.5 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" />
                          : <ShieldCheck size={14} />}
                      </button>
                      <button
                        onClick={() => handleRewrite(ch.number)}
                        disabled={isChapterActionPending(ch.number, "rewrite")}
                        className="p-2 rounded-lg bg-secondary text-muted-foreground hover:text-primary hover:bg-primary/10 transition-all shadow-sm disabled:opacity-50"
                        title={t("book.rewrite")}
                      >
                        {isChapterActionPending(ch.number, "rewrite")
                          ? <div className="w-3.5 h-3.5 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" />
                          : <RotateCcw size={14} />}
                      </button>
                      <button
                        onClick={() => handleSync(ch.number)}
                        disabled={isChapterActionPending(ch.number, "sync") || ch.number !== latestPersistedChapter}
                        className="p-2 rounded-lg bg-secondary text-muted-foreground hover:text-primary hover:bg-primary/10 transition-all shadow-sm disabled:opacity-50"
                        title={data?.book.language === "en" ? "Sync truth/state from edited chapter" : "根据已编辑章节同步 truth/state"}
                      >
                        {isChapterActionPending(ch.number, "sync")
                          ? <div className="w-3.5 h-3.5 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" />
                          : <RefreshCw size={14} />}
                      </button>
                      {ch.status === "state-degraded" && (
                        <button
                          onClick={() => handleRepairState(ch.number)}
                          disabled={bookActionPending === `repair-state-${ch.number}`}
                          className="p-2 rounded-lg bg-amber-500/10 text-amber-600 hover:bg-amber-500 hover:text-white transition-all shadow-sm disabled:opacity-50"
                          title={t("book.repairState")}
                        >
                          {bookActionPending === `repair-state-${ch.number}`
                            ? <div className="w-3.5 h-3.5 border-2 border-amber-600/20 border-t-amber-600 rounded-full animate-spin" />
                            : <Settings2 size={14} />}
                        </button>
                      )}
                      <select
                        disabled={isChapterActionPending(ch.number, "revise")}
                        value=""
                        onChange={(e) => {
                          const mode = e.target.value as ReviseMode;
                          if (mode) handleRevise(ch.number, mode);
                        }}
                        className="px-2 py-1.5 text-[11px] font-bold rounded-lg bg-secondary text-muted-foreground border border-border/50 outline-none hover:text-primary hover:bg-primary/10 transition-all disabled:opacity-50 cursor-pointer"
                        title="Revise with AI"
                      >
                        <option value="" disabled>{isChapterActionPending(ch.number, "revise") ? t("common.loading") : t("book.curate")}</option>
                        <option value="spot-fix">{t("book.spotFix")}</option>
                        <option value="polish">{t("book.polish")}</option>
                        <option value="rewrite">{t("book.rewrite")}</option>
                        <option value="rework">{t("book.rework")}</option>
                        <option value="anti-detect">{t("book.antiDetect")}</option>
                      </select>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {chapters.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-full bg-muted/20 flex items-center justify-center mb-4">
               <FileText size={20} className="text-muted-foreground/40" />
            </div>
            <p className="text-sm italic font-serif text-muted-foreground">
              {t("book.noChapters")}
            </p>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={t("book.deleteBook")}
        message={t("book.confirmDelete")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onConfirm={handleDeleteBook}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </div>
  );
}
