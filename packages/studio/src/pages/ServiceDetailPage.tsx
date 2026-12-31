import { useState, useEffect } from "react";
import { fetchJson } from "../hooks/use-api";
import { useServiceStore } from "../store/service";
import { Eye, EyeOff, Loader2, ArrowLeft, Plus, Trash2, X } from "lucide-react";
import { ServiceQuickLinks } from "../components/ServiceQuickLinks";
import { LocalAgentPanel, LOCAL_AGENT_SERVICE_ID } from "../components/LocalAgentPanel";
import { tr } from "../lib/app-language";
import {
  deleteServiceConfig,
  matchServiceConfigEntryForDetail,
  mergeServiceDetailModels,
  probeServiceForDetail,
  rehydrateServiceConnectionStatus,
  saveServiceConfig,
  type ServiceDetailConnectionStatus as ConnectionStatus,
  type ServiceDetailDetectedConfig as DetectedConfig,
  type ServiceDetailModelInfo as ModelInfo,
  type ServiceDetailVerifiedProbe as VerifiedProbe,
} from "./service-detail-state";

interface Nav {
  toServices: () => void;
}

function DetailSkeleton() {
  return (
    <div className="max-w-xl mx-auto space-y-6 animate-pulse">
      <div className="h-4 w-16 bg-muted rounded" />
      <div className="h-7 w-40 bg-muted rounded" />
      <div className="space-y-2"><div className="h-3 w-16 bg-muted/60 rounded" /><div className="h-10 w-full bg-muted/40 rounded-lg" /></div>
      <div className="h-9 w-24 bg-muted/40 rounded-lg" />
    </div>
  );
}

export function ServiceDetailPage({ serviceId, nav }: { serviceId: string; nav: Nav }) {
  if (serviceId === LOCAL_AGENT_SERVICE_ID) return <LocalAgentDetailPage nav={nav} />;
  return <GenericServiceDetailPage serviceId={serviceId} nav={nav} />;
}

/** 本机 Agent 内核：直接复用 LocalAgentPanel，不显示 API Key / Base URL / 协议等通用表单。 */
function LocalAgentDetailPage({ nav }: { nav: Nav }) {
  const refreshServices = useServiceStore((s) => s.refreshServices);
  return (
    <div className="mx-auto w-full max-w-5xl space-y-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <button type="button" onClick={nav.toServices} className="yz-btn yz-btn-outline h-8 px-2 text-xs">
          <ArrowLeft size={14} aria-hidden="true" />
          <span>{tr("返回服务商管理", "Back to providers")}</span>
        </button>
        <h1 className="text-[20px] font-semibold leading-[1.3] text-foreground">{tr("本机 Agent 内核", "Local agent kernel")}</h1>
      </div>

      <LocalAgentPanel
        variant="detailed"
        hideWhenUnavailable={false}
        onChanged={() => { void refreshServices(); }}
      />
    </div>
  );
}

function GenericServiceDetailPage({ serviceId, nav }: { serviceId: string; nav: Nav }) {
  // -- Service store --
  const services = useServiceStore((s) => s.services);
  const loading = useServiceStore((s) => s.servicesLoading);
  const fetchServices = useServiceStore((s) => s.fetchServices);
  const refreshServices = useServiceStore((s) => s.refreshServices);
  const setStoreModels = useServiceStore((s) => s.setLiveModels);
  const clearStoreModels = useServiceStore((s) => s.clearModels);

  useEffect(() => { void fetchServices(); }, [fetchServices]);

  const svc = services.find((s) => s.service === serviceId);
  const isCustom = serviceId === "custom" || serviceId.startsWith("custom:");
  const persistedCustomName = serviceId.startsWith("custom:") ? decodeURIComponent(serviceId.slice("custom:".length)) : "";

  // -- Local form state --
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [customName, setCustomName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [temperature, setTemperature] = useState("0.7");
  const [apiFormat, setApiFormat] = useState<"chat" | "responses">("chat");
  const [stream, setStream] = useState(true);
  const [detectedModel, setDetectedModel] = useState<string>("");
  const [detectedConfig, setDetectedConfig] = useState<DetectedConfig | null>(null);
  const [verifiedProbe, setVerifiedProbe] = useState<VerifiedProbe | null>(null);
  const [configuredModels, setConfiguredModels] = useState<ModelInfo[]>([]);
  const [modelIdInput, setModelIdInput] = useState("");

  // -- Unified connection status --
  const [status, setStatus] = useState<ConnectionStatus>({ state: "idle" });

  useEffect(() => {
    let cancelled = false;
    void fetchJson<{ services: Array<Record<string, unknown>> }>("/services/config")
      .then((data) => {
        if (cancelled) return;
        const matched = matchServiceConfigEntryForDetail(data.services ?? [], serviceId);
        if (!matched) return;
        if (isCustom) {
          setCustomName(String(matched.name ?? persistedCustomName));
          setBaseUrl(String(matched.baseUrl ?? ""));
        }
        if (typeof matched.temperature === "number") setTemperature(String(matched.temperature));
        if (matched.apiFormat === "chat" || matched.apiFormat === "responses") setApiFormat(matched.apiFormat);
        if (typeof matched.stream === "boolean") setStream(matched.stream);
        if (Array.isArray(matched.models)) {
          setConfiguredModels(mergeServiceDetailModels(matched.models.filter((model): model is string => typeof model === "string")));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [isCustom, persistedCustomName, serviceId]);

  const resolvedCustomName = persistedCustomName || customName.trim() || "Custom";
  const effectiveServiceId = isCustom ? `custom:${resolvedCustomName}` : serviceId;
  const label = isCustom ? (customName || persistedCustomName || tr("自定义服务", "Custom service")) : (svc?.label ?? serviceId);
  const storeModels = useServiceStore((s) => s.modelsByService[effectiveServiceId]);

  useEffect(() => {
    let cancelled = false;
    void rehydrateServiceConnectionStatus({
      effectiveServiceId,
      shouldVerify: Boolean(svc?.connected),
      isCustom,
      baseUrl,
      apiFormat,
      stream,
    })
      .then((result) => {
        if (cancelled) return;
        setApiKey(result.apiKey);
        setDetectedModel(result.detectedModel);
        setDetectedConfig(result.detectedConfig);
        setStatus(result.status);
        if (result.status.state === "connected") {
          setStoreModels(effectiveServiceId, result.status.models);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setStatus({ state: "idle" });
      });
    return () => { cancelled = true; };
  }, [
    apiFormat,
    baseUrl,
    effectiveServiceId,
    isCustom,
    setStoreModels,
    stream,
    svc?.connected,
  ]);

  if (loading) return <DetailSkeleton />;

  // -- Derived state --
  const isConnected = Boolean(svc?.connected);
  const apiKeyOptional = Boolean(svc?.apiKeyOptional);
  const models = mergeServiceDetailModels(
    configuredModels,
    status.state === "connected" ? status.models : undefined,
    storeModels,
  );
  const hasModelCatalog = models.length > 0 || status.state === "connected";
  const isBusy = status.state === "testing" || status.state === "saving";

  // -- Handlers --
  const handleTest = async () => {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey && !isCustom && !apiKeyOptional) {
      setStatus({ state: "error", message: tr("请先输入 API Key", "Enter an API key first") });
      return;
    }
    if (isCustom && !baseUrl.trim()) {
      setStatus({ state: "error", message: tr("请先填写 Base URL", "Enter a base URL first") });
      return;
    }
    setApiKey(trimmedKey);
    setStatus({ state: "testing" });
    try {
      const result = await probeServiceForDetail(effectiveServiceId, {
        apiKey: trimmedKey,
        apiFormat,
        stream,
        ...(isCustom ? { baseUrl: baseUrl.trim() } : {}),
      });
      if (result.ok) {
        const models = result.models ?? [];
        const verifiedApiFormat = result.detected?.apiFormat ?? apiFormat;
        const verifiedStream = typeof result.detected?.stream === "boolean" ? result.detected.stream : stream;
        const verifiedBaseUrl = isCustom ? (result.detected?.baseUrl ?? baseUrl.trim()) : "";
        if (result.detected?.apiFormat) setApiFormat(result.detected.apiFormat);
        if (typeof result.detected?.stream === "boolean") setStream(result.detected.stream);
        if (isCustom && result.detected?.baseUrl) setBaseUrl(result.detected.baseUrl);
        setDetectedModel(result.selectedModel ?? "");
        setDetectedConfig(result.detected ?? null);
        setVerifiedProbe({
          apiKey: trimmedKey,
          baseUrl: verifiedBaseUrl,
          apiFormat: verifiedApiFormat,
          stream: verifiedStream,
          models,
          selectedModel: result.selectedModel,
          detected: result.detected,
        });
        const mergedModels = mergeServiceDetailModels(configuredModels, models);
        setConfiguredModels(mergedModels);
        setStatus({ state: "connected", models: mergedModels });
        setStoreModels(effectiveServiceId, mergedModels); // Write to global store
      } else {
        setVerifiedProbe(null);
        setStatus({ state: "error", message: result.error ?? tr("连接失败", "Connection failed") });
        clearStoreModels(effectiveServiceId);
      }
    } catch (e) {
      setVerifiedProbe(null);
      setStatus({ state: "error", message: e instanceof Error ? e.message : tr("连接失败", "Connection failed") });
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(tr(`删除“${label}”的配置和密钥？`, `Delete the config and key for “${label}”?`))) return;
    setStatus({ state: "saving" });
    try {
      await deleteServiceConfig(effectiveServiceId);
      clearStoreModels(effectiveServiceId);
      await refreshServices();
      nav.toServices();
    } catch (e) {
      setStatus({ state: "error", message: e instanceof Error ? e.message : tr("删除失败", "Delete failed") });
    }
  };

  const handleSave = async () => {
    const trimmedKey = apiKey.trim();
    setApiKey(trimmedKey);
    if (isCustom && !baseUrl.trim()) {
      setStatus({ state: "error", message: tr("请先填写 Base URL", "Enter a base URL first") });
      return;
    }
    setStatus({ state: "saving" });
    try {
      const result = await saveServiceConfig({
        effectiveServiceId,
        serviceId,
        isCustom,
        apiKeyOptional,
        resolvedCustomName,
        apiKey: trimmedKey,
        baseUrl,
        apiFormat,
        stream,
        temperature,
        detectedModel,
        configuredModels,
        verifiedProbe,
      });
      if (result.status.state === "connected") {
        if (result.detectedConfig?.apiFormat) setApiFormat(result.detectedConfig.apiFormat);
        if (typeof result.detectedConfig?.stream === "boolean") setStream(result.detectedConfig.stream);
        if (isCustom && result.detectedConfig?.baseUrl) setBaseUrl(result.detectedConfig.baseUrl);
        setDetectedModel(result.detectedModel);
        setDetectedConfig(result.detectedConfig);
        setStoreModels(effectiveServiceId, result.status.models);
        setStatus(result.status);
      } else {
        setStatus(result.status);
        if (result.status.state === "error") return;
      }
      await refreshServices();
      nav.toServices();
    } catch (e) {
      setStatus({ state: "error", message: e instanceof Error ? e.message : tr("保存失败", "Save failed") });
    }
  };

  const handleAddModel = () => {
    const next = mergeServiceDetailModels(configuredModels, [modelIdInput]);
    if (next.length === configuredModels.length) return;
    setConfiguredModels(next);
    setStoreModels(effectiveServiceId, next);
    if (status.state === "connected") setStatus({ state: "connected", models: next });
    setModelIdInput("");
  };

  const handleRemoveModel = (modelId: string) => {
    const next = models.filter((model) => model.id.toLowerCase() !== modelId.toLowerCase());
    setConfiguredModels(next);
    setStoreModels(effectiveServiceId, next);
    if (status.state === "connected") setStatus({ state: "connected", models: next });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <button type="button" onClick={nav.toServices} className="yz-btn yz-btn-outline h-8 px-2 text-xs">
            <ArrowLeft size={14} aria-hidden="true" />
            <span className="hidden sm:inline">{tr("返回服务商管理", "Back to providers")}</span>
          </button>
          <h1 className="truncate text-[20px] font-semibold leading-[1.3] text-foreground">{label}</h1>
          {isConnected && (
            <span className="shrink-0 rounded-[4px] bg-[var(--color-status-success-surface)] px-1.5 py-0.5 text-xs font-medium text-[var(--color-status-success-text)]">
              {tr("已连接", "Connected")}
            </span>
          )}
        </div>
        <ServiceQuickLinks serviceId={serviceId} />
      </div>

      <div className="rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] p-4">
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="min-w-0 space-y-3.5">
            {isCustom && (
              <>
                <Field label={tr("服务名称", "Service name")}>
                  <input type="text" value={customName} onChange={(e) => setCustomName(e.target.value)}
                    placeholder={tr("例如：本地 Ollama", "e.g. local Ollama")} className="yz-input" />
                </Field>
                <Field label="Base URL">
                  <input type="text" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com/v1" className="yz-input font-mono" />
                </Field>
              </>
            )}

            <Field label={apiKeyOptional ? tr("API Key（可选）", "API key (optional)") : "API Key"}>
              <span className="relative block">
                <input
                  type={showKey ? "text" : "password"} value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)} placeholder={apiKeyOptional ? tr("本地服务可留空", "Optional for local service") : "sk-..."}
                  className="yz-input pr-10 font-mono"
                />
                <button type="button" onClick={() => setShowKey((v) => !v)}
                  aria-label={showKey ? tr("隐藏密钥", "Hide API key") : tr("显示密钥", "Show API key")}
                  title={showKey ? tr("隐藏密钥", "Hide API key") : tr("显示密钥", "Show API key")}
                  className="absolute right-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground">
                  {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                </button>
              </span>
            </Field>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={tr("协议类型", "Protocol")}>
                <select
                  value={apiFormat}
                  onChange={(e) => setApiFormat(e.target.value as "chat" | "responses")}
                  className="yz-input"
                >
                  <option value="chat">Chat / Completions</option>
                  <option value="responses">Responses</option>
                </select>
              </Field>
              <div>
                <span className="mb-1.5 block text-xs font-medium text-muted-foreground">{tr("流式响应", "Streaming")}</span>
                <label className="flex h-8 cursor-pointer items-center gap-2 rounded-md border border-[var(--color-border-subtle)] bg-rail px-2.5 text-xs text-foreground">
                  <input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} />
                  <span>{stream ? tr("开启", "On") : tr("关闭", "Off")}</span>
                </label>
              </div>
            </div>

            <details className="pt-1 border-t border-[var(--color-border-subtle)]">
              <summary className="cursor-pointer select-none py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                {tr("高级参数", "Advanced")}
              </summary>
              <div className="pt-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground"><span>temperature</span></div>
                <div className="mt-1.5 flex items-center gap-3">
                  <input type="range" min="0" max="2" step="0.05" value={temperature}
                    onChange={(e) => setTemperature(e.target.value)} className="h-1 flex-1 accent-primary" aria-label="temperature" />
                  <input type="number" value={temperature} onChange={(e) => setTemperature(e.target.value)}
                    min="0" max="2" step="0.05" aria-label="temperature" className="yz-input w-20 text-right font-mono text-xs" />
                </div>
              </div>
            </details>
          </div>

          <div className="min-w-0 space-y-3 lg:border-l lg:border-[var(--color-border-subtle)] lg:pl-5">
            <div>
              <h2 className="text-[13px] font-semibold text-foreground">{tr(`模型目录（${models.length}）`, `Model catalog (${models.length})`)}</h2>
              <div className="mt-2 flex gap-2">
                <input
                  type="text"
                  value={modelIdInput}
                  onChange={(event) => setModelIdInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      handleAddModel();
                    }
                  }}
                  placeholder={tr("输入模型 ID，例如 gemini-3.1-pro", "Enter a model ID, e.g. gemini-3.1-pro")}
                  aria-label={tr("模型 ID", "Model ID")}
                  className="yz-input min-w-0 flex-1 font-mono"
                />
                <button type="button" onClick={handleAddModel} disabled={!modelIdInput.trim()} className="yz-btn yz-btn-secondary h-8 shrink-0">
                  <Plus size={13} aria-hidden="true" />
                  {tr("添加", "Add")}
                </button>
              </div>
              <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                {tr("测试连接发现的模型和手动添加的模型都会在保存后持久化；内置目录只作为兜底。", "Discovered and manually added models are persisted on save; the built-in catalog is only a fallback.")}
              </p>
            </div>

            {hasModelCatalog && (
              <div role="list" aria-label={tr("模型目录", "Model catalog")} className="max-h-56 divide-y divide-[var(--color-border-subtle)] overflow-y-auto rounded-md border border-[var(--color-border-subtle)] bg-well">
                {models.length > 0 ? (
                  models.map((m) => (
                    <div key={m.id} role="listitem" className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs">
                      <span className="min-w-0 break-all font-mono text-foreground" title={m.id}>{m.name ?? m.id}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveModel(m.id)}
                        aria-label={tr(`移除模型 ${m.id}`, `Remove model ${m.id}`)}
                        title={tr(`移除模型 ${m.id}`, `Remove model ${m.id}`)}
                        className="shrink-0 rounded p-1 text-muted-foreground hover:bg-secondary hover:text-danger-text"
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    </div>
                  ))
                ) : (
                  <p className="px-3 py-4 text-xs text-muted-foreground">{tr("点击“测试连接”查看可用模型", "Click “Test connection” to list available models")}</p>
                )}
              </div>
            )}

            <div className="min-h-10 space-y-1 text-xs" aria-live="polite">
              {status.state === "connected" && (
                <div className="text-[var(--color-status-success-text)]">
                  {tr(`连接成功，${models.length} 个模型`, `Connected, ${models.length} models`)}
                  {detectedModel
                    ? tr(
                      `，已自动匹配 ${detectedModel}${detectedConfig ? ` / ${detectedConfig.apiFormat === "responses" ? "Responses" : "Chat"} / ${detectedConfig.stream ? "流式" : "非流式"}` : ""}`,
                      `, auto-matched ${detectedModel}${detectedConfig ? ` / ${detectedConfig.apiFormat === "responses" ? "Responses" : "Chat"} / ${detectedConfig.stream ? "streaming" : "non-streaming"}` : ""}`,
                    )
                    : ""}
                </div>
              )}
              {status.state === "error" && (
                <div role="alert" className="yz-notice yz-notice-danger break-anywhere">{status.message}</div>
              )}
              {status.state === "saved" && (
                <div className="text-[var(--color-status-success-text)]">{tr("已保存", "Saved")}</div>
              )}
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--color-border-subtle)] pt-3">
          <button onClick={handleTest} disabled={isBusy} className="yz-btn yz-btn-outline">
            {status.state === "testing" && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
            {tr("测试连接", "Test connection")}
          </button>
          <button onClick={handleSave} disabled={isBusy} className="yz-btn yz-btn-primary" data-action="service-save">
            {status.state === "saving" && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
            {tr("保存", "Save")}
          </button>
          {(isConnected || isCustom) && (
            <button onClick={handleDelete} disabled={isBusy} className="yz-btn yz-btn-ghost text-danger-text hover:bg-[var(--color-status-danger-surface)]">
              <Trash2 size={13} aria-hidden="true" />
              {tr("删除配置", "Delete config")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-xs font-medium text-muted-foreground">
      <span className="block">{label}</span>
      <span className="mt-1.5 block text-foreground">{children}</span>
    </label>
  );
}
