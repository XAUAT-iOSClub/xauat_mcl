import { businessError } from '../../shared/errors'
import { DEFAULT_ZIP_LIMITS, listZipEntries, readZipEntryText } from '../fs/extract'
import { normalizePackPath } from '../fs/paths'

export type EnvironmentSupport = 'required' | 'optional' | 'unsupported'

export interface MrpackFile {
  path: string
  hashes: {
    sha1: string
    sha512: string
  }
  env: {
    client: EnvironmentSupport
    server: EnvironmentSupport
  }
  downloads: string[]
  fileSize: number
}

export interface MrpackIndex {
  formatVersion: 1
  game: 'minecraft'
  versionId: string
  name: string
  summary?: string
  files: MrpackFile[]
  dependencies: {
    minecraft: string
    'fabric-loader': string
  }
}

export interface OverrideEntry {
  path: string
  size: number
  layer: 'overrides' | 'client-overrides'
}

export interface OverrideInspection {
  entries: OverrideEntry[]
  totalBytes: number
}

const MAX_FILES = 10_000
const MAX_FILE_BYTES = 1024 * 1024 * 1024
const MAX_OVERRIDE_ENTRIES = 20_000
const MAX_OVERRIDE_BYTES = 2 * 1024 * 1024 * 1024

const FORBIDDEN_CONTENT_PREFIXES = ['saves/', 'screenshots/', 'logs/', 'crash-reports/']
const FORBIDDEN_CONTENT_FILES = new Set([
  'usercache.json',
  'launcher_profiles.json',
  'launcher_accounts.json',
  'launcher_profiles_microsoft_store.json',
  'servers.dat'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, field: string, maxLength = 200): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw businessError('PACK_INVALID', {
      message: `整合包字段 ${field} 无效。`,
      context: { field }
    })
  }
  return value
}

function parseEnvironment(value: unknown, field: string): EnvironmentSupport {
  if (value === 'required' || value === 'optional' || value === 'unsupported') return value
  throw businessError('PACK_INVALID', { message: `整合包字段 ${field} 无效。`, context: { field } })
}

function validateContentPath(path: string): string {
  const normalized = normalizePackPath(path)
  const lower = normalized.toLowerCase()
  for (const prefix of FORBIDDEN_CONTENT_PREFIXES) {
    if (lower.startsWith(prefix)) {
      throw businessError('PACK_PATH_UNSAFE', {
        message: '整合包包含个人数据或启动器管理目录，已拒绝安装。',
        context: { path: normalized }
      })
    }
  }
  if (!normalized.includes('/') && FORBIDDEN_CONTENT_FILES.has(lower)) {
    throw businessError('PACK_PATH_UNSAFE', {
      message: '整合包包含启动器管理文件，已拒绝安装。',
      context: { path: normalized }
    })
  }
  return normalized
}

function parseDownloads(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) {
    throw businessError('PACK_INVALID', { message: '整合包文件缺少下载地址。', context: { field } })
  }
  const urls: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') {
      throw businessError('PACK_INVALID', { message: '整合包下载地址无效。', context: { field } })
    }
    let url: URL
    try {
      url = new URL(item)
    } catch {
      throw businessError('PACK_INVALID', { message: '整合包下载地址无效。', context: { field } })
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw businessError('PACK_INVALID', {
        message: '整合包下载地址协议不受支持。',
        context: { field }
      })
    }
    urls.push(url.toString())
  }
  return urls
}

export function parseMrpackIndex(raw: unknown): MrpackIndex {
  if (!isRecord(raw)) {
    throw businessError('PACK_INVALID', { message: 'modrinth.index.json 格式无效。' })
  }
  if (raw.formatVersion !== 1) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '暂不支持该整合包格式版本。',
      context: { formatVersion: typeof raw.formatVersion === 'number' ? raw.formatVersion : -1 }
    })
  }
  if (raw.game !== 'minecraft') {
    throw businessError('PACK_UNSUPPORTED', { message: '整合包目标游戏不是 Minecraft。' })
  }
  const dependencies = raw.dependencies
  if (
    !isRecord(dependencies) ||
    typeof dependencies.minecraft !== 'string' ||
    dependencies.minecraft.length === 0 ||
    typeof dependencies['fabric-loader'] !== 'string' ||
    dependencies['fabric-loader'].length === 0
  ) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '整合包必须锁定 Minecraft 与 Fabric Loader。'
    })
  }
  if (
    !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(dependencies.minecraft) ||
    !/^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(dependencies['fabric-loader'])
  ) {
    throw businessError('PACK_INVALID', {
      message: '整合包的游戏或加载器版本格式无效。'
    })
  }
  for (const loader of ['forge', 'neoforge', 'quilt', 'liteloader']) {
    if (typeof dependencies[loader] === 'string' && dependencies[loader]) {
      throw businessError('PACK_UNSUPPORTED', {
        message: '暂不支持该整合包使用的加载器。',
        context: { loader }
      })
    }
  }
  if (!Array.isArray(raw.files)) {
    throw businessError('PACK_INVALID', { message: '整合包文件清单无效。' })
  }
  if (raw.files.length > MAX_FILES) {
    throw businessError('PACK_LIMIT_EXCEEDED', { context: { files: raw.files.length } })
  }
  const seenPaths = new Map<string, string>()
  const files: MrpackFile[] = []
  for (const item of raw.files) {
    if (!isRecord(item)) {
      throw businessError('PACK_INVALID', { message: '整合包文件条目无效。' })
    }
    const path = validateContentPath(requireString(item.path, 'files.path', 512))
    const lowerPath = path.toLowerCase()
    const previous = seenPaths.get(lowerPath)
    if (previous) {
      throw businessError('PACK_INVALID', {
        message: '整合包包含重复或大小写冲突的文件路径。',
        context: { path }
      })
    }
    seenPaths.set(lowerPath, path)
    if (!isRecord(item.hashes)) {
      throw businessError('PACK_INVALID', { message: '整合包文件缺少哈希。', context: { path } })
    }
    const sha1 = requireString(item.hashes.sha1, 'files.hashes.sha1', 40)
    const sha512 = requireString(item.hashes.sha512, 'files.hashes.sha512', 128)
    if (!/^[0-9a-f]{40}$/i.test(sha1) || !/^[0-9a-f]{128}$/i.test(sha512)) {
      throw businessError('PACK_INVALID', {
        message: '整合包文件哈希格式无效。',
        context: { path }
      })
    }
    if (
      typeof item.fileSize !== 'number' ||
      !Number.isInteger(item.fileSize) ||
      item.fileSize < 0 ||
      item.fileSize > MAX_FILE_BYTES
    ) {
      throw businessError('PACK_INVALID', { message: '整合包文件大小无效。', context: { path } })
    }
    const env = isRecord(item.env) ? item.env : {}
    const client = 'client' in env ? parseEnvironment(env.client, 'files.env.client') : 'required'
    const server = 'server' in env ? parseEnvironment(env.server, 'files.env.server') : 'required'
    files.push({
      path,
      hashes: { sha1: sha1.toLowerCase(), sha512: sha512.toLowerCase() },
      env: { client, server },
      downloads: parseDownloads(item.downloads, 'files.downloads'),
      fileSize: item.fileSize
    })
  }
  return {
    formatVersion: 1,
    game: 'minecraft',
    versionId: requireString(raw.versionId, 'versionId'),
    name: requireString(raw.name, 'name', 120),
    ...(typeof raw.summary === 'string' ? { summary: raw.summary.slice(0, 500) } : {}),
    files,
    dependencies: {
      minecraft: dependencies.minecraft,
      'fabric-loader': dependencies['fabric-loader']
    }
  }
}

export async function readMrpackIndex(archivePath: string): Promise<MrpackIndex> {
  const raw = await readZipEntryText(archivePath, 'modrinth.index.json', 16 * 1024 * 1024)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw businessError('PACK_INVALID', { message: 'modrinth.index.json 不是合法 JSON。' })
  }
  return parseMrpackIndex(parsed)
}

export interface ClientFileSelection {
  install: MrpackFile[]
  excluded: Array<{ path: string; reason: 'server-only' | 'optional' }>
}

export function selectClientFiles(
  index: MrpackIndex,
  options: { includeOptional?: boolean } = {}
): ClientFileSelection {
  const includeOptional = options.includeOptional ?? false
  const install: MrpackFile[] = []
  const excluded: ClientFileSelection['excluded'] = []
  for (const file of index.files) {
    if (file.env.client === 'unsupported') {
      excluded.push({ path: file.path, reason: 'server-only' })
      continue
    }
    if (file.env.client === 'optional' && !includeOptional) {
      excluded.push({ path: file.path, reason: 'optional' })
      continue
    }
    install.push(file)
  }
  return { install, excluded }
}

export async function inspectOverrides(archivePath: string): Promise<OverrideInspection> {
  const entries = await listZipEntries(archivePath)
  const inspection: OverrideInspection = { entries: [], totalBytes: 0 }
  const layers: Record<OverrideEntry['layer'], Map<string, string>> = {
    overrides: new Map(),
    'client-overrides': new Map()
  }
  // Client-overrides intentionally win over overrides for the same path, but a
  // case variant of that path would behave differently on case-insensitive
  // filesystems, so it is rejected across layers as well as within a layer.
  const crossLayer = new Map<string, { path: string; layer: OverrideEntry['layer'] }>()
  for (const entry of entries) {
    if (entry.isDirectory) continue
    let layer: OverrideEntry['layer'] | undefined
    let relative: string | undefined
    if (entry.name.startsWith('overrides/')) {
      layer = 'overrides'
      relative = entry.name.slice('overrides/'.length)
    } else if (entry.name.startsWith('client-overrides/')) {
      layer = 'client-overrides'
      relative = entry.name.slice('client-overrides/'.length)
    }
    if (!layer || !relative) continue
    if (entry.isSymlink) {
      throw businessError('PACK_PATH_UNSAFE', {
        message: '整合包覆盖层包含符号链接，已拒绝安装。',
        context: { path: entry.name }
      })
    }
    const path = validateContentPath(relative)
    const lower = path.toLowerCase()
    if (layers[layer].has(lower)) {
      throw businessError('PACK_PATH_UNSAFE', {
        message: '整合包覆盖层包含重复路径。',
        context: { path }
      })
    }
    const existing = crossLayer.get(lower)
    if (existing && existing.path !== path) {
      throw businessError('PACK_PATH_UNSAFE', {
        message: '整合包覆盖层包含大小写冲突的路径。',
        context: { path, first: existing.path, firstLayer: existing.layer, secondLayer: layer }
      })
    }
    layers[layer].set(lower, path)
    crossLayer.set(lower, { path, layer })
    inspection.entries.push({ path, size: entry.size, layer })
    inspection.totalBytes += entry.size
    if (inspection.entries.length > MAX_OVERRIDE_ENTRIES) {
      throw businessError('PACK_LIMIT_EXCEEDED', {
        context: { entries: inspection.entries.length }
      })
    }
    if (inspection.totalBytes > MAX_OVERRIDE_BYTES) {
      throw businessError('PACK_LIMIT_EXCEEDED', { context: { bytes: inspection.totalBytes } })
    }
  }
  return inspection
}

export function findPathConflicts(index: MrpackIndex, overrides: OverrideInspection): string[] {
  const packPaths = new Set(index.files.map((file) => file.path.toLowerCase()))
  const conflicts: string[] = []
  for (const entry of overrides.entries) {
    if (packPaths.has(entry.path.toLowerCase())) conflicts.push(entry.path)
  }
  return conflicts
}

export async function verifyFabricModIds(
  modJarPaths: ReadonlyArray<{ path: string; absolutePath: string }>
): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  const seen = new Map<string, string>()
  for (const jar of modJarPaths) {
    let content: string
    try {
      const entries = await listZipEntries(jar.absolutePath)
      const metadata = entries.find((entry) => entry.name === 'fabric.mod.json')
      if (!metadata) continue
      content = await readZipEntryText(jar.absolutePath, 'fabric.mod.json', 4 * 1024 * 1024)
    } catch {
      throw businessError('PACK_INVALID', {
        message: '整合包中的 Mod 文件无法读取。',
        context: { path: jar.path }
      })
    }
    let metadata: unknown
    try {
      metadata = JSON.parse(content)
    } catch {
      throw businessError('PACK_INVALID', {
        message: 'Mod 的 fabric.mod.json 格式无效。',
        context: { path: jar.path }
      })
    }
    const id = isRecord(metadata) && typeof metadata.id === 'string' ? metadata.id : undefined
    if (!id) continue
    const previous = seen.get(id)
    if (previous) {
      throw businessError('PACK_DUPLICATE_MOD', {
        message: `整合包包含重复的 Mod ID：${id}。`,
        context: { modId: id, first: previous, second: jar.path }
      })
    }
    seen.set(id, jar.path)
    ids.set(id, jar.path)
  }
  return ids
}

export const MRPACK_DEFAULT_LIMITS = DEFAULT_ZIP_LIMITS
