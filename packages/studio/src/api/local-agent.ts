export const LOCAL_AGENT_SERVICE_ID = "local-agent";
export const LOCAL_AGENT_LABEL = "本机 Agent 内核";

export interface LocalAgentKernelInfo {
  readonly id: string;
  readonly label: string;
  readonly available: boolean;
  readonly command?: string;
  readonly modes?: ReadonlyArray<string>;
  readonly supportsModel?: boolean;
  readonly models?: ReadonlyArray<string>;
  readonly note?: string;
  readonly recommended?: boolean;
}

export interface LocalAgentStatus {
  readonly configured: boolean;
  readonly mode?: string;
  readonly preset?: string;
  readonly label?: string;
  readonly command?: string;
  readonly model?: string;
  readonly available?: boolean;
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
  run(prompt: string, options?: { readonly signal?: AbortSignal }): Promise<string>;
  test?(): Promise<{ readonly ok: boolean; readonly text?: string; readonly error?: string }>;
}

export function isLocalAgentServiceId(service: unknown): boolean {
  return service === LOCAL_AGENT_SERVICE_ID;
}
