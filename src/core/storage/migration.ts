import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import {
  lstat,
  mkdir,
  readdir,
  rm,
  rmdir,
  stat,
  statfs,
  unlink
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { businessError, isBusinessError } from '../../shared/errors'
import type { DataPaths } from '../data/paths'
import { quarantineFile, readJsonFile, writeJsonAtomic } from '../fs/atomic'
import { isWithin } from '../fs/paths'

export const MIGRATION_MANIFEST_FILE = 'migration.manifest.json'

const PLAN_TTL_MS = 10 * 60 * 1000
const SPACE_MARGIN_RATIO = 1.05
const SPACE_MARGIN_BYTES = 64 * 1024 * 1024
const MAX_WALK_ENTRIES = 200_000
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const MIGRATION_STATES = [
  'planned',
  'copying',
  'verifying',
  'switching',
  'done',
  'failed'
] as const

export type MigrationJournalState = (typeof MIGRATION_STATES)[number]

export interface RootMigrationPlanOptions {
  sourceRoot: string
  targetPath: string
  dataPaths: DataPaths
  now?: () => Date
}

/**
 * Local migration preview. It intentionally does not reuse the
 * `RootMigrationPlan` DTO because the DTO requires a rootId that this
 * Electron-free planner does not know and omits the source/size details the
 * UI needs to explain the move.
 */
export interface RootMigrationPlanDetail {
  planId: string
  sourceRoot: string
  targetRoot: string
  instancesBytes: number
  files: number
  requiredBytes: number
  freeBytes: number
  canProceed: boolean
  warnings: string[]
  createdAt: string
  expiresAt: string
}

export interface MigrationManifestEntry {
  /** POSIX-style path relative to the target root. */
  path: string
  size: number
  sha256: string
}

export interface MigrationManifest {
  schemaVersion: 1
  migrationId: string
  sourceRoot: string
  targetRoot: string
  createdAt: string
  updatedAt: string
  entries: MigrationManifestEntry[]
}

export interface MigrationCopyProgress {
  files: number
  bytes: number
  totalBytes: number
  currentPath: string
}

export interface MigrationCopyOptions {
  sourceRoot: string
  targetRoot: string
  signal?: AbortSignal
  onProgress?: (progress: MigrationCopyProgress) => void
}

export interface MigrationCopyResult {
  files: number
  bytes: number
  manifest: MigrationManifest
}

export type MigrationMismatchReason = 'missing' | 'size' | 'hash' | 'extra' | 'unsafe-path'

export interface MigrationMismatch {
  path: string
  reason: MigrationMismatchReason
}

export interface MigrationVerifyOptions {
  targetRoot: string
  manifest: MigrationManifest
}

export interface MigrationVerifyResult {
  ok: boolean
  mismatches: MigrationMismatch[]
}

export interface MigrationJournal {
  schemaVersion: 1
  migrationId: string
  rootId: string
  sourceRoot: string
  targetRoot: string
  state: MigrationJournalState
  startedAt: string
  updatedAt: string
  manifestPath?: string
  error?: string
}

function migrationError(message: string, context?: Record<string, string | number>): never {
  throw businessError('MIGRATION_FAILED', { message, ...(context ? { context } : {}) })
}

function ioError(message: string, error: unknown): never {
  throw businessError('IO_ERROR', {
    message,
    stage: 'migrate',
    context: { reason: (error as NodeJS.ErrnoException)?.code ?? 'unknown' }
  })
}

function comparable(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isSameOrInside(child: string, parent: string): boolean {
  const normalizedChild = comparable(child)
  const normalizedParent = comparable(parent)
  if (normalizedChild === normalizedParent) return true
  return normalizedChild.startsWith(
    normalizedParent.endsWith(sep) ? normalizedParent : `${normalizedParent}${sep}`
  )
}

function requireAbsolute(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || !isAbsolute(value)) {
    migrationError('目录路径必须是绝对路径。', { field })
  }
  return resolve(value)
}

function toManifestPath(rootPath: string, absolutePath: string): string {
  if (!isWithin(rootPath, absolutePath) || resolve(rootPath) === resolve(absolutePath)) {
    migrationError('迁移文件路径超出目标目录，已停止。')
  }
  return relative(rootPath, absolutePath).split(sep).join('/')
}

function requiredSpaceFor(bytes: number): number {
  return Math.ceil(bytes * SPACE_MARGIN_RATIO) + SPACE_MARGIN_BYTES
}

interface DirectoryMeasure {
  files: number
  bytes: number
  truncated: boolean
}

async function measureDirectory(directory: string): Promise<DirectoryMeasure> {
  const result: DirectoryMeasure = { files: 0, bytes: 0, truncated: false }
  const stack = [directory]
  let entries = 0
  while (stack.length > 0) {
    if (entries >= MAX_WALK_ENTRIES) {
      result.truncated = true
      break
    }
    const current = stack.pop()!
    let dirents
    try {
      dirents = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      if (entries >= MAX_WALK_ENTRIES) {
        result.truncated = true
        break
      }
      entries += 1
      const fullPath = join(current, dirent.name)
      let info
      try {
        info = await lstat(fullPath)
      } catch {
        continue
      }
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        stack.push(fullPath)
        continue
      }
      if (!info.isFile()) continue
      result.files += 1
      result.bytes += info.size
    }
  }
  return result
}

async function nearestExistingDirectory(path: string): Promise<string> {
  let current = resolve(path)
  for (;;) {
    try {
      const info = await stat(current)
      if (info.isDirectory()) return current
    } catch {
      // Keep walking up until an existing directory is found.
    }
    const parent = dirname(current)
    if (parent === current) return current
    current = parent
  }
}

async function freeBytesFor(path: string): Promise<number> {
  const existing = await nearestExistingDirectory(path)
  try {
    const stats = await statfs(existing)
    const free = stats.bavail * stats.bsize
    if (!Number.isFinite(free) || free < 0) throw new Error('invalid-statfs')
    return free
  } catch (error) {
    ioError('无法读取目标磁盘的可用空间信息。', error)
  }
}

interface TargetValidation {
  exists: boolean
  warnings: string[]
}

async function validateTargetForPlan(target: string): Promise<TargetValidation> {
  let info
  try {
    info = await lstat(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { exists: false, warnings: ['目标文件夹将在迁移时创建。'] }
    }
    ioError('无法检查迁移目标目录。', error)
  }
  if (info.isSymbolicLink()) migrationError('迁移目标不能是符号链接。')
  if (!info.isDirectory()) migrationError('迁移目标不是文件夹。')
  const warnings: string[] = []
  let entries: string[]
  try {
    entries = await readdir(target)
  } catch (error) {
    ioError('无法读取迁移目标目录。', error)
  }
  if (entries.some((name) => name !== 'instances')) {
    migrationError('迁移目标文件夹必须为空（或只包含空的 instances 文件夹）。')
  }
  if (entries.includes('instances')) {
    const instancesPath = join(target, 'instances')
    let instancesInfo
    try {
      instancesInfo = await lstat(instancesPath)
    } catch (error) {
      ioError('无法检查迁移目标的 instances 文件夹。', error)
    }
    if (instancesInfo.isSymbolicLink() || !instancesInfo.isDirectory()) {
      migrationError('迁移目标中的 instances 必须是普通文件夹。')
    }
    const inner = await readdir(instancesPath).catch(() => undefined)
    if (!inner) ioError('无法读取迁移目标的 instances 文件夹。', undefined)
    if (inner.length > 0) {
      migrationError('迁移目标文件夹必须为空（或只包含空的 instances 文件夹）。')
    }
    warnings.push('目标文件夹已存在空的 instances 目录，将直接使用。')
  }
  return { exists: true, warnings }
}

/**
 * Estimates the instance data to move and checks the target volume capacity.
 * Insufficient space is reported via `canProceed`/`warnings` so the UI can
 * explain the shortfall; the copy step still re-checks and rejects.
 */
export async function planRootMigration(
  options: RootMigrationPlanOptions
): Promise<RootMigrationPlanDetail> {
  const sourceRoot = requireAbsolute(options.sourceRoot, 'sourceRoot')
  const targetRoot = requireAbsolute(options.targetPath, 'targetPath')
  const now = options.now ?? (() => new Date())
  let sourceInfo
  try {
    sourceInfo = await stat(sourceRoot)
  } catch (error) {
    ioError('无法读取源目录。', error)
  }
  if (!sourceInfo.isDirectory()) migrationError('源目录不是文件夹。')
  if (isSameOrInside(targetRoot, sourceRoot)) {
    migrationError('迁移目标不能位于源目录内。')
  }
  if (isSameOrInside(sourceRoot, targetRoot)) {
    migrationError('源目录不能位于迁移目标内。')
  }
  if (isSameOrInside(targetRoot, options.dataPaths.root)) {
    migrationError('迁移目标不能位于启动器数据目录内。')
  }

  const target = await validateTargetForPlan(targetRoot)
  const measure = await measureDirectory(join(sourceRoot, 'instances'))
  const requiredBytes = requiredSpaceFor(measure.bytes)
  const freeBytes = await freeBytesFor(target.exists ? targetRoot : dirname(targetRoot))
  const warnings = [...target.warnings]
  if (measure.truncated) warnings.push('实例文件数量超出统计上限，大小与文件数仅为估算值。')
  if (measure.files === 0) warnings.push('源目录没有需要迁移的实例数据，只会切换目录登记。')
  const canProceed = freeBytes >= requiredBytes
  if (!canProceed) warnings.push('目标磁盘可用空间不足，迁移无法开始。')

  const createdAt = now()
  return {
    planId: randomUUID(),
    sourceRoot,
    targetRoot,
    instancesBytes: measure.bytes,
    files: measure.files,
    requiredBytes,
    freeBytes,
    canProceed,
    warnings,
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + PLAN_TTL_MS).toISOString()
  }
}

async function ensureTargetDirectory(directory: string, createdDirs: string[]): Promise<void> {
  try {
    await mkdir(directory)
    createdDirs.push(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

async function copyFileWithHash(
  sourcePath: string,
  targetPath: string,
  signal: AbortSignal | undefined,
  createdFiles: string[]
): Promise<{ sha256: string; size: number }> {
  if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
  createdFiles.push(targetPath)
  const hash = createHash('sha256')
  let size = 0
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length
      hash.update(chunk)
      callback(null, chunk)
    }
  })
  const readStream = createReadStream(sourcePath)
  const writeStream = createWriteStream(targetPath, { flags: 'wx', mode: 0o644 })
  const onAbort = (): void => {
    const abortError = new Error('migration aborted')
    abortError.name = 'AbortError'
    readStream.destroy(abortError)
    writeStream.destroy(abortError)
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    await pipeline(readStream, counter, writeStream)
  } finally {
    signal?.removeEventListener('abort', onAbort)
  }
  return { sha256: hash.digest('hex'), size }
}

async function removeOnlyCreated(files: string[], directories: string[]): Promise<void> {
  for (const file of [...files].reverse()) {
    await unlink(file).catch(() => undefined)
  }
  const sorted = [...directories].sort((first, second) => {
    return second.split(sep).length - first.split(sep).length
  })
  for (const directory of sorted) {
    await rmdir(directory).catch(() => undefined)
  }
}

/**
 * Copies `<sourceRoot>/instances` into `<targetRoot>/instances`, hashing every
 * file while streaming and writing `migration.manifest.json` into the target
 * root. The source root is never modified. On abort or failure only paths this
 * operation created are removed (best effort).
 */
export async function copyRootInstances(
  options: MigrationCopyOptions
): Promise<MigrationCopyResult> {
  const sourceRoot = requireAbsolute(options.sourceRoot, 'sourceRoot')
  const targetRoot = requireAbsolute(options.targetRoot, 'targetRoot')
  const signal = options.signal
  if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')

  let sourceInfo
  try {
    sourceInfo = await stat(sourceRoot)
  } catch (error) {
    ioError('无法读取源目录。', error)
  }
  if (!sourceInfo.isDirectory()) migrationError('源目录不是文件夹。')
  if (isSameOrInside(targetRoot, sourceRoot)) {
    migrationError('迁移目标不能位于源目录内。')
  }
  if (isSameOrInside(sourceRoot, targetRoot)) {
    migrationError('源目录不能位于迁移目标内。')
  }

  const sourceInstances = join(sourceRoot, 'instances')
  let sourceInstancesInfo
  try {
    sourceInstancesInfo = await stat(sourceInstances)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      ioError('无法读取源目录的 instances 文件夹。', error)
    }
  }
  if (sourceInstancesInfo && !sourceInstancesInfo.isDirectory()) {
    migrationError('源目录的 instances 不是文件夹。')
  }

  const measure = sourceInstancesInfo
    ? await measureDirectory(sourceInstances)
    : { files: 0, bytes: 0, truncated: false }
  const requiredBytes = requiredSpaceFor(measure.bytes)
  const createdFiles: string[] = []
  const createdDirs: string[] = []

  try {
    const freeBytes = await freeBytesFor(targetRoot)
    if (freeBytes < requiredBytes) {
      throw businessError('STORAGE_INSUFFICIENT', {
        message: '目标磁盘可用空间不足，已停止迁移。',
        context: { requiredBytes, freeBytes }
      })
    }
    let targetInfo
    try {
      targetInfo = await lstat(targetRoot)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        ioError('无法检查迁移目标目录。', error)
      }
    }
    if (!targetInfo) {
      await mkdir(targetRoot, { recursive: true })
      createdDirs.push(targetRoot)
    } else {
      if (targetInfo.isSymbolicLink()) migrationError('迁移目标不能是符号链接。')
      if (!targetInfo.isDirectory()) migrationError('迁移目标不是文件夹。')
      const targetEntries = await readdir(targetRoot).catch(() => undefined)
      if (!targetEntries) ioError('无法读取迁移目标目录。', undefined)
      if (targetEntries.some((name) => name !== 'instances')) {
        migrationError('迁移目标文件夹必须为空（或只包含空的 instances 文件夹）。')
      }
    }

    const targetInstances = join(targetRoot, 'instances')
    let targetInstancesInfo
    try {
      targetInstancesInfo = await lstat(targetInstances)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        ioError('无法检查迁移目标的 instances 文件夹。', error)
      }
    }
    if (targetInstancesInfo) {
      if (targetInstancesInfo.isSymbolicLink() || !targetInstancesInfo.isDirectory()) {
        migrationError('迁移目标中的 instances 必须是普通文件夹。')
      }
      const existing = await readdir(targetInstances).catch(() => undefined)
      if (!existing) ioError('无法读取迁移目标的 instances 文件夹。', undefined)
      if (existing.length > 0) {
        migrationError('迁移目标已包含实例数据，请选择空目录。')
      }
    } else {
      await mkdir(targetInstances)
      createdDirs.push(targetInstances)
    }

    const manifestEntries: MigrationManifestEntry[] = []
    let copiedFiles = 0
    let copiedBytes = 0

    const copyDirectory = async (sourceDir: string, targetDir: string): Promise<void> => {
      await ensureTargetDirectory(targetDir, createdDirs)
      const dirents = await readdir(sourceDir, { withFileTypes: true })
      dirents.sort((first, second) => first.name.localeCompare(second.name))
      for (const dirent of dirents) {
        if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
        const sourcePath = join(sourceDir, dirent.name)
        let info
        try {
          info = await lstat(sourcePath)
        } catch {
          continue
        }
        if (info.isSymbolicLink()) continue
        const targetPath = join(targetDir, dirent.name)
        if (info.isDirectory()) {
          await copyDirectory(sourcePath, targetPath)
          continue
        }
        if (!info.isFile()) continue
        const copied = await copyFileWithHash(sourcePath, targetPath, signal, createdFiles)
        copiedFiles += 1
        copiedBytes += copied.size
        const manifestPath = toManifestPath(targetRoot, targetPath)
        manifestEntries.push({ path: manifestPath, size: copied.size, sha256: copied.sha256 })
        options.onProgress?.({
          files: copiedFiles,
          bytes: copiedBytes,
          totalBytes: measure.bytes,
          currentPath: manifestPath
        })
      }
    }

    if (sourceInstancesInfo) {
      await copyDirectory(sourceInstances, targetInstances)
    }

    const timestamp = new Date().toISOString()
    const manifest: MigrationManifest = {
      schemaVersion: 1,
      migrationId: randomUUID(),
      sourceRoot,
      targetRoot,
      createdAt: timestamp,
      updatedAt: timestamp,
      entries: manifestEntries
    }
    await writeJsonAtomic(join(targetRoot, MIGRATION_MANIFEST_FILE), manifest)
    return { files: copiedFiles, bytes: copiedBytes, manifest }
  } catch (error) {
    await removeOnlyCreated(createdFiles, createdDirs)
    if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    if (isBusinessError(error)) throw error
    throw businessError('MIGRATION_FAILED', {
      message: '复制实例文件失败，原始数据仍保留。',
      context: { reason: (error as NodeJS.ErrnoException)?.code ?? 'unknown' }
    })
  }
}

function normalizeManifestEntryPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return undefined
  if (value.includes('\\') || value.includes('\0') || isAbsolute(value)) return undefined
  const segments = value.split('/')
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return undefined
  }
  return segments.join('/')
}

async function hashFile(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk as Buffer)
  }
  return hash.digest('hex')
}

function assertValidManifest(manifest: MigrationManifest): void {
  if (
    !manifest ||
    manifest.schemaVersion !== 1 ||
    typeof manifest.targetRoot !== 'string' ||
    !Array.isArray(manifest.entries)
  ) {
    migrationError('迁移清单无效，无法校验。')
  }
  for (const entry of manifest.entries) {
    if (
      !entry ||
      typeof entry.path !== 'string' ||
      typeof entry.size !== 'number' ||
      !Number.isFinite(entry.size) ||
      entry.size < 0 ||
      typeof entry.sha256 !== 'string' ||
      !SHA256_PATTERN.test(entry.sha256)
    ) {
      migrationError('迁移清单条目无效，无法校验。')
    }
  }
}

/**
 * Re-hashes every manifest entry under the target root and reports missing,
 * resized, modified or extra files. The manifest itself is ignored when
 * scanning for extras.
 */
export async function verifyRootMigration(
  options: MigrationVerifyOptions
): Promise<MigrationVerifyResult> {
  const targetRoot = requireAbsolute(options.targetRoot, 'targetRoot')
  const manifest = options.manifest
  assertValidManifest(manifest)
  const mismatches: MigrationMismatch[] = []
  const expectedPaths = new Set<string>()

  for (const entry of manifest.entries) {
    const normalized = normalizeManifestEntryPath(entry.path)
    if (!normalized) {
      mismatches.push({ path: String(entry.path), reason: 'unsafe-path' })
      continue
    }
    expectedPaths.add(normalized)
    const absolutePath = resolve(targetRoot, ...normalized.split('/'))
    if (!isWithin(targetRoot, absolutePath) || resolve(absolutePath) === targetRoot) {
      mismatches.push({ path: normalized, reason: 'unsafe-path' })
      continue
    }
    let info
    try {
      info = await lstat(absolutePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        mismatches.push({ path: normalized, reason: 'missing' })
        continue
      }
      ioError('无法读取迁移目标文件。', error)
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      mismatches.push({ path: normalized, reason: 'unsafe-path' })
      continue
    }
    if (info.size !== entry.size) {
      mismatches.push({ path: normalized, reason: 'size' })
      continue
    }
    let digest
    try {
      digest = await hashFile(absolutePath)
    } catch (error) {
      ioError('无法校验迁移目标文件。', error)
    }
    if (digest.toLowerCase() !== entry.sha256.toLowerCase()) {
      mismatches.push({ path: normalized, reason: 'hash' })
    }
  }

  const stack = [targetRoot]
  while (stack.length > 0) {
    const current = stack.pop()!
    let dirents
    try {
      dirents = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      const fullPath = join(current, dirent.name)
      let info
      try {
        info = await lstat(fullPath)
      } catch {
        continue
      }
      if (info.isSymbolicLink()) continue
      if (info.isDirectory()) {
        stack.push(fullPath)
        continue
      }
      if (!info.isFile()) continue
      const manifestPath = toManifestPath(targetRoot, fullPath)
      if (manifestPath === MIGRATION_MANIFEST_FILE) continue
      if (!expectedPaths.has(manifestPath)) {
        mismatches.push({ path: manifestPath, reason: 'extra' })
      }
    }
  }

  return { ok: mismatches.length === 0, mismatches }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateMigrationJournal(value: unknown): MigrationJournal | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1) return undefined
  if (typeof value.migrationId !== 'string' || !UUID_PATTERN.test(value.migrationId)) {
    return undefined
  }
  if (typeof value.rootId !== 'string' || value.rootId.length === 0 || value.rootId.length > 128) {
    return undefined
  }
  if (typeof value.sourceRoot !== 'string' || !isAbsolute(value.sourceRoot)) return undefined
  if (typeof value.targetRoot !== 'string' || !isAbsolute(value.targetRoot)) return undefined
  if (
    typeof value.state !== 'string' ||
    !(MIGRATION_STATES as readonly string[]).includes(value.state)
  ) {
    return undefined
  }
  if (
    typeof value.startedAt !== 'string' ||
    Number.isNaN(Date.parse(value.startedAt)) ||
    typeof value.updatedAt !== 'string' ||
    Number.isNaN(Date.parse(value.updatedAt))
  ) {
    return undefined
  }
  const journal: MigrationJournal = {
    schemaVersion: 1,
    migrationId: value.migrationId,
    rootId: value.rootId,
    sourceRoot: value.sourceRoot,
    targetRoot: value.targetRoot,
    state: value.state as MigrationJournalState,
    startedAt: value.startedAt,
    updatedAt: value.updatedAt
  }
  if (value.manifestPath !== undefined) {
    if (typeof value.manifestPath !== 'string' || !isAbsolute(value.manifestPath)) return undefined
    journal.manifestPath = value.manifestPath
  }
  if (value.error !== undefined) {
    if (typeof value.error !== 'string' || value.error.length > 2000) return undefined
    journal.error = value.error
  }
  return journal
}

export async function writeMigrationJournal(
  filePath: string,
  journal: MigrationJournal
): Promise<void> {
  const validated = validateMigrationJournal(journal)
  if (!validated) migrationError('迁移日志内容无效，已拒绝写入。')
  try {
    await writeJsonAtomic(filePath, validated)
  } catch (error) {
    ioError('写入迁移日志失败。', error)
  }
}

/** Reads and validates the journal; corrupt or invalid files are quarantined. */
export async function readMigrationJournal(
  filePath: string
): Promise<MigrationJournal | undefined> {
  const result = await readJsonFile(filePath)
  if (!result.ok) {
    if (result.reason === 'missing') return undefined
    if (result.reason === 'corrupt') {
      await quarantineFile(filePath).catch(() => undefined)
      return undefined
    }
    ioError('读取迁移日志失败。', result.error)
  }
  const journal = validateMigrationJournal(result.value)
  if (!journal) {
    await quarantineFile(filePath).catch(() => undefined)
    return undefined
  }
  return journal
}

export async function clearMigrationJournal(filePath: string): Promise<void> {
  try {
    await rm(filePath, { force: true })
  } catch (error) {
    ioError('删除迁移日志失败。', error)
  }
}

/**
 * Recovery hint for ApplicationService: which step to (re)run from a journal
 * state. Copying/failed states retry the copy; the source root stays intact.
 */
export function nextMigrationStep(
  journal: MigrationJournal
): 'copy' | 'verify' | 'switch' | 'finish' | 'retry' {
  switch (journal.state) {
    case 'planned':
      return 'copy'
    case 'copying':
      return 'retry'
    case 'verifying':
      return 'verify'
    case 'switching':
      return 'switch'
    case 'done':
      return 'finish'
    case 'failed':
      return 'retry'
  }
}
