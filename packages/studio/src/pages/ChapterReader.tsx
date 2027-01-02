import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  deriveInvalidationPaths,
  fetchJson,
  invalidateApiPaths,
  postApi,
  putApi,
  useApi,
} from "../hooks/use-api";
import { useSSESubscription, type SSEMessage } from "../hooks/use-sse";
import type { Theme } from "../hooks/use-theme";
import type { TFunction } from "../hooks/use-i18n";
import { tr } from "../lib/app-language";
import { ChapterWorkspacePanel } from "../components/ChapterWorkspacePanel";
import { ParagraphEditor, type ParagraphSelectionInfo } from "../components/ParagraphEditor";
import { ModelQuickTrigger } from "../components/ModelQuickSwitcher";
import { SegmentedPill } from "../components/SegmentedPill";
import { useModelSwitcherStore } from "../store/model-switcher";
import { useTaskCenterStore } from "../store/task-center";
import { notify } from "../store/ui-feedback";
import { SkeletonRows } from "../components/primitives";
import {
  UserEditHistory,
  applyParagraphSuggestion,
  clearLocalChapterDraft,
  confirmAllBlocksAsSaved,
  countBlocksMetrics,
  createParagraphId,
  extractChapterProseFromPreview,
  finalizeStreamingBlocks,
  findEarlierEditedParagraphIndex,
  insertParagraphAfter,
  loadLocalChapterDraft,
  mergeStreamIntoBlocks,
  parseChapterToBlocks,
  removeParagraphBlock,
  saveLocalChapterDraft,
  serializeBlocksToMarkdown,
  updateParagraphByUser,
  type ParagraphBlock,
  type ParagraphSuggestion,
} from "../lib/paragraph-blocks";
import {
  getChapterModelHistory,
  getChapterScrollPosition,
  loadAiRailPref,
  recordBookChapterVisit,
  recordChapterModelUsage,
  recordChapterScrollPosition,
  saveAiRailPref,
} from "../lib/reading-memory";
import { cn } from "../lib/utils";
import {
  AlertTriangle,
  ArrowDown,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileText,
  Loader2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PanelLeft,
  PanelRight,
  Plus,
  RefreshCw,
  Save,
  Square,
  Undo2,
  X,
} from "lucide-react";

interface ChapterData {
  readonly chapterNumber: number;
  readonly filename: string;
  readonly content: string;
  readonly sha256?: string;
}

interface BookDetailSummary {
  readonly book: {
    readonly id: string;
    readonly title: string;
    readonly genre: string;
    readonly chapterWordCount: number;
  };
  readonly chapters: ReadonlyArray<{
    readonly number: number;
    readonly title: string;
    readonly status: string;
    readonly wordCount: number;
  }>;
  readonly nextChapter: number;
}

interface DraftPayload {
  readonly content: string | null;
  readonly baseSha256?: string | null;
  readonly savedAt?: number | null;
}

interface AuditIssueItem {
  readonly severity: "critical" | "warning" | "info";
  readonly category: string;
  readonly description: string;
  readonly suggestion?: string;
}

interface AuditResponse {
  readonly passed: boolean;
  readonly overallScore?: number;
  readonly summary?: string;
  readonly issues: ReadonlyArray<AuditIssueItem>;
}

interface TruthListResponse {
  readonly files?: ReadonlyArray<{ readonly name: string; readonly content?: string }>;
}

interface Nav {
  toBook: (id: string) => void;
  toDashboard: () => void;
  toChapter?: (bookId: string, chapterNumber: number) => void;
  toTruth?: (bookId: string) => void;
}

const DRAFT_DEBOUNCE_MS = 600;

type RewriteMode = "polish" | "expand" | "tighten" | "conflict";
const REWRITE_MODES: ReadonlyArray<{ readonly id: RewriteMode; readonly label: string; readonly labelEn: string }> = [
  { id: "polish", label: "润色", labelEn: "Polish" },
  { id: "expand", label: "扩写", labelEn: "Expand" },
  { id: "tighten", label: "精简", labelEn: "Tighten" },
  { id: "conflict", label: "强化冲突", labelEn: "Conflict" },
];

function formatSavedTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min > 0 ? `${min}分${String(rem).padStart(2, "0")}秒` : `${rem}秒`;
}

export function ChapterReader({
  bookId,
  chapterNumber,
  nav,
  theme: _theme,
  t,
  active = true,
}: {
  bookId: string;
  chapterNumber: number;
  nav: Nav;
  theme: Theme;
  t: TFunction;
  active?: boolean;
}) {
  const encodedBookId = encodeURIComponent(bookId);
  const chapterApiPath = `/books/${encodedBookId}/chapters/${chapterNumber}`;
  const draftUrl = `/desktop/drafts/${encodedBookId}/${chapterNumber}`;
  const workspaceUrl = `/books/${encodedBookId}/chapters/${chapterNumber}/workspace`;

  const { data, loading, error, refetch } = useApi<ChapterData>(chapterApiPath);
  const { data: bookDetail, refetch: refetchBookDetail } = useApi<BookDetailSummary>(`/books/${encodedBookId}`);
  const { data: workspaceData, refetch: refetchWorkspace } = useApi<{ brief: string; plan: string | null }>(workspaceUrl);
  const { data: truthIndex } = useApi<TruthListResponse>(`/books/${encodedBookId}/truth`);

  // Model switcher state
  const activeEngineLabel = useModelSwitcherStore((s) => s.activeEngineLabel);
  const activeModelLabel = useModelSwitcherStore((s) => s.activeModelLabel);
  const activeModel = useModelSwitcherStore((s) => s.activeModel);
  const activeService = useModelSwitcherStore((s) => s.activeService);
  const activeSupportsStreaming = useModelSwitcherStore((s) => s.activeSupportsStreaming);
  const setModelSwitcherOpen = useModelSwitcherStore((s) => s.setOpen);
  const tasks = useTaskCenterStore((s) => s.tasks);

  const currentModelDisplay = activeModelLabel && activeModelLabel !== "内核默认模型"
    ? `${activeEngineLabel} · ${activeModelLabel}`
    : activeEngineLabel;

  // Document paragraph state (Stage 1)
  const [chapterTitle, setChapterTitle] = useState(`第 ${chapterNumber} 章`);
  const [titlePrefix, setTitlePrefix] = useState("# ");
  const [blocks, setBlocks] = useState<ReadonlyArray<ParagraphBlock>>([]);
  const [activeParagraphId, setActiveParagraphId] = useState<string | null>(null);
  const [activeCaret, setActiveCaret] = useState<{ paragraphId: string; index: number; offset: number } | null>(null);
  const [selection, setSelection] = useState<ParagraphSelectionInfo | null>(null);
  const [hydrated, setHydrated] = useState(false);

  // Chapter intent ("本章意图")
  const [chapterIntent, setChapterIntent] = useState("");
  const [, setIntentSaving] = useState(false);

  // Reading typography (default: Songti 宋体 per Stage 4)
  const [readingFont, setReadingFont] = useState<"serif" | "sans">(() => {
    try {
      const saved = window.localStorage.getItem("yanzhou:ui:reading-font-v2");
      return saved === "sans" ? "sans" : "serif";
    } catch {
      return "serif";
    }
  });
  const switchReadingFont = useCallback((next: "serif" | "sans") => {
    setReadingFont(next);
    try {
      window.localStorage.setItem("yanzhou:ui:reading-font-v2", next);
    } catch {
      // ignore
    }
  }, []);

  // Layout state (Floating Left Chapter Island + Right Collapsible & Resizable AI Island)
  const [focusMode, setFocusMode] = useState(false);
  const [dirOpen, setDirOpen] = useState(true);
  const [dockMoreOpen, setDockMoreOpen] = useState(false);
  const dockMoreRef = useRef<HTMLDivElement>(null);
  const initialRail = useMemo(() => loadAiRailPref(), []);
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440,
  );
  const userToggledRailRef = useRef(false);
  const [aiRailOpen, setAiRailOpen] = useState(() =>
    typeof window !== "undefined" && window.innerWidth <= 1300 ? false : initialRail.open,
  );
  const [aiRailWidth, setAiRailWidth] = useState(initialRail.width);
  const [aiTab, setAiTab] = useState<"assist" | "truth" | "versions">("assist");
  const draggingRailRef = useRef(false);

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setViewportWidth(w);
      if (w <= 1300 && !userToggledRailRef.current) {
        setAiRailOpen(false);
      } else if (w > 1300 && !userToggledRailRef.current && initialRail.open) {
        setAiRailOpen(true);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [initialRail.open]);

  useEffect(() => {
    if (!dockMoreOpen) return undefined;
    const onDown = (e: MouseEvent) => {
      if (dockMoreRef.current && !dockMoreRef.current.contains(e.target as Node)) {
        setDockMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDockMoreOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [dockMoreOpen]);

  // Autosave & finalize state
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [settlePreviewOpen, setSettlePreviewOpen] = useState(false);
  const [settleChanges, setSettleChanges] = useState<Array<{ file: string; summary: string; checked: boolean; content?: string }>>([]);

  // Streaming & generation state
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [genStartTime, setGenStartTime] = useState<number | null>(null);
  const [genElapsedNow, setGenElapsedNow] = useState(() => Date.now());
  const [genPhaseLabel, setGenPhaseLabel] = useState<string>("");
  const [genError, setGenError] = useState<string | null>(null);
  const [followLatest, setFollowLatest] = useState(true);
  const [paperScrolled, setPaperScrolled] = useState(false);
  const [showRewriteTrailingBanner, setShowRewriteTrailingBanner] = useState(false);
  const [rewritingTrailing, setRewritingTrailing] = useState(false);

  // Review suggestions (Stage 1: paragraph-level, non-destructive)
  const [auditing, setAuditing] = useState(false);
  const [auditSummary, setAuditSummary] = useState<{ score?: number; passed?: boolean; summary?: string } | null>(null);
  const [suggestions, setSuggestions] = useState<ReadonlyArray<ParagraphSuggestion>>([]);

  // Multi-model side-by-side compare (Stage 2)
  const [compareDraft, setCompareDraft] = useState<{
    readonly modelLabel: string;
    readonly content: string;
    readonly generating: boolean;
    readonly error?: string;
  } | null>(null);

  // Right AI bar inline assist & truth viewer
  const [aiPrompt, setAiPrompt] = useState("");
  const [aiBusyMode, setAiBusyMode] = useState<RewriteMode | "custom" | "continue" | null>(null);
  const [aiPreviewResult, setAiPreviewResult] = useState<{
    readonly text: string;
    readonly model: string;
    readonly targetParagraphId?: string;
    readonly start?: number;
    readonly end?: number;
    readonly kind: "replace" | "append";
  } | null>(null);
  const [selectedTruthFile, setSelectedTruthFile] = useState<string>("outline/story_frame.md");
  const [truthFileText, setTruthFileText] = useState<string>("");
  const [truthSaving, setTruthSaving] = useState(false);
  const [workspaceRevision, setWorkspaceRevision] = useState(0);

  // Refs for zero-jitter rAF batching, undo stack, autosave, and scroll preservation
  const blocksRef = useRef<ReadonlyArray<ParagraphBlock>>([]);
  blocksRef.current = blocks;
  const titleRef = useRef(chapterTitle);
  titleRef.current = chapterTitle;
  const titlePrefixRef = useRef(titlePrefix);
  titlePrefixRef.current = titlePrefix;
  const baseShaRef = useRef<string | undefined>(undefined);
  const streamStartIndexRef = useRef(0);
  const pendingStreamTextRef = useRef<string | null>(null);
  const streamRafRef = useRef<number | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const paperScrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map());
  const undoHistoryRef = useRef<UserEditHistory>(new UserEditHistory(150));
  const abortControllerRef = useRef<AbortController | null>(null);
  const followLatestRef = useRef(followLatest);
  followLatestRef.current = followLatest;

  const registerTextareaRef = useCallback((paragraphId: string, el: HTMLTextAreaElement | null) => {
    if (el) textareaRefs.current.set(paragraphId, el);
    else textareaRefs.current.delete(paragraphId);
  }, []);

  // Remember chapter visit per book (Stage 4)
  useEffect(() => {
    if (active) {
      recordBookChapterVisit(bookId, chapterNumber);
    }
  }, [active, bookId, chapterNumber]);

  // Sync workspace brief -> chapterIntent
  useEffect(() => {
    if (workspaceData && typeof workspaceData.brief === "string") {
      setChapterIntent(workspaceData.brief);
    }
  }, [workspaceData]);

  // Persist AI rail preferences
  useEffect(() => {
    saveAiRailPref({ open: aiRailOpen, width: aiRailWidth });
  }, [aiRailOpen, aiRailWidth]);

  // Hydrate chapter from disk + server/local unfinalized draft (Stage 1 recovery after restart)
  useEffect(() => {
    let cancelled = false;
    setHydrated(false);
    setSuggestions([]);
    setAuditSummary(null);
    setCompareDraft(null);
    setShowRewriteTrailingBanner(false);
    setGenError(null);
    setAiPreviewResult(null);
    undoHistoryRef.current.clear();

    const loadInitial = async () => {
      const localDraft = loadLocalChapterDraft(bookId, chapterNumber);
      const serverDraft = await fetchJson<DraftPayload>(draftUrl).catch(() => null);
      if (cancelled) return;

      const diskContent = data?.content ?? "";
      baseShaRef.current = data?.sha256;

      // 优先恢复未定稿本地分块草稿（保留 editedByUser 与 ai-unconfirmed 状态）
      const localNewer = localDraft
        && localDraft.blocks.length > 0
        && (!serverDraft?.savedAt || localDraft.savedAt >= serverDraft.savedAt);

      if (localNewer && localDraft) {
        setChapterTitle(localDraft.title || `第 ${chapterNumber} 章`);
        setTitlePrefix(localDraft.titlePrefix || "# ");
        setBlocks(finalizeStreamingBlocks(localDraft.blocks));
        setLastSavedAt(localDraft.savedAt);
        setSaveState("saved");
        setHydrated(true);
      } else if (serverDraft?.content && serverDraft.content !== diskContent) {
        const parsed = parseChapterToBlocks(serverDraft.content, {
          defaultTitle: `第 ${chapterNumber} 章`,
          source: "ai-unconfirmed",
        });
        setChapterTitle(parsed.title || `第 ${chapterNumber} 章`);
        setTitlePrefix(parsed.titlePrefix || "# ");
        setBlocks(parsed.paragraphs);
        if (serverDraft.savedAt) setLastSavedAt(serverDraft.savedAt);
        setSaveState("saved");
        setHydrated(true);
      } else if (diskContent) {
        const parsed = parseChapterToBlocks(diskContent, {
          defaultTitle: `第 ${chapterNumber} 章`,
          source: "saved",
        });
        setChapterTitle(parsed.title || `第 ${chapterNumber} 章`);
        setTitlePrefix(parsed.titlePrefix || "# ");
        setBlocks(parsed.paragraphs);
        setHydrated(true);
      } else if (!loading) {
        setChapterTitle(`第 ${chapterNumber} 章`);
        setTitlePrefix("# ");
        setBlocks([]);
        setHydrated(true);
      }
    };

    void loadInitial();
    return () => {
      cancelled = true;
    };
  }, [bookId, chapterNumber, data?.content, data?.sha256, draftUrl, loading]);

  // Restore scroll position for this book & chapter once hydrated (Stage 4)
  useEffect(() => {
    if (!hydrated || !active) return;
    const savedTop = getChapterScrollPosition(bookId, chapterNumber);
    if (savedTop > 0 && paperScrollRef.current) {
      const el = paperScrollRef.current;
      window.requestAnimationFrame(() => {
        el.scrollTop = savedTop;
      });
    }
  }, [hydrated, active, bookId, chapterNumber]);

  // Load selected truth file in right rail
  useEffect(() => {
    if (!aiRailOpen || aiTab !== "truth" || !selectedTruthFile) return;
    let cancelled = false;
    void fetchJson<{ content?: string }>(`/books/${encodedBookId}/truth/${selectedTruthFile}`)
      .then((res) => {
        if (!cancelled) setTruthFileText(res.content ?? "");
      })
      .catch(() => {
        if (!cancelled) setTruthFileText("");
      });
    return () => {
      cancelled = true;
    };
  }, [aiRailOpen, aiTab, encodedBookId, selectedTruthFile]);

  // Tick elapsed time while generating
  useEffect(() => {
    if (!isGenerating) return undefined;
    const timer = window.setInterval(() => setGenElapsedNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [isGenerating]);

  // Auto-save draft within 1s (600ms debounce) -> localStorage + backend draft endpoint
  const flushDraftSave = useCallback((
    nextBlocks: ReadonlyArray<ParagraphBlock>,
    nextTitle: string,
    unfinalized = true,
  ) => {
    const savedAt = Date.now();
    saveLocalChapterDraft({
      version: 1,
      bookId,
      chapterNumber,
      title: nextTitle,
      titlePrefix: titlePrefixRef.current,
      blocks: nextBlocks,
      baseSha256: baseShaRef.current ?? null,
      savedAt,
      model: currentModelDisplay,
      unfinalized,
    });

    const markdown = serializeBlocksToMarkdown(nextTitle, nextBlocks, titlePrefixRef.current);
    setSaveState("saving");
    void fetchJson(draftUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: markdown,
        ...(baseShaRef.current ? { baseSha256: baseShaRef.current } : {}),
        savedAt,
      }),
    })
      .then(() => {
        setLastSavedAt(savedAt);
        setSaveState("saved");
      })
      .catch(() => {
        // 本地 localStorage 已保存成功，不丢字
        setLastSavedAt(savedAt);
        setSaveState("saved");
      });
  }, [bookId, chapterNumber, currentModelDisplay, draftUrl]);

  const scheduleDraftSave = useCallback((nextBlocks?: ReadonlyArray<ParagraphBlock>, nextTitle?: string) => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      flushDraftSave(nextBlocks ?? blocksRef.current, nextTitle ?? titleRef.current, true);
    }, DRAFT_DEBOUNCE_MS);
  }, [flushDraftSave]);

  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      if (streamRafRef.current !== null) {
        window.cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }
    };
  }, []);

  // rAF-batched streaming flush (Stage 1: 20k chars smooth, zero cursor/scroll disturbance)
  const flushStreamedText = useCallback((rawText: string, isStillStreaming = true) => {
    pendingStreamTextRef.current = rawText;
    if (streamRafRef.current !== null) return;
    streamRafRef.current = window.requestAnimationFrame(() => {
      streamRafRef.current = null;
      const latestText = pendingStreamTextRef.current;
      if (latestText === null) return;

      setBlocks((prev) => {
        const merged = mergeStreamIntoBlocks(prev, latestText, {
          streamStartIndex: streamStartIndexRef.current,
          isStreaming: isStillStreaming,
          model: currentModelDisplay,
        });
        if (merged.extractedTitle && (!titleRef.current || titleRef.current === `第 ${chapterNumber} 章`)) {
          setChapterTitle(merged.extractedTitle);
        }
        return merged.changed ? merged.blocks : prev;
      });

      // 只有停留在底部时才自动跟随
      if (followLatestRef.current && paperScrollRef.current) {
        const el = paperScrollRef.current;
        el.scrollTop = el.scrollHeight;
      }
    });
  }, [chapterNumber, currentModelDisplay]);

  // Listen to SSE events for live streaming text & stage updates (Stage 1)
  useSSESubscription(useCallback((message: SSEMessage) => {
    if (!activeTaskId && !isGenerating) return;

    if (message.event === "task:preview") {
      const payload = message.data as {
        taskId?: string;
        executionId?: string;
        text?: string;
        content?: string;
        delta?: string;
      } | null;
      const tid = payload?.taskId ?? payload?.executionId;
      if (activeTaskId && tid && tid !== activeTaskId) return;
      const nextText = typeof payload?.text === "string"
        ? payload.text
        : typeof payload?.content === "string"
          ? payload.content
          : "";
      if (nextText) {
        const extracted = extractChapterProseFromPreview(nextText);
        if (extracted.isPlannerPhase) {
          setGenPhaseLabel(tr("正在规划本章大纲与场景节奏…", "Planning chapter beats & pacing…"));
        } else if (extracted.prose) {
          setGenPhaseLabel(tr("正在流式撰写正文（已完成段落可直接修改）…", "Streaming prose (completed paragraphs editable)…"));
          flushStreamedText(extracted.prose, true);
        }
      }
      return;
    }

    if (message.event === "agent:phase" || message.event === "llm:progress") {
      const payload = message.data as { executionId?: string; label?: string; phase?: string; totalChars?: number } | null;
      if (activeTaskId && payload?.executionId && payload.executionId !== activeTaskId) return;
      if (payload?.label) {
        setGenPhaseLabel(
          payload.label === "等待模型"
            ? tr("正在续写 · 等待响应", "Drafting…")
            : payload.label,
        );
      } else if (payload?.totalChars) {
        setGenPhaseLabel(tr(`已产出 ${payload.totalChars} 字`, `${payload.totalChars} chars`));
      }
      return;
    }

    if (message.event === "draft:complete" || message.event === "write:complete") {
      const payload = message.data as { bookId?: string; chapterNumber?: number } | null;
      if (payload?.bookId !== bookId) return;
      setIsGenerating(false);
      setActiveTaskId(null);
      setGenPhaseLabel("");

      // 合并落盘正文时严格保护用户已改段落
      const targetNum = payload.chapterNumber ?? chapterNumber;
      void fetchJson<ChapterData>(`/books/${encodedBookId}/chapters/${targetNum}`)
        .then((fresh) => {
          baseShaRef.current = fresh.sha256;
          const parsed = parseChapterToBlocks(fresh.content, {
            defaultTitle: `第 ${targetNum} 章`,
            previousBlocks: blocksRef.current,
            source: "ai-unconfirmed",
            model: currentModelDisplay,
          });
          setChapterTitle(parsed.title || titleRef.current);
          const finalized = finalizeStreamingBlocks(parsed.paragraphs);
          setBlocks(finalized);
          flushDraftSave(finalized, parsed.title || titleRef.current, true);
          recordChapterModelUsage(bookId, targetNum, {
            engineLabel: activeEngineLabel,
            model: activeModel || activeModelLabel || "default",
            service: activeService,
            savedAt: Date.now(),
            label: "生成章节",
          });
          if (findEarlierEditedParagraphIndex(finalized) >= 0) {
            setShowRewriteTrailingBanner(true);
          }
          void refetchBookDetail({ force: true, background: true });
        })
        .catch(() => {
          setBlocks((prev) => finalizeStreamingBlocks(prev));
        });
      return;
    }

    if (message.event === "draft:error" || message.event === "write:error") {
      const payload = message.data as { bookId?: string; error?: string; cancelled?: boolean } | null;
      if (payload?.bookId !== bookId) return;
      setIsGenerating(false);
      setActiveTaskId(null);
      setGenPhaseLabel("");
      // 保留全部已生成内容并立刻落盘草稿
      setBlocks((prev) => {
        const preserved = finalizeStreamingBlocks(prev);
        flushDraftSave(preserved, titleRef.current, true);
        if (findEarlierEditedParagraphIndex(preserved) >= 0) {
          setShowRewriteTrailingBanner(true);
        }
        return preserved;
      });
      if (!payload.cancelled) {
        setGenError(payload.error || tr("生成中断，已保留全部已生成正文。", "Generation failed; generated text preserved."));
      }
    }
  }, [
    activeEngineLabel,
    activeModel,
    activeModelLabel,
    activeService,
    activeTaskId,
    bookId,
    chapterNumber,
    currentModelDisplay,
    encodedBookId,
    flushDraftSave,
    flushStreamedText,
    isGenerating,
    refetchBookDetail,
  ]), { url: "/api/v1/events", enabled: true });

  // Also check if this book already has an active running task in task center
  const activeBookTask = useMemo(
    () => tasks.find((task) => task.bookId === bookId && ["running", "processing", "cancelling"].includes(task.execution.status)) ?? null,
    [tasks, bookId],
  );

  // Scroll tracking: stop followLatest immediately when user scrolls upward; toggle sticky mini chapter title
  const handlePaperScroll = useCallback(() => {
    const el = paperScrollRef.current;
    if (!el) return;
    recordChapterScrollPosition(bookId, chapterNumber, el.scrollTop);
    const nextScrolled = el.scrollTop > 64;
    setPaperScrolled((prev) => (prev === nextScrolled ? prev : nextScrolled));
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    if (nearBottom !== followLatestRef.current) {
      setFollowLatest(nearBottom);
    }
  }, [bookId, chapterNumber]);

  const jumpToLatest = useCallback(() => {
    setFollowLatest(true);
    const el = paperScrollRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    }
  }, []);

  // Paragraph editing handlers
  const handleChangeParagraph = useCallback((paragraphId: string, nextText: string) => {
    const prevBlock = blocksRef.current.find((b) => b.id === paragraphId);
    if (prevBlock && prevBlock.text !== nextText) {
      undoHistoryRef.current.record(paragraphId, prevBlock.text, nextText);
    }
    setBlocks((prev) => {
      const updated = updateParagraphByUser(prev, paragraphId, nextText);
      scheduleDraftSave(updated);
      return updated;
    });
  }, [scheduleDraftSave]);

  const handleFocusParagraph = useCallback((paragraphId: string, index: number, offset: number) => {
    setActiveParagraphId(paragraphId);
    setActiveCaret({ paragraphId, index, offset });
  }, []);

  const handleSplitParagraph = useCallback((paragraphId: string, beforeText: string, afterText: string) => {
    const prevBlock = blocksRef.current.find((b) => b.id === paragraphId);
    if (prevBlock) {
      undoHistoryRef.current.record(paragraphId, prevBlock.text, beforeText);
    }
    let createdId = "";
    setBlocks((prev) => {
      const updatedFirst = updateParagraphByUser(prev, paragraphId, beforeText);
      const inserted = insertParagraphAfter(updatedFirst, paragraphId, afterText);
      createdId = inserted.newParagraphId;
      scheduleDraftSave(inserted.blocks);
      return inserted.blocks;
    });
    window.requestAnimationFrame(() => {
      const nextEl = textareaRefs.current.get(createdId);
      if (nextEl) {
        nextEl.focus();
        nextEl.setSelectionRange(0, 0);
      }
    });
  }, [scheduleDraftSave]);

  const handleRemoveEmptyParagraph = useCallback((paragraphId: string, index: number) => {
    const prevList = blocksRef.current;
    if (prevList.length <= 1) return;
    const prevTarget = index > 0 ? prevList[index - 1] : null;
    setBlocks((prev) => {
      const next = removeParagraphBlock(prev, paragraphId);
      scheduleDraftSave(next);
      return next;
    });
    if (prevTarget) {
      window.requestAnimationFrame(() => {
        const el = textareaRefs.current.get(prevTarget.id);
        if (el) {
          el.focus();
          const len = el.value.length;
          el.setSelectionRange(len, len);
        }
      });
    }
  }, [scheduleDraftSave]);

  const handleAppendEmptyParagraph = useCallback(() => {
    const lastId = blocksRef.current[blocksRef.current.length - 1]?.id ?? null;
    const inserted = insertParagraphAfter(blocksRef.current, lastId, "");
    setBlocks(inserted.blocks);
    scheduleDraftSave(inserted.blocks);
    window.requestAnimationFrame(() => {
      const el = textareaRefs.current.get(inserted.newParagraphId);
      el?.focus();
    });
  }, [scheduleDraftSave]);

  const handleUndo = useCallback(() => {
    const res = undoHistoryRef.current.undo(blocksRef.current);
    if (!res.paragraphId) return;
    setBlocks(res.blocks);
    scheduleDraftSave(res.blocks);
    window.requestAnimationFrame(() => {
      textareaRefs.current.get(res.paragraphId!)?.focus();
    });
  }, [scheduleDraftSave]);

  const handleRedo = useCallback(() => {
    const res = undoHistoryRef.current.redo(blocksRef.current);
    if (!res.paragraphId) return;
    setBlocks(res.blocks);
    scheduleDraftSave(res.blocks);
    window.requestAnimationFrame(() => {
      textareaRefs.current.get(res.paragraphId!)?.focus();
    });
  }, [scheduleDraftSave]);

  // Save chapter intent ("本章意图")
  const handleSaveIntent = async () => {
    setIntentSaving(true);
    try {
      await putApi(`${workspaceUrl}/brief`, { brief: chapterIntent });
      notify({ kind: "success", title: tr("本章意图已保存", "Chapter intent saved") });
      void refetchWorkspace({ force: true });
    } catch (err) {
      notify({
        kind: "error",
        title: tr("保存本章意图失败", "Failed to save intent"),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIntentSaving(false);
    }
  };

  // Start full chapter generation (draft endpoint -> live streaming via SSE, no auto-overwrite)
  const handleGenerateChapter = useCallback(async () => {
    if (isGenerating) return;
    setGenError(null);
    setShowRewriteTrailingBanner(false);
    setIsGenerating(true);
    setGenStartTime(Date.now());
    setGenPhaseLabel(tr("正在启动引擎…", "Starting…"));
    setFollowLatest(true);
    streamStartIndexRef.current = blocksRef.current.length;

    try {
      // 若本章意图有内容，先持久化再写入上下文
      const briefText = chapterIntent.trim();
      if (briefText) {
        await putApi(`${workspaceUrl}/brief`, { brief: briefText }).catch(() => undefined);
      }
      const res = await postApi<{ taskId?: string; status?: string }>(`/books/${encodedBookId}/draft`, {
        ...(briefText ? { context: briefText } : {}),
      });
      if (res.taskId) {
        setActiveTaskId(res.taskId);
      }
      setGenPhaseLabel(
        activeSupportsStreaming
          ? tr("正在流式撰写正文…", "Streaming chapter prose…")
          : tr("当前引擎不支持流式，完成后将整段呈现…", "Batch engine generating…"),
      );
    } catch (err) {
      setIsGenerating(false);
      setActiveTaskId(null);
      setGenPhaseLabel("");
      const message = err instanceof Error ? err.message : String(err);
      setGenError(message);
      notify({
        kind: "error",
        title: tr("启动生成失败", "Generation failed"),
        detail: message,
      });
    }
  }, [activeSupportsStreaming, chapterIntent, encodedBookId, isGenerating, workspaceUrl]);

  // Continue from cursor (Stage 1: "从光标处续写", Ctrl+Enter)
  const handleContinueFromCursor = useCallback(async () => {
    if (isGenerating || aiBusyMode) return;

    // 空章节时直接调用生成本章
    if (blocksRef.current.length === 0) {
      await handleGenerateChapter();
      return;
    }

    const currentBlocks = blocksRef.current;
    const targetIdx = activeCaret ? activeCaret.index : currentBlocks.length - 1;
    const clampedIdx = Math.max(0, Math.min(currentBlocks.length - 1, targetIdx));
    const beforeBlocks = currentBlocks.slice(0, clampedIdx + 1);
    const contextBefore = beforeBlocks.map((b) => b.text).join("\n\n").slice(-1600);
    const contextAfter = currentBlocks.slice(clampedIdx + 1).map((b) => b.text).join("\n\n").slice(0, 600);
    const anchorBlock = currentBlocks[clampedIdx]!;

    setGenError(null);
    setAiBusyMode("continue");
    setIsGenerating(true);
    setGenStartTime(Date.now());
    setGenPhaseLabel(tr(`从第 ${clampedIdx + 1} 段续写…`, `Continuing P${clampedIdx + 1}…`));

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const briefHint = chapterIntent.trim() ? `本章意图：${chapterIntent.trim()}。` : "";
      const res = await fetch(`/api/v1/books/${encodedBookId}/chapters/${chapterNumber}/ai-rewrite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          selectedText: anchorBlock.text.slice(-300) || "（续写起点）",
          mode: "expand",
          instruction: `${briefHint}请紧接上文自然向后续写 2-3 个精彩段落（约 400-600 字），不要重复上文原句，直接输出新续写的正文段落。`,
          contextBefore,
          contextAfter,
        }),
      });
      const json = await res.json().catch(() => ({})) as { rewritten?: string; model?: string; error?: string };
      if (!res.ok || !json.rewritten) {
        throw new Error(json.error || `HTTP ${res.status}`);
      }

      const newParas = json.rewritten
        .replace(/\r\n/g, "\n")
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((text): ParagraphBlock => ({
          id: createParagraphId("cont"),
          text,
          source: "ai-unconfirmed",
          editedByUser: false,
          streaming: false,
          model: json.model || currentModelDisplay,
          originalAiText: text,
          updatedAt: Date.now(),
        }));

      if (newParas.length > 0) {
        setBlocks((prev) => {
          const idx = prev.findIndex((b) => b.id === anchorBlock.id);
          const insertAt = idx >= 0 ? idx + 1 : prev.length;
          const next = [...prev.slice(0, insertAt), ...newParas, ...prev.slice(insertAt)];
          flushDraftSave(next, titleRef.current, true);
          return next;
        });
        recordChapterModelUsage(bookId, chapterNumber, {
          engineLabel: activeEngineLabel,
          model: json.model || activeModel || currentModelDisplay,
          service: activeService,
          savedAt: Date.now(),
          label: "光标续写",
        });
        notify({
          kind: "success",
          title: tr(`已续写 ${newParas.length} 段`, `Appended ${newParas.length} paragraphs`),
          detail: tr("AI 未确认稿已浅蓝标记，可直接编辑或定稿。", "Unconfirmed AI text highlighted in soft blue."),
        });
      }
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        const message = err instanceof Error ? err.message : String(err);
        setGenError(message);
        notify({ kind: "error", title: tr("续写失败", "Continuation failed"), detail: message });
      }
    } finally {
      abortControllerRef.current = null;
      setAiBusyMode(null);
      setIsGenerating(false);
      setGenPhaseLabel("");
    }
  }, [
    activeCaret,
    activeEngineLabel,
    activeModel,
    activeService,
    aiBusyMode,
    bookId,
    chapterIntent,
    chapterNumber,
    currentModelDisplay,
    encodedBookId,
    flushDraftSave,
    handleGenerateChapter,
    isGenerating,
  ]);

  // Stop generation (Stage 1: preserves ALL already-generated content!)
  const handleStopGeneration = useCallback(async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    const targetTaskId = activeTaskId ?? activeBookTask?.execution.id;
    if (targetTaskId) {
      await fetchJson(`/tasks/${encodeURIComponent(targetTaskId)}/stop`, { method: "POST" }).catch(() => undefined);
    }
    setIsGenerating(false);
    setActiveTaskId(null);
    setGenPhaseLabel("");
    setAiBusyMode(null);
    setBlocks((prev) => {
      const preserved = finalizeStreamingBlocks(prev);
      flushDraftSave(preserved, titleRef.current, true);
      if (findEarlierEditedParagraphIndex(preserved) >= 0) {
        setShowRewriteTrailingBanner(true);
      }
      return preserved;
    });
    notify({
      kind: "info",
      title: tr("已停止生成", "Generation stopped"),
      detail: tr("已写段落均已保留，可直接编辑或续写", "Generated paragraphs preserved for editing or continuing."),
    });
  }, [activeBookTask?.execution.id, activeTaskId, flushDraftSave]);

  // Rewrite trailing AI paragraphs after user edited earlier paragraphs (Stage 1)
  const handleRewriteTrailing = async () => {
    const editedIdx = findEarlierEditedParagraphIndex(blocksRef.current);
    if (editedIdx < 0) {
      setShowRewriteTrailingBanner(false);
      return;
    }
    const beforeContext = blocksRef.current.slice(0, editedIdx + 1).map((b) => b.text).join("\n\n").slice(-1800);
    const trailingBlocks = blocksRef.current.slice(editedIdx + 1).filter((b) => !b.editedByUser);
    if (trailingBlocks.length === 0) {
      setShowRewriteTrailingBanner(false);
      return;
    }
    setRewritingTrailing(true);
    try {
      const res = await postApi<{ rewritten?: string; model?: string }>(
        `/books/${encodedBookId}/chapters/${chapterNumber}/ai-rewrite`,
        {
          selectedText: trailingBlocks.map((b) => b.text).join("\n\n"),
          mode: "polish",
          instruction: "作者修改了前文设定与情节。请根据【上文衔接】中的最新修改，顺畅重写【待改写文本】使其与前文逻辑、语气、事实完全衔接，直接输出重写后的正文段落。",
          contextBefore: beforeContext,
        },
      );
      if (res.rewritten) {
        const rewrittenParas = res.rewritten
          .replace(/\r\n/g, "\n")
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean)
          .map((text): ParagraphBlock => ({
            id: createParagraphId("rw"),
            text,
            source: "ai-unconfirmed",
            editedByUser: false,
            streaming: false,
            model: res.model || currentModelDisplay,
            updatedAt: Date.now(),
          }));
        setBlocks((prev) => {
          const head = prev.slice(0, editedIdx + 1);
          const protectedTail = prev.slice(editedIdx + 1).filter((b) => b.editedByUser);
          const next = [...head, ...protectedTail, ...rewrittenParas];
          flushDraftSave(next, titleRef.current, true);
          return next;
        });
        setShowRewriteTrailingBanner(false);
        notify({
          kind: "success",
          title: tr("已按前文修改重写后文", "Trailing paragraphs rewritten"),
          detail: tr("你手动改过的所有段落均保持原样。", "All user-edited paragraphs remained untouched."),
        });
      }
    } catch (err) {
      notify({
        kind: "error",
        title: tr("重写后文失败", "Failed to rewrite trailing text"),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setRewritingTrailing(false);
    }
  };

  // Run paragraph-level review suggestions (Stage 1: NEVER overwrites the chapter!)
  const handleRunReviewSuggestions = async () => {
    if (auditing || blocksRef.current.length === 0) return;
    setAuditing(true);
    setGenError(null);
    try {
      // 1. 只读审稿接口，绝不覆写章节
      const audit = await postApi<AuditResponse>(`/books/${encodedBookId}/audit/${chapterNumber}`, {});
      setAuditSummary({
        score: audit.overallScore,
        passed: audit.passed,
        summary: audit.summary,
      });

      const actionable = (audit.issues ?? []).slice(0, 3);
      if (actionable.length === 0) {
        notify({
          kind: "success",
          title: tr("审稿通过，未发现需要修改的问题", "Review passed with no issues"),
          detail: audit.summary,
        });
        return;
      }

      // 2. 为最多 3 条问题匹配对应段落，调用无副作用 ai-rewrite 生成逐段对照建议
      const created: ParagraphSuggestion[] = [];
      const currentBlocks = blocksRef.current;

      for (let i = 0; i < actionable.length; i += 1) {
        const issue = actionable[i]!;
        // 尽量找未修改且有足够内容的段落（优先匹配描述关键词，否则顺选）
        const matchIdx = currentBlocks.findIndex((b) => {
          const snippet = issue.description.slice(0, 8);
          return snippet.length >= 3 && b.text.includes(snippet);
        });
        const fallbackIdx = Math.min(i, currentBlocks.length - 1);
        const targetIdx = matchIdx >= 0 ? matchIdx : fallbackIdx;
        const targetBlock = currentBlocks[targetIdx];
        if (!targetBlock || !targetBlock.text.trim()) continue;

        const rw = await postApi<{ rewritten?: string }>(
          `/books/${encodedBookId}/chapters/${chapterNumber}/ai-rewrite`,
          {
            selectedText: targetBlock.text,
            mode: "polish",
            instruction: `请针对这条审稿意见微调本段：${issue.category} - ${issue.description}${issue.suggestion ? `（建议：${issue.suggestion}）` : ""}。只改必要句子，保留剧情事实。`,
          },
        ).catch(() => null);

        if (rw?.rewritten && rw.rewritten.trim() !== targetBlock.text.trim()) {
          created.push({
            id: `sug_${Date.now().toString(36)}_${i}`,
            paragraphId: targetBlock.id,
            paragraphIndex: targetIdx,
            severity: issue.severity,
            category: issue.category,
            reason: issue.description,
            originalText: targetBlock.text,
            suggestedText: rw.rewritten.trim(),
            status: "pending",
            blockedByUserEdit: targetBlock.editedByUser,
          });
        }
      }

      setSuggestions(created);
      notify({
        kind: "info",
        title: tr(`已生成 ${created.length} 条逐段审稿建议`, `Generated ${created.length} paragraph suggestions`),
        detail: tr("请逐段对照原文决定「接受」或「忽略」，绝不整章替换。", "Review each paragraph suggestion individually."),
      });
    } catch (err) {
      notify({
        kind: "error",
        title: tr("审稿建议生成失败", "Review failed"),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAuditing(false);
    }
  };

  const handleAcceptSuggestion = useCallback((sug: ParagraphSuggestion, forceOverwriteUserEdit = false) => {
    const prevBlock = blocksRef.current.find((b) => b.id === sug.paragraphId);
    if (prevBlock) {
      undoHistoryRef.current.record(sug.paragraphId, prevBlock.text, sug.suggestedText);
    }
    setBlocks((prev) => {
      const next = applyParagraphSuggestion(prev, sug, forceOverwriteUserEdit);
      scheduleDraftSave(next);
      return next;
    });
    setSuggestions((prev) => prev.map((item) => (item.id === sug.id ? { ...item, status: "accepted" } : item)));
    notify({ kind: "success", title: tr("已采纳该段建议", "Suggestion accepted") });
  }, [scheduleDraftSave]);

  const handleIgnoreSuggestion = useCallback((suggestionId: string) => {
    setSuggestions((prev) => prev.map((item) => (item.id === suggestionId ? { ...item, status: "ignored" } : item)));
  }, []);

  // Multi-model side-by-side compare: "换个模型再写一版" (Stage 2)
  const handleWriteAlternateVersion = async () => {
    if (blocksRef.current.length === 0) {
      setModelSwitcherOpen(true);
      notify({
        kind: "info",
        title: tr("请先切换模型后点击「写本章」", "Switch model then generate chapter"),
      });
      return;
    }
    const baseText = blocksRef.current.map((b) => b.text).join("\n\n");
    setCompareDraft({
      modelLabel: currentModelDisplay,
      content: "",
      generating: true,
    });
    try {
      const res = await postApi<{ rewritten?: string; model?: string }>(
        `/books/${encodedBookId}/chapters/${chapterNumber}/ai-rewrite`,
        {
          selectedText: baseText.slice(0, 6000),
          mode: "polish",
          instruction: `${chapterIntent.trim() ? `本章意图：${chapterIntent.trim()}。` : ""}请用不同的叙事张力与画面感重新演绎这一版正文，保留核心情节与人物，直接输出完整正文段落，供作者两版对照选用。`,
        },
      );
      if (!res.rewritten) throw new Error(tr("模型未返回候选版本", "Empty candidate draft"));
      setCompareDraft({
        modelLabel: res.model ? `${activeEngineLabel} · ${res.model}` : currentModelDisplay,
        content: res.rewritten.trim(),
        generating: false,
      });
    } catch (err) {
      setCompareDraft({
        modelLabel: currentModelDisplay,
        content: "",
        generating: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleAdoptCompareVersion = () => {
    if (!compareDraft?.content) return;
    const parsed = parseChapterToBlocks(compareDraft.content, {
      defaultTitle: chapterTitle,
      source: "ai-unconfirmed",
      model: compareDraft.modelLabel,
    });
    // 保护用户手动改过的段落？当用户主动点击“选用新版”时，先把当前版存进本地撤销并切换
    setBlocks(parsed.paragraphs);
    flushDraftSave(parsed.paragraphs, chapterTitle, true);
    recordChapterModelUsage(bookId, chapterNumber, {
      engineLabel: activeEngineLabel,
      model: compareDraft.modelLabel,
      service: activeService,
      savedAt: Date.now(),
      label: "对比选用",
    });
    setCompareDraft(null);
    notify({
      kind: "success",
      title: tr(`已选用 ${compareDraft.modelLabel} 版本`, `Adopted ${compareDraft.modelLabel} version`),
      detail: tr("记得点击「定稿」写入章节并归档旧版。", "Click Finalize to commit and archive previous version."),
    });
  };

  // Finalize chapter: archive version -> save to disk -> approve -> preview setting updates (Stage 1 & Stage 3 loop)
  const handleFinalizeChapter = async () => {
    if (finalizing || blocksRef.current.length === 0) return;
    setFinalizing(true);
    try {
      const confirmed = confirmAllBlocksAsSaved(blocksRef.current);
      const markdown = serializeBlocksToMarkdown(chapterTitle, confirmed, titlePrefix);
      const res = await fetch(`/api/v1${chapterApiPath}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: markdown }),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      const saved = await res.json().catch(() => ({})) as { contentHash?: string };
      baseShaRef.current = saved.contentHash;
      setBlocks(confirmed);
      clearLocalChapterDraft(bookId, chapterNumber);
      await fetchJson(draftUrl, { method: "DELETE" }).catch(() => undefined);
      await postApi(`/books/${encodedBookId}/chapters/${chapterNumber}/approve`, {}).catch(() => undefined);

      recordChapterModelUsage(bookId, chapterNumber, {
        engineLabel: activeEngineLabel,
        model: activeModel || activeModelLabel || "manual",
        service: activeService,
        savedAt: Date.now(),
        label: "定稿存档",
      });
      setLastSavedAt(Date.now());
      setSaveState("saved");
      setWorkspaceRevision((v) => v + 1);
      invalidateApiPaths(deriveInvalidationPaths(chapterApiPath));
      void refetch({ force: true, background: true });
      void refetchBookDetail({ force: true, background: true });

      // 准备“更新设定”变更预览（列出变更，由作者确认后再写入）
      const previewItems = [
        {
          file: "current_state.md",
          summary: tr(`记录第 ${chapterNumber} 章《${chapterTitle}》已定稿（${countBlocksMetrics(confirmed).totalChars} 字）`, `Log Chapter ${chapterNumber} finalized`),
          checked: true,
        },
        {
          file: "chapter_summaries.md",
          summary: tr(`追加第 ${chapterNumber} 章摘要条目：${chapterIntent.trim() || confirmed[0]?.text.slice(0, 60) || chapterTitle}`, `Append Chapter ${chapterNumber} summary`),
          checked: true,
        },
      ];
      setSettleChanges(previewItems);
      setSettlePreviewOpen(true);

      notify({
        kind: "success",
        title: tr(`第 ${chapterNumber} 章已定稿`, `Chapter ${chapterNumber} finalized`),
        detail: tr("旧版已自动归档；请确认是否同步更新作品设定。", "Previous version archived; review setting updates."),
      });
    } catch (err) {
      notify({
        kind: "error",
        title: tr("定稿保存失败", "Finalize failed"),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setFinalizing(false);
    }
  };

  // Commit confirmed setting updates (Stage 3 per-chapter loop: confirm before write)
  const handleConfirmSettingUpdates = async () => {
    const chosen = settleChanges.filter((item) => item.checked);
    for (const item of chosen) {
      try {
        const existing = await fetchJson<{ content?: string }>(`/books/${encodedBookId}/truth/${item.file}`).catch(() => ({ content: "" }));
        const prevText = existing.content ?? "";
        const marker = `<!-- chapter-${chapterNumber}-settled -->`;
        if (!prevText.includes(marker)) {
          const addition = `\n\n### 第 ${chapterNumber} 章《${chapterTitle}》\n${marker}\n- ${item.summary}\n`;
          await putApi(`/books/${encodedBookId}/truth/${item.file}`, {
            content: `${prevText.trimEnd()}${addition}`,
          });
        }
      } catch {
        // Ignore individual file errors
      }
    }
    setSettlePreviewOpen(false);
    notify({
      kind: "success",
      title: tr(`已更新 ${chosen.length} 项设定文件`, `Updated ${chosen.length} setting files`),
    });
  };

  // Inline AI rewrite in right panel or selection bar
  const handleSelectionRewrite = async (mode: RewriteMode | "custom") => {
    const target = selection ?? (activeParagraphId
      ? (() => {
          const idx = blocksRef.current.findIndex((b) => b.id === activeParagraphId);
          const blk = blocksRef.current[idx];
          return blk ? { paragraphId: blk.id, paragraphIndex: idx, start: 0, end: blk.text.length, text: blk.text } : null;
        })()
      : null);

    if (!target || !target.text.trim()) {
      notify({ kind: "info", title: tr("请先点击或选中要改写的段落", "Select or focus a paragraph first") });
      return;
    }
    setAiBusyMode(mode);
    setAiPreviewResult(null);
    try {
      const res = await postApi<{ rewritten?: string; model?: string }>(
        `/books/${encodedBookId}/chapters/${chapterNumber}/ai-rewrite`,
        {
          selectedText: target.text,
          mode: mode === "custom" ? "polish" : mode,
          instruction: mode === "custom" ? aiPrompt.trim() : aiPrompt.trim() || undefined,
        },
      );
      if (!res.rewritten) throw new Error(tr("模型未返回改写结果", "Empty rewrite response"));
      setAiPreviewResult({
        text: res.rewritten.trim(),
        model: res.model || currentModelDisplay,
        targetParagraphId: target.paragraphId,
        start: target.start,
        end: target.end,
        kind: "replace",
      });
    } catch (err) {
      notify({
        kind: "error",
        title: tr("AI 改写失败", "AI rewrite failed"),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setAiBusyMode(null);
    }
  };

  const handleApplyAiPreview = () => {
    if (!aiPreviewResult?.targetParagraphId) return;
    const targetId = aiPreviewResult.targetParagraphId;
    const blk = blocksRef.current.find((b) => b.id === targetId);
    if (!blk) return;
    const start = aiPreviewResult.start ?? 0;
    const end = aiPreviewResult.end ?? blk.text.length;
    const nextText = `${blk.text.slice(0, start)}${aiPreviewResult.text}${blk.text.slice(end)}`;
    handleChangeParagraph(targetId, nextText);
    setAiPreviewResult(null);
    setSelection(null);
    notify({ kind: "success", title: tr("已替换选中文本", "Replaced selected text") });
  };

  const handleSaveTruthFile = async () => {
    if (!selectedTruthFile) return;
    setTruthSaving(true);
    try {
      await putApi(`/books/${encodedBookId}/truth/${selectedTruthFile}`, { content: truthFileText });
      notify({ kind: "success", title: tr(`已保存 ${selectedTruthFile}`, `Saved ${selectedTruthFile}`) });
    } catch (err) {
      notify({
        kind: "error",
        title: tr("保存设定失败", "Failed to save setting"),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTruthSaving(false);
    }
  };

  // Drag handle to resize right AI rail (Stage 4)
  const handleStartRailDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    draggingRailRef.current = true;
    const startX = e.clientX;
    const startWidth = aiRailWidth;
    const onMove = (ev: MouseEvent) => {
      if (!draggingRailRef.current) return;
      const delta = startX - ev.clientX;
      setAiRailWidth(Math.max(260, Math.min(580, startWidth + delta)));
    };
    const onUp = () => {
      draggingRailRef.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // Shortcuts: Ctrl+Enter (续写), Ctrl+. (停止), Ctrl+S (保存), Esc (退出专注)
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        void handleContinueFromCursor();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === ".") {
        if (isGenerating || activeBookTask) {
          e.preventDefault();
          void handleStopGeneration();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        flushDraftSave(blocksRef.current, titleRef.current, true);
        notify({ kind: "info", title: tr("草稿已保存", "Draft saved") });
        return;
      }
      if (e.key === "Escape" && focusMode) {
        e.preventDefault();
        setFocusMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, activeBookTask, flushDraftSave, focusMode, handleContinueFromCursor, handleStopGeneration, isGenerating]);

  const metrics = useMemo(() => countBlocksMetrics(blocks), [blocks]);
  const fontClass = readingFont === "serif" ? "reading-font-serif" : "reading-font-sans";
  const modelHistory = useMemo(
    () => getChapterModelHistory(bookId, chapterNumber),
    [bookId, chapterNumber, workspaceRevision, lastSavedAt],
  );
  const pendingSuggestionCount = useMemo(
    () => suggestions.filter((s) => s.status === "pending").length,
    [suggestions],
  );
  const chapters = bookDetail?.chapters ?? [];
  const nextNewChapterNumber = Math.max(bookDetail?.nextChapter ?? 1, chapterNumber + 1);
  // 空白新章的 404（Chapter not found）属于正常初始状态，不展示红条报错
  const displayError = !isGenerating
    ? (genError || (error && !/chapter not found|404/i.test(error) ? error : null))
    : null;
  const activeParagraphPreview = useMemo(() => {
    if (!activeCaret) return "";
    const raw = blocks[activeCaret.index]?.text?.trim() ?? "";
    if (!raw) return "";
    return raw.length > 36 ? `${raw.slice(0, 36)}…` : raw;
  }, [activeCaret, blocks]);
  const truthFilesList = useMemo(() => {
    const names = (truthIndex?.files ?? []).map((f) => f.name);
    if (names.length > 0) return names;
    return ["outline/story_frame.md", "outline/volume_map.md", "current_state.md", "pending_hooks.md", "chapter_summaries.md"];
  }, [truthIndex?.files]);

  if (loading && !data && !hydrated) {
    return (
      <div className="p-6">
        <SkeletonRows count={8} />
      </div>
    );
  }

  return (
    <div
      data-testid="chapter-workbench"
      className={cn(
        "flex h-full min-h-0 w-full gap-[14px]",
        focusMode && "yz-water-stage fixed inset-0 z-50 p-[14px]",
      )}
    >
      {/* Left Floating Island: Chapter Directory (26px radius, glass) */}
      {!focusMode && dirOpen && (
        <aside
          aria-label={tr("章节目录", "Chapter directory")}
          data-testid="chapter-dir-island"
          className="yz-island flex w-[168px] xl:w-[216px] shrink-0 flex-col px-3 py-4"
        >
          <div className="mb-3 flex items-center justify-between gap-2 px-2.5">
            <h3
              className="reading-font-serif truncate text-[18px] font-bold leading-snug text-[var(--ink)]"
              title={bookDetail?.book.title}
            >
              {bookDetail?.book.title ?? tr("章节目录", "Chapters")}
            </h3>
            <button
              type="button"
              onClick={() => setDirOpen(false)}
              title={tr("收起章节目录", "Collapse chapters")}
              aria-label={tr("收起章节目录", "Collapse chapters")}
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-[var(--sub)] opacity-60 transition-opacity hover:bg-[var(--soft)] hover:text-[var(--ink)] hover:opacity-100"
            >
              <PanelLeft size={14} aria-hidden="true" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto space-y-1.5 pr-0.5">
            {chapters.map((ch) => {
              const current = ch.number === chapterNumber;
              return (
                <button
                  key={ch.number}
                  type="button"
                  onClick={() => nav.toChapter?.(bookId, ch.number)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-full px-3.5 py-2 text-left text-[13.5px] transition-colors",
                    current
                      ? "yz-active-pill font-medium"
                      : "text-[var(--ink)]/85 hover:bg-[var(--soft)]",
                  )}
                >
                  <span className={cn("tabular-nums shrink-0", current ? "opacity-90" : "text-[var(--sub)]")}>
                    {ch.number}
                  </span>
                  <span className="truncate">
                    {ch.title || tr(`第 ${ch.number} 章`, `Chapter ${ch.number}`)}
                  </span>
                </button>
              );
            })}
            {!chapters.some((c) => c.number === chapterNumber) && (
              <div className="yz-active-pill flex items-center gap-2 rounded-full px-3.5 py-2 text-[13.5px] font-medium">
                <span className="tabular-nums opacity-90">{chapterNumber}</span>
                <span className="truncate">{chapterTitle.replace(/^第\s*\d+\s*章\s*/, "") || chapterTitle}</span>
              </div>
            )}
          </div>

          <div className="mt-3 pt-1">
            <button
              type="button"
              onClick={() => nav.toChapter?.(bookId, nextNewChapterNumber)}
              data-action="new-chapter"
              className="flex h-10 w-full items-center justify-center gap-1.5 rounded-full bg-[var(--soft)] px-4 text-[13.5px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--tint)]"
            >
              <Plus size={14} aria-hidden="true" />
              <span>{tr("新章节", "New Chapter")}</span>
            </button>
          </div>
        </aside>
      )}

      {/* Center Column: Centered Segmented Tabs + Opaque Paper Island + Floating 墨岛 (Ink Dock) */}
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col items-center gap-3">
        {/* Top Centered Floating Pill Segmented Tabs: 正文 / 构思 / 设定 / 分析 + 收起态轻展开胶囊 */}
        {!focusMode && (
          <div className="relative flex w-full items-center justify-center">
            {!dirOpen && (
              <button
                type="button"
                onClick={() => setDirOpen(true)}
                data-testid="expand-dir-btn"
                title={tr("展开章节目录", "Show chapters")}
                className="yz-island yz-island-pill absolute left-0 inline-flex h-9 items-center gap-1.5 px-3 text-xs font-medium text-[var(--sub)] transition-colors hover:text-[var(--ink)]"
              >
                <PanelLeft size={13} aria-hidden="true" />
                <span>{tr("目录", "Chapters")}</span>
              </button>
            )}
            <SegmentedPill
              variant="island"
              size="md"
              value="prose"
              ariaLabel={tr("作品视图", "Work views")}
              onChange={(tab) => {
                if (tab === "chat") nav.toBook(bookId);
                else if (tab === "truth") nav.toTruth?.(bookId);
                else if (tab === "analytics") window.location.hash = `#/book/${encodedBookId}/analytics`;
              }}
              options={[
                { id: "prose", label: tr("正文", "Prose") },
                { id: "chat", label: tr("构思", "Plot") },
                { id: "truth", label: tr("设定", "Lore") },
                { id: "analytics", label: tr("分析", "Stats") },
              ]}
            />
            {!aiRailOpen && (
              <button
                type="button"
                onClick={() => {
                  userToggledRailRef.current = true;
                  setAiRailOpen(true);
                }}
                data-testid="expand-ai-rail-btn"
                title={tr("展开右侧改稿助手", "Show AI editor")}
                className="yz-island yz-island-pill absolute right-0 inline-flex h-9 items-center gap-1.5 px-3 text-xs font-medium text-[var(--sub)] transition-colors hover:text-[var(--ink)]"
              >
                <PanelRight size={13} aria-hidden="true" />
                <span>{tr("改稿", "Edit")}</span>
              </button>
            )}
          </div>
        )}

        {/* Opaque Xuan-Paper Manuscript Sheet (28px radius, no backdrop-filter for crisp reading) */}
        <div
          className={cn(
            "flex min-h-0 w-full flex-1 gap-[14px]",
            compareDraft ? "max-w-[1160px]" : "max-w-[760px]",
          )}
        >
          <div className="yz-paper-island relative flex flex-1 min-h-0 flex-col overflow-hidden">
            {/* 向上滚阅超过标题后吸顶极轻章节名，保证 720p 长文滚动也不迷失章节上下文 */}
            {paperScrolled ? (
              <div
                data-testid="sticky-chapter-header"
                className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-3 rounded-t-[28px] bg-[var(--paper)]/92 px-8 py-2.5 text-xs backdrop-blur-sm xl:px-14"
              >
                <span className="reading-font-serif truncate font-semibold text-[var(--ink)]">{chapterTitle}</span>
                <span className="shrink-0 tabular-nums text-[var(--sub)]">
                  {metrics.totalChars.toLocaleString()} {tr("字", "chars")}
                </span>
              </div>
            ) : (
              <div
                aria-hidden="true"
                className="yz-paper-fade-top pointer-events-none absolute inset-x-0 top-0 z-10 h-[22px] rounded-t-[28px]"
              />
            )}
            <article
              ref={paperScrollRef}
              onScroll={handlePaperScroll}
              data-testid="chapter-scroll-container"
              className="flex-1 min-h-0 overflow-y-auto px-8 pt-9 pb-[128px] xl:px-14 xl:pt-11 xl:pb-[136px]"
            >
            {/* Non-blocking Alerts (soft 20px fills, zero hard borders) */}
            {displayError && (
              <div
                role="alert"
                data-testid="generation-error-banner"
                className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-[20px] bg-[var(--color-status-danger-surface)] px-4 py-3 text-xs text-danger-text"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                  <span className="break-anywhere">
                    {displayError}
                    {blocks.length > 0 ? tr("（已生成正文已保留）", " (Generated text preserved.)") : ""}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setModelSwitcherOpen(true)}
                    data-action="switch-model-retry"
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--paper)] px-3 text-xs font-medium text-[var(--ink)]"
                  >
                    <RefreshCw size={11} aria-hidden="true" />
                    {tr("换模型重试", "Retry")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setGenError(null)}
                    className="inline-flex size-7 items-center justify-center rounded-full hover:bg-black/5"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            )}

            {showRewriteTrailingBanner && !isGenerating && (
              <div
                data-testid="rewrite-trailing-banner"
                className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-[20px] bg-[var(--color-status-warning-surface)] px-4 py-3 text-xs text-[var(--color-status-warning-text)]"
              >
                <span>
                  {tr("你修改了前文，是否按最新修改重写后文？（不会自动执行）", "Earlier text edited. Rewrite trailing AI text to match?")}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={rewritingTrailing}
                    onClick={() => void handleRewriteTrailing()}
                    className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--paper)] px-3 text-xs font-medium text-[var(--ink)]"
                  >
                    {rewritingTrailing && <Loader2 size={11} className="animate-spin" />}
                    {tr("按修改重写后文", "Rewrite trailing")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowRewriteTrailingBanner(false)}
                    className="inline-flex h-7 items-center rounded-full px-2.5 text-xs hover:bg-black/5"
                  >
                    {tr("暂不", "Dismiss")}
                  </button>
                </div>
              </div>
            )}

            {auditSummary && (
              <div className="mb-5 flex flex-wrap items-center justify-between gap-2 rounded-[20px] bg-[var(--soft)] px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <span className={cn("font-semibold", auditSummary.passed ? "text-[var(--color-complete)]" : "text-[var(--color-status-warning-text)]")}>
                    {auditSummary.score !== undefined ? `${auditSummary.score} 分` : auditSummary.passed ? "审稿通过" : "有优化建议"}
                  </span>
                  <span className="text-[var(--sub)]">{auditSummary.summary}</span>
                </div>
                <button type="button" onClick={() => setAuditSummary(null)} className="inline-flex size-6 items-center justify-center rounded-full text-[var(--sub)] hover:bg-[var(--soft)]">
                  <X size={12} />
                </button>
              </div>
            )}

            {settlePreviewOpen && (
              <div
                data-testid="settle-preview-card"
                className="mb-5 rounded-[20px] bg-[var(--color-status-success-surface)] p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-[var(--ink)]">
                    {tr("定稿完成 · 确认更新作品设定", "Finalized · Confirm setting updates")}
                  </h2>
                  <button type="button" onClick={() => setSettlePreviewOpen(false)} className="inline-flex size-6 items-center justify-center rounded-full text-[var(--sub)] hover:bg-[var(--soft)]">
                    <X size={14} />
                  </button>
                </div>
                <div className="space-y-1.5">
                  {settleChanges.map((item, idx) => (
                    <label key={item.file} className="flex items-start gap-2.5 rounded-[14px] bg-[var(--paper)] px-3 py-2 text-xs">
                      <input
                        type="checkbox"
                        checked={item.checked}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSettleChanges((prev) => prev.map((x, i) => (i === idx ? { ...x, checked } : x)));
                        }}
                        className="mt-0.5"
                      />
                      <div>
                        <div className="font-mono text-[11px] font-medium text-[var(--ink)]">{item.file}</div>
                        <div className="text-[var(--sub)]">{item.summary}</div>
                      </div>
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => nav.toChapter?.(bookId, chapterNumber + 1)}
                    className="rounded-full px-3 py-1 text-xs font-medium text-[var(--blue)] hover:bg-[var(--tint)]"
                  >
                    {tr(`前往第 ${chapterNumber + 1} 章 →`, `Go to Ch. ${chapterNumber + 1} →`)}
                  </button>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setSettlePreviewOpen(false)} className="yz-btn yz-btn-secondary h-8 text-xs">
                      {tr("跳过", "Skip")}
                    </button>
                    <button type="button" onClick={() => void handleConfirmSettingUpdates()} className="yz-btn yz-btn-primary h-8 text-xs">
                      <Check size={12} />
                      {tr("确认写入设定", "Write updates")}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Manuscript Title + Quiet Inline Intent */}
            <header className="mb-6 space-y-2">
              <input
                type="text"
                value={chapterTitle}
                onChange={(e) => {
                  setChapterTitle(e.target.value);
                  scheduleDraftSave(blocksRef.current, e.target.value);
                }}
                aria-label={tr("章节标题", "Chapter title")}
                className="yz-inline-input reading-font-serif w-full border-0 bg-transparent text-[28px] font-bold leading-[1.35] text-[var(--ink)] outline-none focus:ring-0"
              />
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--sub)]">
                <input
                  type="text"
                  value={chapterIntent}
                  onChange={(e) => setChapterIntent(e.target.value)}
                  onBlur={() => {
                    if (chapterIntent.trim() !== (workspaceData?.brief ?? "").trim()) {
                      void handleSaveIntent();
                    }
                  }}
                  placeholder={tr("写一句本章意图（可选）…", "Chapter intent (optional)…")}
                  data-testid="chapter-intent-input"
                  className="yz-inline-input min-w-[160px] flex-1 border-0 bg-transparent text-xs text-[var(--sub)] outline-none focus:text-[var(--ink)] placeholder:text-[var(--sub)]/70"
                />
                <span className="shrink-0 tabular-nums opacity-85">
                  {metrics.totalChars.toLocaleString()} {tr("字", "chars")}
                  {saveState === "saving"
                    ? ` · ${tr("保存中…", "Saving…")}`
                    : lastSavedAt
                      ? ` · ${tr("已保存", "Saved")} ${formatSavedTime(lastSavedAt)}`
                      : ""}
                </span>
              </div>
            </header>

            <ParagraphEditor
              blocks={blocks}
              fontClass={fontClass}
              activeParagraphId={activeParagraphId}
              suggestions={suggestions}
              isStreaming={isGenerating}
              onChangeParagraph={handleChangeParagraph}
              onFocusParagraph={handleFocusParagraph}
              onSelectText={setSelection}
              onSplitParagraph={handleSplitParagraph}
              onRemoveEmptyParagraph={handleRemoveEmptyParagraph}
              onAppendEmptyParagraph={handleAppendEmptyParagraph}
              onAcceptSuggestion={handleAcceptSuggestion}
              onIgnoreSuggestion={handleIgnoreSuggestion}
              onUndoRequest={handleUndo}
              onRedoRequest={handleRedo}
              registerTextareaRef={registerTextareaRef}
            />
            </article>
          </div>

          {/* Side-by-side Alternate Model Compare Pane (Stage 2) */}
          {compareDraft && (
            <aside
              data-testid="model-compare-pane"
              className="yz-paper-island flex w-[46%] min-h-0 flex-col overflow-y-auto px-8 py-9 pb-28"
            >
              <div className="mb-5 flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-[var(--ink)]">{tr("另一模型对照版", "Alternate model draft")}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-[var(--blue)]">{compareDraft.modelLabel}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  {!compareDraft.generating && compareDraft.content && (
                    <button
                      type="button"
                      onClick={handleAdoptCompareVersion}
                      data-action="adopt-compare-version"
                      className="yz-btn yz-btn-primary h-8 text-xs"
                    >
                      <Check size={12} />
                      {tr("选用此版", "Use this")}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setCompareDraft(null)}
                    className="inline-flex size-8 items-center justify-center rounded-full text-[var(--sub)] hover:bg-[var(--soft)]"
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>

              {compareDraft.generating ? (
                <div className="flex flex-1 items-center justify-center gap-2 py-12 text-xs text-[var(--sub)]">
                  <Loader2 size={14} className="animate-spin text-[var(--blue)]" />
                  {tr(`正在用 ${compareDraft.modelLabel} 生成对照版…`, `Generating with ${compareDraft.modelLabel}…`)}
                </div>
              ) : compareDraft.error ? (
                <div className="space-y-3 py-6 text-xs text-danger-text">
                  <p>{compareDraft.error}</p>
                  <button type="button" onClick={() => setModelSwitcherOpen(true)} className="yz-btn yz-btn-secondary h-8 text-xs">
                    {tr("换模型重试", "Switch model & retry")}
                  </button>
                </div>
              ) : (
                <div className={cn("space-y-4 text-[17px] leading-[2.15] text-[var(--ink)] whitespace-pre-wrap break-words", fontClass)}>
                  {compareDraft.content}
                </div>
              )}
            </aside>
          )}
        </div>

        {/* Floating "回到最新" pill centered directly above 墨岛 when scrolled up during generation */}
        {!followLatest && isGenerating && (
          <button
            type="button"
            onClick={jumpToLatest}
            data-testid="jump-to-latest-btn"
            className="yz-island yz-island-pill yz-unfold-up absolute bottom-[78px] z-30 inline-flex h-8 items-center gap-1.5 px-3.5 text-xs font-medium text-[var(--ink)]"
          >
            <ArrowDown size={13} aria-hidden="true" />
            {tr("回到最新", "Back to latest")}
          </button>
        )}

        {/* Signature Element: 墨岛 (Floating Dark Ink Capsule at Bottom of Paper) */}
        <div
          ref={dockMoreRef}
          data-testid="ink-dock"
          className="yz-ink-dock absolute bottom-5 z-30 flex items-center gap-1 px-2 py-1.5"
        >
          {isGenerating ? (
            /* 生成中：同一颗胶囊平滑变形为进度与「停止」 */
            <>
              <div className="flex items-center gap-2 pl-2.5 pr-1 text-[13px] text-white/95">
                <Loader2 size={14} className="shrink-0 animate-spin text-[#7ce0c6]" aria-hidden="true" />
                <span className="max-w-[180px] truncate font-medium">
                  {genPhaseLabel || (activeSupportsStreaming ? tr("流式撰写中…", "Streaming…") : tr("生成中…", "Generating…"))}
                </span>
                {genStartTime && (
                  <span className="min-w-[2.4em] text-right tabular-nums text-xs text-white/70">
                    {formatElapsed(genElapsedNow - genStartTime)}
                  </span>
                )}
              </div>
              <ModelQuickTrigger variant="dock" />
              <button
                type="button"
                onClick={() => void handleStopGeneration()}
                data-testid="chapter-stop-btn"
                title={tr("停止生成并保留已写内容 (Ctrl+.)", "Stop and preserve text (Ctrl+.)")}
                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[#c45750] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#d1635c]"
              >
                <Square size={11} aria-hidden="true" />
                {tr("停止", "Stop")}
              </button>
            </>
          ) : (
            /* 常规态：章节切换 · 模型 · 续写 · 审稿 · 定稿 · 更多 */
            <>
              <div className="flex items-center">
                <button
                  type="button"
                  onClick={() => nav.toChapter?.(bookId, chapterNumber - 1)}
                  disabled={chapterNumber <= 1 || !nav.toChapter}
                  title={tr("上一章", "Previous chapter")}
                  aria-label={tr("上一章", "Previous chapter")}
                  className="inline-flex size-8 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/12 hover:text-white disabled:opacity-45"
                >
                  <ChevronLeft size={14} aria-hidden="true" />
                </button>
                <span className="px-0.5 text-[13px] font-medium tabular-nums text-white/95 select-none">
                  {tr(`第 ${chapterNumber} 章`, `Ch. ${chapterNumber}`)}
                </span>
                <button
                  type="button"
                  onClick={() => nav.toChapter?.(bookId, chapterNumber + 1)}
                  disabled={!nav.toChapter}
                  title={tr("下一章", "Next chapter")}
                  aria-label={tr("下一章", "Next chapter")}
                  className="inline-flex size-8 items-center justify-center rounded-full text-white/80 transition-colors hover:bg-white/12 hover:text-white disabled:opacity-45"
                >
                  <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>

              <ModelQuickTrigger variant="dock" />

              <button
                type="button"
                onClick={() => void handleContinueFromCursor()}
                data-testid="chapter-generate-btn"
                title={blocks.length === 0 ? tr("撰写本章 (Ctrl+Enter)", "Write chapter (Ctrl+Enter)") : tr("从光标处续写 (Ctrl+Enter)", "Continue from cursor (Ctrl+Enter)")}
                className="yz-ink-dock-primary inline-flex h-8 items-center justify-center px-5 text-[13.5px]"
              >
                {blocks.length === 0 ? tr("写本章", "Write") : tr("续写", "Continue")}
              </button>

              <button
                type="button"
                onClick={() => void handleRunReviewSuggestions()}
                disabled={auditing || blocks.length === 0}
                data-testid="chapter-review-btn"
                title={tr("逐段审稿建议（不整章覆盖）", "Paragraph review suggestions")}
                className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-[13px] text-white/90 transition-colors hover:bg-white/12 hover:text-white disabled:opacity-40"
              >
                {auditing && <Loader2 size={12} className="animate-spin" />}
                <span>{tr("审稿", "Review")}</span>
                {pendingSuggestionCount > 0 && (
                  <span className="rounded-full bg-[#7ce0c6]/25 px-1.5 text-[10px] font-semibold text-[#7ce0c6]">
                    {pendingSuggestionCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleFinalizeChapter()}
                disabled={finalizing || blocks.length === 0}
                data-testid="chapter-finalize-btn"
                title={tr("保存快照并定稿（更新设定前会先让你确认）", "Finalize chapter")}
                className="inline-flex h-8 items-center gap-1 rounded-full px-3 text-[13px] text-white/90 transition-colors hover:bg-white/12 hover:text-white disabled:opacity-40"
              >
                {finalizing && <Loader2 size={12} className="animate-spin" />}
                <span>{tr("定稿", "Finalize")}</span>
              </button>

              <button
                type="button"
                onClick={() => setDockMoreOpen((v) => !v)}
                aria-expanded={dockMoreOpen}
                aria-label={tr("更多写作操作", "More writing actions")}
                title={tr("更多操作（对照版本、撤销、字体、专注模式、侧栏）", "More actions")}
                data-testid="ink-dock-more-btn"
                className="inline-flex size-8 items-center justify-center rounded-full text-white/75 transition-colors hover:bg-white/12 hover:text-white"
              >
                <MoreHorizontal size={15} aria-hidden="true" />
              </button>
            </>
          )}

          {/* Origin-unfolding Glass Menu right above 墨岛 */}
          {dockMoreOpen && !isGenerating && (
            <div
              role="menu"
              data-testid="ink-dock-more-popover"
              className="yz-island-popover yz-unfold-up absolute bottom-[calc(100%+12px)] right-0 z-50 w-[228px] p-2 space-y-1 text-[var(--ink)]"
            >
              <button
                type="button"
                disabled={Boolean(compareDraft?.generating) || blocks.length === 0}
                onClick={() => {
                  setDockMoreOpen(false);
                  void handleWriteAlternateVersion();
                }}
                data-testid="chapter-compare-btn"
                className="flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-left text-[13px] hover:bg-[var(--soft)] disabled:opacity-40"
              >
                <Columns2 size={14} className="text-[var(--sub)]" aria-hidden="true" />
                <span>{tr("换模型再写一版对照", "Compare another model")}</span>
              </button>

              <button
                type="button"
                disabled={!undoHistoryRef.current.canUndo}
                onClick={() => {
                  setDockMoreOpen(false);
                  handleUndo();
                }}
                className="flex w-full items-center justify-between gap-2 rounded-full px-3 py-1.5 text-left text-[13px] hover:bg-[var(--soft)] disabled:opacity-40"
              >
                <span className="inline-flex items-center gap-2.5">
                  <Undo2 size={14} className="text-[var(--sub)]" aria-hidden="true" />
                  {tr("撤销我的修改", "Undo my edit")}
                </span>
                <span className="font-mono text-[10px] text-[var(--sub)]">Ctrl+Z</span>
              </button>

              <div className="flex items-center justify-between rounded-full bg-[var(--soft)] px-3 py-1 text-xs">
                <span className="text-[var(--sub)]">{tr("正文字体", "Font")}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => switchReadingFont("serif")}
                    aria-pressed={readingFont === "serif"}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-xs transition-colors",
                      readingFont === "serif" ? "bg-[var(--paper)] font-medium text-[var(--ink)] shadow-sm" : "text-[var(--sub)]",
                    )}
                  >
                    宋体
                  </button>
                  <button
                    type="button"
                    onClick={() => switchReadingFont("sans")}
                    aria-pressed={readingFont === "sans"}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-xs transition-colors",
                      readingFont === "sans" ? "bg-[var(--paper)] font-medium text-[var(--ink)] shadow-sm" : "text-[var(--sub)]",
                    )}
                  >
                    黑体
                  </button>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  setDockMoreOpen(false);
                  setFocusMode((v) => !v);
                }}
                className="flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-left text-[13px] hover:bg-[var(--soft)]"
              >
                {focusMode ? <Minimize2 size={14} className="text-[var(--sub)]" /> : <Maximize2 size={14} className="text-[var(--sub)]" />}
                <span>{focusMode ? tr("退出专注写作 (Esc)", "Exit focus") : tr("专注写作", "Focus mode")}</span>
              </button>

              {!focusMode && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setDockMoreOpen(false);
                      setDirOpen((v) => !v);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-left text-[13px] hover:bg-[var(--soft)]"
                  >
                    <PanelLeft size={14} className="text-[var(--sub)]" aria-hidden="true" />
                    <span>{dirOpen ? tr("收起章节目录", "Hide chapters") : tr("显示章节目录", "Show chapters")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDockMoreOpen(false);
                      userToggledRailRef.current = true;
                      setAiRailOpen((v) => !v);
                    }}
                    data-testid="toggle-ai-rail"
                    className="flex w-full items-center gap-2.5 rounded-full px-3 py-1.5 text-left text-[13px] hover:bg-[var(--soft)]"
                  >
                    <PanelRight size={14} className="text-[var(--sub)]" aria-hidden="true" />
                    <span>{aiRailOpen ? tr("收起右侧 AI 栏", "Hide AI panel") : tr("显示右侧 AI 栏", "Show AI panel")}</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right Floating Island: Resizable & Collapsible AI Panel (26px radius, glass, zero duplicate model selector) */}
      {!focusMode && aiRailOpen && (
        <div className="relative flex shrink-0">
          {/* Invisible drag edge to resize right AI island */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={tr("拖动调整右侧 AI 栏宽度", "Resize AI panel")}
            onMouseDown={handleStartRailDrag}
            className="absolute -left-[9px] top-6 bottom-6 z-20 w-[6px] cursor-col-resize rounded-full transition-colors hover:bg-[var(--blue)]/30"
          />
          <aside
            style={{ width: Math.min(aiRailWidth, viewportWidth < 1380 ? 248 : aiRailWidth) }}
            data-testid="chapter-ai-rail"
            className="yz-island flex h-full shrink-0 flex-col p-3.5 gap-3 overflow-hidden"
          >
            {/* Segmented Pill Tabs: 改稿 / 速查 / 版本 + 轻盈收起按钮 */}
            <div className="flex items-center gap-1.5">
              <SegmentedPill
                variant="soft"
                size="sm"
                value={aiTab}
                onChange={setAiTab}
                ariaLabel={tr("右侧助手视图", "AI panel tabs")}
                className="min-w-0 flex-1 justify-between"
                options={[
                  { id: "assist", label: tr("改稿", "Edit") },
                  { id: "truth", label: tr("速查", "Ref") },
                  { id: "versions", label: tr("版本", "History") },
                ]}
              />
              <button
                type="button"
                onClick={() => {
                  userToggledRailRef.current = true;
                  setAiRailOpen(false);
                }}
                title={tr("收起右侧 AI 栏", "Collapse AI panel")}
                aria-label={tr("收起右侧 AI 栏", "Collapse AI panel")}
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--sub)] opacity-60 transition-opacity hover:bg-[var(--soft)] hover:text-[var(--ink)] hover:opacity-100"
              >
                <PanelRight size={14} aria-hidden="true" />
              </button>
            </div>

            {/* Tab Content */}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto gap-3">
              {aiTab === "assist" && (
                <>
                  {/* 2x2 Quick Rewrite Pill Chips（未选段时真正置灰禁用，与底部「生成建议」严格一致；选中段落后立刻高亮可用） */}
                  <div className="grid grid-cols-2 gap-2">
                    {REWRITE_MODES.map((m) => {
                      const hasTarget = Boolean(selection || activeParagraphId);
                      const isDisabled = aiBusyMode !== null || isGenerating || !hasTarget;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          disabled={isDisabled}
                          title={!hasTarget ? tr("请先点选或划选左侧任意段落", "Select a paragraph first") : tr(m.label, m.labelEn)}
                          onClick={() => void handleSelectionRewrite(m.id)}
                          className={cn(
                            "inline-flex h-9 items-center justify-center gap-1.5 rounded-full px-3 text-[13.5px] font-medium transition-colors",
                            isDisabled
                              ? "bg-[var(--soft)] text-[var(--sub)] opacity-55 cursor-not-allowed"
                              : "bg-[var(--tint)] text-[var(--ink)] hover:brightness-95",
                          )}
                        >
                          {aiBusyMode === m.id && <Loader2 size={12} className="animate-spin" />}
                          {tr(m.label, m.labelEn)}
                        </button>
                      );
                    })}
                  </div>

                  {/* Subtle context preview or quiet empty-state hint */}
                  {(selection || activeParagraphPreview) ? (
                    <div className="rounded-[16px] bg-[var(--soft)] px-3.5 py-2.5 text-xs space-y-0.5">
                      <div className="font-medium text-[var(--ink)]">
                        {selection
                          ? tr(`已选中第 ${selection.paragraphIndex + 1} 段（${selection.text.length} 字）`, `Selected P${selection.paragraphIndex + 1}`)
                          : tr(`当前光标：第 ${(activeCaret?.index ?? 0) + 1} 段`, `Cursor at P${(activeCaret?.index ?? 0) + 1}`)}
                      </div>
                      <p className="truncate text-[11px] text-[var(--sub)]">
                        “{selection ? selection.text.slice(0, 40) : activeParagraphPreview}”
                      </p>
                    </div>
                  ) : (
                    <p className="px-2 text-xs leading-5 text-[var(--sub)]">
                      {tr("点选或划选左侧任意段落，即可一键润色、扩写或输入改稿想法。", "Click or highlight any paragraph on the left to polish or revise.")}
                    </p>
                  )}

                  {aiPreviewResult && (
                    <div className="rounded-[20px] bg-[var(--paper)] p-3.5 space-y-2.5 shadow-[var(--shadow-card)]">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-[var(--ink)]">{tr("改写建议", "Suggestion")}</span>
                        <span className="font-mono text-[var(--sub)]">{aiPreviewResult.model}</span>
                      </div>
                      <p className={cn("whitespace-pre-wrap text-[14px] leading-6 text-[var(--ink)]", fontClass)}>
                        {aiPreviewResult.text}
                      </p>
                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <button type="button" onClick={() => setAiPreviewResult(null)} className="inline-flex h-7 items-center rounded-full px-3 text-xs text-[var(--sub)] hover:bg-[var(--soft)]">
                          {tr("放弃", "Discard")}
                        </button>
                        <button type="button" onClick={handleApplyAiPreview} className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--blue)] px-3 text-xs font-medium text-[var(--paper)]">
                          <Check size={12} />
                          {tr("采纳替换", "Apply")}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Bottom Opaque Rounded Composer Card (22px radius, crisp dark-mode edge separation) */}
                  <div
                    className={cn(
                      "mt-auto rounded-[22px] border border-[var(--color-border-default)] bg-[var(--paper)] p-3.5 shadow-[var(--shadow-composer)] flex flex-col gap-3 transition-opacity",
                      isGenerating && "opacity-55",
                    )}
                  >
                    <textarea
                      rows={3}
                      disabled={isGenerating}
                      value={aiPrompt}
                      onChange={(e) => setAiPrompt(e.target.value)}
                      placeholder={tr("想怎么改这一段？", "How would you like to revise this?")}
                      className="yz-card-textarea w-full resize-none border-0 bg-transparent text-[13.5px] leading-6 text-[var(--ink)] outline-none placeholder:text-[var(--sub)] disabled:cursor-not-allowed"
                    />
                    <div className="flex items-center justify-end">
                      <button
                        type="button"
                        disabled={aiBusyMode !== null || isGenerating || !aiPrompt.trim()}
                        onClick={() => void handleSelectionRewrite("custom")}
                        data-testid="ai-suggest-submit"
                        className={cn(
                          "inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium transition-colors",
                          aiPrompt.trim() && aiBusyMode === null && !isGenerating
                            ? "bg-[var(--blue)] text-[var(--color-text-on-action)] hover:opacity-92"
                            : "bg-[var(--soft)] text-[var(--sub)] cursor-not-allowed",
                        )}
                      >
                        {aiBusyMode === "custom" ? <Loader2 size={12} className="animate-spin" /> : null}
                        {tr("生成建议", "Generate")}
                      </button>
                    </div>
                  </div>
                </>
              )}

              {aiTab === "truth" && (
                <div className="flex flex-1 flex-col gap-2.5">
                  <select
                    value={selectedTruthFile}
                    onChange={(e) => setSelectedTruthFile(e.target.value)}
                    className="h-9 w-full rounded-full border-0 bg-[var(--soft)] px-3.5 font-mono text-xs text-[var(--ink)] outline-none"
                  >
                    {truthFilesList.map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                  <textarea
                    rows={15}
                    value={truthFileText}
                    onChange={(e) => setTruthFileText(e.target.value)}
                    className="yz-card-textarea flex-1 rounded-[18px] border-0 bg-[var(--paper)] p-3.5 font-mono text-xs leading-5 text-[var(--ink)] outline-none resize-none"
                  />
                  <div className="flex items-center justify-between pt-1">
                    {nav.toTruth && (
                      <button type="button" onClick={() => nav.toTruth?.(bookId)} className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs text-[var(--blue)] hover:bg-[var(--tint)]">
                        <FileText size={12} />
                        {tr("全部设定", "All lore")}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={truthSaving}
                      onClick={() => void handleSaveTruthFile()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--blue)] px-4 text-xs font-medium text-[var(--paper)] disabled:opacity-50"
                    >
                      {truthSaving ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
                      {tr("保存设定", "Save")}
                    </button>
                  </div>
                </div>
              )}

              {aiTab === "versions" && (
                <div className="space-y-3">
                  <section className="rounded-[20px] bg-[var(--soft)] p-3.5 space-y-2">
                    <h3 className="text-xs font-semibold text-[var(--ink)]">{tr("本章节模型记录", "Models used")}</h3>
                    {modelHistory.length > 0 ? (
                      <div className="space-y-1.5">
                        {modelHistory.map((rec, i) => (
                          <div key={`${rec.savedAt}-${i}`} className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="truncate font-mono text-[var(--ink)]">
                              {rec.engineLabel} · {rec.model}
                            </span>
                            <span className="shrink-0 text-[var(--sub)]">
                              {rec.label ? `${rec.label} · ` : ""}{formatSavedTime(rec.savedAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[var(--sub)]">
                        {tr("生成、续写或定稿后自动记录每版所用模型。", "Recorded automatically after drafting or finalizing.")}
                      </p>
                    )}
                  </section>

                  <div className="rounded-[20px] bg-[var(--paper)] p-3">
                    <ChapterWorkspacePanel
                      key={`${chapterNumber}-${workspaceRevision}`}
                      bookId={bookId}
                      chapterNumber={chapterNumber}
                      t={t}
                      onChapterChanged={() => {
                        setWorkspaceRevision((v) => v + 1);
                        void refetch({ force: true });
                      }}
                      onChapterDeleted={() => nav.toBook(bookId)}
                    />
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
