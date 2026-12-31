import * as React from "react"

import { cn } from "@/lib/utils"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-16 w-full resize-y rounded-md border border-input bg-[var(--color-surface-raised)] px-2.5 py-2 text-[13px] leading-relaxed text-foreground transition-colors placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:bg-well disabled:opacity-60 aria-invalid:border-destructive",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
