import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateArguments } from '@xmcl/core'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  provisionGameFiles,
  type GamePlatform,
  type GameProvisionResult
} from '../src/core/game/provision'

const MINECRAFT_VERSION = '1.20.1'
const FABRIC_LOADER = '0.16.9'
const FABRIC_VERSION_ID = `fabric-loader-${FABRIC_LOADER}-${MINECRAFT_VERSION}`
const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const FABRIC_PROFILE_URL = `https://meta.fabricmc.net/v2/versions/loader/${MINECRAFT_VERSION}/${FABRIC_LOADER}/profile/json`

const PLATFORM: GamePlatform = {
  name: 'osx',
  version: '14.0.0',
  arch: 'arm64',
  systemArch: 'arm64'
}

interface Fixture {
  body: Buffer
  type?: string
}

let server: Server
let baseUrl: string
let root: string
const routes = new Map<string, Fixture>()

beforeAll(async () => {
  server = createServer((request, response) => {
    const path = request.url ?? '/'
    const fixture = routes.get(path)
    if (!fixture) {
      response.writeHead(404)
      response.end('not found')
      return
    }
    response.writeHead(200, {
      'content-type': fixture.type ?? 'application/octet-stream',
      'content-length': fixture.body.length
    })
    response.end(fixture.body)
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
  routes.clear()
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-provision-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function sha1(data: Uint8Array): string {
  return createHash('sha1').update(data).digest('hex')
}

function json(value: unknown): Fixture {
  return { body: Buffer.from(JSON.stringify(value)), type: 'application/json' }
}

function downloadPath(path: string): string {
  return `/downloads/${path}`
}

interface ProvisionFixture {
  assetHash: string
  assetIndexHash: string
  clientHash: string
  libraryPath: string
  nativePath: string
  fabricLibraryPath: string
}

function buildFixture(options: { assetIndex?: unknown } = {}): ProvisionFixture {
  const client = Buffer.from('synthetic-client-jar')
  const library = Buffer.from('synthetic-library-jar')
  const native = Buffer.from('synthetic-native-archive')
  const fabricLibrary = Buffer.from('synthetic-fabric-intermediary')
  const asset = Buffer.from('synthetic-asset-object')
  const libraryPath = 'com/example/example-lib/1.0.0/example-lib-1.0.0.jar'
  const nativePath = 'com/example/example-native/1.0.0/example-native-1.0.0-natives-macos-arm64.jar'
  const fabricLibraryPath = `net/fabricmc/intermediary/${MINECRAFT_VERSION}/intermediary-${MINECRAFT_VERSION}.jar`
  const assetHash = sha1(asset)
  const assetIndex = options.assetIndex ?? {
    objects: {
      'minecraft/lang/en_us.json': { hash: assetHash, size: asset.length }
    }
  }
  const assetIndexBody = Buffer.from(JSON.stringify(assetIndex))

  routes.set(downloadPath('client.jar'), { body: client })
  routes.set(downloadPath(libraryPath), { body: library })
  routes.set(downloadPath(nativePath), { body: native })
  routes.set(`/maven/${fabricLibraryPath}`, { body: fabricLibrary })
  routes.set(`/maven/${fabricLibraryPath}.sha1`, {
    body: Buffer.from(`${sha1(fabricLibrary)}  ${fabricLibraryPath}\n`),
    type: 'text/plain'
  })
  routes.set('/assets-index.json', json(assetIndex))
  routes.set(`/resources/${assetHash.slice(0, 2)}/${assetHash}`, { body: asset })
  routes.set(`/assets/${assetHash.slice(0, 2)}/${assetHash}`, { body: asset })

  const versionJson = {
    id: MINECRAFT_VERSION,
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    assets: MINECRAFT_VERSION,
    assetIndex: {
      id: MINECRAFT_VERSION,
      url: `${baseUrl}/assets-index.json`,
      sha1: sha1(assetIndexBody),
      size: assetIndexBody.length
    },
    javaVersion: { majorVersion: 21, component: 'java-runtime-delta' },
    downloads: {
      client: {
        url: `${baseUrl}${downloadPath('client.jar')}`,
        sha1: sha1(client),
        size: client.length
      }
    },
    arguments: {
      game: [
        '--username',
        '${auth_player_name}',
        '--version',
        '${version_name}',
        '--gameDir',
        '${game_directory}',
        '--assetsDir',
        '${assets_root}',
        '--assetIndex',
        '${assets_index_name}',
        '--uuid',
        '${auth_uuid}',
        '--accessToken',
        '${auth_access_token}'
      ],
      jvm: ['-Djava.library.path=${natives_directory}', '-cp', '${classpath}']
    },
    libraries: [
      {
        name: 'com.example:example-lib:1.0.0',
        downloads: {
          artifact: {
            path: libraryPath,
            url: `${baseUrl}${downloadPath(libraryPath)}`,
            sha1: sha1(library),
            size: library.length
          }
        }
      },
      {
        name: 'com.example:example-native:1.0.0',
        natives: { osx: 'natives-macos-arm64' },
        rules: [{ action: 'allow', os: { name: 'osx' } }],
        downloads: {
          classifiers: {
            'natives-macos-arm64': {
              path: nativePath,
              url: `${baseUrl}${downloadPath(nativePath)}`,
              sha1: sha1(native),
              size: native.length
            }
          }
        }
      }
    ]
  }
  const fabricProfile = {
    id: FABRIC_VERSION_ID,
    inheritsFrom: MINECRAFT_VERSION,
    mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
    libraries: [
      {
        name: `net.fabricmc:intermediary:${MINECRAFT_VERSION}`,
        url: `${baseUrl}/maven/`
      }
    ]
  }
  routes.set(
    '/manifest.json',
    json({ versions: [{ id: MINECRAFT_VERSION, url: `${baseUrl}/version.json` }] })
  )
  routes.set('/version.json', json(versionJson))
  routes.set('/fabric-profile.json', json(fabricProfile))
  return {
    assetHash,
    assetIndexHash: sha1(assetIndexBody),
    clientHash: sha1(client),
    libraryPath,
    nativePath,
    fabricLibraryPath
  }
}

function createFetch(mirrorHost: string | null = null): typeof fetch {
  return (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let target = raw
    if (raw === MANIFEST_URL) target = `${baseUrl}/manifest.json`
    else if (raw === FABRIC_PROFILE_URL) target = `${baseUrl}/fabric-profile.json`
    else if (raw.startsWith('https://resources.download.minecraft.net/')) {
      target = `${baseUrl}/resources${new URL(raw).pathname}`
    }
    if (!target.startsWith(baseUrl)) {
      return Promise.reject(new Error(`unexpected network request: ${raw}`))
    }
    if (mirrorHost) target = target.replace(baseUrl, mirrorHost.replace(/\/+$/, ''))
    return fetch(target, init)
  }
}

function createStalledManifestFetch(): typeof fetch {
  const base = createFetch()
  return (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (raw !== MANIFEST_URL) return base(input, init)
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal
      if (!signal) return
      signal.addEventListener(
        'abort',
        () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        },
        { once: true }
      )
    })
  }
}

async function runProvision(
  options: {
    strategy?: 'official' | 'mirror' | 'auto'
    mirrorBase?: string | null
    fetchImpl?: typeof fetch
    timeoutMs?: number
    signal?: AbortSignal
  } = {}
): Promise<GameProvisionResult> {
  return provisionGameFiles({
    gameRoot: join(root, 'game'),
    minecraftVersion: MINECRAFT_VERSION,
    fabricLoader: FABRIC_LOADER,
    strategy: options.strategy ?? 'official',
    mirrorBase: options.mirrorBase ?? null,
    fetchImpl: options.fetchImpl ?? createFetch(),
    platform: PLATFORM,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.signal ? { signal: options.signal } : {})
  })
}

describe('provisionGameFiles', () => {
  it('installs client, library, Fabric and asset files, then resolves the merged version', async () => {
    const fixture = buildFixture()
    const result = await runProvision()

    expect(result.fabricVersionId).toBe(FABRIC_VERSION_ID)
    expect(result.javaMajor).toBe(21)
    expect(result.version.mainClass).toBe('net.fabricmc.loader.impl.launch.knot.KnotClient')
    expect(result.version.minecraftVersion).toBe(MINECRAFT_VERSION)
    expect(result.version.libraries.map((library) => library.name)).toEqual(
      expect.arrayContaining(['com.example:example-lib:1.0.0', 'net.fabricmc:intermediary:1.20.1'])
    )
    expect(result.fileCount).toBe(5)
    expect(result.sources).toEqual(['official'])

    const gameRoot = join(root, 'game')
    const parentJson = JSON.parse(
      await readFile(
        join(gameRoot, 'versions', MINECRAFT_VERSION, `${MINECRAFT_VERSION}.json`),
        'utf8'
      )
    )
    expect(parentJson.id).toBe(MINECRAFT_VERSION)
    expect(
      await readFile(
        join(gameRoot, 'versions', MINECRAFT_VERSION, `${MINECRAFT_VERSION}.jar`),
        'utf8'
      )
    ).toBe('synthetic-client-jar')
    expect(
      existsSync(join(gameRoot, 'versions', FABRIC_VERSION_ID, `${FABRIC_VERSION_ID}.json`))
    ).toBe(true)
    expect(existsSync(join(gameRoot, 'libraries', ...fixture.libraryPath.split('/')))).toBe(true)
    expect(existsSync(join(gameRoot, 'libraries', ...fixture.nativePath.split('/')))).toBe(true)
    expect(existsSync(join(gameRoot, 'libraries', ...fixture.fabricLibraryPath.split('/')))).toBe(
      true
    )
    expect(
      await readFile(
        join(gameRoot, 'assets', 'objects', fixture.assetHash.slice(0, 2), fixture.assetHash),
        'utf8'
      )
    ).toBe('synthetic-asset-object')

    const args = await generateArguments({
      gamePath: join(gameRoot, 'instance'),
      resourcePath: gameRoot,
      javaPath: '/fake/bin/java',
      version: result.version,
      gameProfile: { id: '0f0f0f0f-1111-4222-8333-444444444444', name: 'Steve' },
      accessToken: 'synthetic-access-token',
      userType: 'mojang',
      launcherName: 'Xianjian Client',
      minMemory: 1024,
      maxMemory: 2048,
      platform: PLATFORM
    })
    expect(args[0]).toBe('/fake/bin/java')
    expect(args).toContain('-Xms1024M')
    expect(args).toContain('-Xmx2048M')
    expect(args).toContain('net.fabricmc.loader.impl.launch.knot.KnotClient')
    expect(args).toContain('Steve')
    expect(args).toContain('synthetic-access-token')
    const classpath = args[args.indexOf('-cp') + 1] ?? ''
    expect(classpath).toContain(fixture.fabricLibraryPath)
    expect(classpath).toContain(fixture.libraryPath)
    expect(classpath).toContain(`${MINECRAFT_VERSION}.jar`)
  })

  it('times out a stalled metadata request instead of hanging', async () => {
    buildFixture()
    const startedAt = Date.now()
    await expect(
      runProvision({ fetchImpl: createStalledManifestFetch(), timeoutMs: 50 })
    ).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
      message: '获取游戏元数据超时，请检查网络后重试。',
      context: { reason: 'timeout', timedOut: true }
    })
    expect(Date.now() - startedAt).toBeLessThan(2000)
  })

  it('maps unparseable metadata JSON to DOWNLOAD_FAILED', async () => {
    buildFixture()
    routes.set('/manifest.json', {
      body: Buffer.from('<html>not json</html>'),
      type: 'text/html'
    })
    await expect(runProvision()).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
      context: { reason: 'invalid-json', timedOut: false }
    })
  })

  it('uses the configured mirror for Mojang resources in auto mode', async () => {
    buildFixture()
    const result = await runProvision({
      strategy: 'auto',
      mirrorBase: baseUrl,
      fetchImpl: createFetch()
    })
    expect(result.sources).toContain('mirror')
    expect(result.fabricVersionId).toBe(FABRIC_VERSION_ID)
  })

  it('rejects a version manifest that does not contain the requested version', async () => {
    buildFixture()
    routes.set('/manifest.json', json({ versions: [] }))
    await expect(runProvision()).rejects.toMatchObject({ code: 'PACK_UNSUPPORTED' })
  })

  it('rejects unsafe asset object hashes from the index', async () => {
    buildFixture({ assetIndex: { objects: { bad: { hash: '../evil', size: 1 } } } })
    await expect(runProvision()).rejects.toMatchObject({ code: 'PACK_UNSUPPORTED' })
  })

  it('rejects tampered client downloads and removes no resolved version', async () => {
    const fixture = buildFixture()
    const tampered = Buffer.from('synthetic-client-jar'.split('').reverse().join(''))
    expect(tampered.length).toBe(Buffer.byteLength('synthetic-client-jar'))
    routes.set(downloadPath('client.jar'), { body: tampered })
    await expect(runProvision()).rejects.toMatchObject({ code: 'DOWNLOAD_HASH_MISMATCH' })
    expect(
      existsSync(join(root, 'game', 'versions', FABRIC_VERSION_ID, `${FABRIC_VERSION_ID}.json`))
    ).toBe(true)
    expect(
      existsSync(join(root, 'game', 'versions', MINECRAFT_VERSION, `${MINECRAFT_VERSION}.jar`))
    ).toBe(false)
    expect(fixture.clientHash).not.toBe(sha1(Buffer.from('tampered-client')))
  })
})

describe('@xmcl/core runtime import', () => {
  it('loads the real package and parses a synthetic inherited version', async () => {
    buildFixture()
    const result = await runProvision()
    expect(result.version.id).toBe(FABRIC_VERSION_ID)
    expect(result.version.arguments.game.length).toBeGreaterThan(0)
  })
})
