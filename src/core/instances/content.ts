import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import { constants as fsConstants } from 'node:fs'
import { copyFile, lstat, mkdir, open, readFile, readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { TaskProgress } from '../../shared/dto'
import type {
  ScreenshotExportResult,
  ScreenshotInfo,
  WorldBackupEntry,
  WorldBackupResult,
  WorldInfo
} from '../../shared/dto-capabilities'
import { businessError, isBusinessError } from '../../shared/errors'
import { isSafePathSegment } from '../../shared/paths'
import { writeJsonAtomic } from '../fs/atomic'
import { isEnoent } from '../fs/content'
import { hashFile } from '../fs/hash'
import { resolveInside } from '../fs/paths'
import {
  BACKUP_LIMITS,
  assertArchiveMatchesManifest,
  buildBackupEntries,
  createBackupArchive,
  createBackupFileName,
  extractBackupArchive,
  listBackupArchiveEntries,
  manifestPathForArchive,
  normalizeManifestPath,
  parseBackupManifestBase,
  verifyBackupArchive,
  type BackupManifestBase,
  type BackupManifestEntry
} from './backup'
import { getCompound, getInt, getLong, getString, readNbtGzipFile } from './nbt'

export const WORLD_BACKUP_FORMAT = 'xauatmcl-world-backup'
export const WORLD_BACKUP_SCHEMA_VERSION = 1 as const
export const WORLD_BACKUP_LIMITS = {
  maxFiles: BACKUP_LIMITS.maxEntries,
  maxTotalBytes: BACKUP_LIMITS.maxTotalBytes,
  maxEntryBytes: BACKUP_LIMITS.maxEntryBytes,
  maxManifestBytes: BACKUP_LIMITS.maxManifestBytes,
  maxWorlds: 5000,
  maxScreenshots: 5000,
  maxScreenshotExports: 500
} as const

const LEVEL_DAT_LIMIT_BYTES = 2 * 1024 * 1024
const MAX_WORLD_DEPTH = 64
const MAX_DISPLAY_NAME_LENGTH = 120
const MAX_GAME_VERSION_LENGTH = 40
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_HEADER_BYTES = 24
const MAX_PNG_DIMENSION = 100_000

export interface WorldBackupManifest extends BackupManifestBase {
  format: typeof WORLD_BACKUP_FORMAT
  folderName: string
  name: string
  gameVersion?: string
}

export interface BackupWorldOptions {
  signal?: AbortSignal
  onProgress?: (progress: TaskProgress) => void
  now?: () => Date
}

export interface WorldDetail extends WorldInfo {
  /** True when level.dat could be parsed; corrupt worlds remain listable. */
  readable: boolean
  gameType?: string
}

export interface ScreenshotDetail extends ScreenshotInfo {
  width?: number
  height?: number
}

export interface ScreenshotExportDetail extends ScreenshotExportResult {
  skipped: string[]
}

interface WorldMetadata {
  name?: string
  gameVersion?: string
  gameType?: string
  lastPlayedMs?: number
}

interface WorldTreeFile {
  relativePath: string
  sizeBytes: number
}

interface WorldTree {
  files: WorldTreeFile[]
  directories: string[]
  totalBytes: number
}

interface DirectoryMeasurement {
  sizeBytes: number
  lastModifiedMs: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function contentInvalid(message: string, reason?: string): ReturnType<typeof businessError> {
  return businessError('INSTANCE_INVALID', {
    message,
    ...(reason ? { context: { reason } } : {})
  })
}

function mapWorldIoError(error: unknown, message: string): ReturnType<typeof businessError> {
  if (isBusinessError(error)) return error
  const reason = (error as NodeJS.ErrnoException)?.code
  return businessError('IO_ERROR', {
    message,
    context: { reason: typeof reason === 'string' ? reason : 'unknown' }
  })
}

function isCancelledMessage(error: unknown): boolean {
  return isBusinessError(error) && error.code === 'TASK_CANCELLED'
}

async function lstatOrUndefined(filePath: string): Promise<Stats | undefined> {
  try {
    return await lstat(filePath)
  } catch (error) {
    if (isEnoent(error)) return undefined
    throw mapWorldIoError(error, '无法读取文件信息。')
  }
}

function assertWorldFolderName(value: string): string {
  if (typeof value !== 'string' || !isSafePathSegment(value) || value.startsWith('.')) {
    throw businessError('INVALID_INPUT', { context: { field: 'worldFolderName' } })
  }
  return value
}

async function requireRealDirectory(directory: string, message: string): Promise<Stats> {
  const info = await lstatOrUndefined(directory)
  if (!info) {
    throw businessError('CONTENT_NOT_FOUND', { message })
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw contentInvalid(message, 'not-directory')
  }
  return info
}

function gameTypeName(value: number | undefined): string | undefined {
  switch (value) {
    case 0:
      return 'survival'
    case 1:
      return 'creative'
    case 2:
      return 'adventure'
    case 3:
      return 'spectator'
    default:
      return undefined
  }
}

async function readWorldMetadata(worldDir: string): Promise<WorldMetadata> {
  const root = await readNbtGzipFile(join(worldDir, 'level.dat'), {
    maxBytes: LEVEL_DAT_LIMIT_BYTES
  })
  const data = getCompound(root.value, 'Data')
  if (!data) throw contentInvalid('level.dat 缺少世界数据标签。')
  const metadata: WorldMetadata = {}
  const rawName = getString(data, 'LevelName')?.trim()
  if (rawName && rawName.length <= MAX_DISPLAY_NAME_LENGTH) metadata.name = rawName
  const version = getCompound(data, 'Version')
  const versionName = version ? getString(version, 'Name')?.trim() : undefined
  if (versionName && versionName.length <= MAX_GAME_VERSION_LENGTH) {
    metadata.gameVersion = versionName
  }
  const lastPlayed = getLong(data, 'LastPlayed')
  const oneYearAhead = Date.now() + 366 * 24 * 60 * 60 * 1000
  if (lastPlayed !== undefined && lastPlayed > 0 && lastPlayed <= oneYearAhead) {
    metadata.lastPlayedMs = lastPlayed
  }
  const gameType = gameTypeName(getInt(data, 'GameType'))
  if (gameType) metadata.gameType = gameType
  return metadata
}

async function measureDirectory(
  root: string,
  maxEntries = WORLD_BACKUP_LIMITS.maxFiles
): Promise<DirectoryMeasurement> {
  const rootInfo = await lstat(root)
  let sizeBytes = 0
  let lastModifiedMs = rootInfo.mtimeMs
  let visited = 0
  const pending: Array<{ absolute: string; depth: number }> = [{ absolute: root, depth: 0 }]
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current) break
    let entries
    try {
      entries = await readdir(current.absolute, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      visited += 1
      if (visited > maxEntries) return { sizeBytes, lastModifiedMs }
      const absolute = join(current.absolute, entry.name)
      let info: Stats
      try {
        info = await lstat(absolute)
      } catch {
        continue
      }
      if (info.isSymbolicLink()) continue
      lastModifiedMs = Math.max(lastModifiedMs, info.mtimeMs)
      if (info.isDirectory()) {
        if (current.depth + 1 <= MAX_WORLD_DEPTH) {
          pending.push({ absolute, depth: current.depth + 1 })
        }
        continue
      }
      if (info.isFile()) sizeBytes += info.size
    }
  }
  return { sizeBytes, lastModifiedMs }
}

function fallbackLastModified(info: Stats): number {
  return Number.isFinite(info.mtimeMs) ? info.mtimeMs : Date.now()
}

export async function listWorlds(minecraftDir: string): Promise<WorldDetail[]> {
  const savesDir = join(minecraftDir, 'saves')
  let entries
  try {
    entries = await readdir(savesDir, { withFileTypes: true })
  } catch (error) {
    if (isEnoent(error)) return []
    throw mapWorldIoError(error, '无法读取世界列表。')
  }
  const worlds: WorldDetail[] = []
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !entry.isDirectory()) continue
    const folderName = entry.name
    if (!isSafePathSegment(folderName) || folderName.startsWith('.')) continue
    if (worlds.length >= WORLD_BACKUP_LIMITS.maxWorlds) break
    const worldDir = join(savesDir, folderName)
    let info: Stats
    try {
      info = await lstat(worldDir)
    } catch {
      continue
    }
    if (!info.isDirectory() || info.isSymbolicLink()) continue
    let metadata: WorldMetadata = {}
    let corrupted = false
    try {
      metadata = await readWorldMetadata(worldDir)
    } catch {
      corrupted = true
    }
    let measurement: DirectoryMeasurement
    try {
      measurement = await measureDirectory(worldDir)
    } catch {
      corrupted = true
      measurement = { sizeBytes: 0, lastModifiedMs: fallbackLastModified(info) }
    }
    const lastModifiedMs = metadata.lastPlayedMs ?? measurement.lastModifiedMs
    worlds.push({
      id: folderName,
      name: metadata.name ?? folderName,
      sizeBytes: measurement.sizeBytes,
      lastModifiedAt: new Date(lastModifiedMs).toISOString(),
      readable: !corrupted,
      ...(metadata.gameVersion ? { gameVersion: metadata.gameVersion } : {}),
      ...(metadata.gameType ? { gameType: metadata.gameType } : {}),
      ...(corrupted ? { corrupted: true } : {})
    })
  }
  worlds.sort((left, right) => {
    const byTime = right.lastModifiedAt.localeCompare(left.lastModifiedAt)
    return byTime !== 0 ? byTime : left.id.localeCompare(right.id)
  })
  return worlds
}

async function collectWorldTree(worldDir: string): Promise<WorldTree> {
  const files: WorldTreeFile[] = []
  const directories: string[] = []
  let totalBytes = 0
  const pending: Array<{ absolute: string; relative: string; depth: number }> = [
    { absolute: worldDir, relative: '', depth: 0 }
  ]
  while (pending.length > 0) {
    const current = pending.pop()
    if (!current) break
    let entries
    try {
      entries = await readdir(current.absolute, { withFileTypes: true })
    } catch (error) {
      throw mapWorldIoError(error, '读取世界文件失败。')
    }
    for (const entry of entries) {
      const relativePath = current.relative ? `${current.relative}/${entry.name}` : entry.name
      normalizeManifestPath(relativePath)
      const absolute = join(current.absolute, entry.name)
      let info: Stats
      try {
        info = await lstat(absolute)
      } catch (error) {
        if (isEnoent(error)) continue
        throw mapWorldIoError(error, '读取世界文件失败。')
      }
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        if (current.depth + 1 > MAX_WORLD_DEPTH) {
          throw contentInvalid('世界文件夹层级过深，已拒绝备份。')
        }
        directories.push(relativePath)
        pending.push({ absolute, relative: relativePath, depth: current.depth + 1 })
        continue
      }
      if (!info.isFile()) continue
      if (info.size > WORLD_BACKUP_LIMITS.maxEntryBytes) {
        throw contentInvalid(`世界中的单个文件超过备份上限：${relativePath}`)
      }
      totalBytes += info.size
      if (totalBytes > WORLD_BACKUP_LIMITS.maxTotalBytes) {
        throw contentInvalid('世界内容超过大小上限，已拒绝备份。')
      }
      files.push({ relativePath, sizeBytes: info.size })
      if (files.length > WORLD_BACKUP_LIMITS.maxFiles) {
        throw contentInvalid('世界文件数量超过安全上限，已拒绝备份。')
      }
    }
  }
  return { files, directories, totalBytes }
}

async function requireBackupRoot(backupRoot: string): Promise<void> {
  try {
    await mkdir(backupRoot, { recursive: true })
  } catch (error) {
    throw mapWorldIoError(error, '无法创建世界备份目录。')
  }
  const info = await lstatOrUndefined(backupRoot)
  if (!info || !info.isDirectory() || info.isSymbolicLink()) {
    throw businessError('IO_ERROR', { message: '备份目录不可用。' })
  }
}

function newShortId(): string {
  return randomUUID().replace(/-/g, '').slice(0, 8)
}

async function pathExists(filePath: string): Promise<boolean> {
  return (await lstatOrUndefined(filePath)) !== undefined
}

export function parseWorldBackupManifest(value: unknown): WorldBackupManifest {
  const base = parseBackupManifestBase(value, WORLD_BACKUP_FORMAT)
  if (!isRecord(value)) throw contentInvalid('世界备份清单格式无效。')
  const folderName = typeof value.folderName === 'string' ? value.folderName : ''
  if (!isSafePathSegment(folderName) || folderName.startsWith('.')) {
    throw contentInvalid('世界备份清单中的文件夹名称无效。')
  }
  const name =
    typeof value.name === 'string' && value.name.trim().length > 0
      ? value.name.trim().slice(0, MAX_DISPLAY_NAME_LENGTH)
      : folderName
  const gameVersion =
    typeof value.gameVersion === 'string' &&
    value.gameVersion.length > 0 &&
    value.gameVersion.length <= MAX_GAME_VERSION_LENGTH
      ? value.gameVersion
      : undefined
  return {
    ...base,
    format: WORLD_BACKUP_FORMAT,
    folderName,
    name,
    ...(gameVersion ? { gameVersion } : {})
  }
}

async function readWorldManifest(archivePath: string): Promise<WorldBackupManifest> {
  const manifestPath = manifestPathForArchive(archivePath)
  let info: Stats
  try {
    info = await stat(manifestPath)
  } catch (error) {
    if (isEnoent(error)) {
      throw businessError('CONTENT_NOT_FOUND', { message: '找不到世界备份清单文件。' })
    }
    throw mapWorldIoError(error, '无法读取世界备份清单。')
  }
  if (!info.isFile() || info.size > WORLD_BACKUP_LIMITS.maxManifestBytes) {
    throw contentInvalid('世界备份清单超过大小上限或不是普通文件。')
  }
  let raw: string
  try {
    raw = await readFile(manifestPath, 'utf8')
  } catch (error) {
    throw mapWorldIoError(error, '无法读取世界备份清单。')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    throw contentInvalid('世界备份清单已损坏，无法解析。')
  }
  return parseWorldBackupManifest(parsed)
}

export async function backupWorld(
  minecraftDir: string,
  worldFolderName: string,
  backupRoot: string,
  options: BackupWorldOptions = {}
): Promise<WorldBackupResult> {
  const folderName = assertWorldFolderName(worldFolderName)
  await requireBackupRoot(backupRoot)
  const worldDir = join(minecraftDir, 'saves', folderName)
  await requireRealDirectory(worldDir, '找不到要备份的世界文件夹。')
  let metadata: WorldMetadata = {}
  try {
    metadata = await readWorldMetadata(worldDir)
  } catch {
    // A damaged level.dat must not prevent backing up the remaining world data.
  }
  const tree = await collectWorldTree(worldDir)
  if (options.signal?.aborted) {
    throw businessError('TASK_CANCELLED', { message: '世界备份已取消，未生成备份文件。' })
  }
  const createdAt = options.now?.() ?? new Date()
  const shortId = newShortId()
  const displayName = metadata.name ?? folderName
  const fileName = createBackupFileName(displayName, createdAt, shortId)
  const archivePath = join(backupRoot, fileName)
  const manifestPath = manifestPathForArchive(archivePath)
  if (await pathExists(archivePath)) {
    throw businessError('CONTENT_CONFLICT', { message: '同名世界备份已存在，请重试。' })
  }
  try {
    const entries = await buildBackupEntries(
      worldDir,
      tree.files.map((file) => file.relativePath),
      {
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
        totalBytes: tree.totalBytes
      }
    )
    await createBackupArchive({
      sourceDir: worldDir,
      archivePath,
      filePaths: tree.files.map((file) => file.relativePath),
      directoryPaths: tree.directories,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      totalBytes: tree.totalBytes
    })
    const archiveInfo = await lstat(archivePath)
    const archiveSha256 = await hashFile(archivePath, 'sha256')
    const manifest: WorldBackupManifest = {
      format: WORLD_BACKUP_FORMAT,
      schemaVersion: WORLD_BACKUP_SCHEMA_VERSION,
      createdAt: createdAt.toISOString(),
      archiveSha256,
      archiveBytes: archiveInfo.size,
      entries,
      folderName,
      name: displayName.slice(0, MAX_DISPLAY_NAME_LENGTH),
      ...(metadata.gameVersion ? { gameVersion: metadata.gameVersion } : {})
    }
    await writeJsonAtomic(manifestPath, manifest)
    return {
      fileName,
      sizeBytes: archiveInfo.size,
      sha256: archiveSha256
    }
  } catch (error) {
    await rm(archivePath, { force: true }).catch(() => undefined)
    await rm(manifestPath, { force: true }).catch(() => undefined)
    if (isCancelledMessage(error)) throw error
    throw mapWorldIoError(error, '创建世界备份失败。')
  }
}

export async function listWorldBackups(backupRoot: string): Promise<WorldBackupEntry[]> {
  let entries
  try {
    entries = await readdir(backupRoot, { withFileTypes: true })
  } catch (error) {
    if (isEnoent(error)) return []
    throw mapWorldIoError(error, '无法读取世界备份目录。')
  }
  const backups: WorldBackupEntry[] = []
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue
    if (!entry.name.toLowerCase().endsWith('.tar.gz') || entry.name.startsWith('.')) continue
    const archivePath = join(backupRoot, entry.name)
    try {
      const manifest = await readWorldManifest(archivePath)
      const info = await stat(archivePath)
      if (!info.isFile() || info.size !== manifest.archiveBytes) continue
      backups.push({
        fileName: entry.name,
        sizeBytes: manifest.archiveBytes,
        createdAt: manifest.createdAt
      })
    } catch {
      // Corrupt or incomplete backups stay unlisted instead of failing the panel.
    }
  }
  backups.sort((left, right) => {
    const byTime = right.createdAt.localeCompare(left.createdAt)
    return byTime !== 0 ? byTime : right.fileName.localeCompare(left.fileName)
  })
  return backups
}

function assertBackupFileName(backupFile: string): string {
  if (
    typeof backupFile !== 'string' ||
    backupFile.length === 0 ||
    basename(backupFile) !== backupFile ||
    backupFile.includes('\\') ||
    !backupFile.toLowerCase().endsWith('.tar.gz') ||
    !isSafePathSegment(backupFile) ||
    backupFile.startsWith('.')
  ) {
    throw businessError('INVALID_INPUT', { context: { field: 'backupFile' } })
  }
  return backupFile
}

async function ensureSavesDirectory(minecraftDir: string): Promise<string> {
  const savesDir = join(minecraftDir, 'saves')
  const info = await lstatOrUndefined(savesDir)
  if (!info) {
    try {
      await mkdir(savesDir, { recursive: true })
    } catch (error) {
      throw mapWorldIoError(error, '无法创建世界目录。')
    }
    return savesDir
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw contentInvalid('世界目录不是可写的普通目录，已拒绝恢复。')
  }
  return savesDir
}

async function verifyWorldExtractedFiles(
  targetDir: string,
  entries: readonly BackupManifestEntry[],
  signal?: AbortSignal
): Promise<void> {
  for (const entry of entries) {
    if (signal?.aborted) {
      throw businessError('TASK_CANCELLED', { message: '世界恢复已取消。' })
    }
    const destination = resolveInside(targetDir, entry.path)
    let info: Stats
    try {
      info = await lstat(destination)
    } catch (error) {
      if (isEnoent(error)) throw contentInvalid(`恢复后的世界文件缺失：${entry.path}`)
      throw mapWorldIoError(error, '校验恢复后的世界文件失败。')
    }
    if (!info.isFile() || info.isSymbolicLink() || info.size !== entry.sizeBytes) {
      throw contentInvalid(`恢复后的世界文件大小不匹配：${entry.path}`)
    }
    let sha256: string
    try {
      sha256 = await hashFile(destination, 'sha256')
    } catch (error) {
      throw mapWorldIoError(error, '校验恢复后的世界文件失败。')
    }
    if (sha256.toLowerCase() !== entry.sha256) {
      throw contentInvalid(`恢复后的世界文件校验失败：${entry.path}`)
    }
  }
}

export async function restoreWorld(
  minecraftDir: string,
  backupRoot: string,
  backupFile: string
): Promise<string> {
  const fileName = assertBackupFileName(backupFile)
  const archivePath = join(backupRoot, fileName)
  const manifest = await readWorldManifest(archivePath)
  await verifyBackupArchive(archivePath, manifest)
  const archiveEntries = await listBackupArchiveEntries(archivePath)
  assertArchiveMatchesManifest(archiveEntries, manifest)
  const savesDir = await ensureSavesDirectory(minecraftDir)
  const targetDir = join(savesDir, manifest.folderName)
  const existing = await lstatOrUndefined(targetDir)
  if (existing) {
    throw businessError('CONTENT_CONFLICT', {
      message: '同名世界已存在，不能覆盖恢复。',
      context: { world: manifest.folderName }
    })
  }
  try {
    await mkdir(targetDir)
    await extractBackupArchive(archivePath, targetDir)
    await verifyWorldExtractedFiles(targetDir, manifest.entries)
    return manifest.folderName
  } catch (error) {
    await rm(targetDir, { recursive: true, force: true }).catch(() => undefined)
    if (isBusinessError(error)) throw error
    throw mapWorldIoError(error, '恢复世界备份失败。')
  }
}

export async function deleteWorld(minecraftDir: string, worldId: string): Promise<string> {
  if (!isSafePathSegment(worldId) || worldId.startsWith('.')) {
    throw contentInvalid('世界标识无效，已拒绝删除。')
  }
  const savesDir = join(minecraftDir, 'saves')
  const savesInfo = await lstatOrUndefined(savesDir)
  if (!savesInfo || !savesInfo.isDirectory() || savesInfo.isSymbolicLink()) {
    throw businessError('CONTENT_NOT_FOUND', { message: '存档目录不存在或不可用。' })
  }
  const targetDir = join(savesDir, worldId)
  const info = await lstatOrUndefined(targetDir)
  if (!info) {
    throw businessError('CONTENT_NOT_FOUND', { message: '找不到该存档。' })
  }
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw contentInvalid('目标不是可删除的普通存档目录。')
  }
  try {
    await rm(targetDir, { recursive: true, force: true })
  } catch (error) {
    throw mapWorldIoError(error, '删除存档失败。')
  }
  return worldId
}

async function readPngDimensions(
  filePath: string
): Promise<{ width: number; height: number } | undefined> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(filePath, 'r')
    const header = Buffer.alloc(PNG_HEADER_BYTES)
    const { bytesRead } = await handle.read(header, 0, PNG_HEADER_BYTES, 0)
    if (bytesRead < PNG_HEADER_BYTES) return undefined
    if (!header.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return undefined
    if (header.toString('latin1', 12, 16) !== 'IHDR') return undefined
    const width = header.readUInt32BE(16)
    const height = header.readUInt32BE(20)
    if (width === 0 || height === 0 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
      return undefined
    }
    return { width, height }
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

export async function listScreenshots(minecraftDir: string): Promise<ScreenshotDetail[]> {
  const screenshotsDir = join(minecraftDir, 'screenshots')
  let entries
  try {
    entries = await readdir(screenshotsDir, { withFileTypes: true })
  } catch (error) {
    if (isEnoent(error)) return []
    throw mapWorldIoError(error, '无法读取截图目录。')
  }
  const candidates = entries
    .filter(
      (entry) =>
        entry.isFile() &&
        !entry.isSymbolicLink() &&
        entry.name.toLowerCase().endsWith('.png') &&
        !entry.name.startsWith('.')
    )
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))
    .slice(0, WORLD_BACKUP_LIMITS.maxScreenshots)
  const screenshots: ScreenshotDetail[] = []
  for (const fileName of candidates) {
    const filePath = join(screenshotsDir, fileName)
    let info: Stats
    try {
      info = await lstat(filePath)
    } catch {
      continue
    }
    if (!info.isFile() || info.isSymbolicLink()) continue
    const dimensions = await readPngDimensions(filePath)
    screenshots.push({
      fileName,
      sizeBytes: info.size,
      takenAt: new Date(fallbackLastModified(info)).toISOString(),
      ...(dimensions ? dimensions : {})
    })
  }
  screenshots.sort((left, right) => {
    const byTime = right.takenAt.localeCompare(left.takenAt)
    return byTime !== 0 ? byTime : left.fileName.localeCompare(right.fileName)
  })
  return screenshots
}

function assertScreenshotName(fileName: unknown): string {
  if (
    typeof fileName !== 'string' ||
    fileName.length === 0 ||
    basename(fileName) !== fileName ||
    fileName.includes('\\') ||
    !fileName.toLowerCase().endsWith('.png') ||
    !isSafePathSegment(fileName) ||
    fileName.startsWith('.')
  ) {
    throw businessError('INVALID_INPUT', {
      context: { field: 'fileNames' }
    })
  }
  return fileName
}

export async function exportScreenshots(
  minecraftDir: string,
  fileNames: string[],
  targetDir: string
): Promise<ScreenshotExportDetail> {
  if (!Array.isArray(fileNames)) {
    throw businessError('INVALID_INPUT', { context: { field: 'fileNames' } })
  }
  if (fileNames.length > WORLD_BACKUP_LIMITS.maxScreenshotExports) {
    throw contentInvalid('一次最多导出 500 张截图。')
  }
  const requested = fileNames.map((fileName) => assertScreenshotName(fileName))
  let targetInfo: Stats
  try {
    targetInfo = await stat(targetDir)
  } catch (error) {
    if (isEnoent(error)) {
      throw businessError('CONTENT_NOT_FOUND', { message: '导出目录不存在。' })
    }
    throw mapWorldIoError(error, '无法检查导出目录。')
  }
  if (!targetInfo.isDirectory()) {
    throw businessError('INVALID_INPUT', { message: '导出目录不可用。' })
  }
  const screenshotsDir = join(minecraftDir, 'screenshots')
  const sources: Array<{ fileName: string; sourcePath: string }> = []
  for (const fileName of requested) {
    const sourcePath = join(screenshotsDir, fileName)
    let info: Stats
    try {
      info = await lstat(sourcePath)
    } catch (error) {
      if (isEnoent(error)) {
        throw businessError('CONTENT_NOT_FOUND', {
          message: `找不到截图文件：${fileName}`,
          context: { fileName }
        })
      }
      throw mapWorldIoError(error, '无法读取截图文件。')
    }
    if (!info.isFile() || info.isSymbolicLink()) {
      throw contentInvalid(`截图文件不可用：${fileName}`)
    }
    sources.push({ fileName, sourcePath })
  }
  const exported: string[] = []
  const skipped: string[] = []
  for (const source of sources) {
    const destination = join(targetDir, source.fileName)
    const existing = await lstatOrUndefined(destination)
    if (existing) {
      skipped.push(source.fileName)
      continue
    }
    try {
      await copyFile(source.sourcePath, destination, fsConstants.COPYFILE_EXCL)
      exported.push(source.fileName)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        skipped.push(source.fileName)
        continue
      }
      throw mapWorldIoError(error, '导出截图失败。')
    }
  }
  return {
    exported,
    skipped,
    targetDirectory: targetDir
  }
}
