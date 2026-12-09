import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BusinessError } from '../src/shared/errors'
import {
  deleteResourcePackFile,
  importResourcePackFiles,
  listInstalledResourcePacks,
  readResourcePackMetadata
} from '../src/core/resourcepacks/inventory'
import {
  deleteShaderPackFile,
  importShaderPackFiles,
  listInstalledShaderPacks
} from '../src/core/shaderpacks/inventory'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-packs-'))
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

async function writePack(
  filePath: string,
  meta: unknown,
  extra: Record<string, string | Uint8Array> = {}
): Promise<void> {
  await writeFile(
    filePath,
    archive({
      ...(meta === undefined ? {} : { 'pack.mcmeta': JSON.stringify(meta) }),
      ...extra
    })
  )
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('resource pack metadata and listing', () => {
  it('parses pack descriptions, formats and icons', async () => {
    const packPath = join(root, 'build.zip')
    await writeFile(
      packPath,
      archive({
        'pack.mcmeta': `\uFEFF${JSON.stringify({
          pack: {
            pack_format: 34,
            description: { text: 'Hello ', extra: [{ text: 'World' }] }
          }
        })}`,
        'pack.png': PNG
      })
    )

    await expect(readResourcePackMetadata(packPath)).resolves.toEqual({
      name: 'build',
      description: 'Hello World',
      packFormat: 34,
      iconEntry: 'pack.png'
    })
  })

  it('falls back to the file stem for malformed or missing metadata', async () => {
    const broken = join(root, 'broken.zip')
    await writeFile(broken, archive({ 'pack.mcmeta': '{oops' }))
    await expect(readResourcePackMetadata(broken)).resolves.toEqual({ name: 'broken' })

    const noMeta = join(root, 'plain.zip')
    await writeFile(noMeta, archive({ 'readme.txt': 'x' }))
    await expect(readResourcePackMetadata(noMeta)).resolves.toEqual({ name: 'plain' })
  })

  it('lists top-level zip packs with icons and skips other files', async () => {
    const dir = join(root, 'resourcepacks')
    await mkdir(join(dir, 'folder.zip'), { recursive: true })
    await writePack(join(dir, 'b.zip'), { pack: { pack_format: 15 } })
    await writePack(
      join(dir, 'a.zip'),
      { pack: { pack_format: 34, description: 'Styled' } },
      { 'pack.png': PNG }
    )
    await writeFile(join(dir, 'notes.txt'), 'ignored')

    const list = await listInstalledResourcePacks(dir)

    expect(list.map((pack) => pack.fileName)).toEqual(['a.zip', 'b.zip'])
    expect(list[0]).toMatchObject({ name: 'a', description: 'Styled', packFormat: 34 })
    expect(list[0]?.iconDataUrl).toMatch(/^data:image\/png;base64,/)
    expect(list[1]).toMatchObject({ name: 'b', packFormat: 15 })
  })
})

describe('resource pack import and delete', () => {
  it('imports valid packs and reports invalid and existing files', async () => {
    const dir = join(root, 'resourcepacks')
    const sources = join(root, 'sources')
    await mkdir(dir, { recursive: true })
    await mkdir(sources, { recursive: true })

    await writePack(join(dir, 'existing.zip'), { pack: { pack_format: 15 } })
    await writePack(join(sources, 'existing.zip'), { pack: { pack_format: 15 } })
    await writePack(join(sources, 'pack.zip'), { pack: { pack_format: 34, description: 'New' } })
    await writeFile(join(sources, 'broken.zip'), 'not a zip')
    await writePack(join(sources, 'nometa.zip'), undefined, { 'readme.txt': 'x' })

    const result = await importResourcePackFiles({
      filePaths: [
        join(sources, 'pack.zip'),
        join(sources, 'broken.zip'),
        join(sources, 'nometa.zip'),
        join(sources, 'existing.zip')
      ],
      dir
    })

    expect(result.imported).toEqual(['pack.zip'])
    expect(result.skipped).toEqual([
      { fileName: 'broken.zip', reason: 'invalid' },
      { fileName: 'nometa.zip', reason: 'invalid' },
      { fileName: 'existing.zip', reason: 'exists' }
    ])
    await expect(readdir(dir)).resolves.toEqual(
      expect.arrayContaining(['pack.zip', 'existing.zip'])
    )
  })

  it('deletes packs and rejects invalid or missing names', async () => {
    const dir = join(root, 'resourcepacks')
    await mkdir(dir, { recursive: true })
    await writePack(join(dir, 'pack.zip'), { pack: { pack_format: 34 } })

    await deleteResourcePackFile(dir, 'pack.zip')
    await expect(readdir(dir)).resolves.toEqual([])
    expect((await captureError(deleteResourcePackFile(dir, 'pack.jar'))).code).toBe('INVALID_INPUT')
    expect((await captureError(deleteResourcePackFile(dir, 'pack.zip'))).code).toBe(
      'CONTENT_NOT_FOUND'
    )
  })
})

describe('shader pack inventory', () => {
  it('lists sorted zip stems', async () => {
    const dir = join(root, 'shaderpacks')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'BSL.zip'), archive({ 'shaders/a.fsh': 'x' }))
    await writeFile(join(dir, 'MakeUp.zip'), archive({ 'shaders/b.fsh': 'x' }))
    await writeFile(join(dir, 'notes.txt'), 'ignored')

    await expect(listInstalledShaderPacks(dir)).resolves.toEqual([
      { fileName: 'BSL.zip', name: 'BSL' },
      { fileName: 'MakeUp.zip', name: 'MakeUp' }
    ])
  })

  it('imports valid archives, skips invalid or existing files and deletes by name', async () => {
    const dir = join(root, 'shaderpacks')
    const sources = join(root, 'sources')
    await mkdir(dir, { recursive: true })
    await mkdir(sources, { recursive: true })
    await writeFile(join(sources, 'old.zip'), 'not a zip')
    await writeFile(join(sources, 'bsl.zip'), archive({ 'shaders/a.fsh': 'x' }))
    await writeFile(join(sources, 'makeup.zip'), archive({ 'shaders/b.fsh': 'x' }))
    await writeFile(join(dir, 'bsl.zip'), archive({ 'shaders/a.fsh': 'existing' }))

    const result = await importShaderPackFiles({
      filePaths: [join(sources, 'old.zip'), join(sources, 'bsl.zip'), join(sources, 'makeup.zip')],
      dir,
      platform: 'win32'
    })

    expect(result.imported).toEqual(['makeup.zip'])
    expect(result.skipped).toEqual([
      { fileName: 'old.zip', reason: 'invalid' },
      { fileName: 'bsl.zip', reason: 'exists' }
    ])
    expect(result.warnings).toEqual([])

    await deleteShaderPackFile(dir, 'bsl.zip')
    await expect(readdir(dir)).resolves.toEqual(['makeup.zip'])
    expect((await captureError(deleteShaderPackFile(dir, 'bsl.zip'))).code).toBe(
      'CONTENT_NOT_FOUND'
    )
    expect((await captureError(deleteShaderPackFile(dir, 'bsl.txt'))).code).toBe('INVALID_INPUT')
  })

  it('imports compute shader packs on macOS but reports a compatibility warning', async () => {
    const sources = join(root, 'sources')
    await mkdir(sources, { recursive: true })
    await writeFile(
      join(sources, 'photon.zip'),
      archive({
        'shaders/composite.fsh': 'x',
        'shaders/world0/deferred4_a.csh': '#version 430\n'
      })
    )
    await writeFile(join(sources, 'bsl.zip'), archive({ 'shaders/a.fsh': 'x' }))

    const darwinDir = join(root, 'shaderpacks-darwin')
    const darwin = await importShaderPackFiles({
      filePaths: [join(sources, 'photon.zip'), join(sources, 'bsl.zip')],
      dir: darwinDir,
      platform: 'darwin'
    })

    expect(darwin.imported).toEqual(['photon.zip', 'bsl.zip'])
    expect(darwin.warnings).toEqual([
      { fileName: 'photon.zip', reason: 'compute-shader-unsupported' }
    ])
    await expect(readdir(darwinDir)).resolves.toEqual(
      expect.arrayContaining(['photon.zip', 'bsl.zip'])
    )

    const linux = await importShaderPackFiles({
      filePaths: [join(sources, 'photon.zip')],
      dir: join(root, 'shaderpacks-linux'),
      platform: 'linux'
    })
    expect(linux.imported).toEqual(['photon.zip'])
    expect(linux.warnings).toEqual([])
  })
})
