import { create } from "zustand";

export type RunPhaseKey =
  | "idle"
  | "submitting"
  | "received"
  | "queued"
  | "initializing_kernel"
  | "session_ready"
  | "preparing_context"
  | "waiting_model"
  | "generating"
  | "checking"
  | "saving"
  | "reconnecting"
  | "completed"
  | "cancelled"
  | "error";

export const RUN_PHASE_LABEL: Record<RunPhaseKey, { readonly zh: string; readonly en: string }> = {
  idle: { zh: "空闲", en: "Idle" },
  submitting: { zh: "正在提交", en: "Submitting" },
  received: { zh: "已接收", en: "Received" },
  queued: { zh: "正在排队", en: "Queued" },
  initializing_kernel: { zh: "正在初始化内核", en: "Starting kernel" },
  session_ready: { zh: "内核已就绪", en: "Kernel ready" },
  preparing_context: { zh: "正在准备上下文", en: "Preparing context" },
  waiting_model: { zh: "正在等待模型", en: "Waiting for model" },
  generating: { zh: "正在生成", en: "Generating" },
  checking: { zh: "正在检查", en: "Reviewing" },
  saving: { zh: "正在保存", en: "Saving" },
  reconnecting: { zh: "等待重连", en: "Reconnecting" },
  completed: { zh: "已完成", en: "Completed" },
  cancelled: { zh: "已取消", en: "Cancelled" },
  error: { zh: "执行失败", en: "Failed" },
};

export interface RunQuotaPool {
  readonly name: string;
  readonly primary?: { readonly usedPercent?: number; readonly remainingPercent?: number; readonly windowMinutes?: number; readonly resetsAt?: string | number } | null;
  readonly secondary?: { readonly usedPercent?: number; readonly remainingPercent?: number; readonly windowMinutes?: number; readonly resetsAt?: string | number } | null;
}

export interface RunQuotaSnapshot {
  readonly supported: boolean;
  readonly reason?: string;
  readonly plan?: string;
  readonly primary?: { readonly usedPercent?: number; readonly remainingPercent?: number; readonly windowMinutes?: number; readonly resetsAt?: string | number };
  readonly secondary?: { readonly usedPercent?: number; readonly remainingPercent?: number; readonly windowMinutes?: number; readonly resetsAt?: string | number };
  readonly pools?: ReadonlyArray<RunQuotaPool>;
  readonly remaining?: number | string;
  readonly unit?: string;
  readonly resetsAt?: string;
  readonly updatedAt?: string | number;
}

export interface RunMeta {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  readonly usageSource?: "actual" | "estimated" | "kernel";
  readonly model?: string;
  readonly service?: string;
  readonly stopReason?: string;
  readonly truncated?: boolean;
  readonly reasoningRequested?: string;
  readonly reasoningApplied?: string;
  readonly reasoningSupported?: boolean;
  readonly reasoningOptions?: ReadonlyArray<string>;
  readonly reasoningError?: string;
  readonly firstThinkingAt?: number;
  readonly firstTextAt?: number;
  readonly firstEventAt?: number;
  readonly completedAt?: number;
  readonly durationMs?: number;
  readonly kernel?: string;
  readonly kernelSessionId?: string;
  readonly contextWindow?: number;
  readonly quota?: RunQuotaSnapshot;
  readonly timing?: {
    readonly startedAt?: number;
    readonly firstEventAt?: number;
    readonly firstTextAt?: number;
    readonly completedAt?: number;
    readonly durationMs?: number;
  };
}

export interface RunStatus {
  readonly sessionId: string;
  readonly phase: RunPhaseKey;
  readonly label: string;
  readonly detail?: string;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly meta?: RunMeta;
}

interface RunStatusState {
  readonly runs: Readonly<Record<string, RunStatus>>;
  setPhase(sessionId: string, phase: RunPhaseKey, options?: { readonly label?: string; readonly detail?: string; readonly startedAt?: number; readonly reset?: boolean }): void;
  mergeMeta(sessionId: string, meta: RunMeta): void;
  finish(sessionId: string, outcome: "completed" | "cancelled" | "error", detail?: string): void;
  clear(sessionId: string): void;
}

const MAX_TRACKED_SESSIONS = 12;

export const useRunStatusStore = create<RunStatusState>()((set) => ({
  runs: {},
  setPhase: (sessionId, phase, options) => set((state) => {
    const previous = state.runs[sessionId];
    const now = Date.now();
    const shouldReset = Boolean(options?.reset);
    const next: RunStatus = {
      sessionId,
      phase,
      label: options?.label ?? "",
      ...(options?.detail ? { detail: options.detail } : {}),
      startedAt: shouldReset || !previous ? options?.startedAt ?? now : previous.startedAt,
      updatedAt: now,
      ...(!shouldReset && previous?.meta ? { meta: previous.meta } : {}),
    };
    const runs = { ...state.runs, [sessionId]: next };
    const keys = Object.keys(runs);
    if (keys.length > MAX_TRACKED_SESSIONS) {
      const oldest = keys
        .filter((key) => key !== sessionId)
        .sort((a, b) => runs[a]!.updatedAt - runs[b]!.updatedAt)
        .slice(0, keys.length - MAX_TRACKED_SESSIONS);
      for (const key of oldest) delete runs[key];
    }
    return { runs };
  }),
  mergeMeta: (sessionId, meta) => set((state) => {
    const previous = state.runs[sessionId];
    if (!previous) return {};
    const merged: RunMeta = { ...(previous.meta ?? {}), ...meta };
    return { runs: { ...state.runs, [sessionId]: { ...previous, meta: merged, updatedAt: Date.now() } } };
  }),
  finish: (sessionId, outcome, detail) => set((state) => {
    const previous = state.runs[sessionId];
    if (!previous) {
      // 任务在页面未跟踪时完成（例如后台生产任务）：仍然记录终态以便状态栏展示。
      const now = Date.now();
      return {
        runs: {
          ...state.runs,
          [sessionId]: {
            sessionId,
            phase: outcome,
            label: "",
            ...(detail ? { detail } : {}),
            startedAt: now,
            updatedAt: now,
          },
        },
      };
    }
    const now = Date.now();
    return {
      runs: {
        ...state.runs,
        [sessionId]: {
          ...previous,
          phase: outcome,
          label: "",
          ...(detail ? { detail } : {}),
          updatedAt: now,
          meta: {
            ...(previous.meta ?? {}),
            completedAt: now,
            durationMs: Math.max(0, now - previous.startedAt),
          },
        },
      },
    };
  }),
  clear: (sessionId) => set((state) => {
    if (!state.runs[sessionId]) return {};
    const runs = { ...state.runs };
    delete runs[sessionId];
    return { runs };
  }),
}));
