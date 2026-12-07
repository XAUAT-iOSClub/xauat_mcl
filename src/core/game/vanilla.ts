import { release } from 'node:os'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Version, type Platform, type ResolvedVersion } from '@xmcl/core'
import type { DownloadStrategy } from '../../shared/dto'
import { businessError, errorFromUnknown } from '../../shared/errors'
import type {
  DownloadProgressUpdate,
  DownloadRequest,
  DownloadSourceId
} from '../download/downloader'
import { downloadFiles } from '../download/downloader'
import { mirrorUrlFor } from '../download/mirror'
import { normalizeArch } from '../java/detect'
import { ensureDirectory, writeJsonAtomic } from '../fs/atomic'
import { normalizePackPath } from '../fs/paths'
import { isSafePathSegment } from '../../shared/paths'

export const VERSION_MANIFEST_URL =
  'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'

export interface GamePlatform {
  name: 'windows' | 'osx' | 'linux'
  version: string
  arch: string
  systemArch: string
}

export function currentPlatform(): GamePlatform {
  const name: GamePlatform['name'] =
    process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux'
  return {
    name,
    version: release(),
    arch: normalizeArch(process.arch),
    systemArch: normalizeArch(process.arch)
  }
}

export function toXmclPlatform(platform: GamePlatform): Platform {
  return {
    name: platform.name,
    version: platform.version,
    arch: platform.name === 'windows' ? platform.arch : platform.arch === 'arm64' ? 'arm64' : 'x64'
  }
}

export interface VersionManifestEntry {
  id: string
  type: string
  url: string
  releaseTime: string
}

export interface VersionManifest {
  latest?: { release?: string; snapshot?: string }
  versions?: VersionManifestEntry[]
}

interface MojangRule {
  action: 'allow' | 'disallow'
  os?: {
    name?: string
    arch?: string
    version?: string
  }
  features?: Record<string, boolean>
}

interface MojangLibrary {
  name: string
  rules?: MojangRule[]
  downloads?: {
    artifact?: {
      path: string
      url: string
      sha1?: string
      size?: number
    }
    classifiers?: Record<string, { path: string; url: string; sha1?: string; size?: number }>
  }
  natives?: Record<string, string>
  extract?: { exclude?: string[] }
}

export interface MojangVersionJson {
  id: string
  type?: string
  inheritsFrom?: string
  mainClass?: string
  libraries?: MojangLibrary[]
  downloads?: {
    client?: { url: string; sha1?: string; size?: number }
  }
  assetIndex?: {
    id: string
    url: string
    sha1?: string
    size?: number
    totalSize?: number
  }
  assets?: string
  javaVersion?: { majorVersion?: number; component?: string }
}

interface AssetIndexJson {
  objects?: Record<string, { hash: string; size: number }>
  virtual?: boolean
  map_to_resources?: boolean
}

export function validateManifest(value: unknown): VersionManifest {
  if (!value || typeof value !== 'object') {
    throw businessError('DOWNLOAD_FAILED', { message: '无法解析游戏版本清单。', stage: 'install' })
  }
  const manifest = value as VersionManifest
  if (!Array.isArray(manifest.versions)) {
    throw businessError('DOWNLOAD_FAILED', { message: '游戏版本清单格式无效。', stage: 'install' })
  }
  return manifest
}

export function validateVersionJson(value: unknown, expectedId: string): MojangVersionJson {
  const json = value as MojangVersionJson
  if (
    !json ||
    typeof json !== 'object' ||
    json.id !== expectedId ||
    typeof json.mainClass !== 'string' ||
    !json.downloads?.client?.url ||
    !json.assetIndex?.url ||
    !Array.isArray(json.libraries)
  ) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '游戏版本元数据不完整，暂不支持该版本。',
      stage: 'install',
      context: { version: expectedId }
    })
  }
  if (json.inheritsFrom) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '暂不支持继承式的原版版本元数据。',
      stage: 'install',
      context: { version: expectedId }
    })
  }
  return json
}

function osNameMatches(ruleName: string | undefined, platform: GamePlatform): boolean {
  if (!ruleName) return true
  if (ruleName === 'osx') return platform.name === 'osx'
  return ruleName === platform.name
}

function ruleMatches(
  rule: MojangRule,
  platform: GamePlatform,
  features: Record<string, boolean>
): boolean {
  if (rule.os) {
    if (rule.os.name && !osNameMatches(rule.os.name, platform)) return false
    if (
      rule.os.arch &&
      normalizeArch(rule.os.arch) !== platform.arch &&
      rule.os.arch !== platform.systemArch
    )
      return false
    if (rule.os.version) {
      try {
        if (!new RegExp(rule.os.version).test(platform.version)) return false
      } catch {
        return false
      }
    }
  }
  if (rule.features) {
    for (const [name, required] of Object.entries(rule.features)) {
      if (Boolean(features[name]) !== required) return false
    }
  }
  return true
}

export function rulesAllow(
  rules: MojangRule[] | undefined,
  platform: GamePlatform,
  features: Record<string, boolean> = {}
): boolean {
  if (!rules || rules.length === 0) return true
  let allowed = false
  for (const rule of rules) {
    if (ruleMatches(rule, platform, features)) {
      allowed = rule.action === 'allow'
    }
  }
  return allowed
}

export function nativeClassifierKeys(
  platform: GamePlatform,
  natives?: Record<string, string>
): string[] {
  if (natives) {
    const mapped = natives[platform.name]
    if (!mapped) return []
    if (platform.arch === 'arm64') {
      const arm = mapped.replace(/\$\{arch\}/g, 'arm64')
      // Older metadata only published the x64 classifier; arm64 systems may
      // still run an x64 runtime, so keep the legacy key as a fallback.
      const legacy = mapped.replace(/\$\{arch\}/g, '64')
      return arm === legacy ? [arm] : [arm, legacy]
    }
    const arch = platform.arch === 'x86' ? '32' : '64'
    return [mapped.replace(/\$\{arch\}/g, arch)]
  }
  if (platform.name === 'windows') {
    if (platform.arch === 'x86') return ['natives-windows-32', 'natives-windows']
    return ['natives-windows-64', 'natives-windows', `natives-windows-${platform.arch}`]
  }
  if (platform.name === 'osx') {
    if (platform.arch === 'arm64') {
      return ['natives-macos-arm64', 'natives-macos', 'natives-macos-x64', 'natives-osx']
    }
    return ['natives-macos', 'natives-macos-x64', 'natives-osx']
  }
  if (platform.arch === 'arm64') return ['natives-linux-arm64', 'natives-linux']
  return ['natives-linux', `natives-linux-${platform.arch}`]
}

export function downloadCandidates(
  url: string,
  mirrorBase: string | null,
  versionId: string
): { official: string[]; mirror: string[] } {
  const mirror = mirrorUrlFor(url, mirrorBase, { versionId })
  return { official: [url], mirror: mirror ? [mirror] : [] }
}

const DEFAULT_METADATA_TIMEOUT_MS = 30_000
const MAX_METADATA_REDIRECTS = 5

export class MetadataTimeoutError extends Error {
  constructor() {
    super('metadata request timed out')
  }
}

function requireHttps(url: string, reason: string): URL {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw businessError('DOWNLOAD_FAILED', {
      message: '元数据地址无效。',
      stage: 'install',
      context: { reason, url }
    })
  }
  if (parsed.protocol !== 'https:') {
    throw businessError('DOWNLOAD_FAILED', {
      message: '元数据请求必须使用 HTTPS。',
      stage: 'install',
      context: { reason, url }
    })
  }
  return parsed
}

async function readLimitedBody(
  response: Response,
  controller: AbortController,
  url: string,
  maxBytes: number
): Promise<string> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw businessError('DOWNLOAD_FAILED', {
      message: '元数据响应超出大小限制。',
      stage: 'install',
      context: { url, maxBytes }
    })
  }
  if (!response.body) {
    const body = Buffer.from(await response.arrayBuffer())
    if (body.length > maxBytes) {
      throw businessError('DOWNLOAD_FAILED', {
        message: '元数据响应超出大小限制。',
        stage: 'install',
        context: { url, maxBytes }
      })
    }
    return body.toString('utf8')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > maxBytes) {
        await reader.cancel().catch(() => undefined)
        controller.abort()
        throw businessError('DOWNLOAD_FAILED', {
          message: '元数据响应超出大小限制。',
          stage: 'install',
          context: { url, maxBytes }
        })
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function fetchWithinDeadline(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  maxBytes = 32 * 1024 * 1024
): Promise<{ status: number; ok: boolean; text: string }> {
  if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = (): void => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    let current = requireHttps(url, 'insecure-url')
    let response: Response | undefined
    for (let redirectCount = 0; ; redirectCount += 1) {
      response = await fetchImpl(current.toString(), {
        signal: controller.signal,
        redirect: 'manual'
      })
      if (
        response.status !== 301 &&
        response.status !== 302 &&
        response.status !== 303 &&
        response.status !== 307 &&
        response.status !== 308
      ) {
        break
      }
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (!location || redirectCount >= MAX_METADATA_REDIRECTS) {
        return { status: response.status, ok: false, text: '' }
      }
      let next: URL
      try {
        next = new URL(location, current)
      } catch {
        throw businessError('DOWNLOAD_FAILED', {
          message: '元数据重定向地址无效。',
          stage: 'install',
          context: { reason: 'invalid-redirect', status: response.status }
        })
      }
      current = requireHttps(next.toString(), 'insecure-redirect')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      return { status: response.status, ok: false, text: '' }
    }
    return {
      status: response.status,
      ok: true,
      text: await readLimitedBody(response, controller, current.toString(), maxBytes)
    }
  } catch (error) {
    if (timedOut) throw new MetadataTimeoutError()
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export async function fetchJson(
  url: string,
  options: {
    mirrorBase: string | null
    fetchImpl: typeof fetch
    timeoutMs: number
    signal?: AbortSignal
    versionId?: string
    maxBytes?: number
  }
): Promise<unknown> {
  const candidates: string[] = [url]
  const mirror = mirrorUrlFor(url, options.mirrorBase, { versionId: options.versionId })
  if (mirror) candidates.push(mirror)
  let lastStatus: number | undefined
  let lastReason: string | undefined
  for (const candidate of candidates) {
    if (options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    try {
      const result = await fetchWithinDeadline(
        options.fetchImpl,
        candidate,
        options.timeoutMs,
        options.signal,
        options.maxBytes
      )
      if (!result.ok) {
        lastStatus = result.status
        lastReason = `http-${result.status}`
        continue
      }
      try {
        return JSON.parse(result.text) as unknown
      } catch {
        lastReason = 'invalid-json'
      }
    } catch (error) {
      if (options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
      lastReason = error instanceof MetadataTimeoutError ? 'timeout' : 'network'
    }
  }
  const timedOut = lastReason === 'timeout'
  throw businessError('DOWNLOAD_FAILED', {
    message: timedOut
      ? '获取游戏元数据超时，请检查网络后重试。'
      : '获取游戏元数据失败，请检查网络后重试。',
    stage: 'install',
    context: {
      url,
      status: lastStatus ?? 0,
      reason: lastReason ?? 'unknown',
      timedOut
    }
  })
}

export async function fetchSha1Sidecar(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string> {
  let result: { status: number; ok: boolean; text: string }
  try {
    result = await fetchWithinDeadline(fetchImpl, url, timeoutMs, signal, 4096)
  } catch (error) {
    if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    const timedOut = error instanceof MetadataTimeoutError
    throw businessError('DOWNLOAD_FAILED', {
      message: timedOut
        ? '获取依赖校验信息超时，请检查网络后重试。'
        : '无法获取依赖的校验信息，已停止安装。',
      stage: 'install',
      context: { url, status: 0, timedOut }
    })
  }
  if (!result.ok) {
    throw businessError('DOWNLOAD_FAILED', {
      message: '无法获取依赖的校验信息，已停止安装。',
      stage: 'install',
      context: { url, status: result.status }
    })
  }
  const text = result.text.trim()
  const match = /^[0-9a-f]{40}/i.exec(text)
  if (!match) {
    throw businessError('DOWNLOAD_FAILED', {
      message: '依赖校验信息格式无效。',
      stage: 'install',
      context: { url }
    })
  }
  return match[0].toLowerCase()
}

export interface VanillaProvisionOptions {
  gameRoot: string
  minecraftVersion: string
  strategy: DownloadStrategy
  mirrorBase: string | null
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  timeoutMs?: number
  onProgress?: (update: DownloadProgressUpdate) => void
  platform?: GamePlatform
  log?: (event: string, fields?: Record<string, unknown>) => void
}

export interface VanillaProvisionResult {
  versionJson: MojangVersionJson
  version: ResolvedVersion
  javaMajor?: number
  fileCount: number
  sources: DownloadSourceId[]
}

export async function provisionVanilla(
  options: VanillaProvisionOptions
): Promise<VanillaProvisionResult> {
  if (!isSafePathSegment(options.minecraftVersion)) {
    throw businessError('INVALID_INPUT', { context: { field: 'minecraftVersion' } })
  }
  const fetchImpl = options.fetchImpl ?? fetch
  const platform = options.platform ?? currentPlatform()
  const signal = options.signal
  const log = options.log ?? ((): void => undefined)
  const versionRoot = join(options.gameRoot, 'versions')
  const metadataTimeoutMs = options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS

  const manifestRaw = await fetchJson(VERSION_MANIFEST_URL, {
    mirrorBase: options.mirrorBase,
    fetchImpl,
    signal,
    timeoutMs: metadataTimeoutMs
  })
  const manifest = validateManifest(manifestRaw)
  const versionEntry = manifest.versions?.find((entry) => entry.id === options.minecraftVersion)
  if (!versionEntry) {
    throw businessError('PACK_UNSUPPORTED', {
      message: `未找到 Minecraft ${options.minecraftVersion} 的官方元数据。`,
      stage: 'install',
      context: { minecraftVersion: options.minecraftVersion }
    })
  }
  const versionJsonRaw = await fetchJson(versionEntry.url, {
    mirrorBase: options.mirrorBase,
    fetchImpl,
    signal,
    timeoutMs: metadataTimeoutMs,
    versionId: options.minecraftVersion
  })
  const versionJson = validateVersionJson(versionJsonRaw, options.minecraftVersion)

  await ensureDirectory(versionRoot)
  const minecraftVersionDir = join(versionRoot, options.minecraftVersion)
  await writeJsonAtomic(join(minecraftVersionDir, `${options.minecraftVersion}.json`), versionJson)

  const files: DownloadRequest[] = []
  const plannedPaths = new Set<string>()
  const pushFile = (request: DownloadRequest): void => {
    // Windows resolves these paths case-insensitively; two metadata paths that
    // differ only by case would otherwise race on the same file.
    const key =
      platform.name === 'windows' ? request.destination.toLowerCase() : request.destination
    if (plannedPaths.has(key)) return
    plannedPaths.add(key)
    files.push(request)
  }

  const client = versionJson.downloads?.client
  if (!client?.sha1) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '游戏客户端下载信息缺少校验值。',
      stage: 'install',
      context: { version: options.minecraftVersion }
    })
  }
  pushFile({
    id: `minecraft-client:${options.minecraftVersion}`,
    destination: join(minecraftVersionDir, `${options.minecraftVersion}.jar`),
    sources: downloadCandidates(client.url, options.mirrorBase, options.minecraftVersion),
    expected: { sha1: client.sha1, ...(client.size ? { size: client.size } : {}) }
  })

  for (const library of versionJson.libraries ?? []) {
    if (!rulesAllow(library.rules, platform)) continue
    const artifact = library.downloads?.artifact
    if (artifact?.url && artifact.path && artifact.sha1) {
      const normalized = normalizePackPath(artifact.path)
      pushFile({
        id: `library:${normalized}`,
        destination: join(options.gameRoot, 'libraries', ...normalized.split('/')),
        sources: downloadCandidates(artifact.url, options.mirrorBase, options.minecraftVersion),
        expected: { sha1: artifact.sha1, ...(artifact.size ? { size: artifact.size } : {}) }
      })
    }
    const classifiers = library.downloads?.classifiers
    if (classifiers) {
      for (const key of nativeClassifierKeys(platform, library.natives)) {
        const native = classifiers[key]
        if (!native?.url || !native.path || !native.sha1) continue
        const normalized = normalizePackPath(native.path)
        pushFile({
          id: `native:${normalized}`,
          destination: join(options.gameRoot, 'libraries', ...normalized.split('/')),
          sources: downloadCandidates(native.url, options.mirrorBase, options.minecraftVersion),
          expected: { sha1: native.sha1, ...(native.size ? { size: native.size } : {}) }
        })
        break
      }
    }
  }

  const assetIndex = versionJson.assetIndex
  if (!assetIndex?.sha1) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '游戏资源索引缺少校验值。',
      stage: 'install',
      context: { version: options.minecraftVersion }
    })
  }
  if (!isSafePathSegment(assetIndex.id)) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '游戏资源索引 ID 不安全。',
      stage: 'install',
      context: { assetIndex: assetIndex.id }
    })
  }
  const assetIndexPath = join(options.gameRoot, 'assets', 'indexes', `${assetIndex.id}.json`)
  await downloadFiles(
    [
      {
        id: `asset-index:${assetIndex.id}`,
        destination: assetIndexPath,
        sources: downloadCandidates(assetIndex.url, options.mirrorBase, options.minecraftVersion),
        expected: { sha1: assetIndex.sha1, ...(assetIndex.size ? { size: assetIndex.size } : {}) }
      }
    ],
    {
      strategy: options.strategy,
      signal,
      fetchImpl,
      timeoutMs: options.timeoutMs
    }
  )

  const assetIndexRaw = JSON.parse(await readFile(assetIndexPath, 'utf8')) as AssetIndexJson
  if (!assetIndexRaw.objects || assetIndexRaw.virtual || assetIndexRaw.map_to_resources) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '暂不支持该版本的旧式资源索引。',
      stage: 'install',
      context: { assetIndex: assetIndex.id }
    })
  }
  const objectHashes = new Set<string>()
  for (const [name, object] of Object.entries(assetIndexRaw.objects)) {
    if (!object || typeof object.hash !== 'string' || !/^[0-9a-f]{40}$/i.test(object.hash)) {
      throw businessError('PACK_UNSUPPORTED', {
        message: '游戏资源索引包含无效条目。',
        stage: 'install',
        context: { asset: name }
      })
    }
    if (objectHashes.has(object.hash)) continue
    objectHashes.add(object.hash)
    const prefix = object.hash.slice(0, 2)
    const officialUrl = `https://resources.download.minecraft.net/${prefix}/${object.hash}`
    pushFile({
      id: `asset:${object.hash}`,
      destination: join(options.gameRoot, 'assets', 'objects', prefix, object.hash),
      sources: downloadCandidates(officialUrl, options.mirrorBase, options.minecraftVersion),
      expected: {
        sha1: object.hash,
        ...(typeof object.size === 'number' ? { size: object.size } : {})
      }
    })
  }

  log('game.vanilla.plan', {
    files: files.length,
    minecraftVersion: options.minecraftVersion
  })
  const outcomes = await downloadFiles(files, {
    strategy: options.strategy,
    signal,
    fetchImpl,
    timeoutMs: options.timeoutMs,
    onProgress: options.onProgress
  })

  let version: ResolvedVersion
  try {
    version = await Version.parse(
      options.gameRoot,
      options.minecraftVersion,
      toXmclPlatform(platform)
    )
  } catch (error) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '无法解析已安装的原版游戏版本。',
      stage: 'install',
      context: { reason: errorFromUnknown(error, 'PACK_UNSUPPORTED').code }
    })
  }
  if (!version.mainClass || version.libraries.length === 0) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '原版游戏版本解析结果不完整。',
      stage: 'install'
    })
  }
  return {
    versionJson,
    version,
    ...(versionJson.javaVersion?.majorVersion !== undefined
      ? { javaMajor: versionJson.javaVersion.majorVersion }
      : {}),
    fileCount: files.length,
    sources: [...new Set(outcomes.map((outcome) => outcome.source))]
  }
}
