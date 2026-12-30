import { useEffect, useMemo, useState } from "react";
import { useApi } from "../hooks/use-api";
import { useRunStatusStore, RUN_PHASE_LABEL, type RunPhaseKey } from "../store/run-status";
import { useReasoningEffortStore, REASONING_EFFORT_LABELS } from "../hooks/use-reasoning-effort";

export interface ModelStatusPayload {
  readonly service: string;
  readonly model: string;
  readonly isLocalAgent: boolean;
  readonly kernel: {
    readonly id?: string;
    readonly label?: string;
    readonly mode?: string;
    readonly available?: boolean;
    readonly configured?: boolean;
    readonly model?: string;
  } | null;
  readonly capabilities: {
    readonly streaming?: string;
    readonly reasoningEffort?: { readonly supported: boolean; readonly options?: ReadonlyArray<string>; readonly note?: string };
    readonly usage?: string;
    readonly quota?: string;
  };
  readonly quota?: { readonly supported: boolean; readonly reason?: string; readonly remaining?: number; readonly unit?: string; readonly resetsAt?: string; readonly updatedAt?: string };
  readonly checkedAt: number;
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes}m ${String(rest).padStart(2, "0")}s` : `${rest}.${Math.floor((Math.max(0, ms) % 1000) / 100)}s`;
}

const TERMINAL_PHASES = new Set<RunPhaseKey>(["idle", "completed", "cancelled", "error"]);

export function ModelStatusBar({
  sessionId,
  service,
  model,
  sseConnected,
  showReasoningSelector = true,
  className = "",
}: {
  readonly sessionId?: string | null;
  readonly service: string | null;
  readonly model: string | null;
  readonly sseConnected?: boolean;
  readonly showReasoningSelector?: boolean;
  readonly className?: string;
}) {
  const run = useRunStatusStore((state) => (sessionId ? state.runs[sessionId] : undefined));
  const reasoningValue = useReasoningEffortStore((state) => state.value);
  const setReasoningValue = useReasoningEffortStore((state) => state.setValue);
  const query = new URLSearchParams();
  if (service) query.set("service", service);
  if (model) query.set("model", model);
  const { data: status, error: statusError } = useApi<ModelStatusPayload>(
    `/model-status${query.toString() ? `?${query.toString()}` : ""}`,
  );
  const [now, setNow] = useState(() => Date.now());

  const active = run ? !TERMINAL_PHASES.has(run.phase) : false;
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [active]);

  const phase: RunPhaseKey = run?.phase ?? "idle";
  const phaseLabel = phase === "idle"
    ? (sseConnected === false ? "等待重连" : "就绪")
    : (run?.label || RUN_PHASE_LABEL[phase].zh);
  const elapsedMs = run
    ? (run.meta?.completedAt ?? (active ? now : run.updatedAt)) - run.startedAt
    : null;
  const firstTextMs = run?.meta?.firstTextAt ? run.meta.firstTextAt - run.startedAt : null;
  const usage = run?.meta;
  const options = useMemo(() => {
    const raw = status?.capabilities?.reasoningEffort?.options ?? [];
    const unique: string[] = [];
    for (const value of ["auto", ...raw]) {
      if (!unique.includes(value)) unique.push(value);
    }
    return unique;
  }, [status?.capabilities?.reasoningEffort?.options]);
  const reasoningCap = status?.capabilities?.reasoningEffort;
  const reasoningSupported = Boolean(reasoningCap?.supported) && (reasoningCap?.options?.length ?? 0) > 0;
  // 内核在最近一次真实调用中确认了支持时，也允许展示档位（即使静态发现尚未刷新）。
  const effectiveOptions = usage?.reasoningSupported && usage.reasoningOptions?.length
    ? [...new Set(["auto", ...usage.reasoningOptions])]
    : options;
  const canChooseReasoning = reasoningSupported || Boolean(usage?.reasoningSupported && usage.reasoningOptions?.length);
  const reasoningLabel = usage?.reasoningRequested
    ? (usage.reasoningApplied
        ? `已生效：${REASONING_EFFORT_LABELS[usage.reasoningApplied]?.zh ?? usage.reasoningApplied}`
        : usage.reasoningSupported === false ? "内核未提供" : "内核未确认")
    : (canChooseReasoning ? null : "内核未提供");
  const kernelLabel = status?.isLocalAgent
    ? (status.kernel?.label ?? "本机 Agent")
    : (service ? service : "未配置");
  const tokensLabel = usage && (usage.promptTokens !== undefined || usage.completionTokens !== undefined || usage.totalTokens !== undefined)
    ? `${usage.promptTokens ?? 0} 入 / ${usage.completionTokens ?? 0} 出${usage.totalTokens !== undefined ? ` / 共 ${usage.totalTokens}` : ""}（${usage.usageSource === "estimated" ? "估算" : "内核实际"}）`
    : "—";
  const contextLabel = usage?.promptTokens !== undefined
    ? `${usage.promptTokens.toLocaleString()} tokens${usage.usageSource === "estimated" ? "（估算）" : "（本次输入）"}`
    : "内核未提供";

  return (
    <div
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 text-[12px] leading-5 text-muted-foreground ${className}`}
      data-testid="model-status-bar"
      data-phase={phase}
      role="status"
      aria-live="polite"
    >
      <span className="inline-flex items-center gap-1.5 font-medium text-foreground/85">
        <span className={`inline-block h-2 w-2 rounded-full ${sseConnected === false ? "bg-amber-500" : active ? "bg-primary animate-pulse" : "bg-emerald-500"}`} />
        {phaseLabel}
      </span>
      <span>内核：{kernelLabel}{status?.kernel?.mode ? ` · ${status.kernel.mode}` : ""}</span>
      <span>模型：{model || status?.model || "未选择"}</span>
      {showReasoningSelector && (
        canChooseReasoning ? (
          <label className="inline-flex items-center gap-1">
            思考强度
            <select
              data-testid="reasoning-effort-select"
              aria-label="思考强度"
              className="rounded border border-border/70 bg-background px-1.5 py-0.5 text-[12px] text-foreground"
              value={reasoningValue}
              onChange={(event) => setReasoningValue(event.target.value)}
            >
              {effectiveOptions.map((option) => (
                <option key={option} value={option}>{REASONING_EFFORT_LABELS[option]?.zh ?? option}</option>
              ))}
            </select>
            {reasoningLabel && (
              <span data-testid="reasoning-effort-state">{reasoningLabel}</span>
            )}
          </label>
        ) : (
          <span data-testid="reasoning-effort-state">思考强度：{reasoningLabel ?? "内核未提供"}</span>
        )
      )}
      <span>上下文：{contextLabel}</span>
      <span data-testid="token-usage">本次 Token：{tokensLabel}</span>
      <span data-testid="quota-status">
        账户额度：{status?.quota?.supported && status.quota.remaining !== undefined
          ? `${status.quota.remaining}${status.quota.unit ? ` ${status.quota.unit}` : ""}${status.quota.resetsAt ? `（重置 ${status.quota.resetsAt}）` : ""}`
          : (status?.quota?.reason ?? "内核未提供")}
      </span>
      <span>请求耗时：{elapsedMs !== null ? formatElapsed(elapsedMs) : "—"}</span>
      <span>首段响应：{firstTextMs !== null ? formatElapsed(firstTextMs) : "—"}</span>
      {usage?.truncated && <span className="text-amber-600 font-medium">输出达到上限，正文可能不完整</span>}
      {statusError && <span className="text-destructive">状态读取失败：{statusError}</span>}
      {phase === "error" && run?.detail && <span className="text-destructive max-w-full truncate" title={run.detail}>{run.detail}</span>}
    </div>
  );
}
