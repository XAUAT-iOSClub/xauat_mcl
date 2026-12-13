import type { ComponentProps } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { X } from 'lucide'
import { cn } from '@renderer/lib/utils'
import { StaticLucideIcon } from './AppIcon'

function Modal(props: ComponentProps<typeof DialogPrimitive.Root>): React.JSX.Element {
  return <DialogPrimitive.Root data-slot="modal" {...props} />
}

function ModalTrigger(props: ComponentProps<typeof DialogPrimitive.Trigger>): React.JSX.Element {
  return <DialogPrimitive.Trigger data-slot="modal-trigger" {...props} />
}

function ModalPortal(props: ComponentProps<typeof DialogPrimitive.Portal>): React.JSX.Element {
  return <DialogPrimitive.Portal data-slot="modal-portal" {...props} />
}

function ModalClose(props: ComponentProps<typeof DialogPrimitive.Close>): React.JSX.Element {
  return <DialogPrimitive.Close data-slot="modal-close" {...props} />
}

function ModalOverlay({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Overlay>): React.JSX.Element {
  return (
    <DialogPrimitive.Overlay
      data-slot="modal-overlay"
      className={cn(
        'fixed inset-0 z-[60] bg-black/28 backdrop-blur-xs data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 duration-150',
        className
      )}
      {...props}
    />
  )
}

export type ModalSize = 'sm' | 'md' | 'lg'

const MODAL_SIZE_CLASSES: Record<ModalSize, string> = {
  sm: 'max-w-[420px]',
  md: 'max-w-[520px]',
  lg: 'max-w-[680px]'
}

export interface ModalContentProps extends ComponentProps<typeof DialogPrimitive.Content> {
  size?: ModalSize
  showCloseButton?: boolean
  closeLabel?: string
}

function ModalContent({
  className,
  children,
  size = 'sm',
  showCloseButton = true,
  closeLabel = '关闭弹窗',
  ...props
}: ModalContentProps): React.JSX.Element {
  return (
    <ModalPortal>
      <ModalOverlay />
      <DialogPrimitive.Content
        data-slot="modal-content"
        className={cn(
          'glass-popover fixed top-1/2 left-1/2 z-[60] flex w-[calc(100vw-32px)] max-h-[85vh] -translate-x-1/2 -translate-y-1/2 flex-col p-5 text-foreground outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 duration-150',
          MODAL_SIZE_CLASSES[size],
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <DialogPrimitive.Close
            type="button"
            aria-label={closeLabel}
            className="absolute top-4 right-4 rounded-full p-1.5 text-secondary-warm transition-colors hover:text-foreground surface-tint-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 cursor-pointer"
          >
            <StaticLucideIcon icon={X} size={16} />
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </ModalPortal>
  )
}

function ModalHeader({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="modal-header"
      className={cn('flex flex-col gap-1.5 pr-7', className)}
      {...props}
    />
  )
}

function ModalTitle({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Title>): React.JSX.Element {
  return (
    <DialogPrimitive.Title
      data-slot="modal-title"
      className={cn('text-[16px] font-semibold leading-snug text-foreground', className)}
      {...props}
    />
  )
}

function ModalDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>): React.JSX.Element {
  return (
    <DialogPrimitive.Description
      data-slot="modal-description"
      className={cn('text-[13px] leading-relaxed text-secondary-warm', className)}
      {...props}
    />
  )
}

function ModalBody({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="modal-body"
      className={cn('mt-4 min-h-0 flex-1 overflow-y-auto warm-scroll', className)}
      {...props}
    />
  )
}

function ModalFooter({ className, ...props }: ComponentProps<'div'>): React.JSX.Element {
  return (
    <div
      data-slot="modal-footer"
      className={cn('mt-5 flex items-center justify-end gap-2', className)}
      {...props}
    />
  )
}

export {
  Modal,
  ModalBody,
  ModalClose,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  ModalPortal,
  ModalTitle,
  ModalTrigger
}
