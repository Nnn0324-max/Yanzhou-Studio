import { useEffect, useMemo, useState } from "react";
import { Activity, Loader2, Square, Wifi, WifiOff } from "lucide-react";
import { ModelQuickTrigger } from "./ModelQuickSwitcher";
import { useTaskCenterStore } from "../store/task-center";
import { fetchJson } from "../hooks/use-api";
import { notify } from "../store/ui-feedback";
import { tr } from "../lib/app-language";
import { cn } from "../lib/utils";

const ACTIVE_STATUSES = new Set(["running", "processing", "cancelling"]);

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min > 0 ? `${min}m ${String(rem).padStart(2, "0")}s` : `${rem}s`;
}

/**
 * 底部全局状态条（Stage 4）：
 * - 常驻展示当前“引擎 · 模型”（点开即可切换，Ctrl+Shift+M）
 * - 实时显示后台长任务的阶段与耗时，支持随时一键停止（不阻塞任何页面操作）
 * - 展示快捷键提示与连接状态
 */
export function WorkbenchStatusBar({
  sseConnected,
  onOpenCreation,
}: {
  readonly sseConnected: boolean;
  readonly onOpenCreation: () => void;
}) {
  const tasks = useTaskCenterStore((s) => s.tasks);
  const [now, setNow] = useState(() => Date.now());
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const activeTask = useMemo(
    () => tasks.find((t) => ACTIVE_STATUSES.has(t.execution.status)) ?? null,
    [tasks],
  );

  useEffect(() => {
    if (!activeTask) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeTask]);

  const handleStopActive = async () => {
    if (!activeTask || stoppingId) return;
    const taskId = activeTask.execution.id;
    setStoppingId(taskId);
    try {
      await fetchJson(`/tasks/${encodeURIComponent(taskId)}/stop`, { method: "POST" });
      notify({
        kind: "info",
        title: tr("已请求停止当前任务", "Stop requested"),
        detail: tr("已生成的内容会保留在草稿中。", "Already generated text is preserved."),
      });
    } catch (err) {
      notify({
        kind: "error",
        title: tr("停止任务失败", "Failed to stop task"),
        detail: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setStoppingId(null);
    }
  };

  return (
    <footer
      data-testid="workbench-status-bar"
      className="flex h-8 shrink-0 items-center justify-between gap-3 border-t border-[var(--color-border-subtle)] bg-[var(--color-surface-sidebar)] px-3 text-[11px] text-muted-foreground select-none"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <ModelQuickTrigger compact />

        {activeTask ? (
          <div className="flex min-w-0 items-center gap-2 rounded-[4px] bg-selected/80 px-2 py-0.5 text-foreground">
            <Loader2 size={11} className="shrink-0 animate-spin text-primary" aria-hidden="true" />
            <button
              type="button"
              onClick={onOpenCreation}
              className="truncate font-medium hover:underline"
              title={activeTask.execution.label}
            >
              {activeTask.execution.label}
              {activeTask.phase ? ` · ${activeTask.phase}` : ""}
            </button>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {formatDuration(now - activeTask.execution.startedAt)}
            </span>
            <button
              type="button"
              disabled={stoppingId === activeTask.execution.id}
              onClick={() => void handleStopActive()}
              data-action="statusbar-stop-task"
              title={tr("停止当前任务 (Ctrl+.)", "Stop current task (Ctrl+.)")}
              className="inline-flex h-5 items-center gap-1 rounded-[4px] border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] px-1.5 text-[10px] font-medium text-danger-text hover:bg-[var(--color-status-danger-surface)]"
            >
              <Square size={9} aria-hidden="true" />
              {tr("停止", "Stop")}
            </button>
          </div>
        ) : (
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            <Activity size={11} className="text-[var(--color-complete)]" aria-hidden="true" />
            {tr("工作台就绪", "Workbench ready")}
          </span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <span className="hidden items-center gap-2 text-[10px] text-muted-foreground lg:inline-flex">
          <span><kbd className="font-mono">Ctrl+Enter</kbd> {tr("续写", "Continue")}</span>
          <span><kbd className="font-mono">Ctrl+.</kbd> {tr("停止", "Stop")}</span>
          <span><kbd className="font-mono">Ctrl+Shift+M</kbd> {tr("换模型", "Model")}</span>
          <span><kbd className="font-mono">Ctrl+K</kbd> {tr("跳转", "Jump")}</span>
        </span>
        <span
          className={cn(
            "inline-flex items-center gap-1",
            sseConnected ? "text-[var(--color-complete)]" : "text-danger-text",
          )}
          title={sseConnected ? tr("实时连接正常", "Live stream connected") : tr("连接中断，正在重连", "Reconnecting")}
        >
          {sseConnected ? <Wifi size={11} aria-hidden="true" /> : <WifiOff size={11} aria-hidden="true" />}
          <span className="hidden sm:inline">{sseConnected ? tr("在线", "Online") : tr("重连中", "Offline")}</span>
        </span>
      </div>
    </footer>
  );
}
