import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BusinessError } from '../src/shared/errors'
import {
  importLitemodFile,
  parseLitemodMetadata,
  readLitemodMetadata
} from '../src/core/mods/litemod'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-litemod-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writeLitemod(name: string, metadata: unknown): Promise<string> {
  const path = join(root, name)
  await writeFile(
    path,
    Buffer.from(
      zipSync({
        'litemod.json': strToU8(JSON.stringify(metadata)),
        'com/example/Mod.class': strToU8('class')
      })
    )
  )
  return path
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('litemod metadata', () => {
  it('normalizes name and optional fields', () => {
    expect(
      parseLitemodMetadata({
        name: ' Example Mod ',
        version: '1.0',
        mcversion: '1.10.2',
        author: 'Tester',
        extra: true
      })
    ).toEqual({
      id: 'Example Mod',
      name: 'Example Mod',
      version: '1.0',
      mcversion: '1.10.2',
      author: 'Tester'
    })
  })

  it('rejects missing names and malformed metadata files', async () => {
    expect((await captureError(readLitemodMetadata(join(root, 'missing.litemod')))).code).toBe(
      'INVALID_INPUT'
    )
    expect(
      (await captureError(Promise.resolve().then(() => parseLitemodMetadata({ version: '1.0' }))))
        .context
    ).toMatchObject({ field: 'name' })

    const brokenPath = join(root, 'broken.litemod')
    await writeFile(brokenPath, Buffer.from(zipSync({ 'litemod.json': strToU8('{oops') })))
    expect((await captureError(readLitemodMetadata(brokenPath))).code).toBe('PACK_INVALID')

    const noMetadata = join(root, 'nometa.litemod')
    await writeFile(noMetadata, Buffer.from(zipSync({ 'a.txt': strToU8('x') })))
    const missing = await captureError(readLitemodMetadata(noMetadata))
    expect(missing.code).toBe('PACK_INVALID')
    expect(missing.context).toMatchObject({ metadata: 'litemod.json' })
  })
})

describe('importLitemodFile', () => {
  it('copies a compatible mod into the instance and counts jars and litemods', async () => {
    const modsDir = join(root, 'instance', 'mods')
    await mkdir(modsDir, { recursive: true })
    await writeFile(join(modsDir, 'library.jar'), 'jar')
    const source = await writeLitemod('example.litemod', {
      name: 'Example Mod',
      version: '1.0',
      mcversion: '1.10.2'
    })
    const result = await importLitemodFile({
      filePath: source,
      minecraftVersion: '1.10.2',
      modsDir
    })
    expect(result).toMatchObject({
      fileName: 'example.litemod',
      metadata: { id: 'Example Mod', name: 'Example Mod', version: '1.0' },
      modCount: 2
    })
    await expect(readdir(modsDir)).resolves.toEqual(
      expect.arrayContaining(['example.litemod', 'library.jar'])
    )
    expect(await readFile(join(modsDir, 'example.litemod'))).toEqual(await readFile(source))
  })

  it('overwrites the same file but rejects a different file with the same mod name', async () => {
    const modsDir = join(root, 'mods')
    const first = await writeLitemod('first.litemod', { name: 'Same Mod', mcversion: '1.10.2' })
    await importLitemodFile({ filePath: first, minecraftVersion: '1.10.2', modsDir })

    const replacement = await writeLitemod('first.litemod', {
      name: 'Same Mod',
      version: '2.0',
      mcversion: '1.10.2'
    })
    await expect(
      importLitemodFile({ filePath: replacement, minecraftVersion: '1.10.2', modsDir })
    ).resolves.toMatchObject({ metadata: { version: '2.0' }, modCount: 1 })

    const duplicate = await writeLitemod('second.litemod', { name: 'Same Mod' })
    const error = await captureError(
      importLitemodFile({ filePath: duplicate, minecraftVersion: '1.10.2', modsDir })
    )
    expect(error.code).toBe('PACK_DUPLICATE_MOD')
    expect(error.context).toMatchObject({ modId: 'Same Mod' })
    await expect(readdir(modsDir)).resolves.toEqual(['first.litemod'])
  })

  it('rejects an incompatible game version and non-litemod files', async () => {
    const modsDir = join(root, 'mods')
    const source = await writeLitemod('old.litemod', { name: 'Old Mod', mcversion: '1.7.10' })
    const mismatch = await captureError(
      importLitemodFile({ filePath: source, minecraftVersion: '1.10.2', modsDir })
    )
    expect(mismatch.code).toBe('PACK_UNSUPPORTED')
    expect(mismatch.context).toMatchObject({
      reason: 'litemod-game-version',
      expected: '1.10.2',
      actual: '1.7.10'
    })
    await expect(readdir(modsDir).catch(() => [])).resolves.toEqual([])

    const jarPath = join(root, 'not-litemod.jar')
    await writeFile(jarPath, 'jar')
    expect((await captureError(readLitemodMetadata(jarPath))).context).toMatchObject({
      reason: 'litemod-extension'
    })
  })
})
