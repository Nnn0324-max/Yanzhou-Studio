import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowDownToLine,
  CheckCircle2,
  Clock,
  FileText,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  XCircle,
} from "lucide-react";
import { fetchJson } from "../hooks/use-api";
import { useNewSSEMessages, type SSEMessage } from "../hooks/use-sse";
import { useTaskCenterStore, type TaskSnapshotView, type TaskStageView } from "../store/task-center";
import { notify } from "../store/ui-feedback";
import { formatElapsed } from "../components/ModelStatusBar";
import { RUN_PHASE_LABEL } from "../store/run-status";

interface CreationNav {
  toBook: (id: string) => void;
  toChat: () => void;
  toDashboard: () => void;
  toBookCreate: () => void;
}

const ACTIVE_STATUSES = new Set(["running", "processing"]);
const TERMINAL_STATUSES = new Set(["completed", "error", "cancelled"]);

const STATUS_META: Record<string, { readonly label: string; readonly icon: React.ReactNode; readonly tone: string }> = {
  running: { label: "执行中", icon: <Loader2 size={14} className="animate-spin" />, tone: "text-primary bg-primary/10 border-primary/25" },
  processing: { label: "执行中", icon: <Loader2 size={14} className="animate-spin" />, tone: "text-primary bg-primary/10 border-primary/25" },
  completed: { label: "已完成", icon: <CheckCircle2 size={14} />, tone: "text-emerald-700 bg-emerald-500/10 border-emerald-500/25" },
  error: { label: "执行失败", icon: <XCircle size={14} />, tone: "text-destructive bg-destructive/10 border-destructive/25" },
  cancelled: { label: "已取消", icon: <Square size={13} />, tone: "text-muted-foreground bg-muted/60 border-border" },
};

function stageViews(task: TaskSnapshotView | null, previewStages: ReadonlyArray<TaskStageView>): TaskStageView[] {
  const source = previewStages.length > 0 ? previewStages : (task?.execution.stages ?? []);
  const running = task ? ACTIVE_STATUSES.has(task.execution.status) : false;
  let activeMarked = false;
  return source.map((stage) => {
    if (stage.status === "completed") return stage;
    if (running && !activeMarked) {
      activeMarked = true;
      return { ...stage, status: "active" as const };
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

export function LiveStudio({ nav, sse }: { nav: CreationNav; sse?: { messages: ReadonlyArray<SSEMessage>; connected?: boolean } }) {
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
  const setActionError = useTaskCenterStore((state) => state.setActionError);

  const [now, setNow] = useState(() => Date.now());
  const [artifactIndex, setArtifactIndex] = useState(0);
  const [followLatest, setFollowLatest] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  const previewTimerRef = useRef<number | null>(null);
  const autoScrolledTaskRef = useRef<string | null>(null);

  const selectedTask = useMemo(
    () => tasks.find((task) => task.execution.id === selectedTaskId) ?? null,
    [tasks, selectedTaskId],
  );
  const selectedRunning = selectedTask ? ACTIVE_STATUSES.has(selectedTask.execution.status) : false;

  useEffect(() => {
    void refreshTasks();
    const timer = window.setInterval(() => void refreshTasks(), 8000);
    const onFocus = () => void refreshTasks();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refreshTasks]);

  // 仅在有运行中任务时每秒刷新计时；空闲时不产生渲染。
  const anyRunning = tasks.some((task) => ACTIVE_STATUSES.has(task.execution.status));
  useEffect(() => {
    if (!anyRunning && !selectedRunning) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [anyRunning, selectedRunning]);

  const schedulePreview = useCallback((delay = 450) => {
    if (previewTimerRef.current !== null) return;
    previewTimerRef.current = window.setTimeout(() => {
      previewTimerRef.current = null;
      const id = useTaskCenterStore.getState().selectedTaskId;
      if (id) void loadPreview(id);
    }, delay);
  }, [loadPreview]);

  // 任务状态/更新时间变化时刷新实时产物（无 SSE 时 8 秒刷新也会触发）。
  useEffect(() => {
    if (!selectedTask) return;
    schedulePreview(selectedTask.execution.status === "completed" || selectedTask.execution.status === "error" ? 60 : 500);
  }, [selectedTask?.execution.status, selectedTask?.updatedAt, schedulePreview, selectedTask]);

  useNewSSEMessages(sse?.messages ?? [], (message) => {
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
    setArtifactIndex(0);
    setShowRaw(false);
    autoScrolledTaskRef.current = null;
  }, [selectedTaskId]);

  const artifacts = preview?.artifacts ?? [];
  const safeArtifactIndex = artifacts.length > 0 ? Math.min(artifactIndex, artifacts.length - 1) : 0;
  const activeArtifact = artifacts[safeArtifactIndex] ?? null;
  const activeContent = activeArtifact?.content ?? "";

  // 跟随最新内容：仅当用户停留在底部时自动滚动；用户向上阅读即暂停。
  useEffect(() => {
    if (!followLatest || !activeContent) return;
    const element = previewScrollRef.current;
    if (!element) return;
    const timer = window.requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight;
    });
    return () => window.cancelAnimationFrame(timer);
  }, [activeContent, followLatest, safeArtifactIndex]);

  const onPreviewScroll = () => {
    const element = previewScrollRef.current;
    if (!element) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
    if (nearBottom !== followLatest) setFollowLatest(nearBottom);
  };

  const runAction = async (action: "stop" | "retry" | "restore") => {
    if (!selectedTask || busyAction) return;
    const taskId = selectedTask.execution.id;
    setBusyAction(action);
    setActionError(null);
    try {
      if (action === "stop") {
        const result = await fetchJson<{ ok: boolean; stopped: boolean; message?: string }>(`/tasks/${encodeURIComponent(taskId)}/stop`, { method: "POST" });
        if (!result.stopped) {
          notify({ kind: "info", title: "任务已经结束", detail: result.message ?? "没有正在运行的执行。" });
        } else {
          notify({ kind: "info", title: "已请求停止任务", detail: "已写入磁盘的章节与状态文件会保留。" });
        }
      } else {
        const result = await fetchJson<{ accepted: boolean }>(`/tasks/${encodeURIComponent(taskId)}/retry`, { method: "POST" });
        notify({
          kind: "info",
          title: action === "restore" ? "已从安全检查点重新执行" : "已重新执行任务",
          detail: result.accepted ? "新任务会在后台继续，可在左侧任务列表查看。" : "服务端已接收请求。",
        });
      }
      await new Promise((done) => setTimeout(done, 500));
      await refreshTasks();
      if (useTaskCenterStore.getState().selectedTaskId) {
        await loadPreview(useTaskCenterStore.getState().selectedTaskId!);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setActionError(message);
      notify({ kind: "error", title: action === "stop" ? "停止任务失败" : "重新执行失败", detail: message });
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
  const elapsedMs = startedAt !== null ? Math.max(0, (completedAt ?? (selectedRunning ? now : Date.now())) - startedAt) : null;
  const logs = selectedTask?.execution.logs ?? [];
  const stageList = stageViews(selectedTask, preview?.stages ?? []);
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
  const canReturnToChat = Boolean(selectedTask && !selectedTask.sessionId.startsWith("op:"));
  const isBusy = busyAction !== null;

  const renderTaskButton = (task: TaskSnapshotView) => {
    const meta = STATUS_META[task.execution.status] ?? STATUS_META.running!;
    const active = task.execution.id === selectedTaskId;
    return (
      <button
        key={task.execution.id}
        type="button"
        data-testid={`task-item-${task.execution.id}`}
        onClick={() => selectTask(task.execution.id)}
        className={`w-full text-left rounded-lg border px-3 py-2.5 transition-colors ${
          active ? "border-primary/50 bg-primary/5 shadow-sm" : "border-transparent hover:bg-secondary/50"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-foreground">{task.bookTitle ?? task.execution.args?.title as string ?? "未命名作品"}</span>
          <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] ${meta.tone}`}>
            {meta.icon}{meta.label}
          </span>
        </div>
        <div className="mt-1 truncate text-xs text-muted-foreground">{task.execution.label} · {task.phase ?? task.execution.phase ?? task.execution.status}</div>
        <div className="mt-1 text-[11px] text-muted-foreground/70">{relativeTime(task.updatedAt)}</div>
      </button>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="creation-studio">
      <div className="flex items-center justify-between gap-3 border-b border-border/50 px-5 py-3">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl leading-tight">创作现场</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">实时查看后台创作任务与已落盘成果；切换页面不会中断任务。</p>
        </div>
        <div className="flex items-center gap-2">
          {sseDisconnected && (
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700">
              <AlertCircle size={12} /> 事件连接中断，正在自动重连；可手动刷新
            </span>
          )}
          <button
            type="button"
            onClick={() => { void refreshTasks(); if (selectedTaskId) void loadPreview(selectedTaskId); }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 bg-card px-2.5 py-1.5 text-xs font-medium hover:bg-secondary/60 transition-colors"
          >
            <RefreshCw size={13} /> 刷新
          </button>
        </div>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 lg:grid-cols-[260px_minmax(0,1fr)_320px] xl:grid-cols-[280px_minmax(0,1fr)_340px]">
        {/* 左栏：任务与阶段 */}
        <aside className="min-h-0 overflow-y-auto border-b border-border/50 p-4 lg:border-b-0 lg:border-r">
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
                <div className="mb-1.5 text-xs font-semibold text-muted-foreground">已完成 ({groups.done.length})</div>
                <div className="space-y-1">{groups.done.slice(0, 20).map(renderTaskButton)}</div>
              </section>
            )}
            {groups.failed.length > 0 && (
              <section>
                <div className="mb-1.5 text-xs font-semibold text-muted-foreground">失败 / 已取消 ({groups.failed.length})</div>
                <div className="space-y-1">{groups.failed.slice(0, 20).map(renderTaskButton)}</div>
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
                        : <span className="mt-1 inline-block h-2 w-2 shrink-0 rounded-full border border-muted-foreground/50 ml-1 mr-0.5" />}
                    <span className={stage.status === "active" ? "text-foreground font-medium" : stage.status === "completed" ? "text-muted-foreground" : "text-muted-foreground/60"}>
                      {stage.label}
                      {stage.status === "active" && stage.progress?.totalChars ? ` · ${stage.progress.totalChars.toLocaleString()} 字` : ""}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </aside>

        {/* 中栏：实时作品预览 */}
        <section className="flex min-h-0 flex-col border-b border-border/50 lg:border-b-0 lg:border-r">
          {!selectedTask && (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
              <FileText size={30} className="text-muted-foreground/40" />
              <div>选择一个创作任务查看实时产物</div>
              <button type="button" onClick={nav.toBookCreate} className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90">新建作品</button>
            </div>
          )}
          {selectedTask && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/40 px-5 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate font-serif text-xl">{preview?.bookTitle ?? selectedTask.bookTitle ?? "作品生成中"}</h2>
                    {statusMeta && (
                      <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${statusMeta.tone}`} data-testid="task-status-badge">
                        {statusMeta.icon}{statusMeta.label}
                      </span>
                    )}
                    {selectedTask.execution.truncated && <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700">输出截断</span>}
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    {selectedTask.execution.label} · {phaseText}
                    {progressChars ? ` · 已生成 ${progressChars.toLocaleString()} 字` : ""}
                    {chapterCount > 0 ? ` · 已落盘 ${chapterCount} 章` : ""}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setFollowLatest((value) => !value)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${followLatest ? "border-primary/40 bg-primary/10 text-primary" : "border-border/60 bg-card text-muted-foreground hover:text-foreground"}`}
                    title={followLatest ? "正在跟随最新内容；向上滚动会自动暂停" : "已暂停自动滚动"}
                  >
                    {followLatest ? <ArrowDownToLine size={13} /> : <Pause size={13} />}
                    {followLatest ? "跟随最新" : "已暂停跟随"}
                  </button>
                  {!followLatest && (
                    <button
                      type="button"
                      onClick={() => {
                        setFollowLatest(true);
                        const element = previewScrollRef.current;
                        if (element) element.scrollTop = element.scrollHeight;
                      }}
                      className="rounded-lg border border-primary/40 bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary hover:bg-primary/15"
                    >
                      回到最新
                    </button>
                  )}
                </div>
              </div>

              {artifacts.length > 0 && (
                <div className="flex gap-1 overflow-x-auto border-b border-border/40 px-4 py-2">
                  {artifacts.map((artifact, index) => (
                    <button
                      key={`${artifact.kind}-${artifact.title}-${index}`}
                      type="button"
                      onClick={() => setArtifactIndex(index)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs transition-colors ${
                        index === safeArtifactIndex ? "bg-secondary text-foreground font-medium" : "text-muted-foreground hover:bg-secondary/50"
                      }`}
                    >
                      {artifact.state === "generating" && <Loader2 size={12} className="animate-spin text-primary" />}
                      <span className="max-w-[180px] truncate">{artifact.title}</span>
                      <span className={`rounded px-1 py-px text-[10px] ${
                        artifact.state === "saved" ? "bg-emerald-500/10 text-emerald-700"
                          : artifact.state === "candidate" ? "bg-amber-500/10 text-amber-700"
                            : "bg-primary/10 text-primary"
                      }`}>
                        {artifact.state === "saved" ? "已保存" : artifact.state === "candidate" ? "候选稿" : "生成中"}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div
                ref={previewScrollRef}
                onScroll={onPreviewScroll}
                className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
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
                    <div className="mb-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground/80">{activeArtifact.title}</span>
                      <span>
                        {activeArtifact.chars !== undefined ? `${activeArtifact.chars.toLocaleString()} 字` : ""}
                        {activeArtifact.state === "generating" ? " · 生成中" : activeArtifact.state === "candidate" ? " · 候选稿" : " · 已保存版本"}
                      </span>
                    </div>
                    {activeArtifact.state === "generating" && !activeArtifact.content ? (
                      <div className="rounded-xl border border-primary/20 bg-primary/[0.03] p-6 text-sm leading-relaxed text-muted-foreground">
                        <div className="flex items-center gap-2 font-medium text-primary"><Loader2 size={15} className="animate-spin" /> {phaseText}</div>
                        <p className="mt-2">
                          正文正在生成，当前已生成 {((activeArtifact.chars ?? progressChars ?? 0)).toLocaleString()} 字。
                          已写入磁盘的章节会作为“已保存版本”出现在上方标签中，生成过程不会丢失已完成成果。
                        </p>
                      </div>
                    ) : (
                      <pre className="whitespace-pre-wrap break-words rounded-xl border border-border/60 bg-card p-5 font-serif text-[17px] leading-[1.9] text-foreground/90">
                        {activeArtifact.content}
                      </pre>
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

              <div className="border-t border-border/40 px-5 py-2 text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1">
                <span>保存状态：<span className={saveStatus === "failed" ? "text-destructive" : saveStatus === "saved" ? "text-emerald-700" : ""}>{saveStatusLabel[saveStatus] ?? saveStatus}</span></span>
                {preview?.checkpoint && <span>安全检查点：{preview.checkpoint.label}（{new Date(preview.checkpoint.at).toLocaleTimeString()}）</span>}
                {chapterCount > 0 && <span>已生成章节：{chapterCount}{preview?.chaptersTotal ? ` / ${preview.chaptersTotal}` : ""}</span>}
              </div>
            </>
          )}
        </section>

        {/* 右栏：任务详情与操作 */}
        <aside className="min-h-0 overflow-y-auto p-4">
          {selectedTask && (
            <div className="space-y-4">
              <div>
                <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">任务详情</h2>
                <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-xs">
                  <dt className="text-muted-foreground">当前模型</dt><dd className="truncate text-foreground" title={selectedTask.execution.model}>{selectedTask.execution.model ?? "未记录"}</dd>
                  <dt className="text-muted-foreground">Agent 内核</dt><dd className="truncate text-foreground">{selectedTask.execution.kernel ?? selectedTask.execution.service ?? "工作台管线"}</dd>
                  <dt className="text-muted-foreground">思考强度</dt><dd className="text-foreground">{selectedTask.execution.reasoningEffort ?? "内核未提供"}</dd>
                  <dt className="text-muted-foreground">已运行时间</dt><dd className="tabular-nums text-foreground">{elapsedMs !== null ? formatElapsed(elapsedMs) : "—"}</dd>
                  <dt className="text-muted-foreground">执行阶段</dt><dd className="text-foreground">{phaseText}</dd>
                  <dt className="text-muted-foreground">Token 用量</dt><dd className="text-foreground">{selectedTask.execution.usage?.totalTokens !== undefined ? `${selectedTask.execution.usage.totalTokens}（${selectedTask.execution.usage.source === "actual" ? "内核实际" : "估算"}）` : "内核未提供"}</dd>
                  <dt className="text-muted-foreground">保存状态</dt><dd className="text-foreground">{saveStatusLabel[saveStatus] ?? saveStatus}</dd>
                  <dt className="text-muted-foreground">任务编号</dt><dd className="truncate font-mono text-[11px] text-muted-foreground" title={selectedTask.execution.id}>{selectedTask.execution.id}</dd>
                </dl>
              </div>

              {selectedTask.execution.error && (
                <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs leading-relaxed text-destructive">
                  <div className="mb-1 flex items-center gap-1.5 font-semibold"><AlertCircle size={13} /> 错误信息</div>
                  {selectedTask.execution.error}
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
                    className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-semibold text-destructive hover:bg-destructive/15 disabled:opacity-50 transition-colors"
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
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 disabled:opacity-50 transition-colors"
                    >
                      {busyAction === "retry" ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />} 重试
                    </button>
                    <button
                      type="button"
                      data-testid="task-restore"
                      disabled={isBusy}
                      onClick={() => void runAction("restore")}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs font-medium text-primary hover:bg-primary/15 disabled:opacity-50 transition-colors"
                    >
                      {busyAction === "restore" ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />} 从检查点恢复
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled
                  title="当前内核未提供暂停/继续接口"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border/40 bg-muted/30 px-3 py-2 text-xs text-muted-foreground/60 cursor-not-allowed"
                >
                  <Pause size={13} /> 暂停（内核不支持）
                </button>
                {selectedBookId && (
                  <button
                    type="button"
                    data-testid="task-open-book"
                    onClick={() => nav.toBook(selectedBookId)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
                  >
                    <FileText size={13} /> 查看作品
                  </button>
                )}
                <button
                  type="button"
                  data-testid="task-back-chat"
                  onClick={() => {
                    if (canReturnToChat) nav.toBook(selectedBookId ?? selectedTask.bookId ?? "");
                    else nav.toChat();
                  }}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
                >
                  ← 返回对话
                </button>
                <button
                  type="button"
                  onClick={() => setShowRaw((value) => !value)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border/60 bg-card px-3 py-2 text-xs font-medium hover:bg-secondary/60 transition-colors"
                >
                  {showRaw ? "收起详情" : "查看详情"}
                </button>
              </div>

              {showRaw && (
                <pre className="max-h-60 overflow-auto rounded-lg border border-border/60 bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
                  {JSON.stringify({
                    taskId: selectedTask.execution.id,
                    sessionId: selectedTask.sessionId,
                    intent: selectedTask.requestedIntent,
                    tool: selectedTask.execution.tool,
                    args: selectedTask.execution.args,
                    request: selectedTask.execution.request,
                    result: selectedTask.execution.result,
                    checkpoint: selectedTask.execution.checkpoint,
                  }, null, 2)}
                </pre>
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

              <div className="text-[11px] text-muted-foreground leading-relaxed">
                提示：任务在后台运行，离开本页不会中断。实时日志可在
                <button type="button" onClick={() => { window.location.hash = "#/logs"; }} className="mx-1 text-primary hover:underline">日志页面</button>
                按任务编号筛选查看。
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
