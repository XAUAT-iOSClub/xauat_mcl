import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  AuthlibInjectorService,
  compareInjectorVersions,
  parseInjectorMetadata
} from '../src/core/auth/injector'
import type { AuthlibInjectorConfig } from '../src/shared/config'
import type { BusinessError } from '../src/shared/errors'

const ARTIFACT = Buffer.from('authlib-injector-test-artifact-v1.2.8')
const ARTIFACT_SHA256 = createHash('sha256').update(ARTIFACT).digest('hex')
const ARTIFACT_URL = 'https://authlib-injector.test/artifact/56/authlib-injector-1.2.8.jar'
const METADATA_URL = 'https://authlib-injector.test/artifact/latest.json'
const ENDPOINT = 'https://skin.test/api/yggdrasil'
const METADATA_SHA256 = 'b'.repeat(64)

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-injector-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function injectorConfig(overrides: Partial<AuthlibInjectorConfig> = {}): AuthlibInjectorConfig {
  return {
    version: '1.2.8',
    buildNumber: 56,
    url: ARTIFACT_URL,
    sha256: ARTIFACT_SHA256,
    metadataUrl: METADATA_URL,
    mirrorUrls: [],
    ...overrides
  }
}

type FetchHandler = (url: string) => Response | Promise<Response>

function fakeFetch(handler: FetchHandler): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = []
  const fetchImpl = (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push(url)
    return handler(url)
  }) as typeof fetch
  return { fetchImpl, calls }
}

function artifactResponse(bytes: Buffer = ARTIFACT): Response {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-length': String(bytes.length) }
  })
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function createService(options: {
  fetchImpl?: typeof fetch
  config?: AuthlibInjectorConfig
  signal?: AbortSignal
}): AuthlibInjectorService {
  return new AuthlibInjectorService({
    agentsDir: join(root, 'agents'),
    downloadsDir: join(root, 'downloads'),
    config: options.config ?? injectorConfig(),
    strategy: 'official',
    server: ENDPOINT,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    metadataTimeoutMs: 1000,
    downloadTimeoutMs: 5000
  })
}

function jarPath(version = '1.2.8'): string {
  return join(root, 'agents', `authlib-injector-${version}.jar`)
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('AuthlibInjectorService status and download', () => {
  it('reports not-configured when the fixed artifact is absent', async () => {
    const service = createService({
      config: injectorConfig({ version: null, buildNumber: null, url: null, sha256: null })
    })
    await expect(service.status()).resolves.toEqual({ state: 'not-configured' })
  })

  it('downloads the pinned artifact, verifies it and reuses the local copy', async () => {
    const { fetchImpl, calls } = fakeFetch(() => artifactResponse())
    const service = createService({ fetchImpl })

    const first = await service.resolve()
    expect(first).toMatchObject({
      jar: jarPath(),
      server: ENDPOINT,
      version: '1.2.8',
      sha256: ARTIFACT_SHA256,
      source: 'official'
    })
    expect(await readFile(first.jar)).toEqual(ARTIFACT)
    expect(calls).toEqual([ARTIFACT_URL])

    const second = await service.resolve()
    expect(second.source).toBe('cache')
    expect(calls).toHaveLength(1)
    await expect(service.status()).resolves.toMatchObject({
      state: 'ready',
      installedVersion: '1.2.8',
      installedSha256: ARTIFACT_SHA256,
      source: 'cache'
    })
  })

  it('replaces a corrupted cached file after verifying the new download', async () => {
    await mkdir(join(root, 'agents'), { recursive: true })
    await writeFile(jarPath(), 'corrupted', 'utf8')
    const { fetchImpl } = fakeFetch(() => artifactResponse())
    const service = createService({ fetchImpl })

    await expect(service.status()).resolves.toMatchObject({ state: 'error' })
    const resolved = await service.resolve()
    expect(resolved.source).toBe('official')
    expect(await readFile(jarPath())).toEqual(ARTIFACT)
    await expect(service.status()).resolves.toMatchObject({ state: 'ready' })
  })

  it('rejects a download whose hash does not match the pinned value', async () => {
    const { fetchImpl } = fakeFetch(() => artifactResponse(Buffer.from('tampered')))
    const service = createService({ fetchImpl })

    const error = await captureError(service.resolve())
    expect(error.code).toBe('AUTHLIB_INTEGRITY_FAILED')
    const status = await service.status()
    expect(status.state).toBe('error')
    expect(status.error?.code).toBe('AUTHLIB_INTEGRITY_FAILED')
    expect(status.installedSha256).toBeUndefined()
  })

  it('reports a network failure without claiming the component is ready', async () => {
    const { fetchImpl } = fakeFetch(() => {
      throw new TypeError('network down')
    })
    const service = createService({ fetchImpl })

    const error = await captureError(service.resolve())
    expect(error.code).toBe('AUTHLIB_UNAVAILABLE')
    const status = await service.status()
    expect(status.state).toBe('error')
    expect(status.error?.code).toBe('AUTHLIB_UNAVAILABLE')
  })

  it('shares one download between concurrent resolves', async () => {
    let release: (response: Response) => void = () => undefined
    const gate = new Promise<Response>((resolve) => {
      release = resolve
    })
    const { fetchImpl, calls } = fakeFetch(() => gate)
    const service = createService({ fetchImpl })

    const first = service.resolve()
    const second = service.resolve()
    release(artifactResponse())
    const [a, b] = await Promise.all([first, second])
    expect(a.jar).toBe(b.jar)
    expect(calls).toHaveLength(1)
  })

  it('switches to a configured mirror when the download strategy changes', async () => {
    const mirrorUrl = 'https://mirror.test/authlib-injector-1.2.8.jar'
    const { fetchImpl, calls } = fakeFetch((url) =>
      url === mirrorUrl ? artifactResponse() : new Response('not found', { status: 404 })
    )
    const service = createService({
      fetchImpl,
      config: injectorConfig({ mirrorUrls: [mirrorUrl] })
    })

    const official = await captureError(service.resolve())
    expect(official.code).toBe('AUTHLIB_UNAVAILABLE')

    service.setStrategy('mirror')
    const resolved = await service.resolve()
    expect(resolved.source).toBe('mirror')
    expect(calls).toEqual([ARTIFACT_URL, mirrorUrl])
  })

  it('does not cache a cancellation as a component failure', async () => {
    const controller = new AbortController()
    controller.abort()
    const { fetchImpl } = fakeFetch(() => artifactResponse())
    const service = createService({ fetchImpl, signal: controller.signal })

    const error = await captureError(service.resolve())
    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    await expect(service.status()).resolves.toMatchObject({ state: 'missing' })
  })
})

describe('AuthlibInjectorService metadata', () => {
  it('reports only a genuinely newer version as updateAvailable', async () => {
    const metadata = {
      version: '1.3.0',
      build_number: 60,
      download_url: 'https://authlib-injector.test/artifact/60/authlib-injector-1.3.0.jar',
      checksums: { sha256: METADATA_SHA256 }
    }
    const { fetchImpl } = fakeFetch((url) => {
      expect(url).toBe(METADATA_URL)
      return jsonResponse(metadata)
    })
    const service = createService({ fetchImpl })

    const status = await service.checkMetadata()
    expect(status.updateAvailable).toMatchObject({
      version: '1.3.0',
      buildNumber: 60,
      sha256: METADATA_SHA256
    })
    expect(status.metadataIssue).toBeUndefined()
  })

  it('treats a same-version hash change as an integrity issue, not an update', async () => {
    const metadata = {
      version: '1.2.8',
      build_number: 56,
      download_url: ARTIFACT_URL,
      checksums: { sha256: METADATA_SHA256 }
    }
    const { fetchImpl } = fakeFetch(() => jsonResponse(metadata))
    const service = createService({ fetchImpl })

    const status = await service.checkMetadata()
    expect(status.updateAvailable).toBeUndefined()
    expect(status.metadataIssue?.code).toBe('AUTHLIB_INTEGRITY_FAILED')
    expect(status.metadataIssue?.context).toMatchObject({
      reason: 'metadata-same-version-hash'
    })
  })

  it('reports a same-version newer build as an update', async () => {
    const metadata = {
      version: '1.2.8',
      build_number: 57,
      download_url: 'https://authlib-injector.test/artifact/57/authlib-injector-1.2.8.jar',
      checksums: { sha256: METADATA_SHA256 }
    }
    const { fetchImpl } = fakeFetch(() => jsonResponse(metadata))
    const service = createService({ fetchImpl })

    const status = await service.checkMetadata()
    expect(status.updateAvailable).toMatchObject({
      version: '1.2.8',
      buildNumber: 57,
      sha256: METADATA_SHA256
    })
    expect(status.metadataIssue).toBeUndefined()
  })

  it('ignores a same-version older build even when its hash differs', async () => {
    const metadata = {
      version: '1.2.8',
      build_number: 55,
      download_url: 'https://authlib-injector.test/artifact/55/authlib-injector-1.2.8.jar',
      checksums: { sha256: METADATA_SHA256 }
    }
    const { fetchImpl } = fakeFetch(() => jsonResponse(metadata))
    const service = createService({ fetchImpl })

    const status = await service.checkMetadata()
    expect(status.updateAvailable).toBeUndefined()
    expect(status.metadataIssue).toBeUndefined()
  })

  it('does not offer an older metadata version as an update', async () => {
    const metadata = {
      version: '1.2.7',
      download_url: 'https://authlib-injector.test/artifact/55/authlib-injector-1.2.7.jar',
      checksums: { sha256: METADATA_SHA256 }
    }
    const { fetchImpl } = fakeFetch(() => jsonResponse(metadata))
    const service = createService({ fetchImpl })

    const status = await service.checkMetadata()
    expect(status.updateAvailable).toBeUndefined()
    expect(status.metadataIssue).toBeUndefined()
  })

  it('keeps a valid cached build usable when metadata is unavailable', async () => {
    await mkdir(join(root, 'agents'), { recursive: true })
    await writeFile(jarPath(), ARTIFACT)
    const { fetchImpl } = fakeFetch(() => {
      throw new TypeError('metadata offline')
    })
    const service = createService({ fetchImpl })

    const error = await captureError(service.checkMetadata())
    expect(error.code).toBe('AUTHLIB_UNAVAILABLE')
    await expect(service.status()).resolves.toMatchObject({ state: 'ready' })
  })

  it('rejects metadata without a trusted HTTPS checksum', () => {
    expect(() =>
      parseInjectorMetadata({
        version: '1.3.0',
        download_url: 'http://authlib-injector.test/file.jar',
        checksums: { sha256: METADATA_SHA256 }
      })
    ).toThrowError(expect.objectContaining({ code: 'AUTHLIB_UNAVAILABLE' }))
    expect(() =>
      parseInjectorMetadata({ version: '1.3.0', download_url: ARTIFACT_URL, checksums: {} })
    ).toThrowError(expect.objectContaining({ code: 'AUTHLIB_UNAVAILABLE' }))
  })
})

describe('AuthlibInjectorService prefetch', () => {
  it('returns size-limited server metadata as base64', async () => {
    const payload = { meta: { serverName: '测试服' }, skinDomains: ['skin.test'] }
    const { fetchImpl } = fakeFetch(() => jsonResponse(payload))
    const service = createService({ fetchImpl })

    const encoded = await service.prefetchMetadata()
    expect(JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))).toEqual(payload)
  })

  it('rejects prefetched content that is not JSON', async () => {
    const { fetchImpl } = fakeFetch(() => new Response('not-json', { status: 200 }))
    const service = createService({ fetchImpl })

    const error = await captureError(service.prefetchMetadata())
    expect(error.code).toBe('AUTHLIB_UNAVAILABLE')
    expect(error.context).toMatchObject({ reason: 'prefetch-json' })
  })
})

describe('compareInjectorVersions', () => {
  it('orders numeric and prerelease versions', () => {
    expect(compareInjectorVersions('1.2.8', '1.2.7')).toBe(1)
    expect(compareInjectorVersions('1.2.8', '1.2.8')).toBe(0)
    expect(compareInjectorVersions('1.2.8', '1.10.0')).toBe(-1)
    expect(compareInjectorVersions('1.3.0-beta.2', '1.3.0')).toBe(-1)
    expect(compareInjectorVersions('unexpected', '1.2.8')).toBeUndefined()
  })
})
