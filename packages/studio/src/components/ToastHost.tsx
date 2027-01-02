import { useEffect } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, X } from "lucide-react";
import { useUiFeedbackStore, type ToastItem } from "../store/ui-feedback";
import { tr } from "../lib/app-language";

const DEFAULT_DURATION_MS = 3500;
const ERROR_DURATION_MS = 6500;

function ToastCard({ toast, onDismiss }: { readonly toast: ToastItem; readonly onDismiss: (id: string) => void }) {
  const duration = toast.durationMs ?? (toast.kind === "progress" ? 0 : toast.kind === "error" ? ERROR_DURATION_MS : DEFAULT_DURATION_MS);
  useEffect(() => {
    if (!duration || duration <= 0) return;
    const timer = window.setTimeout(() => onDismiss(toast.id), duration);
    return () => window.clearTimeout(timer);
  }, [duration, onDismiss, toast.id]);

  const icon = toast.kind === "success"
    ? <CheckCircle2 size={16} className="text-[var(--color-status-success-text)] shrink-0 mt-0.5" aria-hidden="true" />
    : toast.kind === "error"
      ? <AlertCircle size={16} className="text-danger-text shrink-0 mt-0.5" aria-hidden="true" />
      : toast.kind === "progress"
        ? <Loader2 size={16} className="text-ink-accent shrink-0 mt-0.5 animate-spin" aria-hidden="true" />
        : <Info size={16} className="text-ink-accent shrink-0 mt-0.5" aria-hidden="true" />;

  const openAction = () => {
    if (!toast.action) return;
    if (toast.action.href) {
      window.location.hash = toast.action.href.replace(/^#/, "");
    } else {
      toast.action.onClick?.();
    }
    onDismiss(toast.id);
  };

  return (
    <div
      role={toast.kind === "error" ? "alert" : "status"}
      data-testid="ui-toast"
      data-kind={toast.kind}
      className="toast-enter pointer-events-auto flex w-full items-start gap-2.5 rounded-lg border border-[var(--color-border-default)] bg-popover px-3 py-2.5 shadow-[var(--shadow-popover)] text-[13px]"
    >
      {icon}
      <div className="min-w-0 flex-1">
        <div className="font-medium text-foreground leading-snug break-words">{toast.title}</div>
        {toast.detail && <div className="mt-0.5 text-xs text-muted-foreground leading-relaxed break-words line-clamp-3">{toast.detail}</div>}
        {toast.action && (
          <button
            type="button"
            onClick={openAction}
            className="mt-1.5 text-xs font-medium text-ink-accent hover:underline underline-offset-4"
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label={tr("关闭提示", "Dismiss notification")}
        onClick={() => onDismiss(toast.id)}
        className="p-1 -m-0.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors shrink-0"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

/** 全局提示容器：锚定在右下角状态栏上方，绝不遮挡顶栏与右侧 AI 面板标签。 */
export function ToastHost() {
  const toasts = useUiFeedbackStore((state) => state.toasts);
  const dismiss = useUiFeedbackStore((state) => state.dismiss);
  return (
    <div className="pointer-events-none fixed bottom-10 right-4 z-[80] flex w-[min(340px,calc(100vw-24px))] flex-col items-stretch gap-2">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
      ))}
    </div>
  );
}
