import { mkdtemp, rm } from 'node:fs/promises'
import { DEFAULT_ROOT_ID } from '../src/core/instances/roots'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstanceRecord, LoaderVersionInfo, TaskSnapshot } from '../src/shared/dto'
import type { BusinessError } from '../src/shared/errors'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0',
    isPackaged: false
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn()
  },
  safeStorage: {
    isEncryptionAvailable: () => false
  },
  shell: {
    openPath: vi.fn(),
    openExternal: vi.fn()
  }
}))

const mocks = vi.hoisted(() => ({
  games: vi.fn(),
  loaders: vi.fn(),
  createAdapter: vi.fn(),
  createCore: vi.fn(),
  resolveJavaExecutable: vi.fn()
}))

vi.mock('../src/core/game/catalog', () => ({
  listGameVersions: mocks.games
}))

vi.mock('../src/core/loaders/catalog', () => ({
  listLoaderVersions: mocks.loaders
}))

vi.mock('../src/core/loaders/registry', () => ({
  createLoaderAdapter: mocks.createAdapter
}))

vi.mock('../src/core/instances/create', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/instances/create')>()
  return {
    ...actual,
    createInstance: mocks.createCore
  }
})

vi.mock('../src/core/java/detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/java/detect')>()
  return {
    ...actual,
    resolveJavaExecutable: mocks.resolveJavaExecutable
  }
})

import { ApplicationService } from '../src/main/services/application'

const INSTANCE_ID = '33333333-3333-4333-8333-333333333333'
const LOADER_VERSIONS: LoaderVersionInfo[] = [
  { version: '47.2.0', gameVersion: '1.20.1', stable: true }
]

let root: string
let service: ApplicationService | null = null

beforeEach(async () => {
  mocks.games.mockReset().mockResolvedValue([{ id: '1.20.1', type: 'release' }])
  mocks.loaders.mockReset().mockResolvedValue(LOADER_VERSIONS)
  mocks.createAdapter.mockReset().mockReturnValue({ type: 'forge', install: vi.fn() })
  mocks.createCore.mockReset()
  mocks.resolveJavaExecutable.mockReset().mockResolvedValue('/opt/java/bin/java')
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-app-create-'))
})

afterEach(async () => {
  await service?.shutdown()
  service = null
  await rm(root, { recursive: true, force: true })
})

async function createService(): Promise<ApplicationService> {
  service = await ApplicationService.create({
    dataRoot: root,
    broadcast: vi.fn(),
    credentialStore: null
  })
  return service
}

function recordFor(loader: InstanceRecord['loader'], modCount = 0): InstanceRecord {
  return {
    schemaVersion: 3,
    rootId: DEFAULT_ROOT_ID,
    revision: 1,
    id: INSTANCE_ID,
    name: 'Service Test',
    directory: INSTANCE_ID,
    minecraftVersion: loader.type === 'liteloader' ? '1.10.2' : '1.20.1',
    loader,
    java: { mode: 'auto' },
    runtimeJavaMajor: loader.type === 'liteloader' ? 8 : 17,
    source: { kind: 'manual' },
    installedAt: '2026-12-07T00:00:00.000Z',
    installTaskId: 'task-service',
    modCount
  }
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

async function waitForTask(taskId: string): Promise<TaskSnapshot> {
  const deadline = Date.now() + 5000
  for (;;) {
    const task = await service!.getTask(taskId)
    if (task.status === 'succeeded' || task.status === 'failed' || task.status === 'cancelled') {
      return task
    }
    if (Date.now() > deadline) throw new Error(`task ${taskId} did not finish`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('ApplicationService catalogs and instance creation', () => {
  it('serves the game and loader catalogs and rejects unknown games', async () => {
    const app = await createService()

    await expect(app.listGameCatalog()).resolves.toEqual([{ id: '1.20.1', type: 'release' }])
    await expect(app.listLoaderCatalog('1.20.1', 'forge')).resolves.toEqual({
      game: { id: '1.20.1', type: 'release' },
      loader: 'forge',
      versions: LOADER_VERSIONS
    })
    expect(mocks.loaders).toHaveBeenCalledWith(
      'forge',
      expect.objectContaining({ minecraftVersion: '1.20.1' })
    )

    const error = await captureError(app.listLoaderCatalog('1.99', 'forge'))
    expect(error.code).toBe('INVALID_INPUT')
    expect(error.context).toMatchObject({ field: 'minecraftVersion' })
    expect(mocks.loaders).toHaveBeenCalledTimes(1)
  })

  it('creates an instance task that records the selected loader and updates settings', async () => {
    const record = recordFor({
      type: 'forge',
      version: '47.2.0',
      versionId: 'forge-47.2.0-1.20.1'
    })
    mocks.createCore.mockResolvedValue({
      record,
      instanceDir: join(root, 'instances', INSTANCE_ID),
      minecraftDir: join(root, 'instances', INSTANCE_ID, '.minecraft')
    })
    const app = await createService()

    const snapshot = await app.createInstance({
      minecraftVersion: '1.20.1',
      loader: 'forge',
      loaderVersion: '47.2.0',
      java: { mode: 'auto' }
    })
    const finished = await waitForTask(snapshot.id)

    expect(finished.status).toBe('succeeded')
    expect(finished.target.instanceName).toBe('Forge 1.20.1')
    expect(mocks.createCore).toHaveBeenCalledWith(
      expect.objectContaining({
        minecraftVersion: '1.20.1',
        loader: 'forge',
        loaderVersion: '47.2.0',
        java: { mode: 'auto' }
      })
    )
    expect(app.getSettings().lastInstanceId).toBe(INSTANCE_ID)
  })

  it('rejects a missing manual Java path before creating a task', async () => {
    mocks.resolveJavaExecutable.mockResolvedValue(null)
    const app = await createService()

    const error = await captureError(
      app.createInstance({
        minecraftVersion: '1.20.1',
        loader: 'fabric',
        loaderVersion: '0.16.9',
        java: { mode: 'manual', path: '/missing/java' }
      })
    )
    expect(error.code).toBe('JAVA_NOT_FOUND')
    expect(mocks.createCore).not.toHaveBeenCalled()
  })
})
