import { deleteApi, fetchJson, postApi, putApi, useApi } from "../hooks/use-api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { tr } from "../lib/app-language";
import { useSSELifecycleEvents, useSSESubscription, type SSEMessage } from "../hooks/use-sse";
import { deriveBookActivity, shouldRefetchBookView } from "../hooks/use-book-activity";
import { useTaskCenterStore } from "../store/task-center";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { notify } from "../store/ui-feedback";
import { localizeGenre, getTaskBookId, isActiveTaskStatus } from "./dashboard-state";
import {
  BOOK_SSE_REFRESH_DEBOUNCE_MS,
  CHAPTERS_PAGE_SIZE,
  EMPTY_BOOK_SETTINGS_DRAFT,
  describeBatchApproveResult,
  describeBookSettings,
  filterChapters,
  paginateChapters,
  type BatchApproveResult,
  type BookSettingsDraft,
  type BookStatus,
} from "./book-detail-state";
import {
  ChevronLeft,
  ChevronRight,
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
  Settings2,
  AlertTriangle,
} from "lucide-react";

const PENDING_ACTION_TIMEOUT_MS = 15_000;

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
    approved: () => t("chapter.approved"),
    drafted: () => t("chapter.drafted"),
    "needs-revision": () => t("chapter.needsRevision"),
    imported: () => t("chapter.imported"),
    "audit-failed": () => t("chapter.auditFailed"),
    "state-degraded": () => tr("状态降级", "State Degraded"),
  };
  return map[status]?.() ?? status;
}

const STATUS_CONFIG: Record<string, { color: string; icon: React.ReactNode }> = {
  "ready-for-review": { color: "text-amber-700 dark:text-amber-300 bg-amber-500/15", icon: <Eye size={12} /> },
  approved: { color: "text-emerald-700 dark:text-emerald-300 bg-emerald-500/15", icon: <Check size={12} /> },
  drafted: { color: "text-muted-foreground bg-muted/40", icon: <FileText size={12} /> },
  "needs-revision": { color: "text-destructive bg-destructive/15", icon: <RotateCcw size={12} /> },
  imported: { color: "text-blue-700 dark:text-blue-300 bg-blue-500/15", icon: <Download size={12} /> },
  "audit-failed": { color: "text-destructive bg-destructive/15", icon: <AlertTriangle size={12} /> },
  "state-degraded": { color: "text-amber-800 dark:text-amber-200 bg-amber-500/20", icon: <AlertTriangle size={12} /> },
};

export function BookDetail({
  bookId,
  nav,
  t,
  active = true,
}: {
  bookId: string;
  nav: Nav;
  theme: Theme;
  t: TFunction;
  sse?: { messages: ReadonlyArray<SSEMessage> };
  active?: boolean;
}) {
  const encodedBookId = encodeURIComponent(bookId);
  const uiLang: "zh" | "en" = t("dash.title") === "Books" ? "en" : "zh";
  const { data, loading, error, refetch, mutate } = useApi<BookData>(`/books/${encodedBookId}`);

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
  const [bookActionPendingKeys, setBookActionPendingKeys] = useState<ReadonlyArray<string>>([]);
  const [reviewMode, setReviewMode] = useState<"auto" | "manual">("auto");
  const [reviewModePending, setReviewModePending] = useState(false);
  const [reviewModeError, setReviewModeError] = useState<string | null>(null);
  const [chapterQuery, setChapterQuery] = useState("");
  const [chapterPage, setChapterPage] = useState(1);

  const writeRequestPendingRef = useRef(false);
  const draftRequestPendingRef = useRef(false);
  const writeTimeoutRef = useRef<number | null>(null);
  const draftTimeoutRef = useRef<number | null>(null);
  const pendingChapterActionsRef = useRef<Set<string>>(new Set());
  const bookActionPendingRef = useRef<Set<string>>(new Set());
  const deletingRef = useRef(false);
  const approvingRef = useRef(false);
  const exportingRef = useRef(false);
  const savingSettingsRef = useRef(false);
  const reviewModePendingRef = useRef(false);
  const refreshTimerRef = useRef<number | null>(null);
  const dirtyWhileHiddenRef = useRef(false);
  const activeRef = useRef(active);
  activeRef.current = active;

  const clearPendingTimers = useCallback(() => {
    if (writeTimeoutRef.current !== null) {
      window.clearTimeout(writeTimeoutRef.current);
      writeTimeoutRef.current = null;
    }
    if (draftTimeoutRef.current !== null) {
      window.clearTimeout(draftTimeoutRef.current);
      draftTimeoutRef.current = null;
    }
  }, []);

  // bookId 变更时重置全部本地表单/操作状态，避免串书残留。
  useEffect(() => {
    clearPendingTimers();
    writeRequestPendingRef.current = false;
    draftRequestPendingRef.current = false;
    pendingChapterActionsRef.current.clear();
    bookActionPendingRef.current.clear();
    deletingRef.current = false;
    approvingRef.current = false;
    exportingRef.current = false;
    savingSettingsRef.current = false;
    reviewModePendingRef.current = false;
    dirtyWhileHiddenRef.current = false;

    setWriteRequestPending(false);
    setDraftRequestPending(false);
    setApproving(false);
    setDeleting(false);
    setConfirmDeleteOpen(false);
    setExporting(false);
    setPendingChapterActions([]);
    setSavingSettings(false);
    setSettingsDraft(EMPTY_BOOK_SETTINGS_DRAFT);
    setSettingsSaved(false);
    setBookActionPendingKeys([]);
    setReviewMode("auto");
    setReviewModePending(false);
    setReviewModeError(null);
    setChapterQuery("");
    setChapterPage(1);
  }, [bookId, clearPendingTimers]);

  // 带取消与错误态的 reviewMode 拉取，防止切书后过期响应覆盖当前书设置。
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;
    setReviewModeError(null);
    void fetchJson<{ mode?: string }>(
      `/books/${encodedBookId}/chapter-review-mode`,
      { signal: controller.signal },
    )
      .then((r) => {
        if (cancelled) return;
        setReviewMode(r.mode === "manual" ? "manual" : "auto");
        setReviewModeError(null);
      })
      .catch((cause) => {
        if (cancelled || controller.signal.aborted) return;
        setReviewModeError(errorMessage(cause, tr("读取审查模式失败", "Failed to load review mode")));
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [encodedBookId]);

  const lifecycle = useSSELifecycleEvents("/api/v1/events", true);
  const activity = useMemo(() => deriveBookActivity(lifecycle.messages, bookId), [bookId, lifecycle.messages]);

  // 从任务中心 + SSE 共同推导当前书籍的写作/草稿状态，避免 SSE 重连或缓冲淘汰导致失真。
  const taskCenterTasks = useTaskCenterStore((state) => state.tasks);
  const taskCenterActivity = useMemo(() => {
    let taskWriting = false;
    let taskDrafting = false;
    for (const task of taskCenterTasks) {
      if (!isActiveTaskStatus(task.execution.status)) continue;
      if (getTaskBookId(task) !== bookId) continue;
      const tool = `${task.execution.tool ?? ""} ${task.requestedIntent ?? ""}`.toLowerCase();
      if (tool.includes("draft")) taskDrafting = true;
      else taskWriting = true;
    }
    return { taskWriting, taskDrafting };
  }, [bookId, taskCenterTasks]);

  const writing = writeRequestPending || activity.writing || taskCenterActivity.taskWriting;
  const drafting = draftRequestPending || activity.drafting || taskCenterActivity.taskDrafting;
  const latestPersistedChapter = data ? data.nextChapter - 1 : 0;

  const refreshBookInBackground = useCallback(() => {
    if (!activeRef.current) {
      dirtyWhileHiddenRef.current = true;
      return;
    }
    void refetch({ force: true, background: true });
  }, [refetch]);

  const scheduleBookRefresh = useCallback(() => {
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
    }, BOOK_SSE_REFRESH_DEBOUNCE_MS);
  }, [refetch]);

  useEffect(() => {
    if (active && dirtyWhileHiddenRef.current) {
      dirtyWhileHiddenRef.current = false;
      void refetch({ force: true, background: true });
    }
  }, [active, refetch]);

  const handleBookSseMessage = useCallback((message: SSEMessage) => {
    const payload = message.data as { bookId?: string } | null;
    if (payload?.bookId !== bookId) return;

    if (message.event === "write:start") {
      if (writeTimeoutRef.current !== null) {
        window.clearTimeout(writeTimeoutRef.current);
        writeTimeoutRef.current = null;
      }
      writeRequestPendingRef.current = false;
      setWriteRequestPending(false);
      return;
    }

    if (message.event === "draft:start") {
      if (draftTimeoutRef.current !== null) {
        window.clearTimeout(draftTimeoutRef.current);
        draftTimeoutRef.current = null;
      }
      draftRequestPendingRef.current = false;
      setDraftRequestPending(false);
      return;
    }

    if (shouldRefetchBookView(message, bookId)) {
      clearPendingTimers();
      writeRequestPendingRef.current = false;
      draftRequestPendingRef.current = false;
      setWriteRequestPending(false);
      setDraftRequestPending(false);
      scheduleBookRefresh();
    }
  }, [bookId, clearPendingTimers, scheduleBookRefresh]);

  useSSESubscription(handleBookSseMessage, { lifecycleOnly: true });

  useEffect(() => () => {
    clearPendingTimers();
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, [bookId, clearPendingTimers]);

  useEffect(() => {
    if (!settingsSaved) return undefined;
    const timer = window.setTimeout(() => setSettingsSaved(false), 3000);
    return () => window.clearTimeout(timer);
  }, [settingsSaved]);

  useEffect(() => {
    setChapterPage(1);
  }, [chapterQuery]);

  const isChapterActionPending = (chapterNum: number, action: string) =>
    pendingChapterActions.includes(`${chapterNum}:${action}`);
  const isChapterBusy = (chapterNum: number) =>
    pendingChapterActionsRef.current.has(`${chapterNum}:approve`)
    || pendingChapterActionsRef.current.has(`${chapterNum}:reject`)
    || pendingChapterActionsRef.current.has(`${chapterNum}:audit`)
    || pendingChapterActionsRef.current.has(`${chapterNum}:rewrite`)
    || pendingChapterActionsRef.current.has(`${chapterNum}:revise`)
    || pendingChapterActionsRef.current.has(`${chapterNum}:sync`);
  const isBookActionPending = (key: string) => bookActionPendingKeys.includes(key);

  const runChapterAction = async (chapterNum: number, action: string, task: () => Promise<void>) => {
    const key = `${chapterNum}:${action}`;
    if (pendingChapterActionsRef.current.has(key)) return;
    pendingChapterActionsRef.current.add(key);
    setPendingChapterActions([...pendingChapterActionsRef.current]);
    try {
      await task();
    } catch (e) {
      notify({ kind: "error", title: tr("操作失败", "Action failed"), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
    } finally {
      pendingChapterActionsRef.current.delete(key);
      setPendingChapterActions([...pendingChapterActionsRef.current]);
    }
  };

  const handleWriteNext = async () => {
    if (writeRequestPendingRef.current || writing || drafting) return;
    writeRequestPendingRef.current = true;
    setWriteRequestPending(true);
    // 若 SSE write:start/error 意外丢失，15 秒后对账任务中心并解除 pending 锁。
    if (writeTimeoutRef.current !== null) window.clearTimeout(writeTimeoutRef.current);
    writeTimeoutRef.current = window.setTimeout(() => {
      writeTimeoutRef.current = null;
      writeRequestPendingRef.current = false;
      setWriteRequestPending(false);
      void useTaskCenterStore.getState().refresh();
      refreshBookInBackground();
    }, PENDING_ACTION_TIMEOUT_MS);
    try {
      await postApi(`/books/${encodedBookId}/write-next`);
      void useTaskCenterStore.getState().refresh();
    } catch (e) {
      if (writeTimeoutRef.current !== null) {
        window.clearTimeout(writeTimeoutRef.current);
        writeTimeoutRef.current = null;
      }
      writeRequestPendingRef.current = false;
      setWriteRequestPending(false);
      notify({ kind: "error", title: tr("写下一章失败", "Failed to write next chapter"), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
    }
  };

  const handleDraft = async () => {
    if (draftRequestPendingRef.current || writing || drafting) return;
    draftRequestPendingRef.current = true;
    setDraftRequestPending(true);
    if (draftTimeoutRef.current !== null) window.clearTimeout(draftTimeoutRef.current);
    draftTimeoutRef.current = window.setTimeout(() => {
      draftTimeoutRef.current = null;
      draftRequestPendingRef.current = false;
      setDraftRequestPending(false);
      void useTaskCenterStore.getState().refresh();
      refreshBookInBackground();
    }, PENDING_ACTION_TIMEOUT_MS);
    try {
      await postApi(`/books/${encodedBookId}/draft`);
      void useTaskCenterStore.getState().refresh();
    } catch (e) {
      if (draftTimeoutRef.current !== null) {
        window.clearTimeout(draftTimeoutRef.current);
        draftTimeoutRef.current = null;
      }
      draftRequestPendingRef.current = false;
      setDraftRequestPending(false);
      notify({ kind: "error", title: tr("生成草稿失败", "Failed to generate draft"), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
    }
  };

  const handleToggleReviewMode = async () => {
    if (reviewModePendingRef.current) return;
    const previous = reviewMode;
    const next = previous === "manual" ? "auto" : "manual";
    reviewModePendingRef.current = true;
    setReviewModePending(true);
    setReviewModeError(null);
    setReviewMode(next);
    try {
      await putApi(`/books/${encodedBookId}/chapter-review-mode`, { mode: next });
    } catch (e) {
      // 使用捕获的 previous 回滚，避免并发切换时的陈旧闭包回滚错误值。
      setReviewMode(previous);
      const message = errorMessage(e, tr("未知错误", "Unknown error"));
      setReviewModeError(message);
      notify({ kind: "error", title: tr("切换审查模式失败", "Failed to switch review mode"), detail: message });
    } finally {
      reviewModePendingRef.current = false;
      setReviewModePending(false);
    }
  };

  const handleDeleteBook = async () => {
    setConfirmDeleteOpen(false);
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      await deleteApi(`/books/${encodedBookId}`);
      notify({
        kind: "success",
        title: tr("已删除", "Deleted"),
        ...(data ? { detail: tr(`作品《${data.book.title}》已删除`, `Book "${data.book.title}" deleted`) } : {}),
      });
      nav.toDashboard();
    } catch (e) {
      notify({ kind: "error", title: tr("删除作品失败", "Failed to delete book"), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
    } finally {
      deletingRef.current = false;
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
        await postApi(`/books/${encodedBookId}/rewrite/${chapterNum}`, { brief: brief.trim() || undefined });
      } catch (e) {
        notify({ kind: "error", title: tr(`第 ${chapterNum} 章重写失败`, `Chapter ${chapterNum} rewrite failed`), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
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
        await postApi(`/books/${encodedBookId}/revise/${chapterNum}`, { mode, brief: brief.trim() || undefined });
      } catch (e) {
        notify({ kind: "error", title: tr(`第 ${chapterNum} 章修订失败`, `Chapter ${chapterNum} revise failed`), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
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
        await postApi(`/books/${encodedBookId}/resync/${chapterNum}`, { brief: brief.trim() || undefined });
      } catch (e) {
        notify({ kind: "error", title: tr(`第 ${chapterNum} 章同步失败`, `Chapter ${chapterNum} sync failed`), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
      }
    });
  };

  const handleSaveSettings = async () => {
    if (!data || savingSettingsRef.current) return;
    const view = describeBookSettings(data.book, settingsDraft);
    if (!view.canSave) return;
    savingSettingsRef.current = true;
    setSavingSettings(true);
    try {
      await putApi(`/books/${encodedBookId}`, view.body);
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
      notify({ kind: "error", title: tr("保存设置失败", "Failed to save settings"), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
    } finally {
      savingSettingsRef.current = false;
      setSavingSettings(false);
    }
  };

  const handleApproveAll = async () => {
    if (!data || approvingRef.current) return;
    const reviewable = data.chapters.filter((ch) => ch.status === "ready-for-review");
    if (reviewable.length === 0) return;
    approvingRef.current = true;
    setApproving(true);
    try {
      const result = await postApi<BatchApproveResult>(
        `/books/${encodedBookId}/chapters/approve`,
        { numbers: reviewable.map((ch) => ch.number) },
      );
      const feedback = describeBatchApproveResult({
        approved: Array.isArray(result.approved) ? result.approved : [],
        failed: Array.isArray(result.failed) ? result.failed : [],
      });
      notify(feedback);
    } catch (e) {
      notify({ kind: "error", title: tr("批量通过失败", "Batch approve failed"), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
    } finally {
      approvingRef.current = false;
      setApproving(false);
    }
  };

  const runBookAction = async (key: string, action: () => Promise<BookActionFeedback>) => {
    if (bookActionPendingRef.current.has(key)) return;
    bookActionPendingRef.current.add(key);
    setBookActionPendingKeys([...bookActionPendingRef.current]);
    try {
      const message = await action();
      const feedback = typeof message === "string" ? { title: message } : message;
      notify({
        kind: "success",
        title: feedback.title,
        ...(feedback.detail ? { detail: feedback.detail } : {}),
      });
    } catch (e) {
      notify({ kind: "error", title: tr("操作失败", "Action failed"), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
    } finally {
      bookActionPendingRef.current.delete(key);
      setBookActionPendingKeys([...bookActionPendingRef.current]);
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
      }>(`/books/${encodedBookId}/eval`);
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
      const result = await postApi<{ archivedVolumes?: number; retainedChapters?: number }>(`/books/${encodedBookId}/consolidate`);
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
      await postApi(`/books/${encodedBookId}/foundation/revise`, { feedback });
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
      const result = await postApi<{ chapterNumber?: number; title?: string }>(`/books/${encodedBookId}/plan`, { context: context.trim() || undefined });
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
      const result = await postApi<{ chapterNumber?: number; title?: string }>(`/books/${encodedBookId}/compose`, { context: context.trim() || undefined });
      return data?.book.language === "en"
        ? `Composed chapter ${result.chapterNumber ?? "?"}: ${result.title ?? ""}`
        : `已组装第 ${result.chapterNumber ?? "?"} 章：${result.title ?? ""}`;
    });
  };

  const handleRepairState = async (chapterNum: number) => {
    await runBookAction(`repair-state-${chapterNum}`, async () => {
      await postApi(`/books/${encodedBookId}/repair-state/${chapterNum}`);
      return data?.book.language === "en" ? `Chapter ${chapterNum} state repaired.` : `第 ${chapterNum} 章状态已修复。`;
    });
  };

  const handleApproveChapter = async (chapterNum: number) => {
    await runChapterAction(chapterNum, "approve", async () => {
      try {
        await postApi(`/books/${encodedBookId}/chapters/${chapterNum}/approve`);
        notify({ kind: "success", title: tr(`第 ${chapterNum} 章已通过`, `Chapter ${chapterNum} approved`) });
      } catch (e) {
        notify({ kind: "error", title: tr(`第 ${chapterNum} 章通过失败`, `Chapter ${chapterNum} approve failed`), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
      }
    });
  };

  const handleRejectChapter = async (chapterNum: number) => {
    await runChapterAction(chapterNum, "reject", async () => {
      try {
        await postApi(`/books/${encodedBookId}/chapters/${chapterNum}/reject`);
        notify({ kind: "success", title: tr(`第 ${chapterNum} 章已驳回`, `Chapter ${chapterNum} rejected`) });
      } catch (e) {
        notify({ kind: "error", title: tr(`第 ${chapterNum} 章驳回失败`, `Chapter ${chapterNum} reject failed`), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
      }
    });
  };

  const handleAuditChapter = async (chapterNum: number) => {
    await runChapterAction(chapterNum, "audit", async () => {
      try {
        const auditResult = await postApi<{ passed?: boolean; issues?: unknown[] }>(`/books/${encodedBookId}/audit/${chapterNum}`);
        if (auditResult.passed) {
          notify({ kind: "success", title: tr(`第 ${chapterNum} 章审核通过`, `Chapter ${chapterNum} passed audit`) });
        } else {
          notify({
            kind: "error",
            title: tr(`第 ${chapterNum} 章审核未通过`, `Chapter ${chapterNum} failed audit`),
            detail: tr(`${auditResult.issues?.length ?? 0} 个问题`, `${auditResult.issues?.length ?? 0} issue(s)`),
          });
        }
      } catch (e) {
        notify({ kind: "error", title: tr(`第 ${chapterNum} 章审核失败`, `Chapter ${chapterNum} audit failed`), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
      }
    });
  };

  const handleExportSave = async () => {
    if (exportingRef.current) return;
    exportingRef.current = true;
    setExporting(true);
    try {
      const result = await postApi<{ path?: string; chapters?: number }>(
        `/books/${encodedBookId}/export-save`,
        { format: exportFormat, approvedOnly: exportApprovedOnly },
      );
      // smoke-windows.cjs asserts on this native dialog and reads the saved
      // path from its second line; keep the success alert, use toast for errors.
      alert(`${t("common.exportSuccess")}\n${result.path}\n(${result.chapters} ${t("dash.chapters")})`);
    } catch (e) {
      notify({ kind: "error", title: tr("导出失败", "Export failed"), detail: errorMessage(e, tr("未知错误", "Unknown error")) });
    } finally {
      exportingRef.current = false;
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
  const filteredChapters = filterChapters(chapters, chapterQuery);
  const pagedChapters = paginateChapters(filteredChapters, chapterPage, CHAPTERS_PAGE_SIZE);
  const settingsView = describeBookSettings(book, settingsDraft);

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
          type="button"
          onClick={nav.toDashboard}
          className="hover:text-primary transition-colors flex items-center gap-1"
        >
          <ChevronLeft size={14} />
          {t("bread.books")}
        </button>
        <span className="text-border">/</span>
        <span className="text-foreground truncate">{book.title}</span>
      </nav>

      {/* Header Section */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 border-b border-border/40 pb-8">
        <div className="space-y-2 min-w-0">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="text-3xl lg:text-4xl font-serif font-medium truncate">{book.title}</h1>
            {book.language === "en" && (
              <span className="shrink-0 px-1.5 py-0.5 rounded border border-primary/25 text-primary text-[10px] font-bold">EN</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground font-medium">
            <span className={`px-2 py-0.5 rounded bg-secondary/60 text-foreground/80 text-xs ${uiLang === "en" ? "uppercase tracking-wider" : ""}`}>
              {localizeGenre(book.genre, uiLang)}
            </span>
            <div className="flex items-center gap-1.5">
              <FileText size={14} />
              <span>{chapters.length} {t("dash.chapters")}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <Zap size={14} />
              <span>{totalWords.toLocaleString()} {t("book.words")}</span>
            </div>
            {book.fanficMode && (
              <span className="flex items-center gap-1 text-purple-600 dark:text-purple-400">
                <Sparkles size={12} />
                <span className="italic">fanfic:{book.fanficMode}</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleWriteNext()}
            disabled={writing || drafting}
            className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold bg-primary text-primary-foreground rounded-xl hover:opacity-95 transition-opacity shadow-lg shadow-primary/20 disabled:opacity-50"
          >
            {writing ? <div className="w-4 h-4 border-2 border-primary-foreground/20 border-t-primary-foreground rounded-full animate-spin" /> : <Zap size={16} />}
            {writing ? t("dash.writing") : t("book.writeNext")}
          </button>
          <button
            type="button"
            onClick={() => void handleDraft()}
            disabled={writing || drafting}
            className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold bg-secondary text-foreground rounded-xl hover:bg-secondary/80 transition-colors border border-border/50 disabled:opacity-50"
          >
            {drafting ? <div className="w-4 h-4 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" /> : <Wand2 size={16} />}
            {drafting ? t("book.drafting") : t("book.draftOnly")}
          </button>
          <button
            type="button"
            onClick={() => void handleToggleReviewMode()}
            disabled={reviewModePending}
            title={reviewMode === "manual"
              ? tr("手动审查：写完即停，由你点 审稿/修订/通过（更快、更可控）。点此切回自动。", "Manual review: stop after drafting so you can audit/revise/approve. Click to switch to auto.")
              : tr("自动审查：写完自动审校并按需重写（更省心，但更慢）。点此切到手动·写完即停。", "Auto review: audit and revise automatically after drafting. Click to switch to manual.")}
            className="flex items-center gap-2 px-4 py-2.5 text-sm font-medium bg-secondary/60 text-foreground rounded-xl border border-border/50 hover:bg-secondary transition-colors disabled:opacity-50"
          >
            {reviewMode === "manual" ? <Hand size={16} /> : <Settings2 size={16} />}
            {reviewMode === "manual" ? tr("审查：手动·写完即停", "Review: Manual") : tr("审查：自动", "Review: Auto")}
          </button>
          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            disabled={deleting}
            className="flex items-center gap-2 px-5 py-2.5 text-sm font-bold bg-destructive/10 text-destructive rounded-xl hover:bg-destructive hover:text-white transition-colors border border-destructive/20 disabled:opacity-50"
          >
            {deleting ? <div className="w-4 h-4 border-2 border-destructive/20 border-t-destructive rounded-full animate-spin" /> : <Trash2 size={16} />}
            {deleting ? t("common.loading") : t("book.deleteBook")}
          </button>
        </div>
      </div>

      {reviewModeError && (
        <div role="alert" className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
          {tr(`审查模式同步提示：${reviewModeError}`, `Review mode warning: ${reviewModeError}`)}
        </div>
      )}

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
            type="button"
            onClick={() => void handleApproveAll()}
            disabled={approving}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 rounded-lg hover:bg-emerald-500/20 transition-colors border border-emerald-500/25 disabled:opacity-50"
          >
            {approving
              ? <div className="w-3.5 h-3.5 border-2 border-emerald-600/20 border-t-emerald-600 rounded-full animate-spin" />
              : <CheckCheck size={14} />}
            {t("book.approveAll")} ({reviewCount})
          </button>
        )}
        <button
          type="button"
          onClick={() => nav.toTruth(bookId)}
          className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-colors border border-border/50"
        >
          <Database size={14} />
          {t("book.truthFiles")}
        </button>
        <button
          type="button"
          onClick={() => nav.toAnalytics(bookId)}
          className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-colors border border-border/50"
        >
          <BarChart2 size={14} />
          {t("book.analytics")}
        </button>
        <button
          type="button"
          onClick={() => void handleEvaluate()}
          disabled={isBookActionPending("eval")}
          className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-colors border border-border/50 disabled:opacity-50"
        >
          <Search size={14} />
          {isBookActionPending("eval") ? t("common.loading") : t("book.evaluate")}
        </button>
        <button
          type="button"
          onClick={() => void handleConsolidate()}
          disabled={isBookActionPending("consolidate")}
          className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-colors border border-border/50 disabled:opacity-50"
        >
          <Database size={14} />
          {isBookActionPending("consolidate") ? t("common.loading") : t("book.consolidate")}
        </button>
        <button
          type="button"
          onClick={() => void handleReviseFoundation()}
          disabled={isBookActionPending("revise-foundation")}
          className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-colors border border-border/50 disabled:opacity-50"
        >
          <Sparkles size={14} />
          {isBookActionPending("revise-foundation") ? t("common.loading") : t("book.reviseFoundation")}
        </button>
        <button
          type="button"
          onClick={() => void handlePlan()}
          disabled={isBookActionPending("plan")}
          className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-colors border border-border/50 disabled:opacity-50"
        >
          <FileText size={14} />
          {isBookActionPending("plan") ? t("common.loading") : t("book.planNext")}
        </button>
        <button
          type="button"
          onClick={() => void handleCompose()}
          disabled={isBookActionPending("compose")}
          className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-colors border border-border/50 disabled:opacity-50"
        >
          <Wand2 size={14} />
          {isBookActionPending("compose") ? t("common.loading") : t("book.composeNext")}
        </button>
        <div className="flex flex-wrap items-center gap-2">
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
            type="button"
            onClick={() => void handleExportSave()}
            disabled={exporting}
            className="flex items-center gap-2 px-4 py-2 text-xs font-bold bg-secondary/50 text-muted-foreground rounded-lg hover:text-foreground hover:bg-secondary transition-colors border border-border/50 disabled:opacity-50"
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
            type="button"
            onClick={() => void handleSaveSettings()}
            disabled={savingSettings || !settingsView.canSave}
            title={!settingsView.canSave && settingsView.dirty ? tr("请填写有效的正整数", "Enter a valid positive integer") : undefined}
            className="flex items-center gap-2 px-4 py-2 text-sm font-bold bg-primary text-primary-foreground rounded-lg hover:opacity-95 transition-opacity disabled:opacity-50"
          >
            {savingSettings ? <div className="w-4 h-4 border-2 border-primary-foreground/20 border-t-primary-foreground rounded-full animate-spin" /> : <Save size={14} />}
            {savingSettings ? t("book.saving") : t("book.save")}
          </button>
          {(settingsView.wordCountInvalid || settingsView.targetChaptersInvalid) && (
            <span role="alert" className="text-xs font-medium text-destructive pb-2">
              {tr("每章字数与目标章节数必须为正整数", "Words per chapter and target chapters must be positive integers")}
            </span>
          )}
          {settingsSaved && !settingsView.dirty && (
            <span role="status" className="text-xs font-medium text-emerald-700 dark:text-emerald-400 pb-2">
              {tr("已保存设置", "Settings saved")}
            </span>
          )}
        </div>
      </div>

      {/* Chapters Table with search & pagination (50/page for 500–1,000+ chapters) */}
      <div className="paper-sheet rounded-2xl overflow-hidden border border-border/40 shadow-xl shadow-primary/5">
        {chapters.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-b border-border/40 bg-muted/20">
            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground/60" />
              <input
                type="search"
                value={chapterQuery}
                onChange={(e) => setChapterQuery(e.target.value)}
                placeholder={tr("按章号或标题筛选…", "Filter by # or title…")}
                aria-label={tr("筛选章节", "Filter chapters")}
                className="w-full rounded-lg border border-border/60 bg-background py-1.5 pl-8 pr-7 text-xs outline-none focus:border-primary/50"
              />
              {chapterQuery && (
                <button
                  type="button"
                  aria-label={tr("清空筛选", "Clear filter")}
                  onClick={() => setChapterQuery("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
              <span>
                {filteredChapters.length === 0
                  ? tr("0 条匹配", "0 matching")
                  : tr(
                    `第 ${pagedChapters.startIndex + 1}–${pagedChapters.endIndex} 章 / 共 ${filteredChapters.length} 章`,
                    `${pagedChapters.startIndex + 1}–${pagedChapters.endIndex} of ${filteredChapters.length}`,
                  )}
              </span>
              {pagedChapters.totalPages > 1 && (
                <div className="flex items-center gap-1 ml-2">
                  <button
                    type="button"
                    disabled={pagedChapters.page <= 1}
                    aria-label={tr("上一页", "Previous page")}
                    onClick={() => setChapterPage((p) => Math.max(1, p - 1))}
                    className="p-1 rounded border border-border/60 bg-card hover:bg-secondary disabled:opacity-40"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <span className="px-2 font-mono">{pagedChapters.page} / {pagedChapters.totalPages}</span>
                  <button
                    type="button"
                    disabled={pagedChapters.page >= pagedChapters.totalPages}
                    aria-label={tr("下一页", "Next page")}
                    onClick={() => setChapterPage((p) => Math.min(pagedChapters.totalPages, p + 1))}
                    className="p-1 rounded border border-border/60 bg-card hover:bg-secondary disabled:opacity-40"
                  >
                    <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="bg-muted/30 border-b border-border/50">
                <th className="text-left px-5 py-3.5 font-bold text-[11px] uppercase tracking-widest text-muted-foreground w-16">#</th>
                <th className="text-left px-5 py-3.5 font-bold text-[11px] uppercase tracking-widest text-muted-foreground">{t("book.manuscriptTitle")}</th>
                <th className="text-left px-5 py-3.5 font-bold text-[11px] uppercase tracking-widest text-muted-foreground w-24">{t("book.words")}</th>
                <th className="text-left px-5 py-3.5 font-bold text-[11px] uppercase tracking-widest text-muted-foreground w-32">{t("book.status")}</th>
                <th className="text-right px-5 py-3.5 font-bold text-[11px] uppercase tracking-widest text-muted-foreground">{t("book.curate")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30">
              {pagedChapters.items.map((ch) => (
                <tr key={ch.number} className="group hover:bg-primary/[0.02] transition-colors">
                  <td className="px-5 py-3.5 text-muted-foreground/70 font-mono text-xs">{ch.number.toString().padStart(2, "0")}</td>
                  <td className="px-5 py-3.5">
                    <button
                      type="button"
                      onClick={() => nav.toChapter(bookId, ch.number)}
                      className="font-serif text-lg font-medium hover:text-primary transition-colors text-left"
                    >
                      {ch.title || t("chapter.label").replace("{n}", String(ch.number))}
                    </button>
                  </td>
                  <td className="px-5 py-3.5 text-muted-foreground font-medium tabular-nums text-xs">{(ch.wordCount ?? 0).toLocaleString()}</td>
                  <td className="px-5 py-3.5">
                    <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold whitespace-nowrap ${STATUS_CONFIG[ch.status]?.color ?? "bg-muted text-muted-foreground"}`}>
                      {STATUS_CONFIG[ch.status]?.icon}
                      {translateChapterStatus(ch.status, t)}
                    </div>
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="flex gap-1.5 justify-end opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-within:opacity-100 transition-opacity">
                      {ch.status === "ready-for-review" && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleApproveChapter(ch.number)}
                            disabled={isChapterActionPending(ch.number, "approve")}
                            className="p-2 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-600 hover:text-white transition-colors shadow-sm disabled:opacity-50"
                            title={t("book.approve")}
                            aria-label={t("book.approve")}
                          >
                            <Check size={14} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRejectChapter(ch.number)}
                            disabled={isChapterActionPending(ch.number, "reject")}
                            className="p-2 rounded-lg bg-destructive/15 text-destructive hover:bg-destructive hover:text-white transition-colors shadow-sm disabled:opacity-50"
                            title={t("book.reject")}
                            aria-label={t("book.reject")}
                          >
                            <X size={14} />
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleAuditChapter(ch.number)}
                        disabled={isChapterActionPending(ch.number, "audit")}
                        className="p-2 rounded-lg bg-secondary text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors shadow-sm disabled:opacity-50"
                        title={t("book.audit")}
                        aria-label={t("book.audit")}
                      >
                        {isChapterActionPending(ch.number, "audit")
                          ? <div className="w-3.5 h-3.5 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" />
                          : <ShieldCheck size={14} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRewrite(ch.number)}
                        disabled={isChapterActionPending(ch.number, "rewrite")}
                        className="p-2 rounded-lg bg-secondary text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors shadow-sm disabled:opacity-50"
                        title={t("book.rewrite")}
                        aria-label={t("book.rewrite")}
                      >
                        {isChapterActionPending(ch.number, "rewrite")
                          ? <div className="w-3.5 h-3.5 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" />
                          : <RotateCcw size={14} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSync(ch.number)}
                        disabled={isChapterActionPending(ch.number, "sync") || ch.number !== latestPersistedChapter}
                        className="p-2 rounded-lg bg-secondary text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors shadow-sm disabled:opacity-50"
                        title={data?.book.language === "en" ? "Sync truth/state from edited chapter" : "根据已编辑章节同步 truth/state"}
                        aria-label={tr("同步状态", "Sync state")}
                      >
                        {isChapterActionPending(ch.number, "sync")
                          ? <div className="w-3.5 h-3.5 border-2 border-muted-foreground/20 border-t-muted-foreground rounded-full animate-spin" />
                          : <RefreshCw size={14} />}
                      </button>
                      {ch.status === "state-degraded" && (
                        <button
                          type="button"
                          onClick={() => void handleRepairState(ch.number)}
                          disabled={isBookActionPending(`repair-state-${ch.number}`)}
                          className="p-2 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 hover:bg-amber-600 hover:text-white transition-colors shadow-sm disabled:opacity-50"
                          title={t("book.repairState")}
                          aria-label={t("book.repairState")}
                        >
                          {isBookActionPending(`repair-state-${ch.number}`)
                            ? <div className="w-3.5 h-3.5 border-2 border-amber-600/20 border-t-amber-600 rounded-full animate-spin" />
                            : <Settings2 size={14} />}
                        </button>
                      )}
                      <select
                        disabled={isChapterActionPending(ch.number, "revise")}
                        value=""
                        onChange={(e) => {
                          const mode = e.target.value as ReviseMode;
                          if (mode) void handleRevise(ch.number, mode);
                        }}
                        className="px-2 py-1.5 text-[11px] font-bold rounded-lg bg-secondary text-muted-foreground border border-border/50 outline-none hover:text-primary hover:bg-primary/10 transition-colors disabled:opacity-50 cursor-pointer"
                        title={tr("AI 修订", "Revise with AI")}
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
              ))}
            </tbody>
          </table>
        </div>

        {chapters.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-full bg-muted/20 flex items-center justify-center mb-4">
              <FileText size={20} className="text-muted-foreground/40" />
            </div>
            <p className="text-sm italic font-serif text-muted-foreground">
              {t("book.noChapters")}
            </p>
          </div>
        ) : filteredChapters.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted-foreground">
            {tr(`没有匹配“${chapterQuery}”的章节。`, `No chapters match "${chapterQuery}".`)}
            <button type="button" onClick={() => setChapterQuery("")} className="ml-2 text-primary hover:underline">
              {tr("清空筛选", "Clear filter")}
            </button>
          </div>
        ) : null}
      </div>

      <ConfirmDialog
        open={confirmDeleteOpen}
        title={t("book.deleteBook")}
        message={t("book.confirmDelete")}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        variant="danger"
        onConfirm={() => void handleDeleteBook()}
        onCancel={() => setConfirmDeleteOpen(false)}
      />
    </div>
  );
}
