import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "../lib/utils";

export interface SegmentedPillOption<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly title?: string;
  readonly href?: string;
}

/**
 * 胶囊分段控件（水上浮岛风格）：
 * 选中底块随当前选项平滑滑动（250ms cubic-bezier(.2,.8,.2,1)），不画生硬分割线。
 */
export function SegmentedPill<T extends string>({
  options,
  value,
  onChange,
  variant = "island",
  size = "md",
  ariaLabel,
  className,
}: {
  readonly options: ReadonlyArray<SegmentedPillOption<T>>;
  readonly value: T;
  readonly onChange: (next: T) => void;
  readonly variant?: "island" | "soft";
  readonly size?: "sm" | "md";
  readonly ariaLabel?: string;
  readonly className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<T, HTMLElement>>(new Map());
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    const measure = () => {
      const container = containerRef.current;
      const activeEl = itemRefs.current.get(value);
      if (!container || !activeEl) return;
      const cRect = container.getBoundingClientRect();
      const aRect = activeEl.getBoundingClientRect();
      setIndicator({
        left: aRect.left - cRect.left,
        width: aRect.width,
        ready: true,
      });
    };

    measure();
    if (typeof ResizeObserver === "undefined" || !containerRef.current) return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [value, options]);

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "relative inline-flex items-center gap-1 rounded-full p-1 select-none",
        variant === "island"
          ? "yz-island yz-island-pill"
          : "bg-[var(--soft)]",
        className,
      )}
    >
      {indicator.ready && indicator.width > 0 && (
        <span
          aria-hidden="true"
          className="yz-seg-indicator pointer-events-none absolute top-1 bottom-1 left-0"
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
          }}
        />
      )}

      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            ref={(el) => {
              if (el) itemRefs.current.set(opt.id, el);
              else itemRefs.current.delete(opt.id);
            }}
            type="button"
            role="tab"
            aria-selected={active}
            title={opt.title}
            data-testid={`seg-tab-${opt.id}`}
            onClick={() => onChange(opt.id)}
            className={cn(
              "relative z-10 inline-flex items-center justify-center rounded-full whitespace-nowrap transition-colors duration-150",
              size === "sm" ? "h-8 px-3.5 text-[13px]" : "h-8 px-4 text-[13.5px]",
              active
                ? "font-medium text-[var(--ink)]"
                : "text-[var(--sub)] hover:text-[var(--ink)]",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
