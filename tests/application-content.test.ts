import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { DEFAULT_ROOT_ID } from '../src/core/instances/roots'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GameRunSummary, InstanceRecord } from '../src/shared/dto'
import type { BusinessError } from '../src/shared/errors'

const electronMocks = vi.hoisted(() => ({
  showOpenDialog: vi.fn(),
  openPath: vi.fn(),
  showItemInFolder: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0',
    isPackaged: false
  },
  dialog: {
    showOpenDialog: electronMocks.showOpenDialog,
    showSaveDialog: vi.fn()
  },
  safeStorage: {
    isEncryptionAvailable: () => false
  },
  shell: {
    openPath: electronMocks.openPath,
    openExternal: vi.fn(),
    showItemInFolder: electronMocks.showItemInFolder
  }
}))

import { createDataPaths, instanceContentPath, instanceLockPath } from '../src/core/data/paths'
import { withFileLock } from '../src/core/locks'
import { ApplicationService } from '../src/main/services/application'

const INSTANCE_ID = '44444444-4444-4444-8444-444444444444'

let root: string
let service: ApplicationService | null = null

beforeEach(async () => {
  electronMocks.showOpenDialog.mockReset()
  electronMocks.openPath.mockReset().mockResolvedValue('')
  electronMocks.showItemInFolder.mockReset()
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-content-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await service?.shutdown()
  service = null
  await rm(root, { recursive: true, force: true })
})

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

function archive(entries: Record<string, string | Uint8Array>): Buffer {
  const files: Record<string, Uint8Array> = {}
  for (const [name, value] of Object.entries(entries)) {
    files[name] = typeof value === 'string' ? strToU8(value) : value
  }
  return Buffer.from(zipSync(files))
}

function recordFor(modCount = 0): InstanceRecord {
  return {
    schemaVersion: 3,
    rootId: DEFAULT_ROOT_ID,
    revision: 1,
    id: INSTANCE_ID,
    name: 'Content Test',
    directory: INSTANCE_ID,
    minecraftVersion: '1.20.1',
    loader: { type: 'fabric', version: '0.16.9', versionId: 'fabric-loader-0.16.9-1.20.1' },
    java: { mode: 'auto' },
    runtimeJavaMajor: 17,
    source: { kind: 'manual' },
    installedAt: '2026-12-07T00:00:00.000Z',
    installTaskId: 'task-content',
    modCount
  }
}

async function writeInstance(record: InstanceRecord = recordFor()): Promise<void> {
  const instanceDir = join(root, 'instances', record.id)
  await mkdir(join(instanceDir, '.minecraft'), { recursive: true })
  await writeFile(join(instanceDir, 'instance.json'), JSON.stringify(record), 'utf8')
}

async function writeModSource(
  fileName: string,
  metadata: Record<string, unknown>
): Promise<string> {
  const sourceDir = join(root, 'sources')
  await mkdir(sourceDir, { recursive: true })
  const filePath = join(sourceDir, fileName)
  await writeFile(
    filePath,
    archive({
      'fabric.mod.json': JSON.stringify(metadata),
      'icon.png': PNG
    })
  )
  return filePath
}

async function createService(): Promise<ApplicationService> {
  service = await ApplicationService.create({
    dataRoot: root,
    broadcast: vi.fn(),
    credentialStore: null
  })
  return service
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('ApplicationService instance content', () => {
  it('imports, toggles and deletes mods while keeping modCount in sync', async () => {
    await writeInstance()
    const source = await writeModSource('testmod.jar', {
      id: 'testmod',
      name: 'Test Mod',
      version: '1.0.0',
      description: 'Content test',
      icon: 'icon.png'
    })
    electronMocks.showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [source] })
    const app = await createService()
    const modsDir = instanceContentPath(createDataPaths(root), INSTANCE_ID, 'mods')

    await expect(app.importInstanceMods(INSTANCE_ID)).resolves.toEqual({
      imported: ['testmod.jar'],
      skipped: []
    })
    const imported = await app.listInstanceMods(INSTANCE_ID)
    expect(imported[0]).toMatchObject({
      fileName: 'testmod.jar',
      enabled: true,
      name: 'Test Mod',
      version: '1.0.0',
      description: 'Content test',
      loaderKind: 'fabric'
    })
    expect(imported[0]?.iconDataUrl).toMatch(/^data:image\/png;base64,/)
    expect((await app.getInstance(INSTANCE_ID)).modCount).toBe(1)

    const disabled = await app.setInstanceModEnabled(INSTANCE_ID, 'testmod.jar', false)
    expect(disabled.modCount).toBe(0)
    await expect(readdir(modsDir)).resolves.toEqual(['testmod.jar.disabled'])
    const listed = await app.listInstanceMods(INSTANCE_ID)
    expect(listed[0]).toMatchObject({ fileName: 'testmod.jar.disabled', enabled: false })

    const enabled = await app.setInstanceModEnabled(INSTANCE_ID, 'testmod.jar.disabled', true)
    expect(enabled.modCount).toBe(1)
    await expect(readdir(modsDir)).resolves.toEqual(['testmod.jar'])

    const deleted = await app.deleteInstanceMod(INSTANCE_ID, 'testmod.jar')
    expect(deleted.modCount).toBe(0)
    await expect(app.listInstanceMods(INSTANCE_ID)).resolves.toEqual([])
  })

  it('returns null when import pickers are cancelled', async () => {
    await writeInstance()
    electronMocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
    const app = await createService()

    await expect(app.importInstanceMods(INSTANCE_ID)).resolves.toBeNull()
    await expect(app.importInstanceResourcePacks(INSTANCE_ID)).resolves.toBeNull()
    await expect(app.importInstanceShaderPacks(INSTANCE_ID)).resolves.toBeNull()
  })

  it('rejects invalid names and missing files', async () => {
    await writeInstance()
    const app = await createService()

    expect(
      (await captureError(app.setInstanceModEnabled(INSTANCE_ID, '../escape.jar', false))).code
    ).toBe('INVALID_INPUT')
    expect((await captureError(app.deleteInstanceMod(INSTANCE_ID, 'missing.jar'))).code).toBe(
      'CONTENT_NOT_FOUND'
    )
    expect((await captureError(app.deleteInstanceResourcePack(INSTANCE_ID, 'pack.jar'))).code).toBe(
      'INVALID_INPUT'
    )
    expect(
      (await captureError(app.revealInstanceContentFile(INSTANCE_ID, 'resourcepacks', 'pack.jar')))
        .code
    ).toBe('INVALID_INPUT')
    expect(
      (await captureError(app.revealInstanceContentFile(INSTANCE_ID, 'mods', 'missing.jar'))).code
    ).toBe('CONTENT_NOT_FOUND')
  })

  it('blocks content mutations while the instance game is active', async () => {
    await writeInstance()
    const source = await writeModSource('active.jar', { id: 'active', name: 'Active' })
    const modsDir = instanceContentPath(createDataPaths(root), INSTANCE_ID, 'mods')
    await mkdir(modsDir, { recursive: true })
    await copyFile(source, join(modsDir, 'active.jar'))
    const app = await createService()
    const game = (app as unknown as { game: { getActive(): GameRunSummary[] } }).game
    const active: GameRunSummary = {
      runId: 'run-content',
      instanceId: INSTANCE_ID,
      state: 'running',
      startedAt: new Date().toISOString()
    }
    vi.spyOn(game, 'getActive').mockReturnValue([active])

    const error = await captureError(app.deleteInstanceMod(INSTANCE_ID, 'active.jar'))
    expect(error.code).toBe('INSTANCE_BUSY')
    await expect(readdir(modsDir)).resolves.toContain('active.jar')
  })

  it('maps lock contention to INSTANCE_BUSY', async () => {
    await writeInstance()
    const paths = createDataPaths(root)
    const modsDir = instanceContentPath(paths, INSTANCE_ID, 'mods')
    await mkdir(modsDir, { recursive: true })
    await writeFile(join(modsDir, 'locked.jar'), 'jar')
    const app = await createService()

    let releaseLock: (() => void) | undefined
    const holding = withFileLock(
      instanceLockPath(paths, INSTANCE_ID),
      () =>
        new Promise<void>((resolve) => {
          releaseLock = resolve
        }),
      { purpose: 'test' }
    )
    await vi.waitFor(() => expect(releaseLock).toBeTypeOf('function'))
    try {
      const error = await captureError(app.setInstanceModEnabled(INSTANCE_ID, 'locked.jar', false))
      expect(error.code).toBe('INSTANCE_BUSY')
      await expect(readdir(modsDir)).resolves.toEqual(['locked.jar'])
    } finally {
      releaseLock?.()
      await holding
    }
  })

  it('imports and deletes resource packs and shader packs', async () => {
    await writeInstance()
    const sources = join(root, 'sources')
    await mkdir(sources, { recursive: true })
    const packPath = join(sources, 'build.zip')
    await writeFile(
      packPath,
      archive({
        'pack.mcmeta': JSON.stringify({ pack: { pack_format: 34, description: 'Build' } }),
        'pack.png': PNG
      })
    )
    const shaderPath = join(sources, 'bsl.zip')
    await writeFile(shaderPath, archive({ 'shaders/composite.fsh': 'shader' }))
    const app = await createService()

    electronMocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [packPath] })
    await expect(app.importInstanceResourcePacks(INSTANCE_ID)).resolves.toEqual({
      imported: ['build.zip'],
      skipped: []
    })
    await expect(app.listInstanceResourcePacks(INSTANCE_ID)).resolves.toMatchObject([
      {
        fileName: 'build.zip',
        name: 'build',
        description: 'Build',
        packFormat: 34
      }
    ])
    await app.deleteInstanceResourcePack(INSTANCE_ID, 'build.zip')
    await expect(app.listInstanceResourcePacks(INSTANCE_ID)).resolves.toEqual([])

    electronMocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [shaderPath] })
    await expect(app.importInstanceShaderPacks(INSTANCE_ID)).resolves.toEqual({
      imported: ['bsl.zip'],
      skipped: [],
      warnings: []
    })
    await expect(app.listInstanceShaderPacks(INSTANCE_ID)).resolves.toEqual([
      { fileName: 'bsl.zip', name: 'bsl' }
    ])
    await app.deleteInstanceShaderPack(INSTANCE_ID, 'bsl.zip')
    await expect(app.listInstanceShaderPacks(INSTANCE_ID)).resolves.toEqual([])
  })

  it('opens content folders and reveals files with containment checks', async () => {
    await writeInstance()
    const paths = createDataPaths(root)
    const modsDir = instanceContentPath(paths, INSTANCE_ID, 'mods')
    await mkdir(modsDir, { recursive: true })
    await writeFile(join(modsDir, 'reveal.jar'), 'jar')
    const app = await createService()

    await app.openInstanceContentFolder(INSTANCE_ID, 'mods')
    expect(electronMocks.openPath).toHaveBeenCalledWith(modsDir)
    electronMocks.openPath.mockResolvedValueOnce('open failed')
    expect((await captureError(app.openInstanceContentFolder(INSTANCE_ID, 'mods'))).code).toBe(
      'IO_ERROR'
    )

    await app.revealInstanceContentFile(INSTANCE_ID, 'mods', 'reveal.jar')
    expect(electronMocks.showItemInFolder).toHaveBeenCalledWith(join(modsDir, 'reveal.jar'))
  })
})
