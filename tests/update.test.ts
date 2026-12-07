import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  compareVersions,
  createHttpUpdateProvider,
  UpdateClient,
  type UpdateClientOptions
} from '../src/core/update/client'
import type { UpdateArtifact } from '../src/shared/dto'
import { unwrapBusinessError } from '../src/shared/errors'

interface RecordedRequest {
  path: string
  headers: IncomingHttpHeaders
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void

interface FixtureServer {
  requests: RecordedRequest[]
  urlFor: (path: string) => string
  route: (path: string, handler: Handler) => void
  start: () => Promise<void>
  stop: () => Promise<void>
}

function createFixtureServer(): FixtureServer {
  const routes = new Map<string, Handler>()
  const requests: RecordedRequest[] = []
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]
    requests.push({ path, headers: req.headers })
    const handler = routes.get(path)
    if (!handler) {
      res.writeHead(404, { 'Content-Length': '0' })
      res.end()
      return
    }
    handler(req, res)
  })
  let base = ''
  return {
    requests,
    urlFor: (path) => `${base}${path}`,
    route: (path, handler) => {
      routes.set(path, handler)
    },
    start: async () => {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => resolve())
      })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('fixture server did not bind')
      base = `http://127.0.0.1:${address.port}`
    },
    stop: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    }
  }
}

function serveBuffer(_req: IncomingMessage, res: ServerResponse, data: Buffer): void {
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(data.length)
  })
  res.end(data)
}

function syntheticBytes(length: number, seed = 23): Buffer {
  const buffer = Buffer.alloc(length)
  let value = seed
  for (let index = 0; index < length; index += 1) {
    value = (value * 1103515245 + 12345) & 0x7fffffff
    buffer[index] = (value >>> 16) & 0xff
  }
  return buffer
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function baseArtifact(overrides: Partial<UpdateArtifact> = {}): UpdateArtifact {
  return {
    version: '2.0.0',
    platform: 'win32',
    arch: 'x64',
    format: 'nsis',
    sha256: 'b'.repeat(64),
    url: 'http://127.0.0.1:9/launcher.exe',
    ...overrides
  }
}

function rawManifest(
  version: string,
  artifacts: unknown[],
  notes?: string
): Record<string, unknown> {
  return { version, ...(notes ? { notes } : {}), artifacts }
}

describe('compareVersions', () => {
  it('compares numeric segments and pads missing parts', () => {
    expect(compareVersions('1.2.0', '1.2')).toBe(0)
    expect(compareVersions('1.0.0.1', '1.0.0')).toBe(1)
    expect(compareVersions('1.0.0', '1.0.0.1')).toBe(-1)
  })

  it('treats a leading v as a prefix', () => {
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('v2.0.0', '1.9.9')).toBe(1)
  })

  it('orders multi-digit segments numerically', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1)
    expect(compareVersions('2.0.0', '10.0.0')).toBe(-1)
  })

  it('falls back for non-numeric versions', () => {
    expect(compareVersions('nightly', 'stable')).toBeLessThan(0)
    expect(compareVersions('1.0.0', 'beta')).toBe(1)
    expect(compareVersions('beta', '1.0.0')).toBe(-1)
    expect(compareVersions('nightly', 'nightly')).toBe(0)
  })
})

describe('createHttpUpdateProvider', () => {
  let server: FixtureServer

  beforeEach(async () => {
    server = createFixtureServer()
    await server.start()
  })

  afterEach(async () => {
    await server.stop()
  })

  it('queries the documented endpoint without an API key', async () => {
    server.route('/api/app/launcher/latest', (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(rawManifest('2.0.0', [])))
    })
    const provider = createHttpUpdateProvider({
      baseUrl: server.urlFor('/'),
      appId: 'launcher',
      timeoutMs: 1000
    })
    await expect(provider()).resolves.toMatchObject({ version: '2.0.0' })
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0].path).toBe('/api/app/launcher/latest')
    expect(server.requests[0].headers.authorization).toBeUndefined()
  })

  it('reports HTTP failures as UPDATE_UNAVAILABLE', async () => {
    const provider = createHttpUpdateProvider({
      baseUrl: server.urlFor('/'),
      appId: 'missing',
      timeoutMs: 1000
    })
    try {
      await provider()
      throw new Error('expected provider to reject')
    } catch (error) {
      expect(unwrapBusinessError(error)?.code).toBe('UPDATE_UNAVAILABLE')
      expect(unwrapBusinessError(error)?.context).toMatchObject({ status: 404 })
    }
  })
})

describe('UpdateClient', () => {
  let workDir: string
  let server: FixtureServer

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'xauatmc-update-'))
    server = createFixtureServer()
    await server.start()
  })

  afterEach(async () => {
    await server.stop()
    await rm(workDir, { recursive: true, force: true })
  })

  function makeClient(overrides: Partial<UpdateClientOptions> = {}): UpdateClient {
    return new UpdateClient({
      enabled: true,
      packaged: true,
      appId: 'com.xauat.mcl',
      channel: 'stable',
      currentVersion: '1.0.0',
      platform: 'win32',
      arch: 'x64',
      provider: async () => rawManifest('2.0.0', [baseArtifact()]),
      ...overrides
    })
  }

  it('reports disabled for development builds', async () => {
    const result = await makeClient({ packaged: false }).check()
    expect(result).toEqual({
      status: 'disabled',
      currentVersion: '1.0.0',
      reason: 'development-build'
    })
  })

  it('reports disabled when update checks are switched off', async () => {
    const result = await makeClient({ enabled: false }).check()
    expect(result).toEqual({
      status: 'disabled',
      currentVersion: '1.0.0',
      reason: 'not-configured'
    })
  })

  it('reports disabled when provider or appId is missing', async () => {
    await expect(makeClient({ provider: null }).check()).resolves.toMatchObject({
      status: 'disabled',
      reason: 'not-configured'
    })
    await expect(makeClient({ appId: null }).check()).resolves.toMatchObject({
      status: 'disabled',
      reason: 'not-configured'
    })
  })

  it('reports unavailable when the provider throws', async () => {
    const failing = makeClient({
      provider: async () => {
        throw new Error('boom')
      }
    })
    expect(await failing.check()).toMatchObject({ status: 'unavailable', reason: 'Error' })

    const crashing = makeClient({
      provider: async () => {
        throw 'offline'
      }
    })
    expect(await crashing.check()).toMatchObject({
      status: 'unavailable',
      reason: 'provider-error'
    })
  })

  const invalidManifests: Array<[string, unknown]> = [
    ['a non-object manifest', 'not-a-manifest'],
    ['a missing version', { artifacts: [baseArtifact()] }],
    ['an empty version', { version: '', artifacts: [baseArtifact()] }],
    ['an overlong version', { version: '1'.repeat(65), artifacts: [baseArtifact()] }],
    ['empty artifacts', { version: '2.0.0', artifacts: [] }],
    [
      'too many artifacts',
      {
        version: '2.0.0',
        artifacts: Array.from({ length: 33 }, (_, index) =>
          baseArtifact({ url: `http://127.0.0.1:9/${index}.exe` })
        )
      }
    ],
    ['an invalid sha256', { version: '2.0.0', artifacts: [baseArtifact({ sha256: 'abc' })] }],
    [
      'a non-http URL',
      { version: '2.0.0', artifacts: [baseArtifact({ url: 'ftp://127.0.0.1/launcher.exe' })] }
    ],
    ['an unparsable URL', { version: '2.0.0', artifacts: [baseArtifact({ url: 'not a url' })] }],
    [
      'an artifact missing a platform',
      { version: '2.0.0', artifacts: [{ ...baseArtifact(), platform: undefined }] }
    ],
    [
      'one invalid artifact among valid ones',
      {
        version: '2.0.0',
        artifacts: [
          baseArtifact(),
          baseArtifact({ platform: 'darwin', arch: 'arm64', sha256: 'xyz' })
        ]
      }
    ]
  ]

  it.each(invalidManifests)('reports unavailable for %s', async (_name, manifest) => {
    const result = await makeClient({ provider: async () => manifest }).check()
    expect(result).toMatchObject({ status: 'unavailable', reason: 'invalid-response' })
  })

  it('reports up-to-date when the manifest is not newer', async () => {
    const same = makeClient({
      provider: async () => rawManifest('1.0.0', [baseArtifact({ version: '1.0.0' })])
    })
    expect(await same.check()).toEqual({ status: 'up-to-date', currentVersion: '1.0.0' })

    const older = makeClient({
      currentVersion: '2.0.0',
      provider: async () => rawManifest('1.9.9', [baseArtifact({ version: '1.9.9' })])
    })
    expect(await older.check()).toEqual({ status: 'up-to-date', currentVersion: '2.0.0' })
  })

  it('normalizes a wrapped manifest and selects the matching artifact', async () => {
    const manifest = {
      data: {
        version: '2.1.0',
        notes: 'manifest notes',
        artifacts: [
          {
            version: '2.1.0',
            platform: 'Windows',
            arch: 'AMD64',
            format: 'nsis',
            sha256: 'A'.repeat(64),
            url: 'http://127.0.0.1:9/launcher-2.1.0.exe',
            notes: 'artifact notes',
            sizeBytes: 2048
          }
        ]
      }
    }
    const client = makeClient({ provider: async () => manifest })
    expect(await client.check()).toEqual({
      status: 'available',
      currentVersion: '1.0.0',
      artifact: {
        version: '2.1.0',
        platform: 'win32',
        arch: 'x64',
        format: 'nsis',
        sha256: 'a'.repeat(64),
        url: 'http://127.0.0.1:9/launcher-2.1.0.exe',
        notes: 'manifest notes',
        sizeBytes: 2048
      }
    })
  })

  it('normalizes darwin/arm64 aliases and unknown formats', async () => {
    const manifest = rawManifest('2.0.0', [
      {
        platform: 'macos',
        arch: 'aarch64',
        format: 'msi',
        sha256: 'C'.repeat(64),
        url: 'http://127.0.0.1:9/launcher-2.0.0.dmg'
      }
    ])
    const client = makeClient({ platform: 'darwin', arch: 'arm64', provider: async () => manifest })
    expect(await client.check()).toMatchObject({
      status: 'available',
      artifact: {
        version: '2.0.0',
        platform: 'darwin',
        arch: 'arm64',
        format: 'unknown',
        sha256: 'c'.repeat(64),
        url: 'http://127.0.0.1:9/launcher-2.0.0.dmg'
      }
    })
  })

  it('keeps the first artifact for duplicate platform/arch pairs', async () => {
    const manifest = rawManifest('2.0.0', [
      baseArtifact({ url: 'http://127.0.0.1:9/first.exe', format: 'nsis' }),
      baseArtifact({ url: 'http://127.0.0.1:9/second.zip', format: 'zip' })
    ])
    const result = await makeClient({ provider: async () => manifest }).check()
    expect(result).toMatchObject({
      status: 'available',
      artifact: { url: 'http://127.0.0.1:9/first.exe', format: 'nsis' }
    })
  })

  it('skips artifacts whose version differs from the manifest', async () => {
    const partlySkipped = makeClient({
      provider: async () =>
        rawManifest('2.0.0', [
          baseArtifact({ version: '1.9.0' }),
          baseArtifact({ version: '2.0.0', platform: 'darwin', arch: 'arm64' })
        ])
    })
    expect(await partlySkipped.check()).toMatchObject({
      status: 'unavailable',
      reason: 'no-matching-artifact'
    })

    const allSkipped = makeClient({
      provider: async () => rawManifest('2.0.0', [baseArtifact({ version: '1.9.0' })])
    })
    expect(await allSkipped.check()).toMatchObject({
      status: 'unavailable',
      reason: 'invalid-response'
    })
  })

  it('reports no-matching-artifact for other platforms', async () => {
    const client = makeClient({ platform: 'darwin', arch: 'arm64' })
    expect(await client.check()).toMatchObject({
      status: 'unavailable',
      reason: 'no-matching-artifact'
    })
  })

  it('keeps only valid sizeBytes values', async () => {
    const manifest = rawManifest('2.0.0', [
      baseArtifact({ platform: 'win32', arch: 'x64', sizeBytes: 2048 }),
      baseArtifact({ platform: 'darwin', arch: 'arm64', sizeBytes: -5 })
    ])
    const win = await makeClient({
      platform: 'win32',
      arch: 'x64',
      provider: async () => manifest
    }).check()
    expect(win.artifact?.sizeBytes).toBe(2048)

    const mac = await makeClient({
      platform: 'darwin',
      arch: 'arm64',
      provider: async () => manifest
    }).check()
    expect(mac.artifact?.sizeBytes).toBeUndefined()
  })

  it('downloads an artifact, verifies sha256 and names it by platform', async () => {
    const data = syntheticBytes(16 * 1024)
    server.route('/releases/2.0.0.dmg', (req, res) => serveBuffer(req, res, data))
    const directory = join(workDir, 'updates')
    const artifact = baseArtifact({
      platform: 'darwin',
      arch: 'arm64',
      format: 'dmg',
      sha256: sha256(data),
      sizeBytes: data.length,
      url: server.urlFor('/releases/2.0.0.dmg')
    })

    const result = await makeClient({ enabled: false, packaged: false }).download(artifact, {
      directory
    })

    expect(result.path).toBe(join(directory, 'update-2.0.0-darwin-arm64.dmg'))
    expect(result.bytes).toBe(data.length)
    const downloaded = await readFile(result.path)
    expect(downloaded.equals(data)).toBe(true)
    expect(sha256(downloaded)).toBe(artifact.sha256)
    expect(server.requests.map((request) => request.path)).toEqual(['/releases/2.0.0.dmg'])
  })

  it('uses a zip extension for zip artifacts', async () => {
    const data = syntheticBytes(4096)
    server.route('/launcher.zip', (req, res) => serveBuffer(req, res, data))
    const directory = join(workDir, 'updates')
    const artifact = baseArtifact({
      format: 'zip',
      sha256: sha256(data),
      sizeBytes: data.length,
      url: server.urlFor('/launcher.zip')
    })

    const result = await makeClient({ enabled: false, packaged: false }).download(artifact, {
      directory
    })

    expect(result.path).toBe(join(directory, 'update-2.0.0-win32-x64.zip'))
    expect((await readFile(result.path)).equals(data)).toBe(true)
  })

  it('rejects tampered content with DOWNLOAD_HASH_MISMATCH', async () => {
    const served = syntheticBytes(8192, 3)
    const expected = syntheticBytes(8192, 4)
    server.route('/bad.bin', (req, res) => serveBuffer(req, res, served))
    const directory = join(workDir, 'updates')
    const artifact = baseArtifact({
      sha256: sha256(expected),
      sizeBytes: expected.length,
      url: server.urlFor('/bad.bin')
    })

    await expect(
      makeClient({ enabled: false, packaged: false }).download(artifact, { directory })
    ).rejects.toMatchObject({ code: 'DOWNLOAD_HASH_MISMATCH' })

    await expect(stat(join(directory, 'update-2.0.0-win32-x64.exe'))).rejects.toThrow()
  })

  it('rejects invalid artifact metadata without network access', async () => {
    const client = makeClient({ enabled: false, packaged: false })
    const directory = join(workDir, 'updates')

    await expect(
      client.download(baseArtifact({ sha256: 'not-a-hash' }), { directory })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(
      client.download(null as unknown as UpdateArtifact, { directory })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })

    expect(server.requests).toHaveLength(0)
  })
})
