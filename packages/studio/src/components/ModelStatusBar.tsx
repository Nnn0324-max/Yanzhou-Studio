import { useEffect, useMemo, useState } from "react";
import { useApi } from "../hooks/use-api";
import { useRunStatusStore, RUN_PHASE_LABEL, type RunPhaseKey, type RunQuotaSnapshot } from "../store/run-status";
import { useReasoningEffortStore, REASONING_EFFORT_LABELS } from "../hooks/use-reasoning-effort";

export interface ModelStatusCapabilities {
  readonly streaming?: string;
  readonly streamingMode?: string;
  readonly sessionReuseMode?: string;
  readonly source?: string;
  readonly supportsStreaming?: boolean;
  readonly supportsUsage?: boolean;
  readonly supportsQuota?: boolean;
  readonly supportsReasoningEffort?: boolean;
  readonly supportsSessionReuse?: boolean;
  readonly supportsCancel?: boolean;
  readonly supportsModelSelection?: boolean;
  readonly supportsContextWindow?: boolean;
  readonly contextWindow?: number;
  readonly reasoningEffort?: { readonly supported: boolean; readonly options?: ReadonlyArray<string>; readonly default?: string; readonly note?: string };
  readonly usage?: string;
  readonly quota?: string;
}

export interface ModelStatusPayload {
  readonly service: string;
  readonly model: string;
  readonly isLocalAgent: boolean;
  readonly activeMode?: string;
  readonly version?: string;
  readonly kernel: {
    readonly id?: string;
    readonly label?: string;
    readonly mode?: string;
    readonly available?: boolean;
    readonly configured?: boolean;
    readonly model?: string;
    readonly version?: string;
  } | null;
  readonly capabilities: ModelStatusCapabilities;
  readonly reasoningOptions?: ReadonlyArray<string>;
  readonly reasoningDefault?: string;
  readonly models?: ReadonlyArray<string | { readonly id: string; readonly name?: string; readonly displayName?: string }>;
  readonly contextWindow?: number;
  readonly quota?: RunQuotaSnapshot;
  readonly lastTiming?: {
    readonly startedAt?: number;
    readonly firstEventAt?: number;
    readonly firstTextAt?: number;
    readonly completedAt?: number;
    readonly durationMs?: number;
  };
  readonly checkedAt: number;
}

export function formatElapsed(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const seconds = Math.floor(safe / 1000);
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0
    ? `${minutes}m ${String(rest).padStart(2, "0")}s`
    : `${rest}.${Math.floor((safe % 1000) / 100)}s`;
}

export function formatKernelDisplay(
  kernelId?: string | null,
  kernelLabel?: string | null,
  mode?: string | null,
  service?: string | null,
): string {
  const rawLabel = kernelLabel?.trim();
  const id = kernelId?.trim().toLowerCase();
  const modeText = mode?.trim();
  let name = rawLabel || "";
  if (!name || name === "local-agent") {
    if (id === "codex") name = "Codex";
    else if (id === "dsh") name = "DeepSeek Harness (DSH)";
    else if (id === "opencode") name = "OpenCode";
    else if (id === "antigravity") name = "Antigravity";
    else if (id === "claude") name = "Claude Code";
    else if (id === "gemini") name = "Gemini CLI";
    else if (id === "custom") name = "自定义本机内核";
    else if (service && service !== "local-agent") name = service;
    else name = "本机 Agent 内核";
  }
  return modeText ? `${name} · ${modeText}` : name;
}

function formatWindowLabel(minutes?: number): string {
  if (!minutes || !Number.isFinite(minutes)) return "";
  if (minutes >= 1440 && minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function formatQuotaWindow(
  win: { readonly usedPercent?: number; readonly remainingPercent?: number; readonly windowMinutes?: number; readonly resetsAt?: string | number } | undefined,
  fallbackLabel: string,
): { text: string; resetTip?: string } | null {
  if (!win) return null;
  const used = typeof win.usedPercent === "number"
    ? Math.round(win.usedPercent)
    : typeof win.remainingPercent === "number"
      ? Math.max(0, Math.min(100, Math.round(100 - win.remainingPercent)))
      : null;
  if (used === null) return null;
  const label = formatWindowLabel(win.windowMinutes) || fallbackLabel;
  let resetTip: string | undefined;
  if (win.resetsAt !== undefined && win.resetsAt !== null && win.resetsAt !== "") {
    const dt = typeof win.resetsAt === "number"
      ? new Date(win.resetsAt < 1e12 ? win.resetsAt * 1000 : win.resetsAt)
      : new Date(win.resetsAt);
    resetTip = Number.isNaN(dt.getTime()) ? String(win.resetsAt) : dt.toLocaleString();
  }
  return { text: `${label} 已用 ${used}%`, resetTip };
}

function formatQuotaSummary(quota?: RunQuotaSnapshot | null): { text: string; tooltip?: string; plan?: string } {
  if (!quota || !quota.supported) {
    return { text: quota?.reason?.trim() || "内核未提供" };
  }
  if (quota.primary || quota.secondary) {
    const p = formatQuotaWindow(quota.primary, "主窗口");
    const s = formatQuotaWindow(quota.secondary, "次窗口");
    const parts = [p?.text, s?.text].filter(Boolean) as string[];
    const tips = [
      p?.resetTip ? `${formatWindowLabel(quota.primary?.windowMinutes) || "主窗口"} 重置：${p.resetTip}` : "",
      s?.resetTip ? `${formatWindowLabel(quota.secondary?.windowMinutes) || "次窗口"} 重置：${s.resetTip}` : "",
    ].filter(Boolean);
    if (Array.isArray(quota.pools) && quota.pools.length > 1) {
      const poolLines = quota.pools.map((pool) => {
        const pp = formatQuotaWindow(pool.primary ?? undefined, "5h");
        const ps = formatQuotaWindow(pool.secondary ?? undefined, "7d");
        const segs = [pp?.text, ps?.text].filter(Boolean).join(" / ");
        return segs ? `${pool.name}：${segs}` : "";
      }).filter(Boolean);
      if (poolLines.length > 0) {
        tips.push(...poolLines);
      }
    }
    if (parts.length > 0) {
      return {
        text: parts.join(" · "),
        ...(tips.length > 0 ? { tooltip: tips.join(" | ") } : {}),
        ...(quota.plan ? { plan: quota.plan } : {}),
      };
    }
  }
  if (quota.remaining !== undefined) {
    return {
      text: `${quota.remaining}${quota.unit ? ` ${quota.unit}` : ""}${quota.resetsAt ? `（重置 ${quota.resetsAt}）` : ""}`,
      ...(quota.plan ? { plan: quota.plan } : {}),
    };
  }
  return { text: quota.reason?.trim() || "内核未提供" };
}

function formatEffortLabel(value: string, defaultHint?: string): string {
  if (value === "auto") {
    return defaultHint && defaultHint !== "auto"
      ? `自动（内核默认：${REASONING_EFFORT_LABELS[defaultHint]?.zh ?? defaultHint}）`
      : "自动（内核默认）";
  }
  return REASONING_EFFORT_LABELS[value]?.zh ?? value;
}

const TERMINAL_PHASES = new Set<RunPhaseKey>(["idle", "completed", "cancelled", "error"]);

export function ModelStatusBar({
  sessionId,
  service,
  model,
  sseConnected,
  showReasoningSelector = true,
  compact = false,
  className = "",
}: {
  readonly sessionId?: string | null;
  readonly service: string | null;
  readonly model: string | null;
  readonly sseConnected?: boolean;
  readonly showReasoningSelector?: boolean;
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const run = useRunStatusStore((state) => (sessionId ? state.runs[sessionId] : undefined));
  const reasoningValue = useReasoningEffortStore((state) => state.value);
  const setReasoningValue = useReasoningEffortStore((state) => state.setValue);
  const query = new URLSearchParams();
  if (service) query.set("service", service);
  if (model && model !== "auto") query.set("model", model);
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
    ? Math.max(0, (run.meta?.completedAt ?? (active ? now : run.updatedAt)) - run.startedAt)
    : (status?.lastTiming?.durationMs !== undefined ? Math.max(0, status.lastTiming.durationMs) : null);
  const firstTextMs = run?.meta?.firstTextAt
    ? Math.max(0, run.meta.firstTextAt - run.startedAt)
    : (status?.lastTiming?.firstTextAt !== undefined && status?.lastTiming?.startedAt !== undefined
      ? Math.max(0, status.lastTiming.firstTextAt - status.lastTiming.startedAt)
      : null);
  const usage = run?.meta;

  const discoveredOptions = useMemo(() => {
    const raw = status?.reasoningOptions ?? status?.capabilities?.reasoningEffort?.options ?? [];
    return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  }, [status?.reasoningOptions, status?.capabilities?.reasoningEffort?.options]);

  const reasoningDefault = status?.reasoningDefault ?? status?.capabilities?.reasoningEffort?.default;
  const reasoningCap = status?.capabilities?.reasoningEffort;
  const staticReasoningSupported = Boolean(
    status?.capabilities?.supportsReasoningEffort
    || reasoningCap?.supported
    || discoveredOptions.length > 0,
  );
  const effectiveRawOptions = useMemo(() => {
    const merged = usage?.reasoningSupported && usage.reasoningOptions?.length
      ? usage.reasoningOptions
      : discoveredOptions;
    const unique: string[] = [];
    for (const value of ["auto", ...merged]) {
      if (!unique.includes(value)) unique.push(value);
    }
    return unique;
  }, [discoveredOptions, usage?.reasoningOptions, usage?.reasoningSupported]);

  const canChooseReasoning = staticReasoningSupported
    || Boolean(usage?.reasoningSupported && usage.reasoningOptions?.length);

  // 切换模型或内核后，若本地记住的档位已不在新内核支持的列表中，自动回退为 auto。
  useEffect(() => {
    if (!status) return;
    if (reasoningValue === "auto") return;
    if (effectiveRawOptions.length > 1 && !effectiveRawOptions.includes(reasoningValue)) {
      setReasoningValue("auto");
    }
  }, [status, effectiveRawOptions, reasoningValue, setReasoningValue]);

  const reasoningStateText = usage?.reasoningError
    ? `思考强度未生效：${usage.reasoningError}`
    : usage?.reasoningRequested
      ? (usage.reasoningApplied
          ? `已生效：${REASONING_EFFORT_LABELS[usage.reasoningApplied]?.zh ?? usage.reasoningApplied}`
          : usage.reasoningSupported === false ? "内核不支持该档位" : "内核未确认")
      : (canChooseReasoning ? null : "内核未提供");

  const effectiveMode = status?.activeMode ?? status?.kernel?.mode;
  const kernelLabel = status?.isLocalAgent
    ? formatKernelDisplay(status.kernel?.id, status.kernel?.label, effectiveMode, service)
    : (service ? service : "未配置");
  const rawModel = model || status?.model || status?.kernel?.model || "";
  const modelLabel = !rawModel || rawModel === "auto" ? "自动（内核默认）" : rawModel;

  const contextWindow = usage?.contextWindow ?? status?.contextWindow ?? status?.capabilities?.contextWindow;
  const inputTokensLabel = usage?.promptTokens !== undefined
    ? contextWindow
      ? `${usage.promptTokens.toLocaleString()} / ${contextWindow.toLocaleString()}${usage.usageSource === "estimated" ? "（估算）" : ""}`
      : `${usage.promptTokens.toLocaleString()} tokens${usage.usageSource === "estimated" ? "（估算）" : ""}`
    : contextWindow
      ? `窗口 ${contextWindow.toLocaleString()}`
      : "内核未提供";

  const tokensLabel = usage && (usage.promptTokens !== undefined || usage.completionTokens !== undefined || usage.totalTokens !== undefined)
    ? `${usage.promptTokens ?? 0} 入 / ${usage.completionTokens ?? 0} 出${usage.totalTokens !== undefined ? ` / 共 ${usage.totalTokens}` : ""}（${usage.usageSource === "estimated" ? "估算" : "内核实际"}）`
    : "—";

  const quotaInfo = formatQuotaSummary(usage?.quota ?? status?.quota);
  const [showMetrics, setShowMetrics] = useState(false);

  const hasRunMetrics = Boolean(
    usage?.promptTokens !== undefined
    || usage?.completionTokens !== undefined
    || usage?.totalTokens !== undefined
    || elapsedMs !== null
    || firstTextMs !== null,
  );

  const phaseTone = phase === "error"
    ? "text-danger-text"
    : active || sseConnected === false
      ? "text-ink-accent"
      : "text-[var(--color-status-success-text)]";

  return (
    <div
      className={`flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] leading-5 text-muted-foreground ${className}`}
      data-testid="model-status-bar"
      data-phase={phase}
      aria-label={`模型运行状态：${phaseLabel}`}
    >
      <span aria-live="polite" className={`inline-flex shrink-0 items-center whitespace-nowrap font-medium ${phaseTone}`}>
        {phaseLabel}
      </span>
      <span className="min-w-0 truncate max-w-[220px]" title={`内核：${kernelLabel}`}>
        内核：{kernelLabel}
      </span>
      <span className="min-w-0 truncate max-w-[200px]" title={`模型：${modelLabel}`}>
        模型：{modelLabel}
      </span>
      {showReasoningSelector && !compact && canChooseReasoning && (
        <label className="inline-flex min-w-0 items-center gap-1">
          <span className="shrink-0">思考</span>
          <select
            data-testid="reasoning-effort-select"
            aria-label="思考强度"
            className="max-w-[150px] h-5 rounded border border-input bg-[var(--color-surface-raised)] px-1 text-[11px] text-foreground"
            value={effectiveRawOptions.includes(reasoningValue) ? reasoningValue : "auto"}
            onChange={(event) => setReasoningValue(event.target.value)}
          >
            {effectiveRawOptions.map((option) => (
              <option key={option} value={option}>{formatEffortLabel(option, reasoningDefault)}</option>
            ))}
          </select>
          {reasoningStateText && (
            <span
              data-testid="reasoning-effort-state"
              className={usage?.reasoningError ? "text-[var(--color-status-warning-text)]" : ""}
            >
              {reasoningStateText}
            </span>
          )}
        </label>
      )}
      <span
        data-testid="quota-status"
        className="inline-flex min-w-0 items-center gap-1 truncate"
        title={quotaInfo.tooltip ?? quotaInfo.text}
      >
        <span className="truncate">账户额度：{quotaInfo.text}</span>
        {quotaInfo.plan && (
          <span className="shrink-0 rounded-[3px] bg-selected px-1 py-px text-[11px] font-medium text-ink-accent">
            {quotaInfo.plan}
          </span>
        )}
      </span>
      {!compact && hasRunMetrics && (
        <button
          type="button"
          onClick={() => setShowMetrics((v) => !v)}
          aria-expanded={showMetrics}
          className="ml-auto shrink-0 rounded px-1 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          {showMetrics ? "收起详情" : (elapsedMs !== null ? `${formatElapsed(elapsedMs)} · 详情` : "用量详情")}
        </button>
      )}
      {!compact && showMetrics && (
        <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-[var(--color-border-subtle)] pt-1 text-[11px] text-muted-foreground">
          {!canChooseReasoning && (
            <span data-testid="reasoning-effort-state">思考强度：{reasoningStateText ?? "内核未提供"}</span>
          )}
          <span className="shrink-0 whitespace-nowrap tabular-nums">本次输入：{inputTokensLabel}</span>
          <span data-testid="token-usage" className="min-w-0 truncate tabular-nums">本次 Token：{tokensLabel}</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">请求耗时：{elapsedMs !== null ? formatElapsed(elapsedMs) : "—"}</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">首段响应：{firstTextMs !== null ? formatElapsed(firstTextMs) : "—"}</span>
        </div>
      )}
      {usage?.truncated && <span className="shrink-0 font-medium text-[var(--color-status-warning-text)]">输出达到上限，正文可能不完整</span>}
      {statusError && <span className="min-w-0 max-w-full break-all text-danger-text" title={statusError}>状态读取失败：{statusError}</span>}
      {phase === "error" && run?.detail && <span className="min-w-0 max-w-full truncate text-danger-text" title={run.detail}>{run.detail}</span>}
    </div>
  );
}
