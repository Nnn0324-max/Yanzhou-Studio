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
  ChevronDown,
  Zap,
  FileText,
  CheckCheck,
  Database,
  Download,
  Search,
  Wand2,
  Check,
  X,
  ShieldCheck,
  RotateCcw,
  RefreshCw,
  Trash2,
  Save,
  Settings2,
  Loader2,
} from "lucide-react";
import { cn } from "../lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { StatusBadge, SkeletonRows, type StatusTone } from "../components/primitives";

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
    draft: () => t("chapter.drafted"),
    "needs-revision": () => t("chapter.needsRevision"),
    imported: () => t("chapter.imported"),
    "audit-failed": () => t("chapter.auditFailed"),
    "state-degraded": () => tr("状态降级", "State Degraded"),
  };
  return map[status]?.() ?? status;
}

function chapterStatusTone(status: string): StatusTone {
  switch (status) {
    case "approved": return "success";
    case "ready-for-review": return "warning";
    case "drafted":
    case "draft": return "neutral";
    case "needs-revision":
    case "audit-failed": return "danger";
    case "state-degraded": return "warning";
    case "imported": return "info";
    default: return "neutral";
  }
}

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

  if (loading && !data) {
    return <div className="pt-2"><SkeletonRows count={6} /></div>;
  }

  if (!data) return error
    ? <div role="alert" className="yz-notice yz-notice-danger">Error: {error}</div>
    : null;

  const { book, chapters } = data;
  const totalWords = chapters.reduce((sum, ch) => sum + (ch.wordCount ?? 0), 0);
  const reviewCount = chapters.filter((ch) => ch.status === "ready-for-review").length;
  const filteredChapters = filterChapters(chapters, chapterQuery);
  const pagedChapters = paginateChapters(filteredChapters, chapterPage, CHAPTERS_PAGE_SIZE);
  const settingsView = describeBookSettings(book, settingsDraft);

  const iconBtnClass = "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-40";

  return (
    <div className="space-y-3">
      {error && (
        <div role="alert" className="yz-notice yz-notice-danger">
          Error: {error}
        </div>
      )}

      {/* Title + primary action row */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-[20px] font-semibold leading-[1.3] text-foreground" title={book.title}>{book.title}</h1>
            {book.language === "en" && (
              <span className="shrink-0 rounded-[4px] border border-[var(--color-border-default)] px-1 text-xs text-muted-foreground">EN</span>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{localizeGenre(book.genre, uiLang)}</span>
            <span className="tabular-nums">{chapters.length} {t("dash.chapters")}</span>
            <span className="tabular-nums">{totalWords.toLocaleString()} {t("book.words")}</span>
            {book.fanficMode && <span className="text-accent-foreground">fanfic:{book.fanficMode}</span>}
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleWriteNext()}
            disabled={writing || drafting}
            className="yz-btn yz-btn-primary"
            data-action="book-write-next"
          >
            {writing ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Zap size={14} aria-hidden="true" />}
            {writing ? t("dash.writing") : t("book.writeNext")}
          </button>
          <button
            type="button"
            onClick={() => void handleDraft()}
            disabled={writing || drafting}
            className="yz-btn yz-btn-secondary"
          >
            {drafting && <Loader2 size={13} className="animate-spin" aria-hidden="true" />}
            {drafting ? t("book.drafting") : t("book.draftOnly")}
          </button>
          <button
            type="button"
            onClick={() => void handleToggleReviewMode()}
            disabled={reviewModePending}
            aria-pressed={reviewMode === "manual"}
            aria-label={reviewMode === "manual"
              ? tr("审查模式：当前手动，写完即停。点击切换为自动审查", "Review mode: manual. Click to switch to automatic review")
              : tr("审查模式：当前自动审查。点击切换为手动", "Review mode: automatic. Click to switch to manual")}
            title={reviewMode === "manual"
              ? tr("手动审查：写完即停，由你点 审稿/修订/通过（更快、更可控）。点此切回自动。", "Manual review: stop after drafting so you can audit/revise/approve. Click to switch to auto.")
              : tr("自动审查：写完自动审校并按需重写（更省心，但更慢）。点此切到手动·写完即停。", "Auto review: audit and revise automatically after drafting. Click to switch to manual.")}
            className="yz-btn yz-btn-outline"
          >
            {reviewMode === "manual" ? tr("审查：手动", "Review: Manual") : tr("审查：自动", "Review: Auto")}
          </button>

          <DropdownMenu>
            <DropdownMenuTrigger className="yz-btn yz-btn-outline" aria-label={tr("创作工具", "Writing tools")}>
              <span>{tr("创作工具", "Writing tools")}</span>
              <ChevronDown size={13} aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuItem disabled={isBookActionPending("eval")} onClick={() => void handleEvaluate()}>
                <Search size={14} />
                <span>{isBookActionPending("eval") ? t("common.loading") : t("book.evaluate")}</span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={isBookActionPending("consolidate")} onClick={() => void handleConsolidate()}>
                <Database size={14} />
                <span>{isBookActionPending("consolidate") ? t("common.loading") : t("book.consolidate")}</span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={isBookActionPending("revise-foundation")} onClick={() => void handleReviseFoundation()}>
                <FileText size={14} />
                <span>{isBookActionPending("revise-foundation") ? t("common.loading") : t("book.reviseFoundation")}</span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={isBookActionPending("plan")} onClick={() => void handlePlan()}>
                <FileText size={14} />
                <span>{isBookActionPending("plan") ? t("common.loading") : t("book.planNext")}</span>
              </DropdownMenuItem>
              <DropdownMenuItem disabled={isBookActionPending("compose")} onClick={() => void handleCompose()}>
                <Wand2 size={14} />
                <span>{isBookActionPending("compose") ? t("common.loading") : t("book.composeNext")}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <button
            type="button"
            onClick={() => setConfirmDeleteOpen(true)}
            disabled={deleting}
            className="yz-btn yz-btn-ghost text-danger-text hover:bg-[var(--color-status-danger-surface)]"
          >
            {deleting ? t("common.loading") : t("book.deleteBook")}
          </button>
        </div>
      </div>

      {reviewModeError && (
        <div role="alert" className="yz-notice yz-notice-warning">
          {tr(`审查模式同步提示：${reviewModeError}`, `Review mode warning: ${reviewModeError}`)}
        </div>
      )}

      {(writing || drafting || activity.lastError) && (
        <div
          role="status"
          className={activity.lastError ? "yz-notice yz-notice-danger" : "rounded-md border border-[var(--color-border-subtle)] bg-selected px-3 py-1.5 text-xs text-accent-foreground"}
        >
          {activity.lastError ? (
            <span>{t("book.pipelineFailed")}: {activity.lastError}</span>
          ) : writing ? (
            <span>{t("book.pipelineWriting")}</span>
          ) : (
            <span>{t("book.pipelineDrafting")}</span>
          )}
        </div>
      )}

      {/* Compact inline book parameters strip (no card-in-card) */}
      <section aria-label={t("book.settings")} className="rounded-lg border border-[var(--color-border-subtle)] bg-rail px-3 py-2.5">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="flex flex-col gap-1">
            <label htmlFor="book-setting-wordcount" className="text-xs font-medium text-muted-foreground">{t("create.wordsPerChapter")}</label>
            <input
              id="book-setting-wordcount"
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
              className="yz-input w-28 tabular-nums"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="book-setting-target" className="text-xs font-medium text-muted-foreground">{t("create.targetChapters")}</label>
            <input
              id="book-setting-target"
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
              className="yz-input w-24 tabular-nums"
            />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="book-setting-status" className="text-xs font-medium text-muted-foreground">{t("book.status")}</label>
            <select
              id="book-setting-status"
              value={settingsView.statusValue}
              onChange={(e) => {
                setSettingsSaved(false);
                setSettingsDraft((draft) => ({ ...draft, status: e.target.value as BookStatus }));
              }}
              disabled={savingSettings}
              className="yz-input h-8 w-28"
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
            className="yz-btn yz-btn-secondary h-8"
          >
            {savingSettings ? t("book.saving") : t("book.save")}
          </button>
          <div className="flex min-h-5 items-center text-xs" aria-live="off">
            {(settingsView.wordCountInvalid || settingsView.targetChaptersInvalid) ? (
              <span role="alert" className="text-danger-text">
                {tr("每章字数与目标章节数必须为正整数", "Words per chapter and target chapters must be positive integers")}
              </span>
            ) : settingsSaved && !settingsView.dirty ? (
              <span role="status" className="text-[var(--color-status-success-text)]">
                {tr("已保存设置", "Settings saved")}
              </span>
            ) : null}
          </div>
        </div>
      </section>

      {/* Chapters ledger */}
      <section aria-label={t("book.manuscriptTitle")} className="overflow-hidden rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            {chapters.length > 0 && (
              <div className="relative w-48 sm:w-56">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <input
                  type="search"
                  value={chapterQuery}
                  onChange={(e) => setChapterQuery(e.target.value)}
                  placeholder={tr("按章号或标题筛选…", "Filter by # or title…")}
                  aria-label={tr("筛选章节", "Filter chapters")}
                  className="yz-input h-7 pl-8 pr-7 text-xs"
                />
                {chapterQuery && (
                  <button
                    type="button"
                    aria-label={tr("清空筛选", "Clear filter")}
                    title={tr("清空筛选", "Clear filter")}
                    onClick={() => setChapterQuery("")}
                    className="absolute right-1.5 top-1/2 flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            {reviewCount > 0 && (
              <button
                type="button"
                onClick={() => void handleApproveAll()}
                disabled={approving}
                className="yz-btn yz-btn-secondary h-7 text-xs"
              >
                {approving ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <CheckCheck size={13} aria-hidden="true" />}
                {t("book.approveAll")} ({reviewCount})
              </button>
            )}
          </div>

          {/* Export controls (native select kept with txt/md/epub/docx options) */}
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="book-export-format" className="sr-only">{tr("导出格式", "Export format")}</label>
            <select
              id="book-export-format"
              aria-label={tr("导出格式", "Export format")}
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value as ExportFormat)}
              className="yz-input h-7 w-auto text-xs"
            >
              <option value="txt">TXT</option>
              <option value="md">MD</option>
              <option value="epub">EPUB</option>
              <option value="docx">Word (.docx)</option>
            </select>
            <label className="inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={exportApprovedOnly}
                onChange={(e) => setExportApprovedOnly(e.target.checked)}
              />
              {t("book.approvedOnly")}
            </label>
            <button
              type="button"
              onClick={() => void handleExportSave()}
              disabled={exporting}
              className="yz-btn yz-btn-secondary h-7 text-xs"
              data-action="chapter-export"
            >
              <Download size={13} aria-hidden="true" />
              {t("book.export")}
            </button>
          </div>
        </div>

        {chapters.length > 0 && (
          <div className="overflow-x-auto">
            <table className="yz-table w-full table-fixed">
              <colgroup>
                <col className="w-12" />
                <col />
                <col className="w-20" />
                <col className="w-24" />
                <col className="w-[256px]" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="px-2">#</th>
                  <th scope="col">{t("book.manuscriptTitle")}</th>
                  <th scope="col" className="num">{t("book.words")}</th>
                  <th scope="col">{t("book.status")}</th>
                  <th scope="col" className="px-2 text-right">{t("book.curate")}</th>
                </tr>
              </thead>
              <tbody>
                {pagedChapters.items.map((ch) => (
                  <tr key={ch.number} className="transition-colors hover:bg-[var(--color-action-secondary)]/40">
                    <td className="px-2 font-mono text-xs tabular-nums text-muted-foreground">{ch.number.toString().padStart(2, "0")}</td>
                    <td className="px-3 py-1.5">
                      <button
                        type="button"
                        onClick={() => nav.toChapter(bookId, ch.number)}
                        title={ch.title || t("chapter.label").replace("{n}", String(ch.number))}
                        className="block w-full truncate text-left text-[13px] font-medium text-foreground transition-colors hover:text-ink-accent"
                      >
                        {ch.title || t("chapter.label").replace("{n}", String(ch.number))}
                      </button>
                    </td>
                    <td className="num px-2 text-xs text-muted-foreground">{(ch.wordCount ?? 0).toLocaleString()}</td>
                    <td className="px-2">
                      <StatusBadge tone={chapterStatusTone(ch.status)}>{translateChapterStatus(ch.status, t)}</StatusBadge>
                    </td>
                    <td className="px-2 py-1.5 text-right">
                      <div className="flex items-center justify-end gap-0.5 whitespace-nowrap">
                        {ch.status === "ready-for-review" && (
                          <>
                            <button
                              type="button"
                              onClick={() => void handleApproveChapter(ch.number)}
                              disabled={isChapterActionPending(ch.number, "approve")}
                              className={cn(iconBtnClass, "text-[var(--color-status-success-text)]")}
                              title={t("book.approve")}
                              aria-label={t("book.approve")}
                            >
                              <Check size={14} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRejectChapter(ch.number)}
                              disabled={isChapterActionPending(ch.number, "reject")}
                              className={cn(iconBtnClass, "text-danger-text")}
                              title={t("book.reject")}
                              aria-label={t("book.reject")}
                            >
                              <X size={14} aria-hidden="true" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleAuditChapter(ch.number)}
                          disabled={isChapterActionPending(ch.number, "audit")}
                          className={iconBtnClass}
                          title={t("book.audit")}
                          aria-label={t("book.audit")}
                        >
                          {isChapterActionPending(ch.number, "audit")
                            ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                            : <ShieldCheck size={14} aria-hidden="true" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRewrite(ch.number)}
                          disabled={isChapterActionPending(ch.number, "rewrite")}
                          className={iconBtnClass}
                          title={t("book.rewrite")}
                          aria-label={t("book.rewrite")}
                        >
                          {isChapterActionPending(ch.number, "rewrite")
                            ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                            : <RotateCcw size={14} aria-hidden="true" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleSync(ch.number)}
                          disabled={isChapterActionPending(ch.number, "sync") || ch.number !== latestPersistedChapter}
                          className={iconBtnClass}
                          title={data?.book.language === "en" ? "Sync truth/state from edited chapter" : "根据已编辑章节同步 truth/state"}
                          aria-label={tr("同步状态", "Sync state")}
                        >
                          {isChapterActionPending(ch.number, "sync")
                            ? <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                            : <RefreshCw size={14} aria-hidden="true" />}
                        </button>
                        {ch.status === "state-degraded" && (
                          <button
                            type="button"
                            onClick={() => void handleRepairState(ch.number)}
                            disabled={isBookActionPending(`repair-state-${ch.number}`)}
                            className={cn(iconBtnClass, "text-[var(--color-status-warning-text)]")}
                            title={t("book.repairState")}
                            aria-label={t("book.repairState")}
                          >
                            <Settings2 size={14} aria-hidden="true" />
                          </button>
                        )}
                        <label className="sr-only" htmlFor={`revise-select-${ch.number}`}>{tr("AI 修订", "Revise with AI")} {ch.number}</label>
                        <select
                          id={`revise-select-${ch.number}`}
                          disabled={isChapterActionPending(ch.number, "revise")}
                          value=""
                          onChange={(e) => {
                            const mode = e.target.value as ReviseMode;
                            if (mode) void handleRevise(ch.number, mode);
                          }}
                          className="ml-0.5 h-7 w-[74px] shrink-0 rounded-md border border-input bg-[var(--color-surface-raised)] px-1 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
                          title={tr("AI 修订", "Revise with AI")}
                          aria-label={tr("AI 修订", "Revise with AI") + ` ${ch.number}`}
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
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] px-3 py-2 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {chapters.length === 0
              ? t("book.noChapters")
              : filteredChapters.length === 0
                ? tr("0 条匹配", "0 matching")
                : tr(
                  `第 ${pagedChapters.startIndex + 1}–${pagedChapters.endIndex} 章 / 共 ${filteredChapters.length} 章`,
                  `${pagedChapters.startIndex + 1}–${pagedChapters.endIndex} of ${filteredChapters.length}`,
                )}
          </span>
          {pagedChapters.totalPages > 1 && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={pagedChapters.page <= 1}
                aria-label={tr("上一页", "Previous page")}
                title={tr("上一页", "Previous page")}
                onClick={() => setChapterPage((p) => Math.max(1, p - 1))}
                className="inline-flex size-7 items-center justify-center rounded-md border border-input bg-[var(--color-surface-raised)] text-foreground hover:bg-secondary disabled:opacity-40"
              >
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <span className="min-w-16 text-center font-mono tabular-nums">{pagedChapters.page} / {pagedChapters.totalPages}</span>
              <button
                type="button"
                disabled={pagedChapters.page >= pagedChapters.totalPages}
                aria-label={tr("下一页", "Next page")}
                title={tr("下一页", "Next page")}
                onClick={() => setChapterPage((p) => Math.min(pagedChapters.totalPages, p + 1))}
                className="inline-flex size-7 items-center justify-center rounded-md border border-input bg-[var(--color-surface-raised)] text-foreground hover:bg-secondary disabled:opacity-40"
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {chapters.length > 0 && filteredChapters.length === 0 && (
          <div className="border-t border-[var(--color-border-subtle)] px-3 py-4 text-xs text-muted-foreground">
            {tr(`没有匹配“${chapterQuery}”的章节。`, `No chapters match "${chapterQuery}".`)}
            <button type="button" onClick={() => setChapterQuery("")} className="ml-2 text-ink-accent hover:underline">
              {tr("清空筛选", "Clear filter")}
            </button>
          </div>
        )}
      </section>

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
