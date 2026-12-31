"use client";

import { cn } from "@/lib/utils";
import type { ElementType } from "react";
import { memo } from "react";

export interface TextShimmerProps {
  children: string;
  as?: ElementType;
  className?: string;
  duration?: number;
  spread?: number;
}

/**
 * Static "working" text label. Uses text color instead of an infinite background-position
 * sweep so streaming states cause zero per-frame repaint/compositing work and respect
 * both OS and in-app reduced-motion settings by construction.
 */
const ShimmerComponent = ({
  children,
  as: Component = "p",
  className,
}: TextShimmerProps) => {
  return (
    <Component className={cn("inline-block text-muted-foreground", className)}>
      {children}
    </Component>
  );
};

export const Shimmer = memo(ShimmerComponent);
