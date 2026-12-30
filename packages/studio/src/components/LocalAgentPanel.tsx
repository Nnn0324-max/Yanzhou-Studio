import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  FolderOpen,
  Loader2,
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
  const customKernel = kernels.find((kernel) => kernel.id === "custom");
  const activeKernel = kernelList.find((kernel) => kernel.id === status.preset);
  const currentMode = (status.activeMode ?? status.mode ?? "") as string;
  const activeModes = activeKernel?.modes ?? [];
  const capBadges = status.configured ? buildCapabilityBadges(status, activeKernel) : [];

  return (
    <section
      data-testid="local-agent-panel"
      className={`rounded-xl border border-primary/25 bg-primary/[0.02] space-y-4 ${variant === "detailed" ? "p-6" : "p-5"}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
            <Bot size={16} className="text-primary shrink-0" />
            <span>{tr("本机 Agent 内核", "Local agent kernel")}</span>
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
              {tr("无需 API Key", "No API key")}
            </span>
            {active && (
              <span
                data-testid="local-agent-active-badge"
                className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary"
              >
                {tr("当前默认模型", "Current default")}
              </span>
            )}
          </h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground/80">
            {tr(
              "复用本机已安装并登录的 Agent 内核作为模型服务，一键启用，无需在砚舟中填写 API Key。",
              "Reuse an installed, signed-in local agent kernel as a model service — enable it in one click without an API key in Yanzhou.",
            )}
          </p>
        </div>
        <button
          type="button"
          data-testid="local-agent-refresh"
          onClick={onRefresh}
          disabled={busyAny}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary/50 hover:text-foreground disabled:opacity-50"
        >
          <RefreshCw size={12} className={busy === "refresh" ? "animate-spin" : ""} />
          {tr("重新检测", "Rescan")}
        </button>
      </header>

      {/* Current default model + current kernel status */}
      <div className="rounded-lg border border-border/40 bg-background/60 px-3.5 py-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span data-testid="local-agent-default-model" className="text-xs font-medium text-foreground">
            {active
              ? tr(
                  "当前默认模型：本机 Agent 内核（无需 API Key）",
                  "Current default model: local agent kernel (no API key)",
                )
              : tr(
                  "当前默认模型：未使用本机 Agent 内核",
                  "Current default model: not using the local agent kernel",
                )}
          </span>
          {!active && (
            <button
              type="button"
              data-testid="local-agent-activate"
              onClick={onActivate}
              disabled={busyAny || !configuredAndAvailable}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
            >
              {busy === "activate" && <Loader2 size={12} className="animate-spin" />}
              {tr("设为默认模型", "Set as default")}
            </button>
          )}
        </div>
        <div className="grid gap-1.5 text-[11px] leading-5 text-muted-foreground sm:grid-cols-2">
          <div>
            {tr("当前内核", "Kernel")}：
            <span className="text-foreground">
              {status.configured
                ? `${status.label ?? status.preset ?? tr("未知内核", "Unknown kernel")}${currentMode ? ` · ${currentMode}` : ""}${status.version ? ` (${status.version})` : ""}`
                : tr("未配置", "Not configured")}
            </span>
          </div>
          <div>
            {tr("当前模型", "Model")}：
            <span className="text-foreground">
              {status.configured
                ? (status.model?.trim() && status.model !== "auto" ? status.model : tr("自动（内核默认）", "Auto (kernel default)"))
                : "—"}
            </span>
          </div>
          {status.configured && activeModes.length > 1 && onSwitchActiveMode && (
            <div className="flex flex-wrap items-center gap-1.5 sm:col-span-2">
              <span>{tr("运行模式", "Run mode")}：</span>
              <select
                data-testid="local-agent-active-mode"
                aria-label={tr("运行模式", "Run mode")}
                value={currentMode || resolveKernelMode(activeKernel!)}
                onChange={(event) => onSwitchActiveMode(event.target.value as LocalAgentMode)}
                disabled={busyAny}
                className="rounded-md border border-border/60 bg-background px-2 py-1 text-[11px] text-foreground disabled:opacity-50"
              >
                {activeModes.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </div>
          )}
          {status.command && (
            <div className="break-all font-mono text-muted-foreground/70 sm:col-span-2">{status.command}</div>
          )}
          {status.configured && status.available === false && (
            <div className="flex items-center gap-1 text-destructive sm:col-span-2">
              <AlertCircle size={12} className="shrink-0" />
              {tr(
                "已配置的程序不存在或不可用，请重新启用一个内核。",
                "The configured program is missing or unavailable — enable a kernel again.",
              )}
            </div>
          )}
        </div>

        {/* 8 real capability badges */}
        {capBadges.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1" data-testid="local-agent-capabilities">
            {capBadges.map((badge) => (
              <span
                key={badge.key}
                title={badge.title ?? (badge.supported === true ? "支持" : badge.supported === false ? "不支持" : "未知")}
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  badge.supported === true
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                    : badge.supported === false
                      ? "border-border/50 bg-muted/40 text-muted-foreground/60"
                      : "border-dashed border-border/60 bg-transparent text-muted-foreground/75"
                }`}
              >
                <span className={`inline-block h-1.5 w-1.5 rounded-full ${badge.supported === true ? "bg-emerald-500" : badge.supported === false ? "bg-muted-foreground/30" : "bg-amber-500/60"}`} />
                {badge.label}
              </span>
            ))}
          </div>
        )}

        {statusSummarySlot}
      </div>

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="local-agent-test"
          onClick={onTest}
          disabled={busyAny || !status.configured}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3.5 py-2 text-xs transition-colors hover:bg-secondary/50 disabled:opacity-40"
        >
          {busy === "test" ? <Loader2 size={12} className="animate-spin" /> : <PlugZap size={13} />}
          {tr("测试连接", "Test connection")}
        </button>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span className="shrink-0">{tr("自定义模式：", "Custom mode:")}</span>
            <select
              data-testid="local-agent-custom-mode"
              aria-label={tr("自定义程序调用方式", "Custom program mode")}
              value={customMode}
              onChange={(event) => onCustomModeChange(event.target.value === "acp" ? "acp" : "cli")}
              disabled={busyAny}
              className="rounded-lg border border-border/60 bg-background px-2 py-1.5 text-xs text-foreground disabled:opacity-50"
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
            className="inline-flex items-center gap-1.5 rounded-lg border border-border/60 px-3.5 py-2 text-xs transition-colors hover:bg-secondary/50 disabled:opacity-40"
          >
            {busy === "custom" ? <Loader2 size={12} className="animate-spin" /> : <FolderOpen size={13} />}
            {tr("选择本机程序...", "Choose local program...")}
          </button>
        </div>
      </div>

      {message && (
        <div
          data-testid="local-agent-message"
          className={`flex items-start gap-1.5 rounded-lg border px-3 py-2 text-xs leading-5 ${
            message.kind === "error"
              ? "border-destructive/30 bg-destructive/5 text-destructive"
              : message.kind === "ok"
                ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400"
                : "border-border/40 bg-secondary/30 text-muted-foreground"
          }`}
        >
          {message.kind === "ok" && <CheckCircle2 size={13} className="mt-0.5 shrink-0" />}
          {message.kind === "error" && <AlertCircle size={13} className="mt-0.5 shrink-0" />}
          <span className="break-words">{message.text}</span>
        </div>
      )}

      {/* Detected kernels */}
      <div className="space-y-2">
        <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground/70">
          {tr("检测到的内核", "Detected kernels")}
        </div>
        {kernelList.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/40 p-4 text-xs text-muted-foreground">
            {tr(
              "尚未检测到本机 Agent 内核。安装并登录 DSH、OpenCode、Codex、Antigravity、Claude Code 或 Gemini CLI 后点击“重新检测”。",
              "No local agent kernel detected yet. Install and sign in to DSH, OpenCode, Codex, Antigravity, Claude Code, or Gemini CLI, then choose Rescan.",
            )}
          </div>
        ) : (
          <div className="grid gap-2">
            {kernelList.map((kernel) => {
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
              return (
                <div
                  key={kernel.id}
                  data-testid={`local-agent-kernel-${kernel.id}`}
                  className={`rounded-lg border p-3 ${
                    kernel.available
                      ? "border-border/50 bg-card/60"
                      : "border-dashed border-border/40 bg-transparent opacity-70"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{kernel.label}</span>
                      {kernel.version && (
                        <span className="rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">{kernel.version}</span>
                      )}
                      {kernel.recommended && kernel.available && (
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                          {tr("推荐", "Recommended")}
                        </span>
                      )}
                      {kernel.available ? (
                        <span className="text-[10px] text-emerald-600 dark:text-emerald-400">
                          {tr("已检测到", "Detected")}
                        </span>
                      ) : (
                        <span className="text-[10px] text-muted-foreground">
                          {tr("未检测到", "Not found")}
                        </span>
                      )}
                    </div>
                    {kernel.available && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {modes.length > 1 && onModeChange && (
                          <select
                            data-testid={`local-agent-mode-${kernel.id}`}
                            aria-label={tr(`${kernel.label} 运行模式`, `${kernel.label} mode`)}
                            value={selectedMode}
                            onChange={(event) => onModeChange(kernel.id, event.target.value as LocalAgentMode)}
                            disabled={busyAny}
                            className="rounded-lg border border-border/60 bg-background px-2 py-1.5 text-[11px] disabled:opacity-50"
                          >
                            {modes.map((m) => (
                              <option key={m} value={m}>{m}</option>
                            ))}
                          </select>
                        )}
                        {allowModelSelection && (
                          <>
                            {models.length > 0 && (
                              <select
                                data-testid={`local-agent-model-${kernel.id}`}
                                aria-label={tr(`${kernel.label} 模型`, `${kernel.label} model`)}
                                value={modelInList ? selectedModel : "__custom__"}
                                onChange={(event) => {
                                  const v = event.target.value;
                                  if (v !== "__custom__") onModelChange(kernel.id, v);
                                }}
                                disabled={busyAny}
                                className="max-w-[180px] rounded-lg border border-border/60 bg-background px-2 py-1.5 text-[11px] disabled:opacity-50"
                              >
                                <option value="">{tr("自动（内核默认）", "Auto (kernel default)")}</option>
                                {models.map((model) => (
                                  <option key={model} value={model}>{model}</option>
                                ))}
                                {!modelInList && <option value="__custom__">{selectedModel}</option>}
                              </select>
                            )}
                            <input
                              type="text"
                              data-testid={models.length > 0 ? `local-agent-model-input-${kernel.id}` : `local-agent-model-${kernel.id}`}
                              aria-label={tr(`${kernel.label} 自定义模型名`, `${kernel.label} custom model`)}
                              value={selectedModel}
                              onChange={(event) => onModelChange(kernel.id, event.target.value)}
                              placeholder={models.length > 0 ? tr("或输入模型 ID", "Or type model ID") : tr("自动（可填模型 ID）", "Auto (or model ID)")}
                              disabled={busyAny}
                              className="w-[140px] rounded-lg border border-border/60 bg-background px-2 py-1.5 text-[11px] placeholder:text-muted-foreground/50 disabled:opacity-50"
                            />
                          </>
                        )}
                        <button
                          type="button"
                          data-testid={`local-agent-enable-${kernel.id}`}
                          onClick={() => onEnableKernel(kernel)}
                          disabled={busyAny || (current && !isDirty)}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                        >
                          {enableBusy ? <Loader2 size={12} className="animate-spin" /> : <Power size={12} />}
                          {current
                            ? (isDirty ? tr("应用变更", "Apply") : tr("已启用", "Enabled"))
                            : tr("启用", "Enable")}
                        </button>
                      </div>
                    )}
                  </div>
                  {kernel.note && (
                    <p className="mt-1 text-[11px] leading-5 text-muted-foreground/80">{kernel.note}</p>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground/60">
                    {modes.length > 0 && (
                      <span>
                        {tr("支持模式", "Modes")}：{modes.join(" / ")}
                        {kernel.recommendedMode ? `（${tr("推荐", "recommended")} ${kernel.recommendedMode}）` : ""}
                      </span>
                    )}
                    {kernel.available && kernel.command && (
                      <span className="break-all font-mono">{kernel.command}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {customKernel && (
          <p className="text-[11px] leading-5 text-muted-foreground/70">
            {customKernel.note ?? tr(
              "支持任意命令行或 ACP 本机程序。",
              "Any CLI or ACP local program is supported.",
            )}
            {" "}
            {tr(
              "点击“选择本机程序...”从本机选择 .exe。",
              "Choose “Choose local program...” to pick a local .exe.",
            )}
          </p>
        )}
      </div>

      {/* Privacy & billing notes */}
      <ul className="list-disc space-y-1 pl-4 text-[11px] leading-5 text-muted-foreground/75">
        <li>{tr("使用本机已登录的内核账号，无需在砚舟中填写 API Key。", "Uses the kernel account already signed in on this computer — no API key is stored in Yanzhou.")}</li>
        <li>{tr("内核的登录凭据保留在本机，不会离开本机或上传到砚舟。", "The kernel's sign-in credentials stay on this computer and are never uploaded to Yanzhou.")}</li>
        <li>{tr("你的创作文本会发送给该内核所调用的模型提供方处理。", "Your writing is sent to the model provider that the kernel calls.")}</li>
        <li>{tr("费用与额度以该内核及其模型提供方为准。", "Charges and quotas are governed by the kernel and its model provider.")}</li>
        <li>{tr("本机 Agent 内核仅在 Windows 桌面版可用。", "Local agent kernels are available in the Windows desktop edition only.")}</li>
      </ul>
    </section>
  );
}

/** Web/非桌面版直接打开 #/services/local-agent 时的温和提示。 */
export function LocalAgentUnavailableNotice() {
  return (
    <section
      data-testid="local-agent-unavailable"
      className="rounded-xl border border-dashed border-border/50 bg-card/40 p-5 text-sm leading-6 text-muted-foreground"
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
