import { CircleAlert, CircleCheck, Info, X } from 'lucide'
import { StaticLucideIcon } from './AppIcon'

export interface ToastMessage {
  id: number
  kind: 'info' | 'success' | 'warning' | 'error'
  text: string
}

export interface ToastBannerProps {
  toast: ToastMessage | null
  onDismiss: () => void
}

export function ToastBanner({ toast, onDismiss }: ToastBannerProps): React.JSX.Element | null {
  if (!toast) return null

  const icon =
    toast.kind === 'error' || toast.kind === 'warning'
      ? CircleAlert
      : toast.kind === 'success'
        ? CircleCheck
        : Info
  const accentClass =
    toast.kind === 'error'
      ? 'text-destructive'
      : toast.kind === 'warning'
        ? 'text-warning'
        : toast.kind === 'success'
          ? 'text-success'
          : 'text-primary'

  return (
    <div
      role={toast.kind === 'error' ? 'alert' : 'status'}
      aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}
      className="pointer-events-auto glass-popover flex items-center gap-2.5 px-4 py-2.5 max-w-[460px] text-[13px] text-foreground"
    >
      <StaticLucideIcon icon={icon} size={16} className={`shrink-0 ${accentClass}`} />
      <span className="leading-snug break-words">{toast.text}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="关闭提示"
        className="ml-1 shrink-0 rounded-full p-1 text-secondary-warm hover:text-foreground surface-tint-hover transition-[background-color,color] duration-150 cursor-pointer"
      >
        <StaticLucideIcon icon={X} size={14} />
      </button>
    </div>
  )
}
