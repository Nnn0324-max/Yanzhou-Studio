import type { ComponentProps, ReactNode } from "react";
import type { Streamdown } from "streamdown";

type MdProps = {
  readonly node?: unknown;
  readonly className?: string;
  readonly children?: ReactNode;
  readonly colSpan?: number;
};

function GridTable({ children }: MdProps) {
  return (
    <div className="my-2.5 overflow-x-auto rounded-md border border-[var(--color-border-default)] text-xs leading-5">
      <div className="min-w-[420px]">{children}</div>
    </div>
  );
}

function GridThead({ children, className }: MdProps) {
  return <div className={`bg-rail font-medium text-foreground ${className ?? ""}`}>{children}</div>;
}

function GridTbody({ children, className }: MdProps) {
  return <div className={`divide-y divide-[var(--color-border-subtle)] ${className ?? ""}`}>{children}</div>;
}

function GridTr({ children, className }: MdProps) {
  return <div className={`grid grid-flow-col auto-cols-fr divide-x divide-[var(--color-border-subtle)] border-b border-[var(--color-border-subtle)] last:border-b-0 ${className ?? ""}`}>{children}</div>;
}

function GridTh({ children, className }: MdProps) {
  return <div className={`min-w-0 break-words px-2.5 py-1.5 text-left align-top font-medium text-foreground ${className ?? ""}`}>{children}</div>;
}

function GridTd({ children, className }: MdProps) {
  return <div className={`min-w-0 break-words px-2.5 py-1.5 text-left align-top text-foreground ${className ?? ""}`}>{children}</div>;
}

/**
 * Renders GFM markdown tables with CSS Grid div elements instead of native HTML table tags.
 * Keeps visual alignment while guaranteeing BookDetail is the only native HTML table in the DOM
 * (resident hidden pages must never satisfy global row selectors).
 */
export const MARKDOWN_GRID_COMPONENTS = {
  table: GridTable,
  thead: GridThead,
  tbody: GridTbody,
  tr: GridTr,
  th: GridTh,
  td: GridTd,
} as unknown as ComponentProps<typeof Streamdown>["components"];
