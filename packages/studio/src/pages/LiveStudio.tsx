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
import { REASONING_EFFORT_LABELS } from "../hooks/use-reasoning-effort";

const streamdownPlugins = { cjk };

interface CreationNav {
  toBook: (id: string) => void;
  toChat: () => void;
  toDashboard: () => void;
  toBookCreate: () => void;
  toLogs?: (taskId?: string) => void;
}

const ACTIVE_STATUSES = new Set(["running", "processing"]);

const STATUS_META: Record<string, { readonly label: string; readonly icon: React.ReactNode; readonly tone: string }> = {
  running: { label: "执行中", icon: <Loader2 size={14} className="animate-spin" />, tone: "text-primary bg-primary/10 border-primary/25" },
  processing: { label: "执行中", icon: <Loader2 size={14} className="animate-spin" />, tone: "text-primary bg-primary/10 border-primary/25" },
  completed: { label: "已完成", icon: <CheckCircle2 size={14} />, tone: "text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/25" },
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
      <div className="rounded-xl border border-border/60 bg-card p-6 text-center text-sm text-muted-foreground">
        修改前后内容完全一致，没有差异。
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {hunks.map((hunk, idx) => {
        const isApplied = appliedHunks[hunk.id] === true;
        return (
          <div key={hunk.id} className="overflow-hidden rounded-xl border border-border/60 bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 bg-muted/40 px-3 py-2 text-xs">
              <span className="font-mono text-muted-foreground">
                差异 #{idx + 1} · 第 {hunk.beforeStart + 1} 行起（-{hunk.beforeLines.length} / +{hunk.afterLines.length}）
              </span>
              {canApply && (
                <button
                  type="button"
                  disabled={isApplied || applyingId !== null}
                  onClick={() => void applyHunk(hunk)}
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    isApplied
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                      : "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15 disabled:opacity-50"
                  }`}
                >
                  {applyingId === hunk.id
                    ? <Loader2 size={12} className="animate-spin" />
                    : isApplied ? <Check size={12} /> : null}
                  {isApplied ? "已采纳" : "采纳此段修改"}
                </button>
              )}
            </div>
            <div className="divide-y divide-border/20 font-serif text-[14px] leading-7">
              {hunk.contextBefore.map((line, i) => (
                <div key={`cb-${i}`} className="px-4 py-0.5 text-muted-foreground/70 whitespace-pre-wrap break-words">{line || " "}</div>
              ))}
              {hunk.beforeLines.map((line, i) => (
                <div key={`b-${i}`} className="bg-destructive/10 px-4 py-0.5 text-destructive whitespace-pre-wrap break-words">
                  <span className="mr-2 select-none font-mono text-[11px] opacity-70">-</span>
                  {line || " "}
                </div>
              ))}
              {hunk.afterLines.map((line, i) => (
                <div key={`a-${i}`} className="bg-emerald-500/10 px-4 py-0.5 text-emerald-700 dark:text-emerald-300 whitespace-pre-wrap break-words">
                  <span className="mr-2 select-none font-mono text-[11px] opacity-70">+</span>
                  {line || " "}
                </div>
              ))}
              {hunk.contextAfter.map((line, i) => (
                <div key={`ca-${i}`} className="px-4 py-0.5 text-muted-foreground/70 whitespace-pre-wrap break-words">{line || " "}</div>
              ))}
            </div>
          </div>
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
        const result = await fetchJson<{ accepted?: boolean; message?: string }>(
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
        } else {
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

  const renderTaskButton = (task: TaskSnapshotView) => {
    const meta = STATUS_META[task.execution.status] ?? STATUS_META.running!;
    const isSelected = task.execution.id === selectedTaskId;
    return (
      <button
        key={task.execution.id}
        type="button"
        data-testid={`task-item-${task.execution.id}`}
        onClick={() => {
          selectTask(task.execution.id);
          setNarrowTab("preview");
        }}
        className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors ${
          isSelected ? "border-primary/50 bg-primary/5 shadow-sm" : "border-transparent hover:bg-secondary/50"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">{task.bookTitle ?? (task.execution.args?.title as string) ?? "未命名作品"}</span>
          <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[11px] ${meta.tone}`}>
            {meta.icon}{meta.label}
          </span>
        </div>
        <div className="mt-1 truncate text-xs text-muted-foreground">{task.execution.label} · {task.phase ?? task.execution.phase ?? task.execution.status}</div>
        <div className="mt-1 text-[11px] text-muted-foreground/70">{relativeTime(task.execution.lastActivityAt ?? task.updatedAt)}</div>
      </button>
    );
  };

  const visibleDone = doneExpanded ? groups.done : groups.done.slice(0, 20);
  const visibleFailed = failedExpanded ? groups.failed : groups.failed.slice(0, 20);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden" data-testid="creation-studio">
      {/* Header */}
      <div className="shrink-0 space-y-2 border-b border-border/50 px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="font-serif text-xl leading-tight sm:text-2xl">创作现场</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">实时查看后台创作任务与已落盘成果；切换页面不会中断任务。</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {sseDisconnected && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-400">
                <AlertCircle size={12} /> 事件连接中断，正在自动重连
              </span>
            )}
            <button
              type="button"
              onClick={() => { void refreshTasks(); if (selectedTaskId) void loadPreview(selectedTaskId); }}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-xs font-medium hover:bg-secondary/60 transition-colors"
            >
              <RefreshCw size={13} /> 刷新
            </button>
          </div>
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

      {/* Narrow viewport tab switcher (< 1024px, prevents 960x640 clipping/overlap) */}
      <div className="flex shrink-0 border-b border-border/50 bg-muted/20 px-3 lg:hidden" role="tablist" aria-label="创作现场视图切换">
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
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
              narrowTab === tab.id
                ? "border-primary text-primary"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* 3-pane desktop / tabbed narrow layout */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:grid lg:grid-cols-[250px_minmax(0,1fr)_280px] xl:grid-cols-[280px_minmax(0,1fr)_320px]">
        {/* 左栏：任务与阶段 */}
        <aside
          className={`min-h-0 flex-1 overflow-y-auto border-border/50 p-4 lg:flex-none lg:border-r ${
            narrowTab === "tasks" ? "block" : "hidden lg:block"
          }`}
        >
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">任务列表</h2>
            <span className="text-[11px] text-muted-foreground/70">共 {tasks.length} 个</span>
          </div>
          {loading && tasks.length === 0 && (
            <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" /> 正在读取任务…</div>
          )}
          {listError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
              读取任务失败：{listError}
              <button type="button" onClick={() => void refreshTasks()} className="ml-2 underline underline-offset-2">重试</button>
            </div>
          )}
          {!loading && !listError && tasks.length === 0 && (
            <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs leading-relaxed text-muted-foreground">
              还没有创作任务。<br />
              <button type="button" onClick={nav.toBookCreate} className="mt-2 text-primary font-medium hover:underline">去创建第一部作品 →</button>
            </div>
          )}
          <div className="space-y-4">
            {groups.running.length > 0 && (
              <section>
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-primary"><Activity size={13} /> 正在执行 ({groups.running.length})</div>
                <div className="space-y-1">{groups.running.map(renderTaskButton)}</div>
              </section>
            )}
            {groups.done.length > 0 && (
              <section>
                <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-muted-foreground">
                  <span>已完成 ({groups.done.length})</span>
                  {groups.done.length > 20 && (
                    <button
                      type="button"
                      onClick={() => setDoneExpanded((v) => !v)}
                      className="text-[11px] font-normal text-primary hover:underline"
                    >
                      {doneExpanded ? "收起" : `展开全部 (${groups.done.length})`}
                    </button>
                  )}
                </div>
                <div className="space-y-1">{visibleDone.map(renderTaskButton)}</div>
                {!doneExpanded && groups.done.length > 20 && (
                  <p className="mt-1 px-2 text-[11px] text-muted-foreground/70">显示前 20 条（共 {groups.done.length} 条）</p>
                )}
              </section>
            )}
            {groups.failed.length > 0 && (
              <section>
                <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-muted-foreground">
                  <span>失败 / 已取消 ({groups.failed.length})</span>
                  {groups.failed.length > 20 && (
                    <button
                      type="button"
                      onClick={() => setFailedExpanded((v) => !v)}
                      className="text-[11px] font-normal text-primary hover:underline"
                    >
                      {failedExpanded ? "收起" : `展开全部 (${groups.failed.length})`}
                    </button>
                  )}
                </div>
                <div className="space-y-1">{visibleFailed.map(renderTaskButton)}</div>
                {!failedExpanded && groups.failed.length > 20 && (
                  <p className="mt-1 px-2 text-[11px] text-muted-foreground/70">显示前 20 条（共 {groups.failed.length} 条）</p>
                )}
              </section>
            )}
          </div>

          {selectedTask && stageList.length > 0 && (
            <div className="mt-6 border-t border-border/50 pt-4">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">创作阶段</h3>
              <ol className="space-y-1.5">
                {stageList.map((stage, index) => (
                  <li key={`${stage.label}-${index}`} className="flex items-start gap-2 text-xs">
                    {stage.status === "completed"
                      ? <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-600" />
                      : stage.status === "active"
                        ? <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin text-primary" />
                        : stage.status === "error"
                          ? <XCircle size={14} className="mt-0.5 shrink-0 text-destructive" />
                          : stage.status === "cancelled"
                            ? <Square size={12} className="mt-1 ml-0.5 mr-0.5 shrink-0 text-muted-foreground" />
                            : <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full border border-muted-foreground/50 ml-1 mr-0.5" />}
                    <span className={
                      stage.status === "active"
                        ? "text-foreground font-medium"
                        : stage.status === "error"
                          ? "text-destructive font-medium"
                          : stage.status === "completed"
                            ? "text-muted-foreground"
                            : "text-muted-foreground/60"
                    }>
                      {stage.label}
                      {stage.status === "error" ? "（失败）" : stage.status === "cancelled" ? "（已取消）" : ""}
                      {stage.status === "active" && stage.progress?.totalChars ? ` · ${stage.progress.totalChars.toLocaleString()} 字` : ""}
                      {stage.status === "active" && stage.progress?.elapsedMs !== undefined ? ` · ${formatElapsed(stage.progress.elapsedMs)}` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </aside>

        {/* 中栏：实时作品预览 */}
        <section
          className={`min-h-[320px] flex-1 flex-col overflow-hidden border-border/50 lg:min-h-0 lg:flex-none lg:border-r ${
            narrowTab === "preview" ? "flex" : "hidden lg:flex"
          }`}
        >
          {!selectedTask && (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
              <FileText size={30} className="text-muted-foreground/40" />
              <div>选择一个创作任务查看实时产物</div>
              <button type="button" onClick={nav.toBookCreate} className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90">新建作品</button>
            </div>
          )}
          {selectedTask && (
            <>
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/40 px-4 py-3 sm:px-5">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate font-serif text-lg sm:text-xl">{preview?.bookTitle ?? selectedTask.bookTitle ?? "作品生成中"}</h2>
                    {statusMeta && (
                      <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] ${statusMeta.tone}`} data-testid="task-status-badge">
                        {statusMeta.icon}{statusMeta.label}
                      </span>
                    )}
                    {selectedTask.execution.truncated && <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-400">输出截断</span>}
                  </div>
                  <div className="mt-1 truncate text-xs text-muted-foreground">
                    {selectedTask.execution.label} · {phaseText}
                    {progressChars ? ` · 已生成 ${progressChars.toLocaleString()} 字` : ""}
                    {chapterCount > 0 ? ` · 已落盘 ${chapterCount} 章` : ""}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {activeArtifact && activeArtifact.kind !== "diff" && (
                    <button
                      type="button"
                      onClick={() => setShowRawArtifact((value) => !value)}
                      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                        showRawArtifact ? "border-primary/40 bg-primary/10 text-primary" : "border-border/60 bg-card text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <FileCode2 size={13} />
                      {showRawArtifact ? "阅读模式" : "原文"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setFollowLatest((value) => !value)}
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${followLatest ? "border-primary/40 bg-primary/10 text-primary" : "border-border/60 bg-card text-muted-foreground hover:text-foreground"}`}
                    title={followLatest ? "正在跟随最新内容；向上滚动会自动暂停" : "已暂停自动滚动"}
                  >
                    {followLatest ? <ArrowDownToLine size={13} /> : <Pause size={13} />}
                    {followLatest ? "跟随最新" : "已暂停"}
                  </button>
                </div>
              </div>

              {allArtifacts.length > 0 && (
                <div className="shrink-0 space-y-1.5 border-b border-border/40 px-4 py-2">
                  {allArtifacts.length > 1 && availableCategories.length > 2 && (
                    <div className="flex flex-wrap items-center gap-1">
                      {availableCategories.map((cat) => (
                        <button
                          key={cat.key}
                          type="button"
                          onClick={() => setCategoryFilter(cat.key)}
                          className={`rounded-full px-2.5 py-0.5 text-[11px] transition-colors ${
                            categoryFilter === cat.key
                              ? "bg-primary/15 text-primary font-medium"
                              : "bg-muted/50 text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {cat.label}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1">
                    {artifacts.map((artifact) => {
                      const aid = getTaskArtifactId(artifact);
                      const isActiveTab = aid === activeArtifactId;
                      return (
                        <button
                          key={aid}
                          type="button"
                          onClick={() => setSelectedArtifactId(aid)}
                          className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                            isActiveTab ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:bg-secondary/50"
                          }`}
                        >
                          {artifact.state === "generating" && <Loader2 size={12} className="animate-spin text-primary" />}
                          <span className="max-w-[180px] truncate">{artifact.title}</span>
                          <span className={`rounded px-1 py-px text-[10px] ${
                            artifact.state === "saved" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                              : artifact.state === "candidate" ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                                : "bg-primary/10 text-primary"
                          }`}>
                            {artifact.kind === "diff" ? "差异" : artifact.state === "saved" ? "已保存" : artifact.state === "candidate" ? "候选稿" : "生成中"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="relative min-h-0 flex-1 overflow-hidden">
                <div
                  ref={previewScrollRef}
                  onScroll={onPreviewScroll}
                  className="h-full overflow-y-auto px-4 py-4 sm:px-5"
                  data-testid="creation-preview-scroll"
                >
                  {previewLoading && !preview && (
                    <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 size={15} className="animate-spin" /> 正在读取作品产物…</div>
                  )}
                  {previewError && (
                    <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                      读取实时产物失败：{previewError}
                      <button type="button" onClick={() => void loadPreview(selectedTask.execution.id)} className="ml-2 underline">重试</button>
                    </div>
                  )}
                  {!previewLoading && !previewError && artifacts.length === 0 && (
                    <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-sm text-muted-foreground">
                      <Clock size={24} className="text-muted-foreground/40" />
                      {selectedRunning ? "任务已开始，模型返回内容后会在这里实时出现。" : "该任务尚未产生可预览的产物。"}
                    </div>
                  )}
                  {activeArtifact && (
                    <div>
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground/80">{activeArtifact.title}</span>
                        <span>
                          {activeArtifact.chars !== undefined ? `${activeArtifact.chars.toLocaleString()} 字` : ""}
                          {activeArtifact.kind === "diff"
                            ? " · 修改差异对比"
                            : activeArtifact.state === "generating" ? " · 生成中" : activeArtifact.state === "candidate" ? " · 候选稿" : " · 已保存版本"}
                        </span>
                      </div>
                      {activeArtifact.kind === "diff" ? (
                        <ArtifactDiffView
                          artifact={activeArtifact}
                          bookId={selectedBookId}
                          onApplied={() => void loadPreview(selectedTask.execution.id)}
                        />
                      ) : activeArtifact.state === "generating" && !activeArtifact.content ? (
                        <div className="rounded-xl border border-primary/20 bg-primary/[0.03] p-6 text-sm leading-relaxed text-muted-foreground">
                          <div className="flex items-center gap-2 font-medium text-primary"><Loader2 size={15} className="animate-spin" /> {phaseText}</div>
                          <p className="mt-2">
                            正文正在生成，当前已生成 {(activeArtifact.chars ?? progressChars ?? 0).toLocaleString()} 字。
                            已写入磁盘的章节会作为“已保存版本”出现在上方标签中，生成过程不会丢失已完成成果。
                          </p>
                        </div>
                      ) : showRawArtifact ? (
                        <pre className="whitespace-pre-wrap break-words rounded-xl border border-border/60 bg-card p-5 font-mono text-[13px] leading-[1.75] text-foreground/90">
                          {activeArtifact.content}
                        </pre>
                      ) : (
                        <div className="rounded-xl border border-border/60 bg-card p-5 font-serif text-[16px] leading-[1.9] text-foreground/90 prose prose-zinc dark:prose-invert max-w-none">
                          <Streamdown plugins={streamdownPlugins} mode="static">
                            {activeArtifact.content ?? ""}
                          </Streamdown>
                        </div>
                      )}
                      {activeArtifact.truncated && (
                        <p className="mt-2 text-xs text-muted-foreground">内容较长，预览仅展示尾部最近内容；完整内容保存在作品中。</p>
                      )}
                      {selectedRunning && activeArtifact.state === "saved" && (
                        <p className="mt-3 rounded-lg border border-primary/20 bg-primary/[0.04] px-3 py-2 text-xs text-muted-foreground">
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
                    className="absolute bottom-3 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-primary/40 bg-card px-3 py-1.5 text-xs font-medium text-primary shadow-md hover:bg-primary/10"
                  >
                    <ArrowDownToLine size={13} /> 回到最新
                  </button>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border/40 bg-background/80 px-4 py-2 text-[11px] text-muted-foreground sm:px-5">
                <span>保存状态：<span className={saveStatus === "failed" ? "text-destructive" : saveStatus === "saved" ? "text-emerald-700 dark:text-emerald-400" : ""}>{saveStatusLabel[saveStatus] ?? saveStatus}</span></span>
                {checkpoint && <span>安全检查点：{checkpoint.label}（{new Date(checkpoint.at).toLocaleTimeString()}）</span>}
                {chapterCount > 0 && <span>已生成章节：{chapterCount}{preview?.chaptersTotal ? ` / ${preview.chaptersTotal}` : ""}</span>}
              </div>
            </>
          )}
        </section>

        {/* 右栏：任务详情与操作 */}
        <aside
          className={`min-h-0 flex-1 overflow-y-auto p-4 lg:flex-none ${
            narrowTab === "details" ? "block" : "hidden lg:block"
          }`}
        >
          {selectedTask && (
            <div className="space-y-4">
              <div>
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">任务详情</h2>
                <dl className="grid grid-cols-[76px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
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
                  <dd className="text-foreground">{lastActivityAt ? `${relativeTime(lastActivityAt)}（${new Date(lastActivityAt).toLocaleTimeString()}）` : "—"}</dd>
                  <dt className="text-muted-foreground">生成字数</dt>
                  <dd className="tabular-nums text-foreground">{progressChars !== undefined ? `${progressChars.toLocaleString()} 字` : "—"}</dd>
                  <dt className="text-muted-foreground">执行阶段</dt>
                  <dd className="text-foreground">{phaseText}</dd>
                  <dt className="text-muted-foreground">Token 用量</dt>
                  <dd className="text-foreground">
                    {selectedTask.execution.usage?.totalTokens !== undefined
                      ? `${selectedTask.execution.usage.totalTokens.toLocaleString()}（${selectedTask.execution.usage.source === "actual" || selectedTask.execution.usage.source === "kernel" ? "内核实际" : "估算"}）`
                      : "内核未提供"}
                  </dd>
                  <dt className="text-muted-foreground">保存状态</dt>
                  <dd className="text-foreground">{saveStatusLabel[saveStatus] ?? saveStatus}</dd>
                  <dt className="text-muted-foreground">任务编号</dt>
                  <dd className="truncate font-mono text-[11px] text-muted-foreground" title={selectedTask.execution.id}>{selectedTask.execution.id}</dd>
                </dl>
              </div>

              {(selectedTask.execution.error || preview?.error) && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs leading-relaxed text-destructive">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold"><AlertCircle size={13} /> 失败原因</div>
                  {selectedTask.execution.error ?? preview?.error}
                </div>
              )}
              {actionError && <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-2 text-xs text-destructive">操作失败：{actionError}</div>}

              <div className="grid grid-cols-2 gap-2">
                {selectedRunning ? (
                  <button
                    type="button"
                    data-testid="task-stop"
                    disabled={isBusy}
                    onClick={() => void runAction("stop")}
                    className="col-span-2 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive hover:bg-destructive/15 disabled:opacity-50 transition-colors"
                  >
                    {busyAction === "stop" ? <Loader2 size={13} className="animate-spin" /> : <Square size={12} />} 停止任务
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      data-testid="task-retry"
                      disabled={isBusy}
                      onClick={() => void runAction("retry")}
                      className={`${checkpoint ? "" : "col-span-2"} inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 disabled:opacity-50 transition-colors`}
                    >
                      {busyAction === "retry" ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />} 重试
                    </button>
                    {checkpoint && (
                      <button
                        type="button"
                        data-testid="task-restore"
                        disabled={isBusy}
                        onClick={() => void runAction("resume")}
                        className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs font-medium text-primary hover:bg-primary/15 disabled:opacity-50 transition-colors"
                      >
                        {busyAction === "resume" ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} 从检查点恢复
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  disabled
                  title="当前内核不支持暂停/继续"
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border/40 bg-muted/30 px-3 py-2 text-xs text-muted-foreground/60 cursor-not-allowed"
                >
                  <Pause size={13} /> 暂停
                </button>
                {selectedBookId && (
                  <button
                    type="button"
                    data-testid="task-open-book"
                    onClick={() => nav.toBook(selectedBookId)}
                    className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
                  >
                    <FileText size={13} /> 查看作品
                  </button>
                )}
                <button
                  type="button"
                  data-testid="task-back-chat"
                  onClick={handleBackToChat}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
                >
                  ← 返回对话
                </button>
                <button
                  type="button"
                  data-testid="task-view-logs"
                  onClick={() => openLogsForTask(selectedTask.execution.id)}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
                >
                  查看对应日志
                </button>
                <button
                  type="button"
                  onClick={() => setShowRaw((value) => !value)}
                  className="col-span-2 inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
                >
                  {showRaw ? "收起原始详情" : "查看原始详情"}
                </button>
              </div>

              {showRaw && (
                <pre className="max-h-60 overflow-auto rounded-lg border border-border/60 bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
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
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">已完成产物 ({completedArtifacts.length})</h3>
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
                            className="flex w-full items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-left text-[11px] hover:bg-secondary/60"
                          >
                            <span className="truncate text-foreground/90">{artifact.title}</span>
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
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">最近活动</h3>
                {logs.length === 0 ? (
                  <p className="text-xs text-muted-foreground/70">暂无活动记录。</p>
                ) : (
                  <ul className="space-y-1.5">
                    {logs.slice(-12).reverse().map((line, index) => (
                      <li key={`${index}-${line.slice(0, 24)}`} className="rounded-md bg-muted/40 px-2.5 py-1.5 text-[11px] leading-relaxed text-muted-foreground break-words">
                        {line}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
          {!selectedTask && (
            <div className="text-xs leading-relaxed text-muted-foreground">
              选择左侧任务查看模型、Token 用量、最近活动和保存状态。
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
