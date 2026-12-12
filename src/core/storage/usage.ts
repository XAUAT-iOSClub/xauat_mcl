import { lstat, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type {
  StorageCategoryId,
  StorageUsage,
  StorageUsageCategory
} from '../../shared/dto-capabilities'
import type { DataPaths } from '../data/paths'
import { rootInstancesDir } from '../data/paths'
import type { RootStore } from '../instances/roots'

/** Traversal caps keep a scan bounded even on a very large or looping tree. */
const MAX_ENTRIES = 200_000
const SCAN_DEADLINE_MS = 30_000

const CATEGORY_ORDER: readonly StorageCategoryId[] = [
  'instances',
  'backups',
  'downloads',
  'java',
  'logs',
  'temp'
]

const CATEGORY_LABELS: Record<StorageCategoryId, string> = {
  instances: '游戏实例',
  backups: '备份',
  downloads: '下载缓存',
  java: 'Java 运行时',
  logs: '日志',
  temp: '临时文件'
}

/** Only these categories are eligible for cleanup; their size is an upper bound. */
const RECLAIMABLE_CATEGORIES = new Set<StorageCategoryId>(['downloads', 'logs', 'temp'])

export interface StorageUsageScanOptions {
  roots: RootStore
  dataPaths: DataPaths
  now?: () => Date
  signal?: AbortSignal
}

export interface StorageUsageScanResult extends StorageUsage {
  /** Files whose metadata could not be read; their bytes are not included. */
  unknownCount: number
}

interface ScanTarget {
  category: StorageCategoryId
  directory: string
}

/**
 * Scans launcher-owned and registered-root directories into the storage
 * categories from the DTO. Symbolic links are never followed, and files with
 * more than one hard link are counted once (first category encountered wins),
 * so `totalBytes` reflects unique on-disk bytes.
 */
export async function scanStorageUsage(
  options: StorageUsageScanOptions
): Promise<StorageUsageScanResult> {
  const now = options.now ?? (() => new Date())
  const roots = await options.roots.list()
  const targets: ScanTarget[] = []
  const scannedDirectories = new Set<string>()
  const addTarget = (category: StorageCategoryId, directory: string): void => {
    const resolved = resolve(directory)
    if (scannedDirectories.has(resolved)) return
    scannedDirectories.add(resolved)
    targets.push({ category, directory: resolved })
  }

  for (const root of roots) addTarget('instances', rootInstancesDir(root.path))
  // A registered game root may keep per-root backups; the default root's
  // backup directory is the same path as dataPaths.backupsDir and is deduped.
  for (const root of roots) addTarget('backups', join(root.path, 'backups'))
  addTarget('backups', options.dataPaths.backupsDir)
  addTarget('backups', options.dataPaths.worldBackupsDir)
  addTarget('downloads', options.dataPaths.downloadsDir)
  addTarget('java', options.dataPaths.runtimesDir)
  addTarget('logs', options.dataPaths.logsDir)
  addTarget('temp', options.dataPaths.stagingDir)
  addTarget('temp', options.dataPaths.trashDir)

  const categoryBytes = new Map<StorageCategoryId, number>()
  const categoryReclaimable = new Map<StorageCategoryId, number>()
  const seenLinks = new Set<string>()
  const visitedDirectories = new Set<string>()
  const deadline = Date.now() + SCAN_DEADLINE_MS
  let entries = 0
  let truncated = false
  let unknownCount = 0

  const shouldStop = (): boolean =>
    Boolean(options.signal?.aborted) || entries >= MAX_ENTRIES || Date.now() > deadline

  scan: for (const target of targets) {
    const stack = [target.directory]
    while (stack.length > 0) {
      if (shouldStop()) {
        truncated = true
        break scan
      }
      const directory = stack.pop()!
      // Nested targets (for example world backups inside the backups dir) must
      // not be counted twice.
      const normalizedDirectory = resolve(directory)
      if (visitedDirectories.has(normalizedDirectory)) continue
      visitedDirectories.add(normalizedDirectory)
      let dirents
      try {
        dirents = await readdir(directory, { withFileTypes: true })
      } catch {
        // Missing or unreadable directories contribute nothing.
        continue
      }
      for (const dirent of dirents) {
        if (shouldStop()) {
          truncated = true
          break scan
        }
        entries += 1
        const fullPath = join(directory, dirent.name)
        let info
        try {
          info = await lstat(fullPath)
        } catch {
          unknownCount += 1
          continue
        }
        if (info.isSymbolicLink()) continue
        if (info.isDirectory()) {
          stack.push(fullPath)
          continue
        }
        if (!info.isFile()) continue
        const size = info.size
        if (!Number.isFinite(size) || size < 0) {
          unknownCount += 1
          continue
        }
        if (info.nlink > 1) {
          const linkKey = `${info.dev}:${info.ino}`
          if (seenLinks.has(linkKey)) continue
          seenLinks.add(linkKey)
        }
        categoryBytes.set(target.category, (categoryBytes.get(target.category) ?? 0) + size)
        if (RECLAIMABLE_CATEGORIES.has(target.category)) {
          categoryReclaimable.set(
            target.category,
            (categoryReclaimable.get(target.category) ?? 0) + size
          )
        }
      }
    }
  }

  const categories: StorageUsageCategory[] = CATEGORY_ORDER.map((id) => ({
    id,
    label: CATEGORY_LABELS[id],
    bytes: categoryBytes.get(id) ?? 0,
    reclaimableBytes: categoryReclaimable.get(id) ?? 0
  }))
  const totalBytes = categories.reduce((sum, category) => sum + category.bytes, 0)
  const reclaimableBytes = categories.reduce(
    (sum, category) => sum + category.reclaimableBytes,
    0
  )

  return {
    categories,
    totalBytes,
    reclaimableBytes,
    scannedAt: now().toISOString(),
    truncated,
    unknownCount
  }
}
