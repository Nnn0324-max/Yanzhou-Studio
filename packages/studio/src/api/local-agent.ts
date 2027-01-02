export const LOCAL_AGENT_SERVICE_ID = "local-agent";
export const LOCAL_AGENT_LABEL = "本机 Agent 内核";

export interface LocalAgentKernelCapability {
  readonly supported: boolean;
  readonly options?: ReadonlyArray<string>;
  readonly default?: string;
  readonly applied?: string;
  readonly note?: string;
}

export interface LocalAgentCapabilities {
  readonly streaming?: "delta" | "message" | "final" | "unknown";
  readonly streamingMode?: "delta" | "message" | "final" | "unknown";
  readonly supportsStreaming?: boolean;
  readonly supportsUsage?: boolean;
  readonly supportsQuota?: boolean;
  readonly supportsReasoningEffort?: boolean;
  readonly supportsSessionReuse?: boolean;
  readonly supportsCancellation?: boolean;
  readonly supportsModelSelection?: boolean;
  readonly supportsContextUsage?: boolean;
  readonly reasoningEffort?: LocalAgentKernelCapability;
  readonly usage?: "kernel" | "estimated" | "unknown";
  readonly quota?: "kernel" | "unsupported" | "not_provided";
  readonly models?: ReadonlyArray<LocalAgentModelInfo | string>;
}

export interface LocalAgentQuotaWindow {
  readonly label?: string;
  readonly used?: number;
  readonly limit?: number;
  readonly remaining?: number;
  readonly unit?: string;
  readonly resetAt?: string;
  readonly resetsAt?: string;
  readonly percentUsed?: number;
}

export interface LocalAgentQuota {
  readonly supported: boolean;
  readonly source?: string;
  readonly reason?: string;
  readonly plan?: string;
  readonly remaining?: number;
  readonly limit?: number;
  readonly unit?: string;
  readonly resetsAt?: string;
  readonly updatedAt?: string | number;
  readonly windows?: ReadonlyArray<LocalAgentQuotaWindow>;
}

export interface LocalAgentTiming {
  readonly startedAt: number;
  readonly firstEventAt?: number | null;
  readonly firstTextAt?: number | null;
  readonly completedAt: number;
  readonly durationMs: number;
}

export interface LocalAgentModelInfo {
  readonly id: string;
  readonly name?: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly isDefault?: boolean;
  readonly reasoningOptions?: ReadonlyArray<string>;
  readonly reasoningDefault?: string;
  readonly contextWindow?: number;
}

export interface LocalAgentDiagnostics {
  readonly preset?: string;
  readonly mode?: string;
  readonly version?: string;
  readonly poolSize?: number;
  readonly activeChildren?: number;
  readonly pids?: ReadonlyArray<number>;
  readonly lastTiming?: LocalAgentTiming;
  readonly recentLatencies?: ReadonlyArray<number>;
}

export interface LocalAgentKernelInfo {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly command?: string;
  readonly version?: string;
  readonly modes?: ReadonlyArray<string>;
  readonly recommendedMode?: string;
  readonly supportsModel?: boolean;
  readonly models?: ReadonlyArray<LocalAgentModelInfo | string>;
  readonly reasoningOptions?: ReadonlyArray<string>;
  readonly reasoningDefault?: string;
  readonly note?: string;
  readonly recommended?: boolean;
  readonly streaming?: "delta" | "message" | "final" | "unknown";
  readonly reasoningEffort?: LocalAgentKernelCapability;
  readonly usage?: "kernel" | "estimated" | "unknown";
  readonly quota?: "kernel" | "unsupported" | "not_provided";
  readonly capabilities?: LocalAgentCapabilities;
}

export interface LocalAgentStatus {
  readonly configured: boolean;
  readonly mode?: string;
  readonly preset?: string;
  readonly label?: string;
  readonly command?: string;
  readonly model?: string;
  readonly available?: boolean;
  readonly version?: string;
  readonly reasoningEffort?: LocalAgentKernelCapability;
  readonly reasoningOptions?: ReadonlyArray<string>;
  readonly reasoningDefault?: string;
  readonly models?: ReadonlyArray<LocalAgentModelInfo | string>;
  readonly quota?: LocalAgentQuota;
  readonly lastTiming?: LocalAgentTiming;
  /** 最近一次运行由内核确认的能力信息（未运行时仅静态推断）。 */
  readonly capabilities?: LocalAgentCapabilities;
}

export type LocalAgentKernel = LocalAgentKernelInfo;
export type LocalAgentStatusInfo = LocalAgentStatus;

export interface LocalAgentTestResult {
  readonly ok: boolean;
  readonly text?: string;
  readonly error?: string;
  readonly ms?: number;
  readonly timing?: LocalAgentTiming;
  readonly capabilities?: LocalAgentCapabilities;
  readonly quota?: LocalAgentQuota;
  readonly model?: string;
  readonly mode?: string;
  readonly preset?: string;
}

export interface LocalAgentRunEvent {
  readonly type: "text_delta" | "thinking_delta" | "phase" | "tool";
  readonly text?: string;
  readonly phase?: string;
  readonly label?: string;
  readonly id?: string;
  readonly name?: string;
  readonly status?: string;
}

export interface LocalAgentDetailedResult {
  readonly content: string;
  readonly stopReason?: string;
  readonly truncated?: boolean;
  readonly usage?: {
    readonly promptTokens?: number;
    readonly completionTokens?: number;
    readonly totalTokens?: number;
    readonly source?: "kernel" | "estimated";
  };
  readonly kernelSessionId?: string;
  readonly cost?: { readonly amount: number; readonly currency: string };
  readonly streamed?: boolean;
  readonly kernel?: string;
  readonly model?: string;
  readonly reasoning?: {
    readonly requested?: string;
    readonly supported: boolean;
    readonly applied?: string;
    readonly options?: ReadonlyArray<string>;
    readonly error?: string;
  };
  readonly timing?: LocalAgentTiming;
}

export interface LocalAgentRunOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly model?: string;
  readonly maxTokens?: number;
  readonly reasoningEffort?: string;
  readonly sessionKey?: string;
  readonly onEvent?: (event: LocalAgentRunEvent) => void;
}

export interface LocalAgent {
  configure(input: {
    readonly mode?: unknown;
    readonly preset?: unknown;
    readonly args?: unknown;
    readonly model?: unknown;
    readonly command?: unknown;
  }): Promise<unknown>;
  status(): Promise<LocalAgentStatus>;
  discover?(options?: { readonly refresh?: boolean }): Promise<{ readonly kernels: ReadonlyArray<LocalAgentKernelInfo> }>;
  probeCapabilities?(input?: { readonly preset?: string; readonly mode?: string; readonly model?: string }): Promise<LocalAgentCapabilities>;
  getQuota?(options?: { readonly refresh?: boolean }): Promise<LocalAgentQuota>;
  getDiagnostics?(): Promise<LocalAgentDiagnostics> | LocalAgentDiagnostics;
  run(prompt: string, options?: { readonly signal?: AbortSignal; readonly model?: string; readonly reasoningEffort?: string; readonly onEvent?: (event: LocalAgentRunEvent) => void; readonly maxTokens?: number }): Promise<string>;
  runDetailed?(prompt: string, options?: LocalAgentRunOptions): Promise<LocalAgentDetailedResult>;
  test?(input?: Record<string, unknown>): Promise<LocalAgentTestResult>;
  dispose?(): void;
}

export function isLocalAgentServiceId(service: unknown): boolean {
  return service === LOCAL_AGENT_SERVICE_ID;
}
