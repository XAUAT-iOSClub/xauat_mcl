import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDataPaths, instancePath, taskFilePath, type DataPaths } from '../src/core/data/paths'
import { TaskManager, type TaskDefinition, type TaskRunner } from '../src/core/tasks/manager'
import type { TaskSnapshot, TaskStatus } from '../src/shared/dto'
import { businessError, type BusinessError } from '../src/shared/errors'

let root: string
let paths: DataPaths
let manager: TaskManager

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-tasks-'))
  paths = createDataPaths(root)
  manager = new TaskManager(paths)
})

afterEach(async () => {
  await manager.shutdown()
  await rm(root, { recursive: true, force: true })
})

function makeDefinition(
  runner: TaskRunner,
  overrides: Partial<TaskDefinition> = {}
): TaskDefinition {
  return {
    type: 'install-local',
    target: { instanceName: 'Demo Instance' },
    dedupeKey: `dedupe-${randomUUID()}`,
    runner,
    ...overrides
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

async function waitForStatus(
  target: TaskManager,
  taskId: string,
  status: TaskStatus
): Promise<TaskSnapshot> {
  const deadline = Date.now() + 5_000
  for (;;) {
    const snapshot = target.get(taskId)
    if (snapshot?.status === status) return snapshot
    if (Date.now() > deadline) {
      throw new Error(
        `task ${taskId} did not reach ${status}; current ${snapshot?.status ?? 'missing'}`
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

function cancelOnAbortRunner(code: 'DOWNLOAD_CANCELLED' | 'TASK_CANCELLED'): TaskRunner {
  return async (context) => {
    await new Promise<void>((resolve) => {
      if (context.signal.aborted) {
        resolve()
        return
      }
      context.signal.addEventListener('abort', () => resolve(), { once: true })
    })
    throw businessError(code)
  }
}

function instanceRecord(instanceId: string, installTaskId: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: instanceId,
    name: 'Recovered Pack',
    directory: instanceId,
    minecraftVersion: '1.20.1',
    loader: { type: 'fabric', version: '0.16.9' },
    java: { mode: 'auto' },
    source: { kind: 'local', fileName: 'pack.mrpack', sha256: 'd'.repeat(64) },
    installedAt: new Date().toISOString(),
    installTaskId,
    modCount: 0
  }
}

async function writeInstance(instanceId: string, installTaskId: string): Promise<void> {
  const directory = instancePath(paths, instanceId)
  await mkdir(join(directory, '.minecraft'), { recursive: true })
  await writeFile(
    join(directory, 'instance.json'),
    JSON.stringify(instanceRecord(instanceId, installTaskId)),
    'utf8'
  )
}

describe('TaskManager.create', () => {
  it('creates tasks and dedupes only active work by dedupeKey', async () => {
    const gate = deferred()
    const gatedRunner: TaskRunner = async () => {
      await gate.promise
      return { instanceId: 'inst-1' }
    }
    const reusedRunner = vi.fn(async () => undefined)

    const first = await manager.create(
      makeDefinition(gatedRunner, {
        dedupeKey: 'pack-demo',
        metadata: { packVersion: '1.0.0' }
      })
    )
    expect(first.reused).toBe(false)
    expect(first.snapshot.status).toBe('queued')
    expect(first.snapshot.stage).toBe('queued')
    expect(first.snapshot.revision).toBe(1)
    expect(manager.getDefinition(first.snapshot.id)?.dedupeKey).toBe('pack-demo')
    expect(manager.getDefinition(first.snapshot.id)?.metadata).toEqual({ packVersion: '1.0.0' })
    await waitForStatus(manager, first.snapshot.id, 'running')

    const second = await manager.create(makeDefinition(reusedRunner, { dedupeKey: 'pack-demo' }))
    expect(second.reused).toBe(true)
    expect(second.snapshot.id).toBe(first.snapshot.id)
    expect(reusedRunner).not.toHaveBeenCalled()

    gate.resolve()
    const completed = await waitForStatus(manager, first.snapshot.id, 'succeeded')
    expect(completed.stage).toBe('done')
    expect(completed.result).toEqual({ instanceId: 'inst-1' })

    const third = await manager.create(
      makeDefinition(async () => undefined, { dedupeKey: 'pack-demo' })
    )
    expect(third.reused).toBe(false)
    expect(third.snapshot.id).not.toBe(first.snapshot.id)
    await waitForStatus(manager, third.snapshot.id, 'succeeded')
  })

  it('publishes stage, progress, source, and revision updates to subscribers', async () => {
    const snapshots: TaskSnapshot[] = []
    const unsubscribe = manager.subscribe((snapshot) => snapshots.push(snapshot))
    const runner: TaskRunner = async (context) => {
      context.setStage('downloading')
      context.setProgress({
        completedBytes: 5,
        totalBytes: 10,
        completedFiles: 1,
        totalFiles: 2,
        percent: 50
      })
      context.setSource('official')
      context.setStage('verifying')
      return { instanceId: 'inst-progress' }
    }
    const { snapshot } = await manager.create(makeDefinition(runner))
    const done = await waitForStatus(manager, snapshot.id, 'succeeded')
    unsubscribe()

    expect(done.progress).toEqual({
      completedBytes: 5,
      totalBytes: 10,
      completedFiles: 1,
      totalFiles: 2,
      percent: 50
    })
    expect(done.source).toBe('official')
    expect(done.error).toBeUndefined()
    expect(done.result).toEqual({ instanceId: 'inst-progress' })
    expect(done.revision).toBeGreaterThan(4)
    expect(snapshots.length).toBeGreaterThanOrEqual(6)
    for (let index = 1; index < snapshots.length; index += 1) {
      expect(snapshots[index].revision).toBeGreaterThan(snapshots[index - 1].revision)
    }
  })

  it('runs tasks with distinct dedupeKeys concurrently', async () => {
    const gate = deferred()
    const startRunner =
      (id: string): TaskRunner =>
      async () => {
        await gate.promise
        return { instanceId: id }
      }
    const one = await manager.create(makeDefinition(startRunner('inst-a'), { dedupeKey: 'key-a' }))
    const two = await manager.create(makeDefinition(startRunner('inst-b'), { dedupeKey: 'key-b' }))
    expect(one.reused).toBe(false)
    expect(two.reused).toBe(false)
    await waitForStatus(manager, one.snapshot.id, 'running')
    await waitForStatus(manager, two.snapshot.id, 'running')
    gate.resolve()
    expect((await waitForStatus(manager, one.snapshot.id, 'succeeded')).result).toEqual({
      instanceId: 'inst-a'
    })
    expect((await waitForStatus(manager, two.snapshot.id, 'succeeded')).result).toEqual({
      instanceId: 'inst-b'
    })
  })
})

describe('TaskManager.cancel', () => {
  it('marks a task cancelled when the runner rejects with DOWNLOAD_CANCELLED', async () => {
    const { snapshot } = await manager.create(
      makeDefinition(cancelOnAbortRunner('DOWNLOAD_CANCELLED'))
    )
    await waitForStatus(manager, snapshot.id, 'running')
    const requested = await manager.cancel(snapshot.id)
    expect(requested.status).toBe('running')
    const cancelled = await waitForStatus(manager, snapshot.id, 'cancelled')
    expect(cancelled.error).toBeUndefined()
    expect(cancelled.stage).not.toBe('done')
  })

  it('marks a task cancelled when an aborted runner rejects with TASK_CANCELLED', async () => {
    const { snapshot } = await manager.create(makeDefinition(cancelOnAbortRunner('TASK_CANCELLED')))
    await waitForStatus(manager, snapshot.id, 'running')
    await manager.cancel(snapshot.id)
    const cancelled = await waitForStatus(manager, snapshot.id, 'cancelled')
    expect(cancelled.error).toBeUndefined()
  })

  it('keeps a runner result that succeeds after cancel was requested', async () => {
    const gate = deferred()
    const runner: TaskRunner = async () => {
      await gate.promise
      return { instanceId: 'inst-committed' }
    }
    const { snapshot } = await manager.create(makeDefinition(runner))
    await waitForStatus(manager, snapshot.id, 'running')
    await manager.cancel(snapshot.id)
    gate.resolve()
    const succeeded = await waitForStatus(manager, snapshot.id, 'succeeded')
    expect(succeeded.result).toEqual({ instanceId: 'inst-committed' })
    expect(succeeded.stage).toBe('done')

    const conflict = await captureAsyncBusinessError(manager.cancel(snapshot.id))
    expect(conflict.code).toBe('TASK_CONFLICT')
  })

  it('rejects cancelling unknown tasks', async () => {
    const error = await captureAsyncBusinessError(manager.cancel(randomUUID()))
    expect(error.code).toBe('TASK_NOT_FOUND')
  })
})

describe('TaskManager.retry', () => {
  it('retries failed tasks with retryOf and rejects active or succeeded tasks', async () => {
    const failing: TaskRunner = async () => {
      throw businessError('DOWNLOAD_FAILED')
    }
    const { snapshot } = await manager.create(
      makeDefinition(failing, {
        dedupeKey: 'retry-key',
        target: { instanceName: 'Retry Target', packSha256: 'a'.repeat(64) },
        metadata: { packVersion: '1.0.0' }
      })
    )
    const failed = await waitForStatus(manager, snapshot.id, 'failed')
    expect(failed.error?.code).toBe('DOWNLOAD_FAILED')

    const retried = await manager.retry(snapshot.id, async (context) => {
      context.setStage('resolving')
      return { instanceId: 'inst-retry' }
    })
    expect(retried.reused).toBe(false)
    expect(retried.snapshot.retryOf).toBe(snapshot.id)
    expect(retried.snapshot.type).toBe('install-local')
    expect(retried.snapshot.target).toEqual(failed.target)
    expect(retried.snapshot.id).not.toBe(snapshot.id)
    expect(manager.getDefinition(retried.snapshot.id)?.metadata).toEqual({ packVersion: '1.0.0' })
    const retriedDone = await waitForStatus(manager, retried.snapshot.id, 'succeeded')
    expect(retriedDone.result).toEqual({ instanceId: 'inst-retry' })

    const succeededConflict = await captureAsyncBusinessError(
      manager.retry(retried.snapshot.id, async () => undefined)
    )
    expect(succeededConflict.code).toBe('TASK_CONFLICT')

    const gate = deferred()
    const active = await manager.create(
      makeDefinition(async () => {
        await gate.promise
      })
    )
    await waitForStatus(manager, active.snapshot.id, 'running')
    const activeConflict = await captureAsyncBusinessError(
      manager.retry(active.snapshot.id, async () => undefined)
    )
    expect(activeConflict.code).toBe('TASK_CONFLICT')
    gate.resolve()
    await waitForStatus(manager, active.snapshot.id, 'succeeded')

    const missing = await captureAsyncBusinessError(
      manager.retry(randomUUID(), async () => undefined)
    )
    expect(missing.code).toBe('TASK_NOT_FOUND')
  })

  it('retries cancelled tasks and accepts a dedupeKey override', async () => {
    const { snapshot } = await manager.create(
      makeDefinition(cancelOnAbortRunner('DOWNLOAD_CANCELLED'), { dedupeKey: 'cancelled-key' })
    )
    await waitForStatus(manager, snapshot.id, 'running')
    await manager.cancel(snapshot.id)
    await waitForStatus(manager, snapshot.id, 'cancelled')

    const retried = await manager.retry(
      snapshot.id,
      async () => ({ instanceId: 'inst-recovered' }),
      'fresh-key'
    )
    expect(retried.snapshot.retryOf).toBe(snapshot.id)
    expect(manager.getDefinition(retried.snapshot.id)?.dedupeKey).toBe('fresh-key')
    const done = await waitForStatus(manager, retried.snapshot.id, 'succeeded')
    expect(done.result).toEqual({ instanceId: 'inst-recovered' })
  })
})

describe('TaskManager.remove', () => {
  it('removes finished tasks from memory and disk, and rejects active or unknown tasks', async () => {
    const failed = await manager.create(
      makeDefinition(async () => {
        throw businessError('DOWNLOAD_FAILED')
      })
    )
    await waitForStatus(manager, failed.snapshot.id, 'failed')

    const gate = deferred()
    const active = await manager.create(
      makeDefinition(async () => {
        await gate.promise
      })
    )
    await waitForStatus(manager, active.snapshot.id, 'running')

    const activeConflict = await captureAsyncBusinessError(manager.remove(active.snapshot.id))
    expect(activeConflict.code).toBe('TASK_CONFLICT')

    const missing = await captureAsyncBusinessError(manager.remove(randomUUID()))
    expect(missing.code).toBe('TASK_NOT_FOUND')

    await manager.remove(failed.snapshot.id)
    expect(manager.get(failed.snapshot.id)).toBeUndefined()
    expect(manager.list().some((task) => task.id === failed.snapshot.id)).toBe(false)

    gate.resolve()
    await waitForStatus(manager, active.snapshot.id, 'succeeded')
    await manager.shutdown()

    manager = new TaskManager(paths)
    await manager.init()
    expect(manager.get(failed.snapshot.id)).toBeUndefined()
    expect(manager.get(active.snapshot.id)?.status).toBe('succeeded')
  })
})

describe('TaskManager.init recovery', () => {
  it('recovers interrupted tasks and ignores malformed persisted files', async () => {
    await mkdir(paths.tasksDir, { recursive: true })
    const now = new Date().toISOString()
    const orphanInstall = randomUUID()
    const recoveredInstall = randomUUID()
    const javaOnly = randomUUID()
    const finishedInstall = randomUUID()
    const committedInstanceId = randomUUID()
    const javaInstanceId = randomUUID()

    const persisted = (id: string, snapshot: Record<string, unknown>): string =>
      JSON.stringify({
        schemaVersion: 1,
        dedupeKey: `key-${id}`,
        metadata: { packVersion: '1.0.0' },
        snapshot: {
          id,
          type: 'install-local',
          target: { instanceName: 'Recovered Pack' },
          progress: { completedBytes: 0, completedFiles: 0 },
          revision: 1,
          createdAt: now,
          updatedAt: now,
          ...snapshot
        }
      })

    const writeTask = async (id: string, snapshot: Record<string, unknown>): Promise<void> => {
      await writeFile(taskFilePath(paths, id), persisted(id, snapshot), 'utf8')
    }

    await writeTask(orphanInstall, { status: 'running', stage: 'downloading' })
    await writeTask(recoveredInstall, {
      type: 'install-featured',
      status: 'queued',
      stage: 'queued',
      target: { instanceName: 'Recovered Pack', packVersion: '2.0.0' }
    })
    await writeTask(javaOnly, {
      type: 'java-install',
      status: 'running',
      stage: 'downloading',
      target: { instanceName: 'Java runtime', runtimeId: 'jdk-21' }
    })
    await writeTask(finishedInstall, { status: 'succeeded', stage: 'done' })
    await writeFile(join(paths.tasksDir, `${randomUUID()}.json`), '{not json', 'utf8')
    const mismatchedId = randomUUID()
    await writeFile(
      join(paths.tasksDir, `${randomUUID()}.json`),
      persisted(mismatchedId, { status: 'running', stage: 'downloading' }),
      'utf8'
    )

    await writeInstance(committedInstanceId, recoveredInstall)
    await writeInstance(javaInstanceId, javaOnly)

    const recovered = new TaskManager(paths)
    await recovered.init()

    const orphan = recovered.get(orphanInstall)
    expect(orphan?.status).toBe('failed')
    expect(orphan?.error?.code).toBe('TASK_INTERRUPTED')
    expect(orphan?.stage).toBe('downloading')

    const resumed = recovered.get(recoveredInstall)
    expect(resumed?.status).toBe('succeeded')
    expect(resumed?.stage).toBe('done')
    expect(resumed?.result).toEqual({ instanceId: committedInstanceId })

    expect(recovered.get(javaOnly)?.status).toBe('failed')
    expect(recovered.get(javaOnly)?.error?.code).toBe('TASK_INTERRUPTED')
    expect(recovered.get(finishedInstall)?.status).toBe('succeeded')
    expect(recovered.list()).toHaveLength(4)

    const persistedOrphan = JSON.parse(await readFile(taskFilePath(paths, orphanInstall), 'utf8'))
    expect(persistedOrphan.snapshot.status).toBe('failed')
    expect(persistedOrphan.snapshot.error.code).toBe('TASK_INTERRUPTED')

    await recovered.shutdown()
    manager = new TaskManager(paths)
    await manager.init()
    expect(manager.get(orphanInstall)?.error?.code).toBe('TASK_INTERRUPTED')
    expect(manager.get(recoveredInstall)?.status).toBe('succeeded')
    expect(manager.get(recoveredInstall)?.result).toEqual({ instanceId: committedInstanceId })
    expect(manager.get(finishedInstall)?.status).toBe('succeeded')
  })
})

describe('TaskManager persistence', () => {
  it('persists completed tasks, reloads them, and rejects create after shutdown', async () => {
    const success = await manager.create(
      makeDefinition(async () => ({ instanceId: 'inst-persisted' }), {
        dedupeKey: 'persist-success',
        metadata: { packVersion: '3.0.0', featured: true }
      })
    )
    const successDone = await waitForStatus(manager, success.snapshot.id, 'succeeded')

    const failure = await manager.create(
      makeDefinition(
        async () => {
          throw businessError('DOWNLOAD_FAILED')
        },
        { dedupeKey: 'persist-failure' }
      )
    )
    const failureDone = await waitForStatus(manager, failure.snapshot.id, 'failed')

    await manager.shutdown()
    const afterShutdown = await captureAsyncBusinessError(
      manager.create(makeDefinition(async () => undefined))
    )
    expect(afterShutdown.code).toBe('TASK_CONFLICT')

    manager = new TaskManager(paths)
    await manager.init()

    const reloadedSuccess = manager.get(success.snapshot.id)
    expect(reloadedSuccess?.status).toBe('succeeded')
    expect(reloadedSuccess?.revision).toBe(successDone.revision)
    expect(reloadedSuccess?.result).toEqual({ instanceId: 'inst-persisted' })
    expect(manager.getDefinition(success.snapshot.id)?.dedupeKey).toBe('persist-success')
    expect(manager.getDefinition(success.snapshot.id)?.metadata).toEqual({
      packVersion: '3.0.0',
      featured: true
    })

    const reloadedFailure = manager.get(failure.snapshot.id)
    expect(reloadedFailure?.status).toBe('failed')
    expect(reloadedFailure?.revision).toBe(failureDone.revision)
    expect(reloadedFailure?.error?.code).toBe('DOWNLOAD_FAILED')
    expect(
      manager
        .list()
        .map((snapshot) => snapshot.id)
        .sort()
    ).toEqual([success.snapshot.id, failure.snapshot.id].sort())
  })

  it('coalesces high-frequency progress updates and clears speed after leaving downloading', async () => {
    const observed: TaskSnapshot[] = []
    const unsubscribe = manager.subscribe((snapshot) => observed.push(snapshot))
    const { snapshot } = await manager.create(
      makeDefinition(async (context) => {
        context.setStage('downloading')
        for (let index = 1; index <= 50; index += 1) {
          context.setProgress({
            completedBytes: index * 1024,
            totalBytes: 50 * 1024,
            completedFiles: index,
            totalFiles: 50,
            percent: index * 2,
            bytesPerSecond: 1_500_000
          })
        }
        context.setStage('installing')
        return { instanceId: 'inst-burst' }
      })
    )
    const done = await waitForStatus(manager, snapshot.id, 'succeeded')
    unsubscribe()

    expect(
      observed.some(
        (entry) => entry.stage === 'downloading' && entry.progress.bytesPerSecond === 1_500_000
      )
    ).toBe(true)
    expect(
      observed.some(
        (entry) => entry.stage === 'installing' && entry.progress.bytesPerSecond === undefined
      )
    ).toBe(true)
    expect(done.progress.completedFiles).toBe(50)
    expect(done.progress.bytesPerSecond).toBeUndefined()

    await manager.shutdown()
    manager = new TaskManager(paths)
    await manager.init()
    const reloaded = manager.get(snapshot.id)
    expect(reloaded?.status).toBe('succeeded')
    expect(reloaded?.progress.completedFiles).toBe(50)
    expect(reloaded?.progress.completedBytes).toBe(50 * 1024)
  })
})
