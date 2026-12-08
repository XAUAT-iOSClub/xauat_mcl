import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ContentImportResult, ContentSkip, ResourcePackInfo } from '../../shared/dto'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import {
  MAX_CONTENT_FILE_BYTES,
  MAX_ICON_BYTES,
  MAX_ICON_BUDGET_CHARS,
  cleanText,
  contentFileStem,
  copyContentFile,
  deleteContentFile,
  imageDataUrl,
  isSafeContentFileName,
  mapWithConcurrency,
  readContentDirectory
} from '../fs/content'
import {
  listZipEntries,
  readZipEntryBuffer,
  readZipEntryText,
  type ZipEntryInfo
} from '../fs/extract'
import { resolveInside } from '../fs/paths'

export const ZIP_FILE_PATTERN = /\.zip$/i

const LIST_CONCURRENCY = 4
const MAX_METADATA_BYTES = 1024 * 1024

export function isValidZipFileName(name: string): boolean {
  return isSafeContentFileName(name, ZIP_FILE_PATTERN)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function componentText(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts = value.map(componentText).filter((part): part is string => Boolean(part))
    return parts.length > 0 ? parts.join('') : undefined
  }
  if (!isRecord(value)) return undefined
  const parts: string[] = []
  if (typeof value.text === 'string') parts.push(value.text)
  const extra = componentText(value.extra)
  if (extra) parts.push(extra)
  if (parts.length > 0) return parts.join('')
  return typeof value.translate === 'string' ? value.translate : undefined
}

function parsePackMeta(content: string): Record<string, unknown> | undefined {
  try {
    const raw = JSON.parse(content.replace(/^\uFEFF/, ''))
    return isRecord(raw) && isRecord(raw.pack) ? raw.pack : undefined
  } catch {
    return undefined
  }
}

async function readPackMeta(
  archivePath: string,
  entries: readonly ZipEntryInfo[]
): Promise<Record<string, unknown> | undefined> {
  if (!entries.some((entry) => entry.name === 'pack.mcmeta' && !entry.isDirectory)) {
    return undefined
  }
  try {
    const content = await readZipEntryText(archivePath, 'pack.mcmeta', MAX_METADATA_BYTES)
    return parsePackMeta(content)
  } catch {
    return undefined
  }
}

export interface ResourcePackMetadata {
  name: string
  description?: string
  packFormat?: number
  iconEntry?: string
}

export async function readResourcePackMetadata(
  archivePath: string,
  fallbackName = contentFileStem(archivePath)
): Promise<ResourcePackMetadata> {
  try {
    const entries = await listZipEntries(archivePath)
    const pack = await readPackMeta(archivePath, entries)
    const packFormat =
      pack && typeof pack.pack_format === 'number' && Number.isInteger(pack.pack_format)
        ? pack.pack_format
        : undefined
    const description = pack ? cleanText(componentText(pack.description)) : undefined
    const hasIcon = entries.some((entry) => entry.name === 'pack.png' && !entry.isDirectory)
    return {
      name: fallbackName,
      ...(description ? { description } : {}),
      ...(packFormat !== undefined ? { packFormat } : {}),
      ...(hasIcon ? { iconEntry: 'pack.png' } : {})
    }
  } catch {
    return { name: fallbackName }
  }
}

async function readPackIcon(archivePath: string): Promise<string | undefined> {
  try {
    const buffer = await readZipEntryBuffer(archivePath, 'pack.png', MAX_ICON_BYTES)
    return imageDataUrl(buffer)
  } catch {
    return undefined
  }
}

export async function listInstalledResourcePacks(dir: string): Promise<ResourcePackInfo[]> {
  const entries = await readContentDirectory(dir)
  const names = entries
    .filter((entry) => entry.isFile() && !entry.isSymbolicLink() && isValidZipFileName(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()))
  const iconBudget = { remaining: MAX_ICON_BUDGET_CHARS }
  return mapWithConcurrency(names, LIST_CONCURRENCY, async (fileName) => {
    const filePath = join(dir, fileName)
    const metadata = await readResourcePackMetadata(filePath, contentFileStem(fileName))
    let iconDataUrl: string | undefined
    if (metadata.iconEntry && iconBudget.remaining > 0) {
      const candidate = await readPackIcon(filePath)
      if (candidate && candidate.length <= iconBudget.remaining) {
        iconDataUrl = candidate
        iconBudget.remaining -= candidate.length
      }
    }
    return {
      fileName,
      name: metadata.name,
      ...(metadata.description ? { description: metadata.description } : {}),
      ...(metadata.packFormat !== undefined ? { packFormat: metadata.packFormat } : {}),
      ...(iconDataUrl ? { iconDataUrl } : {})
    }
  })
}

async function readSourceName(filePath: string): Promise<string> {
  const info = await stat(filePath)
  if (!info.isFile() || info.size <= 0 || info.size > MAX_CONTENT_FILE_BYTES) {
    throw businessError('PACK_INVALID', { context: { reason: 'file-size' } })
  }
  return filePath.split(/[\\/]/).pop() ?? ''
}

async function validatePackArchive(filePath: string): Promise<void> {
  const entries = await listZipEntries(filePath)
  const pack = await readPackMeta(filePath, entries)
  if (!pack) throw businessError('PACK_INVALID', { context: { reason: 'pack-meta' } })
}

export async function importResourcePackFiles(options: {
  filePaths: readonly string[]
  dir: string
}): Promise<ContentImportResult> {
  if (options.filePaths.length > 100) {
    throw businessError('INVALID_INPUT', { context: { field: 'files' } })
  }
  await mkdir(options.dir, { recursive: true })
  const existing = new Set(
    (await readContentDirectory(options.dir)).map((entry) => entry.name.toLowerCase())
  )
  const imported: string[] = []
  const skipped: ContentSkip[] = []
  for (const sourcePath of options.filePaths) {
    let fileName = ''
    try {
      fileName = await readSourceName(sourcePath)
      if (!isValidZipFileName(fileName)) throw businessError('INVALID_INPUT')
      if (existing.has(fileName.toLowerCase())) {
        skipped.push({ fileName, reason: 'exists' })
        continue
      }
      await validatePackArchive(sourcePath)
      await copyContentFile(sourcePath, join(options.dir, fileName))
      existing.add(fileName.toLowerCase())
      imported.push(fileName)
    } catch (error) {
      const mapped = unwrapBusinessError(error)
      if (mapped?.code === 'CONTENT_CONFLICT') {
        skipped.push({ fileName, reason: 'exists' })
        continue
      }
      if (mapped?.code === 'IO_ERROR') throw mapped
      skipped.push({ fileName: fileName || contentFileStem(sourcePath), reason: 'invalid' })
    }
  }
  return { imported, skipped }
}

export async function deleteResourcePackFile(dir: string, fileName: string): Promise<void> {
  if (!isValidZipFileName(fileName)) {
    throw businessError('INVALID_INPUT', { context: { field: 'name' } })
  }
  await deleteContentFile(resolveInside(dir, fileName))
}
