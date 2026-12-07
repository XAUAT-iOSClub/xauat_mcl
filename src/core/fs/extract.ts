import { createWriteStream } from 'node:fs'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import yauzl, { type Entry, type ZipFile } from 'yauzl'
import * as tar from 'tar'
import {
  BusinessErrorCarrier,
  businessError,
  errorFromUnknown,
  unwrapBusinessError
} from '../../shared/errors'
import type { BusinessError } from '../../shared/errors'
import { normalizePackPath, resolveInside } from './paths'

export interface ExtractionLimits {
  maxEntries: number
  maxFileBytes: number
  maxTotalBytes: number
}

export const DEFAULT_ZIP_LIMITS: ExtractionLimits = {
  maxEntries: 20_000,
  maxFileBytes: 512 * 1024 * 1024,
  maxTotalBytes: 4 * 1024 * 1024 * 1024
}

export interface ZipEntryInfo {
  name: string
  size: number
  isDirectory: boolean
  isSymlink: boolean
}

const UNIX_SYMLINK_MODE = 0o120000

function zipBusinessError(error: unknown): BusinessError {
  const carried = unwrapBusinessError(error)
  if (carried) return carried
  const message = error instanceof Error ? error.message : 'unknown'
  if (/invalid relative path|absolute path/i.test(message)) {
    return businessError('PACK_PATH_UNSAFE', {
      message: 'ZIP 包含不安全的文件路径。',
      context: { reason: message.slice(0, 120) }
    })
  }
  return businessError('PACK_INVALID', {
    message: 'ZIP 文件条目无效。',
    context: { reason: message.slice(0, 120) }
  })
}

function openZip(archivePath: string): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(archivePath, { lazyEntries: true, autoClose: true }, (error, zip) => {
      if (error || !zip) {
        reject(
          businessError('PACK_INVALID', {
            message: '无法读取 ZIP 文件。',
            context: { archive: archivePath, reason: error?.message ?? 'unknown' }
          })
        )
        return
      }
      resolve(zip)
    })
  })
}

function isSymlinkEntry(entry: Entry): boolean {
  const mode = (entry.externalFileAttributes >>> 16) & 0xffff
  return (mode & 0o170000) === UNIX_SYMLINK_MODE
}

function entryInfo(entry: Entry): ZipEntryInfo {
  return {
    name: entry.fileName,
    size: entry.uncompressedSize,
    isDirectory: entry.fileName.endsWith('/'),
    isSymlink: isSymlinkEntry(entry)
  }
}

export async function listZipEntries(archivePath: string): Promise<ZipEntryInfo[]> {
  const zip = await openZip(archivePath)
  const entries: ZipEntryInfo[] = []
  return new Promise((resolve, reject) => {
    zip.on('entry', (entry: Entry) => {
      entries.push(entryInfo(entry))
      zip.readEntry()
    })
    zip.on('end', () => resolve(entries))
    zip.on('error', (error) => reject(zipBusinessError(error)))
    zip.readEntry()
  })
}

export async function readZipEntryText(
  archivePath: string,
  entryName: string,
  maxBytes = 16 * 1024 * 1024
): Promise<string> {
  const zip = await openZip(archivePath)
  return new Promise((resolve, reject) => {
    let settled = false
    zip.on('entry', (entry: Entry) => {
      if (entry.fileName !== entryName) {
        zip.readEntry()
        return
      }
      if (entry.uncompressedSize > maxBytes) {
        settled = true
        zip.close()
        reject(
          businessError('PACK_LIMIT_EXCEEDED', {
            context: { entry: entryName, size: entry.uncompressedSize }
          })
        )
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) {
          settled = true
          zip.close()
          reject(businessError('PACK_INVALID', { context: { entry: entryName } }))
          return
        }
        stream.on('data', (chunk: Buffer) => {
          if (settled) return
          total += chunk.length
          if (total > maxBytes) {
            settled = true
            stream.destroy()
            zip.close()
            reject(businessError('PACK_LIMIT_EXCEEDED', { context: { entry: entryName } }))
            return
          }
          chunks.push(chunk)
        })
        stream.on('end', () => {
          if (settled) return
          settled = true
          zip.close()
          resolve(Buffer.concat(chunks).toString('utf8'))
        })
        stream.on('error', (streamError) => {
          if (settled) return
          settled = true
          zip.close()
          reject(zipBusinessError(streamError))
        })
      })
    })
    zip.on('end', () => {
      if (!settled) {
        settled = true
        reject(
          businessError('PACK_INVALID', {
            message: `整合包缺少 ${entryName}。`,
            context: { entry: entryName }
          })
        )
      }
    })
    zip.on('error', (error) => {
      if (!settled) {
        settled = true
        reject(zipBusinessError(error))
      }
    })
    zip.readEntry()
  })
}

export interface ExtractZipOptions {
  limits?: ExtractionLimits
  predicate?: (entry: ZipEntryInfo) => boolean
  stripPrefix?: string
}

export async function extractZipEntries(
  archivePath: string,
  destinationRoot: string,
  options: ExtractZipOptions = {}
): Promise<{ files: string[] }> {
  const limits = options.limits ?? DEFAULT_ZIP_LIMITS
  const zip = await openZip(archivePath)
  const extracted: string[] = []
  let entryCount = 0
  let totalBytes = 0
  const seenNames = new Set<string>()

  await mkdir(destinationRoot, { recursive: true })

  return new Promise((resolve, reject) => {
    let finished = false
    const fail = (error: unknown): void => {
      if (finished) return
      finished = true
      zip.close()
      reject(zipBusinessError(error))
    }
    zip.on('entry', (entry: Entry) => {
      void (async (): Promise<void> => {
        let name = entry.fileName
        if (options.stripPrefix) {
          if (!name.startsWith(options.stripPrefix)) {
            zip.readEntry()
            return
          }
          name = name.slice(options.stripPrefix.length)
        }
        if (name.length === 0) {
          zip.readEntry()
          return
        }
        const info = entryInfo(entry)
        const normalized = normalizePackPath(name)
        if (info.isSymlink) {
          throw businessError('PACK_PATH_UNSAFE', {
            message: '整合包包含符号链接，已拒绝安装。',
            context: { path: normalized }
          })
        }
        if (options.predicate && !options.predicate({ ...info, name: normalized })) {
          zip.readEntry()
          return
        }
        entryCount += 1
        if (entryCount > limits.maxEntries) {
          throw businessError('PACK_LIMIT_EXCEEDED', { context: { entries: entryCount } })
        }
        const key = normalized.toLowerCase()
        if (seenNames.has(key)) {
          throw businessError('PACK_PATH_UNSAFE', {
            message: '整合包包含重复或大小写冲突的文件路径。',
            context: { path: normalized }
          })
        }
        seenNames.add(key)
        const target = resolveInside(destinationRoot, normalized)
        if (info.isDirectory) {
          await mkdir(target, { recursive: true })
          zip.readEntry()
          return
        }
        if (
          entry.uncompressedSize > limits.maxFileBytes ||
          totalBytes + entry.uncompressedSize > limits.maxTotalBytes
        ) {
          throw businessError('PACK_LIMIT_EXCEEDED', {
            context: { path: normalized, size: entry.uncompressedSize }
          })
        }
        await mkdir(dirname(target), { recursive: true })
        const stream = await new Promise<NodeJS.ReadableStream>((resolveStream, rejectStream) => {
          zip.openReadStream(entry, (error, readStream) => {
            if (error || !readStream) {
              rejectStream(businessError('PACK_INVALID', { context: { path: normalized } }))
              return
            }
            resolveStream(readStream)
          })
        })
        let written = 0
        const counter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            written += chunk.length
            totalBytes += chunk.length
            if (written > limits.maxFileBytes || totalBytes > limits.maxTotalBytes) {
              callback(
                new BusinessErrorCarrier(
                  businessError('PACK_LIMIT_EXCEEDED', {
                    context: { path: normalized, size: written }
                  })
                )
              )
              return
            }
            callback(null, chunk)
          }
        })
        await pipeline(stream, counter, createWriteStream(target, { flags: 'wx', mode: 0o644 }))
        extracted.push(normalized)
        zip.readEntry()
      })().catch(fail)
    })
    zip.on('end', () => {
      if (finished) return
      finished = true
      resolve({ files: extracted })
    })
    zip.on('error', (error) => fail(error))
    zip.readEntry()
  })
}

export async function readZipEntryBuffer(
  archivePath: string,
  entryName: string,
  maxBytes = 512 * 1024 * 1024
): Promise<Buffer> {
  const zip = await openZip(archivePath)
  return new Promise((resolve, reject) => {
    let settled = false
    zip.on('entry', (entry: Entry) => {
      if (entry.fileName !== entryName) {
        zip.readEntry()
        return
      }
      if (entry.uncompressedSize > maxBytes) {
        settled = true
        zip.close()
        reject(
          businessError('PACK_LIMIT_EXCEEDED', {
            context: { entry: entryName, size: entry.uncompressedSize }
          })
        )
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) {
          settled = true
          zip.close()
          reject(businessError('PACK_INVALID', { context: { entry: entryName } }))
          return
        }
        stream.on('data', (chunk: Buffer) => {
          if (settled) return
          total += chunk.length
          if (total > maxBytes) {
            settled = true
            stream.destroy()
            zip.close()
            reject(businessError('PACK_LIMIT_EXCEEDED', { context: { entry: entryName } }))
            return
          }
          chunks.push(chunk)
        })
        stream.on('end', () => {
          if (settled) return
          settled = true
          zip.close()
          resolve(Buffer.concat(chunks))
        })
        stream.on('error', (streamError) => {
          if (settled) return
          settled = true
          zip.close()
          reject(zipBusinessError(streamError))
        })
      })
    })
    zip.on('end', () => {
      if (!settled) {
        settled = true
        reject(businessError('PACK_INVALID', { context: { entry: entryName } }))
      }
    })
    zip.on('error', (error) => {
      if (!settled) {
        settled = true
        reject(zipBusinessError(error))
      }
    })
    zip.readEntry()
  })
}

export async function extractTarGzSafe(
  archivePath: string,
  destinationRoot: string,
  limits: ExtractionLimits = DEFAULT_ZIP_LIMITS
): Promise<void> {
  await mkdir(destinationRoot, { recursive: true })
  let entries = 0
  let totalBytes = 0
  try {
    await tar.x({
      file: archivePath,
      cwd: destinationRoot,
      gzip: true,
      strip: 1,
      preservePaths: false,
      strict: true,
      filter: (path, entry) => {
        const normalized = normalizePackPath(path)
        entries += 1
        if (entries > limits.maxEntries) {
          throw businessError('PACK_LIMIT_EXCEEDED', { context: { entries } })
        }
        if (!('type' in entry)) return true
        if (entry.type === 'SymbolicLink' || entry.type === 'Link') {
          throw businessError('PACK_PATH_UNSAFE', {
            message: '归档包含链接文件，已拒绝解压。',
            context: { path: normalized }
          })
        }
        if (entry.type !== 'File' && entry.type !== 'Directory') {
          return false
        }
        if (entry.type === 'File') {
          totalBytes += entry.size
          if (entry.size > limits.maxFileBytes || totalBytes > limits.maxTotalBytes) {
            throw businessError('PACK_LIMIT_EXCEEDED', {
              context: { path: normalized, size: entry.size }
            })
          }
        }
        return true
      }
    })
  } catch (error) {
    const mapped = errorFromUnknown(error, 'PACK_INVALID')
    if (mapped.code === 'PACK_PATH_UNSAFE' || mapped.code === 'PACK_LIMIT_EXCEEDED') throw mapped
    throw businessError('JAVA_INSTALL_FAILED', {
      message: '解压 Java 运行时失败。',
      context: { reason: mapped.code }
    })
  }
}

export async function removePathRecursively(target: string): Promise<void> {
  await rm(target, { recursive: true, force: true, maxRetries: 3 })
}
