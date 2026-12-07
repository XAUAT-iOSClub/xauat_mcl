import { join } from 'node:path'
import { stat } from 'node:fs/promises'
import type { AuthlibInjectorStatus, DownloadStrategy } from '../../shared/dto'
import type { AuthlibInjectorConfig } from '../../shared/config'
import { businessError, errorFromUnknown, isBusinessError } from '../../shared/errors'
import type { DownloadProgressUpdate } from '../download/downloader'
import { downloadFiles } from '../download/downloader'
import { ensureDirectory } from '../fs/atomic'
import { hashFile } from '../fs/hash'
import { fetchWithinDeadline, MetadataTimeoutError } from '../game/vanilla'

const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const SERVED_FILE_PATTERN = /^authlib-injector-[A-Za-z0-9._+-]{1,40}\.jar$/
const METADATA_MAX_BYTES = 64 * 1024
const PREFETCH_MAX_BYTES = 256 * 1024

export interface AuthlibInjectorMetadata {
  version: string
  buildNumber?: number
  downloadUrl: string
  sha256: string
}

export interface InjectorResolution {
  jar: string
  server: string
  version: string
  sha256: string
  source: 'official' | 'mirror' | 'cache'
}

export interface AuthlibInjectorServiceOptions {
  agentsDir: string
  downloadsDir: string
  config: AuthlibInjectorConfig
  strategy: DownloadStrategy
  server: string
  fetchImpl?: typeof fetch
  metadataTimeoutMs?: number
  downloadTimeoutMs?: number
  signal?: AbortSignal
  log?: (event: string, fields?: Record<string, unknown>) => void
  onProgress?: (update: DownloadProgressUpdate) => void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type VersionRelation = 'newer' | 'same' | 'older' | 'unknown'

function parseVersionParts(version: string): { core: number[]; prerelease: string[] } | undefined {
  const match = /^[vV]?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/.exec(version.trim())
  if (!match) return undefined
  return {
    core: match[1].split('.').map(Number),
    prerelease: match[2] ? match[2].split('.') : []
  }
}

export function compareInjectorVersions(a: string, b: string): number | undefined {
  const left = parseVersionParts(a)
  const right = parseVersionParts(b)
  if (!left || !right) return undefined
  const length = Math.max(left.core.length, right.core.length)
  for (let index = 0; index < length; index += 1) {
    const difference = (left.core[index] ?? 0) - (right.core[index] ?? 0)
    if (difference !== 0) return difference > 0 ? 1 : -1
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0
  if (left.prerelease.length === 0) return 1
  if (right.prerelease.length === 0) return -1
  const prereleaseLength = Math.max(left.prerelease.length, right.prerelease.length)
  for (let index = 0; index < prereleaseLength; index += 1) {
    const leftPart = left.prerelease[index]
    const rightPart = right.prerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    if (leftPart === rightPart) continue
    const leftNumber = /^\d+$/.test(leftPart) ? Number(leftPart) : undefined
    const rightNumber = /^\d+$/.test(rightPart) ? Number(rightPart) : undefined
    if (leftNumber !== undefined && rightNumber !== undefined) {
      return leftNumber > rightNumber ? 1 : -1
    }
    return leftPart > rightPart ? 1 : -1
  }
  return 0
}

function metadataRelation(
  metadata: AuthlibInjectorMetadata,
  fixed: { version: string; buildNumber?: number }
): VersionRelation {
  const comparison = compareInjectorVersions(metadata.version, fixed.version)
  if (comparison === undefined) {
    if (metadata.version !== fixed.version) return 'unknown'
  } else if (comparison !== 0) {
    return comparison > 0 ? 'newer' : 'older'
  }
  if (metadata.buildNumber !== undefined && fixed.buildNumber !== undefined) {
    if (metadata.buildNumber > fixed.buildNumber) return 'newer'
    if (metadata.buildNumber < fixed.buildNumber) return 'older'
  }
  return 'same'
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

export function parseInjectorMetadata(value: unknown): AuthlibInjectorMetadata {
  if (!isRecord(value) || typeof value.version !== 'string' || value.version.length === 0) {
    throw businessError('AUTHLIB_UNAVAILABLE', {
      message: '认证组件元数据缺少有效版本信息。',
      context: { reason: 'metadata-version' }
    })
  }
  const downloadUrl = httpsUrl(value.download_url)
  const checksums = isRecord(value.checksums) ? value.checksums : undefined
  const sha256 = checksums?.sha256
  if (!downloadUrl || typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) {
    throw businessError('AUTHLIB_UNAVAILABLE', {
      message: '认证组件元数据缺少可信校验信息。',
      context: { reason: 'metadata-checksum' }
    })
  }
  return {
    version: value.version.slice(0, 40),
    ...(typeof value.build_number === 'number' && Number.isInteger(value.build_number)
      ? { buildNumber: value.build_number }
      : {}),
    downloadUrl,
    sha256: sha256.toLowerCase()
  }
}

function mapDownloadError(error: unknown): unknown {
  if (isBusinessError(error)) {
    if (error.code === 'DOWNLOAD_CANCELLED') return error
    if (error.code === 'DOWNLOAD_HASH_MISMATCH') {
      return businessError('AUTHLIB_INTEGRITY_FAILED', {
        message: '认证组件下载校验未通过，已拒绝使用。',
        context: { reason: 'hash-mismatch' }
      })
    }
    return businessError('AUTHLIB_UNAVAILABLE', {
      message: '认证组件获取失败，请检查网络或切换下载源后重试。',
      context: { reason: error.code, ...(error.context ?? {}) }
    })
  }
  return errorFromUnknown(error, 'AUTHLIB_UNAVAILABLE')
}

async function fileSha256(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path)
    if (!info.isFile()) return undefined
    return (await hashFile(path, 'sha256')).toLowerCase()
  } catch {
    return undefined
  }
}

export class AuthlibInjectorService {
  private lastMetadata?: AuthlibInjectorMetadata
  private lastError?: ReturnType<typeof businessError>
  private pending?: Promise<InjectorResolution>
  private strategy: DownloadStrategy

  constructor(private readonly options: AuthlibInjectorServiceOptions) {
    this.strategy = options.strategy
  }

  private get config(): AuthlibInjectorConfig {
    return this.options.config
  }

  setStrategy(strategy: DownloadStrategy): void {
    this.strategy = strategy
  }

  private log(event: string, fields?: Record<string, unknown>): void {
    this.options.log?.(event, fields)
  }

  private fixedVersion():
    { version: string; buildNumber?: number; url: string; sha256: string } | undefined {
    const { version, buildNumber, url, sha256 } = this.config
    if (!version || !url || !sha256 || !SHA256_PATTERN.test(sha256)) return undefined
    if (url !== httpsUrl(url)) return undefined
    if (!SERVED_FILE_PATTERN.test(`authlib-injector-${version}.jar`)) return undefined
    return {
      version,
      ...(typeof buildNumber === 'number' && Number.isInteger(buildNumber) && buildNumber > 0
        ? { buildNumber }
        : {}),
      url,
      sha256: sha256.toLowerCase()
    }
  }

  cachePath(version: string): string {
    return join(this.options.agentsDir, `authlib-injector-${version}.jar`)
  }

  async status(): Promise<AuthlibInjectorStatus> {
    const fixed = this.fixedVersion()
    if (!fixed) {
      return { state: 'not-configured' }
    }
    const jar = this.cachePath(fixed.version)
    const actual = await fileSha256(jar)
    const remote = this.lastMetadata
    const relation = remote ? metadataRelation(remote, fixed) : undefined
    const updateAvailable =
      remote && relation === 'newer'
        ? {
            version: remote.version,
            ...(remote.buildNumber !== undefined ? { buildNumber: remote.buildNumber } : {}),
            url: remote.downloadUrl,
            sha256: remote.sha256
          }
        : undefined
    const metadataIssue =
      remote && relation === 'same' && remote.sha256 !== fixed.sha256
        ? businessError('AUTHLIB_INTEGRITY_FAILED', {
            message: '远端元数据与固定版本的哈希不一致，已拒绝该元数据。',
            context: {
              reason: 'metadata-same-version-hash',
              version: remote.version,
              expectedSha256: fixed.sha256,
              actualSha256: remote.sha256
            }
          })
        : undefined
    if (remote) {
      this.log('authlib-injector.metadata.assessed', {
        relation: relation ?? 'unknown',
        version: remote.version,
        buildNumber: remote.buildNumber ?? -1,
        sameVersionHashMatches: relation === 'same' && remote.sha256 === fixed.sha256
      })
    }
    const base: Omit<AuthlibInjectorStatus, 'state'> = {
      configuredVersion: fixed.version,
      ...(updateAvailable ? { updateAvailable } : {}),
      ...(metadataIssue ? { metadataIssue } : {})
    }
    if (actual === fixed.sha256) {
      return {
        ...base,
        state: 'ready',
        installedVersion: fixed.version,
        installedSha256: actual,
        source: 'cache'
      }
    }
    if (actual === undefined) {
      if (this.lastError && this.lastError.code !== 'DOWNLOAD_CANCELLED') {
        return { ...base, state: 'error', error: this.lastError }
      }
      return { ...base, state: 'missing' }
    }
    return {
      ...base,
      state: 'error',
      installedSha256: actual,
      error: businessError('AUTHLIB_INTEGRITY_FAILED', {
        message: '本地认证组件校验失败，将在启动前重新获取。',
        context: { reason: 'local-hash-mismatch' }
      })
    }
  }

  /**
   * Resolves the fixed trusted build. An existing file is only reused after its
   * SHA-256 matches the pinned value; otherwise it is downloaded again through
   * the shared downloader with the configured source strategy.
   */
  async resolve(): Promise<InjectorResolution> {
    const fixed = this.fixedVersion()
    if (!fixed) {
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: '可信 authlib-injector 尚未配置，暂时无法连接社团服务器。',
        context: { reason: 'not-configured' }
      })
    }
    if (this.pending) return this.pending
    const task = this.resolveFixed(fixed)
      .then((resolution) => {
        this.lastError = undefined
        return resolution
      })
      .catch((error: unknown) => {
        if (isBusinessError(error) && error.code !== 'DOWNLOAD_CANCELLED') {
          this.lastError = error
        }
        throw error
      })
      .finally(() => {
        this.pending = undefined
      })
    this.pending = task
    return task
  }

  private async resolveFixed(fixed: {
    version: string
    url: string
    sha256: string
  }): Promise<InjectorResolution> {
    if (this.options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    const jar = this.cachePath(fixed.version)
    const existing = await fileSha256(jar)
    if (existing === fixed.sha256) {
      this.log('authlib-injector.reuse', { version: fixed.version, source: 'cache' })
      return {
        jar,
        server: this.options.server,
        version: fixed.version,
        sha256: fixed.sha256,
        source: 'cache'
      }
    }

    await ensureDirectory(this.options.agentsDir)
    const mirrorUrls = this.config.mirrorUrls
      .map((url) => httpsUrl(url))
      .filter((url): url is string => Boolean(url))
    this.log('authlib-injector.download', {
      version: fixed.version,
      mirrors: mirrorUrls.length
    })
    let outcomes
    try {
      outcomes = await downloadFiles(
        [
          {
            id: 'authlib-injector',
            destination: jar,
            sources: { official: [fixed.url], mirror: mirrorUrls },
            expected: { sha256: fixed.sha256 },
            cache: { root: this.options.downloadsDir, key: `agent-${fixed.sha256}` }
          }
        ],
        {
          strategy: this.strategy,
          ...(this.options.signal ? { signal: this.options.signal } : {}),
          ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
          ...(this.options.downloadTimeoutMs !== undefined
            ? { timeoutMs: this.options.downloadTimeoutMs }
            : {}),
          ...(this.options.onProgress ? { onProgress: this.options.onProgress } : {})
        }
      )
    } catch (error) {
      throw mapDownloadError(error)
    }

    // The downloader already verifies the hash, but the launch-critical file is
    // re-read here so a tampered cache cannot be reported as ready.
    const actual = await fileSha256(jar)
    if (actual !== fixed.sha256) {
      throw businessError('AUTHLIB_INTEGRITY_FAILED', {
        message: '认证组件校验失败，已拒绝使用。',
        context: { reason: 'post-download-hash', expected: fixed.sha256 }
      })
    }
    const source = outcomes[0]?.source ?? 'official'
    this.log('authlib-injector.ready', { version: fixed.version, source })
    return {
      jar,
      server: this.options.server,
      version: fixed.version,
      sha256: fixed.sha256,
      source: source === 'cache' ? 'cache' : source
    }
  }

  /**
   * Reads the official artifact metadata. The result is informational: a newer
   * build is never activated automatically, and a metadata failure never
   * invalidates the pinned local build.
   */
  async checkMetadata(): Promise<AuthlibInjectorStatus> {
    const fixed = this.fixedVersion()
    if (!fixed || !this.config.metadataUrl) {
      return this.status()
    }
    const metadataUrl = httpsUrl(this.config.metadataUrl)
    if (!metadataUrl) {
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: '认证组件元数据地址无效。',
        context: { reason: 'metadata-url' }
      })
    }
    let response: { status: number; ok: boolean; text: string }
    try {
      response = await fetchWithinDeadline(
        this.options.fetchImpl ?? fetch,
        metadataUrl,
        this.options.metadataTimeoutMs ?? 15_000,
        this.options.signal,
        METADATA_MAX_BYTES
      )
    } catch (error) {
      if (this.options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
      const timedOut = error instanceof MetadataTimeoutError
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: timedOut ? '认证组件元数据请求超时。' : '认证组件元数据请求失败。',
        context: { reason: timedOut ? 'metadata-timeout' : 'metadata-network', status: 0 }
      })
    }
    if (!response.ok) {
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: '认证组件元数据响应异常。',
        context: { reason: 'metadata-status', status: response.status }
      })
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(response.text)
    } catch {
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: '认证组件元数据格式无效。',
        context: { reason: 'metadata-json' }
      })
    }
    this.lastMetadata = parseInjectorMetadata(parsed)
    this.log('authlib-injector.metadata', {
      version: this.lastMetadata.version,
      matchesFixed: this.lastMetadata.sha256 === fixed.sha256
    })
    return this.status()
  }

  /**
   * Downloads server metadata for `-Dauthlibinjector.yggdrasil.prefetched`.
   * Callers must opt in after real-server verification; the raw response is
   * size- and time-limited and never logged.
   */
  async prefetchMetadata(): Promise<string> {
    const endpoint = httpsUrl(this.options.server)
    if (!endpoint) {
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: '认证服务地址无效，无法预取元数据。',
        context: { reason: 'prefetch-endpoint' }
      })
    }
    let response: { status: number; ok: boolean; text: string }
    try {
      response = await fetchWithinDeadline(
        this.options.fetchImpl ?? fetch,
        endpoint,
        this.options.metadataTimeoutMs ?? 10_000,
        this.options.signal,
        PREFETCH_MAX_BYTES
      )
    } catch (error) {
      if (this.options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
      const timedOut = error instanceof MetadataTimeoutError
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: timedOut ? '认证服务元数据预取超时。' : '认证服务元数据预取失败。',
        context: { reason: timedOut ? 'prefetch-timeout' : 'prefetch-network' }
      })
    }
    if (!response.ok) {
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: '认证服务元数据预取响应异常。',
        context: { reason: 'prefetch-status', status: response.status }
      })
    }
    try {
      JSON.parse(response.text)
    } catch {
      throw businessError('AUTHLIB_UNAVAILABLE', {
        message: '认证服务元数据预取格式无效。',
        context: { reason: 'prefetch-json' }
      })
    }
    return Buffer.from(response.text, 'utf8').toString('base64')
  }
}
