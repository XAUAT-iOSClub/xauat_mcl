// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GameRunSummary, SessionSummary, TaskSnapshot } from '../../src/shared/dto'
import type { BusinessError } from '../../src/shared/errors'
import type { IpcResult } from '../../src/shared/ipc'
import { useGameRun } from '../../src/renderer/src/features/useGameRun'
import { useIpcAction } from '../../src/renderer/src/features/useIpcAction'
import { useIpcQuery } from '../../src/renderer/src/features/useIpcQuery'
import { restoreSessionOnce } from '../../src/renderer/src/features/useLauncherQueries'
import { useTaskFeed } from '../../src/renderer/src/features/useTaskFeed'

type TaskListener = (snapshot: TaskSnapshot) => void
type RunListener = (summary: GameRunSummary) => void

function task(
  id: string,
  revision: number,
  createdAt: string,
  status: TaskSnapshot['status'] = 'running'
): TaskSnapshot {
  return {
    id,
    type: 'install-local',
    target: { instanceName: id },
    status,
    stage: status === 'succeeded' ? 'done' : 'downloading',
    progress: { completedBytes: 0, completedFiles: 0 },
    revision,
    createdAt,
    updatedAt: createdAt
  }
}

function run(runId: string, state: GameRunSummary['state'], startedAt: string): GameRunSummary {
  return { runId, instanceId: 'instance-1', state, startedAt }
}

const FAILURE: BusinessError = {
  code: 'DOWNLOAD_FAILED',
  message: '下载失败。',
  stage: 'download',
  retryable: true,
  nextActions: ['retry', 'reload']
}

function installTaskApi(list: () => Promise<IpcResult<TaskSnapshot[]>>): {
  emit(snapshot: TaskSnapshot): void
  listenerCount(): number
} {
  const listeners: TaskListener[] = []
  const subscribe = vi.fn((listener: TaskListener) => {
    listeners.push(listener)
    return () => {
      const index = listeners.indexOf(listener)
      if (index >= 0) listeners.splice(index, 1)
    }
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { tasks: { list: vi.fn(list), subscribe } } as unknown as Window['api']
  })
  return {
    emit: (snapshot) => {
      for (const listener of [...listeners]) listener(snapshot)
    },
    listenerCount: () => listeners.length
  }
}

function installGameApi(getRun: () => Promise<IpcResult<GameRunSummary | null>>): {
  emit(summary: GameRunSummary): void
  listenerCount(): number
} {
  const listeners: RunListener[] = []
  const subscribe = vi.fn((listener: RunListener) => {
    listeners.push(listener)
    return () => {
      const index = listeners.indexOf(listener)
      if (index >= 0) listeners.splice(index, 1)
    }
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { game: { getRun: vi.fn(getRun), subscribe } } as unknown as Window['api']
  })
  return {
    emit: (summary) => {
      for (const listener of [...listeners]) listener(summary)
    },
    listenerCount: () => listeners.length
  }
}

beforeEach(() => {
  Object.defineProperty(window, 'api', { configurable: true, value: undefined })
})

afterEach(() => {
  cleanup()
})

describe('useTaskFeed', () => {
  it('merges pending events with the snapshot and drops stale revisions', async () => {
    let resolveList!: (value: IpcResult<TaskSnapshot[]>) => void
    const pendingList = new Promise<IpcResult<TaskSnapshot[]>>((resolve) => {
      resolveList = resolve
    })
    const api = installTaskApi(() => pendingList)
    const first = task('task-a', 1, '2026-01-01T00:00:02.000Z')
    const second = task('task-b', 3, '2026-01-01T00:00:01.000Z')

    const { result, unmount } = renderHook(() => useTaskFeed())
    expect(result.current.loading).toBe(true)

    act(() => api.emit({ ...first, revision: 2 }))

    await act(async () => {
      resolveList({ ok: true, value: [first, second] })
      await pendingList
    })
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.tasks?.map((item) => [item.id, item.revision])).toEqual([
      ['task-a', 2],
      ['task-b', 3]
    ])

    act(() => api.emit({ ...second, revision: 4, status: 'succeeded' }))
    expect(result.current.tasks?.[1]).toMatchObject({
      id: 'task-b',
      revision: 4,
      status: 'succeeded'
    })

    act(() => api.emit({ ...first, revision: 1 }))
    expect(result.current.tasks?.[0]).toMatchObject({ id: 'task-a', revision: 2 })
    expect(result.current.tasks).toHaveLength(2)

    unmount()
    expect(api.listenerCount()).toBe(0)
  })

  it('reloads the snapshot and replaces the subscription', async () => {
    const list = vi
      .fn<() => Promise<IpcResult<TaskSnapshot[]>>>()
      .mockResolvedValueOnce({ ok: true, value: [task('task-a', 1, '2026-01-01T00:00:01.000Z')] })
      .mockResolvedValueOnce({ ok: true, value: [] })
    const api = installTaskApi(list)

    const { result, unmount } = renderHook(() => useTaskFeed())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.tasks).toHaveLength(1)
    expect(api.listenerCount()).toBe(1)

    act(() => result.current.reload())
    await waitFor(() => expect(result.current.tasks).toEqual([]))
    expect(list).toHaveBeenCalledTimes(2)
    expect(api.listenerCount()).toBe(1)

    unmount()
    expect(api.listenerCount()).toBe(0)
  })
})

describe('useGameRun', () => {
  it('keeps the newest state for a run and ignores older runs', async () => {
    const initial = run('run-1', 'starting', '2026-01-01T00:00:00.000Z')
    const api = installGameApi(async () => ({ ok: true, value: initial }))

    const { result, unmount } = renderHook(() => useGameRun())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.run).toEqual(initial)

    act(() => api.emit(run('run-1', 'running', initial.startedAt)))
    expect(result.current.run?.state).toBe('running')

    act(() => api.emit(run('run-1', 'exited', initial.startedAt)))
    expect(result.current.run?.state).toBe('exited')

    act(() => api.emit(run('run-1', 'starting', initial.startedAt)))
    expect(result.current.run?.state).toBe('exited')

    act(() => api.emit(run('run-2', 'starting', '2026-01-01T01:00:00.000Z')))
    expect(result.current.run?.runId).toBe('run-2')

    act(() => api.emit(run('run-3', 'running', '2026-01-01T00:30:00.000Z')))
    expect(result.current.run?.runId).toBe('run-2')

    unmount()
    expect(api.listenerCount()).toBe(0)
  })
})

describe('restoreSessionOnce', () => {
  it('shares one restore request and allows a retry after a rejection', async () => {
    const session: SessionSummary = { profiles: [], valid: true, persistence: 'memory' }
    let fail!: (error: Error) => void
    const firstResult = new Promise<IpcResult<SessionSummary>>((_, reject) => {
      fail = reject
    })
    const restore = vi
      .fn<() => Promise<IpcResult<SessionSummary>>>()
      .mockReturnValueOnce(firstResult)
      .mockResolvedValueOnce({ ok: true, value: session })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { auth: { restore } } as unknown as Window['api']
    })

    const first = restoreSessionOnce()
    const second = restoreSessionOnce()
    expect(restore).toHaveBeenCalledTimes(1)
    fail(new Error('network down'))
    await expect(first).rejects.toThrow('network down')
    await expect(second).rejects.toThrow('network down')

    await expect(restoreSessionOnce()).resolves.toEqual({ ok: true, value: session })
    expect(restore).toHaveBeenCalledTimes(2)
  })
})

describe('useIpcQuery', () => {
  it('loads a value and maps business errors to Chinese action labels', async () => {
    const okLoader = vi.fn(async () => ({ ok: true as const, value: 'one' }))
    const success = renderHook(() => useIpcQuery(okLoader))
    await waitFor(() => expect(success.result.current.loading).toBe(false))
    expect(success.result.current.value).toBe('one')
    expect(success.result.current.error).toBeNull()
    success.unmount()

    const failingLoader = vi.fn(async (): Promise<IpcResult<string>> => ({
      ok: false,
      error: FAILURE
    }))
    const failed = renderHook(() => useIpcQuery(failingLoader))
    await waitFor(() => expect(failed.result.current.loading).toBe(false))
    expect(failed.result.current.value).toBeNull()
    expect(failed.result.current.error).toBe('下载失败。 [DOWNLOAD_FAILED]（可尝试：重试、刷新）')
    failed.unmount()
  })

  it('reloads after a failure and clears the previous error', async () => {
    const loader = vi
      .fn<() => Promise<IpcResult<string>>>()
      .mockResolvedValueOnce({ ok: false, error: FAILURE })
      .mockResolvedValueOnce({ ok: true, value: 'recovered' })

    const { result } = renderHook(() => useIpcQuery(loader))
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.error).not.toBeNull()

    act(() => result.current.reload())
    await waitFor(() => expect(result.current.value).toBe('recovered'))
    expect(result.current.error).toBeNull()
    expect(loader).toHaveBeenCalledTimes(2)
  })
})

describe('useIpcAction', () => {
  it('tracks pending state, unwraps results and exposes mapped failures', async () => {
    const { result } = renderHook(() => useIpcAction())

    let resolveAction!: (value: IpcResult<number>) => void
    const pendingAction = new Promise<IpcResult<number>>((resolve) => {
      resolveAction = resolve
    })
    let successful!: Promise<number>
    act(() => {
      successful = result.current.run(() => pendingAction)
    })
    expect(result.current.pending).toBe(true)
    resolveAction({ ok: true, value: 7 })
    await act(async () => {
      await expect(successful).resolves.toBe(7)
    })
    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(result.current.error).toBeNull()

    await act(async () => {
      await expect(
        result.current.run(async () => ({ ok: false as const, error: FAILURE }))
      ).rejects.toMatchObject({ detail: FAILURE })
    })
    expect(result.current.error).toBe('下载失败。 [DOWNLOAD_FAILED]（可尝试：重试、刷新）')

    act(() => result.current.clearError())
    expect(result.current.error).toBeNull()
  })
})
