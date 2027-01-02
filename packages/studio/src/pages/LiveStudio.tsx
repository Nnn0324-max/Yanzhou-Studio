import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowDownToLine,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileCode2,
  FileText,
  Loader2,
  PanelRight,
  PanelRightClose,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  XCircle,
} from "lucide-react";
import { Streamdown } from "streamdown";
import { cjk } from "@streamdown/cjk";
import { fetchJson, putApi } from "../hooks/use-api";
import { useNewSSEMessages, type SSEMessage } from "../hooks/use-sse";
import {
  getTaskArtifactId,
  useTaskCenterStore,
  type TaskArtifactView,
  type TaskSnapshotView,
  type TaskStageView,
} from "../store/task-center";
import { useChatStore } from "../store/chat";
import { notify } from "../store/ui-feedback";
import { formatElapsed, formatKernelDisplay, ModelStatusBar } from "../components/ModelStatusBar";
import { StatusBadge } from "../components/primitives";
import { REASONING_EFFORT_LABELS } from "../hooks/use-reasoning-effort";
import { MARKDOWN_GRID_COMPONENTS } from "../components/markdown-grid-table";
import { setProjectChatSessionId } from "./chat-page-state";

const streamdownPlugins = { cjk };

interface CreationNav {
  toBook: (id: string) => void;
  toChat: () => void;
  toDashboard: () => void;
  toBookCreate: () => void;
  toLogs?: (taskId?: string) => void;
  toFilmStudio?: (id: string) => void;
}

const ACTIVE_STATUSES = new Set(["running", "processing", "cancelling"]);

const STATUS_META: Record<string, { readonly label: string; readonly icon: React.ReactNode; readonly tone: string }> = {
  running: { label: "执行中", icon: <Loader2 size={14} className="animate-spin" />, tone: "text-primary bg-primary/10 border-primary/25" },
  processing: { label: "执行中", icon: <Loader2 size={14} className="animate-spin" />, tone: "text-primary bg-primary/10 border-primary/25" },
  cancelling: { label: "正在停止", icon: <Loader2 size={14} className="animate-spin" />, tone: "text-muted-foreground bg-muted/60 border-border" },
  completed: { label: "已完成", icon: <CheckCircle2 size={14} />, tone: "text-[var(--color-status-success-text)] bg-[var(--color-status-success-surface)] border-[var(--color-border-subtle)]" },
  error: { label: "执行失败", icon: <XCircle size={14} />, tone: "text-destructive bg-destructive/10 border-destructive/25" },
  cancelled: { label: "已取消", icon: <Square size={13} />, tone: "text-muted-foreground bg-muted/60 border-border" },
};

type ArtifactCategory = "all" | "world" | "outline" | "characters" | "chapter" | "diff";

const CATEGORY_LABELS: ReadonlyArray<{ readonly key: ArtifactCategory; readonly label: string }> = [
  { key: "all", label: "全部" },
  { key: "world", label: "设定" },
  { key: "outline", label: "大纲" },
  { key: "characters", label: "人物" },
  { key: "chapter", label: "章节" },
  { key: "diff", label: "差异" },
];

function artifactCategory(kind: string): Exclude<ArtifactCategory, "all"> {
  if (kind === "diff") return "diff";
  if (kind === "chapter") return "chapter";
  if (kind === "characters" || kind === "character") return "characters";
  if (kind === "outline" || kind === "volume") return "outline";
  return "world";
}

function stageViews(task: TaskSnapshotView | null, previewStages: ReadonlyArray<TaskStageView>): TaskStageView[] {
  const source = previewStages.length > 0 ? previewStages : (task?.execution.stages ?? []);
  const status = task?.execution.status ?? "";
  const running = ACTIVE_STATUSES.has(status);
  const failed = status === "error";
  const cancelled = status === "cancelled";
  let markerPlaced = false;
  return source.map((stage) => {
    if (stage.status === "completed") return stage;
    if (running && !markerPlaced) {
      markerPlaced = true;
      return { ...stage, status: "active" as const };
    }
    if ((failed || cancelled) && !markerPlaced && (stage.status === "active" || stage.status === "pending")) {
      markerPlaced = true;
      return { ...stage, status: failed ? "error" as const : "cancelled" as const };
    }
    return { ...stage, status: "pending" as const };
  });
}

function relativeTime(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp);
  if (diff < 5000) return "刚刚";
  if (diff < 60_000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  return new Date(timestamp).toLocaleTimeString();
}

function redactAndTruncateRaw(value: unknown): string {
  const REDACT_KEY_RE = /(api[-_]?key|token|secret|password|authorization|cookie)/i;
  const sanitize = (input: unknown, depth: number): unknown => {
    if (depth > 4) return "…";
    if (typeof input === "string") {
      return input.length > 600 ? `${input.slice(0, 600)}…（已截断，共 ${input.length} 字符）` : input;
    }
    if (Array.isArray(input)) {
      const sliced = input.slice(0, 20).map((item) => sanitize(item, depth + 1));
      if (input.length > 20) sliced.push(`…（共 ${input.length} 项）`);
      return sliced;
    }
    if (input && typeof input === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        out[k] = REDACT_KEY_RE.test(k) ? "[已脱敏]" : sanitize(v, depth + 1);
      }
      return out;
    }
    return input;
  };
  try {
    const text = JSON.stringify(sanitize(value, 0), null, 2);
    return text.length > 6000 ? `${text.slice(0, 6000)}\n…（输出过长已截断）` : text;
  } catch {
    return "[无法序列化]";
  }
}

interface DiffHunk {
  readonly id: string;
  readonly beforeStart: number;
  readonly beforeLines: ReadonlyArray<string>;
  readonly afterLines: ReadonlyArray<string>;
  readonly contextBefore: ReadonlyArray<string>;
  readonly contextAfter: ReadonlyArray<string>;
  readonly beforeRange: readonly [number, number];
}

function computeDiffHunks(beforeText: string, afterText: string): { hunks: DiffHunk[]; beforeAll: string[]; unchanged: boolean } {
  const beforeAll = beforeText.split("\n");
  const afterAll = afterText.split("\n");
  if (beforeText === afterText) return { hunks: [], beforeAll, unchanged: true };

  // Prefix/suffix trim + paragraph/line diff grouping (clean, fast, zero external deps).
  let prefix = 0;
  const minLen = Math.min(beforeAll.length, afterAll.length);
  while (prefix < minLen && beforeAll[prefix] === afterAll[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < minLen - prefix
    && beforeAll[beforeAll.length - 1 - suffix] === afterAll[afterAll.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const bSlice = beforeAll.slice(prefix, beforeAll.length - suffix);
  const aSlice = afterAll.slice(prefix, afterAll.length - suffix);

  // Split large diff into paragraph hunks when blank lines align, else single hunk.
  const bGroups: string[][] = [[]];
  for (const line of bSlice) {
    if (line.trim() === "" && bGroups[bGroups.length - 1]!.length > 0) bGroups.push([]);
    else bGroups[bGroups.length - 1]!.push(line);
  }
  const aGroups: string[][] = [[]];
  for (const line of aSlice) {
    if (line.trim() === "" && aGroups[aGroups.length - 1]!.length > 0) aGroups.push([]);
    else aGroups[aGroups.length - 1]!.push(line);
  }

  const hunks: DiffHunk[] = [];
  if (bGroups.length > 1 && bGroups.length === aGroups.length) {
    let cursor = prefix;
    for (let i = 0; i < bGroups.length; i += 1) {
      const bLines = bGroups[i]!;
      const aLines = aGroups[i]!;
      const start = cursor;
      cursor += bLines.length + (i < bGroups.length - 1 ? 1 : 0);
      if (bLines.join("\n") === aLines.join("\n")) continue;
      hunks.push({
        id: `hunk-${start}-${i}`,
        beforeStart: start,
        beforeLines: bLines,
        afterLines: aLines,
        contextBefore: beforeAll.slice(Math.max(0, start - 2), start),
        contextAfter: beforeAll.slice(start + bLines.length, start + bLines.length + 2),
        beforeRange: [start, start + bLines.length],
      });
    }
  } else {
    hunks.push({
      id: `hunk-${prefix}-0`,
      beforeStart: prefix,
      beforeLines: bSlice,
      afterLines: aSlice,
      contextBefore: beforeAll.slice(Math.max(0, prefix - 2), prefix),
      contextAfter: beforeAll.slice(beforeAll.length - suffix, beforeAll.length - suffix + 2),
      beforeRange: [prefix, beforeAll.length - suffix],
    });
  }

  return { hunks, beforeAll, unchanged: hunks.length === 0 };
}

function ArtifactDiffView({
  artifact,
  bookId,
  onApplied,
}: {
  readonly artifact: TaskArtifactView;
  readonly bookId?: string;
  readonly onApplied: () => void;
}) {
  const [appliedHunks, setAppliedHunks] = useState<Record<string, boolean>>({});
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const { hunks, unchanged } = useMemo(
    () => computeDiffHunks(artifact.beforeContent ?? "", artifact.afterContent ?? artifact.content ?? ""),
    [artifact.beforeContent, artifact.afterContent, artifact.content],
  );

  const canApply = Boolean(bookId && artifact.chapterNumber && artifact.chapterNumber > 0);

  const applyHunk = async (hunk: DiffHunk) => {
    if (!canApply || !bookId || !artifact.chapterNumber || applyingId) return;
    setApplyingId(hunk.id);
    try {
      const current = await fetchJson<{ content: string; sha256?: string }>(
        `/books/${encodeURIComponent(bookId)}/chapters/${artifact.chapterNumber}`,
      );
      const currentLines = current.content.split("\n");
      const oldSnippet = hunk.beforeLines.join("\n");
      const newSnippet = hunk.afterLines.join("\n");
      let nextContent: string;
      const rangeLines = currentLines.slice(hunk.beforeRange[0], hunk.beforeRange[1]).join("\n");
      if (rangeLines === oldSnippet) {
        const nextLines = [...currentLines];
        nextLines.splice(hunk.beforeRange[0], hunk.beforeLines.length, ...hunk.afterLines);
        nextContent = nextLines.join("\n");
      } else if (oldSnippet && current.content.includes(oldSnippet)) {
        nextContent = current.content.replace(oldSnippet, newSnippet);
      } else {
        throw new Error("原文已发生变动，无法安全定位该段；请打开章节手动比对。");
      }
      await putApi(`/books/${encodeURIComponent(bookId)}/chapters/${artifact.chapterNumber}`, {
        content: nextContent,
        ...(current.sha256 ? { expectedHash: current.sha256 } : {}),
      });
      setAppliedHunks((prev) => ({ ...prev, [hunk.id]: true }));
      notify({ kind: "success", title: "已采纳该段修改", detail: `已写入第 ${artifact.chapterNumber} 章。` });
      onApplied();
    } catch (error) {
      notify({ kind: "error", title: "采纳修改失败", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setApplyingId(null);
    }
  };

  const applyAllHunks = async () => {
    if (!canApply || !bookId || !artifact.chapterNumber || applyingId) return;
    setApplyingId("__all__");
    try {
      const current = await fetchJson<{ content: string; sha256?: string }>(
        `/books/${encodeURIComponent(bookId)}/chapters/${artifact.chapterNumber}`,
      );
      const nextContent = artifact.afterContent ?? artifact.content ?? "";
      await putApi(`/books/${encodeURIComponent(bookId)}/chapters/${artifact.chapterNumber}`, {
        content: nextContent,
        ...(current.sha256 ? { expectedHash: current.sha256 } : {}),
      });
      const nextApplied: Record<string, boolean> = {};
      for (const hunk of hunks) nextApplied[hunk.id] = true;
      setAppliedHunks(nextApplied);
      notify({ kind: "success", title: "已采纳全部修改", detail: `已写入第 ${artifact.chapterNumber} 章。` });
      onApplied();
    } catch (error) {
      notify({ kind: "error", title: "采纳全部修改失败", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setApplyingId(null);
    }
  };

  const allApplied = hunks.length > 0 && hunks.every((hunk) => appliedHunks[hunk.id] === true);

  if (unchanged) {
    return (
      <div className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-6 text-xs text-muted-foreground">
        修改前后内容完全一致，没有差异。
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {canApply && hunks.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] px-3 py-2 text-xs">
          <span className="tabular-nums text-muted-foreground">共 {hunks.length} 处差异</span>
          <button
            type="button"
            disabled={allApplied || applyingId !== null}
            onClick={() => void applyAllHunks()}
            data-action="diff-apply-all"
            className={allApplied
              ? "yz-btn h-6 rounded px-2.5 text-xs bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)] cursor-default"
              : "yz-btn yz-btn-primary h-6 rounded px-2.5 text-xs"}
          >
            {applyingId === "__all__"
              ? <Loader2 size={12} className="animate-spin" aria-hidden="true" />
              : allApplied ? <Check size={12} aria-hidden="true" /> : null}
            {allApplied ? "已全部采纳" : "全部采纳"}
          </button>
        </div>
      )}
      {hunks.map((hunk, idx) => {
        const isApplied = appliedHunks[hunk.id] === true;
        return (
          <section key={hunk.id} className="overflow-hidden rounded-md border border-[var(--color-border-default)] bg-[var(--color-surface-raised)]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] bg-rail px-3 py-1.5 text-xs">
              <span className="tabular-nums text-muted-foreground">
                差异 #{idx + 1}（第 {hunk.beforeStart + 1} 行起，-{hunk.beforeLines.length} / +{hunk.afterLines.length}）
              </span>
              {canApply && (
                <button
                  type="button"
                  disabled={isApplied || applyingId !== null}
                  onClick={() => void applyHunk(hunk)}
                  className={isApplied
                    ? "yz-btn h-6 rounded px-2 text-xs bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)] cursor-default"
                    : "yz-btn yz-btn-secondary h-6 rounded px-2 text-xs"}
                >
                  {applyingId === hunk.id
                    ? <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                    : isApplied ? <Check size={12} aria-hidden="true" /> : null}
                  {isApplied ? "已采纳" : "采纳此段修改"}
                </button>
              )}
            </div>
            <div className="font-mono text-xs leading-6">
              {hunk.contextBefore.map((line, i) => (
                <div key={`cb-${i}`} className="whitespace-pre-wrap break-words px-3 text-muted-foreground">{line || " "}</div>
              ))}
              {hunk.beforeLines.map((line, i) => (
                <div key={`b-${i}`} className="whitespace-pre-wrap break-words bg-[var(--color-status-danger-surface)] px-3 text-danger-text">
                  <span className="mr-2 select-none opacity-70">-</span>
                  {line || " "}
                </div>
              ))}
              {hunk.afterLines.map((line, i) => (
                <div key={`a-${i}`} className="whitespace-pre-wrap break-words bg-[var(--color-status-success-surface)] px-3 text-[var(--color-status-success-text)]">
                  <span className="mr-2 select-none opacity-70">+</span>
                  {line || " "}
                </div>
              ))}
              {hunk.contextAfter.map((line, i) => (
                <div key={`ca-${i}`} className="whitespace-pre-wrap break-words px-3 text-muted-foreground">{line || " "}</div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

type NarrowTab = "tasks" | "preview" | "details";

export function LiveStudio({
  nav,
  sse,
  active = true,
}: {
  nav: CreationNav;
  sse?: { messages: ReadonlyArray<SSEMessage>; connected?: boolean };
  active?: boolean;
}) {
  const tasks = useTaskCenterStore((state) => state.tasks);
  const loading = useTaskCenterStore((state) => state.loading);
  const listError = useTaskCenterStore((state) => state.error);
  const selectedTaskId = useTaskCenterStore((state) => state.selectedTaskId);
  const preview = useTaskCenterStore((state) => state.preview);
  const previewLoading = useTaskCenterStore((state) => state.previewLoading);
  const previewError = useTaskCenterStore((state) => state.previewError);
  const actionError = useTaskCenterStore((state) => state.actionError);
  const refreshTasks = useTaskCenterStore((state) => state.refresh);
  const selectTask = useTaskCenterStore((state) => state.select);
  const loadPreview = useTaskCenterStore((state) => state.loadPreview);
  const patchPreviewArtifact = useTaskCenterStore((state) => state.patchPreviewArtifact);
  const setActionError = useTaskCenterStore((state) => state.setActionError);

  const [now, setNow] = useState(() => Date.now());
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<ArtifactCategory>("all");
  const [followLatest, setFollowLatest] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [deletingTaskId, setDeletingTaskId] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [showRawArtifact, setShowRawArtifact] = useState(false);
  const [taskFilter, setTaskFilter] = useState<"all" | "running" | "done" | "failed">("all");
  const [collapsedWorks, setCollapsedWorks] = useState<Set<string>>(() => new Set());
  const [detailsOpen, setDetailsOpen] = useState(() => (typeof window === "undefined" ? true : window.innerWidth >= 1280));
  const [narrowTab, setNarrowTab] = useState<NarrowTab>("preview");
  const [pageVisible, setPageVisible] = useState(() => (typeof document === "undefined" ? true : !document.hidden));

  const previewScrollRef = useRef<HTMLDivElement>(null);
  const previewTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const onVisibility = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const liveActive = active && pageVisible;

  const selectedTask = useMemo(
    () => tasks.find((task) => task.execution.id === selectedTaskId) ?? null,
    [tasks, selectedTaskId],
  );
  const selectedRunning = selectedTask ? ACTIVE_STATUSES.has(selectedTask.execution.status) : false;

  useEffect(() => {
    if (!liveActive) return undefined;
    void refreshTasks();
    const timer = window.setInterval(() => void refreshTasks(), 8000);
    const onFocus = () => void refreshTasks();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [liveActive, refreshTasks]);

  useEffect(() => {
    return () => {
      if (previewTimerRef.current !== null) {
        window.clearTimeout(previewTimerRef.current);
        previewTimerRef.current = null;
      }
    };
  }, []);

  // 仅在页面可见且有运行中任务时每秒刷新计时。
  const anyRunning = tasks.some((task) => ACTIVE_STATUSES.has(task.execution.status));
  useEffect(() => {
    if (!liveActive || (!anyRunning && !selectedRunning)) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [liveActive, anyRunning, selectedRunning]);

  const schedulePreview = useCallback((delay = 450) => {
    if (!liveActive) return;
    if (previewTimerRef.current !== null) return;
    previewTimerRef.current = window.setTimeout(() => {
      previewTimerRef.current = null;
      const id = useTaskCenterStore.getState().selectedTaskId;
      if (id) void loadPreview(id);
    }, delay);
  }, [liveActive, loadPreview]);

  useEffect(() => {
    if (!liveActive || !selectedTask) return;
    const st = selectedTask.execution.status;
    schedulePreview(st === "completed" || st === "error" || st === "cancelled" ? 60 : 500);
  }, [liveActive, selectedTask?.execution.id, selectedTask?.execution.status, selectedTask?.updatedAt, schedulePreview, selectedTask]);

  useNewSSEMessages(sse?.messages ?? [], (message) => {
    if (!liveActive) return;
    if (message.event === "task:preview") {
      const data = message.data as {
        taskId?: string;
        executionId?: string;
        artifactId?: string;
        kind?: string;
        title?: string;
        chapterNumber?: number;
        state?: "generating" | "candidate" | "saved";
        delta?: string;
        content?: string;
        text?: string;
        beforeContent?: string;
        afterContent?: string;
        phase?: string;
        chars?: number;
        updatedAt?: number;
      } | null;
      const targetId = data?.taskId ?? data?.executionId;
      if (targetId && targetId === useTaskCenterStore.getState().selectedTaskId) {
        patchPreviewArtifact({
          taskId: targetId,
          artifactId: data?.artifactId,
          kind: data?.kind,
          title: data?.title,
          chapterNumber: data?.chapterNumber,
          state: data?.state,
          delta: data?.delta,
          content: data?.content ?? data?.text,
          beforeContent: data?.beforeContent,
          afterContent: data?.afterContent,
          phase: data?.phase,
          chars: data?.chars,
          updatedAt: data?.updatedAt,
        });
      }
      return;
    }
    if (message.event === "draft:delta") {
      const data = message.data as { executionId?: string; taskId?: string; text?: string; chapterNumber?: number; title?: string; kind?: string } | null;
      const targetId = data?.taskId ?? data?.executionId;
      if (targetId && data?.text && targetId === useTaskCenterStore.getState().selectedTaskId) {
        patchPreviewArtifact({
          taskId: targetId,
          kind: data.kind ?? "chapter",
          title: data.title,
          chapterNumber: data.chapterNumber,
          state: "generating",
          delta: data.text,
        });
      }
      return;
    }
    if (message.event === "task:update") {
      schedulePreview(450);
      return;
    }
    if (
      message.event === "write:complete" || message.event === "write:error"
      || message.event === "draft:complete" || message.event === "draft:error"
      || message.event === "revise:complete" || message.event === "revise:error"
      || message.event === "rewrite:complete" || message.event === "rewrite:error"
      || message.event === "chapter:restored" || message.event === "chapter:deleted"
    ) {
      schedulePreview(350);
    }
  });

  useEffect(() => {
    setSelectedArtifactId(null);
    setCategoryFilter("all");
    setFollowLatest(true);
    setShowRaw(false);
    setShowRawArtifact(false);
  }, [selectedTaskId]);

  const allArtifacts = preview?.artifacts ?? [];
  const availableCategories = useMemo(() => {
    const present = new Set<Exclude<ArtifactCategory, "all">>();
    for (const artifact of allArtifacts) present.add(artifactCategory(artifact.kind));
    return CATEGORY_LABELS.filter((item) => item.key === "all" || present.has(item.key));
  }, [allArtifacts]);

  const artifacts = useMemo(
    () => (categoryFilter === "all" ? allArtifacts : allArtifacts.filter((a) => artifactCategory(a.kind) === categoryFilter)),
    [allArtifacts, categoryFilter],
  );

  const activeArtifact = useMemo(() => {
    if (artifacts.length === 0) return null;
    if (selectedArtifactId) {
      const matched = artifacts.find((item) => getTaskArtifactId(item) === selectedArtifactId);
      if (matched) return matched;
    }
    return artifacts[0] ?? null;
  }, [artifacts, selectedArtifactId]);

  const activeArtifactId = activeArtifact ? getTaskArtifactId(activeArtifact) : null;
  const activeContent = activeArtifact?.content ?? "";

  // 跟随最新内容：仅当用户停留在底部时自动滚动；用户向上阅读即暂停。
  useEffect(() => {
    if (!followLatest || !activeContent || activeArtifact?.kind === "diff") return;
    const element = previewScrollRef.current;
    if (!element) return;
    const frame = window.requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeContent, followLatest, activeArtifactId, activeArtifact?.kind]);

  const onPreviewScroll = () => {
    const element = previewScrollRef.current;
    if (!element) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    if (nearBottom !== followLatest) setFollowLatest(nearBottom);
  };

  const runAction = async (action: "stop" | "retry" | "resume") => {
    if (!selectedTask || busyAction) return;
    const taskId = selectedTask.execution.id;
    setBusyAction(action);
    setActionError(null);
    try {
      if (action === "stop") {
        const result = await fetchJson<{ ok: boolean; stopped: boolean; message?: string }>(
          `/tasks/${encodeURIComponent(taskId)}/stop`,
          { method: "POST" },
        );
        if (!result.stopped) {
          notify({ kind: "info", title: "任务已经结束", detail: result.message ?? "没有正在运行的执行。" });
        } else {
          notify({ kind: "info", title: "已请求停止任务", detail: "已写入磁盘的章节与状态文件会保留。" });
        }
      } else {
        const result = await fetchJson<{ accepted?: boolean; message?: string; taskId?: string; skipped?: boolean }>(
          `/tasks/${encodeURIComponent(taskId)}/retry`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: action }),
          },
        );
        if (result?.accepted === false) {
          const msg = result.message ?? "服务端未接受本次任务请求。";
          setActionError(msg);
          notify({ kind: "error", title: action === "resume" ? "恢复任务未接受" : "重试任务未接受", detail: msg });
        } else if (result.skipped) {
          notify({ kind: "info", title: "已有结果", detail: result.message });
        } else {
          if (result.taskId) selectTask(result.taskId);
          notify({
            kind: "success",
            title: action === "resume" ? "已从检查点恢复任务" : "已提交重试任务",
            detail: "新任务会在后台继续，可在任务列表查看进度。",
          });
        }
      }
      await new Promise((done) => setTimeout(done, 450));
      await refreshTasks();
      const nextSelected = useTaskCenterStore.getState().selectedTaskId;
      if (nextSelected) await loadPreview(nextSelected);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setActionError(message);
      notify({
        kind: "error",
        title: action === "stop" ? "停止任务失败" : action === "resume" ? "从检查点恢复失败" : "重新执行失败",
        detail: message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const groups = useMemo(() => {
    const running = tasks.filter((task) => ACTIVE_STATUSES.has(task.execution.status));
    const done = tasks.filter((task) => task.execution.status === "completed");
    const failed = tasks.filter((task) => task.execution.status === "error" || task.execution.status === "cancelled");
    return { running, done, failed };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    if (taskFilter === "running") return groups.running;
    if (taskFilter === "done") return groups.done;
    if (taskFilter === "failed") return groups.failed;
    return tasks;
  }, [groups, taskFilter, tasks]);

  const workGroups = useMemo(() => {
    const map = new Map<string, {
      readonly key: string;
      readonly title: string;
      readonly bookId?: string;
      readonly tasks: TaskSnapshotView[];
      hasRunning: boolean;
      latestAt: number;
    }>();
    for (const task of filteredTasks) {
      const title = (task.bookTitle ?? (task.execution.args?.title as string) ?? "未命名作品").trim() || "未命名作品";
      const key = task.bookId ? `book:${task.bookId}` : `title:${title}`;
      let group = map.get(key);
      if (!group) {
        group = { key, title, bookId: task.bookId, tasks: [], hasRunning: false, latestAt: 0 };
        map.set(key, group);
      }
      group.tasks.push(task);
      if (ACTIVE_STATUSES.has(task.execution.status)) group.hasRunning = true;
      const ts = task.execution.lastActivityAt ?? task.updatedAt ?? 0;
      if (ts > group.latestAt) group.latestAt = ts;
    }
    return [...map.values()].sort((a, b) => {
      if (a.hasRunning !== b.hasRunning) return a.hasRunning ? -1 : 1;
      return b.latestAt - a.latestAt;
    });
  }, [filteredTasks]);

  const handleClearFinished = async () => {
    if (clearingHistory) return;
    setClearingHistory(true);
    try {
      const result = await fetchJson<{ cleared: number }>("/tasks/clear-finished", { method: "POST" });
      await refreshTasks();
      notify({
        kind: "success",
        title: "已清理历史任务",
        detail: result?.cleared !== undefined ? `共清理 ${result.cleared} 条已结束任务记录。` : "已结束的任务记录已清理。",
      });
    } catch (error) {
      notify({ kind: "error", title: "清理历史失败", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setClearingHistory(false);
    }
  };

  const handleDeleteTask = async (taskId: string, label: string) => {
    if (deletingTaskId) return;
    setDeletingTaskId(taskId);
    try {
      await fetchJson(`/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
      await refreshTasks();
      notify({ kind: "success", title: "已删除任务记录", detail: label });
    } catch (error) {
      notify({ kind: "error", title: "删除任务失败", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setDeletingTaskId(null);
    }
  };

  const toggleWorkGroup = (key: string) => {
    setCollapsedWorks((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const phaseText = preview?.phase ?? selectedTask?.phase ?? (selectedTask ? "执行中" : "");
  const startedAt = selectedTask?.execution.startedAt ?? null;
  const completedAt = selectedTask?.execution.completedAt;
  const lastActivityAt = preview?.lastActivityAt ?? selectedTask?.execution.lastActivityAt ?? selectedTask?.updatedAt ?? null;
  const frozenEndAt = completedAt ?? lastActivityAt ?? startedAt;
  const elapsedMs = startedAt !== null
    ? Math.max(0, (selectedRunning ? now : (frozenEndAt ?? startedAt)) - startedAt)
    : null;

  const logs = selectedTask?.execution.logs ?? [];
  const stageList = stageViews(selectedTask, preview?.stages ?? []);
  const completedStages = stageList.filter((stage) => stage.status === "completed").length;
  const progress = preview?.progress ?? selectedTask?.execution.progress;
  const hasUnitProgress = (progress?.totalUnits ?? 0) > 0;
  const activeStage = stageList.find((stage) => stage.status === "active");
  const activeStageElapsedMs = activeStage?.progress?.elapsedMs;
  const progressChars = preview?.progress?.totalChars ?? selectedTask?.execution.progress?.totalChars;
  const saveStatus = preview?.saveStatus ?? selectedTask?.execution.saveStatus ?? "pending";
  const saveStatusLabel: Record<string, string> = {
    saved: "已保存到作品",
    saving: selectedRunning ? "生成中，章节落盘后自动保存" : "等待保存",
    pending: "尚未保存",
    failed: "保存失败，已生成内容可能保留",
  };
  const statusMeta = selectedTask ? (STATUS_META[selectedTask.execution.status] ?? STATUS_META.running!) : null;
  const sseDisconnected = sse?.connected === false;
  const chapterCount = preview?.chaptersWritten ?? 0;
  const selectedBookId = preview?.bookId ?? selectedTask?.bookId;
  const details = selectedTask?.execution.details as { projectId?: string } | undefined;
  const checkpoint = preview?.checkpoint ?? selectedTask?.execution.checkpoint ?? null;
  const isBusy = busyAction !== null;

  const kernelDisplay = selectedTask
    ? (selectedTask.execution.kernel === "local-agent" || selectedTask.execution.service === "local-agent" || selectedTask.execution.kernelLabel
        ? formatKernelDisplay(
            selectedTask.execution.kernel,
            preview?.kernelLabel ?? selectedTask.execution.kernelLabel,
            preview?.kernelMode ?? selectedTask.execution.kernelMode,
            selectedTask.execution.service,
          )
        : (selectedTask.execution.kernel ?? selectedTask.execution.service ?? "工作台管线"))
    : "—";

  const reasoningObj = selectedTask?.execution.reasoning;
  const requestedReasoning = reasoningObj?.requested ?? selectedTask?.execution.reasoningEffort;
  const appliedReasoning = reasoningObj?.applied;
  const reasoningDisplay = reasoningObj?.error
    ? `未生效（${reasoningObj.error}）`
    : requestedReasoning
      ? appliedReasoning
        ? `${REASONING_EFFORT_LABELS[requestedReasoning]?.zh ?? requestedReasoning} → 已生效 ${REASONING_EFFORT_LABELS[appliedReasoning]?.zh ?? appliedReasoning}`
        : `${REASONING_EFFORT_LABELS[requestedReasoning]?.zh ?? requestedReasoning}（内核未确认）`
      : (appliedReasoning ? `已生效 ${REASONING_EFFORT_LABELS[appliedReasoning]?.zh ?? appliedReasoning}` : "内核未提供");

  const openLogsForTask = (taskId: string) => {
    if (nav.toLogs) {
      nav.toLogs(taskId);
    } else {
      window.location.hash = `#/logs?taskId=${encodeURIComponent(taskId)}`;
    }
  };

  const handleBackToChat = () => {
    if (!selectedTask) {
      nav.toChat();
      return;
    }
    const isOp = selectedTask.sessionId.startsWith("op:");
    if (!isOp) {
      useChatStore.getState().focusSession(selectedTask.sessionId);
    }
    if (selectedBookId && !isOp) {
      nav.toBook(selectedBookId);
    } else {
      nav.toChat();
    }
  };

  const taskStatusTone = (status: string): "accent" | "success" | "danger" | "neutral" =>
    status === "running" || status === "processing"
      ? "accent"
      : status === "completed"
        ? "success"
        : status === "error"
          ? "danger"
          : "neutral";

  const renderTaskTreeNode = (task: TaskSnapshotView) => {
    const meta = STATUS_META[task.execution.status] ?? STATUS_META.running!;
    const isSelected = task.execution.id === selectedTaskId;
    const isRunningTask = ACTIVE_STATUSES.has(task.execution.status);
    return (
      <div
        key={task.execution.id}
        className="group/task relative min-w-0 before:pointer-events-none before:absolute before:-left-2.5 before:top-3.5 before:h-px before:w-2 before:bg-[var(--color-border-default)]"
      >
        <button
          type="button"
          data-testid={`task-item-${task.execution.id}`}
          aria-current={isSelected ? "true" : undefined}
          onClick={() => {
            selectTask(task.execution.id);
            setNarrowTab("preview");
          }}
          className={`w-full min-w-0 rounded-md border px-2 py-1.5 text-left transition-colors ${
            isSelected
              ? "border-[var(--color-border-default)] bg-selected"
              : "border-transparent hover:bg-secondary/80"
          }`}
        >
          <div className="flex min-w-0 items-center justify-between gap-1.5">
            <span className="flex min-w-0 items-center gap-1.5 truncate text-xs font-medium text-foreground">
              {isRunningTask && <Loader2 size={11} className="shrink-0 animate-spin text-ink-accent" aria-hidden="true" />}
              <span className="truncate">{task.execution.label}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              <StatusBadge tone={taskStatusTone(task.execution.status)} className="shrink-0 text-[10px]">{meta.label}</StatusBadge>
              {!isRunningTask && <span className="hidden w-5 group-hover/task:inline-block group-focus-within/task:inline-block" aria-hidden="true" />}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="truncate">{task.phase ?? task.execution.phase ?? meta.label}</span>
            <span className="shrink-0 tabular-nums">{relativeTime(task.execution.lastActivityAt ?? task.updatedAt)}</span>
          </div>
        </button>
        {!isRunningTask && (
          <button
            type="button"
            disabled={deletingTaskId === task.execution.id}
            aria-label={`删除任务记录：${task.execution.label}`}
            title="删除任务记录"
            onClick={(e) => {
              e.stopPropagation();
              void handleDeleteTask(task.execution.id, task.execution.label);
            }}
            className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-destructive/10 hover:text-danger-text focus-visible:opacity-100 group-hover/task:opacity-100 group-focus-within/task:opacity-100 disabled:opacity-50"
          >
            {deletingTaskId === task.execution.id
              ? <Loader2 size={11} className="animate-spin" aria-hidden="true" />
              : <Trash2 size={11} aria-hidden="true" />}
          </button>
        )}

        {/* Grandchild hierarchy: stages & artifacts directly attached under the active task */}
        {isSelected && (stageList.length > 0 || allArtifacts.length > 0) && (
          <div className="mt-1 ml-2.5 space-y-2 border-l border-[var(--color-border-subtle)] pl-2.5 pb-1">
            {stageList.length > 0 && (
              <div>
                <div className="mb-1 text-[10px] font-semibold tracking-wide text-muted-foreground">
                  执行阶段 ({completedStages}/{stageList.length})
                </div>
                <ol className="space-y-1">
                  {stageList.map((stage, index) => (
                    <li key={`${stage.label}-${index}`} className="flex items-start gap-1.5 text-[11px] leading-4">
                      {stage.status === "completed"
                        ? <CheckCircle2 size={11} className="mt-0.5 shrink-0 text-[var(--color-status-success-text)]" aria-hidden="true" />
                        : stage.status === "active"
                          ? <Loader2 size={11} className="mt-0.5 shrink-0 animate-spin text-ink-accent" aria-hidden="true" />
                          : stage.status === "error"
                            ? <XCircle size={11} className="mt-0.5 shrink-0 text-danger-text" aria-hidden="true" />
                            : stage.status === "cancelled"
                              ? <Square size={10} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                              : <Clock size={11} className="mt-0.5 shrink-0 text-muted-foreground/50" aria-hidden="true" />}
                      <span className={
                        stage.status === "active"
                          ? "font-medium text-foreground"
                          : stage.status === "error"
                            ? "font-medium text-danger-text"
                            : "text-muted-foreground"
                      }>
                        {stage.label}
                        {stage.status === "error" ? "（失败）" : stage.status === "cancelled" ? "（已取消）" : ""}
                        {stage.status === "active" && stage.progress?.totalChars ? ` · ${stage.progress.totalChars.toLocaleString()}字` : ""}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {allArtifacts.length > 0 && (
              <div>
                <div className="mb-1 text-[10px] font-semibold tracking-wide text-muted-foreground">
                  实时产物 ({allArtifacts.length})
                </div>
                <ul className="space-y-0.5">
                  {allArtifacts.map((artifact) => {
                    const aid = getTaskArtifactId(artifact);
                    const isCurrentArt = aid === activeArtifactId;
                    return (
                      <li key={aid}>
                        <button
                          type="button"
                          onClick={() => {
                            setCategoryFilter("all");
                            setSelectedArtifactId(aid);
                            setNarrowTab("preview");
                          }}
                          className={`flex w-full min-w-0 items-center justify-between gap-1.5 rounded px-1.5 py-1 text-left text-[11px] transition-colors ${
                            isCurrentArt
                              ? "bg-selected/80 font-medium text-accent-foreground"
                              : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-1 truncate">
                            {artifact.state === "generating"
                              ? <Loader2 size={10} className="shrink-0 animate-spin text-ink-accent" aria-hidden="true" />
                              : <FileText size={10} className="shrink-0 opacity-70" aria-hidden="true" />}
                            <span className="truncate">{artifact.title}</span>
                          </span>
                          <span className={`shrink-0 text-[10px] tabular-nums ${
                            artifact.state === "saved" ? "text-[var(--color-status-success-text)]"
                              : artifact.state === "candidate" ? "text-[var(--color-status-warning-text)]"
                                : "text-ink-accent"
                          }`}>
                            {artifact.kind === "diff"
                              ? "差异"
                              : artifact.chars !== undefined && artifact.chars > 0
                                ? `${artifact.chars.toLocaleString()}字`
                                : artifact.state === "saved" ? "已保存" : "生成中"}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background" data-testid="creation-studio">
      {/* Compact single-row header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="text-[15px] font-semibold leading-tight text-foreground">创作现场</h1>
          <span className="text-xs tabular-nums text-muted-foreground">
            {groups.running.length > 0 ? `${groups.running.length} 运行中 · ` : ""}共 {tasks.length} 个任务
          </span>
          {sseDisconnected && (
            <span className="inline-flex items-center gap-1 text-xs text-[var(--color-status-warning-text)]">
              <AlertCircle size={12} aria-hidden="true" /> 连接中断，重连中
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ModelStatusBar
            sessionId={selectedTask?.sessionId}
            service={selectedTask?.execution.service ?? null}
            model={selectedTask?.execution.model ?? null}
            sseConnected={sse?.connected}
            showReasoningSelector={false}
            compact
          />
          <button
            type="button"
            onClick={() => { void refreshTasks(); if (selectedTaskId) void loadPreview(selectedTaskId); }}
            className="yz-btn yz-btn-outline h-7 px-2 text-xs"
          >
            <RefreshCw size={12} aria-hidden="true" /> 刷新
          </button>
          <button
            type="button"
            onClick={() => setDetailsOpen((v) => !v)}
            aria-pressed={detailsOpen}
            title={detailsOpen ? "收起详情面板" : "展开详情面板"}
            className="hidden lg:inline-flex yz-btn yz-btn-outline h-7 px-2 text-xs"
          >
            {detailsOpen ? <PanelRightClose size={13} aria-hidden="true" /> : <PanelRight size={13} aria-hidden="true" />}
            <span>详情</span>
          </button>
        </div>
      </div>

      {/* Narrow viewport tab switcher (< 1024px) */}
      <div className="flex shrink-0 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 lg:hidden" role="tablist" aria-label="创作现场视图切换">
        {(
          [
            { id: "tasks", label: `作品与任务 (${tasks.length})` },
            { id: "preview", label: "实时预览" },
            { id: "details", label: "运行详情" },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={narrowTab === tab.id}
            onClick={() => setNarrowTab(tab.id)}
            className={`yz-tabs-underline whitespace-nowrap border-b-2 px-3 py-1.5 text-xs font-medium transition-colors ${
              narrowTab === tab.id
                ? "border-[var(--color-action-primary)] text-accent-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Hierarchical master-detail layout */}
      <div
        className={`flex min-h-0 flex-1 flex-col overflow-hidden lg:grid ${
          detailsOpen
            ? "lg:grid-cols-[264px_minmax(0,1fr)_268px]"
            : "lg:grid-cols-[264px_minmax(0,1fr)]"
        }`}
      >
        {/* Left: Work -> Task -> Stages & Artifacts hierarchy tree */}
        <aside
          className={`min-h-0 flex-1 overflow-y-auto p-2.5 lg:flex-none lg:border-r lg:border-[var(--color-border-subtle)] bg-rail/30 ${
            narrowTab === "tasks" ? "block" : "hidden lg:block"
          }`}
        >
          {/* Status filter pills + history cleanup */}
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-1 text-[11px]">
            <div className="flex items-center gap-0.5">
              {(
                [
                  { id: "all", label: "全部", count: tasks.length },
                  { id: "running", label: "进行中", count: groups.running.length },
                  { id: "done", label: "完成", count: groups.done.length },
                  { id: "failed", label: "异常", count: groups.failed.length },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={taskFilter === item.id}
                  onClick={() => setTaskFilter(item.id)}
                  className={`rounded px-1.5 py-0.5 transition-colors ${
                    taskFilter === item.id
                      ? "bg-selected font-medium text-accent-foreground"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                  }`}
                >
                  {item.label}
                  {item.count > 0 && <span className="ml-0.5 tabular-nums opacity-75">{item.count}</span>}
                </button>
              ))}
            </div>
            {groups.done.length + groups.failed.length > 0 && (
              <button
                type="button"
                disabled={clearingHistory}
                onClick={() => void handleClearFinished()}
                data-action="tasks-clear-finished"
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:opacity-50"
              >
                {clearingHistory && <Loader2 size={10} className="animate-spin" aria-hidden="true" />}
                清理历史
              </button>
            )}
          </div>

          {loading && tasks.length === 0 && (
            <div className="flex items-center gap-2 px-1 py-3 text-xs text-muted-foreground"><Loader2 size={13} className="animate-spin" aria-hidden="true" /> 正在读取任务…</div>
          )}
          {listError && (
            <div className="yz-notice yz-notice-danger mb-2">
              读取任务失败：{listError}
              <button type="button" onClick={() => void refreshTasks()} className="ml-2 underline underline-offset-2">重试</button>
            </div>
          )}
          {!loading && !listError && filteredTasks.length === 0 && (
            <div className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-3 text-xs text-muted-foreground">
              <p>{tasks.length === 0 ? "还没有创作任务。" : "当前筛选条件下暂无任务。"}</p>
              {tasks.length === 0 ? (
                <button type="button" onClick={nav.toBookCreate} className="mt-1.5 font-medium text-ink-accent hover:underline underline-offset-4">
                  新建作品
                </button>
              ) : (
                <button type="button" onClick={() => setTaskFilter("all")} className="mt-1.5 font-medium text-ink-accent hover:underline underline-offset-4">
                  查看全部任务
                </button>
              )}
            </div>
          )}

          {/* Grouped tree: Work (parent) -> Tasks (children) -> Stages/Artifacts (grandchildren) */}
          <div className="space-y-2.5">
            {workGroups.map((group) => {
              const containsSelected = group.tasks.some((t) => t.execution.id === selectedTaskId);
              const isExpanded = !collapsedWorks.has(group.key) || containsSelected;
              return (
                <section key={group.key} className="min-w-0">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => toggleWorkGroup(group.key)}
                    className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-secondary/70"
                  >
                    <ChevronRight size={12} className={`shrink-0 text-muted-foreground transition-transform duration-100 ${isExpanded ? "rotate-90" : ""}`} aria-hidden="true" />
                    <BookOpen size={13} className={`shrink-0 ${group.hasRunning ? "text-ink-accent" : "text-muted-foreground"}`} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground" title={group.title}>
                      {group.title}
                    </span>
                    <span className="shrink-0 rounded bg-secondary px-1 text-[10px] tabular-nums text-muted-foreground">
                      {group.tasks.length}
                    </span>
                  </button>
                  {isExpanded && (
                    <div className="mt-1 ml-[11px] space-y-1 border-l border-[var(--color-border-default)] pl-2.5">
                      {group.tasks.map(renderTaskTreeNode)}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </aside>

        {/* Center: Clean live preview & action header */}
        <section
          className={`min-h-0 flex-1 flex-col overflow-hidden lg:flex-none ${
            detailsOpen ? "lg:border-r lg:border-[var(--color-border-subtle)]" : ""
          } ${narrowTab === "preview" ? "flex" : "hidden lg:flex"}`}
        >
          {selectedTask && (
            <>
              {/* Unified 1-block task header + inline progress */}
              <div className="shrink-0 space-y-1.5 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)]/60 px-4 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <h2 className="max-w-[260px] truncate text-[14px] font-semibold text-foreground">
                      {preview?.bookTitle ?? selectedTask.bookTitle ?? "作品生成中"}
                    </h2>
                    <span className="text-xs text-muted-foreground" aria-hidden="true">›</span>
                    <span className="truncate text-xs font-medium text-muted-foreground">{selectedTask.execution.label}</span>
                    {statusMeta && (
                      <StatusBadge tone={taskStatusTone(selectedTask.execution.status)} data-testid="task-status-badge">
                        {statusMeta.label}
                      </StatusBadge>
                    )}
                    {selectedTask.execution.truncated && (
                      <span className="text-xs font-medium text-[var(--color-status-warning-text)]">输出截断</span>
                    )}
                  </div>

                  {/* Primary task actions directly accessible */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedRunning ? (
                      <button
                        type="button"
                        data-testid="task-stop"
                        disabled={isBusy}
                        onClick={() => void runAction("stop")}
                        className="yz-btn yz-btn-outline h-7 border-[var(--color-status-danger-text)] px-2.5 text-xs text-danger-text hover:bg-[var(--color-status-danger-surface)]"
                      >
                        {busyAction === "stop" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Square size={11} aria-hidden="true" />} 停止
                      </button>
                    ) : selectedTask.execution.status === "error" || selectedTask.execution.status === "cancelled" ? (
                      <>
                        <button
                          type="button"
                          data-testid="task-retry"
                          disabled={isBusy}
                          onClick={() => void runAction("retry")}
                          className="yz-btn yz-btn-secondary h-7 px-2.5 text-xs"
                        >
                          {busyAction === "retry" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <RotateCcw size={12} aria-hidden="true" />} 重试
                        </button>
                        {checkpoint && (
                          <button
                            type="button"
                            data-testid="task-restore"
                            disabled={isBusy}
                            onClick={() => void runAction("resume")}
                            className="yz-btn yz-btn-secondary h-7 px-2.5 text-xs"
                          >
                            {busyAction === "resume" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Play size={12} aria-hidden="true" />} 续跑
                          </button>
                        )}
                      </>
                    ) : null}
                    {selectedTask.requestedIntent === "interactive_film_create" && details?.projectId && nav.toFilmStudio && (
                      <button type="button" className="yz-btn yz-btn-secondary h-7 px-2.5 text-xs" onClick={() => nav.toFilmStudio?.(details.projectId!)}>影游工作台</button>
                    )}
                    {selectedTask.requestedIntent === "play_start" && selectedTask.execution.status === "completed" && (
                      <button type="button" className="yz-btn yz-btn-secondary h-7 px-2.5 text-xs" onClick={() => {
                        setProjectChatSessionId(selectedTask.sessionId);
                        nav.toChat();
                      }}>进入互动</button>
                    )}
                    {selectedBookId && selectedTask.execution.tool !== "translation_run" && (
                      <button
                        type="button"
                        data-testid="task-open-book"
                        onClick={() => nav.toBook(selectedBookId)}
                        className="yz-btn yz-btn-secondary h-7 px-2.5 text-xs"
                      >
                        <FileText size={12} aria-hidden="true" /> 查看作品
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="task-back-chat"
                      onClick={handleBackToChat}
                      className="yz-btn yz-btn-outline h-7 px-2.5 text-xs"
                    >
                      返回对话
                    </button>
                  </div>
                </div>

                {/* Inline compact progress bar */}
                <div className="space-y-1" data-testid="task-progress">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums text-muted-foreground">
                    <span className="truncate">{phaseText}</span>
                    <span className="flex items-center gap-2.5">
                      {progressChars !== undefined && progressChars > 0 ? <span>{progressChars.toLocaleString()} 字</span> : null}
                      {chapterCount > 0 ? <span>{chapterCount} 章</span> : null}
                      <span>
                        {hasUnitProgress
                          ? `${progress?.completedUnits ?? 0} / ${progress?.totalUnits} 段`
                          : stageList.length > 0
                            ? `${completedStages} / ${stageList.length} 阶段`
                            : selectedRunning ? "执行中" : ""}
                      </span>
                    </span>
                  </div>
                  {(selectedRunning || selectedTask.execution.status === "completed" || completedStages > 0 || hasUnitProgress) && (
                    <progress
                      className="block h-1 w-full accent-primary"
                      aria-label="创作进度"
                      max={hasUnitProgress ? progress?.totalUnits : stageList.length || 1}
                      value={hasUnitProgress
                        ? progress?.completedUnits ?? 0
                        : stageList.length > 0
                          ? completedStages
                          : selectedTask.execution.status === "completed" ? 1 : undefined}
                    />
                  )}
                </div>
              </div>

              {/* Single-row artifact bar (tabs + view mode toggles) */}
              {allArtifacts.length > 0 && (
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--color-border-subtle)] px-3 py-1">
                  <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                    {allArtifacts.length > 1 && availableCategories.length > 2 && (
                      <div className="mr-1.5 flex shrink-0 items-center gap-0.5 border-r border-[var(--color-border-subtle)] pr-2">
                        {availableCategories.map((cat) => (
                          <button
                            key={cat.key}
                            type="button"
                            aria-pressed={categoryFilter === cat.key}
                            onClick={() => setCategoryFilter(cat.key)}
                            className={`rounded px-1.5 py-0.5 text-[11px] transition-colors ${
                              categoryFilter === cat.key
                                ? "bg-selected font-medium text-accent-foreground"
                                : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                            }`}
                          >
                            {cat.label}
                          </button>
                        ))}
                      </div>
                    )}
                    {artifacts.map((artifact) => {
                      const aid = getTaskArtifactId(artifact);
                      const isActiveTab = aid === activeArtifactId;
                      return (
                        <button
                          key={aid}
                          type="button"
                          aria-pressed={isActiveTab}
                          onClick={() => setSelectedArtifactId(aid)}
                          className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded px-2 py-1 text-xs transition-colors ${
                            isActiveTab ? "bg-selected font-medium text-accent-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                          }`}
                        >
                          {artifact.state === "generating" && <Loader2 size={11} className="animate-spin" aria-hidden="true" />}
                          <span className="max-w-[180px] truncate">{artifact.title}</span>
                          <span className={`text-[11px] ${
                            artifact.state === "saved" ? "text-[var(--color-status-success-text)]"
                              : artifact.state === "candidate" ? "text-[var(--color-status-warning-text)]"
                                : "text-ink-accent"
                          }`}>
                            {artifact.kind === "diff" ? "差异" : artifact.state === "saved" ? "已保存" : artifact.state === "candidate" ? "候选稿" : "生成中"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {activeArtifact && activeArtifact.kind !== "diff" && (
                      <button
                        type="button"
                        aria-pressed={showRawArtifact}
                        onClick={() => setShowRawArtifact((value) => !value)}
                        className={`yz-btn h-6 px-2 text-[11px] ${showRawArtifact ? "bg-selected text-accent-foreground" : "yz-btn-outline"}`}
                      >
                        <FileCode2 size={11} aria-hidden="true" />
                        {showRawArtifact ? "阅读" : "原文"}
                      </button>
                    )}
                    <button
                      type="button"
                      aria-pressed={followLatest}
                      onClick={() => setFollowLatest((value) => !value)}
                      title={followLatest ? "正在跟随最新内容；向上滚动会自动暂停" : "已暂停自动滚动"}
                      className={`yz-btn h-6 px-2 text-[11px] ${followLatest ? "bg-selected text-accent-foreground" : "yz-btn-outline"}`}
                    >
                      {followLatest ? <ArrowDownToLine size={11} aria-hidden="true" /> : <Pause size={11} aria-hidden="true" />}
                      {followLatest ? "跟随" : "暂停"}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* Generous preview reading surface */}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="creation-preview-body">
            {!selectedTask ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6 text-center text-xs text-muted-foreground">
                <FileText size={24} className="text-muted-foreground/60" aria-hidden="true" />
                <p className="text-[13px] font-medium text-foreground">在左侧选择一个作品或创作任务</p>
                <p>展开任务节点即可查看所属阶段与实时产物。</p>
              </div>
            ) : (
              <>
                <div
                  ref={previewScrollRef}
                  onScroll={onPreviewScroll}
                  className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
                  data-testid="creation-preview-scroll"
                >
                  {previewLoading && !preview && (
                    <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" aria-hidden="true" /> 正在读取作品产物…</div>
                  )}
                  {previewError && (
                    <div className="yz-notice yz-notice-danger">
                      读取实时产物失败：{previewError}
                      <button type="button" onClick={() => void loadPreview(selectedTask.execution.id)} className="ml-2 underline">重试</button>
                    </div>
                  )}
                  {!previewLoading && !previewError && artifacts.length === 0 && (
                    <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-xs text-muted-foreground">
                      <Clock size={20} className="text-muted-foreground/50" aria-hidden="true" />
                      {selectedRunning ? "任务已开始，模型返回内容后会在这里实时出现。" : "该任务尚未产生可预览的产物。"}
                    </div>
                  )}
                  {activeArtifact && (
                    <div className="mx-auto max-w-[78ch]">
                      {activeArtifact.kind === "diff" ? (
                        <ArtifactDiffView
                          artifact={activeArtifact}
                          bookId={selectedBookId}
                          onApplied={() => void loadPreview(selectedTask.execution.id)}
                        />
                      ) : activeArtifact.state === "generating" && !activeArtifact.content ? (
                        <div className="rounded-md border border-[var(--color-border-subtle)] bg-well p-4 text-xs leading-6 text-muted-foreground">
                          <div className="flex items-center gap-2 font-medium text-ink-accent"><Loader2 size={14} className="animate-spin" aria-hidden="true" /> {phaseText}</div>
                          <p className="mt-1.5 tabular-nums">
                            正文正在生成，当前已生成 {(activeArtifact.chars ?? progressChars ?? 0).toLocaleString()} 字。
                            已写入磁盘的章节会作为“已保存版本”出现在上方标签中，生成过程不会丢失已完成成果。
                          </p>
                        </div>
                      ) : showRawArtifact ? (
                        <pre className="whitespace-pre-wrap break-words rounded-md border border-[var(--color-border-subtle)] bg-well p-3 font-mono text-xs leading-6 text-foreground">
                          {activeArtifact.content}
                        </pre>
                      ) : (
                        <div className="prose prose-zinc dark:prose-invert max-w-none font-sans text-[15px] leading-[1.85] text-foreground">
                          <Streamdown components={MARKDOWN_GRID_COMPONENTS} plugins={streamdownPlugins} mode="static">
                            {activeArtifact.content ?? ""}
                          </Streamdown>
                        </div>
                      )}
                      {activeArtifact.truncated && (
                        <p className="mt-2 text-xs text-muted-foreground">内容较长，预览仅展示尾部最近内容；完整内容保存在作品中。</p>
                      )}
                      {selectedRunning && activeArtifact.state === "saved" && (
                        <p className="mt-3 rounded-md border border-[var(--color-border-subtle)] bg-rail px-3 py-1.5 text-xs text-muted-foreground">
                          这是已经落盘的“已保存版本”；后台仍在继续生成后续内容，完成后会自动更新。
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {!followLatest && activeArtifact && activeArtifact.kind !== "diff" && (
                  <button
                    type="button"
                    onClick={() => {
                      setFollowLatest(true);
                      const element = previewScrollRef.current;
                      if (element) element.scrollTop = element.scrollHeight;
                    }}
                    className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-md border border-[var(--color-border-default)] bg-popover px-2.5 py-1 text-xs font-medium text-foreground shadow-[var(--shadow-popover)] hover:bg-secondary"
                  >
                    <ArrowDownToLine size={12} aria-hidden="true" /> 回到最新
                  </button>
                )}
              </>
            )}
          </div>

          {selectedTask && (
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-0.5 border-t border-[var(--color-border-subtle)] px-4 py-1 text-[11px] text-muted-foreground">
              <span>保存状态：<span className={saveStatus === "failed" ? "text-danger-text" : saveStatus === "saved" ? "text-[var(--color-status-success-text)]" : ""}>{saveStatusLabel[saveStatus] ?? saveStatus}</span></span>
              {checkpoint && <span className="tabular-nums">检查点：{checkpoint.label}（{new Date(checkpoint.at).toLocaleTimeString()}）</span>}
              {chapterCount > 0 && <span className="tabular-nums">已落盘 {chapterCount}{preview?.chaptersTotal ? ` / ${preview.chaptersTotal}` : ""} 章</span>}
            </div>
          )}
        </section>

        {/* Right: Collapsible lightweight task inspector (no duplicate artifact list) */}
        <aside
          className={`min-h-0 flex-1 overflow-y-auto p-3 lg:flex-none ${
            narrowTab === "details"
              ? "block"
              : detailsOpen ? "hidden lg:block" : "hidden"
          }`}
        >
          {selectedTask ? (
            <div className="space-y-3">
              <div>
                <h2 className="mb-1.5 text-xs font-semibold text-foreground">运行参数</h2>
                <dl className="grid grid-cols-[68px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
                  <dt className="text-muted-foreground">当前模型</dt>
                  <dd className="truncate text-foreground" title={selectedTask.execution.model}>{selectedTask.execution.model ?? "未记录"}</dd>
                  <dt className="text-muted-foreground">Agent 内核</dt>
                  <dd className="truncate text-foreground" title={kernelDisplay}>{kernelDisplay}</dd>
                  <dt className="text-muted-foreground">思考强度</dt>
                  <dd className="break-words text-foreground">{reasoningDisplay}</dd>
                  <dt className="text-muted-foreground">总耗时</dt>
                  <dd className="tabular-nums text-foreground">{elapsedMs !== null ? formatElapsed(elapsedMs) : "—"}</dd>
                  {activeStageElapsedMs !== undefined && selectedRunning && (
                    <>
                      <dt className="text-muted-foreground">阶段耗时</dt>
                      <dd className="tabular-nums text-foreground">{formatElapsed(activeStageElapsedMs)}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">最近活动</dt>
                  <dd className="tabular-nums text-foreground">{lastActivityAt ? relativeTime(lastActivityAt) : "—"}</dd>
                  <dt className="text-muted-foreground">Token</dt>
                  <dd className="text-foreground tabular-nums">
                    {selectedTask.execution.usage?.totalTokens !== undefined
                      ? `${selectedTask.execution.usage.totalTokens.toLocaleString()}（${selectedTask.execution.usage.source === "actual" || selectedTask.execution.usage.source === "kernel" ? "实际" : "估算"}）`
                      : "内核未提供"}
                  </dd>
                  <dt className="text-muted-foreground">任务编号</dt>
                  <dd className="truncate font-mono text-[11px] text-muted-foreground" title={selectedTask.execution.id}>{selectedTask.execution.id}</dd>
                </dl>
              </div>

              {(selectedTask.execution.error || preview?.error) && (
                <div role="alert" className="yz-notice yz-notice-danger">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold"><AlertCircle size={13} aria-hidden="true" /> 失败原因</div>
                  <div className="break-anywhere">{selectedTask.execution.error ?? preview?.error}</div>
                </div>
              )}
              {actionError && <div role="alert" className="yz-notice yz-notice-danger">操作失败：{actionError}</div>}

              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  data-testid="task-view-logs"
                  onClick={() => openLogsForTask(selectedTask.execution.id)}
                  className="yz-btn yz-btn-secondary h-7 text-xs"
                >
                  查看对应日志
                </button>
                <button
                  type="button"
                  onClick={() => setShowRaw((value) => !value)}
                  aria-expanded={showRaw}
                  className="yz-btn yz-btn-outline h-7 text-xs"
                >
                  {showRaw ? "收起原始详情" : "查看原始详情"}
                </button>
              </div>

              {showRaw && (
                <pre className="max-h-60 overflow-auto rounded-md border border-[var(--color-border-subtle)] bg-well p-2.5 font-mono text-xs leading-5 text-muted-foreground">
                  {redactAndTruncateRaw({
                    taskId: selectedTask.execution.id,
                    sessionId: selectedTask.sessionId,
                    intent: selectedTask.requestedIntent,
                    tool: selectedTask.execution.tool,
                    args: selectedTask.execution.args,
                    request: selectedTask.execution.request,
                    result: selectedTask.execution.result,
                    checkpoint: selectedTask.execution.checkpoint,
                  })}
                </pre>
              )}

              <div className="border-t border-[var(--color-border-subtle)] pt-2.5">
                <h3 className="mb-1.5 text-xs font-semibold text-foreground">最近活动</h3>
                {logs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">暂无活动记录。</p>
                ) : (
                  <ul className="space-y-1">
                    {logs.slice(-12).reverse().map((line, index) => (
                      <li key={`${index}-${line.slice(0, 24)}`} className="border-l-2 border-[var(--color-border-subtle)] pl-2 py-0.5 text-[11px] leading-5 break-words text-muted-foreground">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : (
            <div>
              <h2 className="mb-1 text-xs font-semibold text-foreground">运行参数</h2>
              <p className="text-xs text-muted-foreground">选择任务后显示模型、Token 与活动日志。</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
