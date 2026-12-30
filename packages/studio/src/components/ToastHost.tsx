import { useEffect } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, X } from "lucide-react";
import { useUiFeedbackStore, type ToastItem } from "../store/ui-feedback";
import { tr } from "../lib/app-language";

const DEFAULT_DURATION_MS = 6000;

function ToastCard({ toast, onDismiss }: { readonly toast: ToastItem; readonly onDismiss: (id: string) => void }) {
  const duration = toast.durationMs ?? (toast.kind === "progress" ? 0 : DEFAULT_DURATION_MS);
  useEffect(() => {
    if (!duration || duration <= 0) return;
    const timer = window.setTimeout(() => onDismiss(toast.id), duration);
    return () => window.clearTimeout(timer);
  }, [duration, onDismiss, toast.id]);

  const icon = toast.kind === "success"
    ? <CheckCircle2 size={16} className="text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
    : toast.kind === "error"
      ? <AlertCircle size={16} className="text-destructive shrink-0 mt-0.5" />
      : toast.kind === "progress"
        ? <Loader2 size={16} className="text-primary shrink-0 mt-0.5 animate-spin" />
        : <Info size={16} className="text-primary shrink-0 mt-0.5" />;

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
      className="toast-enter pointer-events-auto flex items-start gap-2.5 rounded-xl border border-border bg-card/95 px-3.5 py-3 shadow-lg max-w-sm text-sm"
    >
      {icon}
      <div className="min-w-0 flex-1">
        <div className="font-medium text-foreground leading-snug break-words">{toast.title}</div>
        {toast.detail && <div className="mt-0.5 text-xs text-muted-foreground leading-relaxed break-words line-clamp-3">{toast.detail}</div>}
        {toast.action && (
          <button
            type="button"
            onClick={openAction}
            className="mt-1.5 text-xs font-semibold text-primary hover:underline underline-offset-2"
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label={tr("关闭提示", "Dismiss notification")}
        onClick={() => onDismiss(toast.id)}
        className="p-1 -m-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-secondary/60 transition-colors shrink-0"
      >
        <X size={14} />
      </button>
    </div>
  );
}

/** 全局提示容器：常驻右上角（侧栏右侧），页面切换时不会丢失后台任务完成提示。 */
export function ToastHost() {
  const toasts = useUiFeedbackStore((state) => state.toasts);
  const dismiss = useUiFeedbackStore((state) => state.dismiss);
  return (
    <div className="pointer-events-none fixed top-4 right-4 z-[80] flex flex-col items-end gap-2" aria-live="polite">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
      ))}
    </div>
  );
}
