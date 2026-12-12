import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildCurseForgeInstallPlan,
  readCurseForgeManifest
} from '../src/core/pack/curseforge'
import type { ResourceCatalogApi } from '../src/core/resources/provider'
import type {
  ResourceFileHash,
  ResourceVersionFile,
  ResourceVersionSummary
} from '../src/shared/dto-capabilities'
import { businessError, type BusinessError, type ErrorCode } from '../src/shared/errors'

let root: string
let archivePath: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-curseforge-pack-'))
  archivePath = join(root, 'pack.zip')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    minecraft: {
      version: '1.20.1',
      modLoaders: [{ id: 'forge-47.2.0', primary: true }]
    },
    manifestType: 'minecraftModpack',
    manifestVersion: 1,
    name: 'CF Test Pack',
    version: '1.0.0',
    author: 'XAUATMC',
    files: [
      { projectID: 238222, fileID: 4700000, required: true },
      { projectID: 123456, fileID: 4700001, required: false }
    ],
    overrides: 'overrides',
    ...overrides
  }
}

function fileRecord(projectID: number, fileID: number, required = true): Record<string, unknown> {
  return { projectID, fileID, required }
}

async function writeArchive(manifest: unknown, extra: Zippable = {}): Promise<string> {
  const entries: Zippable = {
    'manifest.json': strToU8(JSON.stringify(manifest)),
    ...extra
  }
  await writeFile(archivePath, Buffer.from(zipSync(entries)))
  return archivePath
}

function hashOf(content: string): ResourceFileHash {
  return {
    sha1: createHash('sha1').update(content).digest('hex'),
    sha256: createHash('sha256').update(content).digest('hex'),
    sha512: createHash('sha512').update(content).digest('hex')
  }
}

interface CfVersionInput {
  projectId: string
  fileId: string
  fileName?: string
  content?: string
  restricted?: boolean
  hashes?: ResourceFileHash
}

function cfVersion(input: CfVersionInput): ResourceVersionSummary {
  const content = input.content ?? `${input.projectId}/${input.fileId}`
  const file: ResourceVersionFile = {
    fileId: input.fileId,
    fileName: input.fileName ?? `mod-${input.projectId}.jar`,
    sizeBytes: Buffer.byteLength(content),
    hashes: input.hashes ?? hashOf(content),
    url: `https://edge.forgecdn.net/files/${input.fileId}/mod.jar`,
    restricted: input.restricted ?? false
  }
  return {
    provider: 'curseforge',
    projectId: input.projectId,
    versionId: input.fileId,
    name: `CurseForge Project ${input.projectId}`,
    versionNumber: input.fileId,
    gameVersions: ['1.20.1'],
    loaders: ['forge'],
    dependencies: [],
    files: [file]
  }
}

function createCatalog(versions: ResourceVersionSummary[]): ResourceCatalogApi {
  return {
    capabilities: () => [],
    search: async () => {
      throw new Error('search is not used by these tests')
    },
    getProject: async () => {
      throw new Error('getProject is not used by these tests')
    },
    listVersions: async () => {
      throw new Error('listVersions is not used by these tests')
    },
    getVersion: async (provider, projectId, versionId) => {
      const found = versions.find(
        (version) =>
          version.provider === provider &&
          version.projectId === projectId &&
          version.versionId === versionId
      )
      if (!found) throw businessError('RESOURCE_NOT_FOUND')
      return found
    }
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

async function expectCode(promise: Promise<unknown>, code: ErrorCode): Promise<BusinessError> {
  const error = await captureError(promise)
  expect(error.code).toBe(code)
  return error
}

describe('readCurseForgeManifest', () => {
  it('parses loader, files, and both override layers', async () => {
    await writeArchive(baseManifest(), {
      'overrides/config/example.toml': strToU8('enabled = true'),
      'client-overrides/options.txt': strToU8('lang:zh_cn')
    })

    const manifest = await readCurseForgeManifest(archivePath)
    expect(manifest.name).toBe('CF Test Pack')
    expect(manifest.minecraftVersion).toBe('1.20.1')
    expect(manifest.loader).toEqual({ type: 'forge', version: '47.2.0' })
    expect(manifest.files).toEqual([
      { projectId: 238222, fileId: 4700000, required: true },
      { projectId: 123456, fileId: 4700001, required: false }
    ])
    expect(manifest.overrides).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'config/example.toml', layer: 'overrides' }),
        expect.objectContaining({ path: 'options.txt', layer: 'client-overrides' })
      ])
    )
  })

  it('selects the primary loader among multiple declarations', async () => {
    await writeArchive(
      baseManifest({
        minecraft: {
          version: '1.20.1',
          modLoaders: [
            { id: 'forge-47.2.0', primary: false },
            { id: 'fabric-0.15.11', primary: true }
          ]
        }
      })
    )
    const manifest = await readCurseForgeManifest(archivePath)
    expect(manifest.loader).toEqual({ type: 'fabric', version: '0.15.11' })
  })

  it('ignores unsupported non-primary loaders but rejects an unsupported primary', async () => {
    await writeArchive(
      baseManifest({
        minecraft: {
          version: '1.20.1',
          modLoaders: [
            { id: 'rift-1.0.4', primary: false },
            { id: 'forge-47.2.0', primary: true }
          ]
        }
      })
    )
    const manifest = await readCurseForgeManifest(archivePath)
    expect(manifest.loader.type).toBe('forge')

    await writeArchive(
      baseManifest({
        minecraft: {
          version: '1.20.1',
          modLoaders: [{ id: 'rift-1.0.4', primary: true }]
        }
      })
    )
    await expectCode(readCurseForgeManifest(archivePath), 'PACK_UNSUPPORTED')
  })

  it('rejects duplicate file IDs', async () => {
    await writeArchive(
      baseManifest({
        files: [fileRecord(1, 10), fileRecord(2, 10)]
      })
    )
    await expectCode(readCurseForgeManifest(archivePath), 'PACK_INVALID')
  })

  it('rejects unsafe override paths', async () => {
    await writeArchive(baseManifest(), {
      'overrides/../escape.txt': strToU8('escape')
    })
    await expectCode(readCurseForgeManifest(archivePath), 'PACK_PATH_UNSAFE')
  })

  it('rejects archives without manifest.json', async () => {
    await writeFile(
      archivePath,
      Buffer.from(zipSync({ 'overrides/config/example.toml': strToU8('x') }))
    )
    await expectCode(readCurseForgeManifest(archivePath), 'PACK_INVALID')
  })
})

describe('buildCurseForgeInstallPlan', () => {
  it('resolves files and reports restricted, weak-hash, and missing entries', async () => {
    await writeArchive(
      baseManifest({
        files: [
          fileRecord(1, 10),
          fileRecord(2, 20),
          fileRecord(3, 30),
          fileRecord(4, 40),
          fileRecord(5, 50)
        ]
      })
    )
    const catalog = createCatalog([
      cfVersion({ projectId: '1', fileId: '10', fileName: 'jei.jar', content: 'jei-bytes' }),
      cfVersion({ projectId: '2', fileId: '20', fileName: 'restricted.jar', restricted: true }),
      cfVersion({ projectId: '3', fileId: '30', fileName: 'weak.jar', hashes: {} }),
      cfVersion({
        projectId: '5',
        fileId: '50',
        fileName: '../../evil mod.jar',
        content: 'sanitized'
      })
    ])

    const plan = await buildCurseForgeInstallPlan({ archivePath, catalog })
    expect(plan.blocked).toBe(true)
    expect(plan.files).toHaveLength(2)
    expect(plan.files[0]).toMatchObject({
      projectId: '1',
      fileId: '10',
      fileName: 'jei.jar',
      relativePath: 'mods/jei.jar',
      sizeBytes: Buffer.byteLength('jei-bytes'),
      restricted: false
    })
    expect(plan.files[0]!.sha1).toBe(hashOf('jei-bytes').sha1)
    expect(plan.files[0]!.downloadUrl).toMatch(/^https:\/\//)
    expect(plan.files[1]!.relativePath.startsWith('mods/')).toBe(true)
    expect(plan.files[1]!.relativePath.includes('../')).toBe(false)

    expect(plan.missing).toHaveLength(3)
    expect(plan.missing.map((entry) => entry.reason)).toEqual([
      'restricted',
      'weak-hash',
      'not-found'
    ])
    expect(plan.missing[0]).toMatchObject({ projectId: '2', fileId: '20' })
    expect(plan.missing[2]).toMatchObject({ projectId: '4', fileId: '40' })
  })

  it('disambiguates duplicate mod file names', async () => {
    await writeArchive(
      baseManifest({ files: [fileRecord(1, 10), fileRecord(2, 20)] })
    )
    const catalog = createCatalog([
      cfVersion({ projectId: '1', fileId: '10', fileName: 'same.jar', content: 'one' }),
      cfVersion({ projectId: '2', fileId: '20', fileName: 'same.jar', content: 'two' })
    ])
    const plan = await buildCurseForgeInstallPlan({ archivePath, catalog })
    expect(plan.blocked).toBe(false)
    expect(plan.files).toHaveLength(2)
    expect(plan.files[0]!.relativePath).toBe('mods/same.jar')
    expect(plan.files[1]!.relativePath).not.toBe('mods/same.jar')
  })

  it('enforces the 500 file plan cap', async () => {
    const files = Array.from({ length: 501 }, (_, index) => fileRecord(1, index + 1))
    await writeArchive(baseManifest({ files }))
    await expectCode(
      buildCurseForgeInstallPlan({ archivePath, catalog: createCatalog([]) }),
      'PACK_LIMIT_EXCEEDED'
    )
  })
})
