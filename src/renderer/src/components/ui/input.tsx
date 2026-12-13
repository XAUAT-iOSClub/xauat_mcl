import type { ComponentProps } from 'react'
import { cn } from '@renderer/lib/utils'

function Input({ className, type, ...props }: ComponentProps<'input'>): React.JSX.Element {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'flex h-9 w-full min-w-0 rounded-full border border-[var(--xauat-border-subtle)] bg-background/70 px-4 text-[13px] text-foreground shadow-[var(--xauat-input-shadow)] outline-none transition-[border-color,box-shadow,background-color] duration-150 selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-55 aria-invalid:border-destructive',
        className
      )}
      {...props}
    />
  )
}

export { Input }
