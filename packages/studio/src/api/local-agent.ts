export const LOCAL_AGENT_SERVICE_ID = "local-agent";
export const LOCAL_AGENT_LABEL = "本机 Agent 内核";

export interface LocalAgentKernelCapability {
  readonly supported: boolean;
  readonly options?: ReadonlyArray<string>;
  readonly applied?: string;
  readonly note?: string;
}

export interface LocalAgentKernelInfo {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly command?: string;
  readonly modes?: ReadonlyArray<string>;
  readonly recommendedMode?: string;
  readonly supportsModel?: boolean;
  readonly models?: ReadonlyArray<string>;
  readonly note?: string;
  readonly recommended?: boolean;
  readonly streaming?: "delta" | "message" | "final" | "unknown";
  readonly reasoningEffort?: LocalAgentKernelCapability;
  readonly usage?: "kernel" | "estimated" | "unknown";
  readonly quota?: "kernel" | "unsupported";
}

export interface LocalAgentStatus {
  readonly configured: boolean;
  readonly mode?: string;
  readonly preset?: string;
  readonly label?: string;
  readonly command?: string;
  readonly model?: string;
  readonly available?: boolean;
  /** 最近一次运行由内核确认的能力信息（未运行时仅静态推断）。 */
  readonly capabilities?: {
    readonly streaming?: "delta" | "message" | "final" | "unknown";
    readonly reasoningEffort?: LocalAgentKernelCapability;
    readonly usage?: "kernel" | "estimated" | "unknown";
    readonly quota?: "kernel" | "unsupported";
  };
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
  readonly timing?: {
    readonly startedAt: number;
    readonly firstEventAt: number;
    readonly firstTextAt: number;
    readonly completedAt: number;
    readonly durationMs: number;
  };
}

export interface LocalAgentRunOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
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
  discover?(): Promise<{ readonly kernels: ReadonlyArray<LocalAgentKernelInfo> }>;
  run(prompt: string, options?: { readonly signal?: AbortSignal; readonly reasoningEffort?: string; readonly onEvent?: (event: LocalAgentRunEvent) => void; readonly maxTokens?: number }): Promise<string>;
  runDetailed?(prompt: string, options?: LocalAgentRunOptions): Promise<LocalAgentDetailedResult>;
  test?(input?: Record<string, unknown>): Promise<{
    readonly ok: boolean;
    readonly text?: string;
    readonly error?: string;
    readonly ms?: number;
    readonly timing?: { readonly startedAt: number; readonly firstEventAt?: number; readonly firstTextAt?: number; readonly completedAt: number; readonly durationMs: number };
  }>;
  dispose?(): void;
}

export function isLocalAgentServiceId(service: unknown): boolean {
  return service === LOCAL_AGENT_SERVICE_ID;
}
