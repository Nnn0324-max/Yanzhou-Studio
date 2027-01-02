import { useCallback, useMemo, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  Play,
  Terminal,
  Wrench,
} from "lucide-react";
import { fetchJson, useApi } from "../hooks/use-api";
import { tr } from "../lib/app-language";

type ClientTabKey = "claudeDesktop" | "cursor" | "opencode" | "antigravity";

interface McpItemSummary {
  readonly name: string;
  readonly description?: string;
  readonly uri?: string;
  readonly uriTemplate?: string;
  readonly mimeType?: string;
}

interface McpInfoPayload {
  readonly name: string;
  readonly version: string;
  readonly protocolVersion: string;
  readonly endpointPath: string;
  readonly root: string;
  readonly localAgentAvailable: boolean;
  readonly tools: ReadonlyArray<McpItemSummary>;
  readonly resources: ReadonlyArray<McpItemSummary>;
  readonly resourceTemplates?: ReadonlyArray<McpItemSummary>;
  readonly prompts: ReadonlyArray<McpItemSummary>;
  readonly clientConfigs: Record<ClientTabKey, unknown>;
}

interface SelfTestState {
  readonly status: "idle" | "running" | "pass" | "fail";
  readonly latencyMs?: number;
  readonly toolCount?: number;
  readonly serverInfo?: string;
  readonly error?: string;
}

interface JsonRpcEnvelope {
  readonly result?: {
    readonly serverInfo?: { readonly name?: string; readonly version?: string };
    readonly protocolVersion?: string;
    readonly tools?: ReadonlyArray<unknown>;
  };
  readonly error?: { readonly code?: number; readonly message?: string };
}

const CLIENT_TABS: ReadonlyArray<{ readonly key: ClientTabKey; readonly label: string }> = [
  { key: "claudeDesktop", label: "Claude Desktop" },
  { key: "cursor", label: "Cursor" },
  { key: "opencode", label: "OpenCode" },
  { key: "antigravity", label: "Antigravity" },
];

export function McpServerCard() {
  const { data, loading, error } = useApi<McpInfoPayload>("/mcp/info");
  const [activeClient, setActiveClient] = useState<ClientTabKey>("claudeDesktop");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [selfTest, setSelfTest] = useState<SelfTestState>({ status: "idle" });

  const httpUrl = useMemo(() => {
    const endpoint = data?.endpointPath ?? "/api/v1/mcp";
    if (typeof window !== "undefined" && window.location?.origin) {
      return `${window.location.origin}${endpoint}`;
    }
    return `http://localhost:4569${endpoint}`;
  }, [data?.endpointPath]);

  const stdioCommand = useMemo(() => {
    const root = data?.root ?? ".";
    const sep = root.includes("\\") ? "\\" : "/";
    const scriptPath = `${root.replace(/[\\/]+$/, "")}${sep}desktop${sep}mcp-server.cjs`;
    return `node "${scriptPath}" --workspace "${root}"`;
  }, [data?.root]);

  const configSnippet = useMemo(() => {
    const raw = data?.clientConfigs?.[activeClient];
    return raw ? JSON.stringify(raw, null, 2) : "{}";
  }, [data?.clientConfigs, activeClient]);

  const copyText = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }, []);

  const runSelfTest = useCallback(async () => {
    setSelfTest({ status: "running" });
    const started = performance.now();
    try {
      const initRes = await fetchJson<JsonRpcEnvelope>("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "yanzhou-studio-selftest", version: "1.0.0" },
          },
        }),
      });
      if (initRes.error) {
        throw new Error(initRes.error.message || `JSON-RPC ${initRes.error.code ?? "error"}`);
      }

      const toolsRes = await fetchJson<JsonRpcEnvelope>("/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/list",
          params: {},
        }),
      });
      if (toolsRes.error) {
        throw new Error(toolsRes.error.message || `JSON-RPC ${toolsRes.error.code ?? "error"}`);
      }

      const latencyMs = Math.max(1, Math.round(performance.now() - started));
      const toolCount = Array.isArray(toolsRes.result?.tools) ? toolsRes.result.tools.length : 0;
      const serverName = initRes.result?.serverInfo?.name ?? "yanzhou-studio-mcp";
      const serverVersion = initRes.result?.serverInfo?.version ?? "";
      setSelfTest({
        status: "pass",
        latencyMs,
        toolCount,
        serverInfo: serverVersion ? `${serverName} v${serverVersion}` : serverName,
      });
    } catch (err) {
      setSelfTest({
        status: "fail",
        latencyMs: Math.max(1, Math.round(performance.now() - started)),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, []);

  if (loading && !data) {
    return (
      <section
        aria-label={tr("MCP 服务接口", "MCP Server")}
        className="rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] p-4 text-xs text-muted-foreground"
      >
        <div className="flex items-center gap-2">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>{tr("正在加载 MCP 服务信息…", "Loading MCP server info…")}</span>
        </div>
      </section>
    );
  }

  if (error && !data) {
    return (
      <section
        role="alert"
        aria-label={tr("MCP 服务接口", "MCP Server")}
        className="yz-notice yz-notice-warning"
      >
        {tr("读取 MCP 服务信息失败：", "Failed to load MCP server info: ")}
        {error}
      </section>
    );
  }

  if (!data) return null;

  const resourceTemplates = data.resourceTemplates ?? [];

  return (
    <section
      aria-label={tr("MCP 服务接口", "MCP Server")}
      className="space-y-4 rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Terminal className="h-4 w-4 text-[var(--color-text-accent)]" />
            <h3 className="text-[14px] font-semibold text-foreground">
              {tr("MCP 服务接口", "MCP Server")}
            </h3>
            <span className="rounded bg-[var(--color-surface-sunken)] px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              v{data.version}
            </span>
            <span
              className={
                data.localAgentAvailable
                  ? "rounded bg-[var(--color-status-success-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-status-success-text)]"
                  : "rounded bg-[var(--color-status-warning-surface)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--color-status-warning-text)]"
              }
            >
              {data.localAgentAvailable
                ? tr("本机 Agent 已接入", "Local Agent Ready")
                : tr("仅工作区模式", "Workspace Only")}
            </span>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            {tr(
              "让 Claude Desktop、Cursor、OpenCode、Antigravity 等外部 AI 客户端直接读写作品、章节、真相文件与本机 Agent 内核。",
              "Allow Claude Desktop, Cursor, OpenCode, and Antigravity to access books, chapters, truth files, and local agent kernels.",
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void runSelfTest()}
          disabled={selfTest.status === "running"}
          className="yz-btn yz-btn-primary h-8 gap-1.5 px-3 text-xs"
        >
          {selfTest.status === "running" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          <span>{selfTest.status === "running" ? tr("自检中…", "Checking…") : tr("一键自检 MCP", "Self-Check MCP")}</span>
        </button>
      </div>

      {selfTest.status === "pass" ? (
        <div
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-status-success-surface)] px-3 py-2 text-xs text-[var(--color-status-success-text)]"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span className="font-medium">{tr("自检通过", "Self-check passed")}</span>
          <span className="font-mono">{selfTest.serverInfo}</span>
          <span>{tr(`${selfTest.toolCount} 个工具`, `${selfTest.toolCount} tools`)}</span>
          <span className="font-mono">{selfTest.latencyMs} ms</span>
        </div>
      ) : null}

      {selfTest.status === "fail" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-status-danger-surface)] px-3 py-2 text-xs text-[var(--color-status-danger-text)]"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span className="font-medium">{tr("自检失败：", "Self-check failed: ")}</span>
          <span className="break-all">{selfTest.error}</span>
          {selfTest.latencyMs ? <span className="font-mono">({selfTest.latencyMs} ms)</span> : null}
        </div>
      ) : null}

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-sunken)] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">
              {tr("HTTP 端点（Streamable HTTP）", "HTTP Endpoint (Streamable HTTP)")}
            </span>
            <button
              type="button"
              onClick={() => void copyText("http", httpUrl)}
              className="yz-btn yz-btn-ghost h-6 gap-1 px-2 text-[11px]"
            >
              {copiedKey === "http" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{copiedKey === "http" ? tr("已复制", "Copied") : tr("复制", "Copy")}</span>
            </button>
          </div>
          <code className="block break-all font-mono text-xs text-foreground">{httpUrl}</code>
        </div>

        <div className="space-y-1.5 rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-sunken)] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-muted-foreground">
              {tr("Stdio 命令（独立子进程）", "Stdio Command (Standalone)")}
            </span>
            <button
              type="button"
              onClick={() => void copyText("stdio", stdioCommand)}
              className="yz-btn yz-btn-ghost h-6 gap-1 px-2 text-[11px]"
            >
              {copiedKey === "stdio" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
              <span>{copiedKey === "stdio" ? tr("已复制", "Copied") : tr("复制", "Copy")}</span>
            </button>
          </div>
          <code className="block break-all font-mono text-xs text-foreground">{stdioCommand}</code>
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={tr("客户端配置模板", "Client config templates")}>
            {CLIENT_TABS.map((tab) => {
              const isActive = activeClient === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveClient(tab.key)}
                  className={
                    isActive
                      ? "rounded-md bg-[var(--color-surface-selected)] px-2.5 py-1 text-xs font-medium text-[var(--color-text-accent)]"
                      : "rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:bg-[var(--color-action-secondary)] hover:text-foreground"
                  }
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void copyText(`config:${activeClient}`, configSnippet)}
            className="yz-btn yz-btn-outline h-7 gap-1 px-2.5 text-xs"
          >
            {copiedKey === `config:${activeClient}` ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{copiedKey === `config:${activeClient}` ? tr("已复制配置", "Config Copied") : tr("复制 JSON", "Copy JSON")}</span>
          </button>
        </div>

        <pre className="max-h-56 overflow-auto rounded-md border border-[var(--color-border-subtle)] bg-[var(--color-surface-sunken)] p-3 font-mono text-[11px] leading-5 text-foreground">
          {configSnippet}
        </pre>
      </div>

      <div className="border-t border-[var(--color-border-subtle)] pt-3">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex w-full items-center justify-between gap-2 text-left text-xs text-foreground hover:text-[var(--color-text-accent)]"
          aria-expanded={expanded}
        >
          <span className="flex items-center gap-2 font-medium">
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <Wrench className="h-3.5 w-3.5 text-muted-foreground" />
            <span>
              {tr(
                `能力清单：${data.tools.length} 工具 · ${data.resources.length} 资源（${resourceTemplates.length} 模板） · ${data.prompts.length} 提示词`,
                `Capabilities: ${data.tools.length} tools · ${data.resources.length} resources (${resourceTemplates.length} templates) · ${data.prompts.length} prompts`,
              )}
            </span>
          </span>
          <span className="font-mono text-[11px] text-muted-foreground">
            {expanded ? tr("收起", "Collapse") : tr("展开", "Expand")}
          </span>
        </button>

        {expanded ? (
          <div className="mt-3 space-y-3 text-xs">
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-muted-foreground">
                {tr("工具（Tools）", "Tools")} ({data.tools.length})
              </div>
              <div className="grid gap-1.5 md:grid-cols-2">
                {data.tools.map((tool) => (
                  <div
                    key={tool.name}
                    className="rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2.5 py-2"
                  >
                    <div className="font-mono text-[11px] font-medium text-foreground">{tool.name}</div>
                    {tool.description ? (
                      <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{tool.description}</div>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-muted-foreground">
                  {tr("资源与模板（Resources）", "Resources & Templates")}
                </div>
                <div className="space-y-1.5">
                  {data.resources.map((res) => (
                    <div
                      key={res.uri ?? res.name}
                      className="rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2.5 py-1.5"
                    >
                      <div className="break-all font-mono text-[11px] text-foreground">{res.uri}</div>
                      {res.description ? <div className="text-[11px] text-muted-foreground">{res.description}</div> : null}
                    </div>
                  ))}
                  {resourceTemplates.map((tpl) => (
                    <div
                      key={tpl.uriTemplate ?? tpl.name}
                      className="rounded border border-dashed border-[var(--color-border-default)] bg-[var(--color-surface-base)] px-2.5 py-1.5"
                    >
                      <div className="break-all font-mono text-[11px] text-foreground">{tpl.uriTemplate}</div>
                      {tpl.description ? <div className="text-[11px] text-muted-foreground">{tpl.description}</div> : null}
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-muted-foreground">
                  {tr("提示词（Prompts）", "Prompts")} ({data.prompts.length})
                </div>
                <div className="space-y-1.5">
                  {data.prompts.map((prompt) => (
                    <div
                      key={prompt.name}
                      className="rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface-base)] px-2.5 py-1.5"
                    >
                      <div className="font-mono text-[11px] font-medium text-foreground">{prompt.name}</div>
                      {prompt.description ? <div className="text-[11px] text-muted-foreground">{prompt.description}</div> : null}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
