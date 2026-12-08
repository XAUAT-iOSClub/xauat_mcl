import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BusinessError } from '../src/shared/errors'
import {
  countEnabledMods,
  deleteModFile,
  importModFiles,
  listInstalledMods,
  setModEnabled
} from '../src/core/mods/inventory'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-mods-'))
})

afterEach(async () => {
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

async function writeJar(
  filePath: string,
  metadata: Record<string, unknown>,
  extra: Record<string, string | Uint8Array> = {}
): Promise<void> {
  await writeFile(filePath, archive({ 'fabric.mod.json': JSON.stringify(metadata), ...extra }))
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('listInstalledMods', () => {
  it('reads enabled and disabled top-level mods with metadata and icons', async () => {
    const modsDir = join(root, 'mods')
    await mkdir(join(modsDir, 'nested'), { recursive: true })
    await writeJar(
      join(modsDir, 'beta.jar'),
      { id: 'beta', name: 'Beta Mod', version: '2.0.0' },
      { 'META-INF/MANIFEST.MF': 'Implementation-Version: 2.0.0\n' }
    )
    await writeJar(
      join(modsDir, 'alpha.jar.disabled'),
      {
        id: 'alpha',
        name: 'Alpha Mod',
        version: '1.0.0',
        description: '§aAlpha\u0000Core',
        icon: 'icon.png'
      },
      { 'icon.png': PNG }
    )
    await writeJar(join(modsDir, 'nested', 'nested.jar'), { id: 'nested', name: 'Nested' })
    await writeFile(join(modsDir, 'notes.txt'), 'ignored')

    const list = await listInstalledMods(modsDir)

    expect(list.map((mod) => mod.fileName)).toEqual(['alpha.jar.disabled', 'beta.jar'])
    expect(list[0]).toMatchObject({
      enabled: false,
      name: 'Alpha Mod',
      modId: 'alpha',
      version: '1.0.0',
      description: 'Alpha Core',
      loaderKind: 'fabric'
    })
    expect(list[0]?.iconDataUrl).toMatch(/^data:image\/png;base64,/)
    expect(list[1]).toMatchObject({ enabled: true, name: 'Beta Mod', version: '2.0.0' })
  })

  it('returns an empty list when the mods directory does not exist', async () => {
    await expect(listInstalledMods(join(root, 'missing'))).resolves.toEqual([])
  })
})

describe('setModEnabled and deleteModFile', () => {
  it('renames between enabled and disabled names and stays idempotent', async () => {
    const modsDir = join(root, 'mods')
    await mkdir(modsDir, { recursive: true })
    await writeJar(join(modsDir, 'toggle.jar'), { id: 'toggle', name: 'Toggle' })

    await expect(setModEnabled(modsDir, 'toggle.jar', false)).resolves.toEqual({
      fileName: 'toggle.jar.disabled'
    })
    await expect(readdir(modsDir)).resolves.toEqual(['toggle.jar.disabled'])
    await expect(setModEnabled(modsDir, 'toggle.jar.disabled', true)).resolves.toEqual({
      fileName: 'toggle.jar'
    })
    await expect(setModEnabled(modsDir, 'toggle.jar', true)).resolves.toEqual({
      fileName: 'toggle.jar'
    })
    await expect(readdir(modsDir)).resolves.toEqual(['toggle.jar'])
  })

  it('rejects path traversal, missing files and conflicting targets', async () => {
    const modsDir = join(root, 'mods')
    await mkdir(modsDir, { recursive: true })
    await writeJar(join(modsDir, 'conflict.jar'), { id: 'conflict', name: 'Conflict' })
    await writeFile(join(modsDir, 'conflict.jar.disabled'), 'occupied')

    expect((await captureError(setModEnabled(modsDir, '../escape.jar', false))).code).toBe(
      'INVALID_INPUT'
    )
    expect((await captureError(setModEnabled(modsDir, 'missing.jar', false))).code).toBe(
      'CONTENT_NOT_FOUND'
    )
    expect((await captureError(setModEnabled(modsDir, 'conflict.jar', false))).code).toBe(
      'CONTENT_CONFLICT'
    )
  })

  it('deletes only existing regular mod files', async () => {
    const modsDir = join(root, 'mods')
    await mkdir(modsDir, { recursive: true })
    await writeJar(join(modsDir, 'remove.jar'), { id: 'remove', name: 'Remove' })

    await deleteModFile(modsDir, 'remove.jar')
    await expect(readdir(modsDir)).resolves.toEqual([])
    expect((await captureError(deleteModFile(modsDir, 'remove.jar'))).code).toBe(
      'CONTENT_NOT_FOUND'
    )
    expect((await captureError(deleteModFile(modsDir, 'remove.txt'))).code).toBe('INVALID_INPUT')
  })
})

describe('importModFiles', () => {
  it('imports valid jars and reports per-file skips without overwriting', async () => {
    const modsDir = join(root, 'mods')
    const sources = join(root, 'sources')
    await mkdir(modsDir, { recursive: true })
    await mkdir(sources, { recursive: true })

    await writeJar(join(modsDir, 'existing.jar'), { id: 'existing', name: 'Existing' })
    await writeJar(join(sources, 'good.jar'), { id: 'good', name: 'Good Mod' })
    await writeJar(join(sources, 'copy.jar'), { id: 'good', name: 'Good Mod Copy' })
    await writeFile(join(sources, 'existing.jar'), 'plain text')
    await writeFile(join(sources, 'broken.jar'), 'not a zip archive')
    await writeFile(
      join(sources, 'helper.litemod'),
      archive({ 'litemod.json': strToU8(JSON.stringify({ name: 'Helper', mcversion: '1.20.1' })) })
    )

    const result = await importModFiles({
      filePaths: [
        join(sources, 'good.jar'),
        join(sources, 'copy.jar'),
        join(sources, 'existing.jar'),
        join(sources, 'broken.jar'),
        join(sources, 'helper.litemod')
      ],
      minecraftVersion: '1.20.1',
      loaderType: 'fabric',
      modsDir
    })

    expect(result.imported).toEqual(['good.jar'])
    expect(result.skipped).toEqual([
      { fileName: 'copy.jar', reason: 'duplicate' },
      { fileName: 'existing.jar', reason: 'exists' },
      { fileName: 'broken.jar', reason: 'invalid' },
      { fileName: 'helper.litemod', reason: 'unsupported' }
    ])
    expect(result.modCount).toBe(2)
    await expect(readdir(modsDir)).resolves.toEqual(
      expect.arrayContaining(['existing.jar', 'good.jar'])
    )
  })

  it('allows litemods only for LiteLoader instances with matching versions', async () => {
    const modsDir = join(root, 'mods')
    const sources = join(root, 'sources')
    await mkdir(sources, { recursive: true })

    await writeFile(
      join(sources, 'ok.litemod'),
      archive({
        'litemod.json': strToU8(
          JSON.stringify({ name: 'Lite Mod', mcversion: '1.10.2', version: '1.0' })
        )
      })
    )
    await writeFile(
      join(sources, 'old.litemod'),
      archive({ 'litemod.json': strToU8(JSON.stringify({ name: 'Old Mod', mcversion: '1.7.10' })) })
    )

    const result = await importModFiles({
      filePaths: [join(sources, 'ok.litemod'), join(sources, 'old.litemod')],
      minecraftVersion: '1.10.2',
      loaderType: 'liteloader',
      modsDir
    })

    expect(result.imported).toEqual(['ok.litemod'])
    expect(result.skipped).toEqual([{ fileName: 'old.litemod', reason: 'unsupported' }])
    expect(result.modCount).toBe(1)
  })

  it('counts enabled jars recursively and ignores disabled or nested-disabled files', async () => {
    const modsDir = join(root, 'mods')
    await mkdir(join(modsDir, 'nested'), { recursive: true })
    await writeFile(join(modsDir, 'one.jar'), 'jar')
    await writeFile(join(modsDir, 'off.jar.disabled'), 'jar')
    await writeFile(join(modsDir, 'nested', 'two.jar'), 'jar')
    await writeFile(join(modsDir, 'nested', 'three.litemod'), 'mod')

    await expect(countEnabledMods(modsDir)).resolves.toBe(3)
    await expect(countEnabledMods(join(root, 'missing'))).resolves.toBe(0)
  })
})
