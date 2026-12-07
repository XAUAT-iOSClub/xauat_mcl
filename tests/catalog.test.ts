import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BusinessError } from '../src/shared/errors'

const xmcl = vi.hoisted(() => ({
  forgeVersions: vi.fn()
}))

vi.mock('@xmcl/installer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xmcl/installer')>()
  return {
    ...actual,
    getForgeVersionList: xmcl.forgeVersions
  }
})

import { listGameVersions } from '../src/core/game/catalog'
import { compareLoaderVersions, listLoaderVersions } from '../src/core/loaders/catalog'
import { LITELOADER_VERSIONS_URL } from '../src/core/loaders/liteloader'

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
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

beforeEach(() => {
  xmcl.forgeVersions.mockReset()
})

describe('listGameVersions', () => {
  it('filters malformed and duplicate manifest entries while preserving order', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        latest: { release: '1.21.5', snapshot: '24w14a' },
        versions: [
          { id: '1.21.5', type: 'release' },
          { id: 'bad id', type: 'release' },
          { id: '24w14a', type: 'snapshot' },
          { id: '1.21.5', type: 'release' },
          { id: '1.20.1', type: '' },
          { id: 'future', type: 'old_beta' },
          { id: '..', type: 'release' },
          { id: '.', type: 'release' },
          { id: '../escape', type: 'release' },
          { id: 'CON', type: 'release' }
        ]
      })
    )
    await expect(listGameVersions({ mirrorBase: null, fetchImpl })).resolves.toEqual([
      { id: '1.21.5', type: 'release' },
      { id: '24w14a', type: 'snapshot' },
      { id: 'future', type: 'old_beta' }
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('fails when the manifest has no usable versions or cannot be parsed', async () => {
    const empty = vi.fn(async () => jsonResponse({ versions: [{ id: 'bad id', type: 'release' }] }))
    expect(
      (await captureError(listGameVersions({ mirrorBase: null, fetchImpl: empty }))).code
    ).toBe('DOWNLOAD_FAILED')

    const broken = vi.fn(async () => jsonResponse({ versions: 'nope' }))
    expect(
      (await captureError(listGameVersions({ mirrorBase: null, fetchImpl: broken }))).code
    ).toBe('DOWNLOAD_FAILED')
  })
})

describe('listLoaderVersions', () => {
  it('lists deduplicated Fabric versions from /v2/versions/*, preferring stable metadata', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === 'https://meta.fabricmc.net/v2/versions/game') {
        return jsonResponse([
          { version: '1.20.1', stable: true },
          { version: '1.21.5', stable: true }
        ])
      }
      if (url === 'https://meta.fabricmc.net/v2/versions/loader/1.20.1') {
        return jsonResponse([
          { loader: { version: '0.16.9', stable: false } },
          { loader: { version: '0.16.9', stable: true } },
          { loader: { version: '0.15.0', stable: true } },
          { loader: { version: 'bad id', stable: true } }
        ])
      }
      return new Response('not found', { status: 404 })
    })
    await expect(
      listLoaderVersions('fabric', { minecraftVersion: '1.20.1', fetchImpl })
    ).resolves.toEqual([
      { version: '0.16.9', gameVersion: '1.20.1', stable: true },
      { version: '0.15.0', gameVersion: '1.20.1', stable: true }
    ])
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('falls back to the configured mirror when official Fabric meta fails', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.startsWith('https://meta.fabricmc.net/')) {
        return new Response('upstream error', { status: 502 })
      }
      if (url === 'https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/game') {
        return jsonResponse([{ version: '1.21.5', stable: true }])
      }
      if (url === 'https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/loader/1.21.5') {
        return jsonResponse([{ loader: { version: '0.16.14', stable: true } }])
      }
      return new Response('not found', { status: 404 })
    })
    await expect(
      listLoaderVersions('fabric', {
        minecraftVersion: '1.21.5',
        mirrorBase: 'https://bmclapi2.bangbang93.com',
        fetchImpl
      })
    ).resolves.toEqual([{ version: '0.16.14', gameVersion: '1.21.5', stable: true }])
  })

  it('rejects an unsupported Fabric game version', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe('https://meta.fabricmc.net/v2/versions/game')
      return jsonResponse([{ version: '1.21.5', stable: true }])
    })
    const error = await captureError(
      listLoaderVersions('fabric', { minecraftVersion: '1.20.1', fetchImpl })
    )
    expect(error.code).toBe('LOADER_UNSUPPORTED')
    expect(error.context).toMatchObject({ reason: 'minecraft-unsupported' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('lists Quilt versions from the official /v3/versions/* catalog', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === 'https://meta.quiltmc.org/v3/versions/game') {
        return jsonResponse([{ version: '1.20.1', stable: true }])
      }
      if (url === 'https://meta.quiltmc.org/v3/versions/loader/1.20.1') {
        return jsonResponse([
          { loader: { version: '0.26.0-beta.1', stable: false } },
          { loader: { version: '0.26.0-beta.1', stable: true } }
        ])
      }
      return new Response('not found', { status: 404 })
    })
    await expect(
      listLoaderVersions('quilt', { minecraftVersion: '1.20.1', fetchImpl })
    ).resolves.toEqual([{ version: '0.26.0-beta.1', gameVersion: '1.20.1', stable: true }])
  })

  it('reads the LiteLoader latest artefact for a historical game version', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe(LITELOADER_VERSIONS_URL)
      return jsonResponse({
        versions: {
          '1.10.2': {
            artefacts: { 'com.mumfrey:liteloader': { latest: { version: '1.10.2' } } }
          }
        }
      })
    })
    await expect(
      listLoaderVersions('liteloader', { minecraftVersion: '1.10.2', fetchImpl })
    ).resolves.toEqual([{ version: '1.10.2', gameVersion: '1.10.2', stable: true }])

    const missing = await captureError(
      listLoaderVersions('liteloader', { minecraftVersion: '1.12.2', fetchImpl })
    )
    expect(missing.code).toBe('LOADER_UNSUPPORTED')
  })

  it('lists Forge versions from the XMCL catalog sorted newest first', async () => {
    xmcl.forgeVersions.mockResolvedValue({
      mcversion: '1.20.1',
      versions: [
        { version: '47.1.0', type: 'common' },
        { version: '47.2.0', type: 'recommended' },
        { version: '47.3.0', type: 'latest' },
        { version: '47.2.0', type: 'common' },
        { version: 'bad id', type: 'common' }
      ]
    })
    const versions = await listLoaderVersions('forge', { minecraftVersion: '1.20.1' })
    expect(versions.map((entry) => entry.version)).toEqual(['47.3.0', '47.2.0', '47.1.0'])
    expect(versions.find((entry) => entry.version === '47.2.0')?.stable).toBe(true)
    expect(versions.find((entry) => entry.version === '47.3.0')?.stable).toBe(false)
    expect(versions.find((entry) => entry.version === '47.1.0')?.stable).toBe(true)
    expect(xmcl.forgeVersions).toHaveBeenCalledWith(
      expect.objectContaining({ minecraft: '1.20.1' })
    )
  })

  it('lists NeoForge versions from official maven metadata for legacy and modern versions', async () => {
    const xmlFor = (versions: string[]): Response =>
      new Response(
        `<metadata><versioning><versions>${versions
          .map((version) => `<version>${version}</version>`)
          .join('')}</versions></versioning></metadata>`,
        { status: 200, headers: { 'content-type': 'application/xml' } }
      )

    const legacyFetch = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toContain('net/neoforged/forge/')
      return xmlFor(['1.20.1-47.1.99', '1.20.1-47.1.106', '20.4.1'])
    })
    await expect(
      listLoaderVersions('neoforge', { minecraftVersion: '1.20.1', fetchImpl: legacyFetch })
    ).resolves.toEqual([
      { version: '1.20.1-47.1.106', gameVersion: '1.20.1', stable: true },
      { version: '1.20.1-47.1.99', gameVersion: '1.20.1', stable: true }
    ])

    const modernFetch = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toContain('net/neoforged/neoforge/')
      return xmlFor(['20.4.237', '20.4.99', '21.1.268', '20.4.100-beta'])
    })
    const modern = await listLoaderVersions('neoforge', {
      minecraftVersion: '1.20.4',
      fetchImpl: modernFetch
    })
    expect(modern.map((entry) => entry.version)).toEqual(['20.4.237', '20.4.100-beta', '20.4.99'])
    expect(modern.find((entry) => entry.version === '20.4.100-beta')?.stable).toBe(false)

    const emptyFetch = vi.fn(async () => xmlFor(['21.1.268']))
    const missing = await captureError(
      listLoaderVersions('neoforge', { minecraftVersion: '1.20.4', fetchImpl: emptyFetch })
    )
    expect(missing.code).toBe('LOADER_UNSUPPORTED')
    expect(missing.context).toMatchObject({ reason: 'no-loader-version' })
  })

  it('aborts oversized NeoForge maven metadata without reading the full body', async () => {
    const chunkSize = 64 * 1024
    const maxBytes = 4 * 1024 * 1024
    const totalBytes = maxBytes + 2 * 1024 * 1024
    let produced = 0
    let cancelled = false
    const oversizedFetch = vi.fn(async () => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (produced >= totalBytes) {
            controller.close()
            return
          }
          const size = Math.min(chunkSize, totalBytes - produced)
          produced += size
          controller.enqueue(new Uint8Array(size).fill(0x20))
        },
        cancel() {
          cancelled = true
        }
      })
      return new Response(body, { status: 200 })
    })

    const error = await captureError(
      listLoaderVersions('neoforge', { minecraftVersion: '1.20.4', fetchImpl: oversizedFetch })
    )
    expect(error.code).toBe('DOWNLOAD_FAILED')
    expect(error.context).toMatchObject({
      loader: 'neoforge',
      reason: 'versions-metadata-too-large'
    })
    expect(produced).toBeLessThan(totalBytes)
    expect(produced).toBeLessThanOrEqual(maxBytes + 4 * chunkSize)
    expect(cancelled).toBe(true)
  })

  it('rejects malformed game versions before querying upstream', async () => {
    const fetchImpl = vi.fn()
    for (const minecraftVersion of ['../x', '..', '.']) {
      const error = await captureError(
        listLoaderVersions('fabric', { minecraftVersion, fetchImpl })
      )
      expect(error.code).toBe('INVALID_INPUT')
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})

describe('compareLoaderVersions', () => {
  it('orders numeric builds newest first without NaN for text tokens', () => {
    expect(compareLoaderVersions('21.1.268', '21.1.100')).toBeLessThan(0)
    expect(compareLoaderVersions('21.1.100', '21.1.268')).toBeGreaterThan(0)
    expect(compareLoaderVersions('1.0.0', '1.0.0')).toBe(0)
    expect(Number.isNaN(compareLoaderVersions('1.0.0-snapshot', '1.0.0'))).toBe(false)
  })

  it('orders a release above its prerelease and stays deterministic', () => {
    expect(compareLoaderVersions('21.1.0', '21.1.0-beta')).toBeLessThan(0)
    expect(compareLoaderVersions('21.1.0-beta', '21.1.0')).toBeGreaterThan(0)
    const sorted = ['21.1.0-beta', '21.1.100', '21.1.268', '21.1.0'].sort(compareLoaderVersions)
    expect(sorted).toEqual(['21.1.268', '21.1.100', '21.1.0', '21.1.0-beta'])
  })
})
