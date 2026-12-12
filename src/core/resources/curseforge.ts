import { businessError, type BusinessError } from '../../shared/errors'
import type {
  ProviderCapabilities,
  ResourceDependency,
  ResourceDependencyKind,
  ResourceKind,
  ResourceProjectDetail,
  ResourceProjectSummary,
  ResourceSearchQuery,
  ResourceSearchResult,
  ResourceVersionFile,
  ResourceVersionSummary
} from '../../shared/dto-capabilities'
import type { ProviderContext, ResourceProviderAdapter, VersionFilter } from './provider'

const API_BASE = 'https://api.curseforge.com/v1'
const GAME_ID = 432
const PROVIDER_ID = 'curseforge'
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const MAX_BODY_CHARS = 40_000
const MAX_TEXT_CHARS = 1_000
const MAX_QUERY_LENGTH = 100
const MAX_LIMIT = 50
const DEFAULT_LIMIT = 20
const MAX_OFFSET = 10_000
const MAX_CATEGORIES = 32
const PAGE_SIZE = 50
const MAX_PAGES = 2
const MAX_VERSIONS = 100

const CLASS_IDS: Record<ResourceKind, number> = {
  mod: 6,
  resourcepack: 12,
  shaderpack: 6552,
  modpack: 4471
}

const LOADER_IDS: Record<string, number> = {
  forge: 1,
  liteloader: 3,
  fabric: 4,
  quilt: 5,
  neoforge: 6
}

const LOADER_NAMES: Record<string, string> = {
  forge: 'forge',
  liteloader: 'liteloader',
  fabric: 'fabric',
  quilt: 'quilt',
  neoforge: 'neoforge'
}

const SORT_FIELDS: Record<ResourceSearchQuery['sort'], number> = {
  relevance: 2,
  downloads: 6,
  updated: 3,
  newest: 3
}

const RELATION_KINDS: Record<number, ResourceDependencyKind> = {
  2: 'optional',
  3: 'required',
  5: 'incompatible',
  6: 'embedded'
}

const CATEGORY_PATHS: Record<ResourceKind, string> = {
  mod: 'mc-mods',
  resourcepack: 'texture-packs',
  shaderpack: 'shaders',
  modpack: 'modpacks'
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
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

function readInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function readId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return String(value)
  if (typeof value === 'string' && /^\d{1,15}$/.test(value.trim())) {
    return value.trim()
  }
  return undefined
}

function readHash(value: unknown, length: number): string | undefined {
  if (typeof value !== 'string' || value.length !== length) return undefined
  const normalized = value.toLowerCase()
  return /^[0-9a-f]+$/.test(normalized) ? normalized : undefined
}

function readStringArray(value: unknown, maxItems = MAX_CATEGORIES): string[] {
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
    message: 'CurseForge 返回了无法识别的数据，请稍后重试。',
    context: { provider: PROVIDER_ID, reason: 'invalid-response' }
  })
}

function missingKey(): BusinessError {
  return businessError('RESOURCE_UNAVAILABLE', {
    message: '未配置 CurseForge API Key，已禁用该资源来源。',
    retryable: false,
    nextActions: ['configure', 'open-settings'],
    context: { provider: PROVIDER_ID, reason: 'missing-key' }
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
      message: 'CurseForge 拒绝了请求，请检查 API Key 配置后重试。',
      context: { provider: PROVIDER_ID, status }
    })
  }
  if (status === 429) {
    return businessError('RESOURCE_UNAVAILABLE', {
      message: 'CurseForge 请求过于频繁，请稍后重试。',
      context: { provider: PROVIDER_ID, status }
    })
  }
  return businessError('RESOURCE_UNAVAILABLE', {
    message: `CurseForge 暂时不可用（HTTP ${status}）。`,
    context: { provider: PROVIDER_ID, status }
  })
}

function apiKeyOf(context: ProviderContext): string {
  return typeof context.apiKey === 'string' ? context.apiKey.trim() : ''
}

function requireNumericId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value.trim())) {
    throw businessError('INVALID_INPUT', { context: { field } })
  }
  return value.trim()
}

function loaderIdFor(loader: string): number {
  const normalized = loader.trim().toLowerCase()
  const id = LOADER_IDS[normalized]
  if (id === undefined) {
    throw businessError('INVALID_INPUT', { context: { field: 'loader' } })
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
  const apiKey = apiKeyOf(context)
  if (!apiKey) throw missingKey()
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
          'x-api-key': apiKey
        },
        redirect: 'follow',
        signal: controller.signal
      })
    } catch {
      if (context.signal?.aborted) throw abortError()
      if (timedOut) {
        throw businessError('RESOURCE_UNAVAILABLE', {
          message: '请求 CurseForge 超时，请检查网络后重试。',
          context: {
            provider: PROVIDER_ID,
            operation,
            reason: 'timeout',
            timeoutMs: context.timeoutMs
          }
        })
      }
      throw businessError('RESOURCE_UNAVAILABLE', {
        message: '无法连接 CurseForge，请检查网络后重试。',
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
        message: 'CurseForge 返回的数据过大，已停止处理。',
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
          message: '请求 CurseForge 超时，请检查网络后重试。',
          context: {
            provider: PROVIDER_ID,
            operation,
            reason: 'timeout',
            timeoutMs: context.timeoutMs
          }
        })
      }
      throw businessError('RESOURCE_UNAVAILABLE', {
        message: '读取 CurseForge 响应失败，请检查网络后重试。',
        context: { provider: PROVIDER_ID, operation, reason: 'network' }
      })
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
      throw businessError('RESOURCE_UNAVAILABLE', {
        message: 'CurseForge 返回的数据过大，已停止处理。',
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

function decodeEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match
  })
}

/**
 * CurseForge descriptions and summaries are HTML. The renderer must never
 * receive markup, so tags are stripped to plain text before the value leaves
 * this module.
 */
function stripHtml(value: unknown, maxChars: number): string {
  if (typeof value !== 'string' || value.length === 0) return ''
  const withoutBlocks = value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
  const withBreaks = withoutBlocks
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|pre)>/gi, '\n')
  const withoutTags = withBreaks.replace(/<[^>]*>/g, ' ')
  const cleaned = decodeEntities(withoutTags)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .trim()
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned
}

function categoryNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const name = readString(item.name, 100)
    if (!name || result.includes(name)) continue
    result.push(name)
    if (result.length >= MAX_CATEGORIES) break
  }
  return result
}

function authorName(value: unknown): string | undefined {
  if (!Array.isArray(value)) return undefined
  for (const item of value) {
    if (!isRecord(item)) continue
    const name = readString(item.name, 120)
    if (name) return name
  }
  return undefined
}

function iconUrlOf(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  return httpsUrl(value.thumbnailUrl) ?? httpsUrl(value.url)
}

function projectWebUrl(
  links: unknown,
  kind: ResourceKind,
  slug: string | undefined,
  projectId: string
): string | undefined {
  if (isRecord(links)) {
    const website = httpsUrl(links.websiteUrl)
    if (website) return website
  }
  const identifier = slug ?? projectId
  if (!identifier) return undefined
  return `https://www.curseforge.com/minecraft/${CATEGORY_PATHS[kind]}/${encodeURIComponent(identifier)}`
}

function mapSearchItem(
  value: unknown,
  kind: ResourceKind,
  classId: number
): ResourceProjectSummary | undefined {
  if (!isRecord(value)) return undefined
  const itemClassId = readInteger(value.classId)
  if (itemClassId !== undefined && itemClassId !== classId) return undefined
  const projectId = readId(value.id)
  const name = readString(value.name, 200)
  if (!projectId || !name) return undefined
  const slug = readString(value.slug, 200)
  const author = authorName(value.authors)
  const iconUrl = iconUrlOf(value.logo)
  const downloads = readInteger(value.downloadCount)
  const updatedAt = readIsoDate(value.dateModified)
  return {
    provider: PROVIDER_ID,
    projectId,
    ...(slug ? { slug } : {}),
    name,
    description: stripHtml(value.summary, MAX_TEXT_CHARS),
    ...(author ? { author } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(downloads !== undefined ? { downloads } : {}),
    categories: categoryNames(value.categories),
    kind,
    ...(updatedAt ? { updatedAt } : {})
  }
}

function mapDependency(value: unknown): ResourceDependency | undefined {
  if (!isRecord(value)) return undefined
  const relation = readInteger(value.relationType)
  if (relation === undefined) return undefined
  const kind = RELATION_KINDS[relation]
  if (!kind) return undefined
  const projectId = readId(value.modId)
  const versionId = readId(value.fileId)
  return {
    kind,
    ...(projectId ? { projectId } : {}),
    ...(versionId ? { versionId } : {})
  }
}

function mapFileVersion(
  value: unknown,
  expectedProjectId: string
): ResourceVersionSummary | undefined {
  if (!isRecord(value)) return undefined
  const modId = readId(value.modId)
  if (modId && modId !== expectedProjectId) return undefined
  const fileId = readId(value.id)
  const fileName = readString(value.fileName, 300)
  if (!fileId || !fileName) return undefined
  const displayName = readString(value.displayName, 200) ?? fileName
  const loaders: string[] = []
  const gameVersions: string[] = []
  for (const tag of readStringArray(value.gameVersions, 64)) {
    const normalized = tag.toLowerCase()
    const loader = LOADER_NAMES[normalized]
    if (loader) {
      if (!loaders.includes(loader)) loaders.push(loader)
      continue
    }
    if (normalized === 'client' || normalized === 'server') continue
    if (!gameVersions.includes(tag)) gameVersions.push(tag)
  }
  const hashes: ResourceVersionFile['hashes'] = {}
  if (Array.isArray(value.hashes)) {
    for (const entry of value.hashes) {
      if (!isRecord(entry)) continue
      if (entry.algo !== 1) continue
      const sha1 = readHash(entry.value, 40)
      if (sha1) {
        hashes.sha1 = sha1
        break
      }
    }
  }
  const url = httpsUrl(value.downloadUrl)
  const file: ResourceVersionFile = {
    fileId,
    fileName,
    sizeBytes: readInteger(value.fileSize) ?? 0,
    hashes,
    ...(url ? { url } : {}),
    restricted: url === undefined
  }
  const dependencies: ResourceDependency[] = []
  if (Array.isArray(value.dependencies)) {
    for (const entry of value.dependencies) {
      const mapped = mapDependency(entry)
      if (mapped) dependencies.push(mapped)
    }
  }
  const publishedAt = readIsoDate(value.fileDate)
  const downloadCount = readInteger(value.downloadCount)
  return {
    provider: PROVIDER_ID,
    projectId: expectedProjectId,
    versionId: fileId,
    name: displayName,
    versionNumber: fileName,
    gameVersions,
    loaders,
    ...(downloadCount !== undefined ? { downloadCount } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    dependencies,
    files: [file]
  }
}

function publishedTime(version: ResourceVersionSummary): number {
  const parsed = version.publishedAt ? Date.parse(version.publishedAt) : Number.NaN
  return Number.isFinite(parsed) ? parsed : 0
}

export class CurseForgeAdapter implements ResourceProviderAdapter {
  readonly id = PROVIDER_ID
  readonly label = 'CurseForge'

  available(context: ProviderContext): boolean {
    return apiKeyOf(context).length > 0
  }

  caps(context: ProviderContext): ProviderCapabilities {
    const available = this.available(context)
    return {
      provider: PROVIDER_ID,
      label: this.label,
      available,
      ...(available ? {} : { reason: missingKey() }),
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
    if (!this.available(context)) throw missingKey()
    const { text, limit, offset } = validateSearch(query)
    const classId = CLASS_IDS[query.kind]
    if (!classId) {
      throw businessError('INVALID_INPUT', { context: { field: 'kind' } })
    }
    const params = new URLSearchParams({
      gameId: String(GAME_ID),
      classId: String(classId),
      searchFilter: text,
      index: String(offset),
      pageSize: String(limit),
      sortField: String(SORT_FIELDS[query.sort] ?? 2),
      sortOrder: 'desc'
    })
    const gameVersion = typeof query.gameVersion === 'string' ? query.gameVersion.trim() : ''
    if (gameVersion) params.set('gameVersion', gameVersion)
    const loader = typeof query.loader === 'string' ? query.loader.trim() : ''
    if (loader) params.set('modLoaderType', String(loaderIdFor(loader)))
    const category = typeof query.category === 'string' ? query.category.trim() : ''
    // CurseForge filters by numeric category ID; display names cannot be used
    // as a round-trippable filter value.
    if (category && /^\d{1,10}$/.test(category)) params.set('categoryId', category)
    const raw = await requestJson(`${API_BASE}/mods/search?${params.toString()}`, 'search', context)
    if (!isRecord(raw) || !Array.isArray(raw.data)) throw invalidResponse()
    const pagination = isRecord(raw.pagination) ? raw.pagination : undefined
    const items: ResourceProjectSummary[] = []
    for (const entry of raw.data) {
      const mapped = mapSearchItem(entry, query.kind, classId)
      if (mapped) items.push(mapped)
    }
    return {
      provider: PROVIDER_ID,
      kind: query.kind,
      total: (pagination ? readInteger(pagination.totalCount) : undefined) ?? items.length,
      offset: (pagination ? readInteger(pagination.index) : undefined) ?? offset,
      limit: (pagination ? readInteger(pagination.pageSize) : undefined) ?? limit,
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
    if (!this.available(context)) throw missingKey()
    const id = requireNumericId(projectId, 'projectId')
    const expectedClassId = CLASS_IDS[kind]
    if (!expectedClassId) {
      throw businessError('INVALID_INPUT', { context: { field: 'kind' } })
    }
    const raw = await requestJson(`${API_BASE}/mods/${id}`, 'project', context)
    if (!isRecord(raw) || !isRecord(raw.data)) throw invalidResponse()
    const project = raw.data
    const classId = readInteger(project.classId)
    if (classId !== undefined && classId !== expectedClassId) {
      throw businessError('RESOURCE_NOT_FOUND', {
        message: '该资源类型与请求的类型不一致。',
        context: { provider: PROVIDER_ID, reason: 'kind-mismatch' }
      })
    }
    const name = readString(project.name, 200)
    if (!name) throw invalidResponse()
    const slug = readString(project.slug, 200)
    const summary = stripHtml(project.summary, MAX_TEXT_CHARS)
    const body = stripHtml(project.description, MAX_BODY_CHARS) || summary
    const author = authorName(project.authors)
    const iconUrl = iconUrlOf(project.logo)
    const downloads = readInteger(project.downloadCount)
    const updatedAt = readIsoDate(project.dateModified)
    const sourceUrl = projectWebUrl(project.links, kind, slug, id)
    const versions = await this.listVersions(id, kind, {}, context)
    return {
      provider: PROVIDER_ID,
      projectId: id,
      ...(slug ? { slug } : {}),
      name,
      description: summary,
      ...(author ? { author } : {}),
      ...(iconUrl ? { iconUrl } : {}),
      ...(downloads !== undefined ? { downloads } : {}),
      categories: categoryNames(project.categories),
      kind,
      ...(updatedAt ? { updatedAt } : {}),
      body,
      ...(sourceUrl ? { sourceUrl } : {}),
      versions
    }
  }

  async listVersions(
    projectId: string,
    _kind: ResourceKind,
    filter: VersionFilter,
    context: ProviderContext
  ): Promise<ResourceVersionSummary[]> {
    if (!this.available(context)) throw missingKey()
    const id = requireNumericId(projectId, 'projectId')
    const gameVersion = filter.gameVersion?.trim()
    const loader = filter.loader?.trim()
    const loaderId = loader ? loaderIdFor(loader) : undefined
    const collected: unknown[] = []
    let totalCount: number | undefined
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const params = new URLSearchParams({
        index: String(page * PAGE_SIZE),
        pageSize: String(PAGE_SIZE)
      })
      if (gameVersion) params.set('gameVersion', gameVersion)
      if (loaderId !== undefined) params.set('modLoaderType', String(loaderId))
      const raw = await requestJson(
        `${API_BASE}/mods/${id}/files?${params.toString()}`,
        'versions',
        context
      )
      if (!isRecord(raw) || !Array.isArray(raw.data)) throw invalidResponse()
      const pagination = isRecord(raw.pagination) ? raw.pagination : undefined
      if (pagination) totalCount = readInteger(pagination.totalCount) ?? totalCount
      collected.push(...raw.data)
      if (raw.data.length < PAGE_SIZE) break
      if (totalCount !== undefined && collected.length >= totalCount) break
      if (collected.length >= MAX_VERSIONS) break
    }
    const versions: ResourceVersionSummary[] = []
    for (const entry of collected.slice(0, MAX_VERSIONS)) {
      const mapped = mapFileVersion(entry, id)
      if (mapped) versions.push(mapped)
    }
    versions.sort((left, right) => publishedTime(right) - publishedTime(left))
    return versions
  }

  async getVersion(
    projectId: string,
    versionId: string,
    _kind: ResourceKind,
    context: ProviderContext
  ): Promise<ResourceVersionSummary> {
    if (!this.available(context)) throw missingKey()
    const id = requireNumericId(projectId, 'projectId')
    const fileId = requireNumericId(versionId, 'versionId')
    const raw = await requestJson(`${API_BASE}/mods/${id}/files/${fileId}`, 'version', context)
    if (!isRecord(raw) || !isRecord(raw.data)) throw invalidResponse()
    const modId = readId(raw.data.modId)
    if (modId !== id) {
      throw businessError('RESOURCE_NOT_FOUND', {
        message: '该版本不属于请求的资源。',
        context: { provider: PROVIDER_ID, reason: 'version-project-mismatch' }
      })
    }
    const mapped = mapFileVersion(raw.data, id)
    if (!mapped) throw invalidResponse()
    return mapped
  }
}
