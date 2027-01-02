import { useEffect } from "react";
import { AlertCircle, CheckCircle2, Info, Loader2, X } from "lucide-react";
import { useUiFeedbackStore, type ToastItem } from "../store/ui-feedback";
import { tr } from "../lib/app-language";

const DEFAULT_DURATION_MS = 3200;
const ERROR_DURATION_MS = 6000;

function ToastCard({ toast, onDismiss }: { readonly toast: ToastItem; readonly onDismiss: (id: string) => void }) {
  const duration = toast.durationMs ?? (toast.kind === "progress" ? 0 : toast.kind === "error" ? ERROR_DURATION_MS : DEFAULT_DURATION_MS);
  useEffect(() => {
    if (!duration || duration <= 0) return;
    const timer = window.setTimeout(() => onDismiss(toast.id), duration);
    return () => window.clearTimeout(timer);
  }, [duration, onDismiss, toast.id]);

  const icon = toast.kind === "success"
    ? <CheckCircle2 size={15} className="text-[var(--color-complete)] shrink-0" aria-hidden="true" />
    : toast.kind === "error"
      ? <AlertCircle size={15} className="text-danger-text shrink-0" aria-hidden="true" />
      : toast.kind === "progress"
        ? <Loader2 size={15} className="text-[var(--blue)] shrink-0 animate-spin" aria-hidden="true" />
        : <Info size={15} className="text-[var(--blue)] shrink-0" aria-hidden="true" />;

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
      className="yz-toast-pill-enter yz-island-popover pointer-events-auto inline-flex max-w-[min(560px,calc(100vw-32px))] items-center gap-2.5 rounded-full px-4 py-2 text-[13px] text-[var(--ink)]"
    >
      {icon}
      <div className="min-w-0 flex-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="font-medium leading-snug">{toast.title}</span>
        {toast.detail && (
          <span className="text-xs leading-snug text-[var(--sub)]" title={toast.detail}>
            {toast.detail}
          </span>
        )}
        {toast.action && (
          <button
            type="button"
            onClick={openAction}
            className="text-xs font-medium text-[var(--blue)] hover:underline underline-offset-4"
          >
            {toast.action.label}
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label={tr("关闭提示", "Dismiss notification")}
        onClick={() => onDismiss(toast.id)}
        className="inline-flex size-5 items-center justify-center rounded-full text-[var(--sub)] hover:bg-[var(--soft)] hover:text-[var(--ink)] transition-colors shrink-0"
      >
        <X size={12} aria-hidden="true" />
      </button>
    </div>
  );
}

/** 全局提示容器：位于顶部居中分段控件下方且避开稿纸顶边线（top-[74px]），绝不遮挡页签或骑线。 */
export function ToastHost() {
  const toasts = useUiFeedbackStore((state) => state.toasts);
  const dismiss = useUiFeedbackStore((state) => state.dismiss);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed top-[74px] left-1/2 z-[95] -translate-x-1/2 flex flex-col items-center gap-2">
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismiss} />
      ))}
    </div>
  );
}
