import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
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
  downloadFiles,
  type DownloaderOptions,
  type DownloadRequest
} from '../src/core/download/downloader'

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

function serveBuffer(req: IncomingMessage, res: ServerResponse, data: Buffer): void {
  const rangeHeader = req.headers.range
  if (typeof rangeHeader === 'string') {
    const match = /^bytes=(\d+)-$/.exec(rangeHeader)
    if (match) {
      const start = Number(match[1])
      if (start >= data.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${data.length}` })
        res.end()
        return
      }
      const chunk = data.subarray(start)
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(chunk.length),
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${data.length - 1}/${data.length}`
      })
      res.end(chunk)
      return
    }
  }
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(data.length),
    'Accept-Ranges': 'bytes'
  })
  res.end(data)
}

function serveStatus(status: number): Handler {
  return (_req, res) => {
    res.writeHead(status, { 'Content-Length': '0' })
    res.end()
  }
}

function syntheticBytes(length: number, seed = 17): Buffer {
  const buffer = Buffer.alloc(length)
  let value = seed
  for (let index = 0; index < length; index += 1) {
    value = (value * 1103515245 + 12345) & 0x7fffffff
    buffer[index] = (value >>> 16) & 0xff
  }
  return buffer
}

function sha1(data: Buffer): string {
  return createHash('sha1').update(data).digest('hex')
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function sha512(data: Buffer): string {
  return createHash('sha512').update(data).digest('hex')
}

describe('downloadFiles', () => {
  let workDir: string
  let server: FixtureServer

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'xauatmc-downloader-'))
    server = createFixtureServer()
    await server.start()
  })

  afterEach(async () => {
    await server.stop()
    await rm(workDir, { recursive: true, force: true })
  })

  function makeRequest(overrides: Partial<DownloadRequest> = {}): DownloadRequest {
    const base: DownloadRequest = {
      id: 'artifact',
      destination: join(workDir, 'artifact.bin'),
      sources: { official: [server.urlFor('/official.bin')], mirror: [] }
    }
    return { ...base, ...overrides }
  }

  function makeOptions(overrides: Partial<DownloaderOptions> = {}): DownloaderOptions {
    return { strategy: 'official', ...overrides }
  }

  it('downloads a verified file, replaces stale bytes and reports the official source', async () => {
    const data = syntheticBytes(4096)
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))
    const destination = join(workDir, 'nested', 'artifact.bin')
    await mkdir(join(workDir, 'nested'), { recursive: true })
    await writeFile(destination, 'stale-bytes')

    const outcomes = await downloadFiles(
      [
        makeRequest({
          destination,
          expected: { size: data.length, sha256: sha256(data).toUpperCase() }
        })
      ],
      makeOptions()
    )

    expect(outcomes).toEqual([
      {
        id: 'artifact',
        source: 'official',
        url: server.urlFor('/official.bin'),
        bytes: data.length
      }
    ])
    expect((await readFile(destination)).equals(data)).toBe(true)
    expect(server.requests).toHaveLength(1)
  })

  it('accepts sha1 and sha512 expectations as strong hashes', async () => {
    const data = syntheticBytes(2048)
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))

    const viaSha1 = await downloadFiles(
      [makeRequest({ expected: { size: data.length, sha1: sha1(data) } })],
      makeOptions()
    )
    expect(viaSha1[0]?.source).toBe('official')
    expect((await readFile(join(workDir, 'artifact.bin'))).equals(data)).toBe(true)

    await rm(join(workDir, 'artifact.bin'), { force: true })
    const viaSha512 = await downloadFiles(
      [makeRequest({ expected: { size: data.length, sha512: sha512(data) } })],
      makeOptions()
    )
    expect(viaSha512[0]?.bytes).toBe(data.length)
  })

  it('rejects requests without a strong expected hash before any network access', async () => {
    await expect(
      downloadFiles([makeRequest({ expected: { size: 10 } })], makeOptions())
    ).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
      message: '下载任务缺少校验信息，已拒绝下载。'
    })
    await expect(downloadFiles([makeRequest({})], makeOptions())).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED'
    })
    expect(server.requests).toHaveLength(0)
  })

  it('reuses an existing verified destination without network access', async () => {
    const data = syntheticBytes(1024)
    const destination = join(workDir, 'artifact.bin')
    await writeFile(destination, data)

    const outcomes = await downloadFiles(
      [makeRequest({ destination, expected: { size: data.length, sha256: sha256(data) } })],
      makeOptions()
    )

    expect(outcomes).toEqual([{ id: 'artifact', source: 'cache', bytes: data.length }])
    expect(server.requests).toHaveLength(0)
  })

  it('materializes a verified cache entry without network access', async () => {
    const data = syntheticBytes(3072)
    const cacheRoot = join(workDir, 'cache')
    await mkdir(cacheRoot, { recursive: true })
    await writeFile(join(cacheRoot, 'artifact-key.bin'), data)
    const destination = join(workDir, 'materialized', 'artifact.bin')

    const outcomes = await downloadFiles(
      [
        makeRequest({
          destination,
          cache: { root: cacheRoot, key: 'artifact-key.bin' },
          expected: { size: data.length, sha256: sha256(data) }
        })
      ],
      makeOptions()
    )

    expect(outcomes[0]).toMatchObject({ source: 'cache', bytes: data.length })
    expect((await readFile(destination)).equals(data)).toBe(true)
    expect(server.requests).toHaveLength(0)
  })

  it('stores verified downloads in the cache and materializes the destination', async () => {
    const data = syntheticBytes(5000)
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))
    const cacheRoot = join(workDir, 'cache')
    const destination = join(workDir, 'out', 'artifact.bin')

    const outcomes = await downloadFiles(
      [
        makeRequest({
          destination,
          cache: { root: cacheRoot, key: 'artifact-key.bin' },
          expected: { size: data.length, sha256: sha256(data) }
        })
      ],
      makeOptions()
    )

    expect(outcomes[0]).toMatchObject({ source: 'official', bytes: data.length })
    expect((await readFile(join(cacheRoot, 'artifact-key.bin'))).equals(data)).toBe(true)
    expect((await readFile(destination)).equals(data)).toBe(true)
  })

  it('lets concurrent requests share a cache key without clobbering temp files', async () => {
    const data = syntheticBytes(64 * 1024)
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))
    const cacheRoot = join(workDir, 'cache')
    const expected = { size: data.length, sha256: sha256(data) }
    const first = join(workDir, 'one', 'artifact.bin')
    const second = join(workDir, 'two', 'artifact.bin')

    const [one, two] = await Promise.all([
      downloadFiles(
        [
          makeRequest({
            id: 'one',
            destination: first,
            cache: { root: cacheRoot, key: 'shared.bin' },
            expected
          })
        ],
        makeOptions()
      ),
      downloadFiles(
        [
          makeRequest({
            id: 'two',
            destination: second,
            cache: { root: cacheRoot, key: 'shared.bin' },
            expected
          })
        ],
        makeOptions()
      )
    ])

    expect(one[0]).toMatchObject({ id: 'one', bytes: data.length })
    expect(two[0]).toMatchObject({ id: 'two', bytes: data.length })
    expect((await readFile(join(cacheRoot, 'shared.bin'))).equals(data)).toBe(true)
    expect((await readFile(first)).equals(data)).toBe(true)
    expect((await readFile(second)).equals(data)).toBe(true)
    expect(await readdir(cacheRoot)).toEqual(['shared.bin'])
  })

  it('materializes two distinct cache entries to one destination without truncation', async () => {
    const firstData = syntheticBytes(4096, 3)
    const secondData = syntheticBytes(4096, 9)
    const firstRoot = join(workDir, 'cache-a')
    const secondRoot = join(workDir, 'cache-b')
    await mkdir(firstRoot, { recursive: true })
    await mkdir(secondRoot, { recursive: true })
    await writeFile(join(firstRoot, 'entry'), firstData)
    await writeFile(join(secondRoot, 'entry'), secondData)
    const destination = join(workDir, 'shared', 'artifact.bin')

    const [first, second] = await Promise.all([
      downloadFiles(
        [
          makeRequest({
            id: 'first',
            destination,
            cache: { root: firstRoot, key: 'entry' },
            expected: { size: firstData.length, sha256: sha256(firstData) }
          })
        ],
        makeOptions()
      ),
      downloadFiles(
        [
          makeRequest({
            id: 'second',
            destination,
            cache: { root: secondRoot, key: 'entry' },
            expected: { size: secondData.length, sha256: sha256(secondData) }
          })
        ],
        makeOptions()
      )
    ])

    expect(first[0]).toMatchObject({ id: 'first', source: 'cache' })
    expect(second[0]).toMatchObject({ id: 'second', source: 'cache' })
    const materialized = await readFile(destination)
    expect(materialized.equals(firstData) || materialized.equals(secondData)).toBe(true)
    const leftovers = (await readdir(join(workDir, 'shared'))).filter((name) =>
      name.includes('.materialize')
    )
    expect(leftovers).toEqual([])
  })

  it('rejects cache keys containing path separators', async () => {
    await expect(
      downloadFiles(
        [
          makeRequest({
            cache: { root: join(workDir, 'cache'), key: '../evil' },
            expected: { sha256: sha256(syntheticBytes(16)) }
          })
        ],
        makeOptions()
      )
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    expect(server.requests).toHaveLength(0)
  })

  it('prefers mirror URLs when strategy is auto', async () => {
    const data = syntheticBytes(2048)
    server.route('/mirror.bin', (req, res) => serveBuffer(req, res, data))
    server.route('/official.bin', serveStatus(500))

    const outcomes = await downloadFiles(
      [
        makeRequest({
          sources: {
            official: [server.urlFor('/official.bin')],
            mirror: [server.urlFor('/mirror.bin')]
          },
          expected: { size: data.length, sha256: sha256(data) }
        })
      ],
      makeOptions({ strategy: 'auto' })
    )

    expect(outcomes[0]).toMatchObject({
      source: 'mirror',
      url: server.urlFor('/mirror.bin')
    })
    expect(server.requests.map((request) => request.path)).toEqual(['/mirror.bin'])
  })

  it('retries a failing mirror then falls back to the official source', async () => {
    const data = syntheticBytes(2048)
    server.route('/mirror.bin', serveStatus(500))
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))

    const outcomes = await downloadFiles(
      [
        makeRequest({
          sources: {
            official: [server.urlFor('/official.bin')],
            mirror: [server.urlFor('/mirror.bin')]
          },
          expected: { size: data.length, sha256: sha256(data) }
        })
      ],
      makeOptions({ strategy: 'auto', attemptsPerUrl: 2 })
    )

    expect(outcomes[0]).toMatchObject({ source: 'official', bytes: data.length })
    expect(server.requests.map((request) => request.path)).toEqual([
      '/mirror.bin',
      '/mirror.bin',
      '/official.bin'
    ])
  })

  it('uses only official URLs when strategy is official', async () => {
    const data = syntheticBytes(1024)
    server.route('/official.bin', serveStatus(404))
    server.route('/mirror.bin', (req, res) => serveBuffer(req, res, data))

    await expect(
      downloadFiles(
        [
          makeRequest({
            sources: {
              official: [server.urlFor('/official.bin')],
              mirror: [server.urlFor('/mirror.bin')]
            },
            expected: { size: data.length, sha256: sha256(data) }
          })
        ],
        makeOptions({ strategy: 'official' })
      )
    ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED', context: { status: 404 } })
    expect(server.requests.map((request) => request.path)).toEqual(['/official.bin'])
  })

  it('falls back to official when mirror strategy has no mirror URLs', async () => {
    const data = syntheticBytes(1024)
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))

    const outcomes = await downloadFiles(
      [makeRequest({ expected: { size: data.length, sha256: sha256(data) } })],
      makeOptions({ strategy: 'mirror' })
    )

    expect(outcomes[0]).toMatchObject({ source: 'official', bytes: data.length })
  })

  it('keeps downloading while data keeps arriving beyond the idle timeout budget', async () => {
    const data = syntheticBytes(6 * 1024)
    server.route('/official.bin', (_req, res) => {
      res.writeHead(200, { 'Content-Length': String(data.length) })
      let offset = 0
      const chunkSize = 1024
      const timer = setInterval(() => {
        const chunk = data.subarray(offset, offset + chunkSize)
        offset += chunk.length
        res.write(chunk)
        if (offset >= data.length) {
          clearInterval(timer)
          res.end()
        }
      }, 40)
    })

    const outcomes = await downloadFiles(
      [makeRequest({ expected: { size: data.length, sha256: sha256(data) } })],
      makeOptions({ timeoutMs: 100, attemptsPerUrl: 1 })
    )

    expect(outcomes[0]).toMatchObject({ source: 'official', bytes: data.length })
  })

  it('reports IO_ERROR when the destination cannot be written', async () => {
    const data = syntheticBytes(512)
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))
    const blocked = join(workDir, 'blocked-parent')
    await writeFile(blocked, 'not-a-directory', 'utf8')

    await expect(
      downloadFiles(
        [
          makeRequest({
            destination: join(blocked, 'artifact.bin'),
            expected: { size: data.length, sha256: sha256(data) }
          })
        ],
        makeOptions({ attemptsPerUrl: 1 })
      )
    ).rejects.toMatchObject({ code: 'IO_ERROR', stage: 'download', context: { reason: 'EEXIST' } })
  })

  it('throws SOURCE_UNAVAILABLE when no candidates remain', async () => {
    await expect(
      downloadFiles(
        [
          makeRequest({
            sources: { official: [], mirror: [] },
            expected: { size: 16, sha256: sha256(syntheticBytes(16)) }
          })
        ],
        makeOptions({ strategy: 'official' })
      )
    ).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE', context: { file: 'artifact' } })
    expect(server.requests).toHaveLength(0)
  })

  it('retries retryable server errors until success', async () => {
    const data = syntheticBytes(2048)
    let calls = 0
    server.route('/official.bin', (req, res) => {
      calls += 1
      if (calls === 1) {
        serveStatus(500)(req, res)
        return
      }
      serveBuffer(req, res, data)
    })

    const outcomes = await downloadFiles(
      [makeRequest({ expected: { size: data.length, sha256: sha256(data) } })],
      makeOptions({ attemptsPerUrl: 2 })
    )

    expect(outcomes[0]).toMatchObject({ source: 'official', bytes: data.length })
    expect(server.requests).toHaveLength(2)
  })

  it('stops after attemptsPerUrl failures', async () => {
    server.route('/official.bin', serveStatus(500))
    const destination = join(workDir, 'artifact.bin')

    await expect(
      downloadFiles(
        [makeRequest({ destination, expected: { size: 16, sha256: sha256(syntheticBytes(16)) } })],
        makeOptions({ attemptsPerUrl: 3 })
      )
    ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED', context: { status: 500 } })

    expect(server.requests).toHaveLength(3)
    await expect(stat(destination)).rejects.toThrow()
  })

  it('times out a stalled stream and retries with a Range request', async () => {
    const data = syntheticBytes(4096)
    const destination = join(workDir, 'artifact.bin')
    let calls = 0
    server.route('/official.bin', (req, res) => {
      calls += 1
      if (calls === 1) {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(data.length),
          'Accept-Ranges': 'bytes'
        })
        res.write(data.subarray(0, 512))
        return
      }
      serveBuffer(req, res, data)
    })

    const outcomes = await downloadFiles(
      [makeRequest({ destination, expected: { size: data.length, sha256: sha256(data) } })],
      makeOptions({ timeoutMs: 100, attemptsPerUrl: 2 })
    )

    expect(outcomes[0]).toMatchObject({ source: 'official', bytes: data.length })
    expect(calls).toBe(2)
    expect(server.requests[1]?.headers.range).toBe('bytes=512-')
    expect((await readFile(destination)).equals(data)).toBe(true)
  })

  it('reports the timeout context when every attempt stalls', async () => {
    const data = syntheticBytes(1024)
    server.route('/official.bin', (_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(data.length)
      })
      res.write(data.subarray(0, 64))
    })

    await expect(
      downloadFiles(
        [makeRequest({ expected: { size: data.length, sha256: sha256(data) } })],
        makeOptions({ timeoutMs: 50, attemptsPerUrl: 1 })
      )
    ).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
      message: '下载超时，请检查网络或切换下载源。',
      context: { timeoutMs: 50 }
    })
    expect(server.requests).toHaveLength(1)
  })

  it('does not retry a 404 response', async () => {
    server.route('/official.bin', serveStatus(404))

    await expect(
      downloadFiles(
        [makeRequest({ expected: { size: 16, sha256: sha256(syntheticBytes(16)) } })],
        makeOptions({ attemptsPerUrl: 3 })
      )
    ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED', context: { status: 404 } })

    expect(server.requests).toHaveLength(1)
  })

  it('resumes a partial .part file with a Range request', async () => {
    const data = syntheticBytes(64 * 1024)
    const prefix = 24 * 1024
    const destination = join(workDir, 'client.jar')
    await writeFile(`${destination}.part`, data.subarray(0, prefix))
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))

    const outcomes = await downloadFiles(
      [
        makeRequest({
          destination,
          expected: { size: data.length, sha256: sha256(data) }
        })
      ],
      makeOptions()
    )

    expect(outcomes[0]?.bytes).toBe(data.length)
    expect(server.requests).toHaveLength(1)
    expect(server.requests[0]?.headers.range).toBe(`bytes=${prefix}-`)
    expect((await readFile(destination)).equals(data)).toBe(true)
    await expect(stat(`${destination}.part`)).rejects.toThrow()
  })

  it('overwrites .part when the server ignores Range', async () => {
    const data = syntheticBytes(32 * 1024)
    const prefix = 8 * 1024
    const destination = join(workDir, 'client.jar')
    await writeFile(`${destination}.part`, data.subarray(0, prefix))
    server.route('/official.bin', (_req, res) => {
      res.writeHead(200, { 'Content-Length': String(data.length) })
      res.end(data)
    })

    const outcomes = await downloadFiles(
      [makeRequest({ destination, expected: { size: data.length, sha256: sha256(data) } })],
      makeOptions()
    )

    expect(outcomes[0]?.bytes).toBe(data.length)
    expect(server.requests[0]?.headers.range).toBe(`bytes=${prefix}-`)
    expect((await readFile(destination)).equals(data)).toBe(true)
  })

  it('discards a .part that is larger than the expected size', async () => {
    const data = syntheticBytes(4096)
    const destination = join(workDir, 'artifact.bin')
    await writeFile(`${destination}.part`, syntheticBytes(9000, 3))
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))

    await downloadFiles(
      [makeRequest({ destination, expected: { size: data.length, sha256: sha256(data) } })],
      makeOptions()
    )

    expect(server.requests[0]?.headers.range).toBeUndefined()
    expect((await readFile(destination)).equals(data)).toBe(true)
  })

  it('rejects with DOWNLOAD_HASH_MISMATCH when content differs', async () => {
    const served = syntheticBytes(2048, 1)
    const expected = syntheticBytes(2048, 2)
    const destination = join(workDir, 'artifact.bin')
    server.route('/official.bin', (req, res) => serveBuffer(req, res, served))

    await expect(
      downloadFiles(
        [
          makeRequest({
            destination,
            expected: { size: served.length, sha256: sha256(expected) }
          })
        ],
        makeOptions()
      )
    ).rejects.toMatchObject({
      code: 'DOWNLOAD_HASH_MISMATCH',
      context: { file: 'artifact', expected: sha256(expected) }
    })

    expect(server.requests).toHaveLength(1)
    await expect(stat(destination)).rejects.toThrow()
  })

  it('falls back to the next source after a hash mismatch', async () => {
    const data = syntheticBytes(4096, 5)
    server.route('/official.bin', (req, res) => serveBuffer(req, res, syntheticBytes(4096, 6)))
    server.route('/official-2.bin', (req, res) => serveBuffer(req, res, data))

    const outcomes = await downloadFiles(
      [
        makeRequest({
          sources: {
            official: [server.urlFor('/official.bin'), server.urlFor('/official-2.bin')],
            mirror: []
          },
          expected: { size: data.length, sha256: sha256(data) }
        })
      ],
      makeOptions({ strategy: 'official' })
    )

    expect(outcomes[0]).toMatchObject({
      source: 'official',
      url: server.urlFor('/official-2.bin'),
      bytes: data.length
    })
    expect(server.requests.map((request) => request.path)).toEqual([
      '/official.bin',
      '/official-2.bin'
    ])
  })

  it('treats a missing destination as a cache miss without expected.size', async () => {
    const data = syntheticBytes(512)
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))

    const outcomes = await downloadFiles(
      [makeRequest({ expected: { sha256: sha256(data) } })],
      makeOptions()
    )

    expect(outcomes[0]).toMatchObject({ source: 'official', bytes: data.length })
  })

  it('rejects with DOWNLOAD_FAILED when the size differs', async () => {
    const data = syntheticBytes(2048)
    const destination = join(workDir, 'artifact.bin')
    server.route('/official.bin', (req, res) => serveBuffer(req, res, data))

    await expect(
      downloadFiles(
        [
          makeRequest({
            destination,
            expected: { size: data.length / 2, sha256: sha256(data) }
          })
        ],
        makeOptions({ attemptsPerUrl: 2 })
      )
    ).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
      context: { expectedSize: data.length / 2, actualSize: data.length }
    })

    expect(server.requests).toHaveLength(2)
    await expect(stat(destination)).rejects.toThrow()
  })

  it('cancels an in-flight download without a destination file', async () => {
    const data = syntheticBytes(256 * 1024)
    server.route('/official.bin', (_req, res) => {
      res.on('error', () => undefined)
      res.writeHead(200, { 'Content-Length': String(data.length) })
      res.write(data.subarray(0, 16 * 1024))
      const timer = setTimeout(() => {
        if (!res.destroyed) res.end(data.subarray(16 * 1024))
      }, 100)
      res.on('close', () => clearTimeout(timer))
    })
    const destination = join(workDir, 'artifact.bin')
    const controller = new AbortController()
    let cancelled = false

    await expect(
      downloadFiles(
        [makeRequest({ destination, expected: { size: data.length, sha256: sha256(data) } })],
        makeOptions({
          signal: controller.signal,
          progressIntervalMs: 0,
          onProgress: () => {
            if (!cancelled) {
              cancelled = true
              controller.abort()
            }
          }
        })
      )
    ).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELLED' })

    expect(cancelled).toBe(true)
    await expect(stat(destination)).rejects.toThrow()
  })

  it('rejects immediately when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      downloadFiles(
        [makeRequest({ expected: { sha256: sha256(syntheticBytes(16)) } })],
        makeOptions({ signal: controller.signal })
      )
    ).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELLED' })
    expect(server.requests).toHaveLength(0)
  })

  it('rechecks the destination after waiting in the shared download queue', async () => {
    const data = syntheticBytes(4096)
    const expected = { size: data.length, sha256: sha256(data) }
    const destination = join(workDir, 'shared.bin')
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const fetchImpl = (async () => {
      calls += 1
      await gate
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: { 'Content-Length': String(data.length) }
      })
    }) as typeof fetch

    const first = downloadFiles(
      [makeRequest({ id: 'first', destination, expected })],
      makeOptions({ fetchImpl })
    )
    const second = downloadFiles(
      [makeRequest({ id: 'second', destination, expected })],
      makeOptions({ fetchImpl })
    )
    for (let attempt = 0; attempt < 100 && calls === 0; attempt += 1) {
      await new Promise((resolveTick) => setTimeout(resolveTick, 5))
    }
    expect(calls).toBe(1)
    // Both requests share the same temporary path, so the second one is waiting
    // on the queue while the first fetch is still blocked on the gate.
    await new Promise((resolveTick) => setTimeout(resolveTick, 50))
    release()

    const [firstOutcomes, secondOutcomes] = await Promise.all([first, second])
    expect(calls).toBe(1)
    // Either caller may win the shared queue first; exactly one downloads, the other is served from cache.
    expect([firstOutcomes[0]?.source, secondOutcomes[0]?.source].sort()).toEqual([
      'cache',
      'official'
    ])
    expect(firstOutcomes[0]).toMatchObject({ id: 'first', bytes: data.length })
    expect(secondOutcomes[0]).toMatchObject({ id: 'second', bytes: data.length })
    expect((await readFile(destination)).equals(data)).toBe(true)
  })

  it('downloads multiple files concurrently up to the configured concurrency while preserving outcome order', async () => {
    const fileCount = 6
    const concurrency = 3
    let active = 0
    let maxActive = 0
    const payloads = Array.from({ length: fileCount }, (_, index) =>
      syntheticBytes(2048 + index * 256, index + 1)
    )
    for (let index = 0; index < fileCount; index += 1) {
      const data = payloads[index]!
      server.route(`/file-${index}.bin`, (req, res) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        setTimeout(() => {
          active -= 1
          serveBuffer(req, res, data)
        }, 40)
      })
    }

    const requests = payloads.map((data, index) =>
      makeRequest({
        id: `file-${index}`,
        destination: join(workDir, `file-${index}.bin`),
        sources: { official: [server.urlFor(`/file-${index}.bin`)], mirror: [] },
        expected: { size: data.length, sha256: sha256(data) }
      })
    )

    const outcomes = await downloadFiles(requests, makeOptions({ concurrency }))

    expect(maxActive).toBeGreaterThan(1)
    expect(maxActive).toBeLessThanOrEqual(concurrency)
    expect(outcomes.map((outcome) => outcome.id)).toEqual(requests.map((request) => request.id))
    for (let index = 0; index < fileCount; index += 1) {
      expect((await readFile(requests[index]!.destination)).equals(payloads[index]!)).toBe(true)
    }
  })

  it('aborts peer workers and surfaces the failing error when one file in a concurrent batch fails', async () => {
    const slowData = syntheticBytes(64 * 1024, 11)
    let slowAborted = false
    server.route('/slow.bin', (_req, res) => {
      res.on('error', () => undefined)
      res.writeHead(200, { 'Content-Length': String(slowData.length) })
      res.write(slowData.subarray(0, 1024))
      res.on('close', () => {
        if (!res.writableEnded) slowAborted = true
      })
    })
    server.route('/missing.bin', serveStatus(404))

    await expect(
      downloadFiles(
        [
          makeRequest({
            id: 'slow',
            destination: join(workDir, 'slow.bin'),
            sources: { official: [server.urlFor('/slow.bin')], mirror: [] },
            expected: { size: slowData.length, sha256: sha256(slowData) }
          }),
          makeRequest({
            id: 'missing',
            destination: join(workDir, 'missing.bin'),
            sources: { official: [server.urlFor('/missing.bin')], mirror: [] },
            expected: { size: 16, sha256: sha256(syntheticBytes(16)) }
          })
        ],
        makeOptions({ concurrency: 2, attemptsPerUrl: 1 })
      )
    ).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED', context: { file: 'missing', status: 404 } })

    expect(slowAborted).toBe(true)
    await expect(stat(join(workDir, 'slow.bin'))).rejects.toThrow()
  })

  it('reports download speed for streamed network transfers and omits it for cache-only runs', async () => {
    const data = syntheticBytes(24 * 1024, 21)
    server.route('/stream.bin', (_req, res) => {
      res.writeHead(200, { 'Content-Length': String(data.length) })
      let offset = 0
      const chunkSize = 4 * 1024
      const timer = setInterval(() => {
        const chunk = data.subarray(offset, offset + chunkSize)
        offset += chunk.length
        res.write(chunk)
        if (offset >= data.length) {
          clearInterval(timer)
          res.end()
        }
      }, 50)
    })

    const destination = join(workDir, 'stream.bin')
    const networkUpdates: number[] = []
    await downloadFiles(
      [
        makeRequest({
          id: 'stream',
          destination,
          sources: { official: [server.urlFor('/stream.bin')], mirror: [] },
          expected: { size: data.length, sha256: sha256(data) }
        })
      ],
      makeOptions({
        progressIntervalMs: 50,
        onProgress: (update) => {
          if (typeof update.bytesPerSecond === 'number') networkUpdates.push(update.bytesPerSecond)
        }
      })
    )
    expect(networkUpdates.some((speed) => speed > 0)).toBe(true)

    const cacheSpeeds: Array<number | undefined> = []
    await downloadFiles(
      [
        makeRequest({
          id: 'stream',
          destination,
          sources: { official: [server.urlFor('/stream.bin')], mirror: [] },
          expected: { size: data.length, sha256: sha256(data) }
        })
      ],
      makeOptions({
        onProgress: (update) => {
          cacheSpeeds.push(update.bytesPerSecond)
        }
      })
    )
    expect(cacheSpeeds.length).toBeGreaterThan(0)
    expect(cacheSpeeds.every((speed) => speed === undefined)).toBe(true)
  })
})
