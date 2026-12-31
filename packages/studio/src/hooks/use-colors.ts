import type { Theme } from "./use-theme";

/**
 * 纯表现层类名映射：保持既有全部 key 不变，统一映射到新设计令牌类。
 * 不含业务状态、不读取接口。
 */
export function useColors(_theme: Theme) {
  return {
    card: "border border-[var(--color-border-default)] bg-[var(--color-surface-raised)] rounded-lg transition-colors",
    cardStatic: "border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] rounded-lg",
    surface: "bg-[var(--color-surface-raised)]",
    muted: "text-muted-foreground",
    subtle: "text-muted-foreground text-xs",
    link: "text-ink-accent hover:underline underline-offset-4 cursor-pointer",
    input: "bg-[var(--color-surface-raised)] border border-[var(--color-border-strong)] text-foreground placeholder:text-muted-foreground rounded-md",
    btnPrimary: "inline-flex items-center justify-center gap-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary-hover text-xs font-medium px-3 py-1.5",
    btnSecondary: "inline-flex items-center justify-center gap-1.5 rounded-md bg-secondary text-secondary-foreground hover:bg-secondary-hover text-xs font-medium px-3 py-1.5",
    btnSuccess: "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)] text-xs font-medium px-3 py-1.5",
    btnDanger: "inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--color-action-destructive)] text-[var(--color-text-on-destructive)] hover:bg-[var(--color-action-destructive-hover)] text-xs font-medium px-3 py-1.5",
    tableHeader: "bg-[var(--color-surface-sidebar)] text-muted-foreground text-xs font-medium",
    tableDivide: "divide-y divide-[var(--color-border-subtle)]",
    tableHover: "hover:bg-[var(--color-action-secondary)]/50 transition-colors",
    error: "border border-[var(--color-border-subtle)] bg-[var(--color-status-danger-surface)] text-[var(--color-status-danger-text)] rounded-md",
    info: "border border-[var(--color-border-subtle)] bg-[var(--color-status-info-surface)] text-[var(--color-status-info-text)] rounded-md",
    code: "bg-well text-foreground font-mono rounded px-1 py-0.5 text-xs",
    active: "text-[var(--color-status-success-text)]",
    paused: "text-[var(--color-status-warning-text)]",
    mono: "font-mono text-xs",
    accent: "text-ink-accent",
  };
}
