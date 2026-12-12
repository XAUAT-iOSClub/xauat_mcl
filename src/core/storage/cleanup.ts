import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, rm, rmdir } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  CleanupCandidate,
  CleanupPlan,
  CleanupResult,
  StorageCategoryId
} from '../../shared/dto-capabilities'
import { businessError, isBusinessError } from '../../shared/errors'
import type { DataPaths } from '../data/paths'
import { isWithin } from '../fs/paths'
import type { RootStore } from '../instances/roots'
import { acquireFileLock, type FileLock } from '../locks'

const CLEANUP_CATEGORIES: readonly StorageCategoryId[] = ['downloads', 'logs', 'temp']
const MAX_CANDIDATES = 5_000
const PLAN_TTL_MS = 10 * 60 * 1000
const MTIME_TOLERANCE_MS = 1
const DAY_MS = 24 * 60 * 60 * 1000

/** The maintenance lock path described by the storage design (`<dataRoot>/maintenance.lock`). */
export function maintenanceLockPath(paths: DataPaths): string {
  return join(paths.root, 'maintenance.lock')
}

export interface CleanupPlanOptions {
  roots: RootStore
  dataPaths: DataPaths
  /** Files older than this many days are eligible. 1..3650. */
  retentionDays: number
  /** Subset of downloads/logs/temp; defaults to all three. */
  categories?: StorageCategoryId[]
  now?: () => Date
}

/** Cleanup candidate with the metadata needed for safe revalidation. */
export interface CleanupCandidateRecord extends CleanupCandidate {
  mtimeMs: number
}

export interface CleanupPlanRecord extends CleanupPlan {
  candidates: CleanupCandidateRecord[]
}

export interface CleanupExecutionOptions {
  plan: CleanupPlan
  dataPaths: DataPaths
  roots: RootStore
  now?: () => Date
  signal?: AbortSignal
}

export interface CleanupSkipDetail {
  relativePath: string
  reason: string
}

export interface CleanupExecutionResult extends CleanupResult {
  /** Per-candidate skip reasons; `skipped` is their count. */
  skippedDetails: CleanupSkipDetail[]
  cancelled: boolean
}

function categoryDirectories(paths: DataPaths): Record<'downloads' | 'logs' | 'temp', string[]> {
  return {
    downloads: [resolve(paths.downloadsDir)],
    logs: [resolve(paths.logsDir)],
    temp: [resolve(paths.stagingDir), resolve(paths.trashDir)]
  }
}

function allowedCleanupRoots(paths: DataPaths): string[] {
  const directories = categoryDirectories(paths)
  return [...directories.downloads, ...directories.logs, ...directories.temp]
}

function protectedDirectories(paths: DataPaths): string[] {
  // Downloads live under cacheDir, so cacheDir itself is not protected; only
  // instances, backups, world backups and Java runtimes are never deletable.
  return [
    resolve(paths.instancesDir),
    resolve(paths.backupsDir),
    resolve(paths.worldBackupsDir),
    resolve(paths.runtimesDir)
  ]
}

function hashCandidatePath(absolutePath: string): string {
  return createHash('sha256').update(absolutePath).digest('hex')
}

function toDisplayRelative(root: string, absolutePath: string): string {
  return relative(root, absolutePath).split(sep).join('/')
}

function skipReasonForCategory(category: StorageCategoryId, retentionDays: number): string {
  switch (category) {
    case 'downloads':
      return `超过 ${retentionDays} 天未修改的下载缓存，可安全重新下载`
    case 'logs':
      return `超过 ${retentionDays} 天的启动器日志`
    case 'temp':
      return `超过 ${retentionDays} 天的临时文件`
    default:
      return `超过保留期的文件`
  }
}

async function tryAcquireMaintenanceLock(paths: DataPaths): Promise<FileLock> {
  try {
    return await acquireFileLock(maintenanceLockPath(paths), { purpose: 'storage-maintenance' })
  } catch (error) {
    if (isBusinessError(error) && error.code === 'LOCKED') {
      throw businessError('CLEANUP_CONFLICT', {
        message: '另一个清理或目录迁移操作正在进行，请稍后再试。'
      })
    }
    throw error
  }
}

function validateRetentionDays(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > 3650) {
    throw businessError('INVALID_INPUT', { context: { field: 'retentionDays' } })
  }
  return value
}

function resolveRequestedCategories(
  requested: StorageCategoryId[] | undefined
): StorageCategoryId[] {
  if (requested === undefined) return [...CLEANUP_CATEGORIES]
  const unique: StorageCategoryId[] = []
  for (const category of requested) {
    if (!CLEANUP_CATEGORIES.includes(category)) {
      throw businessError('INVALID_INPUT', { context: { field: 'categories', category } })
    }
    if (!unique.includes(category)) unique.push(category)
  }
  return unique
}

/**
 * Builds a cleanup preview from launcher-owned downloads/logs/temp files older
 * than the retention window. The maintenance lock is held while scanning so a
 * concurrent plan or execute cannot race it. The plan is memory-only and must
 * be revalidated by {@link executeCleanup}.
 */
export async function planCleanup(options: CleanupPlanOptions): Promise<CleanupPlanRecord> {
  const retentionDays = validateRetentionDays(options.retentionDays)
  const categories = resolveRequestedCategories(options.categories)
  const now = options.now ?? (() => new Date())
  const createdAt = now()
  const cutoffMs = createdAt.getTime() - retentionDays * DAY_MS
  const directories = categoryDirectories(options.dataPaths)
  const candidates: CleanupCandidateRecord[] = []
  const visitedDirectories = new Set<string>()

  const lock = await tryAcquireMaintenanceLock(options.dataPaths)
  try {
    scan: for (const category of categories) {
      for (const directory of directories[category as 'downloads' | 'logs' | 'temp']) {
        const stack = [directory]
        while (stack.length > 0) {
          const current = stack.pop()!
          const normalized = resolve(current)
          if (visitedDirectories.has(normalized)) continue
          visitedDirectories.add(normalized)
          let dirents
          try {
            dirents = await readdir(current, { withFileTypes: true })
          } catch {
            continue
          }
          for (const dirent of dirents) {
            if (candidates.length >= MAX_CANDIDATES) break scan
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
            if (info.mtimeMs >= cutoffMs) continue
            candidates.push({
              id: hashCandidatePath(fullPath),
              category,
              relativePath: toDisplayRelative(options.dataPaths.root, fullPath),
              sizeBytes: info.size,
              reason: skipReasonForCategory(category, retentionDays),
              mtimeMs: info.mtimeMs
            })
          }
        }
      }
    }
  } finally {
    await lock.release()
  }

  candidates.sort((first, second) => first.relativePath.localeCompare(second.relativePath))
  const totalBytes = candidates.reduce((sum, candidate) => sum + candidate.sizeBytes, 0)
  return {
    planId: randomUUID(),
    candidates,
    totalBytes,
    createdAt: createdAt.toISOString(),
    expiresAt: new Date(createdAt.getTime() + PLAN_TTL_MS).toISOString()
  }
}

interface CandidateResolution {
  absolutePath?: string
  skipReason?: string
}

function resolveCandidate(
  candidate: CleanupCandidate,
  paths: DataPaths,
  retention: Record<'downloads' | 'logs' | 'temp', string[]>,
  protectedPaths: string[]
): CandidateResolution {
  if (!CLEANUP_CATEGORIES.includes(candidate.category)) {
    return { skipReason: '该类别不允许通过清理删除' }
  }
  if (
    typeof candidate.relativePath !== 'string' ||
    candidate.relativePath.length === 0 ||
    candidate.relativePath.length > 4096 ||
    isAbsolute(candidate.relativePath) ||
    candidate.relativePath.includes('\0')
  ) {
    return { skipReason: '候选路径无效' }
  }
  const absolutePath = resolve(paths.root, candidate.relativePath)
  if (!isWithin(paths.root, absolutePath)) {
    return { skipReason: '候选路径超出启动器数据目录' }
  }
  const categoryRoots = retention[candidate.category as 'downloads' | 'logs' | 'temp']
  const withinCategory = categoryRoots.some(
    (root) => isWithin(root, absolutePath) && resolve(root) !== absolutePath
  )
  if (!withinCategory) {
    return { skipReason: '候选路径不在允许清理的目录范围内' }
  }
  if (protectedPaths.some((protectedPath) => isWithin(protectedPath, absolutePath))) {
    return { skipReason: '候选路径位于受保护目录，已拒绝删除' }
  }
  if (candidate.id !== hashCandidatePath(absolutePath)) {
    return { skipReason: '候选标识与路径不匹配，计划可能已被修改' }
  }
  return { absolutePath }
}

/**
 * Revalidates and executes a cleanup plan while holding the maintenance lock.
 * Candidates are skipped (not failed) when missing, resized, retimed, symlinked
 * or outside the allowed roots; a forged plan can therefore never delete
 * instances, backups, saves or configs.
 */
export async function executeCleanup(
  options: CleanupExecutionOptions
): Promise<CleanupExecutionResult> {
  const now = options.now ?? (() => new Date())
  const plan = options.plan
  if (!plan || !Array.isArray(plan.candidates) || typeof plan.expiresAt !== 'string') {
    throw businessError('INVALID_INPUT', { context: { field: 'plan' } })
  }
  if (plan.candidates.length > MAX_CANDIDATES) {
    throw businessError('INVALID_INPUT', { message: '清理计划包含过多条目，已拒绝执行。' })
  }
  const expiresAt = Date.parse(plan.expiresAt)
  if (!Number.isFinite(expiresAt) || now().getTime() > expiresAt) {
    throw businessError('STORAGE_PLAN_EXPIRED')
  }

  const retention = categoryDirectories(options.dataPaths)
  const protectedPaths = protectedDirectories(options.dataPaths)
  const skippedDetails: CleanupSkipDetail[] = []
  const lock = await tryAcquireMaintenanceLock(options.dataPaths)
  let removed = 0
  let freedBytes = 0
  let cancelled = false

  const skip = (candidate: CleanupCandidate, reason: string): void => {
    skippedDetails.push({
      relativePath:
        typeof candidate.relativePath === 'string' ? candidate.relativePath : '(unknown)',
      reason
    })
  }

  try {
    for (const candidate of plan.candidates) {
      if (options.signal?.aborted) {
        cancelled = true
        break
      }
      const resolution = resolveCandidate(candidate, options.dataPaths, retention, protectedPaths)
      if (!resolution.absolutePath) {
        skip(candidate, resolution.skipReason ?? '候选路径无效')
        continue
      }
      const absolutePath = resolution.absolutePath
      let info
      try {
        info = await lstat(absolutePath)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        skip(candidate, code === 'ENOENT' ? '文件已不存在' : '无法读取文件信息')
        continue
      }
      if (info.isSymbolicLink()) {
        skip(candidate, '符号链接不会被清理')
        continue
      }
      if (!info.isFile()) {
        skip(candidate, '候选不是普通文件')
        continue
      }
      if (info.size !== candidate.sizeBytes) {
        skip(candidate, '文件大小已变化，请重新生成清理计划')
        continue
      }
      const record = candidate as Partial<CleanupCandidateRecord>
      if (typeof record.mtimeMs !== 'number') {
        skip(candidate, '计划缺少文件修改时间，无法安全清理')
        continue
      }
      if (Math.abs(info.mtimeMs - record.mtimeMs) > MTIME_TOLERANCE_MS) {
        skip(candidate, '文件修改时间已变化，请重新生成清理计划')
        continue
      }
      try {
        await rm(absolutePath, { force: false })
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        skip(candidate, code === 'ENOENT' ? '文件已不存在' : `删除失败（${code ?? '未知错误'}）`)
        continue
      }
      removed += 1
      freedBytes += candidate.sizeBytes
    }
  } finally {
    // Empty directories are only removed beneath the launcher-owned roots.
    for (const directory of allowedCleanupRoots(options.dataPaths)) {
      await removeEmptyDirectories(directory, options.signal).catch(() => undefined)
    }
    await lock.release()
  }

  return {
    removed,
    skipped: skippedDetails.length,
    bytes: freedBytes,
    skippedDetails,
    cancelled
  }
}

function pathDepth(path: string): number {
  return path.split(sep).length
}

async function removeEmptyDirectories(directory: string, signal?: AbortSignal): Promise<void> {
  const directories: string[] = []
  const stack = [directory]
  while (stack.length > 0) {
    if (signal?.aborted) return
    const current = stack.pop()!
    let dirents
    try {
      dirents = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const dirent of dirents) {
      if (!dirent.isDirectory()) continue
      const fullPath = join(current, dirent.name)
      let info
      try {
        info = await lstat(fullPath)
      } catch {
        continue
      }
      if (info.isSymbolicLink() || !info.isDirectory()) continue
      directories.push(fullPath)
      stack.push(fullPath)
    }
  }
  directories.sort((first, second) => pathDepth(second) - pathDepth(first))
  for (const emptyCandidate of directories) {
    if (signal?.aborted) return
    try {
      await rmdir(emptyCandidate)
    } catch {
      // ENOTEMPTY means the directory still holds data, which must be kept.
    }
  }
}
