import type { ReactNode } from 'react'
import { AlertTriangle, HelpCircle, Trash2 } from 'lucide'
import { StaticLucideIcon } from './AppIcon'
import { Button } from './button'
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle
} from './modal'

export type ConfirmDialogTone = 'default' | 'destructive' | 'warning'

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: ReactNode
  children?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  tone?: ConfirmDialogTone
  busy?: boolean
  onConfirm: () => void | Promise<void>
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  confirmLabel = '确认',
  cancelLabel = '取消',
  tone = 'default',
  busy = false,
  onConfirm
}: ConfirmDialogProps): React.JSX.Element {
  const icon = tone === 'destructive' ? Trash2 : tone === 'warning' ? AlertTriangle : HelpCircle
  const iconWrapClass =
    tone === 'destructive'
      ? 'bg-destructive/12 text-destructive'
      : tone === 'warning'
        ? 'bg-warning/15 text-warning'
        : 'surface-tint text-brand'

  const handleOpenChange = (nextOpen: boolean): void => {
    if (busy && !nextOpen) return
    onOpenChange(nextOpen)
  }

  return (
    <Modal open={open} onOpenChange={handleOpenChange}>
      <ModalContent
        size="sm"
        showCloseButton={!busy}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault()
        }}
        onPointerDownOutside={(event) => {
          if (busy) event.preventDefault()
        }}
      >
        <div className="flex items-start gap-3.5">
          <div
            className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${iconWrapClass}`}
          >
            <StaticLucideIcon icon={icon} size={17} />
          </div>
          <ModalHeader className="min-w-0 flex-1">
            <ModalTitle>{title}</ModalTitle>
            {description ? <ModalDescription>{description}</ModalDescription> : null}
          </ModalHeader>
        </div>

        {children ? <div className="mt-4">{children}</div> : null}

        <ModalFooter>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => handleOpenChange(false)}
          >
            {cancelLabel}
          </Button>
          <Button
            type="button"
            variant={tone === 'destructive' ? 'destructive' : 'default'}
            size="sm"
            disabled={busy}
            onClick={() => void onConfirm()}
          >
            {confirmLabel}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  )
}
