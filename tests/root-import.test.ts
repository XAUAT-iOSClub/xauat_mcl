import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { InstanceRecord } from '../src/shared/dto'
import {
  importExternalInstance,
  newImportPlanId,
  planExternalImport,
  scanRootForInstances,
  versionIdFor
} from '../src/core/instances/import'

const VERSION_ID = 'fabric-loader-0.16.9-1.21.1'
const UNSUPPORTED_REASON = '无法识别游戏版本或加载器，暂不支持导入。'

let workspace: string

async function put(relativePath: string, content = 'x'): Promise<string> {
  const target = join(workspace, relativePath)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content)
  return target
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

async function createVersionedGame(
  relativePath: string,
  versionId = VERSION_ID
): Promise<string> {
  const gameDir = join(workspace, relativePath)
  await put(join(relativePath, 'versions', versionId, `${versionId}.json`), '{}')
  return gameDir
}

async function createFabricGame(relativePath: string): Promise<string> {
  const gameDir = await createVersionedGame(relativePath)
  await put(join(relativePath, 'mods/a.jar'), 'a')
  await put(join(relativePath, 'mods/b.jar'), 'b')
  await put(join(relativePath, 'mods/config.txt'), 'c')
  await put(join(relativePath, 'saves/world/level.dat'), 'd')
  const options = await put(join(relativePath, 'options.txt'), 'e')
  await put(join(relativePath, 'sessions.json'))
  await put(join(relativePath, 'usercache.json'))
  await put(join(relativePath, 'launcher_profiles.json'))
  await put(join(relativePath, 'launcher_profiles_microsoft_store.json'))
  await put(join(relativePath, 'launcher_accounts.json'))
  await put(join(relativePath, '.DS_Store'))
  await put(join(relativePath, 'session.lock'))
  await put(join(relativePath, 'run.sh'))
  await put(join(relativePath, 'start.bat'))
  await put(join(relativePath, 'crash.log'))
  await put(join(relativePath, 'rootJar.jar'))
  await put(join(relativePath, 'logs/latest.log'), 'log')
  await put(join(relativePath, 'crash-reports/crash.txt'), 'log')
  await symlink(options, join(gameDir, 'linked.txt'))
  return gameDir
}

async function createPrismPack(relativePath: string): Promise<string> {
  const gameDir = join(workspace, relativePath, '.minecraft')
  await mkdir(join(gameDir, 'mods'), { recursive: true })
  await writeFile(join(gameDir, 'mods', 'prism.jar'), 'p')
  await writeFile(join(gameDir, 'options.txt'), 'o')
  const manifest = {
    components: [
      { uid: 'net.minecraft', version: '1.21.1' },
      { uid: 'net.fabricmc.fabric-loader', version: '0.16.9' }
    ]
  }
  await writeFile(join(workspace, relativePath, 'mmc-pack.json'), JSON.stringify(manifest))
  return gameDir
}

function importRecord(id: string): InstanceRecord {
  return {
    schemaVersion: 3,
    id,
    name: '导入实例',
    directory: 'temporary',
    rootId: '00000000-0000-4000-8000-000000000001',
    minecraftVersion: '1.21.1',
    loader: { type: 'fabric', version: '0.16.9', versionId: VERSION_ID },
    java: { mode: 'auto' },
    revision: 4,
    source: { kind: 'manual' },
    installedAt: '2026-12-12T00:00:00.000Z',
    installTaskId: 'task-1',
    modCount: 2
  }
}

async function rejectionOf(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise
  } catch (error) {
    return error as Record<string, unknown>
  }
  throw new Error('Expected the promise to reject, but it resolved.')
}

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'xauatmcl-root-import-'))
})

afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

describe('scanRootForInstances', () => {
  it('detects version and Prism layouts, reports broken games and skips reserved paths', async () => {
    await createFabricGame('FabricGame')
    await createPrismPack('PrismPack')
    await put('BrokenGame/options.txt')
    await createFabricGame('collection/FabricNested')
    await put('instances/FakeGame/options.txt')
    await put('.hidden/FakeGame/options.txt')
    await put('a/b/c/d/TooDeep/options.txt')

    const result = await scanRootForInstances({ rootPath: workspace })

    expect(result.truncated).toBe(false)
    expect(result.entries).toHaveLength(4)
    expect(result.entries.map((entry) => entry.supported)).toEqual([true, true, true, false])
    expect(result.entries.map((entry) => entry.relativePath).sort()).toEqual(
      ['BrokenGame', 'FabricGame', 'PrismPack', 'collection/FabricNested'].sort()
    )

    const fabric = result.entries.find((entry) => entry.relativePath === 'FabricGame')
    expect(fabric).toMatchObject({
      name: 'FabricGame',
      minecraftVersion: '1.21.1',
      loaderType: 'fabric',
      loaderVersion: '0.16.9',
      supported: true,
      modCount: 2,
      sizeBytes: 18
    })

    const prism = result.entries.find((entry) => entry.relativePath === 'PrismPack')
    expect(prism).toMatchObject({
      minecraftVersion: '1.21.1',
      loaderType: 'fabric',
      loaderVersion: '0.16.9',
      supported: true,
      modCount: 1,
      sizeBytes: 2
    })

    const broken = result.entries.find((entry) => entry.relativePath === 'BrokenGame')
    expect(broken).toMatchObject({
      supported: false,
      reason: UNSUPPORTED_REASON,
      loaderType: '',
      loaderVersion: '',
      minecraftVersion: '',
      modCount: 0
    })
    expect(broken?.sizeBytes).toBeUndefined()

    const relativePaths = result.entries.map((entry) => entry.relativePath)
    expect(relativePaths).not.toContain('instances/FakeGame')
    expect(relativePaths).not.toContain('.hidden/FakeGame')
    expect(relativePaths).not.toContain('a/b/c/d/TooDeep')
  })

  it('honours and clamps the entry limit', async () => {
    await createVersionedGame('GameA')
    await createVersionedGame('GameB')
    await createVersionedGame('GameC')

    const limited = await scanRootForInstances({ rootPath: workspace, maxEntries: 2 })
    expect(limited.entries).toHaveLength(2)
    expect(limited.truncated).toBe(true)

    const clamped = await scanRootForInstances({ rootPath: workspace, maxEntries: 0 })
    expect(clamped.entries).toHaveLength(1)

    const full = await scanRootForInstances({ rootPath: workspace, maxEntries: 10 })
    expect(full.entries).toHaveLength(3)
    expect(full.truncated).toBe(false)
  })

  it('rejects missing and non-directory roots', async () => {
    expect(
      await rejectionOf(scanRootForInstances({ rootPath: join(workspace, 'missing') }))
    ).toMatchObject({ code: 'ROOT_INVALID' })

    const file = await put('root.txt')
    expect(await rejectionOf(scanRootForInstances({ rootPath: file }))).toMatchObject({
      code: 'ROOT_INVALID'
    })
  })
})

describe('planExternalImport', () => {
  it('plans supported, Prism and unsupported entries with size accounting', async () => {
    const fabricDir = await createFabricGame('FabricGame')
    const prismDir = await createPrismPack('PrismPack')
    await put('BrokenGame/options.txt')

    const plan = await planExternalImport({
      rootPath: workspace,
      relativePaths: ['FabricGame', 'PrismPack', 'BrokenGame']
    })

    expect(plan.totalBytes).toBe(9)
    expect(plan.entries).toHaveLength(3)

    const fabric = plan.entries[0]
    expect(fabric).toMatchObject({
      relativePath: 'FabricGame',
      name: 'FabricGame',
      supported: true,
      fileCount: 6,
      sizeBytes: 7,
      absolutePath: fabricDir,
      gameDir: fabricDir,
      minecraftVersion: '1.21.1',
      loaderType: 'fabric',
      loaderVersion: '0.16.9'
    })
    expect(fabric.skipped).toEqual(
      expect.arrayContaining([
        'logs/',
        'crash-reports/',
        'sessions.json',
        'launcher_profiles.json',
        'instance.json',
        'linked.txt（符号链接）'
      ])
    )

    const prism = plan.entries[1]
    expect(prism).toMatchObject({
      relativePath: 'PrismPack',
      supported: true,
      fileCount: 2,
      sizeBytes: 2,
      gameDir: prismDir,
      minecraftVersion: '1.21.1',
      loaderType: 'fabric'
    })

    const broken = plan.entries[2]
    expect(broken).toMatchObject({
      relativePath: 'BrokenGame',
      supported: false,
      reason: UNSUPPORTED_REASON,
      fileCount: 0,
      sizeBytes: 0
    })
  })

  it('rejects empty, oversized and unsafe relative path lists', async () => {
    const cases: string[][] = [
      [],
      Array.from({ length: 51 }, (_, index) => `game-${index}`),
      ['../escape'],
      ['/etc/passwd'],
      ['a\\b'],
      ['a//b'],
      ['./a']
    ]
    for (const relativePaths of cases) {
      const error = await rejectionOf(planExternalImport({ rootPath: workspace, relativePaths }))
      expect(error).toMatchObject({ code: 'INVALID_INPUT' })
    }
  })
})

describe('importExternalInstance', () => {
  it('copies supported content, excludes logs and launcher state, and writes the record', async () => {
    const sourceDir = await createFabricGame('FabricGame')
    const targetDir = join(workspace, 'imported-target')
    const record = importRecord('0f0f0f0f-1111-4222-8333-666666666666')
    const progress: Array<[number, number]> = []

    const imported = await importExternalInstance({
      gameDir: sourceDir,
      targetDir,
      record,
      onProgress: (copiedBytes, totalBytes) => progress.push([copiedBytes, totalBytes])
    })

    expect(imported).toMatchObject({
      id: record.id,
      directory: record.id,
      revision: 1,
      name: '导入实例',
      source: { kind: 'manual' }
    })

    for (const relativePath of [
      'mods/a.jar',
      'mods/b.jar',
      'mods/config.txt',
      'saves/world/level.dat',
      'options.txt',
      `versions/${VERSION_ID}/${VERSION_ID}.json`,
      'instance.json'
    ]) {
      expect(await pathExists(join(targetDir, relativePath))).toBe(true)
    }

    for (const relativePath of [
      'logs/latest.log',
      'crash-reports/crash.txt',
      'sessions.json',
      'usercache.json',
      'launcher_profiles.json',
      'launcher_profiles_microsoft_store.json',
      'launcher_accounts.json',
      '.DS_Store',
      'session.lock',
      'run.sh',
      'start.bat',
      'crash.log',
      'rootJar.jar',
      'linked.txt'
    ]) {
      expect(await pathExists(join(targetDir, relativePath))).toBe(false)
    }

    const written = JSON.parse(
      await readFile(join(targetDir, 'instance.json'), 'utf8')
    ) as InstanceRecord
    expect(written).toEqual(imported)

    expect(await readFile(join(targetDir, 'mods/a.jar'), 'utf8')).toBe('a')
    expect(await readFile(join(sourceDir, 'mods/a.jar'), 'utf8')).toBe('a')
    expect(await pathExists(join(sourceDir, 'sessions.json'))).toBe(true)
    expect(await pathExists(join(sourceDir, 'logs/latest.log'))).toBe(true)

    expect(progress).toHaveLength(6)
    const copiedSeries = progress.map(([copied]) => copied)
    expect(copiedSeries).toEqual([...copiedSeries].sort((a, b) => a - b))
    expect(progress.at(-1)).toEqual([7, 7])
  })

  it('refuses a source with nothing importable and leaves no target behind', async () => {
    await put('OnlyState/sessions.json')
    await put('OnlyState/run.sh')
    await put('OnlyState/logs/latest.log', 'log')
    const targetDir = join(workspace, 'empty-target')

    const error = await rejectionOf(
      importExternalInstance({
        gameDir: join(workspace, 'OnlyState'),
        targetDir,
        record: importRecord('0f0f0f0f-1111-4222-8333-777777777777')
      })
    )

    expect(error).toMatchObject({ code: 'INSTANCE_INVALID' })
    expect(await pathExists(targetDir)).toBe(false)
  })

  it('removes the partial target when the copy is aborted', async () => {
    const sourceDir = await createFabricGame('AbortGame')
    const targetDir = join(workspace, 'aborted-target')
    const controller = new AbortController()
    controller.abort()

    const error = await rejectionOf(
      importExternalInstance({
        gameDir: sourceDir,
        targetDir,
        record: importRecord('0f0f0f0f-1111-4222-8333-888888888888'),
        signal: controller.signal
      })
    )

    expect(error).toMatchObject({ code: 'DOWNLOAD_CANCELLED' })
    expect(await pathExists(targetDir)).toBe(false)
    expect(await pathExists(join(sourceDir, 'mods/a.jar'))).toBe(true)
  })
})

describe('import plan identifiers', () => {
  it('issues unique plan ids and stable version ids per loader', () => {
    const first = newImportPlanId()
    const second = newImportPlanId()
    expect(first).toMatch(/^[0-9a-f-]{36}$/)
    expect(second).toMatch(/^[0-9a-f-]{36}$/)
    expect(first).not.toBe(second)

    expect(versionIdFor('fabric', '0.16.9', '1.21.1')).toBe(
      'fabric-loader-0.16.9-1.21.1'
    )
    expect(versionIdFor('quilt', '0.27.0', '1.21.1')).toBe('quilt-loader-0.27.0-1.21.1')
    expect(versionIdFor('forge', '52.0.1', '1.21.1')).toBe('1.21.1-forge-52.0.1')
    expect(versionIdFor('neoforge', '21.1.80', '1.21.1')).toBe('1.21.1-neoforge-21.1.80')
    expect(versionIdFor('liteloader', '1.12.2', '1.12.2')).toBe(
      '1.12.2-liteloader-1.12.2'
    )
  })
})
