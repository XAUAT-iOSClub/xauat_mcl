import { createHash, randomUUID, type Hash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { copyFile, link, mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { DownloadStrategy } from '../../shared/dto'
import { businessError, errorFromUnknown, type BusinessError } from '../../shared/errors'

export type DownloadSourceId = 'official' | 'mirror' | 'cache'

export interface DownloadExpected {
  size?: number
  sha1?: string
  sha256?: string
  sha512?: string
}

export interface DownloadRequest {
  id: string
  destination: string
  sources: {
    official: string[]
    mirror: string[]
  }
  expected?: DownloadExpected
  cache?: {
    root: string
    key: string
  }
}

export interface DownloadProgressUpdate {
  id: string
  completedBytes: number
  totalBytes?: number
  filesDone: number
  filesTotal: number
  source?: DownloadSourceId
}

export interface DownloaderOptions {
  strategy: DownloadStrategy
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  timeoutMs?: number
  attemptsPerUrl?: number
  onProgress?: (update: DownloadProgressUpdate) => void
  progressIntervalMs?: number
}

export interface DownloadOutcome {
  id: string
  source: DownloadSourceId
  url?: string
  bytes: number
}

interface Hashes {
  sha1?: string
  sha256?: string
  sha512?: string
}

const HASH_KEYS = ['sha1', 'sha256', 'sha512'] as const

function hasStrongHash(expected: DownloadExpected | undefined): boolean {
  return Boolean(
    expected && HASH_KEYS.some((key) => typeof expected[key] === 'string' && expected[key])
  )
}

function orderedCandidates(
  request: DownloadRequest,
  strategy: DownloadStrategy
): Array<{ source: 'official' | 'mirror'; url: string }> {
  const official = request.sources.official.map((url) => ({ source: 'official' as const, url }))
  const mirror = request.sources.mirror.map((url) => ({ source: 'mirror' as const, url }))
  if (strategy === 'official') return official
  // Mirrors only rewrite supported Mojang URLs; artifacts without a mirror mapping keep their direct URL.
  if (strategy === 'mirror') return mirror.length > 0 ? mirror : official
  return [...mirror, ...official]
}

async function hashFile(filePath: string, expected: DownloadExpected): Promise<Hashes> {
  const wanted = HASH_KEYS.filter((key) => Boolean(expected[key]))
  const hashers: Partial<Record<(typeof HASH_KEYS)[number], Hash>> = {}
  for (const key of wanted) {
    hashers[key] = createHash(key)
  }
  for await (const chunk of createReadStream(filePath)) {
    for (const key of wanted) hashers[key]?.update(chunk as Buffer)
  }
  const result: Hashes = {}
  for (const key of wanted) {
    const value = hashers[key]?.digest('hex')
    if (value) result[key] = value
  }
  return result
}

async function matchesExpected(
  filePath: string,
  expected: DownloadExpected | undefined
): Promise<boolean> {
  if (!expected) return false
  if (expected.size !== undefined) {
    const info = await stat(filePath).catch(() => undefined)
    if (!info || info.size !== expected.size) return false
  }
  if (!hasStrongHash(expected)) return false
  try {
    const actual = await hashFile(filePath, expected)
    return HASH_KEYS.every((key) => {
      const wanted = expected[key]
      if (!wanted) return true
      return actual[key]?.toLowerCase() === wanted.toLowerCase()
    })
  } catch {
    return false
  }
}

async function fsyncFile(filePath: string): Promise<void> {
  const handle = await open(filePath, 'r+')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

function validateCacheKey(key: string): void {
  if (!/^[A-Za-z0-9._-]{1,160}$/.test(key)) {
    throw businessError('INVALID_INPUT', { context: { field: 'cache.key' } })
  }
}

const downloadQueues = new Map<string, Promise<void>>()

async function withDownloadQueue<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = downloadQueues.get(key) ?? Promise.resolve()
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate
  })
  downloadQueues.set(key, gate)
  await previous.catch(() => undefined)
  try {
    return await action()
  } finally {
    release()
    if (downloadQueues.get(key) === gate) downloadQueues.delete(key)
  }
}

async function materialize(cachePath: string, destination: string): Promise<void> {
  if (resolve(cachePath) === resolve(destination)) return
  await mkdir(dirname(destination), { recursive: true })
  const temporary = `${destination}.${process.pid}-${randomUUID()}.materialize`
  try {
    try {
      await link(cachePath, temporary)
    } catch {
      await copyFile(cachePath, temporary)
    }
    await fsyncFile(temporary)
    await rename(temporary, destination)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

interface AttemptResult {
  ok: boolean
  bytes?: number
  hashMismatch?: boolean
  retryable?: boolean
  error?: BusinessError
}

export async function downloadFiles(
  requests: readonly DownloadRequest[],
  options: DownloaderOptions
): Promise<DownloadOutcome[]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 30_000
  const attemptsPerUrl = options.attemptsPerUrl ?? 2
  const progressIntervalMs = options.progressIntervalMs ?? 150
  const outcomes: DownloadOutcome[] = []
  const totalBytes = requests.every((request) => typeof request.expected?.size === 'number')
    ? requests.reduce((sum, request) => sum + (request.expected?.size ?? 0), 0)
    : undefined
  let completedBytes = 0
  let filesDone = 0
  let lastProgressAt = 0

  const emitProgress = (
    id: string,
    currentBytes: number,
    source?: DownloadSourceId,
    force = false
  ): void => {
    if (!options.onProgress) return
    const now = Date.now()
    if (!force && now - lastProgressAt < progressIntervalMs) return
    lastProgressAt = now
    options.onProgress({
      id,
      completedBytes: completedBytes + currentBytes,
      ...(totalBytes !== undefined ? { totalBytes } : {}),
      filesDone,
      filesTotal: requests.length,
      ...(source ? { source } : {})
    })
  }

  for (const request of requests) {
    if (options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    if (!request.expected || !hasStrongHash(request.expected)) {
      throw businessError('DOWNLOAD_FAILED', {
        message: '下载任务缺少校验信息，已拒绝下载。',
        context: { file: request.id }
      })
    }
    const expected = request.expected

    if (request.cache) validateCacheKey(request.cache.key)

    if (await matchesExpected(request.destination, expected)) {
      outcomes.push({ id: request.id, source: 'cache', bytes: expected.size ?? 0 })
      completedBytes += expected.size ?? 0
      filesDone += 1
      emitProgress(request.id, 0, 'cache', true)
      continue
    }

    let cachePath: string | undefined
    if (request.cache) {
      cachePath = `${request.cache.root}/${request.cache.key}`
      if (await matchesExpected(cachePath, expected)) {
        await materialize(cachePath, request.destination)
        outcomes.push({ id: request.id, source: 'cache', bytes: expected.size ?? 0 })
        completedBytes += expected.size ?? 0
        filesDone += 1
        emitProgress(request.id, 0, 'cache', true)
        continue
      }
    }

    const candidates = orderedCandidates(request, options.strategy)
    if (candidates.length === 0) {
      throw businessError('SOURCE_UNAVAILABLE', {
        context: { file: request.id, strategy: options.strategy }
      })
    }

    // A stable part path preserves Range resume; the queue serializes tasks that
    // target the same destination or cache key so they never share partial data.
    const temporary = `${cachePath ?? request.destination}.part`
    await withDownloadQueue(resolve(temporary), async () => {
      if (options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
      // A queued request may have waited for another writer of the same
      // destination or cache entry; re-check before downloading again.
      if (await matchesExpected(request.destination, expected)) {
        outcomes.push({ id: request.id, source: 'cache', bytes: expected.size ?? 0 })
        completedBytes += expected.size ?? 0
        filesDone += 1
        emitProgress(request.id, 0, 'cache', true)
        return
      }
      if (cachePath && (await matchesExpected(cachePath, expected))) {
        await materialize(cachePath, request.destination)
        outcomes.push({ id: request.id, source: 'cache', bytes: expected.size ?? 0 })
        completedBytes += expected.size ?? 0
        filesDone += 1
        emitProgress(request.id, 0, 'cache', true)
        return
      }
      let sawHashMismatch = false
      let lastError: BusinessError | undefined
      let succeeded = false

      try {
        for (const candidate of candidates) {
          for (let attempt = 0; attempt < attemptsPerUrl && !succeeded; attempt += 1) {
            const result = await attemptDownload(request, candidate, {
              fetchImpl,
              timeoutMs,
              signal: options.signal,
              temporary,
              cachePath,
              expected,
              onProgress: (bytes) =>
                emitProgress(request.id, Math.min(bytes, expected.size ?? bytes), candidate.source)
            })
            if (result.ok) {
              succeeded = true
              outcomes.push({
                id: request.id,
                source: candidate.source,
                url: candidate.url,
                bytes: result.bytes ?? expected.size ?? 0
              })
              completedBytes += result.bytes ?? expected.size ?? 0
              filesDone += 1
              emitProgress(request.id, 0, candidate.source, true)
              break
            }
            if (options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
            if (result.hashMismatch) sawHashMismatch = true
            lastError = result.error
            if (result.error?.code === 'DOWNLOAD_CANCELLED') throw result.error
            if (result.retryable === false) break
          }
        }
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined)
      }

      if (!succeeded) {
        if (sawHashMismatch) {
          throw businessError('DOWNLOAD_HASH_MISMATCH', {
            context: {
              file: request.id,
              expected: expected.sha256 ?? expected.sha1 ?? expected.sha512 ?? ''
            }
          })
        }
        if (lastError) throw lastError
        throw businessError('DOWNLOAD_FAILED', { context: { file: request.id } })
      }
    })
  }

  return outcomes
}

interface AttemptContext {
  fetchImpl: typeof fetch
  timeoutMs: number
  signal?: AbortSignal
  temporary: string
  cachePath?: string
  expected: DownloadExpected
  onProgress: (bytes: number) => void
}

const FILESYSTEM_ERROR_CODES = new Set([
  'EACCES',
  'EPERM',
  'EEXIST',
  'ENOTDIR',
  'EISDIR',
  'ENOSPC',
  'EROFS',
  'EMFILE',
  'ENFILE',
  'EDQUOT',
  'EIO'
])

function filesystemErrorCode(error: unknown): string | undefined {
  const code = (error as NodeJS.ErrnoException)?.code
  return typeof code === 'string' && FILESYSTEM_ERROR_CODES.has(code) ? code : undefined
}

async function attemptDownload(
  request: DownloadRequest,
  candidate: { source: 'official' | 'mirror'; url: string },
  context: AttemptContext
): Promise<AttemptResult> {
  const temporary = context.temporary
  try {
    await mkdir(dirname(temporary), { recursive: true })
  } catch (error) {
    return {
      ok: false,
      retryable: false,
      error: businessError('IO_ERROR', {
        stage: 'download',
        context: { file: request.id, reason: filesystemErrorCode(error) ?? 'mkdir' }
      })
    }
  }
  let existing = 0
  try {
    existing = (await stat(temporary)).size
  } catch {
    // 没有可续传的部分文件。
  }
  const canResume =
    existing > 0 && context.expected.size !== undefined && existing < context.expected.size
  if (existing > 0 && !canResume) {
    await rm(temporary, { force: true })
    existing = 0
  }

  const controller = new AbortController()
  let timedOut = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  const armTimeout = (): void => {
    if (timeout) clearTimeout(timeout)
    timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, context.timeoutMs)
  }
  armTimeout()
  const onOuterAbort = (): void => controller.abort()
  context.signal?.addEventListener('abort', onOuterAbort, { once: true })

  try {
    const headers: Record<string, string> = {}
    if (canResume) headers.Range = `bytes=${existing}-`
    const response = await context.fetchImpl(candidate.url, {
      signal: controller.signal,
      headers,
      redirect: 'follow'
    })

    if (response.status === 404 || response.status === 410) {
      return {
        ok: false,
        retryable: false,
        error: businessError('DOWNLOAD_FAILED', {
          context: { file: request.id, status: response.status, source: candidate.source }
        })
      }
    }
    if (!response.ok && response.status !== 206) {
      return {
        ok: false,
        retryable: response.status >= 500 || response.status === 429,
        error: businessError('DOWNLOAD_FAILED', {
          context: { file: request.id, status: response.status, source: candidate.source }
        })
      }
    }
    if (!response.body) {
      return {
        ok: false,
        retryable: true,
        error: businessError('DOWNLOAD_FAILED', {
          context: { file: request.id, source: candidate.source }
        })
      }
    }

    const resuming = canResume && response.status === 206
    let written = resuming ? existing : 0
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        written += chunk.length
        armTimeout()
        context.onProgress(written)
        callback(null, chunk)
      }
    })
    const fileStream = createWriteStream(temporary, {
      flags: resuming ? 'a' : 'w',
      mode: 0o644
    })
    await pipeline(
      Readable.fromWeb(response.body as import('node:stream/web').ReadableStream),
      counter,
      fileStream
    )
    await fsyncFile(temporary)
    const bytes = (await stat(temporary)).size
    if (context.expected.size !== undefined && bytes !== context.expected.size) {
      return {
        ok: false,
        retryable: true,
        error: businessError('DOWNLOAD_FAILED', {
          context: {
            file: request.id,
            source: candidate.source,
            expectedSize: context.expected.size,
            actualSize: bytes
          }
        })
      }
    }
    const actual = await hashFile(temporary, context.expected)
    const mismatch = HASH_KEYS.some((key) => {
      const wanted = context.expected[key]
      return wanted ? actual[key]?.toLowerCase() !== wanted.toLowerCase() : false
    })
    if (mismatch) {
      await rm(temporary, { force: true })
      return {
        ok: false,
        hashMismatch: true,
        retryable: false,
        error: businessError('DOWNLOAD_HASH_MISMATCH', {
          context: { file: request.id, source: candidate.source }
        })
      }
    }
    if (context.cachePath) {
      await mkdir(dirname(context.cachePath), { recursive: true })
      // rename replaces the entry atomically, so parallel writers publishing
      // the same verified content never expose a missing or partial cache file.
      await rename(temporary, context.cachePath)
      await materialize(context.cachePath, request.destination)
    } else {
      await mkdir(dirname(request.destination), { recursive: true })
      // rename replaces an existing destination atomically, so a concurrent
      // download never observes a missing or partial target file.
      await rename(temporary, request.destination)
    }
    return { ok: true, bytes }
  } catch (error) {
    if (context.signal?.aborted) {
      return { ok: false, retryable: false, error: businessError('DOWNLOAD_CANCELLED') }
    }
    if (timedOut) {
      return {
        ok: false,
        retryable: true,
        error: businessError('DOWNLOAD_FAILED', {
          message: '下载超时，请检查网络或切换下载源。',
          context: { file: request.id, source: candidate.source, timeoutMs: context.timeoutMs }
        })
      }
    }
    const filesystemReason = filesystemErrorCode(error)
    if (filesystemReason) {
      return {
        ok: false,
        retryable: false,
        error: businessError('IO_ERROR', {
          stage: 'download',
          context: { file: request.id, reason: filesystemReason }
        })
      }
    }
    const mapped = errorFromUnknown(error, 'DOWNLOAD_FAILED')
    return {
      ok: false,
      retryable: true,
      error: mapped
    }
  } finally {
    clearTimeout(timeout)
    context.signal?.removeEventListener('abort', onOuterAbort)
  }
}
