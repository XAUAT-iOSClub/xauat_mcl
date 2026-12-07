import { release } from 'node:os'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LibraryInfo, Version, type Platform, type ResolvedVersion } from '@xmcl/core'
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

export const VERSION_MANIFEST_URL =
  'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
export const FABRIC_META_URL = 'https://meta.fabricmc.net'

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

interface VersionManifestEntry {
  id: string
  type: string
  url: string
  releaseTime: string
}

interface VersionManifest {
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

interface MojangVersionJson {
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

interface FabricProfileJson {
  id: string
  inheritsFrom: string
  mainClass: string
  libraries: Array<{ name: string; url: string }>
}

interface AssetIndexJson {
  objects?: Record<string, { hash: string; size: number }>
  virtual?: boolean
  map_to_resources?: boolean
}

export interface GameProvisionOptions {
  gameRoot: string
  minecraftVersion: string
  fabricLoader: string
  strategy: DownloadStrategy
  mirrorBase: string | null
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  timeoutMs?: number
  onProgress?: (update: DownloadProgressUpdate) => void
  platform?: GamePlatform
  log?: (event: string, fields?: Record<string, unknown>) => void
}

export interface GameProvisionResult {
  version: ResolvedVersion
  fabricVersionId: string
  javaMajor: number
  fileCount: number
  sources: DownloadSourceId[]
}

function validateManifest(value: unknown): VersionManifest {
  if (!value || typeof value !== 'object') {
    throw businessError('DOWNLOAD_FAILED', { message: '无法解析游戏版本清单。', stage: 'install' })
  }
  const manifest = value as VersionManifest
  if (!Array.isArray(manifest.versions)) {
    throw businessError('DOWNLOAD_FAILED', { message: '游戏版本清单格式无效。', stage: 'install' })
  }
  return manifest
}

function validateVersionJson(value: unknown, expectedId: string): MojangVersionJson {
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

function validateFabricProfile(value: unknown, minecraftVersion: string): FabricProfileJson {
  const profile = value as FabricProfileJson
  if (
    !profile ||
    typeof profile !== 'object' ||
    typeof profile.id !== 'string' ||
    profile.inheritsFrom !== minecraftVersion ||
    typeof profile.mainClass !== 'string' ||
    !Array.isArray(profile.libraries) ||
    profile.libraries.some(
      (library) => typeof library?.name !== 'string' || typeof library?.url !== 'string'
    )
  ) {
    throw businessError('PACK_UNSUPPORTED', {
      message: 'Fabric 加载器元数据无效或与游戏版本不匹配。',
      stage: 'install',
      context: { minecraftVersion }
    })
  }
  return profile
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

function nativeClassifierKeys(platform: GamePlatform): string[] {
  if (platform.name === 'windows') {
    if (platform.arch === 'x86') return ['natives-windows-32', 'natives-windows']
    return ['natives-windows-64', 'natives-windows', `natives-windows-${platform.arch}`]
  }
  if (platform.name === 'osx') {
    if (platform.arch === 'arm64') return ['natives-macos-arm64', 'natives-macos']
    return ['natives-macos', 'natives-macos-x64']
  }
  return ['natives-linux', `natives-linux-${platform.arch}`]
}

function downloadCandidates(
  url: string,
  mirrorBase: string | null,
  versionId: string
): { official: string[]; mirror: string[] } {
  const mirror = mirrorUrlFor(url, mirrorBase, { versionId })
  return { official: [url], mirror: mirror ? [mirror] : [] }
}

const DEFAULT_METADATA_TIMEOUT_MS = 30_000

class MetadataTimeoutError extends Error {
  constructor() {
    super('metadata request timed out')
  }
}

async function fetchWithinDeadline(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ status: number; ok: boolean; text: string }> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = (): void => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetchImpl(url, { signal: controller.signal, redirect: 'follow' })
    // Keep the deadline armed while the body is consumed; a stalled response
    // body must not hang metadata provisioning after headers arrive.
    const text = response.ok ? await response.text() : ''
    return { status: response.status, ok: response.ok, text }
  } catch (error) {
    if (timedOut) throw new MetadataTimeoutError()
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function fetchJson(
  url: string,
  options: {
    mirrorBase: string | null
    fetchImpl: typeof fetch
    timeoutMs: number
    signal?: AbortSignal
    versionId?: string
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
        options.signal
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

async function fetchSha1Sidecar(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string> {
  let result: { status: number; ok: boolean; text: string }
  try {
    result = await fetchWithinDeadline(fetchImpl, url, timeoutMs, signal)
  } catch (error) {
    if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    const timedOut = error instanceof MetadataTimeoutError
    throw businessError('DOWNLOAD_FAILED', {
      message: timedOut
        ? '获取 Fabric 依赖校验信息超时，请检查网络后重试。'
        : '无法获取 Fabric 依赖的校验信息，已停止安装。',
      stage: 'install',
      context: { url, status: 0, timedOut }
    })
  }
  if (!result.ok) {
    throw businessError('DOWNLOAD_FAILED', {
      message: '无法获取 Fabric 依赖的校验信息，已停止安装。',
      stage: 'install',
      context: { url, status: result.status }
    })
  }
  const text = result.text.trim()
  const match = /^[0-9a-f]{40}/i.exec(text)
  if (!match) {
    throw businessError('DOWNLOAD_FAILED', {
      message: 'Fabric 依赖校验信息格式无效。',
      stage: 'install',
      context: { url }
    })
  }
  return match[0].toLowerCase()
}

export async function provisionGameFiles(
  options: GameProvisionOptions
): Promise<GameProvisionResult> {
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

  const fabricUrl = `${FABRIC_META_URL}/v2/versions/loader/${encodeURIComponent(options.minecraftVersion)}/${encodeURIComponent(options.fabricLoader)}/profile/json`
  const fabricRaw = await fetchJson(fabricUrl, {
    mirrorBase: options.mirrorBase,
    fetchImpl,
    signal,
    timeoutMs: metadataTimeoutMs
  })
  const fabricProfile = validateFabricProfile(fabricRaw, options.minecraftVersion)

  await ensureDirectory(versionRoot)
  const minecraftVersionDir = join(versionRoot, options.minecraftVersion)
  await writeJsonAtomic(join(minecraftVersionDir, `${options.minecraftVersion}.json`), versionJson)
  const fabricVersionDir = join(versionRoot, fabricProfile.id)
  await writeJsonAtomic(join(fabricVersionDir, `${fabricProfile.id}.json`), fabricProfile)

  const files: DownloadRequest[] = []
  const plannedPaths = new Set<string>()
  const pushFile = (request: DownloadRequest): void => {
    if (plannedPaths.has(request.destination)) return
    plannedPaths.add(request.destination)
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
      for (const key of nativeClassifierKeys(platform)) {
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

  for (const library of fabricProfile.libraries) {
    let mavenPath: string
    try {
      mavenPath = LibraryInfo.resolve(library.name).path
    } catch {
      throw businessError('PACK_UNSUPPORTED', {
        message: 'Fabric 依赖坐标无效。',
        stage: 'install',
        context: { library: library.name }
      })
    }
    const normalized = normalizePackPath(mavenPath)
    const destination = join(options.gameRoot, 'libraries', ...normalized.split('/'))
    if (plannedPaths.has(destination)) continue
    const baseUrl = library.url.endsWith('/') ? library.url : `${library.url}/`
    const url = `${baseUrl}${normalized}`
    const sha1 = await fetchSha1Sidecar(`${url}.sha1`, fetchImpl, metadataTimeoutMs, signal)
    pushFile({
      id: `fabric-library:${normalized}`,
      destination,
      sources: { official: [url], mirror: [] },
      expected: { sha1 }
    })
  }

  const assetIndex = versionJson.assetIndex
  if (!assetIndex?.sha1) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '游戏资源索引缺少校验值。',
      stage: 'install',
      context: { version: options.minecraftVersion }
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

  log('game.provision.plan', {
    files: files.length,
    minecraftVersion: options.minecraftVersion,
    fabricLoader: options.fabricLoader
  })
  const outcomes = await downloadFiles(files, {
    strategy: options.strategy,
    signal,
    fetchImpl,
    timeoutMs: options.timeoutMs,
    onProgress: options.onProgress
  })

  let resolved: ResolvedVersion
  try {
    resolved = await Version.parse(options.gameRoot, fabricProfile.id, toXmclPlatform(platform))
  } catch (error) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '无法解析已安装的游戏版本。',
      stage: 'install',
      context: { reason: errorFromUnknown(error, 'PACK_UNSUPPORTED').code }
    })
  }
  if (!resolved.mainClass || resolved.libraries.length === 0) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '游戏版本解析结果不完整。',
      stage: 'install'
    })
  }
  const javaMajor = resolved.javaVersion?.majorVersion ?? 25
  return {
    version: resolved,
    fabricVersionId: fabricProfile.id,
    javaMajor,
    fileCount: files.length,
    sources: [...new Set(outcomes.map((outcome) => outcome.source))]
  }
}
