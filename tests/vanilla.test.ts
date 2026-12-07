import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  VERSION_MANIFEST_URL,
  fetchWithinDeadline,
  nativeClassifierKeys,
  provisionVanilla,
  type GamePlatform
} from '../src/core/game/vanilla'
import type { BusinessError } from '../src/shared/errors'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

function platform(name: GamePlatform['name'], arch: string): GamePlatform {
  return { name, version: 'test', arch, systemArch: arch }
}

function routedFetch(routes: Map<string, () => Response>): {
  fetchImpl: typeof fetch
  calls: string[]
} {
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push(url)
    const route = routes.get(url)
    if (!route) return new Response('missing fixture route', { status: 404 })
    return route()
  }) as typeof fetch
  return { fetchImpl, calls }
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('fetchWithinDeadline redirects', () => {
  it('rejects a redirect that downgrades HTTPS', async () => {
    const routes = new Map<string, () => Response>([
      [
        'https://meta.example/start',
        () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://insecure.example/metadata.json' }
          })
      ]
    ])
    const { fetchImpl, calls } = routedFetch(routes)

    const error = await captureError(
      fetchWithinDeadline(fetchImpl, 'https://meta.example/start', 2_000)
    )
    expect(error.code).toBe('DOWNLOAD_FAILED')
    expect(error.context).toMatchObject({ reason: 'insecure-redirect' })
    expect(calls).toEqual(['https://meta.example/start'])
  })

  it('follows a bounded HTTPS redirect chain and returns the body', async () => {
    const routes = new Map<string, () => Response>([
      [
        'https://meta.example/start',
        () =>
          new Response(null, {
            status: 301,
            headers: { location: 'https://meta.example/hop' }
          })
      ],
      [
        'https://meta.example/hop',
        () =>
          new Response(null, {
            status: 307,
            headers: { location: '/final.json' }
          })
      ],
      ['https://meta.example/final.json', () => jsonResponse({ ok: true })]
    ])
    const { fetchImpl, calls } = routedFetch(routes)

    const result = await fetchWithinDeadline(fetchImpl, 'https://meta.example/start', 2_000)
    expect(result).toMatchObject({ status: 200, ok: true, text: '{"ok":true}' })
    expect(calls).toEqual([
      'https://meta.example/start',
      'https://meta.example/hop',
      'https://meta.example/final.json'
    ])
  })

  it('stops after the redirect limit instead of following indefinitely', async () => {
    const routes = new Map<string, () => Response>()
    for (let hop = 0; hop < 8; hop += 1) {
      routes.set(
        `https://meta.example/hop-${hop}`,
        () =>
          new Response(null, {
            status: 302,
            headers: { location: `https://meta.example/hop-${hop + 1}` }
          })
      )
    }
    const { fetchImpl, calls } = routedFetch(routes)

    const result = await fetchWithinDeadline(fetchImpl, 'https://meta.example/hop-0', 2_000)
    expect(result).toMatchObject({ status: 302, ok: false })
    expect(calls).toHaveLength(6)
  })

  it('rejects non-HTTPS metadata URLs before any request', async () => {
    const { fetchImpl, calls } = routedFetch(new Map())
    const error = await captureError(fetchWithinDeadline(fetchImpl, 'http://meta.example/x', 1_000))
    expect(error.code).toBe('DOWNLOAD_FAILED')
    expect(error.context).toMatchObject({ reason: 'insecure-url' })
    expect(calls).toEqual([])
  })

  it('rejects an already-aborted signal before any request', async () => {
    const { fetchImpl, calls } = routedFetch(new Map())
    const error = await captureError(
      fetchWithinDeadline(fetchImpl, 'https://meta.example/start', 2_000, AbortSignal.abort())
    )
    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    expect(calls).toEqual([])
  })

  it('reports an invalid Location header as a business error', async () => {
    const routes = new Map<string, () => Response>([
      [
        'https://meta.example/start',
        () =>
          new Response(null, {
            status: 302,
            headers: { location: 'http://[' }
          })
      ]
    ])
    const { fetchImpl, calls } = routedFetch(routes)

    const error = await captureError(
      fetchWithinDeadline(fetchImpl, 'https://meta.example/start', 2_000)
    )
    expect(error.code).toBe('DOWNLOAD_FAILED')
    expect(error.context).toMatchObject({ reason: 'invalid-redirect', status: 302 })
    expect(calls).toEqual(['https://meta.example/start'])
  })

  it('cancels the body of a non-OK response', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true
      }
    })
    const routes = new Map<string, () => Response>([
      ['https://meta.example/error', () => new Response(stream, { status: 500 })]
    ])
    const { fetchImpl } = routedFetch(routes)

    const result = await fetchWithinDeadline(fetchImpl, 'https://meta.example/error', 2_000)
    expect(result).toMatchObject({ status: 500, ok: false, text: '' })
    expect(cancelled).toBe(true)
  })
})

describe('fetchWithinDeadline size limits', () => {
  it('aborts a streaming body that exceeds maxBytes without a content length', async () => {
    let produced = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        produced += 64
        controller.enqueue(new Uint8Array(64).fill(0x61))
      }
    })
    const { fetchImpl } = routedFetch(
      new Map([['https://meta.example/large', () => new Response(stream, { status: 200 })]])
    )

    const error = await captureError(
      fetchWithinDeadline(fetchImpl, 'https://meta.example/large', 2_000, undefined, 100)
    )
    expect(error.code).toBe('DOWNLOAD_FAILED')
    expect(error.context).toMatchObject({ maxBytes: 100 })
    expect(produced).toBeLessThan(4 * 1024)
  })

  it('rejects a declared oversized body before reading it', async () => {
    const { fetchImpl } = routedFetch(
      new Map([
        [
          'https://meta.example/declared',
          () =>
            new Response('small', {
              status: 200,
              headers: { 'content-length': '1048576' }
            })
        ]
      ])
    )

    const error = await captureError(
      fetchWithinDeadline(fetchImpl, 'https://meta.example/declared', 2_000, undefined, 128)
    )
    expect(error.code).toBe('DOWNLOAD_FAILED')
    expect(error.context).toMatchObject({ maxBytes: 128 })
  })
})

describe('nativeClassifierKeys', () => {
  it('honors library.natives mappings for macOS and Windows architectures', () => {
    expect(nativeClassifierKeys(platform('osx', 'x64'), { osx: 'natives-osx' })).toEqual([
      'natives-osx'
    ])
    expect(
      nativeClassifierKeys(platform('osx', 'arm64'), { osx: 'natives-macos-${arch}' })
    ).toEqual(['natives-macos-arm64', 'natives-macos-64'])
    expect(
      nativeClassifierKeys(platform('windows', 'arm64'), {
        windows: 'natives-windows-${arch}'
      })
    ).toEqual(['natives-windows-arm64', 'natives-windows-64'])
    expect(
      nativeClassifierKeys(platform('windows', 'x86'), {
        windows: 'natives-windows-${arch}'
      })
    ).toEqual(['natives-windows-32'])
    expect(nativeClassifierKeys(platform('windows', 'x64'), { osx: 'natives-osx' })).toEqual([])
  })

  it('includes legacy natives-osx and architecture fallbacks when no mapping exists', () => {
    expect(nativeClassifierKeys(platform('osx', 'x64'))).toEqual([
      'natives-macos',
      'natives-macos-x64',
      'natives-osx'
    ])
    expect(nativeClassifierKeys(platform('osx', 'arm64'))).toEqual([
      'natives-macos-arm64',
      'natives-macos',
      'natives-macos-x64',
      'natives-osx'
    ])
    expect(nativeClassifierKeys(platform('windows', 'arm64'))).toEqual([
      'natives-windows-64',
      'natives-windows',
      'natives-windows-arm64'
    ])
  })
})

describe('provisionVanilla asset index safety', () => {
  async function provisionWithAssetIndex(assetIndexId: string): Promise<{
    error: BusinessError
    calls: string[]
  }> {
    const root = await mkdtemp(join(tmpdir(), 'xauatmcl-vanilla-'))
    tempRoots.push(root)
    const routes = new Map<string, () => Response>([
      [
        VERSION_MANIFEST_URL,
        () =>
          jsonResponse({
            versions: [
              {
                id: '1.20.1',
                type: 'release',
                url: 'https://meta.example/1.20.1.json'
              }
            ]
          })
      ],
      [
        'https://meta.example/1.20.1.json',
        () =>
          jsonResponse({
            id: '1.20.1',
            type: 'release',
            mainClass: 'net.minecraft.client.main.Main',
            libraries: [],
            downloads: {
              client: {
                url: 'https://meta.example/client.jar',
                sha1: 'a'.repeat(40),
                size: 1
              }
            },
            assetIndex: {
              id: assetIndexId,
              url: 'https://meta.example/assets.json',
              sha1: 'b'.repeat(40),
              size: 1
            }
          })
      ]
    ])
    const { fetchImpl, calls } = routedFetch(routes)
    const error = await captureError(
      provisionVanilla({
        gameRoot: root,
        minecraftVersion: '1.20.1',
        strategy: 'official',
        mirrorBase: null,
        fetchImpl
      })
    )
    return { error, calls }
  }

  it('rejects asset index ids that escape or are invalid Windows names before downloads', async () => {
    for (const assetIndex of ['../escape', 'a\\b', 'C:evil', 'CON']) {
      const { error, calls } = await provisionWithAssetIndex(assetIndex)
      expect(error.code).toBe('PACK_UNSUPPORTED')
      expect(error.context).toMatchObject({ assetIndex })
      expect(calls).toEqual([VERSION_MANIFEST_URL, 'https://meta.example/1.20.1.json'])
    }
  })
})

describe('provisionVanilla duplicate targets', () => {
  it('downloads a case-variant library target only once on Windows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'xauatmcl-vanilla-'))
    tempRoots.push(root)
    const clientBytes = Buffer.from('client')
    const libraryBytes = Buffer.from('library')
    const indexBytes = Buffer.from(JSON.stringify({ objects: {} }))
    const sha1 = (value: Buffer): string => createHash('sha1').update(value).digest('hex')
    const routes = new Map<string, () => Response>([
      [
        VERSION_MANIFEST_URL,
        () =>
          jsonResponse({
            versions: [{ id: '1.20.1', type: 'release', url: 'https://meta.example/1.20.1.json' }]
          })
      ],
      [
        'https://meta.example/1.20.1.json',
        () =>
          jsonResponse({
            id: '1.20.1',
            type: 'release',
            mainClass: 'net.minecraft.client.main.Main',
            libraries: [
              {
                name: 'com.example:Lib:1.0',
                downloads: {
                  artifact: {
                    path: 'com/example/Lib/1.0/Lib-1.0.jar',
                    url: 'https://meta.example/lib-upper.jar',
                    sha1: sha1(libraryBytes),
                    size: libraryBytes.length
                  }
                }
              },
              {
                name: 'com.example:lib:1.0',
                downloads: {
                  artifact: {
                    path: 'com/example/lib/1.0/lib-1.0.jar',
                    url: 'https://meta.example/lib-lower.jar',
                    sha1: sha1(libraryBytes),
                    size: libraryBytes.length
                  }
                }
              }
            ],
            downloads: {
              client: {
                url: 'https://meta.example/client.jar',
                sha1: sha1(clientBytes),
                size: clientBytes.length
              }
            },
            assetIndex: {
              id: '1.20',
              url: 'https://meta.example/assets.json',
              sha1: sha1(indexBytes),
              size: indexBytes.length
            }
          })
      ],
      ['https://meta.example/client.jar', () => new Response(clientBytes)],
      ['https://meta.example/lib-upper.jar', () => new Response(libraryBytes)],
      ['https://meta.example/lib-lower.jar', () => new Response(libraryBytes)],
      ['https://meta.example/assets.json', () => new Response(indexBytes)]
    ])
    const { fetchImpl, calls } = routedFetch(routes)

    await provisionVanilla({
      gameRoot: root,
      minecraftVersion: '1.20.1',
      strategy: 'official',
      mirrorBase: null,
      fetchImpl,
      platform: platform('windows', 'x64')
    })

    expect(calls).toContain('https://meta.example/lib-upper.jar')
    expect(calls).not.toContain('https://meta.example/lib-lower.jar')
  })
})
