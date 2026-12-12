import { businessError, type BusinessError } from '../../shared/errors'
import type {
  ProviderCapabilities,
  ResourceDependency,
  ResourceKind,
  ResourceProjectDetail,
  ResourceProjectSummary,
  ResourceSearchQuery,
  ResourceSearchResult,
  ResourceVersionFile,
  ResourceVersionSummary
} from '../../shared/dto-capabilities'
import type { ProviderContext, ResourceProviderAdapter, VersionFilter } from './provider'

const API_BASE = 'https://api.modrinth.com/v2'
const USER_AGENT = 'xauatmcl/1.0.0 (https://xauatcraft.com)'
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_BODY_CHARS = 40_000
const MAX_CHANGELOG_CHARS = 4_000
const MAX_TEXT_CHARS = 1_000
const MAX_QUERY_LENGTH = 100
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20
const MAX_OFFSET = 10_000
const MAX_CATEGORIES = 32
const PROVIDER_ID = 'modrinth'

const PROJECT_TYPE_BY_KIND: Record<ResourceKind, string> = {
  mod: 'mod',
  resourcepack: 'resourcepack',
  shaderpack: 'shader',
  modpack: 'modpack'
}

const SORT_INDEX: Record<ResourceSearchQuery['sort'], string> = {
  relevance: 'relevance',
  downloads: 'downloads',
  updated: 'updated',
  newest: 'newest'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readString(value: unknown, maxLength = MAX_TEXT_CHARS): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text.length === 0) return undefined
  return text.length > maxLength ? text.slice(0, maxLength) : text
}

function readIsoDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return Number.isNaN(Date.parse(value)) ? undefined : value
}

function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function readHash(value: unknown, length: number): string | undefined {
  if (typeof value !== 'string' || value.length !== length) return undefined
  const normalized = value.toLowerCase()
  return /^[0-9a-f]+$/.test(normalized) ? normalized : undefined
}

function stringArray(value: unknown, maxItems = MAX_CATEGORIES): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = item.trim()
    if (text.length === 0 || text.length > 200 || result.includes(text)) continue
    result.push(text)
    if (result.length >= maxItems) break
  }
  return result
}

function httpsUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2_048) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : undefined
  } catch {
    return undefined
  }
}

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError')
}

function invalidResponse(): BusinessError {
  return businessError('RESOURCE_UNAVAILABLE', {
    message: 'Modrinth 返回了无法识别的数据，请稍后重试。',
    context: { provider: PROVIDER_ID, reason: 'invalid-response' }
  })
}

function httpError(status: number): BusinessError {
  if (status === 404) {
    return businessError('RESOURCE_NOT_FOUND', {
      context: { provider: PROVIDER_ID, status }
    })
  }
  if (status === 401 || status === 403) {
    return businessError('RESOURCE_UNAVAILABLE', {
      message: 'Modrinth 拒绝了请求，请稍后重试。',
      context: { provider: PROVIDER_ID, status }
    })
  }
  if (status === 429) {
    return businessError('RESOURCE_UNAVAILABLE', {
      message: 'Modrinth 请求过于频繁，请稍后重试。',
      context: { provider: PROVIDER_ID, status }
    })
  }
  return businessError('RESOURCE_UNAVAILABLE', {
    message: `Modrinth 暂时不可用（HTTP ${status}）。`,
    context: { provider: PROVIDER_ID, status }
  })
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw businessError('INVALID_INPUT', { context: { field } })
  }
  const id = value.trim()
  // eslint-disable-next-line no-control-regex -- IDs must not contain control characters.
  if (id.length === 0 || id.length > 100 || /[\u0000-\u001f\u007f]/.test(id)) {
    throw businessError('INVALID_INPUT', { context: { field } })
  }
  return id
}

function validateSearch(query: ResourceSearchQuery): {
  text: string
  limit: number
  offset: number
} {
  if (!query || typeof query !== 'object') {
    throw businessError('INVALID_INPUT', { context: { field: 'query' } })
  }
  if (typeof query.query !== 'string') {
    throw businessError('INVALID_INPUT', { context: { field: 'query' } })
  }
  const text = query.query.trim()
  if (text.length > MAX_QUERY_LENGTH) {
    throw businessError('INVALID_INPUT', {
      message: `搜索关键词不能超过 ${MAX_QUERY_LENGTH} 个字符。`,
      context: { field: 'query' }
    })
  }
  const limit = query.limit === undefined ? DEFAULT_LIMIT : query.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw businessError('INVALID_INPUT', {
      message: `每页数量必须在 1 到 ${MAX_LIMIT} 之间。`,
      context: { field: 'limit' }
    })
  }
  const offset = query.offset === undefined ? 0 : query.offset
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    throw businessError('INVALID_INPUT', {
      message: `分页偏移必须在 0 到 ${MAX_OFFSET} 之间。`,
      context: { field: 'offset' }
    })
  }
  return { text, limit, offset }
}

async function requestJson(
  url: string,
  operation: 'search' | 'project' | 'versions' | 'version',
  context: ProviderContext
): Promise<unknown> {
  if (context.signal?.aborted) throw abortError()
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(
    () => {
      timedOut = true
      controller.abort()
    },
    Math.max(1, context.timeoutMs)
  )
  const onAbort = (): void => controller.abort()
  context.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    let response: Response
    try {
      response = await context.fetchImpl(url, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'user-agent': USER_AGENT
        },
        redirect: 'follow',
        signal: controller.signal
      })
    } catch {
      if (context.signal?.aborted) throw abortError()
      if (timedOut) {
        throw businessError('RESOURCE_UNAVAILABLE', {
          message: '请求 Modrinth 超时，请检查网络后重试。',
          context: {
            provider: PROVIDER_ID,
            operation,
            reason: 'timeout',
            timeoutMs: context.timeoutMs
          }
        })
      }
      throw businessError('RESOURCE_UNAVAILABLE', {
        message: '无法连接 Modrinth，请检查网络后重试。',
        context: { provider: PROVIDER_ID, operation, reason: 'network' }
      })
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw httpError(response.status)
    }
    const declaredLength = Number.parseInt(response.headers.get('content-length') ?? '', 10)
    if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
      await response.body?.cancel().catch(() => undefined)
      throw businessError('RESOURCE_UNAVAILABLE', {
        message: 'Modrinth 返回的数据过大，已停止处理。',
        context: { provider: PROVIDER_ID, operation, reason: 'response-too-large' }
      })
    }
    let text: string
    try {
      text = await response.text()
    } catch {
      if (context.signal?.aborted) throw abortError()
      if (timedOut) {
        throw businessError('RESOURCE_UNAVAILABLE', {
          message: '请求 Modrinth 超时，请检查网络后重试。',
          context: {
            provider: PROVIDER_ID,
            operation,
            reason: 'timeout',
            timeoutMs: context.timeoutMs
          }
        })
      }
      throw businessError('RESOURCE_UNAVAILABLE', {
        message: '读取 Modrinth 响应失败，请检查网络后重试。',
        context: { provider: PROVIDER_ID, operation, reason: 'network' }
      })
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
      throw businessError('RESOURCE_UNAVAILABLE', {
        message: 'Modrinth 返回的数据过大，已停止处理。',
        context: { provider: PROVIDER_ID, operation, reason: 'response-too-large' }
      })
    }
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw invalidResponse()
    }
  } finally {
    clearTimeout(timer)
    context.signal?.removeEventListener('abort', onAbort)
  }
}

function mapDependency(value: unknown): ResourceDependency | undefined {
  if (!isRecord(value)) return undefined
  const rawKind = value.dependency_type
  if (
    rawKind !== 'required' &&
    rawKind !== 'optional' &&
    rawKind !== 'incompatible' &&
    rawKind !== 'embedded'
  ) {
    return undefined
  }
  const projectId = readString(value.project_id, 64)
  const versionId = readString(value.version_id, 64)
  const name = readString(value.file_name, 300)
  return {
    kind: rawKind,
    ...(projectId ? { projectId } : {}),
    ...(versionId ? { versionId } : {}),
    ...(name ? { name } : {})
  }
}

function mapVersionFile(
  value: unknown
): { file: ResourceVersionFile; primary: boolean } | undefined {
  if (!isRecord(value)) return undefined
  const fileName = readString(value.filename, 300)
  const sizeBytes = readNumber(value.size)
  if (!fileName || sizeBytes === undefined || !Number.isInteger(sizeBytes)) return undefined
  const rawHashes = isRecord(value.hashes) ? value.hashes : {}
  const hashes: ResourceVersionFile['hashes'] = {}
  const sha1 = readHash(rawHashes.sha1, 40)
  const sha512 = readHash(rawHashes.sha512, 128)
  if (sha1) hashes.sha1 = sha1
  if (sha512) hashes.sha512 = sha512
  const url = httpsUrl(value.url)
  return {
    file: {
      // Modrinth files have no per-file identifier; the file name is unique per version.
      fileId: fileName,
      fileName,
      sizeBytes,
      hashes,
      ...(url ? { url } : {}),
      restricted: url === undefined
    },
    primary: value.primary === true
  }
}

function mapVersion(
  value: unknown,
  expectedProjectId?: string
): ResourceVersionSummary | undefined {
  if (!isRecord(value)) return undefined
  const apiProjectId = readString(value.project_id, 64)
  if (expectedProjectId && apiProjectId && apiProjectId !== expectedProjectId) return undefined
  const projectId = expectedProjectId || apiProjectId
  const versionId = readString(value.id, 64)
  if (!projectId || !versionId) return undefined
  const versionNumber = readString(value.version_number, 120) ?? versionId
  const name = readString(value.name, 200) ?? versionNumber
  const rawFiles = Array.isArray(value.files) ? value.files : []
  const files: Array<{ file: ResourceVersionFile; primary: boolean }> = []
  for (const entry of rawFiles) {
    const mapped = mapVersionFile(entry)
    if (mapped) files.push(mapped)
  }
  // The DTO has no primary flag; order primary files first so callers that pick
  // the first file prefer what the provider marks as primary.
  files.sort((left, right) => Number(right.primary) - Number(left.primary))
  const rawDependencies = Array.isArray(value.dependencies) ? value.dependencies : []
  const dependencies: ResourceDependency[] = []
  for (const entry of rawDependencies) {
    const mapped = mapDependency(entry)
    if (mapped) dependencies.push(mapped)
  }
  const publishedAt = readIsoDate(value.date_published)
  const changelog = readString(value.changelog, MAX_CHANGELOG_CHARS)
  return {
    provider: PROVIDER_ID,
    projectId,
    versionId,
    name,
    versionNumber,
    gameVersions: stringArray(value.game_versions),
    loaders: stringArray(value.loaders),
    ...(publishedAt ? { publishedAt } : {}),
    dependencies,
    files: files.map((entry) => entry.file),
    ...(changelog ? { changelog } : {})
  }
}

function mapSearchHit(value: unknown, kind: ResourceKind): ResourceProjectSummary | undefined {
  if (!isRecord(value)) return undefined
  const projectId = readString(value.project_id, 64)
  const name = readString(value.title, 200)
  if (!projectId || !name) return undefined
  const slug = readString(value.slug, 200)
  const author = readString(value.author, 120)
  const iconUrl = httpsUrl(value.icon_url)
  const downloads = readNumber(value.downloads)
  const updatedAt = readIsoDate(value.date_modified)
  return {
    provider: PROVIDER_ID,
    projectId,
    ...(slug ? { slug } : {}),
    name,
    description: readString(value.description) ?? '',
    ...(author ? { author } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(downloads !== undefined ? { downloads } : {}),
    categories: stringArray(value.categories),
    kind,
    ...(updatedAt ? { updatedAt } : {})
  }
}

function publishedTime(version: ResourceVersionSummary): number {
  const parsed = version.publishedAt ? Date.parse(version.publishedAt) : Number.NaN
  return Number.isFinite(parsed) ? parsed : 0
}

export class ModrinthAdapter implements ResourceProviderAdapter {
  readonly id = PROVIDER_ID
  readonly label = 'Modrinth'

  available(): boolean {
    return true
  }

  caps(): ProviderCapabilities {
    return {
      provider: PROVIDER_ID,
      label: this.label,
      available: true,
      kinds: ['mod', 'resourcepack', 'shaderpack', 'modpack'],
      search: true,
      filters: {
        gameVersions: true,
        loaders: true,
        categories: true
      }
    }
  }

  async search(
    query: ResourceSearchQuery,
    context: ProviderContext
  ): Promise<ResourceSearchResult> {
    const { text, limit, offset } = validateSearch(query)
    const projectType = PROJECT_TYPE_BY_KIND[query.kind]
    if (!projectType) {
      throw businessError('INVALID_INPUT', { context: { field: 'kind' } })
    }
    const facets: string[][] = [[`project_type:${projectType}`]]
    const category = typeof query.category === 'string' ? query.category.trim() : ''
    const gameVersion = typeof query.gameVersion === 'string' ? query.gameVersion.trim() : ''
    const loader = typeof query.loader === 'string' ? query.loader.trim() : ''
    if (category) facets.push([`categories:${category}`])
    if (gameVersion) facets.push([`versions:${gameVersion}`])
    if (loader) facets.push([`categories:${loader}`])
    const params = new URLSearchParams({
      query: text,
      limit: String(limit),
      offset: String(offset),
      index: SORT_INDEX[query.sort] ?? 'relevance',
      facets: JSON.stringify(facets)
    })
    const raw = await requestJson(`${API_BASE}/search?${params.toString()}`, 'search', context)
    if (!isRecord(raw) || !Array.isArray(raw.hits)) throw invalidResponse()
    const items: ResourceProjectSummary[] = []
    for (const hit of raw.hits) {
      const mapped = mapSearchHit(hit, query.kind)
      if (mapped) items.push(mapped)
    }
    return {
      provider: PROVIDER_ID,
      kind: query.kind,
      total: readNumber(raw.total_hits) ?? items.length,
      offset: readNumber(raw.offset) ?? offset,
      limit: readNumber(raw.limit) ?? limit,
      items,
      fetchedAt: context.now().toISOString(),
      fromCache: false,
      offline: false
    }
  }

  async getProject(
    projectId: string,
    kind: ResourceKind,
    context: ProviderContext
  ): Promise<ResourceProjectDetail> {
    const id = requireId(projectId, 'projectId')
    const projectType = PROJECT_TYPE_BY_KIND[kind]
    if (!projectType) {
      throw businessError('INVALID_INPUT', { context: { field: 'kind' } })
    }
    const raw = await requestJson(
      `${API_BASE}/project/${encodeURIComponent(id)}`,
      'project',
      context
    )
    if (!isRecord(raw)) throw invalidResponse()
    const actualType = readString(raw.project_type, 40)
    if (actualType && actualType !== projectType) {
      throw businessError('RESOURCE_NOT_FOUND', {
        message: '该资源类型与请求的类型不一致。',
        context: { provider: PROVIDER_ID, reason: 'kind-mismatch' }
      })
    }
    const name = readString(raw.title, 200)
    if (!name) throw invalidResponse()
    const slug = readString(raw.slug, 200)
    const author = readString(raw.author, 120)
    const iconUrl = httpsUrl(raw.icon_url)
    const downloads = readNumber(raw.downloads)
    const updatedAt = readIsoDate(raw.updated) ?? readIsoDate(raw.date_modified)
    const licenseRaw = isRecord(raw.license) ? raw.license : undefined
    const license = licenseRaw
      ? (readString(licenseRaw.name, 120) ?? readString(licenseRaw.id, 60))
      : undefined
    const sourceUrl =
      httpsUrl(raw.source_url) ??
      `https://modrinth.com/${projectType}/${encodeURIComponent(slug ?? id)}`
    const versions = await this.fetchVersions(id, {}, context)
    return {
      provider: PROVIDER_ID,
      projectId: id,
      ...(slug ? { slug } : {}),
      name,
      description: readString(raw.description) ?? '',
      ...(author ? { author } : {}),
      ...(iconUrl ? { iconUrl } : {}),
      ...(downloads !== undefined ? { downloads } : {}),
      categories: stringArray(raw.categories),
      kind,
      ...(updatedAt ? { updatedAt } : {}),
      body: readString(raw.body, MAX_BODY_CHARS) ?? '',
      ...(license ? { license } : {}),
      sourceUrl,
      versions
    }
  }

  async listVersions(
    projectId: string,
    _kind: ResourceKind,
    filter: VersionFilter,
    context: ProviderContext
  ): Promise<ResourceVersionSummary[]> {
    const id = requireId(projectId, 'projectId')
    return this.fetchVersions(id, filter, context)
  }

  async getVersion(
    projectId: string,
    versionId: string,
    _kind: ResourceKind,
    context: ProviderContext
  ): Promise<ResourceVersionSummary> {
    const id = requireId(projectId, 'projectId')
    const videoId = requireId(versionId, 'versionId')
    const raw = await requestJson(
      `${API_BASE}/version/${encodeURIComponent(videoId)}`,
      'version',
      context
    )
    if (!isRecord(raw)) throw invalidResponse()
    const apiProjectId = readString(raw.project_id, 64)
    if (apiProjectId && apiProjectId !== id) {
      throw businessError('RESOURCE_NOT_FOUND', {
        message: '该版本不属于请求的资源。',
        context: { provider: PROVIDER_ID, reason: 'version-project-mismatch' }
      })
    }
    const mapped = mapVersion(raw, id)
    if (!mapped) throw invalidResponse()
    return mapped
  }

  private async fetchVersions(
    projectId: string,
    filter: VersionFilter,
    context: ProviderContext
  ): Promise<ResourceVersionSummary[]> {
    const params = new URLSearchParams()
    const gameVersion = filter.gameVersion?.trim()
    if (gameVersion) params.set('game_versions', JSON.stringify([gameVersion]))
    const loader = filter.loader?.trim()
    if (loader) params.set('loaders', JSON.stringify([loader]))
    const query = params.toString()
    const raw = await requestJson(
      `${API_BASE}/project/${encodeURIComponent(projectId)}/version${query ? `?${query}` : ''}`,
      'versions',
      context
    )
    if (!Array.isArray(raw)) throw invalidResponse()
    const versions: ResourceVersionSummary[] = []
    for (const entry of raw) {
      const mapped = mapVersion(entry, projectId)
      if (mapped) versions.push(mapped)
    }
    versions.sort((left, right) => publishedTime(right) - publishedTime(left))
    return versions
  }
}
