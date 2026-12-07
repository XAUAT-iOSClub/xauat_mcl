import { join } from 'node:path'
import type { ProfileTextures } from '../../shared/dto'
import { businessError } from '../../shared/errors'
import { readJsonFile, writeJsonAtomic } from '../fs/atomic'

export const MAX_TEXTURE_BYTES = 256 * 1024
export const DEFAULT_TEXTURE_TIMEOUT_MS = 10_000
export const DEFAULT_TEXTURE_CACHE_TTL_MS = 30 * 60 * 1000

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const HEX_UUID_PATTERN = /^[0-9a-f]{32}$/i
const IPV4_PATTERN = /^\d{1,3}(?:\.\d{1,3}){3}$/

interface YggdrasilProperty {
  name?: unknown
  value?: unknown
}

interface YggdrasilProfileResponse {
  id?: unknown
  properties?: unknown
}

interface DecodedTexturesPayload {
  textures?: {
    SKIN?: {
      url?: unknown
      metadata?: {
        model?: unknown
      }
    }
    CAPE?: {
      url?: unknown
    }
  }
}

interface CachedProfileTextures {
  profileId: string
  model: 'classic' | 'slim'
  skinDataUrl?: string
  capeDataUrl?: string
  fetchedAt: string
}

export interface FetchProfileTexturesOptions {
  endpoint: string
  allowedOrigin: string
  profileId: string
  skinsDir: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  cacheTtlMs?: number
  now?: () => number
}

export function normalizeProfileUuid(profileId: string): string {
  const normalized = profileId.trim().replace(/-/g, '').toLowerCase()
  if (!HEX_UUID_PATTERN.test(normalized)) {
    throw businessError('INVALID_INPUT', { context: { field: 'profileId' } })
  }
  return normalized
}

export function isAllowedTextureUrl(candidate: string, allowedOrigin: string): boolean {
  let target: URL
  let origin: URL
  try {
    target = new URL(candidate)
    origin = new URL(allowedOrigin)
  } catch {
    return false
  }
  if (target.protocol !== 'https:') return false
  if (target.username || target.password) return false
  const host = target.hostname.toLowerCase()
  const baseHost = origin.hostname.toLowerCase()
  if (!host || !baseHost) return false
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return false
  if (IPV4_PATTERN.test(host) || host.includes(':')) return false
  return host === baseHost || host.endsWith(`.${baseHost}`)
}

export function isValidPngBuffer(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_MAGIC.length) return false
  for (let index = 0; index < PNG_MAGIC.length; index += 1) {
    if (bytes[index] !== PNG_MAGIC[index]) return false
  }
  return true
}

function parseCachedRecord(value: unknown, expectedId: string): CachedProfileTextures | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.profileId !== 'string') return null
  if (record.profileId.replace(/-/g, '').toLowerCase() !== expectedId) return null
  if (record.model !== 'classic' && record.model !== 'slim') return null
  if (typeof record.fetchedAt !== 'string' || Number.isNaN(Date.parse(record.fetchedAt))) {
    return null
  }
  const skinDataUrl =
    typeof record.skinDataUrl === 'string' &&
    record.skinDataUrl.startsWith('data:image/png;base64,')
      ? record.skinDataUrl
      : undefined
  const capeDataUrl =
    typeof record.capeDataUrl === 'string' &&
    record.capeDataUrl.startsWith('data:image/png;base64,')
      ? record.capeDataUrl
      : undefined
  return {
    profileId: record.profileId,
    model: record.model,
    ...(skinDataUrl ? { skinDataUrl } : {}),
    ...(capeDataUrl ? { capeDataUrl } : {}),
    fetchedAt: record.fetchedAt
  }
}

async function readBoundedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader) {
    const declared = Number(lengthHeader)
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw businessError('DOWNLOAD_HASH_MISMATCH', {
        message: '贴图文件超过允许的大小限制。'
      })
    }
  }

  if (!response.body) {
    const buffer = new Uint8Array(await response.arrayBuffer())
    if (buffer.byteLength > maxBytes) {
      throw businessError('DOWNLOAD_HASH_MISMATCH', {
        message: '贴图文件超过允许的大小限制。'
      })
    }
    return buffer
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw businessError('DOWNLOAD_HASH_MISMATCH', {
          message: '贴图文件超过允许的大小限制。'
        })
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

async function downloadPngDataUrl(
  url: string,
  allowedOrigin: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<string> {
  if (!isAllowedTextureUrl(url, allowedOrigin)) {
    throw businessError('DOWNLOAD_HASH_MISMATCH', {
      message: '贴图地址不在允许的皮肤站域名范围内。'
    })
  }
  const response = await fetchImpl(url, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!response.ok) {
    throw businessError('AUTH_NETWORK', {
      message: '下载皮肤或披风贴图失败。',
      context: { status: response.status }
    })
  }
  if (response.url && !isAllowedTextureUrl(response.url, allowedOrigin)) {
    throw businessError('DOWNLOAD_HASH_MISMATCH', {
      message: '贴图重定向目标不在允许的皮肤站域名范围内。'
    })
  }
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (
    contentType.length > 0 &&
    !contentType.includes('image/png') &&
    !contentType.includes('application/octet-stream')
  ) {
    throw businessError('DOWNLOAD_HASH_MISMATCH', {
      message: '贴图响应类型不是有效的 PNG 图片。'
    })
  }
  const bytes = await readBoundedBytes(response, MAX_TEXTURE_BYTES)
  if (!isValidPngBuffer(bytes)) {
    throw businessError('DOWNLOAD_HASH_MISMATCH', {
      message: '贴图文件不是有效的 PNG 格式。'
    })
  }
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

export async function fetchProfileTextures(
  options: FetchProfileTexturesOptions
): Promise<ProfileTextures> {
  const normalizedUuid = normalizeProfileUuid(options.profileId)
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TEXTURE_TIMEOUT_MS
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_TEXTURE_CACHE_TTL_MS
  const now = options.now ?? Date.now
  const cacheFile = join(options.skinsDir, `${normalizedUuid}.json`)

  const existing = await readJsonFile(cacheFile)
  const cached = existing.ok ? parseCachedRecord(existing.value, normalizedUuid) : null
  if (cached && now() - Date.parse(cached.fetchedAt) < cacheTtlMs) {
    return { ...cached, profileId: options.profileId, fromCache: true }
  }

  const baseEndpoint = options.endpoint.replace(/\/+$/, '')
  const profileUrl = `${baseEndpoint}/sessionserver/session/minecraft/profile/${normalizedUuid}`

  try {
    const response = await fetchImpl(profileUrl, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) {
      throw businessError('AUTH_NETWORK', {
        message: '获取角色贴图元数据失败。',
        context: { status: response.status }
      })
    }
    const payload = (await response.json()) as YggdrasilProfileResponse
    const properties = Array.isArray(payload.properties)
      ? (payload.properties as YggdrasilProperty[])
      : []
    const texturesProp = properties.find(
      (item) => item?.name === 'textures' && typeof item.value === 'string'
    )

    let model: 'classic' | 'slim' = 'classic'
    let skinUrl: string | undefined
    let capeUrl: string | undefined

    if (texturesProp && typeof texturesProp.value === 'string') {
      const decodedText = Buffer.from(texturesProp.value, 'base64').toString('utf8')
      const decoded = JSON.parse(decodedText) as DecodedTexturesPayload
      const skin = decoded.textures?.SKIN
      if (skin?.metadata?.model === 'slim') model = 'slim'
      if (typeof skin?.url === 'string' && skin.url.trim().length > 0) {
        skinUrl = skin.url.trim()
      }
      const cape = decoded.textures?.CAPE
      if (typeof cape?.url === 'string' && cape.url.trim().length > 0) {
        capeUrl = cape.url.trim()
      }
    }

    const skinDataUrl = skinUrl
      ? await downloadPngDataUrl(skinUrl, options.allowedOrigin, fetchImpl, timeoutMs)
      : undefined
    const capeDataUrl = capeUrl
      ? await downloadPngDataUrl(capeUrl, options.allowedOrigin, fetchImpl, timeoutMs)
      : undefined

    const fetchedAt = new Date(now()).toISOString()
    const record: CachedProfileTextures = {
      profileId: options.profileId,
      model,
      ...(skinDataUrl ? { skinDataUrl } : {}),
      ...(capeDataUrl ? { capeDataUrl } : {}),
      fetchedAt
    }

    await writeJsonAtomic(cacheFile, record).catch(() => undefined)
    return { ...record, fromCache: false }
  } catch (error) {
    if (cached) {
      return { ...cached, profileId: options.profileId, fromCache: true }
    }
    throw error
  }
}
