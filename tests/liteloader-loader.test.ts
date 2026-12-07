import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Version } from '@xmcl/core'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { currentPlatform, toXmclPlatform } from '../src/core/game/vanilla'
import { LITELOADER_VERSIONS_URL, LiteLoaderAdapter } from '../src/core/loaders/liteloader'
import type { LoaderInstallContext } from '../src/core/loaders/types'
import type { BusinessError } from '../src/shared/errors'

const LITELOADER_JAR_URL =
  'https://dl.liteloader.com/repo/com/mumfrey/liteloader/1.10.2/liteloader-1.10.2.jar'
const LAUNCHWRAPPER_URL =
  'https://libraries.minecraft.net/net/minecraft/launchwrapper/1.12/launchwrapper-1.12.jar'
const ASM_ALL_MOJANG_URL =
  'https://libraries.minecraft.net/org/ow2/asm/asm-all/5.0.3/asm-all-5.0.3.jar'
const ASM_ALL_URL = 'https://repo1.maven.org/maven2/org/ow2/asm/asm-all/5.0.3/asm-all-5.0.3.jar'
const PARENT_ONLY_URL =
  'https://libraries.minecraft.net/fixture/coordinate/parent-only/1.0/parent-only-1.0.jar'
const TWEAK_CLASS = 'com.mumfrey.liteloader.launch.LiteLoaderTweaker'
const PROFILE_ID = 'liteloader-1.10.2-1.10.2'

const LITELOADER_JAR = Buffer.from('liteloader fixture jar')
const LAUNCHWRAPPER_JAR = Buffer.from('launchwrapper fixture jar')
const ASM_ALL_JAR = Buffer.from('asm-all fixture jar')
const PARENT_ONLY_JAR = Buffer.from('parent-only fixture jar')

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-liteloader-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

interface FixtureHost {
  fetchImpl: typeof fetch
  calls: string[]
  route(url: string, body: Buffer | string, status?: number): void
  remove(url: string): void
}

function fixtureHost(): FixtureHost {
  const routes = new Map<string, { status: number; body: Buffer }>()
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push(url)
    const route = routes.get(url)
    if (!route) return new Response('not found', { status: 404 })
    return new Response(new Uint8Array(route.body), { status: route.status })
  }) as typeof fetch
  return {
    fetchImpl,
    calls,
    route(url, body, status = 200) {
      routes.set(url, {
        status,
        body: typeof body === 'string' ? Buffer.from(body) : body
      })
    },
    remove(url) {
      routes.delete(url)
    }
  }
}

function sha1Hex(bytes: Buffer): string {
  return createHash('sha1').update(bytes).digest('hex')
}

function latestMetadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tweakClass: TWEAK_CLASS,
    libraries: [
      { name: 'net.minecraft:launchwrapper:1.12' },
      { name: 'org.ow2.asm:asm-all:5.0.3' }
    ],
    stream: 'RELEASE',
    file: 'liteloader-1.10.2.jar',
    version: '1.10.2',
    md5: '8a7c21f32d77ee08b393dd3921ced8eb',
    timestamp: '1479473570',
    ...overrides
  }
}

function versionsDocument(
  latest: Record<string, unknown> = latestMetadata()
): Record<string, unknown> {
  return {
    meta: {
      description: 'LiteLoader fixture',
      authors: 'Mumfrey',
      updated: '2017-11-29T16:31:41+00:00'
    },
    versions: {
      '1.10.2': {
        repo: {
          stream: 'RELEASE',
          type: 'm2',
          url: 'http://dl.liteloader.com/repo/',
          classifier: ''
        },
        artefacts: { 'com.mumfrey:liteloader': { latest } },
        dev: {}
      },
      '1.12.2': {
        repo: {
          stream: 'SNAPSHOT',
          type: 'm2',
          url: 'http://dl.liteloader.com/repo/',
          classifier: ''
        },
        snapshots: {
          'com.mumfrey:liteloader': {
            latest: latestMetadata({
              version: '1.12.2-SNAPSHOT',
              file: 'liteloader-1.12.2-SNAPSHOT.jar'
            })
          }
        },
        dev: {}
      }
    }
  }
}

function routeStandardHost(
  host: FixtureHost,
  document: Record<string, unknown> = versionsDocument()
): void {
  host.route(LITELOADER_VERSIONS_URL, JSON.stringify(document))
  host.route(`${LITELOADER_JAR_URL}.sha1`, sha1Hex(LITELOADER_JAR))
  host.route(LITELOADER_JAR_URL, LITELOADER_JAR)
  host.route(`${LAUNCHWRAPPER_URL}.sha1`, sha1Hex(LAUNCHWRAPPER_JAR))
  host.route(LAUNCHWRAPPER_URL, LAUNCHWRAPPER_JAR)
  host.route(`${ASM_ALL_URL}.sha1`, sha1Hex(ASM_ALL_JAR))
  host.route(ASM_ALL_URL, ASM_ALL_JAR)
  host.route(`${PARENT_ONLY_URL}.sha1`, sha1Hex(PARENT_ONLY_JAR))
  host.route(PARENT_ONLY_URL, PARENT_ONLY_JAR)
}

function parentVersionJson(): Record<string, unknown> {
  return {
    id: '1.10.2',
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    minecraftArguments:
      '--username ${auth_player_name} --version ${version_name} --gameDir ${game_directory} --assetsDir ${assets_root} --assetIndex ${assets_index_name} --uuid ${auth_uuid} --accessToken ${auth_access_token} --userType ${user_type} --versionType ${version_type}',
    assets: '1.10',
    assetIndex: {
      id: '1.10',
      sha1: '0'.repeat(40),
      size: 1,
      totalSize: 1,
      url: 'https://piston-meta.mojang.com/fixture/asset-index.json'
    },
    libraries: [
      {
        name: 'net.minecraft:launchwrapper:1.12',
        downloads: {
          artifact: {
            path: 'net/minecraft/launchwrapper/1.12/launchwrapper-1.12.jar',
            url: LAUNCHWRAPPER_URL,
            sha1: sha1Hex(LAUNCHWRAPPER_JAR)
          }
        }
      },
      {
        name: 'fixture.coordinate:parent-only:1.0',
        downloads: {
          artifact: {
            path: 'fixture/coordinate/parent-only/1.0/parent-only-1.0.jar',
            url: PARENT_ONLY_URL,
            sha1: sha1Hex(PARENT_ONLY_JAR)
          }
        }
      }
    ]
  }
}

async function writeParentVersion(gameRoot: string): Promise<void> {
  const directory = join(gameRoot, 'versions', '1.10.2')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, '1.10.2.json'), JSON.stringify(parentVersionJson()), 'utf8')
}

function installContext(
  gameRoot: string,
  host: FixtureHost,
  overrides: Partial<LoaderInstallContext> = {}
): LoaderInstallContext {
  return {
    gameRoot,
    minecraftVersion: '1.10.2',
    loaderVersion: '1.10.2',
    strategy: 'official',
    mirrorBase: null,
    downloadRoot: join(gameRoot, 'downloads'),
    platform: currentPlatform(),
    fetchImpl: host.fetchImpl,
    downloadTimeoutMs: 2_000,
    ...overrides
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

function profilePath(gameRoot: string, versionId = PROFILE_ID): string {
  return join(gameRoot, 'versions', versionId, `${versionId}.json`)
}

describe('LiteLoaderAdapter', () => {
  it('installs 1.10.2 and writes a real inheritsFrom profile', async () => {
    await writeParentVersion(root)
    const host = fixtureHost()
    routeStandardHost(host)

    const result = await new LiteLoaderAdapter().install(installContext(root, host))

    expect(result.versionId).toBe(PROFILE_ID)
    expect(result.fileCount).toBe(5)
    expect([...result.sources].sort()).toEqual(['cache', 'official'])

    const profile = JSON.parse(await readFile(profilePath(root), 'utf8'))
    expect(profile).toEqual({
      id: PROFILE_ID,
      inheritsFrom: '1.10.2',
      type: 'release',
      mainClass: 'net.minecraft.launchwrapper.Launch',
      arguments: { game: ['--tweakClass', TWEAK_CLASS] },
      libraries: [
        {
          name: 'com.mumfrey:liteloader:1.10.2',
          downloads: {
            artifact: {
              path: 'com/mumfrey/liteloader/1.10.2/liteloader-1.10.2.jar',
              url: LITELOADER_JAR_URL,
              sha1: sha1Hex(LITELOADER_JAR)
            }
          }
        },
        {
          name: 'net.minecraft:launchwrapper:1.12',
          downloads: {
            artifact: {
              path: 'net/minecraft/launchwrapper/1.12/launchwrapper-1.12.jar',
              url: LAUNCHWRAPPER_URL,
              sha1: sha1Hex(LAUNCHWRAPPER_JAR)
            }
          }
        },
        {
          name: 'org.ow2.asm:asm-all:5.0.3',
          downloads: {
            artifact: {
              path: 'org/ow2/asm/asm-all/5.0.3/asm-all-5.0.3.jar',
              url: ASM_ALL_URL,
              sha1: sha1Hex(ASM_ALL_JAR)
            }
          }
        }
      ]
    })

    const librariesRoot = join(root, 'libraries')
    expect(
      await readFile(join(librariesRoot, 'com/mumfrey/liteloader/1.10.2/liteloader-1.10.2.jar'))
    ).toEqual(LITELOADER_JAR)
    expect(
      await readFile(join(librariesRoot, 'net/minecraft/launchwrapper/1.12/launchwrapper-1.12.jar'))
    ).toEqual(LAUNCHWRAPPER_JAR)
    expect(
      await readFile(join(librariesRoot, 'org/ow2/asm/asm-all/5.0.3/asm-all-5.0.3.jar'))
    ).toEqual(ASM_ALL_JAR)
    expect(
      await readFile(join(librariesRoot, 'fixture/coordinate/parent-only/1.0/parent-only-1.0.jar'))
    ).toEqual(PARENT_ONLY_JAR)

    const resolved = await Version.parse(root, PROFILE_ID, toXmclPlatform(currentPlatform()))
    expect(resolved.inheritances).toEqual([PROFILE_ID, '1.10.2'])
    expect(resolved.mainClass).toBe('net.minecraft.launchwrapper.Launch')
    expect(resolved.libraries.map((library) => library.name)).toEqual(
      expect.arrayContaining([
        'com.mumfrey:liteloader:1.10.2',
        'net.minecraft:launchwrapper:1.12',
        'org.ow2.asm:asm-all:5.0.3',
        'fixture.coordinate:parent-only:1.0'
      ])
    )
    const gameArguments = resolved.arguments.game.map((argument) =>
      typeof argument === 'string' ? argument : JSON.stringify(argument)
    )
    expect(gameArguments).toContain('--tweakClass')
    expect(gameArguments).toContain(TWEAK_CLASS)

    expect(host.calls).toContain(`${ASM_ALL_MOJANG_URL}.sha1`)
  })

  it('refuses 1.12.2 because its metadata only has snapshots', async () => {
    const host = fixtureHost()
    routeStandardHost(host)

    const error = await captureError(
      new LiteLoaderAdapter().install(
        installContext(root, host, { minecraftVersion: '1.12.2', loaderVersion: '1.12.2' })
      )
    )

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({
      reason: 'metadata-missing',
      minecraftVersion: '1.12.2'
    })
    expect(host.calls).toEqual([LITELOADER_VERSIONS_URL])
    expect(existsSync(profilePath(root, 'liteloader-1.12.2-1.12.2'))).toBe(false)
  })

  it('rejects a requested loader version that is not the official latest', async () => {
    const host = fixtureHost()
    routeStandardHost(host)

    const error = await captureError(
      new LiteLoaderAdapter().install(installContext(root, host, { loaderVersion: '1.10.1' }))
    )

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({
      reason: 'version-mismatch',
      requested: '1.10.1',
      latest: '1.10.2'
    })
    expect(host.calls).toEqual([LITELOADER_VERSIONS_URL])
    expect(existsSync(profilePath(root))).toBe(false)
  })

  it('stops before downloading when an upstream checksum cannot be verified', async () => {
    const host = fixtureHost()
    routeStandardHost(host)
    host.remove(`${ASM_ALL_URL}.sha1`)

    const error = await captureError(new LiteLoaderAdapter().install(installContext(root, host)))

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({
      reason: 'checksum-unavailable',
      artifact: 'org.ow2.asm:asm-all:5.0.3'
    })
    expect(host.calls.some((url) => url.endsWith('.jar'))).toBe(false)
    expect(existsSync(profilePath(root))).toBe(false)
  })

  it('rejects a payload that does not match the upstream checksum', async () => {
    await writeParentVersion(root)
    const host = fixtureHost()
    routeStandardHost(host)
    host.route(LITELOADER_JAR_URL, Buffer.from('tampered liteloader jar'))

    const error = await captureError(new LiteLoaderAdapter().install(installContext(root, host)))

    expect(error.code).toBe('DOWNLOAD_HASH_MISMATCH')
    expect(existsSync(profilePath(root))).toBe(false)
  })

  it('cancels before requesting metadata when the signal is already aborted', async () => {
    const host = fixtureHost()
    routeStandardHost(host)
    const controller = new AbortController()
    controller.abort()

    const error = await captureError(
      new LiteLoaderAdapter().install(installContext(root, host, { signal: controller.signal }))
    )

    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    expect(host.calls).toEqual([])
  })

  it('reuses verified files on a repeated install without refetching jars', async () => {
    await writeParentVersion(root)
    const host = fixtureHost()
    routeStandardHost(host)
    const adapter = new LiteLoaderAdapter()
    const context = installContext(root, host)

    const first = await adapter.install(context)
    host.calls.length = 0
    const second = await adapter.install(context)

    expect(second.versionId).toBe(first.versionId)
    expect(host.calls.some((url) => url.endsWith('.jar'))).toBe(false)
    expect(JSON.parse(await readFile(profilePath(root), 'utf8')).inheritsFrom).toBe('1.10.2')
  })

  it('rejects metadata without a usable tweakClass', async () => {
    const host = fixtureHost()
    routeStandardHost(host, versionsDocument(latestMetadata({ tweakClass: 42 })))

    const error = await captureError(new LiteLoaderAdapter().install(installContext(root, host)))

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({ reason: 'metadata-invalid' })
    expect(existsSync(profilePath(root))).toBe(false)
  })
})
