import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "group/badge inline-flex min-h-5 w-fit shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-[4px] border border-transparent px-1.5 py-0.5 text-xs font-medium leading-[1.3] [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-[var(--color-surface-selected)] text-ink-accent",
        secondary: "bg-secondary text-secondary-foreground",
        destructive: "bg-[var(--color-status-danger-surface)] text-danger-text",
        success: "bg-[var(--color-status-success-surface)] text-[var(--color-status-success-text)]",
        warning: "bg-[var(--color-status-warning-surface)] text-[var(--color-status-warning-text)]",
        outline: "border-[var(--color-border-default)] text-foreground",
        ghost: "bg-transparent text-muted-foreground",
        link: "h-auto bg-transparent p-0 text-ink-accent underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  })
}

export { Badge, badgeVariants }
