import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, readdir, rename, rm, unlink } from 'node:fs/promises'
import type { Dirent, Stats } from 'node:fs'
import { basename, dirname, extname, join } from 'node:path'
import { businessError, type BusinessError } from '../../shared/errors'
import { isSafePathSegment } from '../../shared/paths'

export const MAX_CONTENT_FILE_BYTES = 512 * 1024 * 1024
export const MAX_ICON_BYTES = 96 * 1024
export const MAX_ICON_BUDGET_CHARS = 8 * 1024 * 1024
export const MAX_DESCRIPTION_LENGTH = 500
export const MAX_CONTENT_NAME_LENGTH = 200

export function isSafeContentFileName(name: string, pattern: RegExp): boolean {
  if (typeof name !== 'string') return false
  if (name.length === 0 || name.length > MAX_CONTENT_NAME_LENGTH) return false
  if (name !== name.trim() || name.startsWith('.')) return false
  return isSafePathSegment(name) && pattern.test(name)
}

export function isEnoent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export function contentIoError(reason: string): BusinessError {
  return businessError('IO_ERROR', { context: { reason } })
}

export function isRegularFileInfo(info: Stats, isSymbolicLink = false): boolean {
  return info.isFile() && !isSymbolicLink
}

export async function readContentDirectory(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch (error) {
    if (isEnoent(error)) return []
    throw contentIoError('content-read')
  }
}

/** Requires an existing, regular, non-symlink file. */
export async function requireRegularContentFile(filePath: string): Promise<Stats> {
  let info: Stats
  try {
    info = await lstat(filePath)
  } catch (error) {
    if (isEnoent(error)) throw businessError('CONTENT_NOT_FOUND')
    throw contentIoError('content-stat')
  }
  if (!info.isFile() || info.isSymbolicLink()) throw businessError('CONTENT_NOT_FOUND')
  return info
}

export async function deleteContentFile(filePath: string): Promise<void> {
  await requireRegularContentFile(filePath)
  try {
    await unlink(filePath)
  } catch (error) {
    if (isEnoent(error)) throw businessError('CONTENT_NOT_FOUND')
    throw contentIoError('content-delete')
  }
}

export async function renameContentFile(from: string, to: string): Promise<void> {
  try {
    await lstat(to)
    throw businessError('CONTENT_CONFLICT')
  } catch (error) {
    if (!isEnoent(error)) throw error
  }
  try {
    await rename(from, to)
  } catch (error) {
    if (isEnoent(error)) throw businessError('CONTENT_NOT_FOUND')
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw businessError('CONTENT_CONFLICT')
    }
    throw contentIoError('content-rename')
  }
}

/** Copies to a temporary sibling first so a crash never leaves a partial file. */
export async function copyContentFile(source: string, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  try {
    await lstat(destination)
    throw businessError('CONTENT_CONFLICT')
  } catch (error) {
    if (!isEnoent(error)) throw error
  }
  const temporary = join(dirname(destination), `.${basename(destination)}.${randomUUID()}.tmp`)
  try {
    await copyFile(source, temporary)
    try {
      await lstat(destination)
      throw businessError('CONTENT_CONFLICT')
    } catch (error) {
      if (!isEnoent(error)) throw error
    }
    await rename(temporary, destination)
  } catch (error) {
    if ((error as BusinessError).code === 'CONTENT_CONFLICT') throw error
    throw contentIoError('content-copy')
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
}

export function imageDataUrl(buffer: Buffer): string | undefined {
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return `data:image/png;base64,${buffer.toString('base64')}`
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return `data:image/jpeg;base64,${buffer.toString('base64')}`
  }
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
    return `data:image/gif;base64,${buffer.toString('base64')}`
  }
  return undefined
}

/** Removes Minecraft formatting codes and control characters, then truncates. */
export function cleanText(value: unknown, maxLength = MAX_DESCRIPTION_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined
  const cleaned = value
    .replace(/\u00a7[0-9a-fk-orx]/gi, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length === 0) return undefined
  return cleaned.slice(0, maxLength)
}

/** `foo.jar.disabled` -> `foo`, `foo 1.2.zip` -> `foo 1.2`. */
export function contentFileStem(name: string): string {
  const withoutDisabled = name.replace(/\.disabled$/i, '')
  return basename(withoutDisabled, extname(withoutDisabled))
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await mapper(items[index] as T, index)
    }
  })
  await Promise.all(workers)
  return results
}
