import type { LoaderType } from '../../shared/dto'
import { businessError } from '../../shared/errors'
import { DEFAULT_ZIP_LIMITS, listZipEntries, readZipEntryText } from '../fs/extract'
import { normalizePackPath } from '../fs/paths'

export type EnvironmentSupport = 'required' | 'optional' | 'unsupported'

export type MrpackLoaderType = Exclude<LoaderType, 'liteloader'>

const LOADER_DEPENDENCIES: Record<string, MrpackLoaderType> = {
  'fabric-loader': 'fabric',
  forge: 'forge',
  neoforge: 'neoforge',
  'quilt-loader': 'quilt'
}

const KNOWN_DEPENDENCIES = new Set(['minecraft', ...Object.keys(LOADER_DEPENDENCIES)])

export interface MrpackDependencies {
  minecraft: string
  'fabric-loader'?: string
  forge?: string
  neoforge?: string
  'quilt-loader'?: string
}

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
  dependencies: MrpackDependencies
  /** Normalized single-loader selection from the standard dependency fields. */
  loader: {
    type: MrpackLoaderType
    version: string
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
  if (!isRecord(dependencies)) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '整合包缺少依赖声明。',
      context: { reason: 'missing-dependencies' }
    })
  }
  for (const name of Object.keys(dependencies)) {
    if (!KNOWN_DEPENDENCIES.has(name)) {
      throw businessError('PACK_UNSUPPORTED', {
        message: `整合包依赖 ${name} 不受支持。`,
        context: { dependency: name }
      })
    }
  }
  if (typeof dependencies.minecraft !== 'string' || dependencies.minecraft.length === 0) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '整合包必须锁定 Minecraft 版本。',
      context: { reason: 'missing-minecraft' }
    })
  }
  const versionPattern = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/
  if (!versionPattern.test(dependencies.minecraft)) {
    throw businessError('PACK_INVALID', {
      message: '整合包的游戏版本格式无效。',
      context: { field: 'dependencies.minecraft' }
    })
  }
  const declaredLoaders = Object.keys(LOADER_DEPENDENCIES).filter(
    (field) => dependencies[field] !== undefined
  )
  if (declaredLoaders.length === 0) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '整合包必须锁定一个受支持的加载器。',
      context: { reason: 'missing-loader' }
    })
  }
  if (declaredLoaders.length > 1) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '整合包同时声明了多个加载器，无法确定安装方式。',
      context: { reason: 'conflicting-loaders', loaders: declaredLoaders.join(',') }
    })
  }
  const loaderField = declaredLoaders[0]
  const loaderVersion = dependencies[loaderField]
  if (typeof loaderVersion !== 'string' || !versionPattern.test(loaderVersion)) {
    throw businessError('PACK_INVALID', {
      message: '整合包的加载器版本格式无效。',
      context: { field: `dependencies.${loaderField}` }
    })
  }
  const normalizedDependencies: MrpackDependencies = { minecraft: dependencies.minecraft }
  for (const field of declaredLoaders) {
    normalizedDependencies[field as keyof MrpackDependencies] = loaderVersion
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
    dependencies: normalizedDependencies,
    loader: { type: LOADER_DEPENDENCIES[loaderField], version: loaderVersion }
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
  const seenModHashes = new Set<string>()
  for (const file of index.files) {
    if (file.env.client === 'unsupported') {
      excluded.push({ path: file.path, reason: 'server-only' })
      continue
    }
    if (file.env.client === 'optional' && !includeOptional) {
      excluded.push({ path: file.path, reason: 'optional' })
      continue
    }
    // 整合包可能以不同文件名重复登记同一个 Mod 文件；内容相同则只安装一份，避免重复 Mod ID。
    const dedupeKey = `${file.path.split('/').slice(0, -1).join('/')}:${file.hashes.sha512}`
    if (file.path.startsWith('mods/')) {
      if (seenModHashes.has(dedupeKey)) continue
      seenModHashes.add(dedupeKey)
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

interface ModMetadataFormat {
  file: string
  parse(content: string): string[]
}

function metadataInvalid(file: string, path: string): never {
  throw businessError('PACK_INVALID', {
    message: `Mod 的 ${file} 格式无效。`,
    context: { path, metadata: file }
  })
}

function parseJsonIds(
  content: string,
  file: string,
  path: string,
  readIds: (metadata: unknown) => string[]
): string[] {
  let metadata: unknown
  try {
    metadata = JSON.parse(content)
  } catch {
    metadataInvalid(file, path)
  }
  const ids = readIds(metadata)
  if (ids.length === 0) metadataInvalid(file, path)
  return ids
}

function readLegacyForgeIds(metadata: unknown): string[] {
  const entries = Array.isArray(metadata)
    ? metadata
    : isRecord(metadata) && Array.isArray(metadata.modList)
      ? metadata.modList
      : []
  return entries
    .map((entry) => (isRecord(entry) && typeof entry.modid === 'string' ? entry.modid : undefined))
    .filter((id): id is string => typeof id === 'string' && id.length > 0)
}

type TomlMultiline = '"""' | "'''" | undefined

function findMultilineClose(line: string, delimiter: string, start: number): number {
  for (let index = start; index <= line.length - delimiter.length; index += 1) {
    if (delimiter === '"""' && line[index] === '\\') {
      index += 1
      continue
    }
    if (line.startsWith(delimiter, index)) return index
  }
  return -1
}

/**
 * Strips a TOML comment while respecting single-line strings and carries any
 * open multi-line string across lines, so section-looking text inside a
 * `'''...'''` description cannot be mistaken for real structure.
 */
function stripTomlLine(line: string, open: TomlMultiline): { text: string; open: TomlMultiline } {
  let index = 0
  const delimiter = open
  if (delimiter) {
    const close = findMultilineClose(line, delimiter, 0)
    if (close === -1) return { text: '', open: delimiter }
    index = close + delimiter.length
  }
  let quote: '"' | "'" | undefined
  let text = ''
  for (; index < line.length; index += 1) {
    const char = line[index]
    if (quote) {
      text += char
      if (quote === '"' && char === '\\' && index + 1 < line.length) {
        index += 1
        text += line[index]
      } else if (char === quote) {
        quote = undefined
      }
      continue
    }
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      const multiline = line.startsWith('"""', index) ? '"""' : "'''"
      const close = findMultilineClose(line, multiline, index + 3)
      if (close === -1) return { text, open: multiline }
      text += line.slice(index, close + multiline.length)
      index = close + multiline.length - 1
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      text += char
      continue
    }
    if (char === '#') break
    text += char
  }
  return { text, open: undefined }
}

function readTomlModIds(content: string): string[] {
  const ids: string[] = []
  let inModsSection = false
  let multiline: TomlMultiline
  for (const rawLine of content.split(/\r?\n/)) {
    const stripped = stripTomlLine(rawLine, multiline)
    multiline = stripped.open
    const line = stripped.text.trim()
    if (line.length === 0) continue
    const section = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line)
    if (section) {
      inModsSection = /^\[\[/.test(line) && section[1]?.trim() === 'mods'
      continue
    }
    if (!inModsSection) continue
    const match = /^modId\s*=\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)')\s*$/.exec(line)
    const id = match?.[1] ?? match?.[2]
    if (id && id.length > 0) ids.push(id)
  }
  return [...new Set(ids)]
}

const MOD_METADATA: ModMetadataFormat[] = [
  {
    file: 'fabric.mod.json',
    parse: (content) =>
      parseJsonIds(content, 'fabric.mod.json', '', (metadata) =>
        isRecord(metadata) && typeof metadata.id === 'string' && metadata.id.length > 0
          ? [metadata.id]
          : []
      )
  },
  {
    file: 'quilt.mod.json',
    parse: (content) =>
      parseJsonIds(content, 'quilt.mod.json', '', (metadata) =>
        isRecord(metadata) &&
        isRecord(metadata.quilt_loader) &&
        typeof metadata.quilt_loader.id === 'string' &&
        metadata.quilt_loader.id.length > 0
          ? [metadata.quilt_loader.id]
          : []
      )
  },
  {
    file: 'META-INF/mods.toml',
    parse: (content) => {
      const ids = readTomlModIds(content)
      if (ids.length === 0) metadataInvalid('META-INF/mods.toml', '')
      return ids
    }
  },
  {
    file: 'META-INF/neoforge.mods.toml',
    parse: (content) => {
      const ids = readTomlModIds(content)
      if (ids.length === 0) metadataInvalid('META-INF/neoforge.mods.toml', '')
      return ids
    }
  },
  {
    file: 'mcmod.info',
    parse: (content) => parseJsonIds(content, 'mcmod.info', '', readLegacyForgeIds)
  },
  {
    file: 'litemod.json',
    parse: (content) =>
      parseJsonIds(content, 'litemod.json', '', (metadata) =>
        isRecord(metadata) && typeof metadata.name === 'string' && metadata.name.length > 0
          ? [metadata.name]
          : []
      )
  }
]

export async function verifyModIds(
  modJarPaths: ReadonlyArray<{ path: string; absolutePath: string }>
): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  const seen = new Map<string, string>()
  for (const jar of modJarPaths) {
    let entries: Awaited<ReturnType<typeof listZipEntries>>
    try {
      entries = await listZipEntries(jar.absolutePath)
    } catch {
      throw businessError('PACK_INVALID', {
        message: '整合包中的 Mod 文件无法读取。',
        context: { path: jar.path }
      })
    }
    for (const format of MOD_METADATA) {
      if (!entries.some((entry) => entry.name === format.file)) continue
      let content: string
      try {
        content = await readZipEntryText(jar.absolutePath, format.file, 4 * 1024 * 1024)
      } catch {
        throw businessError('PACK_INVALID', {
          message: '整合包中的 Mod 文件无法读取。',
          context: { path: jar.path, metadata: format.file }
        })
      }
      let formatIds: string[]
      try {
        formatIds = format.parse(content)
      } catch {
        metadataInvalid(format.file, jar.path)
      }
      for (const id of formatIds) {
        const previous = seen.get(id)
        if (previous && previous !== jar.path) {
          throw businessError('PACK_DUPLICATE_MOD', {
            message: `整合包包含重复的 Mod ID：${id}。`,
            context: { modId: id, first: previous, second: jar.path }
          })
        }
        seen.set(id, jar.path)
        ids.set(id, jar.path)
      }
    }
  }
  return ids
}

export const MRPACK_DEFAULT_LIMITS = DEFAULT_ZIP_LIMITS
