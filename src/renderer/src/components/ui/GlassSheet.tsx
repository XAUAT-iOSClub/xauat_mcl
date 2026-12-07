import type { HTMLAttributes, ReactNode } from 'react'

export interface GlassSheetProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'stage' | 'widget' | 'popover'
  children: ReactNode
}

const VARIANT_CLASSES: Record<NonNullable<GlassSheetProps['variant']>, string> = {
  stage: 'glass-stage',
  widget: 'glass-widget',
  popover: 'glass-popover'
}

export function GlassSheet({
  variant = 'widget',
  className = '',
  children,
  ...rest
}: GlassSheetProps): React.JSX.Element {
  return (
    <div className={`${VARIANT_CLASSES[variant]} ${className}`} {...rest}>
      {children}
    </div>
  )
}
