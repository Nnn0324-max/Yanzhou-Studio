import { create } from "zustand";

export type ToastKind = "info" | "success" | "error" | "progress";

export interface ToastAction {
  readonly label: string;
  /** hash 路由（如 #/creation）或回调；二者择一。 */
  readonly href?: string;
  readonly onClick?: () => void;
}

export interface ToastItem {
  readonly id: string;
  readonly kind: ToastKind;
  readonly title: string;
  readonly detail?: string;
  readonly action?: ToastAction;
  readonly createdAt: number;
  /** durationMs：>0 自动消失；0 或省略表示 success/error 默认 6 秒、progress 需手动关闭。 */
  readonly durationMs?: number;
}

export interface FeedbackInput {
  readonly kind?: ToastKind;
  readonly title: string;
  readonly detail?: string;
  readonly action?: ToastAction;
  readonly durationMs?: number;
}

interface UiFeedbackState {
  readonly toasts: ReadonlyArray<ToastItem>;
  notify(input: FeedbackInput): string;
  dismiss(id: string): void;
  clear(): void;
}

const MAX_TOASTS = 4;

export const useUiFeedbackStore = create<UiFeedbackState>()((set) => ({
  toasts: [],
  notify: (input) => {
    const id = `toast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const toast: ToastItem = {
      id,
      kind: input.kind ?? "info",
      title: input.title,
      ...(input.detail ? { detail: input.detail } : {}),
      ...(input.action ? { action: input.action } : {}),
      createdAt: Date.now(),
      ...(typeof input.durationMs === "number" ? { durationMs: input.durationMs } : {}),
    };
    set((state) => ({ toasts: [...state.toasts.slice(-(MAX_TOASTS - 1)), toast] }));
    return id;
  },
  dismiss: (id) => set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
  clear: () => set({ toasts: [] }),
}));

/** 在 React 组件外触发提示（store / hooks 中也可直接调用）。 */
export function notify(input: FeedbackInput): string {
  return useUiFeedbackStore.getState().notify(input);
}
