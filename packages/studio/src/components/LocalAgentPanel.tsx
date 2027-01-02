import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bot,
  Check,
  CheckCircle2,
  FolderOpen,
  Loader2,
  Minus,
  PlugZap,
  Power,
  RefreshCw,
} from "lucide-react";
import { fetchJson, invalidateApiPaths, postApi } from "../hooks/use-api";
import { tr } from "../lib/app-language";
import { useServiceStore } from "../store/service";
import { ModelStatusBar } from "./ModelStatusBar";

export const LOCAL_AGENT_SERVICE_ID = "local-agent";

export type LocalAgentMode = "cli" | "acp" | "app-server";

export interface LocalAgentKernelCapabilities {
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
  readonly supportsCancellation?: boolean;
  readonly supportsModelSelection?: boolean;
  readonly supportsContextWindow?: boolean;
  readonly supportsContextUsage?: boolean;
  readonly reasoningEffort?: { readonly supported: boolean; readonly options?: ReadonlyArray<string>; readonly note?: string };
  readonly usage?: string;
  readonly quota?: string;
}

export interface LocalAgentKernel {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly command?: string;
  readonly version?: string;
  readonly modes?: ReadonlyArray<string>;
  readonly supportsModel?: boolean;
  readonly models?: ReadonlyArray<string>;
  readonly reasoningOptions?: ReadonlyArray<string>;
  readonly reasoningDefault?: string;
  readonly note?: string;
  readonly recommended?: boolean;
  readonly recommendedMode?: string;
  readonly streaming?: string;
  readonly usage?: string;
  readonly quota?: string;
  readonly reasoningEffort?: { readonly supported: boolean; readonly options?: ReadonlyArray<string>; readonly note?: string };
  readonly capabilities?: LocalAgentKernelCapabilities;
}

export interface LocalAgentStatusInfo {
  readonly configured: boolean;
  readonly mode?: string;
  readonly activeMode?: string;
  readonly preset?: string;
  readonly label?: string;
  readonly command?: string;
  readonly version?: string;
  readonly model?: string;
  readonly available?: boolean;
  readonly capabilities?: LocalAgentKernelCapabilities;
}

export interface LocalAgentInfo {
  readonly service: string;
  readonly label: string;
  readonly active: boolean;
  readonly status: LocalAgentStatusInfo;
  readonly kernels: ReadonlyArray<LocalAgentKernel>;
}

export interface LocalAgentConfigureResult {
  readonly configured?: boolean;
  readonly activated?: boolean;
  readonly status?: LocalAgentStatusInfo;
  readonly error?: string;
}

export interface LocalAgentTestResult {
  readonly ok: boolean;
  readonly text?: string;
  readonly error?: string;
}

export type LocalAgentBusy = null | "refresh" | "activate" | "test" | "custom" | "mode" | `enable:${string}`;

export interface LocalAgentMessage {
  readonly kind: "ok" | "error" | "info";
  readonly text: string;
}

/** 按内核声明的 recommendedMode / modes 选择调用方式；缺省 cli。 */
export function resolveKernelMode(kernel: Pick<LocalAgentKernel, "modes" | "recommendedMode">): LocalAgentMode {
  const modes = kernel.modes ?? [];
  const recommended = kernel.recommendedMode;
  if (recommended === "cli" || recommended === "acp" || recommended === "app-server") {
    if (modes.length === 0 || modes.includes(recommended)) return recommended;
  }
  if (modes.includes("app-server")) return "app-server";
  if (modes.includes("cli")) return "cli";
  if (modes.includes("acp")) return "acp";
  return "cli";
}

/** PUT /local-agent：启用内置内核并设为当前默认模型（activate 默认 true）。 */
export function buildLocalAgentEnablePayload(kernel: LocalAgentKernel, model?: string, modeOverride?: LocalAgentMode) {
  const trimmed = model?.trim() ?? "";
  return {
    preset: kernel.id,
    mode: modeOverride ?? resolveKernelMode(kernel),
    activate: true as const,
    ...(trimmed ? { model: trimmed } : {}),
  };
}

/**
 * PUT /local-agent：custom 预设。不传 command 时，桌面端会弹出原生
 * “选择本机 Agent 内核”程序选择框；取消选择会返回 configured: false。
 */
export function buildCustomProgramPayload(mode: LocalAgentMode) {
  return {
    preset: "custom" as const,
    mode,
    args: [] as string[],
    activate: true as const,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface CapabilityBadge {
  readonly key: string;
  readonly label: string;
  readonly supported: boolean | null;
  readonly title?: string;
}

function buildCapabilityBadges(
  status: LocalAgentStatusInfo,
  activeKernel: LocalAgentKernel | undefined,
): CapabilityBadge[] {
  const caps = status.capabilities ?? activeKernel?.capabilities;
  const streamingRaw = caps?.streamingMode ?? caps?.streaming ?? activeKernel?.streaming;
  const usageRaw = caps?.usage ?? activeKernel?.usage;
  const quotaRaw = caps?.quota ?? activeKernel?.quota;
  const reasoningObj = caps?.reasoningEffort ?? activeKernel?.reasoningEffort;

  const streaming = typeof caps?.supportsStreaming === "boolean"
    ? caps.supportsStreaming
    : streamingRaw ? streamingRaw === "delta" || streamingRaw === "message" : null;
  const usage = typeof caps?.supportsUsage === "boolean"
    ? caps.supportsUsage
    : usageRaw ? usageRaw === "kernel" || usageRaw === "actual" : null;
  const quota = typeof caps?.supportsQuota === "boolean"
    ? caps.supportsQuota
    : quotaRaw ? quotaRaw === "kernel" : null;
  const reasoning = typeof caps?.supportsReasoningEffort === "boolean"
    ? caps.supportsReasoningEffort
    : reasoningObj !== undefined ? Boolean(reasoningObj.supported) : null;
  const sessionReuse = typeof caps?.supportsSessionReuse === "boolean"
    ? caps.supportsSessionReuse
    : caps?.sessionReuseMode ? caps.sessionReuseMode !== "none" : null;
  const cancel = typeof caps?.supportsCancellation === "boolean"
    ? caps.supportsCancellation
    : typeof caps?.supportsCancel === "boolean" ? caps.supportsCancel : null;
  const modelSel = typeof caps?.supportsModelSelection === "boolean"
    ? caps.supportsModelSelection
    : activeKernel?.supportsModel !== undefined ? activeKernel.supportsModel : null;
  const ctxWindow = typeof caps?.supportsContextUsage === "boolean"
    ? caps.supportsContextUsage
    : typeof caps?.supportsContextWindow === "boolean" ? caps.supportsContextWindow : null;

  return [
    { key: "streaming", label: tr("流式输出", "Streaming"), supported: streaming, title: streamingRaw },
    { key: "usage", label: tr("用量统计", "Usage"), supported: usage, title: usageRaw },
    { key: "quota", label: tr("实时额度", "Quota"), supported: quota, title: quotaRaw },
    { key: "reasoning", label: tr("思考强度", "Reasoning"), supported: reasoning, title: reasoningObj?.note },
    { key: "reuse", label: tr("连接复用", "Session reuse"), supported: sessionReuse, title: caps?.sessionReuseMode },
    { key: "cancel", label: tr("安全取消", "Cancel"), supported: cancel },
    { key: "model", label: tr("模型选择", "Model select"), supported: modelSel },
    { key: "context", label: tr("上下文窗口", "Context window"), supported: ctxWindow },
  ];
}

export interface LocalAgentPanelViewProps {
  readonly info: LocalAgentInfo;
  readonly variant?: "compact" | "detailed";
  readonly busy: LocalAgentBusy;
  readonly message: LocalAgentMessage | null;
  readonly customMode: LocalAgentMode;
  readonly selectedModels: Readonly<Record<string, string>>;
  readonly selectedModes?: Readonly<Record<string, LocalAgentMode>>;
  readonly onRefresh: () => void;
  readonly onActivate: () => void;
  readonly onTest: () => void;
  readonly onChooseCustom: () => void;
  readonly onEnableKernel: (kernel: LocalAgentKernel) => void;
  readonly onSwitchActiveMode?: (mode: LocalAgentMode) => void;
  readonly onCustomModeChange: (mode: LocalAgentMode) => void;
  readonly onModelChange: (kernelId: string, model: string) => void;
  readonly onModeChange?: (kernelId: string, mode: LocalAgentMode) => void;
  readonly statusSummarySlot?: React.ReactNode;
}

/** 纯展示层：不发起请求，便于用 renderToStaticMarkup 做组件测试。 */
export function LocalAgentPanelView({
  info,
  variant = "compact",
  busy,
  message,
  customMode,
  selectedModels,
  selectedModes = {},
  onRefresh,
  onActivate,
  onTest,
  onChooseCustom,
  onEnableKernel,
  onSwitchActiveMode,
  onCustomModeChange,
  onModelChange,
  onModeChange,
  statusSummarySlot,
}: LocalAgentPanelViewProps) {
  const { status, kernels, active } = info;
  const busyAny = busy !== null;
  const configuredAndAvailable = Boolean(status.configured && status.available !== false);
  const kernelList = kernels.filter((kernel) => kernel.id !== "custom");
  const availableKernels = kernelList.filter((kernel) => kernel.available);
  const unavailableKernels = kernelList.filter((kernel) => !kernel.available);
  const customKernel = kernels.find((kernel) => kernel.id === "custom");
  const activeKernel = kernelList.find((kernel) => kernel.id === status.preset);
  const currentMode = (status.activeMode ?? status.mode ?? "") as string;
  const activeModes = activeKernel?.modes ?? [];
  const capBadges = status.configured ? buildCapabilityBadges(status, activeKernel) : [];

  return (
    <section
      data-testid="local-agent-panel"
      className={`space-y-3 rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] ${variant === "detailed" ? "p-5" : "p-4"}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-foreground">
            <Bot size={16} className="shrink-0 text-ink-accent" aria-hidden="true" />
            <span>{tr("本机 Agent 内核", "Local agent kernel")}</span>
            <span className="rounded-[4px] bg-[var(--color-status-success-surface)] px-1.5 py-0.5 text-xs font-medium text-[var(--color-status-success-text)]">
              {tr("无需 API Key", "No API key")}
            </span>
            {active && (
              <span
                data-testid="local-agent-active-badge"
                className="rounded-[4px] bg-selected px-1.5 py-0.5 text-xs font-medium text-accent-foreground"
              >
                {tr("当前默认模型", "Current default")}
              </span>
            )}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!active && (
            <button
              type="button"
              data-testid="local-agent-activate"
              onClick={onActivate}
              disabled={busyAny || !configuredAndAvailable}
              className="yz-btn yz-btn-primary h-7 text-xs"
            >{busy === "activate" && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}{tr("设为默认模型", "Set as default")}</button>
          )}
          <button
            type="button"
            data-testid="local-agent-test"
            onClick={onTest}
            disabled={busyAny || !status.configured}
            className="yz-btn yz-btn-secondary h-7 text-xs"
          >
            {busy === "test" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <PlugZap size={13} aria-hidden="true" />}
            {tr("测试连接", "Test connection")}
          </button>
          <button
            type="button"
            data-testid="local-agent-refresh"
            onClick={onRefresh}
            disabled={busyAny}
            className="yz-btn yz-btn-outline h-7 text-xs"
          >
            <RefreshCw size={13} className={busy === "refresh" ? "animate-spin" : ""} aria-hidden="true" />
            {tr("重新检测", "Rescan")}
          </button>
        </div>
      </header>

      {/* Current active kernel summary bar */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-md border border-[var(--color-border-subtle)] bg-rail/60 px-3 py-2 text-xs text-muted-foreground">
        <span data-testid="local-agent-default-model" className="font-medium text-foreground">
          {active
            ? tr("当前默认模型：本机 Agent 内核（无需 API Key）", "Current default model: local agent kernel (no API key)")
            : tr("当前默认模型：未使用本机 Agent 内核", "Current default model: not using the local agent kernel")}
        </span>
        <span className="min-w-0 truncate" title={status.command || undefined}>
          {tr("当前内核", "Kernel")}：
          <span className="text-foreground">
            {status.configured
              ? `${status.label ?? status.preset ?? tr("未知内核", "Unknown kernel")}${currentMode ? ` · ${currentMode}` : ""}${status.version ? ` (${status.version})` : ""}`
              : tr("未配置", "Not configured")}
          </span>
        </span>
        <span className="min-w-0 truncate">
          {tr("当前模型", "Model")}：
          <span className="text-foreground">
            {status.configured
              ? (status.model?.trim() && status.model !== "auto" ? status.model : tr("自动（内核默认）", "Auto (kernel default)"))
              : "—"}
          </span>
        </span>
        {status.configured && activeModes.length > 1 && onSwitchActiveMode && (
          <label className="ml-auto inline-flex items-center gap-1.5">
            <span>{tr("模式", "Mode")}</span>
            <select
              data-testid="local-agent-active-mode"
              aria-label={tr("运行模式", "Run mode")}
              value={currentMode || resolveKernelMode(activeKernel!)}
              onChange={(event) => onSwitchActiveMode(event.target.value as LocalAgentMode)}
              disabled={busyAny}
              className="h-6 rounded border border-input bg-[var(--color-surface-raised)] px-1.5 text-xs text-foreground"
            >
              {activeModes.map((m) => (
                <option key={m} value={m}>{m}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {status.configured && status.available === false && (
        <div className="flex items-center gap-1.5 rounded-md border border-[var(--color-status-danger-surface)] bg-[var(--color-status-danger-surface)] px-3 py-2 text-xs text-danger-text" role="alert">
          <AlertCircle size={13} className="shrink-0" aria-hidden="true" />
          {tr("已配置的程序不存在或不可用，请重新启用一个内核。", "The configured program is missing or unavailable — enable a kernel again.")}
        </div>
      )}

      {message && (
        <div
          data-testid="local-agent-message"
          role={message.kind === "error" ? "alert" : "status"}
          className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs leading-5 ${
            message.kind === "error"
              ? "border-[var(--color-status-danger-surface)] bg-[var(--color-status-danger-surface)] text-danger-text"
              : message.kind === "ok"
                ? "border-[var(--color-status-success-surface)] bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)]"
                : "border-[var(--color-border-subtle)] bg-rail text-muted-foreground"
          }`}
        >
          {message.kind === "ok" && <CheckCircle2 size={13} className="mt-0.5 shrink-0" aria-hidden="true" />}
          {message.kind === "error" && <AlertCircle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />}
          <span className="min-w-0 break-words">{message.text}</span>
        </div>
      )}

      {/* Available kernels: clean one-row-per-kernel list */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="font-medium">{tr("可用内核", "Available kernels")} ({availableKernels.length})</span>
          <span>{tr("复用本机已登录账号，点击即可切换", "Reuse local signed-in accounts")}</span>
        </div>
        {kernelList.length === 0 ? (
          <div className="rounded-md border border-[var(--color-border-subtle)] bg-rail px-3 py-3 text-xs text-muted-foreground">
            {tr(
              "尚未检测到本机 Agent 内核。安装并登录 DSH、OpenCode、Codex、Antigravity、Claude Code 或 Gemini CLI 后点击“重新检测”。",
              "No local agent kernel detected yet. Install and sign in to DSH, OpenCode, Codex, Antigravity, Claude Code, or Gemini CLI, then choose Rescan.",
            )}
          </div>
        ) : availableKernels.length === 0 ? (
          <div className="rounded-md border border-[var(--color-border-subtle)] bg-rail px-3 py-2.5 text-xs text-muted-foreground">
            {tr("当前未检测到已安装的本机内核，可展开下方列表查看或选择自定义本机程序。", "No installed local kernel detected. Expand below or pick a custom executable.")}
          </div>
        ) : (
          <div className="divide-y divide-[var(--color-border-subtle)] rounded-md border border-[var(--color-border-subtle)]">
            {availableKernels.map((kernel) => {
              const current = Boolean(
                status.configured && status.preset === kernel.id && status.available !== false,
              );
              const enableBusy = busy === `enable:${kernel.id}`;
              const models = kernel.models ?? [];
              const modes = kernel.modes ?? [];
              const allowModelSelection = kernel.capabilities?.supportsModelSelection ?? (kernel.supportsModel !== false);
              const savedModel = current ? (status.model ?? "") : "";
              const selectedModel = selectedModels[kernel.id] ?? savedModel;
              const selectedMode = selectedModes[kernel.id] ?? (current && currentMode ? (currentMode as LocalAgentMode) : resolveKernelMode(kernel));
              const modelDirty = current && selectedModel !== savedModel;
              const modeDirty = current && currentMode !== "" && selectedMode !== currentMode;
              const isDirty = modelDirty || modeDirty;
              const modelInList = selectedModel === "" || models.includes(selectedModel);
              const hoverMeta = [
                kernel.note,
                modes.length > 0 ? `${tr("支持模式", "Modes")}：${modes.join(" / ")}` : "",
                kernel.command ?? "",
              ].filter(Boolean).join("\n");
              return (
                <div
                  key={kernel.id}
                  data-testid={`local-agent-kernel-${kernel.id}`}
                  className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 transition-colors ${current ? "bg-selected/35" : "hover:bg-rail/50"}`}
                >
                  <div className="min-w-0 flex-1" title={hoverMeta}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium text-foreground">{kernel.label}</span>
                      {kernel.version && (
                        <span className="font-mono text-xs text-muted-foreground">{kernel.version}</span>
                      )}
                      {kernel.recommended && (
                        <span className="rounded-[4px] bg-selected px-1.5 py-0.5 text-[11px] font-medium text-accent-foreground">
                          {tr("推荐", "Recommended")}
                        </span>
                      )}
                      {current && (
                        <span className="text-xs font-medium text-[var(--color-status-success-text)]">
                          {tr("使用中", "Active")}
                        </span>
                      )}
                    </div>
                    {kernel.note && (
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">{kernel.note}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {modes.length > 1 && onModeChange && (
                      <select
                        data-testid={`local-agent-mode-${kernel.id}`}
                        aria-label={tr(`${kernel.label} 运行模式`, `${kernel.label} mode`)}
                        value={selectedMode}
                        onChange={(event) => onModeChange(kernel.id, event.target.value as LocalAgentMode)}
                        disabled={busyAny}
                        className="h-7 rounded-md border border-input bg-[var(--color-surface-raised)] px-2 text-xs text-foreground disabled:opacity-50"
                      >
                        {modes.map((m) => (
                          <option key={m} value={m}>{m}</option>
                        ))}
                      </select>
                    )}
                    {allowModelSelection && (
                      models.length > 0 ? (
                        <select
                          data-testid={`local-agent-model-${kernel.id}`}
                          aria-label={tr(`${kernel.label} 模型`, `${kernel.label} model`)}
                          value={modelInList ? selectedModel : "__custom__"}
                          onChange={(event) => {
                            const v = event.target.value;
                            if (v !== "__custom__") onModelChange(kernel.id, v);
                          }}
                          disabled={busyAny}
                          className="h-7 max-w-[190px] rounded-md border border-input bg-[var(--color-surface-raised)] px-2 text-xs text-foreground disabled:opacity-50"
                        >
                          <option value="">{tr("自动（内核默认）", "Auto (kernel default)")}</option>
                          {models.map((model) => (
                            <option key={model} value={model}>{model}</option>
                          ))}
                          {!modelInList && <option value="__custom__">{selectedModel}</option>}
                        </select>
                      ) : (
                        <input
                          type="text"
                          data-testid={`local-agent-model-${kernel.id}`}
                          aria-label={tr(`${kernel.label} 自定义模型名`, `${kernel.label} custom model`)}
                          value={selectedModel}
                          onChange={(event) => onModelChange(kernel.id, event.target.value)}
                          placeholder={tr("默认模型（可填 ID）", "Default (or model ID)")}
                          disabled={busyAny}
                          className="h-7 w-[150px] rounded-md border border-input bg-[var(--color-surface-raised)] px-2 text-xs text-foreground placeholder:text-muted-foreground disabled:opacity-50"
                        />
                      )
                    )}
                    <button
                      type="button"
                      data-testid={`local-agent-enable-${kernel.id}`}
                      onClick={() => onEnableKernel(kernel)}
                      disabled={busyAny || (current && !isDirty)}
                      className={`yz-btn h-7 text-xs ${current && !isDirty ? "yz-btn-outline" : "yz-btn-primary"}`}
                    >{enableBusy ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <Power size={12} aria-hidden="true" />}{current
                      ? (isDirty ? tr("应用变更", "Apply") : tr("已启用", "Enabled"))
                      : tr("启用", "Enable")}</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Unavailable kernels collapsed by default */}
      {unavailableKernels.length > 0 && (
        <details className="rounded-md border border-[var(--color-border-subtle)] bg-rail/40 px-3 py-2">
          <summary className="cursor-pointer list-none text-xs font-medium text-muted-foreground select-none hover:text-foreground">
            {tr(`未检测到的内核 (${unavailableKernels.length})`, `Not detected (${unavailableKernels.length})`)}
          </summary>
          <div className="mt-2 divide-y divide-[var(--color-border-subtle)] border-t border-[var(--color-border-subtle)]">
            {unavailableKernels.map((kernel) => (
              <div
                key={kernel.id}
                data-testid={`local-agent-kernel-${kernel.id}`}
                className="flex items-center justify-between gap-2 py-1.5 text-xs text-muted-foreground"
              >
                <span className="font-medium text-foreground/80">{kernel.label}</span>
                <span>{tr("未检测到", "Not found")}</span>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Advanced: capabilities, custom local executable, status bar & privacy notes */}
      <details open={variant === "detailed"} className="rounded-md border border-[var(--color-border-subtle)] bg-rail/40 px-3 py-2">
        <summary className="cursor-pointer list-none text-xs font-medium text-muted-foreground select-none hover:text-foreground">
          {tr("高级设置、能力详情与隐私说明", "Advanced, capabilities & notes")}
        </summary>
        <div className="mt-2.5 space-y-3 border-t border-[var(--color-border-subtle)] pt-2.5">
          {status.command && (
            <div className="break-anywhere font-mono text-xs text-muted-foreground">
              {tr("程序路径", "Executable")}：{status.command}
            </div>
          )}

          {capBadges.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1" data-testid="local-agent-capabilities">
              {capBadges.map((badge) => (
                <span
                  key={badge.key}
                  title={badge.title ?? (badge.supported === true ? "支持" : badge.supported === false ? "不支持" : "未知")}
                  className={`inline-flex items-center gap-1 text-xs ${badge.supported === true ? "text-foreground" : "text-muted-foreground"}`}
                >
                  {badge.supported === true
                    ? <Check size={11} className="shrink-0 text-[var(--color-status-success-text)]" aria-hidden="true" />
                    : <Minus size={11} className="shrink-0 text-muted-foreground/70" aria-hidden="true" />}
                  <span>{badge.label}</span>
                </span>
              ))}
            </div>
          )}

          {statusSummarySlot}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className="shrink-0">{tr("自定义模式：", "Custom mode:")}</span>
              <select
                data-testid="local-agent-custom-mode"
                aria-label={tr("自定义程序调用方式", "Custom program mode")}
                value={customMode}
                onChange={(event) => onCustomModeChange(event.target.value === "acp" ? "acp" : "cli")}
                disabled={busyAny}
                className="h-7 rounded-md border border-input bg-[var(--color-surface-raised)] px-2 text-xs text-foreground"
              >
                <option value="cli">{tr("命令行 (cli)", "CLI")}</option>
                <option value="acp">ACP</option>
              </select>
            </label>
            <button
              type="button"
              data-testid="local-agent-custom"
              onClick={onChooseCustom}
              disabled={busyAny}
              className="yz-btn yz-btn-outline h-7 text-xs"
            >
              {busy === "custom" ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <FolderOpen size={13} aria-hidden="true" />}
              {tr("选择本机程序...", "Choose local program...")}
            </button>
            {customKernel && (
              <span className="text-xs text-muted-foreground">
                {customKernel.note ?? tr("支持任意命令行或 ACP 本机程序。", "Any CLI or ACP local program is supported.")}
              </span>
            )}
          </div>

          <ul className="list-disc space-y-1 border-t border-[var(--color-border-subtle)] pt-2 pl-4 text-xs leading-5 text-muted-foreground">
            <li>{tr("使用本机已登录的内核账号，无需在砚舟中填写 API Key。", "Uses the kernel account already signed in on this computer — no API key is stored in Yanzhou.")}</li>
            <li>{tr("内核的登录凭据保留在本机，不会离开本机或上传到砚舟。", "The kernel's sign-in credentials stay on this computer and are never uploaded to Yanzhou.")}</li>
            <li>{tr("你的创作文本会发送给该内核所调用的模型提供方处理。", "Your writing is sent to the model provider that the kernel calls.")}</li>
            <li>{tr("费用与额度以该内核及其模型提供方为准。", "Charges and quotas are governed by the kernel and its model provider.")}</li>
            <li>{tr("本机 Agent 内核仅在 Windows 桌面版可用。", "Local agent kernels are available in the Windows desktop edition only.")}</li>
          </ul>
        </div>
      </details>
    </section>
  );
}

/** Web/非桌面版直接打开 #/services/local-agent 时的温和提示。 */
export function LocalAgentUnavailableNotice() {
  return (
    <section
      data-testid="local-agent-unavailable"
      className="rounded-lg border border-[var(--color-border-subtle)] bg-rail p-4 text-xs leading-5 text-muted-foreground"
    >
      {tr(
        "本机 Agent 内核仅在 Windows 桌面版可用。请使用砚舟小说工作台桌面版，在“模型配置”中启用本机内核。",
        "Local agent kernels are available in the Windows desktop edition only. Use the Yanzhou desktop app and enable a local kernel under Model Config.",
      )}
    </section>
  );
}

export interface LocalAgentPanelProps {
  readonly variant?: "compact" | "detailed";
  /** 默认 true：GET /local-agent 失败时静默隐藏（Web 版/非桌面）。 */
  readonly hideWhenUnavailable?: boolean;
  readonly onChanged?: () => void;
}

type PanelState =
  | { readonly kind: "loading" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "ready"; readonly info: LocalAgentInfo };

export function LocalAgentPanel({
  variant = "compact",
  hideWhenUnavailable = true,
  onChanged,
}: LocalAgentPanelProps) {
  const [state, setState] = useState<PanelState>({ kind: "loading" });
  const [busy, setBusy] = useState<LocalAgentBusy>(null);
  const [message, setMessage] = useState<LocalAgentMessage | null>(null);
  const [customMode, setCustomMode] = useState<LocalAgentMode>("cli");
  const [selectedModels, setSelectedModels] = useState<Record<string, string>>({});
  const [selectedModes, setSelectedModes] = useState<Record<string, LocalAgentMode>>({});
  const aliveRef = useRef(true);

  const load = useCallback(async (showError: boolean) => {
    try {
      const next = await fetchJson<LocalAgentInfo>("/local-agent");
      if (!aliveRef.current) return;
      setState({ kind: "ready", info: next });
    } catch (error) {
      if (!aliveRef.current) return;
      // 首次加载失败（Web 版/非桌面）：静默隐藏，不显示错误；已展示过面板时保留旧数据。
      setState((prev) => (prev.kind === "ready" ? prev : { kind: "unavailable" }));
      if (showError) setMessage({ kind: "error", text: errorMessage(error) });
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void load(false);
    return () => {
      aliveRef.current = false;
    };
  }, [load]);

  const notifyChanged = () => {
    invalidateApiPaths([
      "/api/v1/project",
      "/api/v1/project/default-model",
      "/api/v1/services",
      "/api/v1/services/config",
      "/api/v1/services/models",
      "/api/v1/services/models/custom",
      "/api/v1/local-agent",
      "/api/v1/model-status",
    ]);
    // 同步刷新全局模型服务 store，确保常驻保活的 ChatPage 立刻感知新启用的本机内核与模型列表。
    const svc = useServiceStore.getState();
    void svc.refreshServices();
    void svc.fetchBankModels();
    void svc.fetchCustomModels();
    onChanged?.();
  };

  const refresh = async () => {
    setBusy("refresh");
    setMessage(null);
    try {
      await load(true);
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const enableKernel = async (kernel: LocalAgentKernel) => {
    setBusy(`enable:${kernel.id}`);
    setMessage(null);
    try {
      const modeOverride = selectedModes[kernel.id];
      const result = await fetchJson<LocalAgentConfigureResult>("/local-agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildLocalAgentEnablePayload(kernel, selectedModels[kernel.id], modeOverride)),
      });
      if (!aliveRef.current) return;
      if (result.configured === false) {
        setMessage({
          kind: "info",
          text: tr("未启用该内核（可能取消了选择）。", "The kernel was not enabled (the selection may have been cancelled)."),
        });
      } else {
        setMessage({
          kind: "ok",
          text: tr(`已启用 ${kernel.label}，并设为当前默认模型。`, `Enabled ${kernel.label} and set it as the current default model.`),
        });
        notifyChanged();
      }
      await load(false);
    } catch (error) {
      if (aliveRef.current) setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const switchActiveMode = async (mode: LocalAgentMode) => {
    if (state.kind !== "ready" || !state.info.status.preset) return;
    const preset = state.info.status.preset;
    const kernel = state.info.kernels.find((item) => item.id === preset);
    if (!kernel) return;
    setBusy("mode");
    setMessage(null);
    try {
      await fetchJson<LocalAgentConfigureResult>("/local-agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildLocalAgentEnablePayload(kernel, state.info.status.model, mode)),
      });
      if (!aliveRef.current) return;
      setSelectedModes((prev) => ({ ...prev, [preset]: mode }));
      setMessage({
        kind: "ok",
        text: tr(`运行模式已切换为 ${mode}。`, `Run mode switched to ${mode}.`),
      });
      notifyChanged();
      await load(false);
    } catch (error) {
      if (aliveRef.current) setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const activate = async () => {
    setBusy("activate");
    setMessage(null);
    try {
      await postApi<{ readonly ok: boolean; readonly status?: LocalAgentStatusInfo }>("/local-agent/activate", {});
      if (!aliveRef.current) return;
      setMessage({
        kind: "ok",
        text: tr("已将本机 Agent 内核设为当前默认模型。", "The local agent kernel is now the current default model."),
      });
      notifyChanged();
      await load(false);
    } catch (error) {
      if (aliveRef.current) setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const testConnection = async () => {
    setBusy("test");
    setMessage(null);
    try {
      // 非破坏性测试：不修改当前默认模型或配置状态，也不触发全局状态失效。
      const result = await fetchJson<LocalAgentTestResult>("/local-agent/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!aliveRef.current) return;
      if (result.ok) {
        const text = result.text?.trim();
        setMessage({
          kind: "ok",
          text: text
            ? tr(`连接成功：${text}`, `Connection OK: ${text}`)
            : tr("连接成功。", "Connection OK."),
        });
      } else {
        setMessage({ kind: "error", text: result.error ?? tr("测试失败。", "Test failed.") });
      }
    } catch (error) {
      if (aliveRef.current) setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  const chooseCustomProgram = async () => {
    setBusy("custom");
    setMessage(null);
    try {
      const result = await fetchJson<LocalAgentConfigureResult>("/local-agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildCustomProgramPayload(customMode)),
      });
      if (!aliveRef.current) return;
      if (result.configured === false) {
        setMessage({
          kind: "info",
          text: tr("未选择本机程序。", "No local program was selected."),
        });
      } else {
        setMessage({
          kind: "ok",
          text: tr("已启用自定义程序，并设为当前默认模型。", "Enabled the custom program and set it as the current default model."),
        });
        notifyChanged();
      }
      await load(false);
    } catch (error) {
      if (aliveRef.current) setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      if (aliveRef.current) setBusy(null);
    }
  };

  if (state.kind === "loading") return null;
  if (state.kind === "unavailable") {
    return hideWhenUnavailable ? null : <LocalAgentUnavailableNotice />;
  }

  return (
    <LocalAgentPanelView
      info={state.info}
      variant={variant}
      busy={busy}
      message={message}
      customMode={customMode}
      selectedModels={selectedModels}
      selectedModes={selectedModes}
      onRefresh={() => void refresh()}
      onActivate={() => void activate()}
      onTest={() => void testConnection()}
      onChooseCustom={() => void chooseCustomProgram()}
      onEnableKernel={(kernel) => void enableKernel(kernel)}
      onSwitchActiveMode={(mode) => void switchActiveMode(mode)}
      onCustomModeChange={setCustomMode}
      onModelChange={(kernelId, model) =>
        setSelectedModels((prev) => ({ ...prev, [kernelId]: model }))
      }
      onModeChange={(kernelId, mode) =>
        setSelectedModes((prev) => ({ ...prev, [kernelId]: mode }))
      }
      statusSummarySlot={
        state.info.active ? (
          <ModelStatusBar
            service={LOCAL_AGENT_SERVICE_ID}
            model={state.info.status.model || null}
            showReasoningSelector={false}
            compact
            className="mt-1"
          />
        ) : null
      }
    />
  );
}
