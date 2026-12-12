import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import * as tar from 'tar'
import type { InstanceBackupSummary, RestorePreview } from '../../shared/dto-capabilities'
import type { InstanceRecord, TaskProgress } from '../../shared/dto'
import { businessError, isBusinessError, type BusinessError } from '../../shared/errors'
import { isSafePathSegment } from '../../shared/paths'
import { writeJsonAtomic } from '../fs/atomic'
import { isEnoent } from '../fs/content'
import { hashFile } from '../fs/hash'
import { normalizePackPath, resolveInside } from '../fs/paths'
import {
  assertInstanceCopyLimits,
  collectInstanceTransfer,
  type InstanceCopyLimits
} from './operations'
import { validateInstanceRecord } from './store'

export const INSTANCE_BACKUP_FORMAT = 'xauatmcl-instance-backup'
export const BACKUP_SCHEMA_VERSION = 1

export const BACKUP_LIMITS = {
  maxEntries: 50_000,
  maxTotalBytes: 20 * 1024 * 1024 * 1024,
  maxEntryBytes: 4 * 1024 * 1024 * 1024,
  maxManifestBytes: 16 * 1024 * 1024
} as const

const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHORT_ID_PATTERN = /^[0-9a-f]{8}$/

export interface BackupManifestEntry {
  path: string
  sizeBytes: number
  sha256: string
}

export interface BackupManifestBase {
  format: string
  schemaVersion: 1
  createdAt: string
  archiveSha256: string
  archiveBytes: number
  entries: BackupManifestEntry[]
}

export interface InstanceBackupManifest extends BackupManifestBase {
  format: typeof INSTANCE_BACKUP_FORMAT
  sourceInstanceId: string
  name: string
  minecraftVersion: string
  loader: {
    type: string
    version: string
    versionId: string
  }
  modCount: number
  includes: {
    saves: boolean
    screenshots: boolean
  }
}

export interface BackupArchiveEntryInfo {
  path: string
  sizeBytes: number
  type: 'file' | 'directory'
}

export interface CreateInstanceBackupOptions {
  instanceDir: string
  record: InstanceRecord
  backupDir: string
  includeSaves: boolean
  includeScreenshots: boolean
  taskId?: string
  signal?: AbortSignal
  onProgress?: (progress: TaskProgress) => void
  now?: () => Date
}

export interface RestoreInstanceBackupOptions {
  archivePath: string
  manifestPath?: string
  targetDir: string
  record: InstanceRecord
  signal?: AbortSignal
  onProgress?: (progress: TaskProgress) => void
}

export interface RestorePreviewDetail extends RestorePreview {
  backupFileName: string
  sourceInstanceId: string
}

export interface CreateBackupArchiveOptions {
  sourceDir: string
  archivePath: string
  filePaths: readonly string[]
  directoryPaths?: readonly string[]
  signal?: AbortSignal
  onProgress?: (progress: TaskProgress) => void
  totalBytes?: number
}

export interface BuildBackupEntriesOptions {
  signal?: AbortSignal
  onProgress?: (progress: TaskProgress) => void
  totalBytes?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function backupInvalid(message: string, reason?: string): BusinessError {
  return businessError('INSTANCE_INVALID', {
    message,
    ...(reason ? { context: { reason } } : {})
  })
}

function pathUnsafe(pathValue: string): BusinessError {
  return businessError('PACK_PATH_UNSAFE', {
    message: '备份内容包含不安全的文件路径，已拒绝。',
    context: { path: pathValue.slice(0, 200) }
  })
}

function backupCancelled(message: string): BusinessError {
  return businessError('TASK_CANCELLED', { message })
}

function assertNotCancelled(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted) throw backupCancelled(message)
}

function mapBackupIoError(error: unknown, message: string): BusinessError {
  if (isBusinessError(error)) return error
  const reason = (error as NodeJS.ErrnoException)?.code
  return businessError('IO_ERROR', {
    message,
    context: { reason: typeof reason === 'string' ? reason : 'unknown' }
  })
}

export function normalizeManifestPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024) {
    throw pathUnsafe(typeof value === 'string' ? value : '')
  }
  if (value.includes('\\')) throw pathUnsafe(value)
  const normalized = normalizePackPath(value)
  if (normalized !== value) throw pathUnsafe(value)
  return normalized
}

function parseManifestEntries(value: unknown): BackupManifestEntry[] {
  if (!Array.isArray(value)) throw backupInvalid('备份清单缺少文件列表。')
  if (value.length > BACKUP_LIMITS.maxEntries) {
    throw backupInvalid('备份文件数量超过安全上限，已拒绝。')
  }
  const entries: BackupManifestEntry[] = []
  const seen = new Set<string>()
  let totalBytes = 0
  for (const item of value) {
    if (!isRecord(item)) throw backupInvalid('备份清单条目无效。')
    const pathValue = normalizeManifestPath(item.path)
    if (!isNonNegativeInteger(item.sizeBytes) || item.sizeBytes > BACKUP_LIMITS.maxEntryBytes) {
      throw backupInvalid('备份清单中的文件大小无效。')
    }
    if (typeof item.sha256 !== 'string' || !SHA256_PATTERN.test(item.sha256)) {
      throw backupInvalid('备份清单中的文件校验值无效。')
    }
    const key = pathValue.toLowerCase()
    if (seen.has(key)) throw backupInvalid('备份清单包含重复的文件路径。')
    seen.add(key)
    totalBytes += item.sizeBytes
    if (totalBytes > BACKUP_LIMITS.maxTotalBytes) {
      throw backupInvalid('备份内容超过大小上限，已拒绝。')
    }
    entries.push({ path: pathValue, sizeBytes: item.sizeBytes, sha256: item.sha256.toLowerCase() })
  }
  return entries
}

export function parseBackupManifestBase(
  value: unknown,
  expectedFormat: string
): BackupManifestBase {
  if (!isRecord(value)) throw backupInvalid('备份清单格式无效。')
  if (value.format !== expectedFormat) throw backupInvalid('备份清单格式不匹配。')
  if (value.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw backupInvalid('备份清单版本不受支持。')
  }
  if (typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt))) {
    throw backupInvalid('备份清单的创建时间无效。')
  }
  if (typeof value.archiveSha256 !== 'string' || !SHA256_PATTERN.test(value.archiveSha256)) {
    throw backupInvalid('备份清单的归档校验值无效。')
  }
  if (!isNonNegativeInteger(value.archiveBytes)) {
    throw backupInvalid('备份清单的归档大小无效。')
  }
  return {
    format: expectedFormat,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    createdAt: value.createdAt,
    archiveSha256: value.archiveSha256.toLowerCase(),
    archiveBytes: value.archiveBytes,
    entries: parseManifestEntries(value.entries)
  }
}

export function parseInstanceBackupManifest(value: unknown): InstanceBackupManifest {
  const base = parseBackupManifestBase(value, INSTANCE_BACKUP_FORMAT)
  if (!isRecord(value)) throw backupInvalid('备份清单格式无效。')
  if (typeof value.sourceInstanceId !== 'string' || !UUID_PATTERN.test(value.sourceInstanceId)) {
    throw backupInvalid('备份清单的实例标识无效。')
  }
  if (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > 120) {
    throw backupInvalid('备份清单的实例名称无效。')
  }
  if (
    typeof value.minecraftVersion !== 'string' ||
    value.minecraftVersion.length === 0 ||
    value.minecraftVersion.length > 40
  ) {
    throw backupInvalid('备份清单的游戏版本无效。')
  }
  if (!isRecord(value.loader)) throw backupInvalid('备份清单的加载器信息无效。')
  const loader = value.loader
  if (
    typeof loader.type !== 'string' ||
    loader.type.length === 0 ||
    loader.type.length > 40 ||
    typeof loader.version !== 'string' ||
    loader.version.length === 0 ||
    loader.version.length > 80 ||
    typeof loader.versionId !== 'string' ||
    loader.versionId.length === 0 ||
    loader.versionId.length > 120
  ) {
    throw backupInvalid('备份清单的加载器信息无效。')
  }
  if (!isNonNegativeInteger(value.modCount)) {
    throw backupInvalid('备份清单的 Mod 数量无效。')
  }
  if (
    !isRecord(value.includes) ||
    typeof value.includes.saves !== 'boolean' ||
    typeof value.includes.screenshots !== 'boolean'
  ) {
    throw backupInvalid('备份清单的包含项无效。')
  }
  return {
    ...base,
    format: INSTANCE_BACKUP_FORMAT,
    sourceInstanceId: value.sourceInstanceId,
    name: value.name,
    minecraftVersion: value.minecraftVersion,
    loader: { type: loader.type, version: loader.version, versionId: loader.versionId },
    modCount: value.modCount,
    includes: { saves: value.includes.saves, screenshots: value.includes.screenshots }
  }
}

async function readManifestJson(filePath: string): Promise<unknown> {
  let info: Stats
  try {
    info = await stat(filePath)
  } catch (error) {
    if (isEnoent(error)) {
      throw businessError('CONTENT_NOT_FOUND', {
        message: '找不到备份清单文件。',
        context: { reason: 'manifest-missing' }
      })
    }
    throw mapBackupIoError(error, '无法读取备份清单。')
  }
  if (!info.isFile() || info.size > BACKUP_LIMITS.maxManifestBytes) {
    throw backupInvalid('备份清单超过大小上限或不是普通文件。')
  }
  let raw: string
  try {
    raw = await readFile(filePath, 'utf8')
  } catch (error) {
    throw mapBackupIoError(error, '无法读取备份清单。')
  }
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw backupInvalid('备份清单已损坏，无法解析。')
  }
}

export function manifestPathForArchive(archivePath: string): string {
  return `${archivePath}.manifest.json`
}

async function loadInstanceBackupManifest(
  archivePath: string,
  manifestPath?: string
): Promise<InstanceBackupManifest> {
  return parseInstanceBackupManifest(
    await readManifestJson(manifestPath ?? manifestPathForArchive(archivePath))
  )
}

export function sanitizeBackupName(value: string): string {
  const cleaned = value
    .trim()
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+/, '')
    .replace(/[.\s]+$/, '')
    .slice(0, 60)
  if (cleaned.length === 0) return 'backup'
  return isSafePathSegment(cleaned) ? cleaned : 'backup'
}

export function formatBackupTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export function createBackupFileName(baseName: string, date: Date, shortId: string): string {
  return `${sanitizeBackupName(baseName)}-${formatBackupTimestamp(date)}-${shortId}.tar.gz`
}

function newShortId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 8)
}

async function requireDirectory(directory: string, message: string): Promise<void> {
  try {
    const info = await stat(directory)
    if (!info.isDirectory()) throw new Error('not-directory')
  } catch (error) {
    if (isBusinessError(error)) throw error
    throw businessError('IO_ERROR', {
      message,
      context: { reason: (error as NodeJS.ErrnoException).code ?? 'not-directory' }
    })
  }
}

export async function buildBackupEntries(
  sourceDir: string,
  relativePaths: readonly string[],
  options: BuildBackupEntriesOptions = {}
): Promise<BackupManifestEntry[]> {
  if (relativePaths.length > BACKUP_LIMITS.maxEntries) {
    throw backupInvalid('备份文件数量超过安全上限，已拒绝。')
  }
  const entries: BackupManifestEntry[] = []
  let totalBytes = 0
  let completedBytes = 0
  for (let index = 0; index < relativePaths.length; index += 1) {
    assertNotCancelled(options.signal, '备份已取消，未生成备份文件。')
    const relativePath = normalizeManifestPath(relativePaths[index])
    let info: Stats
    try {
      info = await lstat(join(sourceDir, ...relativePath.split('/')))
    } catch (error) {
      throw mapBackupIoError(error, '读取备份文件失败。')
    }
    if (!info.isFile() || info.isSymbolicLink()) {
      throw backupInvalid(`备份内容包含不可用文件：${relativePath}`)
    }
    if (info.size > BACKUP_LIMITS.maxEntryBytes) {
      throw backupInvalid(`单个文件超过备份上限：${relativePath}`)
    }
    totalBytes += info.size
    if (totalBytes > BACKUP_LIMITS.maxTotalBytes) {
      throw backupInvalid('备份内容超过大小上限，已拒绝。')
    }
    let sha256: string
    try {
      sha256 = await hashFile(join(sourceDir, ...relativePath.split('/')), 'sha256')
    } catch (error) {
      throw mapBackupIoError(error, '计算备份文件校验值失败。')
    }
    entries.push({ path: relativePath, sizeBytes: info.size, sha256 })
    completedBytes += info.size
    options.onProgress?.({
      completedFiles: index + 1,
      completedBytes,
      totalFiles: relativePaths.length,
      ...(options.totalBytes !== undefined ? { totalBytes: options.totalBytes } : {}),
      percent:
        options.totalBytes && options.totalBytes > 0
          ? Math.min(100, Math.round((completedBytes / options.totalBytes) * 100))
          : Math.round(((index + 1) / relativePaths.length) * 100)
    })
  }
  return entries
}

function isLinkLike(entry: Stats | { type?: string }): boolean {
  const candidate = entry as { type?: string; isSymbolicLink?: () => boolean }
  if (candidate.type === 'SymbolicLink' || candidate.type === 'Link') return true
  return candidate.isSymbolicLink?.() === true
}

function entryPathForArchive(pathValue: string): string {
  if (pathValue.endsWith('/')) return pathValue.slice(0, -1)
  return pathValue
}

export async function createBackupArchive(options: CreateBackupArchiveOptions): Promise<void> {
  assertNotCancelled(options.signal, '备份已取消，未生成备份文件。')
  const fileSet = new Set(options.filePaths)
  const directorySet = new Set(options.directoryPaths ?? [])
  const allowed = new Set<string>([...fileSet, ...directorySet])
  try {
    await tar.create(
      {
        file: options.archivePath,
        cwd: options.sourceDir,
        gzip: { level: 6 },
        portable: true,
        noDirRecurse: true,
        follow: false,
        strict: true,
        filter: (pathValue: string, entry: Stats | tar.ReadEntry) => {
          const normalized = entryPathForArchive(pathValue)
          if (isLinkLike(entry)) throw pathUnsafe(normalized)
          if (!allowed.has(normalized)) return false
          return true
        }
      },
      [...directorySet, ...fileSet]
    )
  } catch (error) {
    if (isBusinessError(error)) throw error
    throw mapBackupIoError(error, '写入备份归档失败。')
  }
  options.onProgress?.({
    completedFiles: options.filePaths.length,
    completedBytes: options.totalBytes ?? 0,
    totalFiles: options.filePaths.length,
    ...(options.totalBytes !== undefined ? { totalBytes: options.totalBytes } : {}),
    percent: 100
  })
}

export async function listBackupArchiveEntries(
  archivePath: string
): Promise<BackupArchiveEntryInfo[]> {
  const entries: BackupArchiveEntryInfo[] = []
  const seen = new Set<string>()
  let fileBytes = 0
  const onReadEntry = (entry: tar.ReadEntry): void => {
    if (entry.meta) return
    const normalized = entryPathForArchive(entry.path)
    const safePath = normalizeManifestPath(normalized)
    if (isLinkLike(entry)) throw pathUnsafe(safePath)
    if (entry.type !== 'File' && entry.type !== 'Directory') {
      throw backupInvalid('备份归档包含不支持的文件类型，已拒绝。')
    }
    if (seen.has(safePath.toLowerCase())) {
      throw backupInvalid('备份归档包含重复的文件路径，已拒绝。')
    }
    seen.add(safePath.toLowerCase())
    if (entries.length >= BACKUP_LIMITS.maxEntries) {
      throw backupInvalid('备份归档条目数量超过安全上限，已拒绝。')
    }
    if (entry.type === 'File') {
      if (entry.size > BACKUP_LIMITS.maxEntryBytes) {
        throw backupInvalid(`备份归档中的单个文件超过大小上限：${safePath}`)
      }
      fileBytes += entry.size
      if (fileBytes > BACKUP_LIMITS.maxTotalBytes) {
        throw backupInvalid('备份归档解压大小超过安全上限，已拒绝。')
      }
      entries.push({ path: safePath, sizeBytes: entry.size, type: 'file' })
    } else {
      entries.push({ path: safePath, sizeBytes: 0, type: 'directory' })
    }
  }
  try {
    await tar.list({ file: archivePath, gzip: true, strict: true, onReadEntry })
  } catch (error) {
    if (isBusinessError(error)) throw error
    if (isEnoent(error)) {
      throw businessError('CONTENT_NOT_FOUND', { message: '找不到备份归档文件。' })
    }
    throw backupInvalid('无法读取备份归档，文件可能已损坏。')
  }
  return entries
}

export function assertArchiveMatchesManifest(
  archiveEntries: readonly BackupArchiveEntryInfo[],
  manifest: BackupManifestBase
): void {
  const expected = new Map<string, BackupManifestEntry>()
  for (const entry of manifest.entries) expected.set(entry.path.toLowerCase(), entry)
  const directoryPaths = new Set<string>()
  for (const entry of archiveEntries) {
    if (entry.type === 'directory') {
      directoryPaths.add(entry.path.toLowerCase())
      if (expected.has(entry.path.toLowerCase())) {
        throw backupInvalid('备份归档中的文件与目录路径冲突，已拒绝。')
      }
      continue
    }
    const manifestEntry = expected.get(entry.path.toLowerCase())
    if (!manifestEntry) {
      throw backupInvalid(`备份归档包含清单之外的文件：${entry.path}`)
    }
    if (manifestEntry.sizeBytes !== entry.sizeBytes) {
      throw backupInvalid(`备份归档文件大小与清单不一致：${entry.path}`)
    }
    expected.delete(entry.path.toLowerCase())
  }
  if (expected.size > 0) {
    const missing = [...expected.values()][0]
    throw backupInvalid(`备份归档缺少清单中的文件：${missing?.path ?? 'unknown'}`)
  }
  for (const entry of manifest.entries) {
    if (directoryPaths.has(entry.path.toLowerCase())) {
      throw backupInvalid('备份清单中的文件路径与归档目录冲突，已拒绝。')
    }
  }
}

export async function verifyBackupArchive(
  archivePath: string,
  manifest: BackupManifestBase
): Promise<void> {
  let sizeBytes: number
  try {
    const info = await stat(archivePath)
    if (!info.isFile()) throw backupInvalid('备份归档不是普通文件。')
    sizeBytes = info.size
  } catch (error) {
    if (isBusinessError(error)) throw error
    if (isEnoent(error)) {
      throw businessError('CONTENT_NOT_FOUND', { message: '找不到备份归档文件。' })
    }
    throw mapBackupIoError(error, '无法读取备份归档。')
  }
  if (sizeBytes !== manifest.archiveBytes) {
    throw backupInvalid('备份归档大小与清单不一致，可能已损坏。')
  }
  let sha256: string
  try {
    sha256 = await hashFile(archivePath, 'sha256')
  } catch (error) {
    throw mapBackupIoError(error, '计算备份归档校验值失败。')
  }
  if (sha256.toLowerCase() !== manifest.archiveSha256) {
    throw backupInvalid('备份归档校验失败，文件可能已被修改或损坏。')
  }
}

export async function extractBackupArchive(
  archivePath: string,
  targetDir: string,
  signal?: AbortSignal
): Promise<void> {
  assertNotCancelled(signal, '恢复已取消，未写入实例。')
  let entries = 0
  let totalBytes = 0
  try {
    await tar.x({
      file: archivePath,
      cwd: targetDir,
      gzip: true,
      strict: true,
      preservePaths: false,
      filter: (pathValue: string, entry: Stats | tar.ReadEntry) => {
        const normalized = normalizeManifestPath(entryPathForArchive(pathValue))
        if (isLinkLike(entry)) throw pathUnsafe(normalized)
        const type = (entry as { type?: string }).type
        if (type !== undefined && type !== 'File' && type !== 'Directory') {
          throw backupInvalid('备份归档包含不支持的文件类型，已拒绝。')
        }
        entries += 1
        if (entries > BACKUP_LIMITS.maxEntries) {
          throw backupInvalid('备份归档条目数量超过安全上限，已拒绝。')
        }
        if (type === 'File') {
          const size = (entry as tar.ReadEntry).size
          if (size > BACKUP_LIMITS.maxEntryBytes) {
            throw backupInvalid('备份归档中的单个文件超过大小上限，已拒绝。')
          }
          totalBytes += size
          if (totalBytes > BACKUP_LIMITS.maxTotalBytes) {
            throw backupInvalid('备份归档解压大小超过安全上限，已拒绝。')
          }
        }
        return true
      }
    })
  } catch (error) {
    if (isBusinessError(error)) throw error
    throw mapBackupIoError(error, '解压备份归档失败。')
  }
}

async function assertTargetAbsent(targetDir: string): Promise<void> {
  try {
    await lstat(targetDir)
    throw businessError('CONTENT_CONFLICT', { message: '目标目录已存在，不能覆盖恢复。' })
  } catch (error) {
    if (isBusinessError(error)) throw error
    if (!isEnoent(error)) throw mapBackupIoError(error, '无法检查恢复目标目录。')
  }
}

async function verifyExtractedFiles(
  targetDir: string,
  entries: readonly BackupManifestEntry[],
  signal?: AbortSignal,
  onProgress?: (progress: TaskProgress) => void
): Promise<void> {
  const totalBytes = entries.reduce((sum, entry) => sum + entry.sizeBytes, 0)
  let completedFiles = 0
  let completedBytes = 0
  for (const entry of entries) {
    assertNotCancelled(signal, '恢复已取消，未写入实例。')
    const destination = resolveInside(targetDir, entry.path)
    let info: Stats
    try {
      info = await lstat(destination)
    } catch (error) {
      if (isEnoent(error)) throw backupInvalid(`恢复后的文件缺失：${entry.path}`)
      throw mapBackupIoError(error, '校验恢复文件失败。')
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.sizeBytes) {
      throw backupInvalid(`恢复后的文件大小不匹配：${entry.path}`)
    }
    let sha256: string
    try {
      sha256 = await hashFile(destination, 'sha256')
    } catch (error) {
      throw mapBackupIoError(error, '校验恢复文件失败。')
    }
    if (sha256.toLowerCase() !== entry.sha256) {
      throw backupInvalid(`恢复后的文件校验失败：${entry.path}`)
    }
    completedFiles += 1
    completedBytes += entry.sizeBytes
    onProgress?.({
      completedFiles,
      completedBytes,
      totalFiles: entries.length,
      totalBytes,
      percent:
        totalBytes > 0
          ? Math.min(100, Math.round((completedBytes / totalBytes) * 100))
          : Math.round((completedFiles / entries.length) * 100)
    })
  }
}

export async function createInstanceBackup(
  options: CreateInstanceBackupOptions
): Promise<InstanceBackupSummary> {
  await requireDirectory(options.backupDir, '备份目录不存在，无法创建备份。')
  const tree = await collectInstanceTransfer(options.instanceDir, options)
  const limits: InstanceCopyLimits = {
    maxFiles: BACKUP_LIMITS.maxEntries,
    maxTotalBytes: BACKUP_LIMITS.maxTotalBytes
  }
  assertInstanceCopyLimits(tree.copy, limits)
  const createdAtDate = options.now?.() ?? new Date()
  const shortId = newShortId()
  if (!SHORT_ID_PATTERN.test(shortId)) throw backupInvalid('无法生成备份标识。')
  const fileName = createBackupFileName(options.record.name, createdAtDate, shortId)
  const archivePath = join(options.backupDir, fileName)
  const manifestPath = manifestPathForArchive(archivePath)
  if (await fileExists(archivePath)) {
    throw businessError('CONTENT_CONFLICT', { message: '同名备份文件已存在，请重试。' })
  }
  try {
    const entries = await buildBackupEntries(
      options.instanceDir,
      tree.files.map((file) => file.relativePath),
      {
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
        totalBytes: tree.copy.totalBytes
      }
    )
    assertNotCancelled(options.signal, '备份已取消，未生成备份文件。')
    await createBackupArchive({
      sourceDir: options.instanceDir,
      archivePath,
      filePaths: tree.files.map((file) => file.relativePath),
      directoryPaths: tree.directories,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      totalBytes: tree.copy.totalBytes
    })
    assertNotCancelled(options.signal, '备份已取消，未生成备份文件。')
    const archiveBytes = (await lstat(archivePath)).size
    const archiveSha256 = await hashFile(archivePath, 'sha256')
    const manifest: InstanceBackupManifest = {
      format: INSTANCE_BACKUP_FORMAT,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      createdAt: createdAtDate.toISOString(),
      sourceInstanceId: options.record.id,
      name: options.record.name,
      minecraftVersion: options.record.minecraftVersion,
      loader: {
        type: options.record.loader.type,
        version: options.record.loader.version,
        versionId: options.record.loader.versionId
      },
      modCount: options.record.modCount,
      includes: {
        saves: options.includeSaves,
        screenshots: options.includeScreenshots
      },
      archiveSha256,
      archiveBytes,
      entries
    }
    await writeJsonAtomic(manifestPath, manifest)
    return {
      id: fileName,
      fileName,
      sizeBytes: archiveBytes,
      createdAt: manifest.createdAt,
      includeSaves: options.includeSaves,
      includeScreenshots: options.includeScreenshots
    }
  } catch (error) {
    await rm(archivePath, { force: true }).catch(() => undefined)
    await rm(manifestPath, { force: true }).catch(() => undefined)
    throw mapBackupIoError(error, '创建实例备份失败。')
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await lstat(filePath)
    return true
  } catch (error) {
    if (isEnoent(error)) return false
    throw mapBackupIoError(error, '无法检查备份文件。')
  }
}

export async function listInstanceBackups(backupDir: string): Promise<InstanceBackupSummary[]> {
  let entries
  try {
    entries = await readdir(backupDir, { withFileTypes: true })
  } catch (error) {
    if (isEnoent(error)) return []
    throw mapBackupIoError(error, '无法读取备份目录。')
  }
  const summaries: InstanceBackupSummary[] = []
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    if (!entry.name.toLowerCase().endsWith('.tar.gz')) continue
    if (entry.name.startsWith('.')) continue
    const archivePath = join(backupDir, entry.name)
    try {
      const manifest = parseInstanceBackupManifest(
        await readManifestJson(manifestPathForArchive(archivePath))
      )
      const info = await stat(archivePath)
      if (!info.isFile() || info.size !== manifest.archiveBytes) continue
      summaries.push({
        id: entry.name,
        fileName: entry.name,
        sizeBytes: manifest.archiveBytes,
        createdAt: manifest.createdAt,
        includeSaves: manifest.includes.saves,
        includeScreenshots: manifest.includes.screenshots
      })
    } catch {
      // A missing or corrupt sidecar makes the archive unlisted, not fatal.
    }
  }
  summaries.sort((left, right) => {
    const byTime = right.createdAt.localeCompare(left.createdAt)
    return byTime !== 0 ? byTime : right.fileName.localeCompare(left.fileName)
  })
  return summaries
}

export async function previewInstanceRestore(
  archivePath: string,
  manifestPath?: string
): Promise<RestorePreviewDetail> {
  const manifest = await loadInstanceBackupManifest(archivePath, manifestPath)
  await verifyBackupArchive(archivePath, manifest)
  const archiveEntries = await listBackupArchiveEntries(archivePath)
  assertArchiveMatchesManifest(archiveEntries, manifest)
  const totalBytes = manifest.entries.reduce((sum, entry) => sum + entry.sizeBytes, 0)
  return {
    backupId: basename(archivePath),
    backupFileName: basename(archivePath),
    sourceInstanceId: manifest.sourceInstanceId,
    name: manifest.name,
    minecraftVersion: manifest.minecraftVersion,
    loaderType: manifest.loader.type,
    loaderVersion: manifest.loader.version,
    fileCount: manifest.entries.length,
    totalBytes,
    includeSaves: manifest.includes.saves,
    includeScreenshots: manifest.includes.screenshots
  }
}

export async function restoreInstanceBackup(
  options: RestoreInstanceBackupOptions
): Promise<InstanceRecord> {
  const manifest = await loadInstanceBackupManifest(options.archivePath, options.manifestPath)
  const record = validateInstanceRecord(options.record)
  await verifyBackupArchive(options.archivePath, manifest)
  const archiveEntries = await listBackupArchiveEntries(options.archivePath)
  assertArchiveMatchesManifest(archiveEntries, manifest)
  await assertTargetAbsent(options.targetDir)
  try {
    await mkdir(dirname(options.targetDir), { recursive: true })
    await mkdir(options.targetDir)
    await extractBackupArchive(options.archivePath, options.targetDir, options.signal)
    assertNotCancelled(options.signal, '恢复已取消，未写入实例。')
    await verifyExtractedFiles(
      options.targetDir,
      manifest.entries,
      options.signal,
      options.onProgress
    )
    assertNotCancelled(options.signal, '恢复已取消，未写入实例。')
    await writeJsonAtomic(join(options.targetDir, 'instance.json'), record)
    return record
  } catch (error) {
    await rm(options.targetDir, { recursive: true, force: true }).catch(() => undefined)
    throw mapBackupIoError(error, '恢复实例备份失败。')
  }
}
