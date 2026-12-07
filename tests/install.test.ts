import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { mkdir, chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDataPaths, type DataPaths } from '../src/core/data/paths'
import { provisionVanilla } from '../src/core/game/vanilla'
import { InstanceStore } from '../src/core/instances/store'
import { seedServersDat } from '../src/core/install/serversDat'
import { installPack, type InstallPackOptions } from '../src/core/pack/install'
import type { TaskStage } from '../src/shared/dto'
import type { BusinessError } from '../src/shared/errors'

// Game and loader provisioning are outside the pack pipeline under test; stub
// them so every network call that remains is a pack file served by the local
// fixture below. The loader adapter contract is still asserted separately.
const loaderState = vi.hoisted(() => ({
  versionId: 'fabric-loader-0.16.9-1.20.1',
  quiltVersionId: 'quilt-loader-0.20.0-1.20.1',
  forgeVersionId: 'forge-47.2.0-1.20.1',
  neoForgeVersionId: 'neoforge-20.4.237-1.20.4',
  installs: [] as Array<Record<string, unknown>>,
  quiltInstalls: [] as Array<Record<string, unknown>>,
  forgeInstalls: [] as Array<Record<string, unknown>>,
  neoForgeInstalls: [] as Array<Record<string, unknown>>,
  installerJava: [] as Array<Record<string, unknown>>
}))

vi.mock('../src/core/game/vanilla', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/game/vanilla')>()
  return {
    ...actual,
    provisionVanilla: vi.fn(async () => ({
      version: { javaVersion: { majorVersion: 17 } },
      javaMajor: 17,
      fileCount: 0,
      sources: []
    }))
  }
})

vi.mock('../src/core/loaders/fabric', () => ({
  FabricLoaderAdapter: class {
    async install(context: Record<string, unknown>): Promise<{
      versionId: string
      fileCount: number
      sources: string[]
    }> {
      loaderState.installs.push(context)
      return { versionId: loaderState.versionId, fileCount: 1, sources: [] }
    }
  }
}))

vi.mock('../src/core/loaders/quilt', () => ({
  QuiltLoaderAdapter: class {
    async install(context: Record<string, unknown>): Promise<{
      versionId: string
      fileCount: number
      sources: string[]
    }> {
      loaderState.quiltInstalls.push(context)
      return { versionId: loaderState.quiltVersionId, fileCount: 1, sources: [] }
    }
  }
}))

vi.mock('../src/core/loaders/forge', () => ({
  ForgeLoaderAdapter: class {
    async install(context: Record<string, unknown>): Promise<{
      versionId: string
      fileCount: number
      sources: string[]
    }> {
      loaderState.forgeInstalls.push(context)
      return { versionId: loaderState.forgeVersionId, fileCount: 1, sources: [] }
    }
  }
}))

vi.mock('../src/core/loaders/neoforge', () => ({
  NeoForgeLoaderAdapter: class {
    async install(context: Record<string, unknown>): Promise<{
      versionId: string
      fileCount: number
      sources: string[]
    }> {
      loaderState.neoForgeInstalls.push(context)
      return { versionId: loaderState.neoForgeVersionId, fileCount: 1, sources: [] }
    }
  }
}))

vi.mock('../src/core/java/installer', () => ({
  resolveInstallerJava: vi.fn(async (options: Record<string, unknown>) => {
    loaderState.installerJava.push(options)
    return options.loader === 'forge' || options.loader === 'neoforge'
      ? { major: 17, path: '/opt/java/17/bin/java' }
      : {}
  })
}))

let server: Server
let baseUrl: string
let root: string
let paths: DataPaths
let archivePath: string

const fixtures = new Map<string, Buffer>()
const requests: string[] = []

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = request.url ?? '/'
    requests.push(url)
    const body = fixtures.get(url)
    if (!body) {
      response.writeHead(404)
      response.end('not found')
      return
    }
    response.writeHead(200, { 'content-length': body.length })
    response.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('fixture server has no port')
  baseUrl = `http://127.0.0.1:${address.port}`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(async () => {
  fixtures.clear()
  requests.length = 0
  loaderState.installs.length = 0
  loaderState.quiltInstalls.length = 0
  loaderState.forgeInstalls.length = 0
  loaderState.neoForgeInstalls.length = 0
  loaderState.installerJava.length = 0
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-install-'))
  paths = createDataPaths(root)
  archivePath = join(root, 'fixtures', 'pack.mrpack')
  await mkdir(dirname(archivePath), { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const localFetch: typeof fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(baseUrl)) {
    return Promise.reject(new Error(`unexpected network request: ${url}`))
  }
  return fetch(input, init)
}

function sha1Hex(data: Uint8Array): string {
  return createHash('sha1').update(data).digest('hex')
}

function sha512Hex(data: Uint8Array): string {
  return createHash('sha512').update(data).digest('hex')
}

function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function toBuffer(value: string | Uint8Array): Buffer {
  return typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value)
}

function jarWithId(id: string): Buffer {
  return Buffer.from(
    zipSync({ 'fabric.mod.json': strToU8(JSON.stringify({ id, version: '1.0.0' })) })
  )
}

interface PackSpecFile {
  path: string
  body: string | Uint8Array
  env?: Record<string, string>
}

interface BuiltPack {
  sha256: string
  archive: Buffer
  files: Array<{ path: string; urlPath: string; body: Buffer }>
}

function buildPack(
  options: {
    name?: string
    files?: PackSpecFile[]
    overrides?: Record<string, string | Uint8Array>
    clientOverrides?: Record<string, string | Uint8Array>
    dependencies?: Record<string, string>
  } = {}
): BuiltPack {
  const indexFiles: Array<Record<string, unknown>> = []
  const files: BuiltPack['files'] = []
  for (const [position, file] of (options.files ?? []).entries()) {
    const body = toBuffer(file.body)
    const urlPath = `/files/${position}.bin`
    fixtures.set(urlPath, body)
    files.push({ path: file.path, urlPath, body })
    indexFiles.push({
      path: file.path,
      hashes: { sha1: sha1Hex(body), sha512: sha512Hex(body) },
      ...(file.env ? { env: file.env } : {}),
      downloads: [`${baseUrl}${urlPath}`],
      fileSize: body.length
    })
  }
  const entries: Zippable = {
    'modrinth.index.json': strToU8(
      JSON.stringify({
        formatVersion: 1,
        game: 'minecraft',
        versionId: '1.20.1',
        name: options.name ?? 'Test Pack',
        files: indexFiles,
        dependencies: options.dependencies ?? {
          minecraft: '1.20.1',
          'fabric-loader': '0.16.9'
        }
      })
    )
  }
  for (const [path, body] of Object.entries(options.overrides ?? {})) {
    entries[`overrides/${path}`] = typeof body === 'string' ? strToU8(body) : body
  }
  for (const [path, body] of Object.entries(options.clientOverrides ?? {})) {
    entries[`client-overrides/${path}`] = typeof body === 'string' ? strToU8(body) : body
  }
  const archive = Buffer.from(zipSync(entries))
  return { sha256: sha256Hex(archive), archive, files }
}

async function runInstall(
  pack: BuiltPack,
  overrides: Partial<InstallPackOptions> = {}
): Promise<Awaited<ReturnType<typeof installPack>>> {
  await writeFile(archivePath, pack.archive)
  return installPack({
    archivePath,
    source: { kind: 'local', fileName: 'pack.mrpack', sha256: pack.sha256 },
    dataPaths: paths,
    strategy: 'official',
    java: { mode: 'auto' },
    fetchImpl: localFetch,
    ...overrides
  })
}

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

async function listDirSafe(directory: string): Promise<string[]> {
  try {
    return await readdir(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function expectNoCommittedInstance(): Promise<void> {
  expect(await listDirSafe(paths.instancesDir)).toEqual([])
  expect(await listDirSafe(paths.stagingDir)).toEqual([])
}

function parseServersDat(input: Buffer): Array<{ name: string; ip: string }> {
  const raw = gunzipSync(input)
  let offset = 0
  const readByte = (): number => raw[offset++] ?? -1
  const readShort = (): number => {
    const value = raw.readUInt16BE(offset)
    offset += 2
    return value
  }
  const readInt = (): number => {
    const value = raw.readInt32BE(offset)
    offset += 4
    return value
  }
  const readString = (): string => {
    const length = readShort()
    const value = raw.subarray(offset, offset + length).toString('utf8')
    offset += length
    return value
  }
  expect(readByte()).toBe(10) // TAG_Compound root
  expect(readString()).toBe('')
  expect(readByte()).toBe(9) // TAG_List
  expect(readString()).toBe('servers')
  expect(readByte()).toBe(10) // list element type: compound
  const count = readInt()
  const entries: Array<{ name: string; ip: string }> = []
  for (let index = 0; index < count; index += 1) {
    expect(readByte()).toBe(8) // TAG_String
    expect(readString()).toBe('name')
    const name = readString()
    expect(readByte()).toBe(8)
    expect(readString()).toBe('ip')
    const ip = readString()
    expect(readByte()).toBe(0) // TAG_End of compound
    entries.push({ name, ip })
  }
  expect(readByte()).toBe(0) // TAG_End of root
  expect(offset).toBe(raw.length)
  return entries
}

describe('installPack', () => {
  it('installs a pack end-to-end: download, overrides, servers.dat, atomic commit', async () => {
    const pack = buildPack({
      name: 'Mountain Pack',
      files: [
        { path: 'mods/alpha.jar', body: jarWithId('alpha') },
        { path: 'mods/beta.jar', body: jarWithId('beta') },
        { path: 'config/pack.cfg', body: 'pack-config' },
        {
          path: 'config/optional.cfg',
          body: 'optional',
          env: { client: 'optional', server: 'optional' }
        },
        {
          path: 'config/server-only.cfg',
          body: 'server-only',
          env: { client: 'unsupported', server: 'required' }
        }
      ],
      overrides: {
        'config/shared.txt': 'from-overrides',
        'config/overrides-only.txt': 'overrides-only'
      },
      clientOverrides: {
        'config/shared.txt': 'from-client',
        'config/client-only.txt': 'client-only'
      }
    })
    const stages: TaskStage[] = []
    const installed = await runInstall(pack, {
      taskId: 'task-success',
      servers: [{ name: 'XAUAT', ip: 'play.xauatcraft.com:25565' }],
      onStage: (stage) => stages.push(stage)
    })

    expect(stages).toEqual([
      'resolving',
      'downloading',
      'installing',
      'verifying',
      'committing',
      'done'
    ])

    const { record, instanceDir, minecraftDir } = installed
    expect(record.name).toBe('Mountain Pack')
    expect(record.minecraftVersion).toBe('1.20.1')
    expect(record.loader).toEqual({
      type: 'fabric',
      version: '0.16.9',
      versionId: loaderState.versionId
    })
    expect(record.runtimeJavaMajor).toBe(17)
    expect(loaderState.installs).toHaveLength(1)
    expect(loaderState.installs[0]).toMatchObject({
      minecraftVersion: '1.20.1',
      loaderVersion: '0.16.9',
      strategy: 'official'
    })
    expect(record.source).toEqual({
      kind: 'local',
      fileName: 'pack.mrpack',
      sha256: pack.sha256
    })
    expect(record.installTaskId).toBe('task-success')
    expect(record.modCount).toBe(2)
    expect(record.directory).toBe(record.id)
    expect(instanceDir).toBe(join(paths.instancesDir, record.id))
    expect(minecraftDir).toBe(join(instanceDir, '.minecraft'))

    const recordOnDisk = JSON.parse(await readFile(join(instanceDir, 'instance.json'), 'utf8'))
    expect(recordOnDisk).toEqual(record)

    const store = new InstanceStore(paths)
    const listed = await store.list()
    expect(listed.map((instance) => instance.id)).toEqual([record.id])
    expect(listed[0].playable).toBe(true)
    expect((await store.get(record.id)).name).toBe('Mountain Pack')

    expect(await readFile(join(minecraftDir, 'config/shared.txt'), 'utf8')).toBe('from-client')
    expect(await readFile(join(minecraftDir, 'config/overrides-only.txt'), 'utf8')).toBe(
      'overrides-only'
    )
    expect(await readFile(join(minecraftDir, 'config/client-only.txt'), 'utf8')).toBe('client-only')
    expect(await readFile(join(minecraftDir, 'config/pack.cfg'), 'utf8')).toBe('pack-config')
    expect(await readFile(join(minecraftDir, 'mods/alpha.jar'))).toEqual(pack.files[0].body)
    expect(existsSync(join(minecraftDir, 'config/optional.cfg'))).toBe(false)
    expect(existsSync(join(minecraftDir, 'config/server-only.cfg'))).toBe(false)

    const servers = parseServersDat(await readFile(join(minecraftDir, 'servers.dat')))
    expect(servers).toEqual([{ name: 'XAUAT', ip: 'play.xauatcraft.com:25565' }])

    const expectedRequests = pack.files
      .slice(0, 3)
      .map((file) => file.urlPath)
      .sort()
    expect([...requests].sort()).toEqual(expectedRequests)
    expect(await listDirSafe(paths.stagingDir)).toEqual([])
  })

  it('honours includeOptional and records featured pack sources', async () => {
    const pack = buildPack({
      files: [
        {
          path: 'config/optional.cfg',
          body: 'optional',
          env: { client: 'optional', server: 'optional' }
        },
        {
          path: 'config/server-only.cfg',
          body: 'server-only',
          env: { client: 'unsupported', server: 'required' }
        }
      ]
    })
    const installed = await runInstall(pack, {
      source: { kind: 'featured', packVersion: '2.1.0', sha256: pack.sha256 },
      includeOptional: true
    })
    expect(await readFile(join(installed.minecraftDir, 'config/optional.cfg'), 'utf8')).toBe(
      'optional'
    )
    expect(existsSync(join(installed.minecraftDir, 'config/server-only.cfg'))).toBe(false)
    expect(installed.record.source).toEqual({
      kind: 'featured',
      packVersion: '2.1.0',
      sha256: pack.sha256
    })
    expect(requests).toEqual([pack.files[0].urlPath])
  })

  it('installs a Quilt pack through its loader adapter', async () => {
    const pack = buildPack({
      dependencies: { minecraft: '1.20.1', 'quilt-loader': '0.20.0' }
    })
    const installed = await runInstall(pack)

    expect(installed.record.loader).toEqual({
      type: 'quilt',
      version: '0.20.0',
      versionId: loaderState.quiltVersionId
    })
    expect(loaderState.installs).toHaveLength(0)
    expect(loaderState.quiltInstalls).toHaveLength(1)
    expect(loaderState.quiltInstalls[0]).toMatchObject({
      minecraftVersion: '1.20.1',
      loaderVersion: '0.20.0',
      strategy: 'official'
    })
    expect((await new InstanceStore(paths).get(installed.record.id)).loader.type).toBe('quilt')
  })

  it('installs a Forge pack through its adapter with processor Java', async () => {
    const pack = buildPack({
      dependencies: { minecraft: '1.20.1', forge: '47.2.0' }
    })
    const installed = await runInstall(pack)

    expect(installed.record.loader).toEqual({
      type: 'forge',
      version: '47.2.0',
      versionId: loaderState.forgeVersionId
    })
    expect(installed.record.installerJavaMajor).toBe(17)
    expect(loaderState.forgeInstalls).toHaveLength(1)
    expect(loaderState.forgeInstalls[0]).toMatchObject({
      minecraftVersion: '1.20.1',
      loaderVersion: '47.2.0',
      installerJavaPath: '/opt/java/17/bin/java',
      strategy: 'official'
    })
    expect(loaderState.installerJava[0]).toMatchObject({
      loader: 'forge',
      minecraftVersion: '1.20.1',
      loaderVersion: '47.2.0'
    })
  })

  it('installs a NeoForge pack through its own adapter', async () => {
    const pack = buildPack({
      dependencies: { minecraft: '1.20.4', neoforge: '20.4.237' }
    })
    const installed = await runInstall(pack)

    expect(installed.record.loader).toEqual({
      type: 'neoforge',
      version: '20.4.237',
      versionId: loaderState.neoForgeVersionId
    })
    expect(loaderState.neoForgeInstalls).toHaveLength(1)
    expect(loaderState.neoForgeInstalls[0]).toMatchObject({
      minecraftVersion: '1.20.4',
      loaderVersion: '20.4.237',
      installerJavaPath: '/opt/java/17/bin/java'
    })
    expect(loaderState.forgeInstalls).toHaveLength(0)
  })

  it('fails explicitly when no metadata or verified rule establishes runtime Java', async () => {
    vi.mocked(provisionVanilla).mockResolvedValueOnce({
      version: {},
      javaMajor: undefined,
      fileCount: 0,
      sources: []
    } as unknown as Awaited<ReturnType<typeof provisionVanilla>>)
    const pack = buildPack({
      dependencies: { minecraft: '1.99', 'fabric-loader': '0.16.9' }
    })
    const error = await captureAsyncBusinessError(runInstall(pack))
    expect(error.code).toBe('JAVA_INCOMPATIBLE')
    expect(error.context).toMatchObject({ reason: 'java-requirement-unknown' })
    expect(loaderState.installs).toHaveLength(0)
    await expectNoCommittedInstance()
  })

  it('rejects a pack whose archive sha256 does not match', async () => {
    const pack = buildPack()
    const error = await captureAsyncBusinessError(
      runInstall(pack, {
        source: { kind: 'local', fileName: 'pack.mrpack', sha256: '0'.repeat(64) }
      })
    )
    expect(error.code).toBe('PACK_HASH_MISMATCH')
    await expectNoCommittedInstance()
  })

  it('rejects malformed checksums and unreadable archives', async () => {
    const pack = buildPack()
    const malformed = await captureAsyncBusinessError(
      runInstall(pack, {
        source: { kind: 'local', fileName: 'pack.mrpack', sha256: 'not-a-sha256' }
      })
    )
    expect(malformed.code).toBe('PACK_INVALID')

    const missing = await captureAsyncBusinessError(
      installPack({
        archivePath: join(root, 'missing', 'pack.mrpack'),
        source: { kind: 'local', fileName: 'missing.mrpack', sha256: 'f'.repeat(64) },
        dataPaths: paths,
        strategy: 'official',
        java: { mode: 'auto' },
        fetchImpl: localFetch
      })
    )
    expect(missing.code).toBe('PACK_INVALID')
    await expectNoCommittedInstance()
  })

  it('rejects an archive without modrinth.index.json', async () => {
    const archive = Buffer.from(zipSync({ 'overrides/config/a.txt': strToU8('a') }))
    await writeFile(archivePath, archive)
    const error = await captureAsyncBusinessError(
      installPack({
        archivePath,
        source: { kind: 'local', fileName: 'pack.mrpack', sha256: sha256Hex(archive) },
        dataPaths: paths,
        strategy: 'official',
        java: { mode: 'auto' },
        fetchImpl: localFetch
      })
    )
    expect(error.code).toBe('PACK_INVALID')
    await expectNoCommittedInstance()
  })

  it('leaves no committed instance when a pack file fails hash verification', async () => {
    const pack = buildPack({ files: [{ path: 'config/a.cfg', body: 'payload-aaa' }] })
    fixtures.set(pack.files[0].urlPath, Buffer.from('payload-bbb'))
    const error = await captureAsyncBusinessError(runInstall(pack))
    expect(error.code).toBe('DOWNLOAD_HASH_MISMATCH')
    expect(requests).toEqual([pack.files[0].urlPath])
    await expectNoCommittedInstance()
  })

  it('leaves no committed instance when cancelled before installing', async () => {
    const pack = buildPack()
    const controller = new AbortController()
    controller.abort()
    const error = await captureAsyncBusinessError(runInstall(pack, { signal: controller.signal }))
    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    await expectNoCommittedInstance()
  })

  it('aborts an in-flight pack download and cleans staging', async () => {
    const pack = buildPack({ files: [{ path: 'config/a.cfg', body: 'content' }] })
    const controller = new AbortController()
    let aborted = false
    const abortingFetch: typeof fetch = (input, init) => {
      if (!aborted) {
        aborted = true
        controller.abort()
      }
      return localFetch(input, init)
    }
    const error = await captureAsyncBusinessError(
      runInstall(pack, { signal: controller.signal, fetchImpl: abortingFetch })
    )
    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    await expectNoCommittedInstance()
  })

  it('rejects an index path that collides with an override path', async () => {
    const pack = buildPack({
      files: [{ path: 'config/shared.txt', body: 'from-index' }],
      overrides: { 'config/shared.txt': 'from-overrides' }
    })
    const error = await captureAsyncBusinessError(runInstall(pack))
    expect(error.code).toBe('PACK_PATH_UNSAFE')
    await expectNoCommittedInstance()
  })

  it('rejects unsafe override paths before staging', async () => {
    const pack = buildPack({ overrides: { '/etc/passwd': 'x' } })
    const error = await captureAsyncBusinessError(runInstall(pack))
    expect(error.code).toBe('PACK_PATH_UNSAFE')
    await expectNoCommittedInstance()
  })

  it('rejects traversal entry names at the zip reader without committing', async () => {
    const pack = buildPack({ overrides: { '../evil.txt': 'x' } })
    await writeFile(archivePath, pack.archive)
    const error = await captureAsyncBusinessError(runInstall(pack))
    expect(error.code).toBe('PACK_PATH_UNSAFE')
    await expectNoCommittedInstance()
  })

  it('rejects duplicate Fabric mod IDs after extraction without committing', async () => {
    const pack = buildPack({
      overrides: {
        'mods/one.jar': jarWithId('duplicated'),
        'mods/two.jar': jarWithId('duplicated')
      }
    })
    const error = await captureAsyncBusinessError(runInstall(pack))
    expect(error.code).toBe('PACK_DUPLICATE_MOD')
    expect(error.context?.modId).toBe('duplicated')
    await expectNoCommittedInstance()
  })

  it.skipIf(process.getuid?.() === 0)(
    'maps a commit-time disk error to IO_ERROR and cleans staging',
    async () => {
      const pack = buildPack()
      await mkdir(paths.instancesDir, { recursive: true })
      await chmod(paths.instancesDir, 0o500)
      try {
        const error = await captureAsyncBusinessError(runInstall(pack))
        expect(error.code).toBe('IO_ERROR')
        expect(error.stage).toBe('install')
        expect(error.context).toMatchObject({ reason: 'EACCES' })
      } finally {
        await chmod(paths.instancesDir, 0o700)
      }
      await expectNoCommittedInstance()
    }
  )
})

describe('seedServersDat', () => {
  it('creates servers.dat when missing and preserves an existing file', async () => {
    const target = join(root, 'seed-instance')
    const first = await seedServersDat(target, [{ name: 'Main', ip: 'play.example.com:25565' }])
    expect(first.created).toBe(true)
    expect(first.path).toBe(join(target, 'servers.dat'))
    expect(parseServersDat(await readFile(first.path))).toEqual([
      { name: 'Main', ip: 'play.example.com:25565' }
    ])

    const second = await seedServersDat(target, [{ name: 'Other', ip: 'other.example.com' }])
    expect(second.created).toBe(false)
    expect(parseServersDat(await readFile(second.path))).toEqual([
      { name: 'Main', ip: 'play.example.com:25565' }
    ])
  })

  it('encodes an empty server list', async () => {
    const target = join(root, 'empty-seed')
    const result = await seedServersDat(target, [])
    expect(result.created).toBe(true)
    expect(parseServersDat(await readFile(result.path))).toEqual([])
  })
})
