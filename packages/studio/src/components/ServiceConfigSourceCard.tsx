import { useEffect, useState } from "react";
import { fetchJson } from "../hooks/use-api";
import { tr } from "../lib/app-language";

type ConfigSource = "env" | "studio";
type EnvScope = "project" | "global" | null;

interface EnvConfigSummary {
  detected: boolean;
  provider: string | null;
  baseUrl: string | null;
  model: string | null;
  hasApiKey: boolean;
}

interface ServiceConfigPayload {
  services: Array<Record<string, unknown>>;
  defaultModel: string | null;
  configSource: ConfigSource;
  storedConfigSource?: ConfigSource;
  envConfig: {
    project: EnvConfigSummary;
    global: EnvConfigSummary;
    effectiveSource: EnvScope;
    runtimeUsesEnv: boolean;
  };
}

export function ServiceConfigSourceCard({ onChange }: { onChange?: () => void }) {
  const [data, setData] = useState<ServiceConfigPayload | null>(null);
  const [saving, setSaving] = useState<ConfigSource | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const payload = await fetchJson<ServiceConfigPayload>("/services/config");
      setData(payload);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("读取配置来源失败", "Failed to load config source"));
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const switchSource = async (configSource: ConfigSource) => {
    setSaving(configSource);
    try {
      await fetchJson("/services/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ configSource }),
      });
      await load();
      onChange?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("切换配置来源失败", "Failed to switch config source"));
    } finally {
      setSaving(null);
    }
  };

  const importEnvConfig = async () => {
    setImporting(true);
    try {
      await fetchJson("/services/config/import-env", {
        method: "POST",
      });
      await load();
      onChange?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("导入环境变量配置失败", "Failed to import env config"));
    } finally {
      setImporting(false);
    }
  };

  if (!data && !error) {
    return (
      <div className="rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3 py-2 text-xs text-muted-foreground" role="status">
        {tr("正在读取配置来源…", "Loading config source…")}
      </div>
    );
  }

  if (!data) {
    return (
      <div role="alert" className="yz-notice yz-notice-warning">
        {error ?? tr("读取配置来源失败", "Failed to load config source")}
      </div>
    );
  }

  const { configSource, envConfig } = data;
  const storedConfigSource = data.storedConfigSource ?? configSource;
  const activeEnvSummary = envConfig.effectiveSource === "project" ? envConfig.project : envConfig.global;
  const envLabel = envConfig.effectiveSource === "project"
    ? tr("项目 .env", "Project .env")
    : envConfig.effectiveSource === "global"
      ? tr("全局 ~/.inkos/.env", "Global ~/.inkos/.env")
      : null;
  const envDetected = envConfig.project.detected || envConfig.global.detected;

  return (
    <section aria-label={tr("LLM 配置来源", "LLM config source")} className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-[13px] font-medium text-foreground">{tr("LLM 配置来源", "LLM config source")}</span>
          <span className="text-muted-foreground">
            {tr("砚舟运行时：", "Yanzhou runtime:")}
            <span className="text-foreground"> {tr("使用服务页配置和砚舟密钥", "uses service page config and Yanzhou keys")}</span>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void switchSource("studio")}
            disabled={saving !== null || importing || configSource === "studio"}
            className="yz-btn yz-btn-outline h-7 text-xs"
          >
            {saving === "studio" ? tr("切换中…", "Switching…") : tr("使用砚舟配置", "Use Yanzhou config")}
          </button>
          {envDetected && activeEnvSummary.hasApiKey ? (
            <button
              type="button"
              onClick={() => void importEnvConfig()}
              disabled={saving !== null || importing}
              className="yz-btn yz-btn-secondary h-7 text-xs"
            >
              {importing ? tr("导入中…", "Importing…") : tr("导入检测到的配置", "Import detected config")}
            </button>
          ) : null}
        </div>
      </div>

      {storedConfigSource === "env" ? (
        <div className="yz-notice yz-notice-warning mt-2">
          {tr(
            "检测到旧配置标记为 `.env` 优先。砚舟运行时不会使用它；CLI、daemon 和部署环境仍可按 env 覆盖层使用。",
            "A legacy setting marks `.env` as preferred. The Yanzhou runtime ignores it; CLI, daemon, and deployment environments may still use the env override layer.",
          )}
        </div>
      ) : null}

      {envDetected ? (
        <div className="mt-2 space-y-1 rounded-md bg-well px-3 py-2 text-xs leading-5 text-muted-foreground">
          <div className="text-foreground">
            {tr("检测到 LLM 环境变量覆盖：", "Detected LLM environment variable override:")}
            <span className="font-medium"> {envLabel ?? tr("已检测到但未定位来源", "detected but source not located")}</span>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-0.5 font-mono">
            {activeEnvSummary.baseUrl ? <span className="break-all">Base URL: {activeEnvSummary.baseUrl}</span> : null}
            {activeEnvSummary.model ? <span className="break-all">Model: {activeEnvSummary.model}</span> : null}
            {activeEnvSummary.provider ? <span>Provider: {activeEnvSummary.provider}</span> : null}
            <span>API Key: {activeEnvSummary.hasApiKey ? tr("已设置", "set") : tr("未设置", "not set")}</span>
          </div>
          <div>
            {tr(
              "当前虽然检测到 .env，但砚舟和 Agent 请求不会直接使用这套覆盖；点击“导入检测到的配置”后，会把它保存为砚舟服务配置。",
              "A .env override was detected, but Yanzhou and agent requests do not use it directly. Click “Import detected config” to save it as Yanzhou service config.",
            )}
          </div>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="mt-2 text-xs text-danger-text">{error}</div>
      ) : null}
    </section>
  );
}
