import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import { chmod, copyFile, lstat, mkdir, readdir, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { InstanceCopyPreview } from '../../shared/dto-capabilities'
import type {
  InstancePreferences,
  InstanceRecord,
  InstanceSource,
  TaskProgress
} from '../../shared/dto'
import { businessError, isBusinessError, type BusinessError } from '../../shared/errors'
import { hasControlChars } from '../../shared/paths'
import { writeJsonAtomic } from '../fs/atomic'
import { isEnoent } from '../fs/content'
import { findCaseInsensitiveCollisions } from '../fs/paths'
import { validateInstanceRecord } from './store'

export interface InstanceCopyLimits {
  maxFiles: number
  maxTotalBytes: number
}

export const INSTANCE_COPY_LIMITS: InstanceCopyLimits = {
  maxFiles: 50_000,
  maxTotalBytes: 20 * 1024 * 1024 * 1024
}

const MAX_WALK_DEPTH = 64
const MAX_SOURCE_FILES = 200_000
const NAME_LIMIT = 120
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface InstanceTransferOptions {
  includeSaves: boolean
  includeScreenshots: boolean
}

export interface InstanceTransferFile {
  relativePath: string
  absolutePath: string
  sizeBytes: number
  mode: number
}

export interface InstanceCategoryTotals {
  fileCount: number
  totalBytes: number
}

export interface InstanceTransferTree {
  /** Copyable files; excluded categories and rules are not present. */
  files: InstanceTransferFile[]
  /** Copyable directories relative to the instance root, including empty ones. */
  directories: string[]
  copy: InstanceCategoryTotals
  /** Totals of the whole instance directory, including excluded logs and crash reports. */
  source: InstanceCategoryTotals
  saves: InstanceCategoryTotals
  screenshots: InstanceCategoryTotals
  excluded: string[]
}

export interface InstanceCopyPreviewOptions extends InstanceTransferOptions {
  instanceDir: string
  record?: Pick<InstanceRecord, 'id' | 'name'>
}

export interface InstanceCopyPreviewDetail extends InstanceCopyPreview {
  sourceFileCount: number
  sourceBytes: number
  copyFileCount: number
  copyBytes: number
  saves: InstanceCategoryTotals
  screenshots: InstanceCategoryTotals
}

export interface CopyInstanceOptions extends InstanceTransferOptions {
  sourceDir: string
  targetDir: string
  record: InstanceRecord
  rootId: string
  name: string
  signal?: AbortSignal
  onProgress?: (progress: TaskProgress) => void
  /** Injectable clock for deterministic record timestamps in tests. */
  now?: () => Date
}

interface WalkState {
  sourceFiles: number
  sourceBytes: number
  comparables: string[]
}

function compareNames(left: Dirent, right: Dirent): number {
  if (left.name < right.name) return -1
  if (left.name > right.name) return 1
  return 0
}

function splitSegments(relativePath: string): string[] {
  return relativePath.split('/')
}

function categoryOfDirectory(relativePath: string): 'saves' | 'screenshots' | undefined {
  const segments = splitSegments(relativePath).map((segment) => segment.toLowerCase())
  const offset = segments[0] === '.minecraft' ? 1 : 0
  if (segments.length !== offset + 1) return undefined
  if (segments[offset] === 'saves') return 'saves'
  if (segments[offset] === 'screenshots') return 'screenshots'
  return undefined
}

function excludedDirectoryRule(relativePath: string): string | undefined {
  const segments = splitSegments(relativePath).map((segment) => segment.toLowerCase())
  if (segments.length === 1) {
    if (segments[0] === 'logs') return 'logs/'
    if (segments[0] === 'crash-reports') return 'crash-reports/'
    if (segments[0] === 'backups') return 'backups/'
    return undefined
  }
  if (segments.length === 2 && segments[0] === '.minecraft') {
    if (segments[1] === 'logs') return '.minecraft/logs/'
    if (segments[1] === 'crash-reports') return '.minecraft/crash-reports/'
    if (segments[1] === '.cache') return '.minecraft/.cache/'
  }
  return undefined
}

function excludedFileRule(relativePath: string): string | undefined {
  if (relativePath === 'instance.json') return 'instance.json'
  const name = splitSegments(relativePath).pop()?.toLowerCase() ?? ''
  if (name === '.ds_store') return '.DS_Store'
  if (name === 'sessions.json') return 'sessions.json'
  if (name === 'usercache.json') return 'usercache.json'
  if (name.endsWith('.lock')) return '*.lock'
  return undefined
}

function transferIoError(reason: string): BusinessError {
  return businessError('IO_ERROR', {
    message: '读取实例目录失败，请检查磁盘和文件权限。',
    context: { reason }
  })
}

async function measureExcludedDirectory(
  directory: string,
  state: WalkState,
  depth: number
): Promise<void> {
  if (depth > MAX_WALK_DEPTH) return
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) {
      await measureExcludedDirectory(absolute, state, depth + 1)
      continue
    }
    if (!entry.isFile()) continue
    let size: number
    try {
      const info = await lstat(absolute)
      if (!info.isFile()) continue
      size = info.size
    } catch {
      continue
    }
    state.sourceFiles += 1
    state.sourceBytes += size
    if (state.sourceFiles > MAX_SOURCE_FILES) {
      throw businessError('INSTANCE_INVALID', {
        message: '实例目录文件数量过多，无法安全分析。',
        context: { files: state.sourceFiles }
      })
    }
  }
}

async function collectTree(
  instanceDir: string,
  options: InstanceTransferOptions
): Promise<InstanceTransferTree> {
  const files: InstanceTransferFile[] = []
  const directories: string[] = []
  const copy: InstanceCategoryTotals = { fileCount: 0, totalBytes: 0 }
  const source: InstanceCategoryTotals = { fileCount: 0, totalBytes: 0 }
  const saves: InstanceCategoryTotals = { fileCount: 0, totalBytes: 0 }
  const screenshots: InstanceCategoryTotals = { fileCount: 0, totalBytes: 0 }
  const excluded = new Set<string>()
  const state: WalkState = { sourceFiles: 0, sourceBytes: 0, comparables: [] }

  const visit = async (
    relativeDir: string,
    depth: number,
    category: 'saves' | 'screenshots' | undefined,
    copyCategory: boolean
  ): Promise<void> => {
    if (depth > MAX_WALK_DEPTH) {
      throw businessError('INSTANCE_INVALID', {
        message: '实例目录层级过深，无法安全复制。',
        context: { depth }
      })
    }
    const absoluteDir = relativeDir ? join(instanceDir, ...splitSegments(relativeDir)) : instanceDir
    let entries: Dirent[]
    try {
      entries = await readdir(absoluteDir, { withFileTypes: true })
    } catch (error) {
      if (isEnoent(error)) return
      throw transferIoError('instance-read')
    }
    entries.sort(compareNames)
    for (const entry of entries) {
      if (entry.name === '.' || entry.name === '..') continue
      const relativePath = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      const absolutePath = join(absoluteDir, entry.name)
      if (entry.isSymbolicLink()) {
        excluded.add('symlink')
        continue
      }
      if (entry.isDirectory()) {
        const rule = category ? undefined : excludedDirectoryRule(relativePath)
        if (rule) {
          await measureExcludedDirectory(absolutePath, state, depth + 1)
          excluded.add(rule)
          continue
        }
        const nextCategory = category ?? categoryOfDirectory(relativePath)
        const categoryIncluded =
          nextCategory === undefined ||
          (nextCategory === 'saves' ? options.includeSaves : options.includeScreenshots)
        const copyDirectory = copyCategory && categoryIncluded
        if (nextCategory && !categoryIncluded) {
          excluded.add(nextCategory === 'saves' ? 'saves/' : 'screenshots/')
        }
        if (copyDirectory) {
          directories.push(relativePath)
          state.comparables.push(relativePath)
        }
        await visit(relativePath, depth + 1, nextCategory, copyDirectory)
        continue
      }
      if (!entry.isFile()) {
        excluded.add('special-file')
        continue
      }
      let sizeBytes: number
      let mode: number
      try {
        const info = await lstat(absolutePath)
        if (!info.isFile()) {
          excluded.add('special-file')
          continue
        }
        sizeBytes = info.size
        mode = info.mode
      } catch (error) {
        if (isEnoent(error)) continue
        throw transferIoError('instance-stat')
      }
      state.sourceFiles += 1
      state.sourceBytes += sizeBytes
      if (state.sourceFiles > MAX_SOURCE_FILES) {
        throw businessError('INSTANCE_INVALID', {
          message: '实例目录文件数量过多，无法安全分析。',
          context: { files: state.sourceFiles }
        })
      }
      if (category === 'saves') {
        saves.fileCount += 1
        saves.totalBytes += sizeBytes
      } else if (category === 'screenshots') {
        screenshots.fileCount += 1
        screenshots.totalBytes += sizeBytes
      }
      const rule = category ? undefined : excludedFileRule(relativePath)
      if (rule) {
        excluded.add(rule)
        continue
      }
      const includeCategory =
        category === undefined ||
        (category === 'saves' ? options.includeSaves : options.includeScreenshots)
      if (!copyCategory || !includeCategory) continue
      files.push({ relativePath, absolutePath, sizeBytes, mode })
      copy.fileCount += 1
      copy.totalBytes += sizeBytes
      state.comparables.push(relativePath)
    }
  }

  await visit('', 0, undefined, true)
  source.fileCount = state.sourceFiles
  source.totalBytes = state.sourceBytes
  const collisions = findCaseInsensitiveCollisions(state.comparables)
  if (collisions.length > 0) {
    throw businessError('INSTANCE_INVALID', {
      message: '实例目录包含仅大小写不同的路径，复制到 Windows 或 macOS 会发生覆盖，已拒绝。',
      context: { path: collisions[0].slice(0, 200) }
    })
  }
  return {
    files,
    directories,
    copy,
    source,
    saves,
    screenshots,
    excluded: [...excluded].sort()
  }
}

export async function collectInstanceTransfer(
  instanceDir: string,
  options: InstanceTransferOptions
): Promise<InstanceTransferTree> {
  try {
    const info = await lstat(instanceDir)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw businessError('INSTANCE_INVALID', {
        message: '实例目录不可用，无法复制。'
      })
    }
  } catch (error) {
    if (isBusinessError(error)) throw error
    if (isEnoent(error)) {
      throw businessError('CONTENT_NOT_FOUND', {
        message: '找不到实例目录。'
      })
    }
    throw transferIoError('instance-root')
  }
  return collectTree(instanceDir, options)
}

export function assertInstanceCopyLimits(
  totals: InstanceCategoryTotals,
  limits: InstanceCopyLimits = INSTANCE_COPY_LIMITS
): void {
  if (totals.fileCount > limits.maxFiles || totals.totalBytes > limits.maxTotalBytes) {
    throw businessError('INSTANCE_INVALID', {
      message: `复制内容超过安全上限（最多 ${limits.maxFiles.toLocaleString('en-US')} 个文件、${Math.round(
        limits.maxTotalBytes / (1024 * 1024 * 1024)
      )} GiB），请先清理日志或减少内容后重试。`,
      context: { files: totals.fileCount, bytes: totals.totalBytes }
    })
  }
}

export async function previewInstanceCopy(
  options: InstanceCopyPreviewOptions
): Promise<InstanceCopyPreviewDetail> {
  const tree = await collectInstanceTransfer(options.instanceDir, options)
  const fallback = basename(options.instanceDir)
  return {
    sourceId: options.record?.id ?? fallback,
    name: options.record?.name ?? fallback,
    fileCount: tree.copy.fileCount,
    totalBytes: tree.copy.totalBytes,
    includesSaves: options.includeSaves,
    includesScreenshots: options.includeScreenshots,
    excluded: tree.excluded,
    sourceFileCount: tree.source.fileCount,
    sourceBytes: tree.source.totalBytes,
    copyFileCount: tree.copy.fileCount,
    copyBytes: tree.copy.totalBytes,
    saves: tree.saves,
    screenshots: tree.screenshots
  }
}

function normalizeCopyName(value: string): string {
  if (typeof value !== 'string') {
    throw businessError('INVALID_INPUT', { context: { field: 'name' } })
  }
  const name = value.trim()
  if (name.length === 0 || name.length > NAME_LIMIT || hasControlChars(name)) {
    throw businessError('INVALID_INPUT', { context: { field: 'name' } })
  }
  return name
}

function clonePreferences(source: InstancePreferences): InstancePreferences {
  const preferences: InstancePreferences = { ...source }
  if (source.memory) preferences.memory = { ...source.memory }
  if (source.window) preferences.window = { ...source.window }
  return preferences
}

function cloneSource(source: InstanceSource): InstanceSource {
  return { ...source }
}

function buildCopyRecord(
  options: CopyInstanceOptions,
  newId: string,
  name: string
): InstanceRecord {
  const source = options.record
  const record: InstanceRecord = {
    schemaVersion: 3,
    id: newId,
    name,
    directory: newId,
    rootId: options.rootId,
    minecraftVersion: source.minecraftVersion,
    loader: { ...source.loader },
    java: { ...source.java },
    ...(source.preferences ? { preferences: clonePreferences(source.preferences) } : {}),
    revision: 1,
    ...(source.runtimeJavaMajor !== undefined ? { runtimeJavaMajor: source.runtimeJavaMajor } : {}),
    ...(source.installerJavaMajor !== undefined
      ? { installerJavaMajor: source.installerJavaMajor }
      : {}),
    source: cloneSource(source.source),
    installedAt: (options.now?.() ?? new Date()).toISOString(),
    installTaskId: `copy-${newId}`,
    modCount: source.modCount
  }
  return validateInstanceRecord(record)
}

function copyCancelled(): BusinessError {
  return businessError('TASK_CANCELLED', {
    message: '复制已取消，未创建实例副本。'
  })
}

function assertNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw copyCancelled()
}

function progressFor(
  completedFiles: number,
  completedBytes: number,
  totals: InstanceCategoryTotals
): TaskProgress {
  const percent =
    totals.totalBytes > 0
      ? Math.min(100, Math.round((completedBytes / totals.totalBytes) * 100))
      : totals.fileCount > 0
        ? Math.min(100, Math.round((completedFiles / totals.fileCount) * 100))
        : 100
  return {
    completedFiles,
    completedBytes,
    totalFiles: totals.fileCount,
    totalBytes: totals.totalBytes,
    percent
  }
}

async function createTargetDirectory(targetDir: string): Promise<void> {
  try {
    await lstat(targetDir)
    throw businessError('CONTENT_CONFLICT', { message: '目标实例目录已存在，不能覆盖。' })
  } catch (error) {
    if (isBusinessError(error)) throw error
    if (!isEnoent(error)) throw transferIoError('target-stat')
  }
  try {
    await mkdir(dirname(targetDir), { recursive: true })
    await mkdir(targetDir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw businessError('CONTENT_CONFLICT', { message: '目标实例目录已存在，不能覆盖。' })
    }
    throw transferIoError('target-create')
  }
}

export async function copyInstance(options: CopyInstanceOptions): Promise<InstanceRecord> {
  if (typeof options.rootId !== 'string' || !UUID_PATTERN.test(options.rootId)) {
    throw businessError('INVALID_INPUT', { context: { field: 'rootId' } })
  }
  const name = normalizeCopyName(options.name)
  const tree = await collectInstanceTransfer(options.sourceDir, options)
  assertInstanceCopyLimits(tree.copy)
  await createTargetDirectory(options.targetDir)
  const progress = options.onProgress
  let completedFiles = 0
  let completedBytes = 0
  try {
    progress?.(progressFor(0, 0, tree.copy))
    for (const directory of tree.directories) {
      assertNotCancelled(options.signal)
      await mkdir(join(options.targetDir, ...splitSegments(directory)), { recursive: true })
    }
    for (const file of tree.files) {
      assertNotCancelled(options.signal)
      const destination = join(options.targetDir, ...splitSegments(file.relativePath))
      await mkdir(dirname(destination), { recursive: true })
      await copyFile(file.absolutePath, destination)
      if (process.platform !== 'win32') {
        await chmod(destination, file.mode & 0o777)
      }
      completedFiles += 1
      completedBytes += file.sizeBytes
      progress?.(progressFor(completedFiles, completedBytes, tree.copy))
    }
    assertNotCancelled(options.signal)
    const record = buildCopyRecord(options, randomUUID(), name)
    await writeJsonAtomic(join(options.targetDir, 'instance.json'), record)
    return record
  } catch (error) {
    await rm(options.targetDir, { recursive: true, force: true }).catch(() => undefined)
    if (isBusinessError(error)) throw error
    const reason = (error as NodeJS.ErrnoException)?.code
    throw businessError('IO_ERROR', {
      message: '复制实例文件失败，请检查磁盘空间和权限。',
      context: { reason: typeof reason === 'string' ? reason : 'unknown' }
    })
  }
}
