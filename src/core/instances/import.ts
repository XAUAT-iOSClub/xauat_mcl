import { randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rm,
  stat
} from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import type { InstanceRecord, LoaderType } from '../../shared/dto'
import type { RootImportPlanEntry, RootScanEntry } from '../../shared/dto-capabilities'
import { businessError } from '../../shared/errors'
import { writeJsonAtomic } from '../fs/atomic'

const MAX_SCAN_DEPTH = 3
const MAX_SCAN_ENTRIES = 200
const MAX_IMPORT_FILES = 50_000
const MAX_IMPORT_BYTES = 20 * 1024 ** 3
const MAX_METADATA_BYTES = 2 * 1024 * 1024
const LOADER_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/
const MC_VERSION_PATTERN = /^\d+\.\d+(?:\.\d+)?$/

const SKIP_DIRECTORY_NAMES = new Set([
  'instances',
  'versions',
  'libraries',
  'assets',
  'logs',
  'crash-reports',
  'downloads',
  'backups',
  'cache',
  '.cache',
  'node_modules',
  '.git',
  '.idea',
  '.vscode'
])

const SKIPPED_RELATIVE = [
  'logs/',
  'crash-reports/',
  'sessions.json',
  'usercache.json',
  'launcher_accounts.json',
  'launcher_profiles.json',
  'launcher_profiles_microsoft_store.json',
  '.DS_Store',
  '*.lock',
  '*.log',
  'instance.json'
]

interface DirectoryEntry {
  name: string
  isDirectory(): boolean
  isFile(): boolean
  isSymbolicLink(): boolean
}

interface Detection {
  gameDir: string
  minecraftVersion: string
  loaderType: LoaderType
  loaderVersion: string
  versionId: string
}

export interface ExternalImportEntry extends RootImportPlanEntry {
  absolutePath: string
  gameDir: string
  minecraftVersion: string
  loaderType: LoaderType
  loaderVersion: string
}

function toPosix(relativePath: string): string {
  return relativePath.split(sep).join('/')
}

function resolveRelative(rootPath: string, relativePath: string): string {
  if (
    typeof relativePath !== 'string' ||
    relativePath.length === 0 ||
    relativePath.length > 1024 ||
    relativePath.startsWith('/') ||
    relativePath.includes('\\') ||
    relativePath.split('/').some((part) => part === '..' || part === '' || part === '.')
  ) {
    throw businessError('INVALID_INPUT', { context: { field: 'relativePath' } })
  }
  const target = resolve(rootPath, ...relativePath.split('/'))
  const rootResolved = resolve(rootPath)
  if (target !== rootResolved && !target.startsWith(`${rootResolved}${sep}`)) {
    throw businessError('INVALID_INPUT', { context: { field: 'relativePath' } })
  }
  return target
}

async function safeReaddir(path: string): Promise<DirectoryEntry[]> {
  try {
    return (await readdir(path, { withFileTypes: true })) as DirectoryEntry[]
  } catch {
    return []
  }
}

async function readJsonBounded(path: string): Promise<unknown | undefined> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size > MAX_METADATA_BYTES) return undefined
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

interface PrismComponent {
  uid?: string
  version?: string
}

async function detectFromPrism(
  instanceDir: string,
  gameDir: string
): Promise<Detection | undefined> {
  const manifest = await readJsonBounded(join(instanceDir, 'mmc-pack.json'))
  if (!isRecord(manifest) || !Array.isArray(manifest.components)) return undefined
  let minecraftVersion: string | undefined
  let loaderType: LoaderType | undefined
  let loaderVersion: string | undefined
  for (const component of manifest.components as PrismComponent[]) {
    if (!isRecord(component) || typeof component.uid !== 'string') continue
    if (typeof component.version !== 'string') continue
    const version = component.version
    if (component.uid === 'net.minecraft') minecraftVersion = version
    if (component.uid === 'net.fabricmc.fabric-loader') {
      loaderType = 'fabric'
      loaderVersion = version
    }
    if (component.uid === 'org.quiltmc.quilt-loader') {
      loaderType = 'quilt'
      loaderVersion = version
    }
    if (component.uid === 'net.minecraftforge') {
      loaderType = 'forge'
      loaderVersion = version
    }
    if (component.uid === 'net.neoforged') {
      loaderType = 'neoforge'
      loaderVersion = version
    }
    if (component.uid === 'com.mumfrey.liteloader') {
      loaderType = 'liteloader'
      loaderVersion = version
    }
  }
  if (
    !minecraftVersion ||
    !MC_VERSION_PATTERN.test(minecraftVersion) ||
    !loaderType ||
    !loaderVersion ||
    !LOADER_VERSION_PATTERN.test(loaderVersion)
  ) {
    return undefined
  }
  return {
    gameDir,
    minecraftVersion,
    loaderType,
    loaderVersion,
    versionId: versionIdFor(loaderType, loaderVersion, minecraftVersion)
  }
}

export function versionIdFor(
  loader: LoaderType,
  loaderVersion: string,
  minecraftVersion: string
): string {
  if (loader === 'fabric') return `fabric-loader-${loaderVersion}-${minecraftVersion}`
  if (loader === 'quilt') return `quilt-loader-${loaderVersion}-${minecraftVersion}`
  if (loader === 'forge') return `${minecraftVersion}-forge-${loaderVersion}`
  if (loader === 'neoforge') return `${minecraftVersion}-neoforge-${loaderVersion}`
  return `${minecraftVersion}-liteloader-${loaderVersion}`
}

interface DetectedVersion {
  minecraftVersion: string
  loaderType: LoaderType
  loaderVersion: string
}

function detectFromVersionName(name: string): DetectedVersion | undefined {
  let match = /^fabric-loader-([A-Za-z0-9._+]+)-(\d+\.\d+(?:\.\d+)?)$/.exec(name)
  if (match && LOADER_VERSION_PATTERN.test(match[1])) {
    return { loaderType: 'fabric', loaderVersion: match[1], minecraftVersion: match[2] }
  }
  match = /^quilt-loader-([A-Za-z0-9._+]+)-(\d+\.\d+(?:\.\d+)?)$/.exec(name)
  if (match && LOADER_VERSION_PATTERN.test(match[1])) {
    return { loaderType: 'quilt', loaderVersion: match[1], minecraftVersion: match[2] }
  }
  match = /^(\d+\.\d+(?:\.\d+)?)-forge-([A-Za-z0-9._+]+)$/.exec(name)
  if (match && LOADER_VERSION_PATTERN.test(match[2])) {
    return { loaderType: 'forge', loaderVersion: match[2], minecraftVersion: match[1] }
  }
  match = /^(\d+\.\d+(?:\.\d+)?)-neoforge-([A-Za-z0-9._+]+)$/.exec(name)
  if (match && LOADER_VERSION_PATTERN.test(match[2])) {
    return { loaderType: 'neoforge', loaderVersion: match[2], minecraftVersion: match[1] }
  }
  match = /^(\d+\.\d+(?:\.\d+)?)-liteloader-([A-Za-z0-9._+]+)$/.exec(name)
  if (match && LOADER_VERSION_PATTERN.test(match[2])) {
    return { loaderType: 'liteloader', loaderVersion: match[2], minecraftVersion: match[1] }
  }
  return undefined
}

async function detectFromVersionsDir(gameDir: string): Promise<Detection | undefined> {
  const versionsDir = join(gameDir, 'versions')
  for (const entry of await safeReaddir(versionsDir)) {
    if (!entry.isDirectory()) continue
    const detected = detectFromVersionName(entry.name)
    if (!detected) continue
    const versionFile = join(versionsDir, entry.name, `${entry.name}.json`)
    try {
      const info = await stat(versionFile)
      if (!info.isFile()) continue
    } catch {
      continue
    }
    return {
      gameDir,
      ...detected,
      versionId: entry.name
    }
  }
  return undefined
}

async function hasGameContent(path: string): Promise<boolean> {
  const markers: Array<[string, 'dir' | 'file']> = [
    ['versions', 'dir'],
    ['mods', 'dir'],
    ['saves', 'dir'],
    ['options.txt', 'file']
  ]
  for (const [name, kind] of markers) {
    try {
      const info = await lstat(join(path, name))
      if (kind === 'dir' ? info.isDirectory() : info.isFile()) return true
    } catch {
      // Keep probing the remaining markers.
    }
  }
  return false
}

async function detectCandidate(entryDir: string): Promise<Detection | undefined> {
  const dotMinecraft = join(entryDir, '.minecraft')
  try {
    const info = await lstat(dotMinecraft)
    if (info.isDirectory() && (await hasGameContent(dotMinecraft))) {
      const prism = await detectFromPrism(entryDir, dotMinecraft)
      if (prism) return prism
      return detectFromVersionsDir(dotMinecraft)
    }
  } catch {
    // Not a .minecraft wrapper; check the directory itself.
  }
  const prismDirect = await detectFromPrism(entryDir, entryDir)
  if (prismDirect) return prismDirect
  if (await hasGameContent(entryDir)) {
    return detectFromVersionsDir(entryDir)
  }
  return undefined
}

function sizeOfGameDir(gameDir: string): Promise<{ bytes: number; files: number }> {
  return measureTree(gameDir, new Set([join(gameDir, 'logs'), join(gameDir, 'crash-reports')]))
}

async function measureTree(
  dir: string,
  excludedDirs: Set<string>
): Promise<{ bytes: number; files: number }> {
  let bytes = 0
  let files = 0
  for (const entry of await safeReaddir(dir)) {
    const child = join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      if (excludedDirs.has(child)) continue
      const nested = await measureTree(child, excludedDirs)
      bytes += nested.bytes
      files += nested.files
    } else if (entry.isFile()) {
      try {
        const info = await lstat(child)
        bytes += info.size
        files += 1
      } catch {
        // Unreadable files are excluded from the estimate.
      }
    }
  }
  return { bytes, files }
}

export interface RootScanOptions {
  rootPath: string
  maxEntries?: number
}

export async function scanRootForInstances(
  options: RootScanOptions
): Promise<{ entries: RootScanEntry[]; truncated: boolean }> {
  const maxEntries = Math.min(Math.max(options.maxEntries ?? MAX_SCAN_ENTRIES, 1), 500)
  const entries: RootScanEntry[] = []
  let truncated = false

  async function walk(dir: string, depth: number): Promise<void> {
    if (entries.length >= maxEntries) {
      truncated = true
      return
    }
    const listing = await safeReaddir(dir)
    const directories = listing.filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        !SKIP_DIRECTORY_NAMES.has(entry.name) &&
        !entry.name.startsWith('.')
    )
    for (const entry of directories) {
      if (entries.length >= maxEntries) {
        truncated = true
        return
      }
      const child = join(dir, entry.name)
      const detection = await detectCandidate(child)
      if (detection) {
        const relativePath = toPosix(relative(options.rootPath, child))
        const measured = await sizeOfGameDir(detection.gameDir).catch(() => ({
          bytes: 0,
          files: 0
        }))
        const modsDir = join(detection.gameDir, 'mods')
        const mods = await safeReaddir(modsDir)
        entries.push({
          relativePath,
          name: entry.name,
          minecraftVersion: detection.minecraftVersion,
          loaderType: detection.loaderType,
          loaderVersion: detection.loaderVersion,
          supported: true,
          sizeBytes: measured.bytes,
          modCount: mods.filter(
            (item) => item.isFile() && /\.jar$/i.test(item.name)
          ).length
        })
        continue
      }
      const looksLikeGameDirectory = await hasGameContent(child)
      if (looksLikeGameDirectory) {
        entries.push({
          relativePath: toPosix(relative(options.rootPath, child)),
          name: entry.name,
          minecraftVersion: '',
          loaderType: '',
          loaderVersion: '',
          supported: false,
          reason: '无法识别游戏版本或加载器，暂不支持导入。',
          modCount: 0
        })
        continue
      }
      if (depth < MAX_SCAN_DEPTH) {
        await walk(child, depth + 1)
      }
    }
  }

  const rootInfo = await stat(options.rootPath).catch(() => undefined)
  if (!rootInfo || !rootInfo.isDirectory()) {
    throw businessError('ROOT_INVALID', { message: '游戏目录不可访问。' })
  }
  await walk(options.rootPath, 1)
  entries.sort((a, b) => (b.supported ? 1 : 0) - (a.supported ? 1 : 0) || a.name.localeCompare(b.name))
  return { entries, truncated }
}

const IMPORT_EXCLUDED_NAMES = new Set([
  'logs',
  'crash-reports',
  '.cache',
  'instance.json',
  'sessions.json',
  'usercache.json',
  'launcher_accounts.json',
  'launcher_profiles.json',
  'launcher_profiles_microsoft_store.json',
  '.DS_Store'
])

const IMPORT_EXCLUDED_EXTENSIONS = new Set([
  '.bat',
  '.cmd',
  '.ps1',
  '.sh',
  '.command',
  '.log',
  '.lock',
  '.tmp'
])

function shouldSkipImportFile(name: string, depth: number): boolean {
  if (IMPORT_EXCLUDED_NAMES.has(name)) return true
  const extension = extname(name).toLowerCase()
  if (IMPORT_EXCLUDED_EXTENSIONS.has(extension)) return true
  if (depth === 0 && extension === '.jar') return true
  return false
}

interface CopyMeasure {
  bytes: number
  files: number
  skipped: string[]
}

async function walkImportSource(
  rootDir: string,
  dir: string,
  depth: number,
  measure: CopyMeasure,
  caseIndex: Map<string, string>
): Promise<void> {
  for (const entry of await safeReaddir(dir)) {
    const child = join(dir, entry.name)
    if (entry.isSymbolicLink() || shouldSkipImportFile(entry.name, depth)) {
      if (entry.isSymbolicLink() && measure.skipped.length < 20) {
        measure.skipped.push(`${entry.name}（符号链接）`)
      }
      continue
    }
    if (entry.isDirectory()) {
      await walkImportSource(rootDir, child, depth + 1, measure, caseIndex)
      continue
    }
    if (!entry.isFile()) continue
    const relativeKey = toPosix(relative(rootDir, child)).toLowerCase()
    const previous = caseIndex.get(relativeKey)
    if (previous !== undefined && previous !== child) {
      throw businessError('INSTANCE_INVALID', {
        message: '导入内容存在仅大小写不同的路径，无法跨平台安全复制。'
      })
    }
    caseIndex.set(relativeKey, child)
    try {
      const info = await lstat(child)
      measure.bytes += info.size
      measure.files += 1
      if (measure.files > MAX_IMPORT_FILES) {
        throw businessError('PACK_LIMIT_EXCEEDED', { message: '导入的文件数量超过限制。' })
      }
      if (measure.bytes > MAX_IMPORT_BYTES) {
        throw businessError('PACK_LIMIT_EXCEEDED', { message: '导入的体积超过限制。' })
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error) continue
      throw error
    }
  }
}

export interface PlanExternalImportOptions {
  rootPath: string
  relativePaths: string[]
}

export async function planExternalImport(
  options: PlanExternalImportOptions
): Promise<{ entries: ExternalImportEntry[]; totalBytes: number }> {
  if (!Array.isArray(options.relativePaths) || options.relativePaths.length === 0) {
    throw businessError('INVALID_INPUT', { context: { field: 'relativePaths' } })
  }
  if (options.relativePaths.length > 50) {
    throw businessError('INVALID_INPUT', { context: { field: 'relativePaths' } })
  }
  const entries: ExternalImportEntry[] = []
  let totalBytes = 0
  for (const relativePath of options.relativePaths) {
    const absolutePath = resolveRelative(options.rootPath, relativePath)
    const detection = await detectCandidate(absolutePath)
    if (!detection) {
      entries.push({
        relativePath,
        name: basename(absolutePath),
        supported: false,
        reason: '无法识别游戏版本或加载器，暂不支持导入。',
        fileCount: 0,
        sizeBytes: 0,
        skipped: [...SKIPPED_RELATIVE],
        absolutePath,
        gameDir: absolutePath,
        minecraftVersion: '',
        loaderType: 'fabric',
        loaderVersion: ''
      })
      continue
    }
    const measure: CopyMeasure = { bytes: 0, files: 0, skipped: [] }
    await walkImportSource(detection.gameDir, detection.gameDir, 0, measure, new Map())
    entries.push({
      relativePath,
      name: basename(absolutePath),
      supported: true,
      fileCount: measure.files,
      sizeBytes: measure.bytes,
      skipped: [...SKIPPED_RELATIVE, ...measure.skipped],
      absolutePath,
      gameDir: detection.gameDir,
      minecraftVersion: detection.minecraftVersion,
      loaderType: detection.loaderType,
      loaderVersion: detection.loaderVersion
    })
    totalBytes += measure.bytes
  }
  return { entries, totalBytes }
}

export interface ImportExternalInstanceOptions {
  gameDir: string
  targetDir: string
  record: InstanceRecord
  signal?: AbortSignal
  onProgress?: (copiedBytes: number, totalBytes: number) => void
}

export async function importExternalInstance(
  options: ImportExternalInstanceOptions
): Promise<InstanceRecord> {
  const measure: CopyMeasure = { bytes: 0, files: 0, skipped: [] }
  await walkImportSource(options.gameDir, options.gameDir, 0, measure, new Map())
  if (measure.files === 0) {
    throw businessError('INSTANCE_INVALID', { message: '源目录没有可导入的内容。' })
  }
  await mkdir(options.targetDir, { recursive: false })
  let copiedBytes = 0

  async function copyTree(dir: string, depth: number): Promise<void> {
    for (const entry of await safeReaddir(dir)) {
      if (options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
      const source = join(dir, entry.name)
      const destination = join(options.targetDir, relative(options.gameDir, source))
      if (entry.isSymbolicLink() || shouldSkipImportFile(entry.name, depth)) continue
      if (entry.isDirectory()) {
        await mkdir(destination, { recursive: true })
        await copyTree(source, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      await mkdir(join(destination, '..'), { recursive: true })
      await copyFile(source, destination)
      const info = await lstat(destination)
      copiedBytes += info.size
      options.onProgress?.(copiedBytes, measure.bytes)
    }
  }

  try {
    await copyTree(options.gameDir, 0)
    const record: InstanceRecord = {
      ...options.record,
      id: options.record.id,
      directory: options.record.id,
      revision: 1
    }
    await writeJsonAtomic(join(options.targetDir, 'instance.json'), record)
    return record
  } catch (error) {
    await rm(options.targetDir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

export function newImportPlanId(): string {
  return randomUUID()
}
