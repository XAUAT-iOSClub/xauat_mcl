import { mkdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ContentImportResult, ContentSkip, ShaderPackInfo } from '../../shared/dto'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import {
  MAX_CONTENT_FILE_BYTES,
  contentFileStem,
  copyContentFile,
  deleteContentFile,
  isSafeContentFileName,
  readContentDirectory
} from '../fs/content'
import { listZipEntries } from '../fs/extract'
import { resolveInside } from '../fs/paths'

const ZIP_FILE_PATTERN = /\.zip$/i

export function isValidShaderPackFileName(name: string): boolean {
  return isSafeContentFileName(name, ZIP_FILE_PATTERN)
}

export async function listInstalledShaderPacks(dir: string): Promise<ShaderPackInfo[]> {
  const entries = await readContentDirectory(dir)
  return entries
    .filter(
      (entry) => entry.isFile() && !entry.isSymbolicLink() && isValidShaderPackFileName(entry.name)
    )
    .map((entry) => ({ fileName: entry.name, name: contentFileStem(entry.name) }))
    .sort((left, right) => left.name.toLowerCase().localeCompare(right.name.toLowerCase()))
}

async function readSourceName(filePath: string): Promise<string> {
  const info = await stat(filePath)
  if (!info.isFile() || info.size <= 0 || info.size > MAX_CONTENT_FILE_BYTES) {
    throw businessError('PACK_INVALID', { context: { reason: 'file-size' } })
  }
  return filePath.split(/[\\/]/).pop() ?? ''
}

export async function importShaderPackFiles(options: {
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
      if (!isValidShaderPackFileName(fileName)) throw businessError('INVALID_INPUT')
      if (existing.has(fileName.toLowerCase())) {
        skipped.push({ fileName, reason: 'exists' })
        continue
      }
      await listZipEntries(sourcePath)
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

export async function deleteShaderPackFile(dir: string, fileName: string): Promise<void> {
  if (!isValidShaderPackFileName(fileName)) {
    throw businessError('INVALID_INPUT', { context: { field: 'name' } })
  }
  await deleteContentFile(resolveInside(dir, fileName))
}
