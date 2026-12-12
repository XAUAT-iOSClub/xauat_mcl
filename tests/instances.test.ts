import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { DEFAULT_ROOT_ID } from '../src/core/instances/roots'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDataPaths, instanceRecordLockPath, type DataPaths } from '../src/core/data/paths'
import {
  InstanceStore,
  assertInstanceId,
  validateInstanceRecord
} from '../src/core/instances/store'
import { acquireFileLock } from '../src/core/locks'
import type { InstanceRecord } from '../src/shared/dto'
import type { BusinessError } from '../src/shared/errors'

const INSTANCE_A = '0f0f0f0f-1111-4222-8333-444444444444'
const INSTANCE_B = '1f1f1f1f-1111-4222-8333-444444444444'

let root: string
let paths: DataPaths
let store: InstanceStore

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-instances-'))
  paths = createDataPaths(root)
  store = new InstanceStore(paths)
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function recordFor(id: string, installedAt = '2026-01-02T03:04:05.000Z'): InstanceRecord {
  return {
    schemaVersion: 3,
    rootId: DEFAULT_ROOT_ID,
    revision: 1,
    id,
    name: `实例 ${id.slice(0, 4)}`,
    directory: id,
    minecraftVersion: '1.20.1',
    loader: {
      type: 'fabric',
      version: '0.16.9',
      versionId: 'fabric-loader-0.16.9-1.20.1'
    },
    java: { mode: 'auto' },
    runtimeJavaMajor: 17,
    source: { kind: 'featured', packVersion: '8.1.0', sha256: 'a'.repeat(64) },
    installedAt,
    installTaskId: 'install-task-1',
    modCount: 21
  }
}

async function writeInstance(
  record: InstanceRecord,
  options: { content?: boolean; contentAsFile?: boolean } = {}
): Promise<string> {
  const instanceDir = join(paths.instancesDir, record.id)
  await mkdir(instanceDir, { recursive: true })
  await writeFile(join(instanceDir, 'instance.json'), JSON.stringify(record), 'utf8')
  if (options.contentAsFile) {
    await writeFile(join(instanceDir, '.minecraft'), 'not-a-directory', 'utf8')
  } else if (options.content !== false) {
    await mkdir(join(instanceDir, '.minecraft'), { recursive: true })
  }
  return instanceDir
}

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('InstanceStore.list', () => {
  it('lists only committed and valid UUID instances, newest first', async () => {
    await writeInstance(recordFor(INSTANCE_A, '2026-01-01T00:00:00.000Z'))
    await writeInstance(recordFor(INSTANCE_B, '2026-02-01T00:00:00.000Z'))

    const corrupted = recordFor('2f2f2f2f-1111-4222-8333-444444444444')
    const corruptedDir = join(paths.instancesDir, corrupted.id)
    await mkdir(corruptedDir, { recursive: true })
    await writeFile(join(corruptedDir, 'instance.json'), '{not-json', 'utf8')

    await mkdir(join(paths.instancesDir, 'not-a-uuid'), { recursive: true })

    const listed = await store.list()
    expect(listed.map((instance) => instance.id)).toEqual([INSTANCE_B, INSTANCE_A])
    expect(listed.every((instance) => instance.playable)).toBe(true)
  })

  it('marks an instance without a content directory as not playable', async () => {
    await writeInstance(recordFor(INSTANCE_A), { content: false })

    const listed = await store.list()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: INSTANCE_A, playable: false })
  })

  it('returns an empty list when the instances directory does not exist', async () => {
    await expect(store.list()).resolves.toEqual([])
  })
})

describe('InstanceStore.get', () => {
  it('returns the record with a playable flag and no issue', async () => {
    await writeInstance(recordFor(INSTANCE_A))
    const instance = await store.get(INSTANCE_A)
    expect(instance.playable).toBe(true)
    expect(instance.issue).toBeUndefined()
  })

  it('attaches INSTANCE_INVALID when the content directory is missing', async () => {
    await writeInstance(recordFor(INSTANCE_A), { content: false })
    const instance = await store.get(INSTANCE_A)
    expect(instance.playable).toBe(false)
    expect(instance.issue).toMatchObject({ code: 'INSTANCE_INVALID' })
  })

  it('rejects missing records and invalid ids', async () => {
    const missing = await captureAsyncBusinessError(store.get(INSTANCE_A))
    expect(missing.code).toBe('INSTANCE_NOT_FOUND')

    expect(() => assertInstanceId('../escape')).toThrow()
    const invalid = await captureAsyncBusinessError(store.get('../escape'))
    expect(invalid.code).toBe('INSTANCE_NOT_FOUND')
  })

  it('rejects a record whose id does not match its directory', async () => {
    const instanceDir = join(paths.instancesDir, INSTANCE_A)
    await mkdir(instanceDir, { recursive: true })
    const record = recordFor(INSTANCE_B)
    await writeFile(join(instanceDir, 'instance.json'), JSON.stringify(record), 'utf8')

    const error = await captureAsyncBusinessError(store.get(INSTANCE_A))
    expect(error.code).toBe('INSTANCE_INVALID')
  })
})

const LEGACY_VERSION_ID = 'fabric-loader-0.16.9-1.20.1'

function legacyRecordFor(id: string, loader: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: 1,
    id,
    name: '旧版整合包',
    directory: id,
    minecraftVersion: '1.20.1',
    loader: { type: 'fabric', version: '0.16.9', ...loader },
    java: { mode: 'auto' },
    source: { kind: 'featured', packVersion: '8.0.0', sha256: 'b'.repeat(64) },
    installedAt: '2026-01-01T00:00:00.000Z',
    installTaskId: 'legacy-install',
    modCount: 3
  })
}

async function writeLegacyInstance(
  id: string,
  options: { withVersion?: boolean; raw?: string } = {}
): Promise<{ instanceDir: string; recordPath: string }> {
  const instanceDir = join(paths.instancesDir, id)
  await mkdir(join(instanceDir, '.minecraft', 'saves', 'world'), { recursive: true })
  const recordPath = join(instanceDir, 'instance.json')
  await writeFile(recordPath, options.raw ?? legacyRecordFor(id), 'utf8')
  if (options.withVersion !== false) {
    const versionDir = join(paths.gameDir, 'versions', LEGACY_VERSION_ID)
    await mkdir(versionDir, { recursive: true })
    await writeFile(
      join(versionDir, `${LEGACY_VERSION_ID}.json`),
      JSON.stringify({ id: LEGACY_VERSION_ID }),
      'utf8'
    )
  }
  return { instanceDir, recordPath }
}

describe('InstanceStore schema 1 migration', () => {
  it('migrates a readable Fabric record once version metadata exists', async () => {
    const { recordPath } = await writeLegacyInstance(INSTANCE_A)
    const original = await readFile(recordPath, 'utf8')

    const instance = await store.get(INSTANCE_A)
    expect(instance.playable).toBe(true)
    expect(instance.schemaVersion).toBe(3)
    expect(instance.loader).toEqual({
      type: 'fabric',
      version: '0.16.9',
      versionId: LEGACY_VERSION_ID
    })
    expect(instance.runtimeJavaMajor).toBe(17)
    expect(instance.installerJavaMajor).toBeUndefined()

    const migrated = JSON.parse(await readFile(recordPath, 'utf8'))
    expect(migrated.schemaVersion).toBe(3)
    expect(migrated.loader.versionId).toBe(LEGACY_VERSION_ID)
    expect(await readFile(`${recordPath}.schema1.bak`, 'utf8')).toBe(original)
  })

  it('keeps a legacy record and save data untouched when migration cannot persist', async () => {
    const { instanceDir, recordPath } = await writeLegacyInstance(INSTANCE_A)
    const original = await readFile(recordPath, 'utf8')
    await writeFile(`${recordPath}.schema1.bak`, original, 'utf8')
    const world = join(instanceDir, '.minecraft', 'saves', 'world', 'level.dat')
    await writeFile(world, 'world-data', 'utf8')
    await chmod(instanceDir, 0o500)
    try {
      const instance = await store.get(INSTANCE_A)
      expect(instance.schemaVersion).toBe(3)
      expect(instance.loader.versionId).toBe(LEGACY_VERSION_ID)
    } finally {
      await chmod(instanceDir, 0o700)
    }
    expect(await readFile(recordPath, 'utf8')).toBe(original)
    expect(await readFile(`${recordPath}.schema1.bak`, 'utf8')).toBe(original)
    expect(await readFile(world, 'utf8')).toBe('world-data')
  })

  it('reads a legacy record without version metadata without rewriting it', async () => {
    const { recordPath } = await writeLegacyInstance(INSTANCE_A, { withVersion: false })
    const original = await readFile(recordPath, 'utf8')

    const instance = await store.get(INSTANCE_A)
    expect(instance.loader.versionId).toBe(LEGACY_VERSION_ID)
    expect(instance.playable).toBe(true)
    expect(await readFile(recordPath, 'utf8')).toBe(original)
    await expect(readFile(`${recordPath}.schema1.bak`, 'utf8')).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('rejects invalid legacy loaders without overwriting the original record', async () => {
    const invalidLoader = await writeLegacyInstance(INSTANCE_A, {
      raw: legacyRecordFor(INSTANCE_A, { type: 'quilt' })
    })
    const original = await readFile(invalidLoader.recordPath, 'utf8')
    const error = await captureAsyncBusinessError(store.get(INSTANCE_A))
    expect(error.code).toBe('INSTANCE_INVALID')
    expect(await readFile(invalidLoader.recordPath, 'utf8')).toBe(original)
    await expect(readFile(`${invalidLoader.recordPath}.schema1.bak`, 'utf8')).rejects.toMatchObject(
      { code: 'ENOENT' }
    )

    const missingVersionId = await writeLegacyInstance(INSTANCE_B, { withVersion: false })
    await writeFile(
      missingVersionId.recordPath,
      JSON.stringify({ ...JSON.parse(legacyRecordFor(INSTANCE_B)), schemaVersion: 2 }),
      'utf8'
    )
    const invalid = await captureAsyncBusinessError(store.get(INSTANCE_B))
    expect(invalid.code).toBe('INSTANCE_INVALID')
  })
})

describe('InstanceStore cross-process record locking', () => {
  it('waits for a record lock held by another process before updating modCount', async () => {
    const { recordPath } = await writeLegacyInstance(INSTANCE_A)
    const external = await acquireFileLock(instanceRecordLockPath(paths, INSTANCE_A), {
      purpose: 'test-other-process'
    })
    const pending = store.updateModCount(INSTANCE_A, 9)
    await new Promise((resolve) => setTimeout(resolve, 75))
    await external.release()

    const updated = await pending
    expect(updated.modCount).toBe(9)
    const migrated = JSON.parse(await readFile(recordPath, 'utf8'))
    expect(migrated.schemaVersion).toBe(3)
    expect(migrated.modCount).toBe(9)
  })

  it('defers legacy migration while another process holds the record lock', async () => {
    const { recordPath } = await writeLegacyInstance(INSTANCE_A)
    const original = await readFile(recordPath, 'utf8')
    const external = await acquireFileLock(instanceRecordLockPath(paths, INSTANCE_A), {
      purpose: 'test-other-process'
    })
    try {
      const instance = await store.get(INSTANCE_A)
      expect(instance.schemaVersion).toBe(3)
      expect(await readFile(recordPath, 'utf8')).toBe(original)
    } finally {
      await external.release()
    }

    await store.get(INSTANCE_A)
    const migrated = JSON.parse(await readFile(recordPath, 'utf8'))
    expect(migrated.schemaVersion).toBe(3)
    expect(await readFile(`${recordPath}.schema1.bak`, 'utf8')).toBe(original)
  })

  it('migrates a legacy record during a direct update and keeps the backup', async () => {
    const { recordPath } = await writeLegacyInstance(INSTANCE_A)
    const original = await readFile(recordPath, 'utf8')

    const updated = await store.updateModCount(INSTANCE_A, 7)
    expect(updated.schemaVersion).toBe(3)
    expect(updated.modCount).toBe(7)
    const persisted = JSON.parse(await readFile(recordPath, 'utf8'))
    expect(persisted).toMatchObject({ schemaVersion: 3, modCount: 7 })
    expect(persisted.loader.versionId).toBe(LEGACY_VERSION_ID)
    expect(await readFile(`${recordPath}.schema1.bak`, 'utf8')).toBe(original)
  })
})

describe('InstanceStore.isPlayable', () => {
  it('accepts an empty content directory and rejects a file in its place', async () => {
    const record = recordFor(INSTANCE_A)
    await writeInstance(record)
    expect(await store.isPlayable(record)).toBe(true)

    await writeInstance(recordFor(INSTANCE_B), { contentAsFile: true })
    expect(await store.isPlayable(recordFor(INSTANCE_B))).toBe(false)
  })

  it('is not fooled by a content directory without the commit marker', async () => {
    const record = recordFor(INSTANCE_A)
    await mkdir(join(paths.instancesDir, record.id, '.minecraft'), { recursive: true })
    expect(await store.isPlayable(record)).toBe(false)
  })
})

describe('validateInstanceRecord Java selection', () => {
  function withJava(java: unknown): unknown {
    return { ...recordFor(INSTANCE_A), java }
  }

  function expectInvalidJava(java: unknown): void {
    let captured: BusinessError | undefined
    try {
      validateInstanceRecord(withJava(java))
    } catch (error) {
      captured = error as BusinessError
    }
    expect(captured?.code).toBe('INSTANCE_INVALID')
  }

  it('rejects auto with conflicting selection fields', () => {
    expectInvalidJava({ mode: 'auto', path: '/opt/java/bin/java' })
    expectInvalidJava({ mode: 'auto', runtimeId: 'temurin-17' })
    expect(validateInstanceRecord(withJava({ mode: 'auto' })).java).toEqual({ mode: 'auto' })
  })

  it('requires an absolute Java executable path for manual and rejects runtimeId', () => {
    const record = validateInstanceRecord(
      withJava({ mode: 'manual', path: ' /opt/java/bin/java ' })
    )
    expect(record.java).toEqual({ mode: 'manual', path: '/opt/java/bin/java' })

    const windows = validateInstanceRecord(
      withJava({ mode: 'manual', path: 'C:\\Java\\bin\\java.exe' })
    )
    expect(windows.java).toEqual({ mode: 'manual', path: 'C:\\Java\\bin\\java.exe' })

    expectInvalidJava({ mode: 'manual', path: '/opt/java/bin/java', runtimeId: 'temurin-17' })
    expectInvalidJava({ mode: 'manual' })
    expectInvalidJava({ mode: 'manual', path: '' })
    expectInvalidJava({ mode: 'manual', path: 'relative/bin/java' })
    expectInvalidJava({ mode: 'manual', path: '/opt/java/bin/not-java' })
    expectInvalidJava({ mode: 'manual', path: 42 })
  })

  it('requires a safe runtime ID for managed and rejects path', () => {
    const record = validateInstanceRecord(
      withJava({ mode: 'managed', runtimeId: 'temurin-21-arm64' })
    )
    expect(record.java).toEqual({ mode: 'managed', runtimeId: 'temurin-21-arm64' })

    expectInvalidJava({
      mode: 'managed',
      runtimeId: 'temurin-21-arm64',
      path: '/opt/java/bin/java'
    })
    expectInvalidJava({ mode: 'managed' })
    expectInvalidJava({ mode: 'managed', runtimeId: '' })
    expectInvalidJava({ mode: 'managed', runtimeId: 'bad id!' })
    expectInvalidJava({ mode: 'managed', runtimeId: '../escape' })
    expectInvalidJava({ mode: 'managed', runtimeId: 17 })
  })

  it('rejects missing and unknown modes', () => {
    expectInvalidJava({})
    expectInvalidJava({ path: '/opt/java/bin/java' })
    expectInvalidJava({ mode: 'system', path: '/opt/java/bin/java' })
  })
})
