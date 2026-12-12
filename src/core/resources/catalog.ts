import { createHash } from 'node:crypto'
import { readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ProviderCapabilities,
  ResourceKind,
  ResourceProjectDetail,
  ResourceProviderId,
  ResourceSearchQuery,
  ResourceSearchResult,
  ResourceVersionSummary
} from '../../shared/dto-capabilities'
import { businessError, unwrapBusinessError, type BusinessError } from '../../shared/errors'
import { readJsonFile, writeJsonAtomic } from '../fs/atomic'
import type {
  ProviderContext,
  ResourceCatalogApi,
  ResourceCatalogOptions,
  ResourceProviderAdapter
} from './provider'

export const RESOURCE_CACHE_TTLS = {
  search: 60_000,
  project: 10 * 60_000,
  versions: 5 * 60_000,
  version: 30 * 60_000
} as const

const CACHE_ROOT = 'resource-cache'
const MAX_CACHE_FILES = 500
const MAX_MEMORY_ENTRIES = 500

type CacheScope = 'search' | 'project' | 'versions' | 'version'
type CacheSource = 'network' | 'memory' | 'disk' | 'stale'

interface CacheEntry {
  savedAt: number
  value: unknown
}

interface CacheLookup<T> {
  value: T
  source: 'memory' | 'disk' | 'stale'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseCacheEntry(value: unknown): CacheEntry | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt)) return undefined
  if (!('value' in value)) return undefined
  return { savedAt: value.savedAt, value: value.value }
}

function cloneValue<T>(value: unknown): T {
  try {
    return structuredClone(value) as T
  } catch {
    return value as T
  }
}

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError')
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortError()
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

/** A provider failure that a stale cache entry may legitimately answer. */
function isOfflineCandidate(error: unknown): boolean {
  const carried = unwrapBusinessError(error)
  return !carried || carried.code === 'RESOURCE_UNAVAILABLE'
}

function cacheKey(scope: CacheScope, parts: readonly string[]): string {
  return `${scope}:${JSON.stringify(parts)}`
}

export class ResourceCatalog implements ResourceCatalogApi {
  private readonly providers = new Map<ResourceProviderId, ResourceProviderAdapter>()
  private readonly memory = new Map<string, CacheEntry>()
  private readonly now: () => Date

  constructor(private readonly options: ResourceCatalogOptions) {
    this.now = options.now ?? (() => new Date())
    for (const provider of options.providers) {
      this.providers.set(provider.id, provider)
    }
  }

  capabilities(): ProviderCapabilities[] {
    const context = this.context()
    return this.options.providers.map((provider) => provider.caps(context))
  }

  async search(query: ResourceSearchQuery): Promise<ResourceSearchResult> {
    const context = this.context()
    const provider = this.readyProvider(query.provider, context)
    const key = cacheKey('search', [
      query.provider,
      query.kind,
      query.query,
      query.gameVersion ?? '',
      query.loader ?? '',
      query.category ?? '',
      query.sort,
      String(query.offset),
      String(query.limit)
    ])
    const result = await this.getOrFetch<ResourceSearchResult>({
      provider,
      scope: 'search',
      key,
      ttlMs: RESOURCE_CACHE_TTLS.search,
      fetcher: () => provider.search(query, context)
    })
    return {
      ...result.value,
      fromCache: result.source !== 'network',
      offline: result.source === 'stale'
    }
  }

  async getProject(
    provider: ResourceProviderId,
    projectId: string,
    kind: ResourceKind
  ): Promise<ResourceProjectDetail> {
    const context = this.context()
    const adapter = this.readyProvider(provider, context)
    const key = cacheKey('project', [provider, kind, projectId])
    const result = await this.getOrFetch<ResourceProjectDetail>({
      provider: adapter,
      scope: 'project',
      key,
      ttlMs: RESOURCE_CACHE_TTLS.project,
      fetcher: () => adapter.getProject(projectId, kind, context)
    })
    return result.value
  }

  async listVersions(
    provider: ResourceProviderId,
    projectId: string,
    kind: ResourceKind,
    gameVersion?: string,
    loader?: string
  ): Promise<ResourceVersionSummary[]> {
    const context = this.context()
    const adapter = this.readyProvider(provider, context)
    const key = cacheKey('versions', [provider, kind, projectId, gameVersion ?? '', loader ?? ''])
    const result = await this.getOrFetch<ResourceVersionSummary[]>({
      provider: adapter,
      scope: 'versions',
      key,
      ttlMs: RESOURCE_CACHE_TTLS.versions,
      fetcher: () => adapter.listVersions(projectId, kind, { gameVersion, loader }, context)
    })
    return result.value
  }

  async getVersion(
    provider: ResourceProviderId,
    projectId: string,
    versionId: string,
    kind: ResourceKind
  ): Promise<ResourceVersionSummary> {
    const context = this.context()
    const adapter = this.readyProvider(provider, context)
    const key = cacheKey('version', [provider, kind, projectId, versionId])
    const result = await this.getOrFetch<ResourceVersionSummary>({
      provider: adapter,
      scope: 'version',
      key,
      ttlMs: RESOURCE_CACHE_TTLS.version,
      fetcher: () => adapter.getVersion(projectId, versionId, kind, context)
    })
    return result.value
  }

  private context(): ProviderContext {
    return {
      fetchImpl: this.options.fetchImpl,
      timeoutMs: this.options.timeoutMs,
      now: this.now,
      ...(this.options.signal ? { signal: this.options.signal } : {}),
      ...(this.options.curseforgeApiKey ? { apiKey: this.options.curseforgeApiKey } : {})
    }
  }

  private readyProvider(
    providerId: ResourceProviderId,
    context: ProviderContext
  ): ResourceProviderAdapter {
    throwIfAborted(context.signal)
    const provider = this.providers.get(providerId)
    if (!provider) {
      throw businessError('RESOURCE_NOT_FOUND', {
        message: '未知的资源提供方。',
        context: { provider: providerId }
      })
    }
    if (!provider.available(context)) {
      const caps = provider.caps(context)
      throw (
        caps.reason ??
        businessError('RESOURCE_UNAVAILABLE', {
          message: '该资源提供方当前不可用，请检查网络或配置。',
          context: { provider: providerId, reason: 'unavailable' }
        })
      )
    }
    return provider
  }

  private async getOrFetch<T>(options: {
    provider: ResourceProviderAdapter
    scope: CacheScope
    key: string
    ttlMs: number
    fetcher: () => Promise<T>
  }): Promise<{ value: T; source: CacheSource }> {
    throwIfAborted(this.options.signal)
    const cached = await this.lookup<T>(options.provider.id, options.key, options.ttlMs, false)
    throwIfAborted(this.options.signal)
    if (cached) {
      this.options.log?.('resource.cache.hit', {
        provider: options.provider.id,
        scope: options.scope,
        source: cached.source
      })
      return cached
    }
    let value: T
    try {
      value = await options.fetcher()
    } catch (error) {
      if (isAbortError(error) || this.options.signal?.aborted) throw abortError()
      if (!isOfflineCandidate(error)) throw error
      const stale = await this.lookup<T>(options.provider.id, options.key, options.ttlMs, true)
      if (stale) {
        this.options.log?.('resource.cache.stale', {
          provider: options.provider.id,
          scope: options.scope
        })
        return { value: stale.value, source: 'stale' }
      }
      throw this.asUnavailable(error, options.provider.id)
    }
    // An abort that lands after the provider resolved must not persist a result
    // the caller will never see.
    throwIfAborted(this.options.signal)
    const entry: CacheEntry = { savedAt: this.now().getTime(), value }
    this.remember(options.key, entry)
    await this.writeDisk(options.provider.id, options.key, entry)
    return { value, source: 'network' }
  }

  private async lookup<T>(
    providerId: ResourceProviderId,
    key: string,
    ttlMs: number,
    allowStale: boolean
  ): Promise<CacheLookup<T> | undefined> {
    const now = this.now().getTime()
    const memoryEntry = this.memory.get(key)
    if (memoryEntry) {
      const fresh = this.isFresh(memoryEntry, now, ttlMs)
      if (fresh || allowStale) {
        return {
          value: cloneValue<T>(memoryEntry.value),
          source: fresh ? 'memory' : 'stale'
        }
      }
    }
    const diskEntry = await this.readDisk(providerId, key)
    if (!diskEntry) return undefined
    const fresh = this.isFresh(diskEntry, now, ttlMs)
    if (!fresh && !allowStale) return undefined
    if (fresh) this.remember(key, diskEntry)
    return {
      value: cloneValue<T>(diskEntry.value),
      source: fresh ? 'disk' : 'stale'
    }
  }

  private isFresh(entry: CacheEntry, now: number, ttlMs: number): boolean {
    const age = now - entry.savedAt
    return age >= 0 && age < ttlMs
  }

  private remember(key: string, entry: CacheEntry): void {
    if (!this.memory.has(key) && this.memory.size >= MAX_MEMORY_ENTRIES) {
      const oldest = this.memory.keys().next()
      if (!oldest.done) this.memory.delete(oldest.value)
    }
    this.memory.set(key, entry)
  }

  private cacheFile(providerId: ResourceProviderId, key: string): string {
    const hash = createHash('sha256').update(key).digest('hex')
    return join(this.options.cacheDir, CACHE_ROOT, providerId, `${hash}.json`)
  }

  private async readDisk(
    providerId: ResourceProviderId,
    key: string
  ): Promise<CacheEntry | undefined> {
    const result = await readJsonFile<unknown>(this.cacheFile(providerId, key))
    if (!result.ok) return undefined
    return parseCacheEntry(result.value)
  }

  private async writeDisk(
    providerId: ResourceProviderId,
    key: string,
    entry: CacheEntry
  ): Promise<void> {
    try {
      await writeJsonAtomic(this.cacheFile(providerId, key), entry)
      await this.pruneProviderDir(providerId)
    } catch {
      this.options.log?.('resource.cache.write-failed', { provider: providerId })
    }
  }

  private async pruneProviderDir(providerId: ResourceProviderId): Promise<void> {
    try {
      const directory = join(this.options.cacheDir, CACHE_ROOT, providerId)
      const entries = await readdir(directory, { withFileTypes: true })
      const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      if (files.length <= MAX_CACHE_FILES) return
      const stats: Array<{ name: string; mtime: number }> = []
      for (const entry of files) {
        try {
          const info = await stat(join(directory, entry.name))
          stats.push({ name: entry.name, mtime: info.mtimeMs })
        } catch {
          stats.push({ name: entry.name, mtime: 0 })
        }
      }
      stats.sort((left, right) => left.mtime - right.mtime)
      const removeCount = stats.length - MAX_CACHE_FILES
      for (let index = 0; index < removeCount; index += 1) {
        const victim = stats[index]
        if (victim) await unlink(join(directory, victim.name)).catch(() => undefined)
      }
    } catch {
      // Pruning is best effort; cache correctness never depends on it.
    }
  }

  private asUnavailable(error: unknown, providerId: ResourceProviderId): BusinessError {
    const carried = unwrapBusinessError(error)
    if (carried) return carried
    return businessError('RESOURCE_UNAVAILABLE', {
      message: '无法获取资源信息，请检查网络或提供方配置后重试。',
      context: {
        provider: providerId,
        reason: error instanceof Error ? error.name : 'network'
      }
    })
  }
}

export function createResourceCatalog(options: ResourceCatalogOptions): ResourceCatalogApi {
  return new ResourceCatalog(options)
}
