import { mkdir, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  ContentImportResult,
  ContentSkip,
  ContentSkipReason,
  InstalledModInfo,
  LoaderType
} from '../../shared/dto'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import {
  MAX_CONTENT_FILE_BYTES,
  MAX_ICON_BUDGET_CHARS,
  contentFileStem,
  contentIoError,
  copyContentFile,
  deleteContentFile,
  isEnoent,
  isSafeContentFileName,
  readContentDirectory as listDir,
  mapWithConcurrency,
  renameContentFile,
  requireRegularContentFile
} from '../fs/content'
import { listZipEntries } from '../fs/extract'
import { resolveInside } from '../fs/paths'
import { readLitemodMetadata } from './litemod'
import { readModFileMetadata, readModIconDataUrl } from './metadata'

export const MOD_FILE_PATTERN = /\.(jar|litemod)(\.disabled)?$/i
export const MAX_IMPORT_FILES = 100

const LIST_CONCURRENCY = 4

export interface ImportModFilesOptions {
  filePaths: readonly string[]
  minecraftVersion: string
  loaderType: LoaderType
  modsDir: string
}

export interface ImportModFilesResult extends ContentImportResult {
  modCount: number
}

export function isValidModFileName(name: string): boolean {
  return isSafeContentFileName(name, MOD_FILE_PATTERN)
}

function isEnabledFile(name: string): boolean {
  return !/\.disabled$/i.test(name)
}

function assertModFileName(name: string): void {
  if (!isValidModFileName(name)) {
    throw businessError('INVALID_INPUT', { context: { field: 'name' } })
  }
}

async function describeMod(
  modsDir: string,
  fileName: string,
  iconBudget: { remaining: number }
): Promise<InstalledModInfo> {
  const filePath = join(modsDir, fileName)
  const metadata = await readModFileMetadata(filePath, contentFileStem(fileName))
  let iconDataUrl: string | undefined
  if (metadata.iconEntry && iconBudget.remaining > 0) {
    const candidate = await readModIconDataUrl(filePath, metadata.iconEntry)
    if (candidate && candidate.length <= iconBudget.remaining) {
      iconDataUrl = candidate
      iconBudget.remaining -= candidate.length
    }
  }
  return {
    fileName,
    enabled: isEnabledFile(fileName),
    name: metadata.name,
    ...(metadata.modId ? { modId: metadata.modId } : {}),
    ...(metadata.version ? { version: metadata.version } : {}),
    ...(metadata.description ? { description: metadata.description } : {}),
    loaderKind: metadata.loaderKind,
    ...(iconDataUrl ? { iconDataUrl } : {})
  }
}

export async function listInstalledMods(modsDir: string): Promise<InstalledModInfo[]> {
  const entries = await listDir(modsDir)
  const names = entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && isValidModFileName(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()))
  const iconBudget = { remaining: MAX_ICON_BUDGET_CHARS }
  return mapWithConcurrency(names, LIST_CONCURRENCY, (name) =>
    describeMod(modsDir, name, iconBudget)
  )
}

/**
 * Counts enabled jars/litemods recursively so the number stays consistent with
 * modpack installation, which also discovers mods in nested directories.
 */
export async function countEnabledMods(modsDir: string, depth = 0): Promise<number> {
  if (depth > 6) return 0
  let entries
  try {
    entries = await readdir(modsDir, { withFileTypes: true })
  } catch (error) {
    if (isEnoent(error)) return 0
    throw contentIoError('mods-count')
  }
  let count = 0
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      count += await countEnabledMods(join(modsDir, entry.name), depth + 1)
      continue
    }
    if (!entry.isFile()) continue
    const lower = entry.name.toLowerCase()
    if (!lower.endsWith('.jar') && !lower.endsWith('.litemod')) continue
    if (lower.endsWith('.disabled')) continue
    count += 1
  }
  return count
}

export async function setModEnabled(
  modsDir: string,
  fileName: string,
  enabled: boolean
): Promise<{ fileName: string }> {
  assertModFileName(fileName)
  const source = resolveInside(modsDir, fileName)
  await requireRegularContentFile(source)
  if (isEnabledFile(fileName) === enabled) return { fileName }
  const targetName = enabled
    ? fileName.replace(/\.disabled$/i, '')
    : `${fileName.replace(/\.disabled$/i, '')}.disabled`
  assertModFileName(targetName)
  const target = resolveInside(modsDir, targetName)
  await renameContentFile(source, target)
  return { fileName: targetName }
}

export async function deleteModFile(modsDir: string, fileName: string): Promise<void> {
  assertModFileName(fileName)
  await deleteContentFile(resolveInside(modsDir, fileName))
}

async function collectExistingModIds(
  modsDir: string,
  names: readonly string[]
): Promise<Set<string>> {
  const ids = new Set<string>()
  await mapWithConcurrency(names, LIST_CONCURRENCY, async (name) => {
    const filePath = join(modsDir, name)
    if (
      name.toLowerCase().endsWith('.litemod') ||
      name.toLowerCase().endsWith('.litemod.disabled')
    ) {
      const metadata = await readLitemodMetadata(filePath).catch(() => undefined)
      if (metadata) ids.add(metadata.id)
      return
    }
    const metadata = await readModFileMetadata(filePath, contentFileStem(name))
    if (metadata.modId) ids.add(metadata.modId)
  })
  return ids
}

async function readSourceName(filePath: string): Promise<string> {
  const info = await stat(filePath)
  if (!info.isFile() || info.size <= 0 || info.size > MAX_CONTENT_FILE_BYTES) {
    throw businessError('PACK_INVALID', { context: { reason: 'file-size' } })
  }
  const base = filePath.split(/[\\/]/).pop() ?? ''
  return base
}

function skipReasonForError(error: unknown): ContentSkipReason {
  const code = unwrapBusinessError(error)?.code
  if (code === 'PACK_UNSUPPORTED') return 'unsupported'
  if (code === 'PACK_INVALID' || code === 'PACK_LIMIT_EXCEEDED' || code === 'INVALID_INPUT') {
    return 'invalid'
  }
  return 'invalid'
}

export async function importModFiles(
  options: ImportModFilesOptions
): Promise<ImportModFilesResult> {
  if (options.filePaths.length > MAX_IMPORT_FILES) {
    throw businessError('INVALID_INPUT', { context: { field: 'files' } })
  }
  await mkdir(options.modsDir, { recursive: true })
  const entries = await listDir(options.modsDir)
  const existingNames = new Set(entries.map((entry) => entry.name.toLowerCase()))
  const existingIds = await collectExistingModIds(
    options.modsDir,
    entries
      .filter(
        (entry) => entry.isFile() && !entry.isSymbolicLink() && isValidModFileName(entry.name)
      )
      .map((entry) => entry.name)
  )
  const imported: string[] = []
  const skipped: ContentSkip[] = []

  for (const sourcePath of options.filePaths) {
    let fileName = ''
    try {
      fileName = await readSourceName(sourcePath)
      if (!isValidModFileName(fileName)) throw businessError('INVALID_INPUT')
      const lower = fileName.toLowerCase()
      if (existingNames.has(lower)) {
        skipped.push({ fileName, reason: 'exists' })
        continue
      }
      const isLitemod = /\.litemod(\.disabled)?$/i.test(lower)
      if (isLitemod) {
        if (options.loaderType !== 'liteloader') {
          skipped.push({ fileName, reason: 'unsupported' })
          continue
        }
        const metadata = await readLitemodMetadata(sourcePath)
        if (metadata.mcversion && metadata.mcversion !== options.minecraftVersion) {
          skipped.push({ fileName, reason: 'unsupported' })
          continue
        }
        if (existingIds.has(metadata.id)) {
          skipped.push({ fileName, reason: 'duplicate' })
          continue
        }
        await copyContentFile(sourcePath, join(options.modsDir, fileName))
        existingNames.add(lower)
        existingIds.add(metadata.id)
        imported.push(fileName)
        continue
      }
      // Jars are zip archives; reject truncated or renamed non-archives.
      try {
        await listZipEntries(sourcePath)
      } catch {
        skipped.push({ fileName, reason: 'invalid' })
        continue
      }
      const metadata = await readModFileMetadata(sourcePath, contentFileStem(fileName))
      if (metadata.modId && existingIds.has(metadata.modId)) {
        skipped.push({ fileName, reason: 'duplicate' })
        continue
      }
      await copyContentFile(sourcePath, join(options.modsDir, fileName))
      existingNames.add(lower)
      if (metadata.modId) existingIds.add(metadata.modId)
      imported.push(fileName)
    } catch (error) {
      const mapped = unwrapBusinessError(error)
      if (mapped?.code === 'CONTENT_CONFLICT') {
        skipped.push({ fileName, reason: 'exists' })
        continue
      }
      if (mapped?.code === 'IO_ERROR') throw mapped
      const reason = skipReasonForError(error)
      skipped.push({ fileName: fileName || contentFileStem(sourcePath), reason })
    }
  }

  return {
    imported,
    skipped,
    modCount: await countEnabledMods(options.modsDir)
  }
}
