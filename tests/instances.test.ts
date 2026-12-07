import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDataPaths, type DataPaths } from '../src/core/data/paths'
import { InstanceStore, assertInstanceId } from '../src/core/instances/store'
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
    schemaVersion: 1,
    id,
    name: `实例 ${id.slice(0, 4)}`,
    directory: id,
    minecraftVersion: '1.20.1',
    loader: { type: 'fabric', version: '0.16.9' },
    java: { mode: 'auto' },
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
