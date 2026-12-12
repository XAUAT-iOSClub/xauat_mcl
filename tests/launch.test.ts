import { EventEmitter } from 'node:events'
import { DEFAULT_ROOT_ID } from '../src/core/instances/roots'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDataPaths,
  instanceLockPath,
  instanceMinecraftPath,
  instancePath,
  type DataPaths
} from '../src/core/data/paths'
import { GameService, type LaunchGameRequest } from '../src/core/launch/service'
import { normalizeArch, type SpawnLike } from '../src/core/java/detect'
import type { BusinessError } from '../src/shared/errors'
import type { InstanceRecord } from '../src/shared/dto'

const launchOptions = vi.hoisted(() => [] as Array<Record<string, unknown>>)

// This double isolates GameService orchestration (state, output, locks) from the real
// @xmcl/core. Real package loading, inherited version resolution and argument generation
// are covered against the unmocked package in tests/provision.test.ts.
vi.mock('@xmcl/core', async () => {
  const { readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')

  function mavenPath(name: string): string {
    const [groupId = '', artifactId = '', version = ''] = name.split(':')
    return `${groupId.replace(/\./g, '/')}/${artifactId}/${version}/${artifactId}-${version}.jar`
  }

  async function parseVersion(
    gameRoot: string,
    versionId: string
  ): Promise<Record<string, unknown>> {
    const chain: Array<Record<string, unknown>> = []
    let current: string | undefined = versionId
    while (current) {
      if (chain.some((entry) => entry.id === current)) throw new Error('circular dependency')
      const raw = await readFile(join(gameRoot, 'versions', current, `${current}.json`), 'utf8')
      const json = JSON.parse(raw) as Record<string, unknown>
      chain.push(json)
      current = typeof json.inheritsFrom === 'string' ? json.inheritsFrom : undefined
    }
    const root = chain[chain.length - 1]!
    const child = chain[0]!
    const libraries = [...chain].reverse().flatMap((entry) => {
      const declared = Array.isArray(entry.libraries) ? entry.libraries : []
      return declared.map((library) => {
        const name = (library as { name: string }).name
        return { name, download: { path: mavenPath(name) } }
      })
    })
    return {
      id: child.id,
      minecraftVersion: root.id,
      mainClass: child.mainClass ?? root.mainClass,
      assets: root.assets,
      // Mirrors @xmcl/core: missing metadata defaults to the legacy Java 8
      // runtime. Callers must not treat this fallback as explicit metadata.
      javaVersion: root.javaVersion ?? child.javaVersion ?? { majorVersion: 8 },
      libraries,
      downloads: root.downloads ?? {},
      arguments: { jvm: [], game: [] }
    }
  }

  async function launch(options: Record<string, unknown>): Promise<unknown> {
    launchOptions.push(options)
    const version = options.version as { mainClass: string }
    const spawn = options.spawn as (
      command: string,
      args: string[],
      extra: Record<string, unknown>
    ) => unknown
    const args = [
      options.javaPath as string,
      `-Xms${options.minMemory as number}M`,
      `-Xmx${options.maxMemory as number}M`,
      version.mainClass
    ]
    return spawn(args[0]!, args.slice(1), { cwd: options.gamePath })
  }

  return { Version: { parse: parseVersion }, launch }
})

const INSTANCE_ID = '0f0f0f0f-1111-4222-8333-444444444444'
const MINECRAFT_VERSION = '26.2'
const LOADER_VERSION = '0.19.5'
const FABRIC_VERSION_ID = `fabric-loader-${LOADER_VERSION}-${MINECRAFT_VERSION}`
const FABRIC_LIBRARY_PATH = 'net/fabricmc/fabric-loader/0.19.5/fabric-loader-0.19.5.jar'
const REQUIRED_JAVA_MAJOR = 21

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function fileGone(filePath: string): Promise<boolean> {
  return !(await fileExists(filePath))
}

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  description: string,
  timeoutMs = 5000
): Promise<void> {
  const startedAt = Date.now()
  while (!(await predicate())) {
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`timed out waiting for ${description}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

class FakeChild extends EventEmitter {
  readonly pid = 424242
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()

  kill(): boolean {
    return true
  }

  pushStdout(text: string): void {
    this.stdout.emit('data', Buffer.from(text))
  }

  pushStderr(text: string): void {
    this.stderr.emit('data', Buffer.from(text))
  }

  exit(
    code: number | null,
    signal: NodeJS.Signals | null = null,
    options: { deferClose?: boolean } = {}
  ): void {
    this.emit('exit', code, signal)
    if (!options.deferClose) this.close(code, signal)
  }

  close(code: number | null = null, signal: NodeJS.Signals | null = null): void {
    this.emit('close', code, signal)
  }

  fail(error: Error): void {
    this.emit('error', error)
  }
}

interface FakeSpawn {
  spawnImpl: SpawnLike
  calls: Array<{ command: string; args: string[] }>
  children: FakeChild[]
}

function fakeSpawn(options: { throwOnSpawn?: boolean } = {}): FakeSpawn {
  const calls: Array<{ command: string; args: string[] }> = []
  const children: FakeChild[] = []
  const spawnImpl = ((command: string, args?: readonly string[]) => {
    if (options.throwOnSpawn) throw new Error('spawn boom')
    calls.push({ command, args: [...(args ?? [])] })
    const child = new FakeChild()
    children.push(child)
    return child as unknown as ReturnType<SpawnLike>
  }) as unknown as SpawnLike
  return { spawnImpl, calls, children }
}

interface LayoutOptions {
  withInstanceJson?: boolean
  withMinecraftDir?: boolean
  withVersionFiles?: boolean
  withClientJar?: boolean
  withLibrary?: boolean
  minecraftVersion?: string
  loaderVersionId?: string
  /** Parent version JSON java major; null removes the field entirely. */
  metadataJavaMajor?: number | null
  /** Recorded runtime Java major; null omits it from the record. */
  recordedJavaMajor?: number | null
}

interface Layout {
  root: string
  paths: DataPaths
  record: InstanceRecord
}

function instanceRecord(
  minecraftVersion = MINECRAFT_VERSION,
  loaderVersionId = FABRIC_VERSION_ID,
  runtimeJavaMajor: number | null = REQUIRED_JAVA_MAJOR
): InstanceRecord {
  return {
    schemaVersion: 3,
    rootId: DEFAULT_ROOT_ID,
    revision: 1,
    id: INSTANCE_ID,
    name: '测试实例',
    directory: INSTANCE_ID,
    minecraftVersion,
    loader: { type: 'fabric', version: LOADER_VERSION, versionId: loaderVersionId },
    java: { mode: 'auto' },
    ...(runtimeJavaMajor !== null ? { runtimeJavaMajor } : {}),
    source: { kind: 'featured', packVersion: '8.1.0', sha256: 'a'.repeat(64) },
    installedAt: '2026-01-02T03:04:05.000Z',
    installTaskId: 'install-task-1',
    modCount: 0
  }
}

function parentVersionJson(
  minecraftVersion: string,
  metadataJavaMajor: number | null
): Record<string, unknown> {
  return {
    id: minecraftVersion,
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    assets: minecraftVersion,
    assetIndex: {
      id: minecraftVersion,
      url: `https://piston-meta.invalid/${minecraftVersion}.json`,
      sha1: 'b'.repeat(40)
    },
    ...(metadataJavaMajor !== null
      ? { javaVersion: { majorVersion: metadataJavaMajor, component: 'java-runtime-delta' } }
      : {}),
    arguments: {
      game: ['--username', '${auth_player_name}', '--version', '${version_name}'],
      jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}']
    },
    libraries: []
  }
}

function fabricVersionJson(minecraftVersion: string, versionId: string): Record<string, unknown> {
  return {
    id: versionId,
    inheritsFrom: minecraftVersion,
    mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
    libraries: [
      {
        name: `net.fabricmc:fabric-loader:${LOADER_VERSION}`,
        url: 'https://maven.fabricmc.net/'
      }
    ]
  }
}

async function createLayout(options: LayoutOptions = {}): Promise<Layout> {
  const {
    withInstanceJson = true,
    withMinecraftDir = true,
    withVersionFiles = true,
    withClientJar = true,
    withLibrary = true,
    minecraftVersion = MINECRAFT_VERSION,
    loaderVersionId = FABRIC_VERSION_ID,
    metadataJavaMajor = REQUIRED_JAVA_MAJOR,
    recordedJavaMajor = REQUIRED_JAVA_MAJOR
  } = options
  const root = await mkdtemp(join(tmpdir(), 'xauatmcl-launch-'))
  tempRoots.push(root)
  const paths = createDataPaths(root)
  const record = instanceRecord(minecraftVersion, loaderVersionId, recordedJavaMajor)

  const instanceDir = instancePath(paths, record.id)
  if (withInstanceJson) {
    await mkdir(instanceDir, { recursive: true })
    await writeFile(join(instanceDir, 'instance.json'), JSON.stringify(record), 'utf8')
  }
  if (withMinecraftDir) {
    await mkdir(instanceMinecraftPath(paths, record.id), { recursive: true })
  }

  const minecraftVersionDir = join(paths.gameDir, 'versions', minecraftVersion)
  const fabricVersionDir = join(paths.gameDir, 'versions', loaderVersionId)
  if (withVersionFiles) {
    await mkdir(minecraftVersionDir, { recursive: true })
    await writeFile(
      join(minecraftVersionDir, `${minecraftVersion}.json`),
      JSON.stringify(parentVersionJson(minecraftVersion, metadataJavaMajor)),
      'utf8'
    )
    await mkdir(fabricVersionDir, { recursive: true })
    await writeFile(
      join(fabricVersionDir, `${loaderVersionId}.json`),
      JSON.stringify(fabricVersionJson(minecraftVersion, loaderVersionId)),
      'utf8'
    )
  }
  if (withClientJar) {
    await mkdir(minecraftVersionDir, { recursive: true })
    await writeFile(join(minecraftVersionDir, `${minecraftVersion}.jar`), '')
  }
  if (withLibrary) {
    const libraryPath = join(paths.gameDir, 'libraries', ...FABRIC_LIBRARY_PATH.split('/'))
    await mkdir(dirname(libraryPath), { recursive: true })
    await writeFile(libraryPath, '')
  }

  return { root, paths, record }
}

function launchRequest(
  layout: Layout,
  overrides: Partial<LaunchGameRequest> = {}
): LaunchGameRequest {
  return {
    instance: layout.record,
    java: { path: '/fake/java', major: REQUIRED_JAVA_MAJOR },
    memory: { minMb: 1024, maxMb: 2048 },
    credentials: {
      accessToken: 'test-access-token',
      clientToken: 'test-client-token',
      profile: { id: 'profile-uuid', name: 'Steve' }
    },
    ...overrides
  }
}

function createService(
  layout: Layout,
  spawn: FakeSpawn,
  java: { major?: number; arch?: string } = {}
): { service: GameService; updates: Array<{ state: string }> } {
  const updates: Array<{ state: string }> = []
  const service = new GameService({
    paths: layout.paths,
    spawnImpl: spawn.spawnImpl,
    probeJavaImpl: async () => ({
      path: '/fake/java',
      version: `${java.major ?? REQUIRED_JAVA_MAJOR}.0.2`,
      major: java.major ?? REQUIRED_JAVA_MAJOR,
      arch: java.arch ?? normalizeArch(process.arch)
    }),
    onUpdate: (summary) => updates.push({ state: summary.state })
  })
  return { service, updates }
}

describe('GameService.launch prechecks', () => {
  it('rejects a missing instance record with INSTANCE_NOT_FOUND', async () => {
    const layout = await createLayout({ withInstanceJson: false })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('INSTANCE_NOT_FOUND')
    expect(service.getActive()).toEqual([])
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })

  it('rejects an instance without .minecraft with INSTANCE_INVALID', async () => {
    const layout = await createLayout({ withMinecraftDir: false })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('INSTANCE_INVALID')
    expect(spawn.calls).toEqual([])
  })

  it('maps missing synthetic game metadata to LAUNCH_PRECHECK_FAILED (game-files)', async () => {
    const layout = await createLayout({ withVersionFiles: false })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('LAUNCH_PRECHECK_FAILED')
    expect(error.context).toMatchObject({ reason: 'game-files', versionId: FABRIC_VERSION_ID })
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })

  it('parses the recorded loader versionId instead of assuming Fabric naming', async () => {
    const loaderVersionId = 'fabric-loader-0.19.5-26.2-custom'
    const layout = await createLayout({ loaderVersionId })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    expect(running.state).toBe('running')
    expect(spawn.children).toHaveLength(1)
    spawn.children[0]!.exit(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'custom version exit')
  })

  it('uses the recorded runtime Java when metadata omits javaVersion', async () => {
    const layout = await createLayout({ metadataJavaMajor: null })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    expect(running.state).toBe('running')
    spawn.children[0]!.exit(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'recorded java exit')
  })

  it('falls back to verified version rules when metadata and record lack Java', async () => {
    const layout = await createLayout({
      minecraftVersion: '1.20.1',
      metadataJavaMajor: null,
      recordedJavaMajor: null
    })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn, { major: 17 })

    const running = await service.launch(launchRequest(layout))
    expect(running.state).toBe('running')
    spawn.children[0]!.exit(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'rules java exit')
  })

  it('fails explicitly when no source establishes the required Java major', async () => {
    const layout = await createLayout({
      minecraftVersion: '1.20.x',
      metadataJavaMajor: null,
      recordedJavaMajor: null
    })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn, { major: 17 })

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('LAUNCH_PRECHECK_FAILED')
    expect(error.context).toMatchObject({ reason: 'java-version-unknown' })
    expect(spawn.calls).toEqual([])
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })

  it('rejects an incompatible Java major before touching the lock', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn, { major: 17 })

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('JAVA_INCOMPATIBLE')
    expect(error.context).toMatchObject({ requiredMajor: REQUIRED_JAVA_MAJOR, actualMajor: 17 })
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
    expect(spawn.calls).toEqual([])
  })

  it('rejects an architecture-mismatched Java before touching the lock', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const wrongArch = normalizeArch(process.arch) === 'arm64' ? 'x86' : 'arm64'
    const { service } = createService(layout, spawn, { arch: wrongArch })

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('JAVA_INCOMPATIBLE')
    expect(error.context).toMatchObject({
      expectedArch: normalizeArch(process.arch),
      actualArch: wrongArch
    })
  })

  it('maps a missing client jar to LAUNCH_PRECHECK_FAILED (client-jar)', async () => {
    const layout = await createLayout({ withClientJar: false })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('LAUNCH_PRECHECK_FAILED')
    expect(error.context).toMatchObject({ reason: 'client-jar' })
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })

  it('maps a missing resolved library to LAUNCH_PRECHECK_FAILED (library)', async () => {
    const layout = await createLayout({ withLibrary: false })
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('LAUNCH_PRECHECK_FAILED')
    expect(error.context).toMatchObject({ reason: 'library' })
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })

  it('rejects a missing authlib agent file before acquiring the instance lock', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const error = await captureAsyncBusinessError(
      service.launch(
        launchRequest(layout, {
          yggdrasilAgent: {
            jar: join(layout.root, 'agents', 'authlib-injector-1.2.8.jar'),
            server: 'https://skin.test/api/yggdrasil'
          }
        })
      )
    )
    expect(error.code).toBe('LAUNCH_PRECHECK_FAILED')
    expect(error.context).toMatchObject({ reason: 'agent-missing' })
    expect(spawn.calls).toEqual([])
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })

  it('rejects an agent jar path that would shift the javaagent server value', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)
    const jar = join(layout.root, 'agents', 'authlib=injector.jar')
    await mkdir(dirname(jar), { recursive: true })
    await writeFile(jar, 'pinned-bytes')

    const error = await captureAsyncBusinessError(
      service.launch(
        launchRequest(layout, {
          yggdrasilAgent: { jar, server: 'https://skin.test/api/yggdrasil' }
        })
      )
    )
    expect(error.code).toBe('LAUNCH_PRECHECK_FAILED')
    expect(error.context).toMatchObject({ reason: 'agent-missing' })
    expect(spawn.calls).toEqual([])
  })

  it('rejects a non-HTTPS authlib endpoint before acquiring the instance lock', async () => {
    const layout = await createLayout()
    const jar = join(layout.root, 'agents', 'authlib-injector-1.2.8.jar')
    await mkdir(dirname(jar), { recursive: true })
    await writeFile(jar, 'pinned-bytes')
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    for (const server of ['http://skin.test/api/yggdrasil', 'not a url']) {
      const error = await captureAsyncBusinessError(
        service.launch(launchRequest(layout, { yggdrasilAgent: { jar, server } }))
      )
      expect(error.code).toBe('LAUNCH_PRECHECK_FAILED')
      expect(error.context).toMatchObject({ reason: 'agent-endpoint' })
    }
    expect(spawn.calls).toEqual([])
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })

  it('forwards a verified authlib agent to the XMCL launch', async () => {
    const layout = await createLayout()
    const jar = join(layout.root, 'agents', 'authlib-injector-1.2.8.jar')
    await mkdir(dirname(jar), { recursive: true })
    await writeFile(jar, 'pinned-bytes')
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(
      launchRequest(layout, {
        yggdrasilAgent: { jar, server: 'https://skin.test/api/yggdrasil' }
      })
    )
    expect(running.state).toBe('running')
    const options = launchOptions[launchOptions.length - 1]
    expect(options?.yggdrasilAgent).toEqual({
      jar,
      server: 'https://skin.test/api/yggdrasil'
    })

    spawn.children[0]!.exit(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'agent launch exit')
  })

  it('passes the normalized authlib endpoint to the game process', async () => {
    const layout = await createLayout()
    const jar = join(layout.root, 'agents', 'authlib-injector-1.2.8.jar')
    await mkdir(dirname(jar), { recursive: true })
    await writeFile(jar, 'pinned-bytes')
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(
      launchRequest(layout, {
        yggdrasilAgent: { jar, server: '  HTTPS://Skin.Test/api/yggdrasil  ' }
      })
    )
    const options = launchOptions[launchOptions.length - 1]
    expect(options?.yggdrasilAgent).toEqual({
      jar,
      server: 'https://skin.test/api/yggdrasil'
    })

    spawn.children[0]!.exit(0)
    await waitFor(
      () => service.get(running.runId)?.state === 'exited',
      'normalized agent launch exit'
    )
  })

  it('validates memory and credentials before acquiring the instance lock', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const badMemory = await captureAsyncBusinessError(
      service.launch(launchRequest(layout, { memory: { minMb: 4096, maxMb: 2048 } }))
    )
    expect(badMemory.code).toBe('INVALID_INPUT')
    expect(badMemory.context).toMatchObject({ field: 'memory' })

    const badCredentials = await captureAsyncBusinessError(
      service.launch(
        launchRequest(layout, {
          credentials: {
            accessToken: '',
            clientToken: 'test-client-token',
            profile: { id: 'profile-uuid', name: 'Steve' }
          }
        })
      )
    )
    expect(badCredentials.code).toBe('AUTH_SESSION_EXPIRED')
    expect(service.getActive()).toEqual([])
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })
})

describe('GameService.launch runtime lifecycle', () => {
  it('runs, captures stdout, exits cleanly and releases the instance lock', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    expect(running.state).toBe('running')
    expect(running.instanceId).toBe(INSTANCE_ID)
    expect(running.runId).toBeTruthy()
    expect(spawn.children).toHaveLength(1)

    // The @xmcl launch command is built from the probed java path and memory request.
    expect(spawn.calls[0]?.command).toBe('/fake/java')
    expect(spawn.calls[0]?.args).toContain('-Xms1024M')
    expect(spawn.calls[0]?.args).toContain('-Xmx2048M')

    const lockPath = instanceLockPath(layout.paths, layout.record.id)
    expect(await fileExists(lockPath)).toBe(true)

    spawn.children[0]!.pushStdout('hello world\n')
    spawn.children[0]!.exit(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'clean exit')

    const final = service.get(running.runId)
    expect(final).toMatchObject({
      state: 'exited',
      instanceId: INSTANCE_ID,
      exitCode: 0,
      lastOutput: ['hello world']
    })
    expect(final?.error).toBeUndefined()
    expect(final?.exitedAt).toBeTruthy()
    expect(service.getActive()).toEqual([])
    await waitFor(() => fileGone(lockPath), 'lock release')
  })

  it('records the running game pid in the instance lock until exit', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    const lockPath = instanceLockPath(layout.paths, layout.record.id)
    const payload = JSON.parse(await readFile(lockPath, 'utf8')) as {
      pid: number
      purpose?: string
      gamePid?: number
    }
    expect(payload.gamePid).toBe(spawn.children[0]!.pid)
    expect(payload.purpose).toBe('game-launch')
    expect(payload.pid).toBe(process.pid)

    spawn.children[0]!.exit(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'clean exit')
    await waitFor(() => fileGone(lockPath), 'lock release')
  })

  it('reports GAME_CRASHED with redacted output and releases the lock on nonzero exit', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    const lockPath = instanceLockPath(layout.paths, layout.record.id)

    spawn.children[0]!.pushStdout(
      [
        '--accessToken leaked-access-token',
        'password=hunter2',
        '[Client thread/INFO] starting game',
        ''
      ].join('\n')
    )
    spawn.children[0]!.exit(3)
    await waitFor(() => service.get(running.runId)?.state === 'failed', 'crash state')

    const final = service.get(running.runId)
    expect(final).toMatchObject({ state: 'failed', exitCode: 3 })
    expect(final?.error).toMatchObject({
      code: 'GAME_CRASHED',
      context: { exitCode: 3, signal: 'none' }
    })
    const output = (final?.lastOutput ?? []).join('\n')
    expect(output).not.toContain('leaked-access-token')
    expect(output).not.toContain('hunter2')
    expect(output).toContain('[REDACTED]')
    expect(output).toContain('[Client thread/INFO] starting game')
    await waitFor(() => fileGone(lockPath), 'lock release after crash')
    expect(service.getActive()).toEqual([])
  })

  it('redacts credentials split across stdout chunks before storing output', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    const child = spawn.children[0]!
    child.pushStdout('--accessToken leak')
    child.pushStdout('ed-access-token\npassword=hun')
    child.pushStdout('ter2\nok line\n')
    child.exit(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'split redaction exit')

    const output = (service.get(running.runId)?.lastOutput ?? []).join('\n')
    expect(output).not.toContain('leaked-access-token')
    expect(output).not.toContain('hunter2')
    expect(output).toContain('[REDACTED]')
    expect(output).toContain('ok line')
  })

  it('redacts an over-long JSON line before truncating it', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    const child = spawn.children[0]!
    const secret = 'A'.repeat(2_000)
    child.pushStdout(`{"accessToken":"${secret}"}${'B'.repeat(70_000)}`)
    child.pushStdout('\nkept line\n')
    child.exit(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'long line exit')

    const output = (service.get(running.runId)?.lastOutput ?? []).join('\n')
    expect(output).not.toContain('AAAAAAAA')
    expect(output).toContain('"accessToken":"[REDACTED]"')
    expect(output).toContain('kept line')
  })

  it('drains stdout and stderr before finalizing on close', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    const child = spawn.children[0]!
    child.exit(0, null, { deferClose: true })
    expect(service.get(running.runId)?.state).toBe('running')
    child.pushStdout('drained out\n')
    child.pushStderr('drained err\n')
    child.close(0)
    await waitFor(() => service.get(running.runId)?.state === 'exited', 'drained exit')

    const output = service.get(running.runId)?.lastOutput ?? []
    expect(output).toContain('drained out')
    expect(output).toContain('drained err')
    expect(service.getActive()).toEqual([])
  })

  it('maps a synchronous spawn throw to LAUNCH_SPAWN_FAILED and cleans up', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn({ throwOnSpawn: true })
    const { service } = createService(layout, spawn)

    const error = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(error.code).toBe('LAUNCH_SPAWN_FAILED')
    expect(service.getActive()).toEqual([])
    expect(await fileExists(instanceLockPath(layout.paths, layout.record.id))).toBe(false)
  })

  it('maps an asynchronous child error event to LAUNCH_SPAWN_FAILED and releases the lock', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const running = await service.launch(launchRequest(layout))
    expect(running.state).toBe('running')
    spawn.children[0]!.fail(new Error('spawn EACCES'))

    await waitFor(() => service.get(running.runId)?.state === 'failed', 'async spawn error')
    const final = service.get(running.runId)
    expect(final?.error).toMatchObject({ code: 'LAUNCH_SPAWN_FAILED' })
    await waitFor(
      () => fileGone(instanceLockPath(layout.paths, layout.record.id)),
      'lock release after spawn error'
    )
    expect(service.getActive()).toEqual([])
  })

  it('rejects a concurrent launch of the same instance with INSTANCE_BUSY and allows relaunch after exit', async () => {
    const layout = await createLayout()
    const spawn = fakeSpawn()
    const { service } = createService(layout, spawn)

    const first = await service.launch(launchRequest(layout))
    const busy = await captureAsyncBusinessError(service.launch(launchRequest(layout)))
    expect(busy.code).toBe('INSTANCE_BUSY')
    expect(service.getActive().map((summary) => summary.runId)).toEqual([first.runId])

    spawn.children[0]!.exit(0)
    await waitFor(() => service.get(first.runId)?.state === 'exited', 'first game exit')
    await waitFor(
      () => fileGone(instanceLockPath(layout.paths, layout.record.id)),
      'lock release before relaunch'
    )

    const second = await service.launch(launchRequest(layout))
    expect(second.runId).not.toBe(first.runId)
    expect(spawn.children).toHaveLength(2)
    spawn.children[1]!.exit(0)
    await waitFor(() => service.get(second.runId)?.state === 'exited', 'second game exit')
  })
})
