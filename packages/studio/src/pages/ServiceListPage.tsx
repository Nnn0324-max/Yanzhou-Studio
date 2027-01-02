import { useEffect, useMemo, useState } from "react";
import { Check, Eye, EyeOff, Loader2, Plus, Search, X } from "lucide-react";
import { GROUP_ORDER, getGroupDescription, getGroupLabel, getGroupShortLabel } from "../constants/service-groups";
import { tr } from "../lib/app-language";
import { fetchJson } from "../hooks/use-api";
import { useServiceStore } from "../store/service";
import type { EndpointGroup, ServiceInfo } from "../store/service";
import { ServiceQuickLinks, getServiceQuickLinks } from "../components/ServiceQuickLinks";
import { ServiceConfigSourceCard } from "../components/ServiceConfigSourceCard";
import { LocalAgentPanel } from "../components/LocalAgentPanel";

interface Nav {
  toDashboard: () => void;
  toServiceDetail: (id: string) => void;
}

function ServiceCard({ svc, onClick }: { svc: ServiceInfo; onClick: () => void }) {
  const quickLinks = getServiceQuickLinks(svc.service);
  return (
    <div className="flex min-w-0 items-center justify-between gap-3 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2 transition-colors hover:bg-rail/60">
      <button type="button" onClick={onClick} className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left">
        <span className="min-w-0 truncate text-[13px] font-medium text-foreground" title={svc.label}>{svc.label}</span>
        <span className={`shrink-0 text-xs ${svc.connected ? "text-[var(--color-status-success-text)]" : "text-muted-foreground"}`}>
          {svc.connected ? tr("已连接", "Connected") : tr("未配置", "Not configured")}
        </span>
      </button>
      {quickLinks.length > 0 && (
        <div className="shrink-0">
          <ServiceQuickLinks serviceId={svc.service} variant="card" />
        </div>
      )}
    </div>
  );
}

interface CoverProviderInfo {
  readonly service: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly connected: boolean;
}

interface CoverConfigPayload {
  readonly service: string | null;
  readonly model: string | null;
  readonly baseUrl: string | null;
  readonly providers: readonly CoverProviderInfo[];
}

function CoverConfigCard() {
  const [providers, setProviders] = useState<readonly CoverProviderInfo[]>([]);
  const [service, setService] = useState("kkaiapi");
  const [model, setModel] = useState("gpt-image-2");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [status, setStatus] = useState<"idle" | "loading" | "saving" | "saved" | "error">("loading");
  const [message, setMessage] = useState("");

  const selected = providers.find((provider) => provider.service === service);

  useEffect(() => {
    let cancelled = false;
    void fetchJson<CoverConfigPayload>("/cover/config")
      .then((payload) => {
        if (cancelled) return;
        setProviders(payload.providers);
        const nextService = payload.service ?? payload.providers[0]?.service ?? "kkaiapi";
        const provider = payload.providers.find((item) => item.service === nextService) ?? payload.providers[0];
        setService(nextService);
        setModel(payload.model ?? provider?.defaultModel ?? "gpt-image-2");
        setBaseUrl(payload.baseUrl ?? "");
        setStatus("idle");
      })
      .catch((error) => {
        if (cancelled) return;
        setStatus("error");
        setMessage(error instanceof Error ? error.message : tr("读取封面配置失败", "Failed to load cover config"));
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!service) return;
    let cancelled = false;
    void fetchJson<{ apiKey?: string }>(`/cover/secret/${encodeURIComponent(service)}`)
      .then((payload) => {
        if (cancelled) return;
        setApiKey(payload.apiKey ?? "");
      })
      .catch(() => {
        if (!cancelled) setApiKey("");
      });
    return () => { cancelled = true; };
  }, [service]);

  const handleServiceChange = (nextService: string) => {
    const provider = providers.find((item) => item.service === nextService);
    setService(nextService);
    setModel(provider?.defaultModel ?? "gpt-image-2");
    setBaseUrl("");
    setStatus("idle");
    setMessage("");
  };

  const handleSave = async () => {
    const provider = selected;
    if (!provider) return;
    setStatus("saving");
    setMessage("");
    try {
      await fetchJson(`/cover/secret/${encodeURIComponent(provider.service)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: apiKey.trim() }),
      });
      await fetchJson("/cover/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          service: provider.service,
          model,
          ...(baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        }),
      });
      setStatus("saved");
      setMessage(tr("封面配置已保存", "Cover config saved"));
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : tr("保存封面配置失败", "Failed to save cover config"));
    }
  };

  if (providers.length === 0 && status !== "error") return null;

  return (
    <section aria-label={tr("封面生成", "Cover generation")} className="rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--color-border-subtle)]">
        <div>
          <h2 className="text-[14px] font-semibold text-foreground">{tr("封面生成", "Cover generation")}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {tr("配置短篇/互动配图通道与生图模型。", "Configure the image provider and model for covers and illustrations.")}
          </p>
        </div>
        {selected?.connected ? <span className="rounded-[4px] bg-[var(--color-status-success-surface)] px-1.5 py-0.5 text-xs font-medium text-[var(--color-status-success-text)]">{tr("已有密钥", "Key saved")}</span> : null}
      </div>
      <div className="mt-3 space-y-3">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block text-xs font-medium text-muted-foreground">
            <span className="mb-1 block">{tr("服务", "Service")}</span>
            <select value={service} onChange={(event) => handleServiceChange(event.target.value)} className="yz-input font-normal text-foreground">
              {providers.map((provider) => (
                <option key={provider.service} value={provider.service}>{provider.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-muted-foreground">
            <span className="mb-1 block">{tr("封面模型", "Cover model")}</span>
            <select value={model} onChange={(event) => setModel(event.target.value)} className="yz-input font-normal text-foreground">
              {(selected?.models ?? [model]).map((item) => (
                <option key={item} value={item}>{item}</option>
              ))}
            </select>
          </label>
        </div>
        <label className="block text-xs font-medium text-muted-foreground">
          <span className="mb-1 block">Base URL</span>
          <input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder={selected?.baseUrl ?? "https://example.com/v1"} className="yz-input font-mono font-normal" />
          <span className="mt-1 block text-xs font-normal text-muted-foreground">{tr("留空使用该服务的默认地址；自定义地址会作为封面生成 API 根路径。", "Leave blank to use provider default.")}</span>
        </label>
        <label className="block text-xs font-medium text-muted-foreground">
          <span className="mb-1 block">API Key</span>
          <span className="relative block">
            <input type={showKey ? "text" : "password"} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="sk-..." className="yz-input pr-10 font-mono font-normal" />
            <button type="button" onClick={() => setShowKey((value) => !value)} aria-label={showKey ? tr("隐藏密钥", "Hide API key") : tr("显示密钥", "Show API key")} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground">
              {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
            </button>
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={handleSave} disabled={status === "saving" || !selected} className="yz-btn yz-btn-primary">
            {status === "saving" && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
            {tr("保存封面配置", "Save cover config")}
          </button>
          {message && (
            <span role={status === "error" ? "alert" : "status"} className={`text-xs ${status === "error" ? "text-danger-text" : "text-[var(--color-status-success-text)]"}`}>
              {message}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}

type ServicesTab = "local" | "providers" | "advanced";

export function ServiceListPage({ nav }: { nav: Nav }) {
  const services = useServiceStore((s) => s.services);
  const loading = useServiceStore((s) => s.servicesLoading);
  const fetchServices = useServiceStore((s) => s.fetchServices);
  const refreshServices = useServiceStore((s) => s.refreshServices);

  useEffect(() => { void fetchServices(); }, [fetchServices]);

  const [activeTab, setActiveTab] = useState<ServicesTab>("local");
  const [query, setQuery] = useState("");
  const [selectedGroups, setSelectedGroups] = useState<Set<EndpointGroup>>(new Set());
  const [onlyConnected, setOnlyConnected] = useState(false);

  const bankServices = useMemo(
    () => services.filter((s) => !s.service.startsWith("custom")),
    [services],
  );
  const customServices = useMemo(
    () => services.filter((s) => s.service.startsWith("custom")),
    [services],
  );

  const groupCounts = useMemo(() => {
    const counts = {} as Record<EndpointGroup, number>;
    for (const group of GROUP_ORDER) {
      counts[group] = bankServices.filter((s) => s.group === group).length;
    }
    return counts;
  }, [bankServices]);

  const connectedCount = useMemo(
    () => services.filter((s) => s.connected).length,
    [services],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return bankServices.filter((svc) => {
      if (onlyConnected && !svc.connected) return false;
      if (selectedGroups.size > 0 && (!svc.group || !selectedGroups.has(svc.group))) return false;
      if (q && !svc.label.toLowerCase().includes(q) && !svc.service.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [bankServices, onlyConnected, query, selectedGroups]);

  const filteredCustom = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (selectedGroups.size > 0) return [];
    return customServices.filter((svc) => {
      if (onlyConnected && !svc.connected) return false;
      if (q && !svc.label.toLowerCase().includes(q) && !svc.service.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [customServices, onlyConnected, query, selectedGroups]);

  const byGroup = useMemo(() => {
    const map = {} as Record<EndpointGroup, ServiceInfo[]>;
    for (const group of GROUP_ORDER) map[group] = [];
    for (const svc of filtered) {
      if (svc.group) map[svc.group].push(svc);
    }
    return map;
  }, [filtered]);

  const toggleGroup = (group: EndpointGroup) => {
    setSelectedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  };

  const canCreateCustom = selectedGroups.size === 0 && query.trim() === "" && !onlyConnected;
  const showCustomSection = !loading && selectedGroups.size === 0 && (filteredCustom.length > 0 || canCreateCustom);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-[20px] font-semibold leading-[1.3] text-foreground">{tr("服务商管理", "Providers")}</h1>
        <span className="text-xs tabular-nums text-muted-foreground">
          {tr(`已连接 ${connectedCount} / ${services.length} 个服务`, `Connected ${connectedCount} of ${services.length}`)}
        </span>
      </div>

      {/* Focused 3-tab navigation: Local Agent | API Providers | Cover & Advanced */}
      <div role="tablist" aria-label={tr("模型配置分区", "Model config sections")} className="flex flex-wrap items-center gap-1 border-b border-[var(--color-border-default)]">
        {([
          { id: "local", label: tr("本机 Agent（免 Key）", "Local Agents") },
          { id: "providers", label: tr(`API 服务商 (${bankServices.length})`, `API Providers (${bankServices.length})`) },
          { id: "advanced", label: tr("封面与配置来源", "Cover & Source") },
        ] as const).map((tab) => {
          const isCurrent = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              onClick={() => setActiveTab(tab.id)}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-[13px] transition-colors ${
                isCurrent
                  ? "border-[var(--color-action-primary)] font-semibold text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Source order preserved for contract tests: ConfigSource -> LocalAgent -> Provider Search */}
      <div className={activeTab === "advanced" ? "space-y-4" : "hidden"}>
        <ServiceConfigSourceCard onChange={() => { void refreshServices(); }} />
      </div>

      <div className={activeTab === "local" ? "" : "hidden"}>
        <LocalAgentPanel onChanged={() => { void refreshServices(); }} />
      </div>

      <section
        aria-label={tr("服务商目录", "Provider catalog")}
        className={activeTab === "providers" ? "overflow-hidden rounded-lg border border-[var(--color-border-default)] bg-[var(--color-surface-raised)]" : "hidden"}
      >
        <div className="space-y-2.5 border-b border-[var(--color-border-subtle)] p-3">
          <div className="relative max-w-md">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={tr("搜索服务商", "Search providers")}
              aria-label={tr("搜索服务商", "Search providers")}
              className="yz-input pl-8 pr-8"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={tr("清空搜索", "Clear search")}
                title={tr("清空搜索", "Clear search")}
                className="absolute right-1.5 top-1/2 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:text-foreground"
              >
                <X size={13} aria-hidden="true" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedGroups(new Set())}
              aria-pressed={selectedGroups.size === 0}
              className={`h-7 rounded-md border px-2 text-xs font-medium transition-colors ${selectedGroups.size === 0 ? "border-[var(--color-border-default)] bg-selected text-accent-foreground" : "border-[var(--color-border-subtle)] text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
            >
              {tr("全部", "All")} {bankServices.length}
            </button>
            {GROUP_ORDER.map((group) => {
              const selected = selectedGroups.has(group);
              return (
                <button
                  key={group}
                  type="button"
                  onClick={() => toggleGroup(group)}
                  aria-pressed={selected}
                  className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors ${selected ? "border-[var(--color-border-default)] bg-selected font-medium text-accent-foreground" : "border-[var(--color-border-subtle)] text-muted-foreground hover:bg-secondary hover:text-foreground"}`}
                >
                  {selected && <Check size={12} aria-hidden="true" />}
                  <span>{getGroupShortLabel(group)}</span>
                  <span className="tabular-nums">{groupCounts[group]}</span>
                </button>
              );
            })}
            {selectedGroups.size > 0 && (
              <button type="button" onClick={() => setSelectedGroups(new Set())} className="h-7 px-2 text-xs text-ink-accent hover:underline">
                {tr("清除筛选", "Clear filters")}
              </button>
            )}

            <label className="ml-auto inline-flex cursor-pointer select-none items-center gap-1.5 text-xs text-muted-foreground">
              <input type="checkbox" checked={onlyConnected} onChange={(event) => setOnlyConnected(event.target.checked)} />
              <span className="tabular-nums">{tr("只看已连接", "Connected only")} ({connectedCount})</span>
            </label>
          </div>
        </div>

        {loading && (
          <div className="space-y-2 p-3" aria-busy="true">
            {Array.from({ length: 6 }, (_, i) => <div key={i} className="h-10 rounded-md bg-well" />)}
          </div>
        )}

        {!loading && GROUP_ORDER.map((group) => {
          const list = byGroup[group];
          if (!list || list.length === 0) return null;
          return (
            <section key={group} className="border-b border-[var(--color-border-subtle)] px-3 py-3 last:border-b-0">
              <div className="mb-2">
                <h2 className="text-[13px] font-semibold text-foreground">{getGroupLabel(group)}</h2>
                {getGroupDescription(group) && (
                  <p className="mt-0.5 text-xs text-muted-foreground">{getGroupDescription(group)}</p>
                )}
              </div>
              <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
                {list.map((svc) => (
                  <ServiceCard key={svc.service} svc={svc} onClick={() => nav.toServiceDetail(svc.service)} />
                ))}
              </div>
            </section>
          );
        })}

        {showCustomSection && (
          <section className="border-b border-[var(--color-border-subtle)] px-3 py-3 last:border-b-0">
            <h2 className="mb-2 text-[13px] font-semibold text-foreground">{tr("自定义服务", "Custom services")}</h2>
            <div className="grid grid-cols-1 gap-1.5 md:grid-cols-2">
              {filteredCustom.map((svc) => (
                <ServiceCard key={svc.service} svc={svc} onClick={() => nav.toServiceDetail(svc.service)} />
              ))}
              {canCreateCustom && (
                <button
                  type="button"
                  onClick={() => nav.toServiceDetail("custom")}
                  className="flex items-center justify-center gap-1.5 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                >
                  <Plus size={14} aria-hidden="true" />
                  <span>{tr("自定义服务", "Custom service")}</span>
                </button>
              )}
            </div>
          </section>
        )}

        {!loading && filtered.length === 0 && filteredCustom.length === 0 && !canCreateCustom && (
          <div className="px-4 py-8 text-center text-xs text-muted-foreground">
            {tr("没有匹配的服务商", "No matching providers")}
          </div>
        )}
      </section>

      <div className={activeTab === "advanced" ? "" : "hidden"}>
        <CoverConfigCard />
      </div>
    </div>
  );
}
