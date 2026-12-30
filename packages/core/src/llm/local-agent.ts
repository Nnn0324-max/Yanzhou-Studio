/**
 * 本机 Agent 模型通道。
 *
 * 砚舟把用户已经安装并登录的本机 Agent（DSH、OpenCode、Codex 等）当作
 * 一个不消耗平台 API Key 的模型服务。真正的进程调用由桌面端实现，这里只
 * 定义核心层与桌面端之间的窄接口，以及提示词/工具调用的适配逻辑。
 */

export const LOCAL_AGENT_SERVICE = "local-agent";
export const LOCAL_AGENT_DEFAULT_MODEL = "auto";
/** 仅用于满足配置 schema 的占位地址；本机 Agent 请求不会访问它。 */
export const LOCAL_AGENT_BASE_URL = "http://127.0.0.1:9/v1";
/** pi-ai 模型对象上的标记，guardedPiStream 据此分流。 */
export const LOCAL_AGENT_PI_BASE_URL = "local-agent://current";

export type UsageSource = "kernel" | "estimated" | "actual" | "unknown";

export interface LocalAgentUsage {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly reasoningOutputTokens?: number;
  readonly totalTokens?: number;
  /** kernel = 内核真实回传；estimated = 工作台按文本估算；actual = 平台 API 回传；unknown = 未知。 */
  readonly source?: UsageSource;
}

export type LocalAgentStopReason = "end_turn" | "max_tokens" | "cancelled" | "error" | (string & {});

export type LocalAgentEvent =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "thinking_delta"; readonly text: string }
  | { readonly type: "phase"; readonly phase: string; readonly label?: string }
  | { readonly type: "tool"; readonly id?: string; readonly name: string; readonly status: string };

export interface LocalAgentCapabilities {
  readonly supportsStreaming: boolean;
  readonly supportsUsage: boolean;
  readonly supportsQuota: boolean;
  readonly supportsReasoningEffort: boolean;
  readonly supportsSessionReuse: boolean;
  readonly supportsCancellation: boolean;
  readonly supportsModelSelection: boolean;
  readonly supportsContextUsage: boolean;
  readonly streamingMode: "delta" | "message" | "final";
  readonly sessionReuseMode: "none" | "process" | "thread";
  readonly source: "static" | "kernel";
}

export interface LocalAgentQuotaWindow {
  readonly usedPercent: number | null;
  readonly windowDurationMins: number | null;
  readonly resetsAt: string | number | null;
}

export interface LocalAgentQuota {
  readonly supported: boolean;
  readonly source: "static" | "kernel";
  readonly planType?: string | null;
  readonly ordinaryUsageAllowed?: boolean | null;
  readonly spendControlReached?: boolean | null;
  readonly rateLimitReachedType?: string | null;
  readonly primary?: LocalAgentQuotaWindow | null;
  readonly secondary?: LocalAgentQuotaWindow | null;
  readonly credits?: {
    readonly hasCredits: boolean | null;
    readonly unlimited: boolean | null;
    readonly balance: string | number | null;
  } | null;
  readonly updatedAt: number | null;
}

export interface LocalAgentTiming {
  readonly startedAt: number;
  readonly spawnMs?: number | null;
  readonly initMs?: number | null;
  readonly sessionNewMs?: number | null;
  readonly submitMs?: number | null;
  readonly firstEventAt: number | null;
  readonly firstTextAt: number | null;
  readonly completedAt: number;
  readonly durationMs: number;
}

export interface LocalAgentReasoningInfo {
  readonly requested?: string;
  readonly supported: boolean;
  readonly applied?: string;
  readonly options?: ReadonlyArray<string>;
  readonly error?: string;
}

export interface LocalAgentMeta {
  readonly stopReason?: string;
  readonly truncated?: boolean;
  readonly usageSource?: UsageSource;
  readonly rawUsage?: LocalAgentUsage;
  readonly kernelSessionId?: string;
  readonly kernel?: string;
  readonly mode?: string;
  readonly model?: string;
  readonly reasoning?: LocalAgentReasoningInfo;
  readonly timing?: LocalAgentTiming;
  readonly streamed?: boolean;
  readonly firstEventAt?: number | null;
  readonly firstTextAt?: number | null;
  readonly contextWindow?: number;
  readonly quota?: LocalAgentQuota;
  readonly capabilities?: LocalAgentCapabilities;
}

export interface LocalAgentRunInput {
  readonly prompt: string;
  readonly model: string;
  readonly signal?: AbortSignal;
  readonly maxTokens?: number;
  readonly reasoningEffort?: string;
  readonly sessionKey?: string;
  readonly onEvent?: (event: LocalAgentEvent) => void;
}

export type LocalAgentRunOptions = LocalAgentRunInput;

export interface LocalAgentRunOutput {
  readonly content: string;
  readonly usage?: LocalAgentUsage;
  readonly stopReason?: LocalAgentStopReason;
  readonly truncated?: boolean;
  readonly kernelSessionId?: string;
  readonly kernel?: string;
  readonly mode?: string;
  readonly model?: string;
  readonly cost?: { readonly amount: number; readonly currency: string };
  readonly streamed?: boolean;
  readonly contextWindow?: number;
  readonly quota?: LocalAgentQuota;
  readonly capabilities?: LocalAgentCapabilities;
  readonly reasoning?: LocalAgentReasoningInfo;
  readonly requestedReasoningEffort?: string;
  readonly appliedReasoningEffort?: string;
  readonly reasoningOptions?: ReadonlyArray<string>;
  readonly firstEventAt?: number | null;
  readonly firstTextAt?: number | null;
  readonly timing?: LocalAgentTiming;
}

export type LocalAgentRunResult = LocalAgentRunOutput;

export type LocalAgentRunner = (input: LocalAgentRunInput) => Promise<LocalAgentRunOutput>;

let localAgentRunner: LocalAgentRunner | null = null;

export function registerLocalAgentRunner(runner: LocalAgentRunner | null): void {
  localAgentRunner = runner;
}

export function getLocalAgentRunner(): LocalAgentRunner | null {
  return localAgentRunner;
}

export function isLocalAgentService(service: unknown): boolean {
  return service === LOCAL_AGENT_SERVICE;
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  let count = 0;
  for (const char of text) {
    count += char.codePointAt(0)! > 0xff ? 1 : 0.28;
  }
  return Math.max(1, Math.round(count));
}

export function estimateLocalAgentUsage(prompt: string, content: string): LocalAgentUsage {
  const promptTokens = estimateTokens(prompt);
  const completionTokens = estimateTokens(content);
  return { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, source: "estimated" };
}

/** 把 InkOS 的 system/user/assistant 消息拼成一次本机 Agent 提示词。 */
export function formatChatPrompt(messages: ReadonlyArray<{ readonly role: string; readonly content: string }>): string {
  const usable = messages.filter((message) => message.content.trim().length > 0);
  if (usable.length === 1 && usable[0]!.role === "user") return usable[0]!.content;
  if (usable.length === 2 && usable[0]!.role === "system" && usable[1]!.role === "user") {
    return `${usable[0]!.content.trim()}\n\n${usable[1]!.content.trim()}`;
  }
  return usable
    .map((message) => {
      const label = message.role === "system" ? "系统指令" : message.role === "assistant" ? "助手" : "用户";
      return `[${label}]\n${message.content.trim()}`;
    })
    .join("\n\n");
}

function tryParseObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      const first = parsed[0];
      return first && typeof first === "object" && !Array.isArray(first)
        ? first as Record<string, unknown>
        : null;
    }
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/**
 * 仅接受整条消息为 JSON 对象/数组，或整条消息仅为单个独立 ```json 代码块；
 * 避免自然语言回复中引用内联 JSON（如 `比如 {"tool":...}`）被误劫持为真实工具调用。
 */
function collectJsonCandidates(content: string): string[] {
  const trimmed = content.trim();
  if (!trimmed) return [];
  const candidates: string[] = [];
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    candidates.push(trimmed);
  }
  const standaloneFence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (standaloneFence?.[1]) {
    candidates.push(standaloneFence[1]);
  }
  return candidates;
}

function normalizeToolCall(
  candidate: Record<string, unknown>,
  allowedNames?: ReadonlySet<string>,
): { name: string; arguments: Record<string, unknown> } | null {
  let record = candidate;
  if (Array.isArray(record.tool_calls) && record.tool_calls.length > 0) {
    const first = record.tool_calls[0];
    if (first && typeof first === "object") record = first as Record<string, unknown>;
  }
  if (record.tool_call && typeof record.tool_call === "object") {
    record = record.tool_call as Record<string, unknown>;
  }
  if (record.function && typeof record.function === "object") {
    const fn = record.function as Record<string, unknown>;
    record = { ...record, name: record.name ?? fn.name, arguments: record.arguments ?? fn.arguments };
  }
  const rawName = record.name ?? record.tool ?? record.toolName;
  if (typeof rawName !== "string" || !rawName.trim()) return null;
  const name = rawName.trim();
  if (allowedNames && !allowedNames.has(name)) return null;
  let rawArguments = record.arguments ?? record.args ?? record.input ?? record.parameters;
  if (typeof rawArguments === "string") {
    const parsed = tryParseObject(rawArguments);
    rawArguments = parsed ?? {};
  }
  if (rawArguments === undefined || rawArguments === null) rawArguments = {};
  if (typeof rawArguments !== "object" || Array.isArray(rawArguments)) return null;
  return { name, arguments: rawArguments as Record<string, unknown> };
}

/**
 * 从本机 Agent 的文本输出里解析工具调用。支持：
 * {"tool":"name","arguments":{...}}、{"name":...}、{"tool_call":{...}}、
 * {"tool_calls":[...]} 以及 OpenAI 的 function 包装；也接受独立的 ```json 围栏。
 */
export function parseLocalAgentToolCall(
  content: string,
  allowedTools?: ReadonlyArray<string>,
): { name: string; arguments: Record<string, unknown> } | null {
  const allowedNames = allowedTools ? new Set(allowedTools) : undefined;
  for (const candidateText of collectJsonCandidates(content)) {
    const parsed = tryParseObject(candidateText);
    if (!parsed) continue;
    const normalized = normalizeToolCall(parsed, allowedNames);
    if (normalized) return normalized;
  }
  return null;
}
