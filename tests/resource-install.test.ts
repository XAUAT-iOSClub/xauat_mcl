import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDataPaths, type DataPaths } from '../src/core/data/paths'
import { DEFAULT_ROOT_ID, RootStore } from '../src/core/instances/roots'
import { InstanceStore } from '../src/core/instances/store'
import { ResourceInstaller } from '../src/core/resources/install'
import {
  createEmptyResourceLock,
  findEntry,
  readResourceLock,
  removeEntry,
  upsertEntries,
  writeResourceLock,
  type ResourceLockEntry
} from '../src/core/resources/lockfile'
import type { ResourceCatalogApi } from '../src/core/resources/provider'
import { resolveInstallPlan } from '../src/core/resources/resolve'
import type { InstanceRecord } from '../src/shared/dto'
import type {
  InstallPlanRequest,
  ResourceDependency,
  ResourceFileHash,
  ResourceKind,
  ResourceVersionFile,
  ResourceVersionSummary
} from '../src/shared/dto-capabilities'
import { businessError, type BusinessError, type ErrorCode } from '../src/shared/errors'

const INSTANCE_ID = '11111111-1111-4111-8111-111111111111'
const FIXED_NOW = '2026-12-12T00:00:00.000Z'
const TRASH_STAMP = '2026-12-12T00-00-00-000Z'

let root: string
let paths: DataPaths
let roots: RootStore
let instances: InstanceStore
let downloads: Map<string, Buffer>

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-resource-install-'))
  paths = createDataPaths(root)
  roots = new RootStore(paths)
  await roots.init()
  instances = new InstanceStore(paths, roots)
  downloads = new Map()
  await writeInstance()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function minecraftDir(): string {
  return join(paths.root, 'instances', INSTANCE_ID, '.minecraft')
}

async function writeInstance(revision = 1): Promise<InstanceRecord> {
  const instanceDir = join(paths.root, 'instances', INSTANCE_ID)
  await mkdir(join(instanceDir, '.minecraft', 'mods'), { recursive: true })
  const record: InstanceRecord = {
    schemaVersion: 3,
    id: INSTANCE_ID,
    name: '测试实例',
    directory: INSTANCE_ID,
    rootId: DEFAULT_ROOT_ID,
    minecraftVersion: '1.20.1',
    loader: {
      type: 'fabric',
      version: '0.16.9',
      versionId: 'fabric-loader-0.16.9-1.20.1'
    },
    java: { mode: 'auto' },
    revision,
    source: { kind: 'manual' },
    installedAt: '2026-12-01T00:00:00.000Z',
    installTaskId: 'task-1',
    modCount: 0
  }
  await writeFile(join(instanceDir, 'instance.json'), JSON.stringify(record))
  return record
}

function hashSet(content: Buffer): ResourceFileHash {
  return {
    sha1: createHash('sha1').update(content).digest('hex'),
    sha256: createHash('sha256').update(content).digest('hex'),
    sha512: createHash('sha512').update(content).digest('hex')
  }
}

interface FixtureFileInput {
  fileName: string
  content?: string
  restricted?: boolean
  url?: string
  hashes?: ResourceFileHash
  fileId?: string
}

function fixtureFile(
  projectId: string,
  versionId: string,
  input: FixtureFileInput
): ResourceVersionFile {
  const content = Buffer.from(input.content ?? `${projectId}/${versionId}/${input.fileName}`)
  const url = input.url ?? `https://cdn.example.test/${projectId}/${versionId}/${input.fileName}`
  downloads.set(url, content)
  return {
    fileId: input.fileId ?? `${projectId}-${versionId}-file`,
    fileName: input.fileName,
    sizeBytes: content.length,
    hashes: input.hashes ?? hashSet(content),
    url,
    restricted: input.restricted ?? false
  }
}

interface FixtureVersionInput {
  projectId: string
  versionId: string
  versionNumber?: string
  dependencies?: ResourceDependency[]
  files: ResourceVersionFile[]
  gameVersions?: string[]
  loaders?: string[]
  publishedAt?: string
}

function fixtureVersion(input: FixtureVersionInput): ResourceVersionSummary {
  return {
    provider: 'modrinth',
    projectId: input.projectId,
    versionId: input.versionId,
    name: `Project ${input.projectId}`,
    versionNumber: input.versionNumber ?? input.versionId,
    gameVersions: input.gameVersions ?? ['1.20.1'],
    loaders: input.loaders ?? ['fabric'],
    dependencies: input.dependencies ?? [],
    files: input.files,
    ...(input.publishedAt ? { publishedAt: input.publishedAt } : {})
  }
}

function createCatalog(
  versions: ResourceVersionSummary[],
  options: { failListVersions?: boolean } = {}
): ResourceCatalogApi {
  return {
    capabilities: () => [],
    search: async () => {
      throw new Error('search is not used by these tests')
    },
    getProject: async () => {
      throw new Error('getProject is not used by these tests')
    },
    listVersions: async (provider, projectId, _kind, gameVersion, loader) => {
      if (options.failListVersions) throw businessError('RESOURCE_UNAVAILABLE')
      return versions.filter(
        (version) =>
          version.provider === provider &&
          version.projectId === projectId &&
          (gameVersion === undefined || version.gameVersions.includes(gameVersion)) &&
          (loader === undefined || version.loaders.includes(loader))
      )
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

function createFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const body = downloads.get(url)
    if (!body) return new Response('not found', { status: 404 })
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: { 'content-length': String(body.length) }
    })
  }) as typeof fetch
}

function createInstaller(catalog: ResourceCatalogApi): ResourceInstaller {
  return new ResourceInstaller({
    catalog,
    instances,
    roots,
    paths,
    fetchImpl: createFetch(),
    timeoutMs: 5_000,
    now: () => new Date(FIXED_NOW)
  })
}

function request(
  projectId: string,
  versionId: string,
  kind: ResourceKind = 'mod'
): InstallPlanRequest {
  return {
    instanceId: INSTANCE_ID,
    provider: 'modrinth',
    kind,
    projectId,
    versionId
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

function lockEntry(overrides: Partial<ResourceLockEntry> = {}): ResourceLockEntry {
  return {
    kind: 'mod',
    provider: 'modrinth',
    projectId: 'project-1',
    versionId: 'version-1',
    fileName: 'example.jar',
    relativePath: 'mods/example.jar',
    sha1: 'a'.repeat(40),
    sha512: 'b'.repeat(128),
    sha256: 'c'.repeat(64),
    sizeBytes: 10,
    sourceUrl: 'https://cdn.example.test/example.jar',
    installedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  }
}

describe('resource lockfile', () => {
  it('round-trips entries through atomic writes and supports lookup helpers', async () => {
    const lockPath = join(paths.root, 'lock-fixture', 'resource-lock.json')
    const lock = {
      ...createEmptyResourceLock(),
      instanceRevision: 3,
      updatedAt: '2026-12-12T00:00:00.000Z',
      entries: [lockEntry()]
    }
    await writeResourceLock(lockPath, lock)

    const snapshot = await readResourceLock(lockPath)
    expect(snapshot.corrupt).toBe(false)
    expect(snapshot.lock.entries).toHaveLength(1)
    expect(snapshot.lock.entries[0]).toMatchObject({
      projectId: 'project-1',
      relativePath: 'mods/example.jar',
      sha256: 'c'.repeat(64)
    })

    expect(findEntry(snapshot.lock, 'mods/example.jar')?.projectId).toBe('project-1')
    expect(findEntry(snapshot.lock, 'project-1')?.versionId).toBe('version-1')

    const updated = upsertEntries(snapshot.lock, [
      lockEntry({ versionId: 'version-2', sha256: 'd'.repeat(64) })
    ])
    expect(updated.entries).toHaveLength(1)
    expect(updated.entries[0]!.versionId).toBe('version-2')

    const removed = removeEntry(updated, 'mods/example.jar')
    expect(removed.entries).toHaveLength(0)
  })

  it('quarantines corrupt lock content and returns an empty lock', async () => {
    const lockPath = join(paths.root, 'lock-fixture', 'resource-lock.json')
    await writeResourceLock(lockPath, {
      ...createEmptyResourceLock(),
      entries: [lockEntry()]
    })
    await writeFile(lockPath, '{not valid json')

    const snapshot = await readResourceLock(lockPath)
    expect(snapshot.corrupt).toBe(true)
    expect(snapshot.lock.entries).toHaveLength(0)
    expect(snapshot.quarantinedPath).toBeDefined()
    const quarantined = await stat(snapshot.quarantinedPath!)
    expect(quarantined.isFile()).toBe(true)
    await expect(readFile(lockPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects schema-invalid entries when writing', async () => {
    const lockPath = join(paths.root, 'lock-fixture', 'resource-lock.json')
    const invalid = {
      ...createEmptyResourceLock(),
      entries: [lockEntry({ relativePath: '../escape.jar' })]
    }
    await expectCode(writeResourceLock(lockPath, invalid), 'INVALID_INPUT')
  })
})

describe('resolveInstallPlan', () => {
  it('adds required dependencies and keeps dependency file targets', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        dependencies: [{ kind: 'required', projectId: '200' }],
        files: [fixtureFile('100', '100-v1', { fileName: 'root.jar' })]
      }),
      fixtureVersion({
        projectId: '200',
        versionId: '200-v1',
        files: [fixtureFile('200', '200-v1', { fileName: 'dep.jar' })]
      })
    ])
    const record = await instances.readRecord(INSTANCE_ID)
    const plan = await resolveInstallPlan({
      catalog,
      request: request('100', '100-v1'),
      instance: record
    })
    expect(plan.blocked).toBe(false)
    expect(plan.files).toHaveLength(2)
    expect(plan.files.map((file) => file.relativePath)).toEqual([
      'mods/root.jar',
      'mods/dep.jar'
    ])
    expect(plan.files[1]!.projectId).toBe('200')
    expect(plan.files[1]!.versionId).toBe('200-v1')
  })

  it('reports optional dependencies as warnings without installing them', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        dependencies: [{ kind: 'optional', projectId: '200', name: 'Optional API' }],
        files: [fixtureFile('100', '100-v1', { fileName: 'root.jar' })]
      })
    ])
    const record = await instances.readRecord(INSTANCE_ID)
    const plan = await resolveInstallPlan({
      catalog,
      request: request('100', '100-v1'),
      instance: record
    })
    expect(plan.blocked).toBe(false)
    expect(plan.files).toHaveLength(1)
    expect(plan.warnings.some((warning) => warning.kind === 'optional-dependency')).toBe(true)
  })

  it('blocks incompatible dependencies that target an already planned project', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        dependencies: [
          { kind: 'required', projectId: '200' },
          { kind: 'incompatible', projectId: '200' }
        ],
        files: [fixtureFile('100', '100-v1', { fileName: 'root.jar' })]
      }),
      fixtureVersion({
        projectId: '200',
        versionId: '200-v1',
        files: [fixtureFile('200', '200-v1', { fileName: 'dep.jar' })]
      })
    ])
    const record = await instances.readRecord(INSTANCE_ID)
    const plan = await resolveInstallPlan({
      catalog,
      request: request('100', '100-v1'),
      instance: record
    })
    expect(plan.blocked).toBe(true)
    expect(plan.warnings.some((warning) => warning.kind === 'conflict')).toBe(true)
  })

  it('skips dependency cycles instead of looping', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        dependencies: [{ kind: 'required', projectId: '200' }],
        files: [fixtureFile('100', '100-v1', { fileName: 'root.jar' })]
      }),
      fixtureVersion({
        projectId: '200',
        versionId: '200-v1',
        dependencies: [{ kind: 'required', projectId: '100' }],
        files: [fixtureFile('200', '200-v1', { fileName: 'dep.jar' })]
      })
    ])
    const record = await instances.readRecord(INSTANCE_ID)
    const plan = await resolveInstallPlan({
      catalog,
      request: request('100', '100-v1'),
      instance: record
    })
    expect(plan.blocked).toBe(false)
    expect(plan.files).toHaveLength(2)
  })

  it('blocks plans whose dependency chain exceeds the depth limit', async () => {
    const versions: ResourceVersionSummary[] = []
    for (let index = 0; index <= 9; index += 1) {
      versions.push(
        fixtureVersion({
          projectId: `p${index}`,
          versionId: `p${index}-v1`,
          dependencies:
            index < 9 ? [{ kind: 'required', projectId: `p${index + 1}` }] : [],
          files: [
            fixtureFile(`p${index}`, `p${index}-v1`, { fileName: `p${index}.jar` })
          ]
        })
      )
    }
    const catalog = createCatalog(versions)
    const record = await instances.readRecord(INSTANCE_ID)
    const plan = await resolveInstallPlan({
      catalog,
      request: request('p0', 'p0-v1'),
      instance: record
    })
    expect(plan.blocked).toBe(true)
    expect(plan.files).toHaveLength(9)
    expect(plan.warnings.some((warning) => warning.kind === 'unresolved')).toBe(true)
  })

  it('blocks restricted root files and reports the restriction', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        files: [
          fixtureFile('100', '100-v1', { fileName: 'restricted.jar', restricted: true })
        ]
      })
    ])
    const record = await instances.readRecord(INSTANCE_ID)
    const plan = await resolveInstallPlan({
      catalog,
      request: request('100', '100-v1'),
      instance: record
    })
    expect(plan.blocked).toBe(true)
    expect(plan.files).toHaveLength(0)
    expect(plan.warnings.some((warning) => warning.kind === 'restricted')).toBe(true)
  })

  it('blocks required dependencies without a project identifier', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        dependencies: [{ kind: 'required', name: 'Mystery Library' }],
        files: [fixtureFile('100', '100-v1', { fileName: 'root.jar' })]
      })
    ])
    const record = await instances.readRecord(INSTANCE_ID)
    const plan = await resolveInstallPlan({
      catalog,
      request: request('100', '100-v1'),
      instance: record
    })
    expect(plan.blocked).toBe(true)
    expect(plan.warnings.some((warning) => warning.kind === 'unresolved')).toBe(true)
  })

  it('disambiguates duplicate target file names with a project suffix', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        dependencies: [{ kind: 'required', projectId: '200' }],
        files: [fixtureFile('100', '100-v1', { fileName: 'duplicate.jar' })]
      }),
      fixtureVersion({
        projectId: '200',
        versionId: '200-v1',
        files: [fixtureFile('200', '200-v1', { fileName: 'duplicate.jar' })]
      })
    ])
    const record = await instances.readRecord(INSTANCE_ID)
    const plan = await resolveInstallPlan({
      catalog,
      request: request('100', '100-v1'),
      instance: record
    })
    expect(plan.files).toHaveLength(2)
    expect(plan.files[0]!.relativePath).toBe('mods/duplicate.jar')
    expect(plan.files[1]!.relativePath).not.toBe('mods/duplicate.jar')
    expect(plan.files[1]!.relativePath).toContain('200')
    expect(plan.warnings.some((warning) => warning.kind === 'conflict')).toBe(true)
  })

  it('rejects modpack file installs', async () => {
    const catalog = createCatalog([])
    const record = await instances.readRecord(INSTANCE_ID)
    await expectCode(
      resolveInstallPlan({
        catalog,
        request: request('100', '100-v1', 'modpack'),
        instance: record
      }),
      'RESOURCE_CONFLICT'
    )
  })
})

describe('ResourceInstaller', () => {
  it('downloads, replaces, and records the resource lock', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        files: [fixtureFile('100', '100-v1', { fileName: 'test-mod.jar', content: 'new-content' })]
      })
    ])
    const installer = createInstaller(catalog)
    const target = join(minecraftDir(), 'mods', 'test-mod.jar')
    await writeFile(target, 'old-content')

    const plan = await installer.plan(request('100', '100-v1'))
    expect(plan.blocked).toBe(false)
    expect(plan.files).toHaveLength(1)
    expect(plan.warnings.some((warning) => warning.kind === 'replaces-file')).toBe(true)

    const result = await installer.commit(plan.planId)
    expect(result.installed).toEqual(['mods/test-mod.jar'])
    expect(await readFile(target, 'utf8')).toBe('new-content')

    const trashPath = join(
      paths.trashDir,
      'resources',
      INSTANCE_ID,
      TRASH_STAMP,
      'mods',
      'test-mod.jar'
    )
    expect(await readFile(trashPath, 'utf8')).toBe('old-content')

    const snapshot = await readResourceLock(
      join(paths.root, 'instances', INSTANCE_ID, 'resource-lock.json')
    )
    expect(snapshot.lock.entries).toHaveLength(1)
    expect(snapshot.lock.instanceRevision).toBe(1)
    expect(snapshot.lock.entries[0]).toMatchObject({
      kind: 'mod',
      provider: 'modrinth',
      projectId: '100',
      versionId: '100-v1',
      fileName: 'test-mod.jar',
      relativePath: 'mods/test-mod.jar',
      sha256: createHash('sha256').update('new-content').digest('hex'),
      sha1: createHash('sha1').update('new-content').digest('hex'),
      sha512: createHash('sha512').update('new-content').digest('hex'),
      sizeBytes: Buffer.byteLength('new-content'),
      primary: true
    })
    expect(snapshot.lock.entries[0]!.sourceUrl).toMatch(/^https:\/\//)
  })

  it('rejects the commit when a target changed after planning', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        files: [fixtureFile('100', '100-v1', { fileName: 'test-mod.jar', content: 'new-content' })]
      })
    ])
    const installer = createInstaller(catalog)
    const target = join(minecraftDir(), 'mods', 'test-mod.jar')
    await writeFile(target, 'original')

    const plan = await installer.plan(request('100', '100-v1'))
    await writeFile(target, 'user-edit-after-plan')

    await expectCode(installer.commit(plan.planId), 'RESOURCE_PLAN_STALE')
    expect(await readFile(target, 'utf8')).toBe('user-edit-after-plan')
    const snapshot = await readResourceLock(
      join(paths.root, 'instances', INSTANCE_ID, 'resource-lock.json')
    )
    expect(snapshot.lock.entries).toHaveLength(0)
  })

  it('cancels before downloading and leaves the target untouched', async () => {
    const catalog = createCatalog([
      fixtureVersion({
        projectId: '100',
        versionId: '100-v1',
        files: [fixtureFile('100', '100-v1', { fileName: 'test-mod.jar', content: 'new-content' })]
      })
    ])
    const installer = createInstaller(catalog)
    const plan = await installer.plan(request('100', '100-v1'))
    const controller = new AbortController()
    controller.abort()

    await expectCode(installer.commit(plan.planId, { signal: controller.signal }), 'DOWNLOAD_CANCELLED')
    await expect(
      stat(join(minecraftDir(), 'mods', 'test-mod.jar'))
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('checks updates, respects local modifications, and tolerates provider failures', async () => {
    const v1 = fixtureVersion({
      projectId: '100',
      versionId: '100-v1',
      versionNumber: '1.0.0',
      files: [fixtureFile('100', '100-v1', { fileName: 'test-mod.jar', content: 'v1-content' })],
      publishedAt: '2026-12-01T00:00:00.000Z'
    })
    const v2 = fixtureVersion({
      projectId: '100',
      versionId: '100-v2',
      versionNumber: '2.0.0',
      files: [fixtureFile('100', '100-v2', { fileName: 'test-mod.jar', content: 'v2-content' })],
      publishedAt: '2026-12-10T00:00:00.000Z'
    })
    const catalog = createCatalog([v1, v2])
    const installer = createInstaller(catalog)
    const plan = await installer.plan(request('100', '100-v1'))
    await installer.commit(plan.planId)

    const updates = await installer.checkUpdates(INSTANCE_ID)
    expect(updates.entries).toHaveLength(1)
    expect(updates.entries[0]).toMatchObject({
      relativePath: 'mods/test-mod.jar',
      currentVersionId: '100-v1',
      latestVersionId: '100-v2',
      latestVersionNumber: '2.0.0',
      modifiedLocally: false,
      compatible: true
    })

    const failing = createInstaller(createCatalog([v1, v2], { failListVersions: true }))
    const failed = await failing.checkUpdates(INSTANCE_ID)
    expect(failed.entries).toHaveLength(0)
    expect(failed.skipped).toBe(1)

    await writeFile(join(minecraftDir(), 'mods', 'test-mod.jar'), 'locally modified')
    const modified = await installer.checkUpdates(INSTANCE_ID)
    expect(modified.entries).toHaveLength(1)
    expect(modified.entries[0]).toMatchObject({
      currentVersionId: '100-v1',
      latestVersionId: '100-v1',
      modifiedLocally: true
    })
  })
})
