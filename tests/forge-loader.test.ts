import { createHash } from 'node:crypto'
import { access, chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { currentPlatform } from '../src/core/game/vanilla'
import { ForgeLoaderAdapter } from '../src/core/loaders/forge'
import { NeoForgeLoaderAdapter, resolveNeoForgeArtifact } from '../src/core/loaders/neoforge'
import type { LoaderInstallContext } from '../src/core/loaders/types'
import type { BusinessError } from '../src/shared/errors'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function sha1(value: Buffer): string {
  return createHash('sha1').update(value).digest('hex')
}

function abortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

class FixtureNetwork {
  readonly routes = new Map<string, Buffer>()
  readonly requests: string[] = []
  readonly fetch: typeof fetch

  constructor() {
    this.fetch = (async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      this.requests.push(url)
      if (init?.signal?.aborted) throw abortError()
      const body = this.routes.get(url)
      if (!body) return new Response('not found', { status: 404 })
      return new Response(new Uint8Array(body), {
        status: 200,
        headers: { 'content-length': String(body.length) }
      })
    }) as typeof fetch
  }

  add(url: string, body: Buffer | string, options: { checksum?: boolean } = {}): void {
    const buffer = typeof body === 'string' ? Buffer.from(body) : body
    this.routes.set(url, buffer)
    if (options.checksum !== false) {
      this.routes.set(`${url}.sha1`, Buffer.from(sha1(buffer)))
    }
  }
}

async function tempGameRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'xauat-forge-loader-'))
  tempRoots.push(root)
  return root
}

async function writeVanilla(root: string, version: string): Promise<void> {
  const versionRoot = join(root, 'versions', version)
  await mkdir(versionRoot, { recursive: true })
  await writeFile(
    join(versionRoot, `${version}.json`),
    JSON.stringify({
      id: version,
      type: 'release',
      mainClass: 'net.minecraft.client.main.Main',
      arguments: { game: [], jvm: [] },
      libraries: []
    })
  )
  await writeFile(join(versionRoot, `${version}.jar`), 'vanilla')
}

async function writeFakeJava(root: string): Promise<{ javaPath: string; marker: string }> {
  const javaPath = join(root, 'fake-java.sh')
  const marker = join(root, 'processor-invoked.txt')
  await writeFile(javaPath, `#!/bin/sh\nprintf '%s\\n' "$@" > "${marker}"\nexit 0\n`, {
    mode: 0o755
  })
  await chmod(javaPath, 0o755)
  return { javaPath, marker }
}

function processorJar(): Buffer {
  return Buffer.from(
    zipSync({
      'META-INF/MANIFEST.MF': strToU8(
        'Manifest-Version: 1.0\r\nMain-Class: fixture.ProcessorMain\r\n\r\n'
      )
    })
  )
}

function contextFor(
  root: string,
  fetchImpl: typeof fetch,
  overrides: Partial<LoaderInstallContext> = {}
): LoaderInstallContext {
  return {
    gameRoot: root,
    minecraftVersion: '1.20.1',
    loaderVersion: '47.2.0',
    strategy: 'official',
    mirrorBase: null,
    downloadRoot: join(root, 'downloads'),
    platform: currentPlatform(),
    fetchImpl,
    ...overrides
  }
}

function library(name: string, path: string, body: Buffer, url: string): Record<string, unknown> {
  return {
    name,
    downloads: {
      artifact: { path, url, sha1: sha1(body), size: body.length }
    }
  }
}

interface ForgeFixture {
  installerUrl: string
  installerZip: Buffer
  processor: Buffer
  finalJar: Buffer
  clientData: Buffer
  serverData: Buffer
  versionId: string
}

function forgeFixture(): ForgeFixture {
  const artifact = '1.20.1-47.2.0'
  const versionId = '1.20.1-forge-47.2.0'
  const installerUrl = `https://maven.minecraftforge.net/net/minecraftforge/forge/${artifact}/forge-${artifact}-installer.jar`
  const processor = processorJar()
  const finalJar = Buffer.from('forge-final-jar')
  const clientData = Buffer.from('forge-client-lzma')
  const serverData = Buffer.from('forge-server-lzma')
  const profile = {
    spec: 1,
    profile: 'forge',
    version: versionId,
    json: '/version.json',
    path: null,
    minecraft: '1.20.1',
    data: {
      BINPATCH: { client: '/data/client.lzma', server: '/data/server.lzma' }
    },
    processors: [
      {
        jar: 'fixture:processor:1.0',
        classpath: [],
        args: ['--installer', '{INSTALLER}', '--binpatch', '{BINPATCH}']
      }
    ],
    libraries: [
      library(
        'fixture:processor:1.0',
        'fixture/processor/1.0/processor-1.0.jar',
        processor,
        'https://fixtures.invalid/forge/processor-1.0.jar'
      )
    ]
  }
  const version = {
    id: versionId,
    inheritsFrom: '1.20.1',
    type: 'release',
    mainClass: 'net.minecraftforge.fml.startup.Client',
    arguments: { game: [], jvm: [] },
    libraries: [
      library(
        `net.minecraftforge:forge:${artifact}`,
        `net/minecraftforge/forge/${artifact}/forge-${artifact}.jar`,
        finalJar,
        'https://fixtures.invalid/forge/final.jar'
      )
    ]
  }
  const installerZip = Buffer.from(
    zipSync({
      'install_profile.json': strToU8(JSON.stringify(profile)),
      'version.json': strToU8(JSON.stringify(version)),
      'data/client.lzma': clientData,
      'data/server.lzma': serverData
    })
  )
  return { installerUrl, installerZip, processor, finalJar, clientData, serverData, versionId }
}

function registerForgeNetwork(network: FixtureNetwork, fixture: ForgeFixture): void {
  network.add(fixture.installerUrl, fixture.installerZip)
  network.add('https://fixtures.invalid/forge/processor-1.0.jar', fixture.processor)
  network.add('https://fixtures.invalid/forge/final.jar', fixture.finalJar)
}

interface NeoForgeFixture {
  installerUrl: string
  installerZip: Buffer
  processor: Buffer
  finalJar: Buffer
  clientData: Buffer
  serverData: Buffer
  versionId: string
  mavenPath: string
}

function neoForgeFixture(options: {
  minecraftVersion: string
  project: 'neoforge' | 'forge'
  artifactVersion: string
  versionId: string
  extraEntries?: Record<string, Uint8Array>
}): NeoForgeFixture {
  const { minecraftVersion, project, artifactVersion, versionId, extraEntries } = options
  const installerUrl = `https://maven.neoforged.net/releases/net/neoforged/${project}/${artifactVersion}/${project}-${artifactVersion}-installer.jar`
  const mavenPath = `net.neoforged:${project}:${artifactVersion}`
  const processor = processorJar()
  const finalJar = Buffer.from(`neoforge-final-${project}`)
  const clientData = Buffer.from(`neoforge-client-lzma-${project}`)
  const serverData = Buffer.from(`neoforge-server-lzma-${project}`)
  const profile = {
    spec: 1,
    profile: project,
    version: versionId,
    json: '/version.json',
    path: null,
    minecraft: minecraftVersion,
    data: {
      BINPATCH: { client: '/data/client.lzma', server: '/data/server.lzma' }
    },
    processors: [
      {
        jar: 'fixture:processor:1.0',
        classpath: [],
        args: ['--installer', '{INSTALLER}', '--binpatch', '{BINPATCH}']
      }
    ],
    libraries: [
      library(
        'fixture:processor:1.0',
        'fixture/processor/1.0/processor-1.0.jar',
        processor,
        'https://fixtures.invalid/neoforge/processor-1.0.jar'
      )
    ]
  }
  const version = {
    id: versionId,
    inheritsFrom: minecraftVersion,
    type: 'release',
    mainClass: 'net.neoforged.fml.startup.Client',
    arguments: { game: [], jvm: [] },
    libraries: [
      library(
        'fixture:neoforge-final:1.0',
        'fixture/neoforge-final/1.0/neoforge-final-1.0.jar',
        finalJar,
        'https://fixtures.invalid/neoforge/final.jar'
      )
    ]
  }
  const installerZip = Buffer.from(
    zipSync({
      'install_profile.json': strToU8(JSON.stringify(profile)),
      'version.json': strToU8(JSON.stringify(version)),
      'data/client.lzma': clientData,
      'data/server.lzma': serverData,
      ...(extraEntries ?? {})
    })
  )
  return {
    installerUrl,
    installerZip,
    processor,
    finalJar,
    clientData,
    serverData,
    versionId,
    mavenPath
  }
}

function registerNeoForgeNetwork(network: FixtureNetwork, fixture: NeoForgeFixture): void {
  network.add(fixture.installerUrl, fixture.installerZip)
  network.add('https://fixtures.invalid/neoforge/processor-1.0.jar', fixture.processor)
  network.add('https://fixtures.invalid/neoforge/final.jar', fixture.finalJar)
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected the adapter to reject')
}

describe('ForgeLoaderAdapter', () => {
  it('installs a synthetic Forge installer through the shared runtime', async () => {
    const root = await tempGameRoot()
    await writeVanilla(root, '1.20.1')
    const { javaPath, marker } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fixture = forgeFixture()
    registerForgeNetwork(network, fixture)

    const adapter = new ForgeLoaderAdapter()
    const result = await adapter.install(
      contextFor(root, network.fetch, { installerJavaPath: javaPath })
    )

    expect(result.versionId).toBe(fixture.versionId)
    expect(result.sources).toContain('official')
    expect(result.fileCount).toBeGreaterThan(0)
    const versionRoot = join(root, 'versions', fixture.versionId)
    const version = JSON.parse(
      await readFile(join(versionRoot, `${fixture.versionId}.json`), 'utf8')
    ) as { id: string; inheritsFrom: string }
    expect(version.id).toBe(fixture.versionId)
    expect(version.inheritsFrom).toBe('1.20.1')
    const profile = JSON.parse(
      await readFile(join(versionRoot, 'install_profile.json'), 'utf8')
    ) as { data: { BINPATCH: { client: string; server: string } } }
    expect(profile.data.BINPATCH.client).toBe(
      '[net.minecraftforge:forge:1.20.1-47.2.0:clientdata@lzma]'
    )
    await expect(
      readFile(
        join(
          root,
          'libraries',
          'net',
          'minecraftforge',
          'forge',
          '1.20.1-47.2.0',
          'forge-1.20.1-47.2.0-clientdata.lzma'
        )
      )
    ).resolves.toEqual(fixture.clientData)
    await expect(access(marker)).resolves.toBeUndefined()
    const processorArgs = (await readFile(marker, 'utf8')).split('\n')
    expect(processorArgs).toContain(
      join(
        root,
        'libraries',
        'net',
        'minecraftforge',
        'forge',
        '1.20.1-47.2.0',
        'forge-1.20.1-47.2.0-installer.jar'
      )
    )
    expect(processorArgs).toContain(
      join(
        root,
        'libraries',
        'net',
        'minecraftforge',
        'forge',
        '1.20.1-47.2.0',
        'forge-1.20.1-47.2.0-clientdata.lzma'
      )
    )
    expect(network.requests).toContain(`${fixture.installerUrl}.sha1`)
  })

  it('rejects a missing installer Java path before any download', async () => {
    const root = await tempGameRoot()
    const network = new FixtureNetwork()
    const fixture = forgeFixture()
    registerForgeNetwork(network, fixture)

    const error = await captureError(
      new ForgeLoaderAdapter().install(contextFor(root, network.fetch))
    )

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({ reason: 'installer-java-missing' })
    expect(network.requests).toHaveLength(0)
  })

  it('rejects an installer without an upstream checksum', async () => {
    const root = await tempGameRoot()
    const { javaPath } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fixture = forgeFixture()
    network.add(fixture.installerUrl, fixture.installerZip, { checksum: false })

    const error = await captureError(
      new ForgeLoaderAdapter().install(
        contextFor(root, network.fetch, { installerJavaPath: javaPath })
      )
    )

    expect(error.code).toBe('DOWNLOAD_FAILED')
    await expect(
      access(join(root, 'versions', fixture.versionId, `${fixture.versionId}.json`))
    ).rejects.toThrow()
  })

  it('translates cancellation into DOWNLOAD_CANCELLED', async () => {
    const root = await tempGameRoot()
    const { javaPath } = await writeFakeJava(root)
    const controller = new AbortController()
    controller.abort()
    const network = new FixtureNetwork()
    const fixture = forgeFixture()
    registerForgeNetwork(network, fixture)

    const error = await captureError(
      new ForgeLoaderAdapter().install(
        contextFor(root, network.fetch, {
          installerJavaPath: javaPath,
          signal: controller.signal
        })
      )
    )

    expect(error.code).toBe('DOWNLOAD_CANCELLED')
  })
})

describe('NeoForge artifact mapping', () => {
  it('maps legacy 47.x versions to the forge project with the Minecraft prefix', () => {
    expect(resolveNeoForgeArtifact('1.20.1', '47.1.106')).toEqual({
      project: 'forge',
      version: '1.20.1-47.1.106'
    })
    expect(resolveNeoForgeArtifact('1.20.1', '1.20.1-47.1.106')).toEqual({
      project: 'forge',
      version: '1.20.1-47.1.106'
    })
  })

  it('maps modern versions to the neoforge project and strips the prefix', () => {
    expect(resolveNeoForgeArtifact('1.21.1', '21.1.268')).toEqual({
      project: 'neoforge',
      version: '21.1.268'
    })
    expect(resolveNeoForgeArtifact('1.21.1', 'neoforge-21.1.268')).toEqual({
      project: 'neoforge',
      version: '21.1.268'
    })
  })
})

describe('NeoForgeLoaderAdapter', () => {
  it('installs a modern NeoForge installer from its own profile', async () => {
    const root = await tempGameRoot()
    await writeVanilla(root, '1.21.1')
    const { javaPath, marker } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fixture = neoForgeFixture({
      minecraftVersion: '1.21.1',
      project: 'neoforge',
      artifactVersion: '21.1.268',
      versionId: 'neoforge-21.1.268'
    })
    registerNeoForgeNetwork(network, fixture)

    const result = await new NeoForgeLoaderAdapter().install(
      contextFor(root, network.fetch, {
        minecraftVersion: '1.21.1',
        loaderVersion: '21.1.268',
        installerJavaPath: javaPath
      })
    )

    expect(result.versionId).toBe(fixture.versionId)
    expect(result.sources).toContain('official')
    const versionRoot = join(root, 'versions', fixture.versionId)
    await expect(readFile(join(versionRoot, `${fixture.versionId}.json`))).resolves.toBeDefined()
    const profile = JSON.parse(
      await readFile(join(versionRoot, 'install_profile.json'), 'utf8')
    ) as {
      version: string
      minecraft: string
      data: {
        BINPATCH: { client: string; server: string }
        INSTALLER: { client: string; server: string }
      }
    }
    expect(profile.version).toBe(fixture.versionId)
    expect(profile.minecraft).toBe('1.21.1')
    expect(profile.data.BINPATCH.client).toBe('[net.neoforged:neoforge:21.1.268:clientdata@lzma]')
    expect(profile.data.BINPATCH.server).toBe('[net.neoforged:neoforge:21.1.268:serverdata@lzma]')
    expect(profile.data.INSTALLER.client).toBe('[net.neoforged:neoforge:21.1.268:installer]')
    expect(profile.data.INSTALLER.server).toBe('[net.neoforged:neoforge:21.1.268:installer]')
    await expect(
      readFile(
        join(
          root,
          'libraries',
          'net',
          'neoforged',
          'neoforge',
          '21.1.268',
          'neoforge-21.1.268-clientdata.lzma'
        )
      )
    ).resolves.toEqual(fixture.clientData)
    await expect(
      readFile(
        join(
          root,
          'libraries',
          'net',
          'neoforged',
          'neoforge',
          '21.1.268',
          'neoforge-21.1.268-serverdata.lzma'
        )
      )
    ).resolves.toEqual(fixture.serverData)
    await expect(access(marker)).resolves.toBeUndefined()
    const processorArgs = (await readFile(marker, 'utf8')).split('\n')
    expect(processorArgs).toContain(
      join(
        root,
        'libraries',
        'net',
        'neoforged',
        'neoforge',
        '21.1.268',
        'neoforge-21.1.268-installer.jar'
      )
    )
    expect(processorArgs).toContain(
      join(
        root,
        'libraries',
        'net',
        'neoforged',
        'neoforge',
        '21.1.268',
        'neoforge-21.1.268-clientdata.lzma'
      )
    )
  })

  it('extracts bundled maven entries into the shared libraries tree', async () => {
    const root = await tempGameRoot()
    await writeVanilla(root, '1.21.1')
    const { javaPath } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fancyJar = Buffer.from('bundled-runtime-artifact')
    const fixture = neoForgeFixture({
      minecraftVersion: '1.21.1',
      project: 'neoforge',
      artifactVersion: '21.1.268',
      versionId: 'neoforge-21.1.268',
      extraEntries: {
        'maven/net/neoforged/fancy/1.0/fancy-1.0.jar': new Uint8Array(fancyJar)
      }
    })
    registerNeoForgeNetwork(network, fixture)

    const result = await new NeoForgeLoaderAdapter().install(
      contextFor(root, network.fetch, {
        minecraftVersion: '1.21.1',
        loaderVersion: '21.1.268',
        installerJavaPath: javaPath
      })
    )

    expect(result.versionId).toBe(fixture.versionId)
    await expect(
      readFile(join(root, 'libraries', 'net', 'neoforged', 'fancy', '1.0', 'fancy-1.0.jar'))
    ).resolves.toEqual(fancyJar)
    expect(network.requests.some((url) => url.includes('fancy'))).toBe(false)
    expect((await readdir(root)).filter((name) => name.startsWith('.neoforge-staging-'))).toEqual(
      []
    )
  })

  it('rejects an installer with too many bundled maven entries', async () => {
    const root = await tempGameRoot()
    await writeVanilla(root, '1.21.1')
    const { javaPath } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const extraEntries: Record<string, Uint8Array> = {}
    for (let index = 0; index < 5_001; index += 1) {
      extraEntries[`maven/fixture/bomb/${index}/bomb-${index}.jar`] = new Uint8Array([index & 0xff])
    }
    const fixture = neoForgeFixture({
      minecraftVersion: '1.21.1',
      project: 'neoforge',
      artifactVersion: '21.1.268',
      versionId: 'neoforge-21.1.268',
      extraEntries
    })
    registerNeoForgeNetwork(network, fixture)

    const error = await captureError(
      new NeoForgeLoaderAdapter().install(
        contextFor(root, network.fetch, {
          minecraftVersion: '1.21.1',
          loaderVersion: '21.1.268',
          installerJavaPath: javaPath
        })
      )
    )

    expect(error.code).toBe('PACK_LIMIT_EXCEEDED')
    expect((await readdir(root)).filter((name) => name.startsWith('.neoforge-staging-'))).toEqual(
      []
    )
  })

  it('rejects a bundled maven entry that escapes the libraries tree', async () => {
    const root = await tempGameRoot()
    await writeVanilla(root, '1.21.1')
    const { javaPath } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fixture = neoForgeFixture({
      minecraftVersion: '1.21.1',
      project: 'neoforge',
      artifactVersion: '21.1.268',
      versionId: 'neoforge-21.1.268',
      extraEntries: {
        'maven/../../escape.jar': new Uint8Array([1])
      }
    })
    registerNeoForgeNetwork(network, fixture)

    const error = await captureError(
      new NeoForgeLoaderAdapter().install(
        contextFor(root, network.fetch, {
          minecraftVersion: '1.21.1',
          loaderVersion: '21.1.268',
          installerJavaPath: javaPath
        })
      )
    )

    expect(error.code).toBe('PACK_PATH_UNSAFE')
    await expect(access(join(root, '..', 'escape.jar'))).rejects.toThrow()
  })

  it('rejects a missing installer Java path before any download', async () => {
    const root = await tempGameRoot()
    const network = new FixtureNetwork()
    const fixture = neoForgeFixture({
      minecraftVersion: '1.21.1',
      project: 'neoforge',
      artifactVersion: '21.1.268',
      versionId: 'neoforge-21.1.268'
    })
    registerNeoForgeNetwork(network, fixture)

    const error = await captureError(
      new NeoForgeLoaderAdapter().install(
        contextFor(root, network.fetch, {
          minecraftVersion: '1.21.1',
          loaderVersion: '21.1.268'
        })
      )
    )

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({ reason: 'installer-java-missing' })
    expect(network.requests).toHaveLength(0)
  })

  it('rejects an unsafe version id before materializing files', async () => {
    const root = await tempGameRoot()
    const { javaPath } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fixture = neoForgeFixture({
      minecraftVersion: '1.21.1',
      project: 'neoforge',
      artifactVersion: '21.1.268',
      versionId: '..'
    })
    registerNeoForgeNetwork(network, fixture)

    const error = await captureError(
      new NeoForgeLoaderAdapter().install(
        contextFor(root, network.fetch, {
          minecraftVersion: '1.21.1',
          loaderVersion: '21.1.268',
          installerJavaPath: javaPath
        })
      )
    )

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({ reason: 'installer-version-id' })
    await expect(access(join(root, 'install_profile.json'))).rejects.toThrow()
  })

  it('installs the legacy forge-project layout for Minecraft 1.20.1', async () => {
    const root = await tempGameRoot()
    await writeVanilla(root, '1.20.1')
    const { javaPath } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fixture = neoForgeFixture({
      minecraftVersion: '1.20.1',
      project: 'forge',
      artifactVersion: '1.20.1-47.1.106',
      versionId: '1.20.1-forge-47.1.106'
    })
    registerNeoForgeNetwork(network, fixture)

    const result = await new NeoForgeLoaderAdapter().install(
      contextFor(root, network.fetch, {
        minecraftVersion: '1.20.1',
        loaderVersion: '47.1.106',
        installerJavaPath: javaPath
      })
    )

    expect(result.versionId).toBe('1.20.1-forge-47.1.106')
    expect(network.requests).toContain(fixture.installerUrl)
    const profile = JSON.parse(
      await readFile(join(root, 'versions', fixture.versionId, 'install_profile.json'), 'utf8')
    ) as { data: { BINPATCH: { client: string } } }
    expect(profile.data.BINPATCH.client).toBe(
      '[net.neoforged:forge:1.20.1-47.1.106:clientdata@lzma]'
    )
  })

  it('rejects an installer whose profile targets another Minecraft version', async () => {
    const root = await tempGameRoot()
    const { javaPath } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fixture = neoForgeFixture({
      minecraftVersion: '1.21.1',
      project: 'neoforge',
      artifactVersion: '21.1.268',
      versionId: 'neoforge-21.1.268'
    })
    registerNeoForgeNetwork(network, fixture)

    const error = await captureError(
      new NeoForgeLoaderAdapter().install(
        contextFor(root, network.fetch, {
          minecraftVersion: '1.20.1',
          loaderVersion: '21.1.268',
          installerJavaPath: javaPath
        })
      )
    )

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({ reason: 'minecraft-mismatch' })
    await expect(
      access(join(root, 'versions', fixture.versionId, `${fixture.versionId}.json`))
    ).rejects.toThrow()
  })

  it('rejects a NeoForge installer without an upstream checksum', async () => {
    const root = await tempGameRoot()
    const { javaPath } = await writeFakeJava(root)
    const network = new FixtureNetwork()
    const fixture = neoForgeFixture({
      minecraftVersion: '1.21.1',
      project: 'neoforge',
      artifactVersion: '21.1.268',
      versionId: 'neoforge-21.1.268'
    })
    network.add(fixture.installerUrl, fixture.installerZip, { checksum: false })

    const error = await captureError(
      new NeoForgeLoaderAdapter().install(
        contextFor(root, network.fetch, {
          minecraftVersion: '1.21.1',
          loaderVersion: '21.1.268',
          installerJavaPath: javaPath
        })
      )
    )

    expect(error.code).toBe('DOWNLOAD_FAILED')
  })
})
