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
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileText,
  History,
  Loader2,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Square,
  Undo2,
  Wand2,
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
  { id: "polish", label: "润色文笔", labelEn: "Polish" },
  { id: "expand", label: "细腻扩写", labelEn: "Expand" },
  { id: "tighten", label: "精简节奏", labelEn: "Tighten" },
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
  const [intentSaving, setIntentSaving] = useState(false);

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

  // Layout state (Left chapter dir + Right collapsible & resizable AI panel)
  const [focusMode, setFocusMode] = useState(false);
  const [dirOpen, setDirOpen] = useState(() => (typeof window === "undefined" ? true : window.innerWidth >= 1180));
  const initialRail = useMemo(() => loadAiRailPref(), []);
  const [aiRailOpen, setAiRailOpen] = useState(initialRail.open);
  const [aiRailWidth, setAiRailWidth] = useState(initialRail.width);
  const [aiTab, setAiTab] = useState<"assist" | "truth" | "versions">("assist");
  const draggingRailRef = useRef(false);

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
            ? tr("正在构思与撰写正文（等待模型返回）…", "Drafting chapter prose…")
            : payload.label,
        );
      } else if (payload?.totalChars) {
        setGenPhaseLabel(tr(`正在生成（已产出 ${payload.totalChars} 字）`, `Generating (${payload.totalChars} chars)`));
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

  // Scroll tracking: stop followLatest immediately when user scrolls upward
  const handlePaperScroll = useCallback(() => {
    const el = paperScrollRef.current;
    if (!el) return;
    recordChapterScrollPosition(bookId, chapterNumber, el.scrollTop);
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
    setGenPhaseLabel(tr("正在启动写作引擎…", "Starting writing engine…"));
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
    setGenPhaseLabel(tr(`正在从第 ${clampedIdx + 1} 段后续写…`, `Continuing after paragraph ${clampedIdx + 1}…`));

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
      detail: tr("已生成的所有段落均已保留，可直接编辑或从光标处续写。", "All generated paragraphs have been preserved."),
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
  const estimatedReadMinutes = Math.max(1, Math.round(metrics.totalChars / 450));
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
        "flex h-full min-h-0 w-full overflow-hidden bg-background",
        focusMode && "fixed inset-0 z-40",
      )}
    >
      {/* Left Rail: Chapter Directory (Stage 4: 左侧目录) */}
      {!focusMode && dirOpen && (
        <aside
          aria-label={tr("章节目录", "Chapter directory")}
          className="flex w-[196px] shrink-0 flex-col border-r border-[var(--color-border-subtle)] bg-[var(--color-surface-sidebar)]"
        >
          <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] px-3">
            <span className="truncate text-xs font-semibold text-foreground">
              {bookDetail?.book.title ?? tr("章节目录", "Chapters")}
            </span>
            <button
              type="button"
              onClick={() => setDirOpen(false)}
              title={tr("收起目录", "Collapse directory")}
              className="inline-flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <PanelLeft size={13} aria-hidden="true" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {chapters.map((ch) => {
              const current = ch.number === chapterNumber;
              return (
                <button
                  key={ch.number}
                  type="button"
                  onClick={() => nav.toChapter?.(bookId, ch.number)}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-[4px] px-2 py-1.5 text-left text-xs transition-colors",
                    current
                      ? "bg-selected font-medium text-accent-foreground"
                      : "text-foreground/85 hover:bg-secondary/70",
                  )}
                >
                  <span className="truncate">
                    <span className="mr-1 tabular-nums text-muted-foreground">{ch.number}.</span>
                    {ch.title || tr(`第 ${ch.number} 章`, `Chapter ${ch.number}`)}
                  </span>
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      ch.status === "approved"
                        ? "bg-[var(--color-complete)]"
                        : ch.status === "audit-failed"
                          ? "bg-danger-text"
                          : "bg-primary/50",
                    )}
                    title={ch.status}
                  />
                </button>
              );
            })}
            {!chapters.some((c) => c.number === chapterNumber) && (
              <div className="flex items-center justify-between rounded-[4px] bg-selected px-2 py-1.5 text-xs font-medium text-accent-foreground">
                <span className="truncate">{chapterNumber}. {chapterTitle}</span>
                <span className="text-[10px]">{tr("草稿", "Draft")}</span>
              </div>
            )}
          </div>
          <div className="border-t border-[var(--color-border-subtle)] p-2 space-y-1">
            <button
              type="button"
              onClick={() => nav.toChapter?.(bookId, nextNewChapterNumber)}
              className="yz-btn yz-btn-outline h-7 w-full text-xs"
            >
              <Plus size={12} aria-hidden="true" />
              {tr(`新建第 ${nextNewChapterNumber} 章`, `New Ch. ${nextNewChapterNumber}`)}
            </button>
          </div>
        </aside>
      )}

      {/* Center Column: Editorial Manuscript Sheet (Stage 1 + Stage 4: 中间稿纸) */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Writing Toolbar — Single-row crisp strip */}
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3">
          <div className="flex min-w-0 items-center gap-1">
            {!focusMode && !dirOpen && (
              <button
                type="button"
                onClick={() => setDirOpen(true)}
                title={tr("展开章节目录", "Expand directory")}
                className="inline-flex size-7 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <PanelLeft size={14} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              onClick={() => nav.toChapter?.(bookId, chapterNumber - 1)}
              disabled={chapterNumber <= 1 || !nav.toChapter}
              title={tr("上一章", "Previous chapter")}
              className="yz-btn yz-btn-ghost h-7 px-1 text-xs"
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <span className="whitespace-nowrap text-xs font-semibold tabular-nums text-foreground">
              {tr(`第 ${chapterNumber} 章`, `Ch. ${chapterNumber}`)}
            </span>
            <button
              type="button"
              onClick={() => nav.toChapter?.(bookId, chapterNumber + 1)}
              disabled={!nav.toChapter}
              title={tr("下一章", "Next chapter")}
              className="yz-btn yz-btn-ghost h-7 px-1 text-xs"
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>

            <span className="mx-1 hidden h-4 w-px bg-[var(--color-border-subtle)] sm:block" aria-hidden="true" />

            {/* 写作页常驻“引擎 · 模型”快捷按钮 (Stage 2) */}
            <ModelQuickTrigger compact className="max-w-[245px]" />
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* 唯一实心主按钮：生成/续写 或 停止 */}
            {isGenerating ? (
              <button
                type="button"
                onClick={() => void handleStopGeneration()}
                data-testid="chapter-stop-btn"
                title={`${tr("停止生成并保留已写内容", "Stop and preserve text")} (Ctrl+.)`}
                className="yz-btn yz-btn-danger h-7 px-2.5 text-xs"
              >
                <Square size={11} aria-hidden="true" />
                {tr("停止", "Stop")}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleContinueFromCursor()}
                data-testid="chapter-generate-btn"
                title={`${blocks.length === 0 ? tr("撰写本章", "Write chapter") : tr("从光标处续写", "Continue from cursor")} (Ctrl+Enter)`}
                className="yz-btn yz-btn-primary h-7 px-3 text-xs"
              >
                <Play size={11} aria-hidden="true" />
                {blocks.length === 0
                  ? tr("写本章", "Write chapter")
                  : tr("从光标处续写", "Continue")}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleRunReviewSuggestions()}
              disabled={auditing || blocks.length === 0}
              data-testid="chapter-review-btn"
              className="yz-btn yz-btn-outline h-7 px-2 text-xs"
            >
              {auditing ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} aria-hidden="true" />}
              {tr("审稿建议", "Review")}
              {pendingSuggestionCount > 0 && (
                <span className="ml-0.5 rounded-[4px] bg-primary/15 px-1 text-[10px] font-semibold text-primary">
                  {pendingSuggestionCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleWriteAlternateVersion()}
              disabled={Boolean(compareDraft?.generating) || blocks.length === 0}
              data-testid="chapter-compare-btn"
              title={tr("换模型再写一版并排对照", "Generate an alternate version to compare side-by-side")}
              className="yz-btn yz-btn-outline h-7 px-2 text-xs"
            >
              <Columns2 size={12} aria-hidden="true" />
              <span className="hidden 2xl:inline">{tr("换模型对照", "Compare")}</span>
            </button>

            <button
              type="button"
              onClick={() => void handleFinalizeChapter()}
              disabled={finalizing || blocks.length === 0}
              data-testid="chapter-finalize-btn"
              className="yz-btn h-7 border-[var(--color-complete)]/40 bg-[var(--color-status-success-surface)] px-2.5 text-xs font-medium text-[var(--color-complete)] hover:border-[var(--color-complete)]"
            >
              {finalizing ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} aria-hidden="true" />}
              {tr("定稿", "Finalize")}
            </button>

            <button
              type="button"
              onClick={handleUndo}
              disabled={!undoHistoryRef.current.canUndo}
              title={tr("撤销我的修改 (Ctrl+Z，不撤销 AI 流式生成)", "Undo my edit (Ctrl+Z)")}
              className="inline-flex size-7 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-35"
            >
              <Undo2 size={13} aria-hidden="true" />
            </button>

            <div className="inline-flex items-center rounded-[4px] border border-[var(--color-border-subtle)] p-0.5">
              <button
                type="button"
                onClick={() => switchReadingFont("serif")}
                aria-pressed={readingFont === "serif"}
                className={cn("h-5 rounded-[4px] px-1.5 text-[11px]", readingFont === "serif" ? "bg-selected font-medium text-accent-foreground" : "text-muted-foreground")}
              >
                宋体
              </button>
              <button
                type="button"
                onClick={() => switchReadingFont("sans")}
                aria-pressed={readingFont === "sans"}
                className={cn("h-5 rounded-[4px] px-1.5 text-[11px]", readingFont === "sans" ? "bg-selected font-medium text-accent-foreground" : "text-muted-foreground")}
              >
                黑体
              </button>
            </div>

            <button
              type="button"
              onClick={() => setFocusMode((v) => !v)}
              title={focusMode ? tr("退出专注 (Esc)", "Exit focus") : tr("专注写作", "Focus mode")}
              className="inline-flex size-7 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              {focusMode ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            </button>

            {!focusMode && (
              <button
                type="button"
                onClick={() => setAiRailOpen((v) => !v)}
                aria-pressed={aiRailOpen}
                title={aiRailOpen ? tr("收起右侧 AI 栏", "Collapse AI rail") : tr("展开右侧 AI 栏", "Expand AI rail")}
                data-testid="toggle-ai-rail"
                className={cn(
                  "inline-flex size-7 items-center justify-center rounded-[4px] transition-colors",
                  aiRailOpen ? "bg-selected text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                )}
              >
                <PanelRight size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </header>

        {/* Scrollable Paper Area */}
        <div
          ref={paperScrollRef}
          onScroll={handlePaperScroll}
          data-testid="chapter-scroll-container"
          className="flex-1 overflow-y-auto px-4 py-5 sm:px-7 sm:py-6"
        >
          <div className={cn("mx-auto w-full", compareDraft ? "max-w-[1160px]" : "max-w-[780px]")}>
            {/* Non-streaming / active engine stage progress bar (Stage 1) */}
            {isGenerating && (
              <div
                role="status"
                data-testid="generation-progress-banner"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--color-ai-unconfirmed-border)] bg-[var(--color-ai-unconfirmed-surface)] px-3 py-1.5 text-xs text-foreground"
              >
                <div className="flex items-center gap-2">
                  <Loader2 size={13} className="animate-spin text-primary" aria-hidden="true" />
                  <span className="font-medium">
                    {genPhaseLabel || (activeSupportsStreaming
                      ? tr("正在流式生成中（已完成段落可直接修改）…", "Streaming live (completed paragraphs are editable)…")
                      : tr("引擎不支持流式，正在后台完整生成…", "Batch generation in progress…"))}
                  </span>
                </div>
                <div className="flex items-center gap-3 tabular-nums text-muted-foreground">
                  {genStartTime && <span>{formatElapsed(genElapsedNow - genStartTime)}</span>}
                </div>
              </div>
            )}

            {/* Failure recovery banner: preserves generated text + "换模型重试" (Stage 2) */}
            {displayError && (
              <div
                role="alert"
                data-testid="generation-error-banner"
                className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-danger-text/30 bg-[var(--color-status-danger-surface)] px-3 py-2 text-xs text-danger-text"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
                  <span className="break-anywhere">
                    {displayError}
                    {blocks.length > 0 ? tr("（已生成的内容已保留在稿纸中）", " (Generated text preserved.)") : ""}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setModelSwitcherOpen(true)}
                    data-action="switch-model-retry"
                    className="yz-btn yz-btn-outline h-6 px-2 text-xs"
                  >
                    <RefreshCw size={11} aria-hidden="true" />
                    {tr("换模型重试", "Switch model & retry")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setGenError(null)}
                    className="inline-flex size-6 items-center justify-center rounded-[4px] hover:bg-black/5"
                  >
                    <X size={12} />
                  </button>
                </div>
              </div>
            )}

            {/* User edited earlier paragraph during streaming -> ask whether to rewrite trailing text (Stage 1) */}
            {showRewriteTrailingBanner && !isGenerating && (
              <div
                data-testid="rewrite-trailing-banner"
                className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--color-border-default)] bg-[var(--color-status-warning-surface)] px-3 py-2 text-xs text-[var(--color-status-warning-text)]"
              >
                <span>
                  {tr("检测到你在生成期间修改了前文，是否按最新修改重写后文？（不会自动执行）", "You edited earlier text during generation. Rewrite trailing AI paragraphs to match?")}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={rewritingTrailing}
                    onClick={() => void handleRewriteTrailing()}
                    className="yz-btn yz-btn-secondary h-6 px-2 text-xs"
                  >
                    {rewritingTrailing && <Loader2 size={11} className="animate-spin" />}
                    {tr("按修改重写后文", "Rewrite trailing text")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowRewriteTrailingBanner(false)}
                    className="yz-btn yz-btn-ghost h-6 px-2 text-xs"
                  >
                    {tr("暂不", "Dismiss")}
                  </button>
                </div>
              </div>
            )}

            {/* Audit summary strip */}
            {auditSummary && (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className={cn("font-semibold", auditSummary.passed ? "text-[var(--color-complete)]" : "text-[var(--color-status-warning-text)]")}>
                    {auditSummary.score !== undefined ? `${auditSummary.score} 分` : auditSummary.passed ? "通过" : "待优化"}
                  </span>
                  <span className="text-muted-foreground">{auditSummary.summary}</span>
                </div>
                <button type="button" onClick={() => setAuditSummary(null)} className="text-muted-foreground hover:text-foreground">
                  <X size={12} />
                </button>
              </div>
            )}

            {/* Post-finalize Setting Update Confirmation Drawer (Stage 3 loop) */}
            {settlePreviewOpen && (
              <div
                data-testid="settle-preview-card"
                className="mb-4 rounded-[4px] border border-[var(--color-complete)]/40 bg-[var(--color-surface-raised)] p-4 space-y-3 shadow-[var(--shadow-card)]"
              >
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-foreground">
                    {tr("定稿完成 · 确认更新作品设定", "Finalized · Confirm setting updates")}
                  </h2>
                  <button type="button" onClick={() => setSettlePreviewOpen(false)} className="text-muted-foreground hover:text-foreground">
                    <X size={14} />
                  </button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {tr("以下为本章定稿后的设定变更清单，确认勾选后才会写入设定文件：", "Review proposed setting updates before writing to truth files:")}
                </p>
                <div className="space-y-1.5">
                  {settleChanges.map((item, idx) => (
                    <label key={item.file} className="flex items-start gap-2 rounded-[4px] border border-[var(--color-border-subtle)] bg-rail/40 px-2.5 py-2 text-xs">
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
                        <div className="font-mono text-[11px] font-medium text-foreground">{item.file}</div>
                        <div className="text-muted-foreground">{item.summary}</div>
                      </div>
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => nav.toChapter?.(bookId, chapterNumber + 1)}
                    className="yz-btn yz-btn-ghost h-7 text-xs text-ink-accent"
                  >
                    {tr(`直接去写第 ${chapterNumber + 1} 章 →`, `Go to Chapter ${chapterNumber + 1} →`)}
                  </button>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setSettlePreviewOpen(false)} className="yz-btn yz-btn-outline h-7 text-xs">
                      {tr("跳过更新", "Skip")}
                    </button>
                    <button type="button" onClick={() => void handleConfirmSettingUpdates()} className="yz-btn yz-btn-secondary h-7 text-xs text-[var(--color-complete)]">
                      <Check size={12} />
                      {tr("确认写入设定", "Write updates")}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Main Manuscript Sheet (or Side-by-side 2-model compare view) */}
            <div className={cn("grid gap-4", compareDraft ? "grid-cols-1 lg:grid-cols-2" : "grid-cols-1")}>
              <div className="paper-sheet px-6 py-7 sm:px-10 sm:py-9">
                <header className="mb-5 border-b border-[var(--color-border-subtle)] pb-4 space-y-2.5">
                  <input
                    type="text"
                    value={chapterTitle}
                    onChange={(e) => {
                      setChapterTitle(e.target.value);
                      scheduleDraftSave(blocksRef.current, e.target.value);
                    }}
                    aria-label={tr("章节标题", "Chapter title")}
                    className="yz-inline-input w-full border-0 bg-transparent text-[22px] font-semibold leading-[1.35] text-foreground outline-none focus:ring-0"
                  />
                  {/* 本章意图：融入稿纸页眉，不再另起外框叠罗汉 */}
                  <div className="flex items-center gap-2 text-xs">
                    <span className="shrink-0 rounded-[4px] bg-secondary/75 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {tr("本章意图", "Intent")}
                    </span>
                    <input
                      type="text"
                      value={chapterIntent}
                      onChange={(e) => setChapterIntent(e.target.value)}
                      onBlur={() => {
                        if (chapterIntent.trim() !== (workspaceData?.brief ?? "").trim()) {
                          void handleSaveIntent();
                        }
                      }}
                      placeholder={tr("一句话写清本章要推进什么（可留空跳过）…", "One sentence for this chapter's goal (optional)…")}
                      data-testid="chapter-intent-input"
                      className="yz-inline-input min-w-0 flex-1 border-0 bg-transparent text-xs text-muted-foreground outline-none focus:text-foreground placeholder:text-muted-foreground/75"
                    />
                    {intentSaving && <Loader2 size={12} className="animate-spin text-muted-foreground" />}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground">
                    <span>{metrics.totalChars.toLocaleString()} {tr("字", "chars")}</span>
                    <span>{metrics.paragraphCount} {tr("段", "paras")}</span>
                    <span>{tr(`约 ${estimatedReadMinutes} 分钟`, `${estimatedReadMinutes}m read`)}</span>
                    {metrics.editedCount > 0 && (
                      <span className="text-[var(--color-complete)]">
                        {tr(`${metrics.editedCount} 段已手动修改`, `${metrics.editedCount} edited`)}
                      </span>
                    )}
                    {metrics.unconfirmedCount > 0 && (
                      <span className="text-ink-accent">
                        {tr(`${metrics.unconfirmedCount} 段待定稿`, `${metrics.unconfirmedCount} unconfirmed`)}
                      </span>
                    )}
                    <span>
                      {saveState === "saving"
                        ? tr("自动保存中…", "Saving…")
                        : lastSavedAt
                          ? tr(`已自动保存 ${formatSavedTime(lastSavedAt)}`, `Saved ${formatSavedTime(lastSavedAt)}`)
                          : tr("自动保存就绪", "Autosave ready")}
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
              </div>

              {/* Side-by-side alternate model version pane (Stage 2) */}
              {compareDraft && (
                <div
                  data-testid="model-compare-pane"
                  className="paper-sheet flex flex-col px-6 py-7 sm:px-8"
                >
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-3">
                    <div>
                      <div className="text-xs font-semibold text-foreground">{tr("另一模型对比版", "Alternate model draft")}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-ink-accent">{compareDraft.modelLabel}</div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!compareDraft.generating && compareDraft.content && (
                        <button
                          type="button"
                          onClick={handleAdoptCompareVersion}
                          data-action="adopt-compare-version"
                          className="yz-btn yz-btn-secondary h-7 text-xs text-[var(--color-complete)]"
                        >
                          <Check size={12} />
                          {tr("选用此版", "Use this version")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setCompareDraft(null)}
                        className="yz-btn yz-btn-ghost h-7 px-2 text-xs"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>

                  {compareDraft.generating ? (
                    <div className="flex flex-1 items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                      <Loader2 size={14} className="animate-spin text-primary" />
                      {tr(`正在用 ${compareDraft.modelLabel} 生成对照版本…`, `Generating with ${compareDraft.modelLabel}…`)}
                    </div>
                  ) : compareDraft.error ? (
                    <div className="space-y-3 py-6 text-xs text-danger-text">
                      <p>{compareDraft.error}</p>
                      <button type="button" onClick={() => setModelSwitcherOpen(true)} className="yz-btn yz-btn-outline h-7 text-xs">
                        {tr("换模型重试", "Switch model & retry")}
                      </button>
                    </div>
                  ) : (
                    <article className={cn("space-y-4 text-[17px] leading-[1.9] text-foreground whitespace-pre-wrap break-words", fontClass)}>
                      {compareDraft.content}
                    </article>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Floating "回到最新" pill — bottom-centered, high-contrast, never overlaps right-side text */}
        {!followLatest && isGenerating && (
          <button
            type="button"
            onClick={jumpToLatest}
            data-testid="jump-to-latest-btn"
            className="absolute bottom-5 left-1/2 z-20 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-[4px] bg-[var(--color-surface-inverse)] px-3.5 py-1.5 text-xs font-medium text-[var(--color-text-on-inverse)] shadow-[var(--shadow-dialog)] hover:opacity-90"
          >
            <ArrowDown size={13} aria-hidden="true" />
            {tr("回到最新", "Back to latest")}
          </button>
        )}
      </div>

      {/* Right Column: Resizable & Collapsible AI Rail (Stage 4: 右侧 AI 栏) */}
      {!focusMode && aiRailOpen && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={tr("拖动调整右侧 AI 栏宽度", "Resize AI panel")}
            onMouseDown={handleStartRailDrag}
            className="w-1 shrink-0 cursor-col-resize bg-[var(--color-border-subtle)] transition-colors hover:bg-primary/50"
          />
          <aside
            style={{ width: aiRailWidth }}
            data-testid="chapter-ai-rail"
            className="flex shrink-0 flex-col border-l border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] overflow-hidden"
          >
            {/* Tabs */}
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--color-border-subtle)] px-2">
              <div className="flex items-center gap-1">
                {([
                  { id: "assist", label: tr("AI 改稿", "AI Assist"), icon: Wand2 },
                  { id: "truth", label: tr("设定参考", "Settings"), icon: BookOpen },
                  { id: "versions", label: tr("版本记录", "Versions"), icon: History },
                ] as const).map((item) => {
                  const Icon = item.icon;
                  const activeTab = aiTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setAiTab(item.id)}
                      className={cn(
                        "inline-flex h-7 items-center gap-1 rounded-[4px] px-2 text-xs font-medium transition-colors",
                        activeTab ? "bg-selected text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                      )}
                    >
                      <Icon size={12} aria-hidden="true" />
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setAiRailOpen(false)}
                title={tr("收起 AI 栏", "Collapse")}
                className="inline-flex size-6 items-center justify-center rounded-[4px] text-muted-foreground hover:bg-secondary hover:text-foreground"
              >
                <X size={13} />
              </button>
            </div>

            {/* Tab Content */}
            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              {aiTab === "assist" && (
                <>
                  <div className="rounded-[4px] border border-[var(--color-border-subtle)] bg-rail/50 p-2.5 space-y-2">
                    <div className="space-y-0.5 text-xs">
                      <div className="font-medium text-foreground">
                        {selection
                          ? tr(`已选中第 ${selection.paragraphIndex + 1} 段（${selection.text.length} 字）`, `Selected P${selection.paragraphIndex + 1}`)
                          : activeCaret
                            ? tr(`当前光标：第 ${activeCaret.index + 1} 段`, `Cursor at P${activeCaret.index + 1}`)
                            : tr("点击左侧任意段落即可改写或续写", "Click any paragraph to edit or continue")}
                      </div>
                      {activeParagraphPreview && !selection && (
                        <p className="truncate text-[11px] text-muted-foreground">
                          “{activeParagraphPreview}”
                        </p>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      {REWRITE_MODES.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          disabled={aiBusyMode !== null}
                          onClick={() => void handleSelectionRewrite(m.id)}
                          className="yz-btn yz-btn-outline h-7 text-xs"
                        >
                          {aiBusyMode === m.id && <Loader2 size={11} className="animate-spin" />}
                          {tr(m.label, m.labelEn)}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* AI Prompt Box with permanent ModelQuickTrigger beside it (Stage 2) */}
                  <div className="rounded-[4px] border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] p-2.5 space-y-2">
                    <textarea
                      rows={3}
                      value={aiPrompt}
                      onChange={(e) => setAiPrompt(e.target.value)}
                      placeholder={tr("输入具体改稿要求（如：把对话改成冷嘲热讽、加一点雨夜环境细节）…", "Custom rewrite instruction…")}
                      className="w-full resize-none border-0 bg-transparent text-xs leading-5 text-foreground outline-none placeholder:text-muted-foreground"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-border-subtle)] pt-2">
                      <ModelQuickTrigger compact />
                      <button
                        type="button"
                        disabled={aiBusyMode !== null || !aiPrompt.trim()}
                        onClick={() => void handleSelectionRewrite("custom")}
                        className="yz-btn yz-btn-secondary h-7 px-2.5 text-xs"
                      >
                        {aiBusyMode === "custom" ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                        {tr("生成改稿建议", "Suggest")}
                      </button>
                    </div>
                  </div>

                  {aiPreviewResult && (
                    <div className="rounded-[4px] border border-[var(--color-ai-unconfirmed-border)] bg-[var(--color-ai-unconfirmed-surface)] p-3 space-y-2">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-foreground">{tr("改写建议预览", "Rewrite preview")}</span>
                        <span className="font-mono text-muted-foreground">{aiPreviewResult.model}</span>
                      </div>
                      <p className={cn("whitespace-pre-wrap text-[14px] leading-6 text-foreground", fontClass)}>
                        {aiPreviewResult.text}
                      </p>
                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <button type="button" onClick={() => setAiPreviewResult(null)} className="yz-btn yz-btn-ghost h-6 px-2 text-xs">
                          {tr("放弃", "Discard")}
                        </button>
                        <button type="button" onClick={handleApplyAiPreview} className="yz-btn yz-btn-secondary h-6 px-2.5 text-xs text-[var(--color-complete)]">
                          <Check size={12} />
                          {tr("采纳替换", "Apply")}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Quick shortcut to chat */}
                  <div className="pt-2 border-t border-[var(--color-border-subtle)] flex items-center justify-between text-xs text-muted-foreground">
                    <span>{tr("需要深度剧情讨论？", "Need deeper plot discussion?")}</span>
                    <button type="button" onClick={() => nav.toBook(bookId)} className="text-ink-accent hover:underline">
                      {tr("前往作品对话 →", "Open work chat →")}
                    </button>
                  </div>
                </>
              )}

              {aiTab === "truth" && (
                <div className="space-y-2.5">
                  <p className="text-[11px] text-muted-foreground">
                    {tr("生成期间可直接查看和修改作品设定，不打断当前写作任务。", "View or edit settings even while generating.")}
                  </p>
                  <select
                    value={selectedTruthFile}
                    onChange={(e) => setSelectedTruthFile(e.target.value)}
                    className="yz-input h-8 text-xs font-mono"
                  >
                    {truthFilesList.map((name) => (
                      <option key={name} value={name}>{name}</option>
                    ))}
                  </select>
                  <textarea
                    rows={16}
                    value={truthFileText}
                    onChange={(e) => setTruthFileText(e.target.value)}
                    className="yz-textarea font-mono text-xs leading-5"
                  />
                  <div className="flex items-center justify-between">
                    {nav.toTruth && (
                      <button type="button" onClick={() => nav.toTruth?.(bookId)} className="text-xs text-ink-accent hover:underline">
                        <FileText size={12} className="mr-1 inline" />
                        {tr("全部设定文件", "All settings")}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={truthSaving}
                      onClick={() => void handleSaveTruthFile()}
                      className="yz-btn yz-btn-secondary h-7 text-xs"
                    >
                      {truthSaving ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />}
                      {tr("保存设定", "Save")}
                    </button>
                  </div>
                </div>
              )}

              {aiTab === "versions" && (
                <div className="space-y-3">
                  {/* 每版所用模型记录 (Stage 2) */}
                  <section className="rounded-[4px] border border-[var(--color-border-subtle)] bg-rail/40 p-2.5 space-y-2">
                    <h3 className="text-xs font-semibold text-foreground">{tr("本章节模型使用记录", "Models used for this chapter")}</h3>
                    {modelHistory.length > 0 ? (
                      <div className="space-y-1.5">
                        {modelHistory.map((rec, i) => (
                          <div key={`${rec.savedAt}-${i}`} className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="truncate font-mono text-foreground">
                              {rec.engineLabel} · {rec.model}
                            </span>
                            <span className="shrink-0 text-muted-foreground">
                              {rec.label ? `${rec.label} · ` : ""}{formatSavedTime(rec.savedAt)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        {tr("生成、续写或定稿后，这里会自动记录每版所用模型。", "Models used during drafting and finalizing appear here.")}
                      </p>
                    )}
                  </section>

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
              )}
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
