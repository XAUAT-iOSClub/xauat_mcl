// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmDialog } from '../../src/renderer/src/components/ui/confirm-dialog'

afterEach(() => {
  cleanup()
})

describe('ConfirmDialog', () => {
  it('renders dialog content and triggers confirm and cancel handlers', () => {
    const onConfirm = vi.fn()
    const onOpenChange = vi.fn()

    const view = render(
      createElement(ConfirmDialog, {
        open: true,
        onOpenChange,
        tone: 'destructive',
        title: '删除实例「测试」',
        description: '此操作不可恢复。',
        confirmLabel: '确认删除',
        onConfirm
      })
    )

    expect(view.getByRole('dialog')).toBeTruthy()
    expect(view.getByText('删除实例「测试」')).toBeTruthy()
    expect(view.getByText('此操作不可恢复。')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: '确认删除' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)

    fireEvent.click(view.getByRole('button', { name: '取消' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('prevents closing and disables buttons while busy', () => {
    const onConfirm = vi.fn()
    const onOpenChange = vi.fn()

    const view = render(
      createElement(ConfirmDialog, {
        open: true,
        onOpenChange,
        title: '正在执行修复',
        confirmLabel: '确认修复',
        busy: true,
        onConfirm
      })
    )

    const confirmButton = view.getByRole('button', { name: '确认修复' }) as HTMLButtonElement
    const cancelButton = view.getByRole('button', { name: '取消' }) as HTMLButtonElement
    expect(confirmButton.disabled).toBe(true)
    expect(cancelButton.disabled).toBe(true)
    expect(view.queryByRole('button', { name: '关闭弹窗' })).toBeNull()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onOpenChange).not.toHaveBeenCalled()
  })

  it('renders custom body children inside the modal', () => {
    const view = render(
      createElement(
        ConfirmDialog,
        {
          open: true,
          onOpenChange: vi.fn(),
          title: '删除存档「主世界」',
          confirmLabel: '确认删除',
          onConfirm: vi.fn()
        },
        createElement('span', null, '删除前自动创建备份')
      )
    )

    expect(view.getByText('删除前自动创建备份')).toBeTruthy()
  })
})
