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

export const LOCAL_AGENT_SERVICE_ID = "local-agent";

export type LocalAgentMode = "cli" | "acp";

export interface LocalAgentKernel {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly command?: string;
  readonly modes?: ReadonlyArray<string>;
  readonly supportsModel?: boolean;
  readonly models?: ReadonlyArray<string>;
  readonly note?: string;
  readonly recommended?: boolean;
  readonly recommendedMode?: string;
}

export interface LocalAgentStatusInfo {
  readonly configured: boolean;
  readonly mode?: string;
  readonly preset?: string;
  readonly label?: string;
  readonly command?: string;
  readonly model?: string;
  readonly available?: boolean;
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

export type LocalAgentBusy = null | "refresh" | "activate" | "test" | "custom" | `enable:${string}`;

export interface LocalAgentMessage {
  readonly kind: "ok" | "error" | "info";
  readonly text: string;
}

/** 按内核声明的 recommendedMode / modes 选择调用方式；缺省 cli。 */
export function resolveKernelMode(kernel: Pick<LocalAgentKernel, "modes" | "recommendedMode">): LocalAgentMode {
  const modes = kernel.modes ?? [];
  const recommended = kernel.recommendedMode;
  if (recommended === "cli" || recommended === "acp") {
    if (modes.length === 0 || modes.includes(recommended)) return recommended;
  }
  if (modes.includes("cli")) return "cli";
  if (modes.includes("acp")) return "acp";
  return "cli";
}

/** PUT /local-agent：启用内置内核并设为当前默认模型（activate 默认 true）。 */
export function buildLocalAgentEnablePayload(kernel: LocalAgentKernel, model?: string) {
  const trimmed = model?.trim() ?? "";
  return {
    preset: kernel.id,
    mode: resolveKernelMode(kernel),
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

export interface LocalAgentPanelViewProps {
  readonly info: LocalAgentInfo;
  readonly variant?: "compact" | "detailed";
  readonly busy: LocalAgentBusy;
  readonly message: LocalAgentMessage | null;
  readonly customMode: LocalAgentMode;
  readonly selectedModels: Readonly<Record<string, string>>;
  readonly onRefresh: () => void;
  readonly onActivate: () => void;
  readonly onTest: () => void;
  readonly onChooseCustom: () => void;
  readonly onEnableKernel: (kernel: LocalAgentKernel) => void;
  readonly onCustomModeChange: (mode: LocalAgentMode) => void;
  readonly onModelChange: (kernelId: string, model: string) => void;
}

/** 纯展示层：不发起请求，便于用 renderToStaticMarkup 做组件测试。 */
export function LocalAgentPanelView({
  info,
  variant = "compact",
  busy,
  message,
  customMode,
  selectedModels,
  onRefresh,
  onActivate,
  onTest,
  onChooseCustom,
  onEnableKernel,
  onCustomModeChange,
  onModelChange,
}: LocalAgentPanelViewProps) {
  const { status, kernels, active } = info;
  const busyAny = busy !== null;
  const configuredAndAvailable = Boolean(status.configured && status.available !== false);
  const kernelList = kernels.filter((kernel) => kernel.id !== "custom");
  const customKernel = kernels.find((kernel) => kernel.id === "custom");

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
      <div className="rounded-lg border border-border/40 bg-background/60 px-3.5 py-3 space-y-2">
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
        <div className="grid gap-1 text-[11px] leading-5 text-muted-foreground sm:grid-cols-2">
          <div>
            {tr("当前内核", "Kernel")}：
            <span className="text-foreground">
              {status.configured
                ? `${status.label ?? status.preset ?? tr("未知内核", "Unknown kernel")}${status.mode ? ` · ${status.mode.toUpperCase()}` : ""}`
                : tr("未配置", "Not configured")}
            </span>
          </div>
          <div>
            {tr("当前模型", "Model")}：
            <span className="text-foreground">
              {status.configured
                ? (status.model?.trim() || tr("自动（内核默认）", "Auto (kernel default)"))
                : "—"}
            </span>
          </div>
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
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            data-testid="local-agent-custom-mode"
            aria-label={tr("自定义程序调用方式", "Custom program mode")}
            value={customMode}
            onChange={(event) => onCustomModeChange(event.target.value === "acp" ? "acp" : "cli")}
            disabled={busyAny}
            className="rounded-lg border border-border/60 bg-background px-2 py-2 text-xs disabled:opacity-50"
          >
            <option value="cli">{tr("命令行 (cli)", "CLI")}</option>
            <option value="acp">ACP</option>
          </select>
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
              // 已启用内核的模型以下拉为准：未手动选择时回显服务端保存的当前模型，
              // 而不是永远显示“自动模型”。
              const selectedModel = selectedModels[kernel.id] ?? (current ? (status.model ?? "") : "");
              const modelDirty = current && (selectedModels[kernel.id] ?? (status.model ?? "")) !== (status.model ?? "");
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
                        {models.length > 0 && kernel.supportsModel !== false && (
                          <select
                            data-testid={`local-agent-model-${kernel.id}`}
                            aria-label={tr(`${kernel.label} 模型`, `${kernel.label} model`)}
                            value={selectedModel}
                            onChange={(event) => onModelChange(kernel.id, event.target.value)}
                            disabled={busyAny}
                            className="max-w-[180px] rounded-lg border border-border/60 bg-background px-2 py-1.5 text-[11px] disabled:opacity-50"
                          >
                            <option value="">{tr("自动模型", "Auto model")}</option>
                            {models.map((model) => (
                              <option key={model} value={model}>{model}</option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          data-testid={`local-agent-enable-${kernel.id}`}
                          onClick={() => onEnableKernel(kernel)}
                          disabled={busyAny || (current && !modelDirty)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                        >
                          {enableBusy ? <Loader2 size={12} className="animate-spin" /> : <Power size={12} />}
                          {current
                            ? (modelDirty ? tr("应用模型", "Apply model") : tr("已启用", "Enabled"))
                            : tr("启用", "Enable")}
                        </button>
                      </div>
                    )}
                  </div>
                  {kernel.note && (
                    <p className="mt-1 text-[11px] leading-5 text-muted-foreground/80">{kernel.note}</p>
                  )}
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground/60">
                    {kernel.modes && kernel.modes.length > 0 && (
                      <span>
                        {tr("支持模式", "Modes")}：{kernel.modes.join(" / ")}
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
      "/api/v1/local-agent",
      "/api/v1/model-status",
    ]);
    onChanged?.();
  };

  const refresh = async () => {
    setBusy("refresh");
    setMessage(null);
    try {
      await load(true);
    } finally {
      setBusy(null);
    }
  };

  const enableKernel = async (kernel: LocalAgentKernel) => {
    setBusy(`enable:${kernel.id}`);
    setMessage(null);
    try {
      const result = await fetchJson<LocalAgentConfigureResult>("/local-agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildLocalAgentEnablePayload(kernel, selectedModels[kernel.id])),
      });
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
      setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const activate = async () => {
    setBusy("activate");
    setMessage(null);
    try {
      await postApi<{ readonly ok: boolean; readonly status?: LocalAgentStatusInfo }>("/local-agent/activate", {});
      setMessage({
        kind: "ok",
        text: tr("已将本机 Agent 内核设为当前默认模型。", "The local agent kernel is now the current default model."),
      });
      notifyChanged();
      await load(false);
    } catch (error) {
      setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const testConnection = async () => {
    setBusy("test");
    setMessage(null);
    try {
      const result = await postApi<LocalAgentTestResult>("/local-agent/test", {});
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
      setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      setBusy(null);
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
      setMessage({ kind: "error", text: errorMessage(error) });
    } finally {
      setBusy(null);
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
      onRefresh={() => void refresh()}
      onActivate={() => void activate()}
      onTest={() => void testConnection()}
      onChooseCustom={() => void chooseCustomProgram()}
      onEnableKernel={(kernel) => void enableKernel(kernel)}
      onCustomModeChange={setCustomMode}
      onModelChange={(kernelId, model) =>
        setSelectedModels((prev) => ({ ...prev, [kernelId]: model }))
      }
    />
  );
}
