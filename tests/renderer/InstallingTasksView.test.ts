// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  InstallingTasksHero,
  InstallingTasksSidebarList
} from '../../src/renderer/src/components/InstallingTasksView'
import { isActiveInstanceInstallTask } from '../../src/renderer/src/components/layout/taskLabels'
import type { TaskSnapshot } from '../../src/shared/dto'

function makeTask(overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    id: 'task-install-1',
    type: 'create-instance',
    target: { instanceName: 'Fabric 1.21.5' },
    status: 'running',
    stage: 'downloading',
    progress: {
      completedBytes: 24 * 1024 * 1024,
      totalBytes: 60 * 1024 * 1024,
      completedFiles: 40,
      totalFiles: 100,
      percent: 40
    },
    source: 'mirror',
    revision: 3,
    createdAt: '2026-12-07T12:00:00.000Z',
    updatedAt: '2026-12-07T12:00:05.000Z',
    ...overrides
  }
}

afterEach(() => {
  cleanup()
})

describe('isActiveInstanceInstallTask', () => {
  it('matches queued and running instance install tasks only', () => {
    expect(isActiveInstanceInstallTask(makeTask({ status: 'queued' }))).toBe(true)
    expect(isActiveInstanceInstallTask(makeTask({ status: 'running' }))).toBe(true)
    expect(
      isActiveInstanceInstallTask(makeTask({ type: 'install-local', status: 'running' }))
    ).toBe(true)
    expect(isActiveInstanceInstallTask(makeTask({ type: 'java-install', status: 'running' }))).toBe(
      false
    )
    expect(isActiveInstanceInstallTask(makeTask({ status: 'succeeded' }))).toBe(false)
    expect(isActiveInstanceInstallTask(makeTask({ status: 'failed' }))).toBe(false)
  })
})

describe('InstallingTasksHero', () => {
  it('renders live download progress, metrics, and cancel action', () => {
    const onCancel = vi.fn()
    const onOpenTaskCenter = vi.fn()
    const onCreateAnother = vi.fn()
    const view = render(
      createElement(InstallingTasksHero, {
        tasks: [makeTask()],
        onCancel,
        onOpenTaskCenter,
        onCreateAnother
      })
    )

    expect(view.getByText('正在下载并安装游戏实例')).toBeTruthy()
    expect(view.getByText('Fabric 1.21.5')).toBeTruthy()
    expect(view.getByText('40%')).toBeTruthy()
    expect(view.getByText(/40\/100 文件/)).toBeTruthy()
    expect(view.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40')

    fireEvent.click(view.getByRole('button', { name: '取消 Fabric 1.21.5' }))
    expect(onCancel).toHaveBeenCalledWith('task-install-1')

    fireEvent.click(view.getByRole('button', { name: '查看任务队列' }))
    expect(onOpenTaskCenter).toHaveBeenCalledTimes(1)
  })

  it('renders indeterminate progress when percent is not available yet', () => {
    const view = render(
      createElement(InstallingTasksHero, {
        tasks: [
          makeTask({
            stage: 'resolving',
            progress: { completedBytes: 0, completedFiles: 0 }
          })
        ],
        onCancel: vi.fn(),
        onOpenTaskCenter: vi.fn(),
        onCreateAnother: vi.fn()
      })
    )

    expect(view.getByText('准备中')).toBeTruthy()
    expect(view.getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull()
  })

  it('shows formatted download speed only during downloading stage', () => {
    const view = render(
      createElement(InstallingTasksHero, {
        tasks: [
          makeTask({
            stage: 'downloading',
            progress: {
              completedBytes: 24 * 1024 * 1024,
              totalBytes: 60 * 1024 * 1024,
              completedFiles: 40,
              totalFiles: 100,
              percent: 40,
              bytesPerSecond: Math.round(12.5 * 1024 * 1024)
            }
          })
        ],
        onCancel: vi.fn(),
        onOpenTaskCenter: vi.fn(),
        onCreateAnother: vi.fn()
      })
    )
    expect(view.getByText(/12\.5 MB\/s/)).toBeTruthy()

    view.rerender(
      createElement(InstallingTasksHero, {
        tasks: [
          makeTask({
            stage: 'installing',
            progress: {
              completedBytes: 60 * 1024 * 1024,
              totalBytes: 60 * 1024 * 1024,
              completedFiles: 100,
              totalFiles: 100,
              percent: 100,
              bytesPerSecond: Math.round(12.5 * 1024 * 1024)
            }
          })
        ],
        onCancel: vi.fn(),
        onOpenTaskCenter: vi.fn(),
        onCreateAnother: vi.fn()
      })
    )
    expect(view.queryByText(/MB\/s/)).toBeNull()
  })
})

describe('InstallingTasksSidebarList', () => {
  it('shows active downloads in the instance sidebar and opens task center on click', () => {
    const onOpenTaskCenter = vi.fn()
    const view = render(
      createElement(InstallingTasksSidebarList, {
        tasks: [makeTask()],
        onOpenTaskCenter
      })
    )

    expect(view.getByText('正在下载（1）')).toBeTruthy()
    expect(view.getByText('Fabric 1.21.5')).toBeTruthy()
    fireEvent.click(view.getByText('Fabric 1.21.5'))
    expect(onOpenTaskCenter).toHaveBeenCalledTimes(1)
  })
})
