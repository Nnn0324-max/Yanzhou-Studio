import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageHeader({
  title,
  count,
  meta,
  actions,
  className,
}: {
  readonly title: ReactNode;
  readonly count?: ReactNode;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-[var(--color-border-subtle)] pb-4 mb-2", className)}>
      <div className="min-w-0 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="truncate text-[22px] sm:text-[24px] font-semibold leading-[1.25] tracking-[-0.015em] text-foreground">{title}</h1>
        {count !== undefined && count !== null && count !== "" ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>
        ) : null}
        {meta ? <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">{meta}</div> : null}
      </div>
      {actions ? <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 shrink-0">{actions}</div> : null}
    </div>
  );
}

export function Section({
  title,
  hint,
  actions,
  children,
  className,
  headingId,
}: {
  readonly title?: ReactNode;
  readonly hint?: ReactNode;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  readonly headingId?: string;
}) {
  return (
    <section className={cn("min-w-0", className)}>
      {title || actions || hint ? (
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--color-border-subtle)] pb-2">
          <div className="min-w-0">
            {title ? <h2 id={headingId} className="text-[17px] font-semibold leading-[1.35] tracking-[-0.01em] text-foreground">{title}</h2> : null}
            {hint ? <p className="mt-1 text-xs leading-5 text-muted-foreground">{hint}</p> : null}
          </div>
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function Toolbar({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return <div className={cn("flex min-w-0 flex-wrap items-center gap-2", className)}>{children}</div>;
}

export function ToolbarDivider({ className }: { readonly className?: string }) {
  return <span aria-hidden="true" className={cn("mx-1 h-4 w-px shrink-0 bg-[var(--color-border-default)]", className)} />;
}

export type StatusTone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";

const STATUS_CLASS: Record<StatusTone, string> = {
  neutral: "bg-[var(--color-action-secondary)] text-[var(--color-text-secondary)]",
  accent: "bg-[var(--color-surface-selected)] text-[var(--color-text-accent)]",
  success: "bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)]",
  warning: "bg-[var(--color-status-warning-surface)] text-[var(--color-status-warning-text)]",
  danger: "bg-[var(--color-status-danger-surface)] text-[var(--color-status-danger-text)]",
  info: "bg-[var(--color-status-info-surface)] text-[var(--color-status-info-text)]",
};

export function StatusBadge({
  tone = "neutral",
  icon,
  children,
  className,
  ...rest
}: {
  readonly tone?: StatusTone;
  readonly icon?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
} & Record<string, unknown>) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-[4px] px-1.5 py-0.5 text-xs font-medium leading-[1.4]",
        STATUS_CLASS[tone],
        className,
      )}
      {...rest}
    >
      {icon}
      <span>{children}</span>
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  readonly icon?: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn("flex flex-col items-start justify-center gap-2 py-8 px-4 text-left", className)}>
      {icon ? <div className="text-muted-foreground" aria-hidden="true">{icon}</div> : null}
      <div className="text-[14px] font-medium text-foreground">{title}</div>
      {description ? <p className="max-w-prose text-xs leading-5 text-muted-foreground">{description}</p> : null}
      {action ? <div className="pt-1">{action}</div> : null}
    </div>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  required,
  children,
  className,
}: {
  readonly label: ReactNode;
  readonly htmlFor?: string;
  readonly hint?: ReactNode;
  readonly error?: ReactNode;
  readonly required?: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={htmlFor} className="mb-1.5 block text-xs font-medium leading-[1.4] text-[var(--color-text-secondary)]">
        {label}
        {required ? <span className="ml-1 text-danger-text" aria-hidden="true">*</span> : null}
      </label>
      {children}
      {error ? (
        <p role="alert" className="mt-1 text-xs leading-5 text-danger-text">{error}</p>
      ) : hint ? (
        <p className="mt-1 text-xs leading-5 text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

export function SkeletonRows({ count = 4, className }: { readonly count?: number; readonly className?: string }) {
  return (
    <div className={cn("space-y-2 py-3", className)} aria-busy="true" aria-label="加载中">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="h-9 w-full rounded-md bg-[var(--color-surface-sunken)]" />
      ))}
    </div>
  );
}
