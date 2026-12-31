import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowDownToLine,
  Check,
  CheckCircle2,
  Clock,
  FileCode2,
  FileText,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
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

  if (unchanged) {
    return (
      <div className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-6 text-xs text-muted-foreground">
        修改前后内容完全一致，没有差异。
      </div>
    );
  }

  return (
    <div className="space-y-3">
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
  const [showRaw, setShowRaw] = useState(false);
  const [showRawArtifact, setShowRawArtifact] = useState(false);
  const [doneExpanded, setDoneExpanded] = useState(false);
  const [failedExpanded, setFailedExpanded] = useState(false);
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
          content: data?.content,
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

  const completedArtifacts = allArtifacts.filter((a) => a.state === "saved");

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

  const renderTaskButton = (task: TaskSnapshotView) => {
    const meta = STATUS_META[task.execution.status] ?? STATUS_META.running!;
    const isSelected = task.execution.id === selectedTaskId;
    return (
      <button
        key={task.execution.id}
        type="button"
        data-testid={`task-item-${task.execution.id}`}
        aria-current={isSelected ? "true" : undefined}
        onClick={() => {
          selectTask(task.execution.id);
          setNarrowTab("preview");
        }}
        className={`w-full min-w-0 rounded-md border px-2.5 py-2 text-left transition-colors ${
          isSelected
            ? "border-[var(--color-border-default)] bg-selected"
            : "border-transparent hover:bg-secondary"
        }`}
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="truncate text-[13px] font-medium text-foreground" title={task.bookTitle ?? (task.execution.args?.title as string) ?? undefined}>
            {task.bookTitle ?? (task.execution.args?.title as string) ?? "未命名作品"}
          </span>
          <StatusBadge tone={taskStatusTone(task.execution.status)} className="text-xs">{meta.label}</StatusBadge>
        </div>
        <div className="mt-1 truncate text-xs text-muted-foreground">
          {task.execution.label} {task.phase ?? task.execution.phase ?? task.execution.status}
        </div>
        <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">{relativeTime(task.execution.lastActivityAt ?? task.updatedAt)}</div>
      </button>
    );
  };

  const visibleDone = doneExpanded ? groups.done : groups.done.slice(0, 20);
  const visibleFailed = failedExpanded ? groups.failed : groups.failed.slice(0, 20);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background" data-testid="creation-studio">
      {/* Compact header */}
      <div className="shrink-0 space-y-1.5 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="text-[16px] font-semibold leading-tight text-foreground">创作现场</h1>
            {sseDisconnected && (
              <span className="inline-flex items-center gap-1 text-xs text-[var(--color-status-warning-text)]">
                <AlertCircle size={12} aria-hidden="true" /> 事件连接中断，正在自动重连
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => { void refreshTasks(); if (selectedTaskId) void loadPreview(selectedTaskId); }}
            className="yz-btn yz-btn-outline h-7 text-xs"
          >
            <RefreshCw size={12} aria-hidden="true" /> 刷新
          </button>
        </div>
        <ModelStatusBar
          sessionId={selectedTask?.sessionId}
          service={selectedTask?.execution.service ?? null}
          model={selectedTask?.execution.model ?? null}
          sseConnected={sse?.connected}
          showReasoningSelector={false}
          compact
        />
      </div>

      {/* Narrow viewport tab switcher (< 1024px) */}
      <div className="flex shrink-0 border-b border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 lg:hidden" role="tablist" aria-label="创作现场视图切换">
        {(
          [
            { id: "tasks", label: `任务列表 (${tasks.length})` },
            { id: "preview", label: "作品预览" },
            { id: "details", label: "任务详情" },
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

      {/* 3-pane desktop / tabbed narrow layout */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:grid lg:grid-cols-[240px_minmax(0,1fr)_264px] xl:grid-cols-[264px_minmax(0,1fr)_288px]">
        {/* Left: tasks & stages */}
        <aside
          className={`min-h-0 flex-1 overflow-y-auto p-2.5 lg:flex-none lg:border-r lg:border-[var(--color-border-subtle)] ${
            narrowTab === "tasks" ? "block" : "hidden lg:block"
          }`}
        >
          <div className="mb-2 flex items-center justify-between px-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">任务列表</span>
            <span className="tabular-nums">共 {tasks.length} 个</span>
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
          {!loading && !listError && tasks.length === 0 && (
            <div className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-3 text-xs text-muted-foreground">
              <p>还没有创作任务。</p>
              <button type="button" onClick={nav.toBookCreate} className="mt-1.5 font-medium text-ink-accent hover:underline underline-offset-4">
                新建作品
              </button>
            </div>
          )}

          <div className="space-y-3">
            {groups.running.length > 0 && (
              <section>
                <div className="mb-1 flex items-center justify-between px-1 text-xs font-medium text-foreground">
                  <span>正在执行 ({groups.running.length})</span>
                </div>
                <div className="space-y-1">{groups.running.map(renderTaskButton)}</div>
              </section>
            )}
            {groups.done.length > 0 && (
              <section>
                <div className="mb-1 flex items-center justify-between px-1 text-xs font-medium text-muted-foreground">
                  <span>已完成 ({groups.done.length})</span>
                  {groups.done.length > 20 && (
                    <button type="button" onClick={() => setDoneExpanded((v) => !v)} className="font-normal text-ink-accent hover:underline">
                      {doneExpanded ? "收起" : `展开全部 (${groups.done.length})`}
                    </button>
                  )}
                </div>
                <div className="space-y-1">{visibleDone.map(renderTaskButton)}</div>
                {!doneExpanded && groups.done.length > 20 && (
                  <p className="mt-1 px-1 text-xs text-muted-foreground">显示前 20 条（共 {groups.done.length} 条）</p>
                )}
              </section>
            )}
            {groups.failed.length > 0 && (
              <section>
                <div className="mb-1 flex items-center justify-between px-1 text-xs font-medium text-muted-foreground">
                  <span>失败 / 已取消 ({groups.failed.length})</span>
                  {groups.failed.length > 20 && (
                    <button type="button" onClick={() => setFailedExpanded((v) => !v)} className="font-normal text-ink-accent hover:underline">
                      {failedExpanded ? "收起" : `展开全部 (${groups.failed.length})`}
                    </button>
                  )}
                </div>
                <div className="space-y-1">{visibleFailed.map(renderTaskButton)}</div>
                {!failedExpanded && groups.failed.length > 20 && (
                  <p className="mt-1 px-1 text-xs text-muted-foreground">显示前 20 条（共 {groups.failed.length} 条）</p>
                )}
              </section>
            )}
          </div>

          {selectedTask && stageList.length > 0 && (
            <div className="mt-4 border-t border-[var(--color-border-subtle)] pt-3">
              <h3 className="mb-2 px-1 text-xs font-medium text-foreground">创作阶段</h3>
              <ol className="space-y-1.5 px-1">
                {stageList.map((stage, index) => (
                  <li key={`${stage.label}-${index}`} className="flex items-start gap-2 text-xs">
                    {stage.status === "completed"
                      ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-[var(--color-status-success-text)]" aria-hidden="true" />
                      : stage.status === "active"
                        ? <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-ink-accent" aria-hidden="true" />
                        : stage.status === "error"
                          ? <XCircle size={13} className="mt-0.5 shrink-0 text-danger-text" aria-hidden="true" />
                          : stage.status === "cancelled"
                            ? <Square size={11} className="mt-1 shrink-0 text-muted-foreground" aria-hidden="true" />
                            : <Clock size={12} className="mt-0.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />}
                    <span className={
                      stage.status === "active"
                        ? "font-medium text-foreground"
                        : stage.status === "error"
                          ? "font-medium text-danger-text"
                          : "text-muted-foreground"
                    }>
                      {stage.label}
                      {stage.status === "error" ? "（失败）" : stage.status === "cancelled" ? "（已取消）" : ""}
                      {stage.status === "active" && stage.progress?.totalChars ? `（${stage.progress.totalChars.toLocaleString()} 字）` : ""}
                      {stage.status === "active" && stage.progress?.elapsedMs !== undefined ? `（${formatElapsed(stage.progress.elapsedMs)}）` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </aside>

        {/* Middle: live preview */}
        <section
          className={`min-h-0 flex-1 flex-col overflow-hidden lg:flex-none lg:border-r lg:border-[var(--color-border-subtle)] ${
            narrowTab === "preview" ? "flex" : "hidden lg:flex"
          }`}
        >
          {selectedTask && (
            <>
              <div className="shrink-0 space-y-1 border-b border-[var(--color-border-subtle)] px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h2 className="max-w-full truncate text-[14px] font-semibold text-foreground">{preview?.bookTitle ?? selectedTask.bookTitle ?? "作品生成中"}</h2>
                    {statusMeta && (
                      <StatusBadge tone={taskStatusTone(selectedTask.execution.status)} data-testid="task-status-badge">
                        {statusMeta.label}
                      </StatusBadge>
                    )}
                    {selectedTask.execution.truncated && (
                      <span className="text-xs font-medium text-[var(--color-status-warning-text)]">输出截断</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeArtifact && activeArtifact.kind !== "diff" && (
                      <button
                        type="button"
                        aria-pressed={showRawArtifact}
                        onClick={() => setShowRawArtifact((value) => !value)}
                        className={`yz-btn h-6 px-2 text-xs ${showRawArtifact ? "bg-selected text-accent-foreground" : "yz-btn-outline"}`}
                      >
                        <FileCode2 size={12} aria-hidden="true" />
                        {showRawArtifact ? "阅读模式" : "原文"}
                      </button>
                    )}
                    <button
                      type="button"
                      aria-pressed={followLatest}
                      onClick={() => setFollowLatest((value) => !value)}
                      title={followLatest ? "正在跟随最新内容；向上滚动会自动暂停" : "已暂停自动滚动"}
                      className={`yz-btn h-6 px-2 text-xs ${followLatest ? "bg-selected text-accent-foreground" : "yz-btn-outline"}`}
                    >
                      {followLatest ? <ArrowDownToLine size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
                      {followLatest ? "跟随最新" : "已暂停"}
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs tabular-nums text-muted-foreground">
                  <span className="truncate">{selectedTask.execution.label}</span>
                  <span className="truncate">{phaseText}</span>
                  {progressChars !== undefined && progressChars > 0 ? <span>已生成 {progressChars.toLocaleString()} 字</span> : null}
                  {chapterCount > 0 ? <span>已落盘 {chapterCount} 章</span> : null}
                </div>
              </div>

              {allArtifacts.length > 0 && (
                <div className="shrink-0 space-y-1 border-b border-[var(--color-border-subtle)] px-3 py-1.5">
                  {allArtifacts.length > 1 && availableCategories.length > 2 && (
                    <div className="flex flex-wrap items-center gap-1">
                      {availableCategories.map((cat) => (
                        <button
                          key={cat.key}
                          type="button"
                          aria-pressed={categoryFilter === cat.key}
                          onClick={() => setCategoryFilter(cat.key)}
                          className={`rounded px-1.5 py-0.5 text-xs transition-colors ${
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
                  <div className="flex flex-nowrap items-center gap-1 overflow-x-auto pb-0.5">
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
                          <span className={`text-xs ${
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
                </div>
              )}
            </>
          )}

          {/* Preview body container — always rendered with generous non-zero height */}
          {selectedTask && (
            <div className="shrink-0 border-b border-border px-4 py-2" data-testid="task-progress">
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{phaseText}</span>
                <span className="tabular-nums">{hasUnitProgress ? `${progress?.completedUnits ?? 0} / ${progress?.totalUnits} 段`
                  : stageList.length > 0 ? `${completedStages} / ${stageList.length} 阶段` : selectedRunning ? "执行中" : ""}</span>
              </div>
              {(selectedRunning || selectedTask.execution.status === "completed" || completedStages > 0 || hasUnitProgress) && (
                <progress className="mt-1 block h-1.5 w-full accent-primary" aria-label="创作进度"
                  max={hasUnitProgress ? progress?.totalUnits : stageList.length || 1}
                  value={hasUnitProgress ? progress?.completedUnits ?? 0
                    : stageList.length > 0 ? completedStages : selectedTask.execution.status === "completed" ? 1 : undefined} />
              )}
            </div>
          )}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" data-testid="creation-preview-body">
            {!selectedTask ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6 text-center text-xs text-muted-foreground">
                <FileText size={24} className="text-muted-foreground/60" aria-hidden="true" />
                <p className="text-[13px] font-medium text-foreground">选择一个创作任务查看实时产物</p>
                <p>也可以前往作品库点击「写下一章」开始创作。</p>
              </div>
            ) : (
              <>
                <div
                  ref={previewScrollRef}
                  onScroll={onPreviewScroll}
                  className="min-h-0 flex-1 overflow-y-auto px-4 py-3"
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
                    <div>
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">{activeArtifact.title}</span>
                        <span className="flex flex-wrap items-center gap-x-2 tabular-nums">
                          {activeArtifact.chars !== undefined ? <span>{activeArtifact.chars.toLocaleString()} 字</span> : null}
                          <span>
                            {activeArtifact.kind === "diff"
                              ? "修改差异对比"
                              : activeArtifact.state === "generating" ? "生成中" : activeArtifact.state === "candidate" ? "候选稿" : "已保存版本"}
                          </span>
                        </span>
                      </div>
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
                        <div className="prose prose-zinc dark:prose-invert max-w-[76ch] font-sans text-[15px] leading-[1.85] text-foreground">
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
            <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-0.5 border-t border-[var(--color-border-subtle)] px-3 py-1 text-xs text-muted-foreground">
              <span>保存状态：<span className={saveStatus === "failed" ? "text-danger-text" : saveStatus === "saved" ? "text-[var(--color-status-success-text)]" : ""}>{saveStatusLabel[saveStatus] ?? saveStatus}</span></span>
              {checkpoint && <span className="tabular-nums">安全检查点：{checkpoint.label}（{new Date(checkpoint.at).toLocaleTimeString()}）</span>}
              {chapterCount > 0 && <span className="tabular-nums">已生成章节：{chapterCount}{preview?.chaptersTotal ? ` / ${preview.chaptersTotal}` : ""}</span>}
            </div>
          )}
        </section>

        {/* Right: task details & actions */}
        <aside
          className={`min-h-0 flex-1 overflow-y-auto p-3 lg:flex-none ${
            narrowTab === "details" ? "block" : "hidden lg:block"
          }`}
        >
          {selectedTask ? (
            <div className="space-y-3">
              <div>
                <h2 className="mb-1.5 text-xs font-semibold text-foreground">任务详情</h2>
                <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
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
                  <dd className="tabular-nums text-foreground">{lastActivityAt ? `${relativeTime(lastActivityAt)}（${new Date(lastActivityAt).toLocaleTimeString()}）` : "—"}</dd>
                  <dt className="text-muted-foreground">生成字数</dt>
                  <dd className="tabular-nums text-foreground">{progressChars !== undefined ? `${progressChars.toLocaleString()} 字` : "—"}</dd>
                  <dt className="text-muted-foreground">执行阶段</dt>
                  <dd className="break-words text-foreground">{phaseText}</dd>
                  <dt className="text-muted-foreground">Token 用量</dt>
                  <dd className="text-foreground tabular-nums">
                    {selectedTask.execution.usage?.totalTokens !== undefined
                      ? `${selectedTask.execution.usage.totalTokens.toLocaleString()}（${selectedTask.execution.usage.source === "actual" || selectedTask.execution.usage.source === "kernel" ? "内核实际" : "估算"}）`
                      : "内核未提供"}
                  </dd>
                  <dt className="text-muted-foreground">保存状态</dt>
                  <dd className="text-foreground">{saveStatusLabel[saveStatus] ?? saveStatus}</dd>
                  <dt className="text-muted-foreground">任务编号</dt>
                  <dd className="truncate font-mono text-xs text-muted-foreground" title={selectedTask.execution.id}>{selectedTask.execution.id}</dd>
                </dl>
              </div>

              {(selectedTask.execution.error || preview?.error) && (
                <div role="alert" className="yz-notice yz-notice-danger">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold"><AlertCircle size={13} aria-hidden="true" /> 失败原因</div>
                  <div className="break-anywhere">{selectedTask.execution.error ?? preview?.error}</div>
                </div>
              )}
              {actionError && <div role="alert" className="yz-notice yz-notice-danger">操作失败：{actionError}</div>}

              <div className="grid grid-cols-2 gap-1.5">
                {selectedRunning ? (
                  <button
                    type="button"
                    data-testid="task-stop"
                    disabled={isBusy}
                    onClick={() => void runAction("stop")}
                    className="yz-btn yz-btn-outline col-span-2 border-[var(--color-status-danger-text)] text-danger-text hover:bg-[var(--color-status-danger-surface)]"
                  >
                    {busyAction === "stop" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Square size={12} aria-hidden="true" />} 停止任务
                  </button>
                ) : selectedTask.execution.status === "error" || selectedTask.execution.status === "cancelled" ? (
                  <>
                    <button
                      type="button"
                      data-testid="task-retry"
                      disabled={isBusy}
                      onClick={() => void runAction("retry")}
                      className={`yz-btn yz-btn-secondary h-7 text-xs ${checkpoint ? "" : "col-span-2"}`}
                    >
                      {busyAction === "retry" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <RotateCcw size={12} aria-hidden="true" />} 重试
                    </button>
                    {checkpoint && (
                      <button
                        type="button"
                        data-testid="task-restore"
                        disabled={isBusy}
                        onClick={() => void runAction("resume")}
                        className="yz-btn yz-btn-secondary h-7 text-xs"
                      >
                        {busyAction === "resume" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Play size={12} aria-hidden="true" />} 从检查点恢复
                      </button>
                    )}
                  </>
                ) : null}
                {selectedTask.requestedIntent === "interactive_film_create" && details?.projectId && nav.toFilmStudio && (
                  <button type="button" className="yz-btn yz-btn-secondary h-7 text-xs" onClick={() => nav.toFilmStudio?.(details.projectId!)}>打开影游工作台</button>
                )}
                {selectedTask.requestedIntent === "play_start" && selectedTask.execution.status === "completed" && (
                  <button type="button" className="yz-btn yz-btn-secondary h-7 text-xs" onClick={() => {
                    setProjectChatSessionId(selectedTask.sessionId);
                    nav.toChat();
                  }}>进入互动会话</button>
                )}
                {selectedBookId && selectedTask.execution.tool !== "translation_run" && (
                  <button
                    type="button"
                    data-testid="task-open-book"
                    onClick={() => nav.toBook(selectedBookId)}
                    className="yz-btn yz-btn-secondary h-7 text-xs"
                  >
                    <FileText size={12} aria-hidden="true" /> 查看作品
                  </button>
                )}
                <button
                  type="button"
                  data-testid="task-back-chat"
                  onClick={handleBackToChat}
                  className="yz-btn yz-btn-secondary h-7 text-xs"
                >
                  返回对话
                </button>
                <button
                  type="button"
                  data-testid="task-view-logs"
                  onClick={() => openLogsForTask(selectedTask.execution.id)}
                  className="yz-btn yz-btn-secondary col-span-2 h-7 text-xs"
                >
                  查看对应日志
                </button>
                <button
                  type="button"
                  onClick={() => setShowRaw((value) => !value)}
                  aria-expanded={showRaw}
                  className="yz-btn yz-btn-outline col-span-2 h-7 text-xs"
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

              {completedArtifacts.length > 0 && (
                <div>
                  <h3 className="mb-1.5 text-xs font-semibold text-foreground">已完成产物 ({completedArtifacts.length})</h3>
                  <ul className="space-y-1">
                    {completedArtifacts.map((artifact) => {
                      const aid = getTaskArtifactId(artifact);
                      return (
                        <li key={aid}>
                          <button
                            type="button"
                            onClick={() => {
                              setCategoryFilter("all");
                              setSelectedArtifactId(aid);
                              setNarrowTab("preview");
                            }}
                            className="flex w-full min-w-0 items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors hover:bg-secondary"
                          >
                            <span className="truncate text-foreground">{artifact.title}</span>
                            {artifact.chars !== undefined && (
                              <span className="shrink-0 tabular-nums text-muted-foreground">{artifact.chars.toLocaleString()} 字</span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              <div>
                <h3 className="mb-1.5 text-xs font-semibold text-foreground">最近活动</h3>
                {logs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">暂无活动记录。</p>
                ) : (
                  <ul className="space-y-1">
                    {logs.slice(-12).reverse().map((line, index) => (
                      <li key={`${index}-${line.slice(0, 24)}`} className="rounded bg-well px-2 py-1.5 text-xs leading-5 break-words text-muted-foreground">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          ) : (
            <div>
              <h2 className="mb-1 text-xs font-semibold text-foreground">任务详情</h2>
              <p className="text-xs text-muted-foreground">选择任务后显示模型、Token 用量与保存状态。</p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
