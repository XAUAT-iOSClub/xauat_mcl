import { randomUUID } from 'node:crypto'
import { readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import type { DownloadStrategy, ManagedJavaRuntime } from '../../shared/dto'
import { businessError, errorFromUnknown } from '../../shared/errors'
import { isSafePathSegment } from '../../shared/paths'
import type { DownloadExpected, DownloaderOptions } from '../download/downloader'
import { downloadFiles } from '../download/downloader'
import { ensureDirectory, writeJsonAtomic } from '../fs/atomic'
import { extractTarGzSafe, extractZipEntries, removePathRecursively } from '../fs/extract'
import { isWithin } from '../fs/paths'
import { withFileLock } from '../locks'
import { probeJava, type SpawnLike } from './detect'

export interface ManagedRuntimeDescriptor {
  id: string
  version: string
  major: number
  arch: string
  archiveName: string
  archiveType: 'zip' | 'tar.gz'
  download: {
    official: string[]
    mirror: string[]
  }
  expected: DownloadExpected
}

export interface RuntimeProvider {
  resolve(input: {
    major: number
    arch: string
    platform: string
  }): Promise<ManagedRuntimeDescriptor | null>
}

interface RuntimeRecord {
  id: string
  version: string
  major: number
  arch: string
  binaryPath: string
  installedAt: string
}

export interface InstallManagedRuntimeOptions {
  runtimesRoot: string
  downloadsRoot: string
  descriptor: ManagedRuntimeDescriptor
  strategy: DownloadStrategy
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  timeoutMs?: number
  spawnImpl?: SpawnLike
  onProgress?: DownloaderOptions['onProgress']
}

const runtimeInstallQueues = new Map<string, Promise<unknown>>()

export function runtimeInstallLockPath(downloadsRoot: string, runtimeId: string): string {
  return join(downloadsRoot, `.runtime-install-${runtimeId}.lock`)
}

function serializeRuntimeInstall<T>(runtimeId: string, action: () => Promise<T>): Promise<T> {
  const previous = runtimeInstallQueues.get(runtimeId) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(action)
  runtimeInstallQueues.set(runtimeId, next)
  const cleanup = (): void => {
    if (runtimeInstallQueues.get(runtimeId) === next) runtimeInstallQueues.delete(runtimeId)
  }
  void next.then(cleanup, cleanup)
  return next
}

export function installManagedRuntime(
  options: InstallManagedRuntimeOptions
): Promise<ManagedJavaRuntime> {
  const runtimeId = options.descriptor.id
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(runtimeId) || !isSafePathSegment(runtimeId)) {
    return Promise.reject(
      businessError('JAVA_INSTALL_FAILED', { context: { reason: 'runtime-id' } })
    )
  }
  if (options.signal?.aborted) {
    return Promise.reject(businessError('DOWNLOAD_CANCELLED', { context: { reason: 'signal' } }))
  }
  const queueKey = `${resolve(options.runtimesRoot)}\0${runtimeId}`
  return serializeRuntimeInstall(queueKey, () => {
    // A queued install may receive its cancellation while waiting behind a
    // previous install of the same runtime.
    if (options.signal?.aborted) {
      throw businessError('DOWNLOAD_CANCELLED', { context: { reason: 'signal' } })
    }
    // The in-process queue only covers this launcher instance; runtimes are
    // shared on disk, so a second process must not extract or replace the
    // same runtime directory concurrently.
    return withFileLock(
      runtimeInstallLockPath(options.downloadsRoot, runtimeId),
      () => installManagedRuntimeOnce(options),
      { purpose: 'java-runtime-install', staleAfterMs: 30 * 60 * 1000 }
    )
  })
}

async function installManagedRuntimeOnce(
  options: InstallManagedRuntimeOptions
): Promise<ManagedJavaRuntime> {
  const { descriptor } = options
  if (!/^[A-Za-z0-9._-]{1,80}$/.test(descriptor.id) || !isSafePathSegment(descriptor.id)) {
    throw businessError('JAVA_INSTALL_FAILED', { context: { reason: 'runtime-id' } })
  }
  if (
    descriptor.archiveName.length === 0 ||
    basename(descriptor.archiveName) !== descriptor.archiveName ||
    !/^[A-Za-z0-9._+-]+$/.test(descriptor.archiveName)
  ) {
    throw businessError('JAVA_INSTALL_FAILED', { context: { reason: 'archive-name' } })
  }
  if (descriptor.download.official.length === 0) {
    throw businessError('JAVA_INSTALL_FAILED', {
      message: 'Java 运行时下载信息缺失。',
      context: { runtimeId: descriptor.id }
    })
  }
  await ensureDirectory(options.runtimesRoot)
  const runtimeDir = join(options.runtimesRoot, descriptor.id)
  const existing = await readRuntimeRecord(runtimeDir)
  if (existing && existing.version === descriptor.version && existing.arch === descriptor.arch) {
    const binary = join(runtimeDir, existing.binaryPath)
    if (isWithin(runtimeDir, binary) && (await isFile(binary))) {
      return {
        id: existing.id,
        path: binary,
        version: existing.version,
        major: existing.major,
        arch: existing.arch
      }
    }
  }

  const staging = join(options.runtimesRoot, `.staging-${descriptor.id}-${randomUUID()}`)
  const extractedRoot = join(staging, 'extracted')
  const archivePath = join(staging, descriptor.archiveName)
  await ensureDirectory(extractedRoot)

  try {
    await downloadFiles(
      [
        {
          id: `java-runtime:${descriptor.id}`,
          destination: archivePath,
          sources: descriptor.download,
          expected: descriptor.expected,
          cache: {
            root: options.downloadsRoot,
            key: `runtime-${descriptor.id}-${descriptor.archiveName}`
          }
        }
      ],
      {
        strategy: options.strategy,
        signal: options.signal,
        fetchImpl: options.fetchImpl,
        timeoutMs: options.timeoutMs,
        onProgress: options.onProgress
      }
    )

    if (descriptor.archiveType === 'zip') {
      await extractZipEntries(archivePath, extractedRoot)
    } else {
      await extractTarGzSafe(archivePath, extractedRoot)
    }

    const binaryRelative = await findJavaBinary(extractedRoot)
    if (!binaryRelative) {
      throw businessError('JAVA_INSTALL_FAILED', {
        message: 'Java 运行时归档中未找到 java 可执行文件。',
        context: { runtimeId: descriptor.id }
      })
    }
    const binaryPath = join(extractedRoot, binaryRelative)
    const probed = await probeJava(binaryPath, { spawnImpl: options.spawnImpl })
    if (probed.major !== descriptor.major) {
      throw businessError('JAVA_INSTALL_FAILED', {
        message: '安装的 Java 版本与预期不一致。',
        context: { expected: descriptor.major, actual: probed.major }
      })
    }
    if (
      descriptor.arch !== 'unknown' &&
      probed.arch !== 'unknown' &&
      probed.arch !== descriptor.arch
    ) {
      throw businessError('JAVA_INSTALL_FAILED', {
        message: '安装的 Java 架构与系统不匹配。',
        context: { expected: descriptor.arch, actual: probed.arch }
      })
    }

    const record: RuntimeRecord = {
      id: descriptor.id,
      version: descriptor.version,
      major: descriptor.major,
      arch: descriptor.arch,
      binaryPath: binaryRelative,
      installedAt: new Date().toISOString()
    }
    await writeJsonAtomic(join(extractedRoot, 'runtime.json'), record)

    if (await fileExists(runtimeDir)) {
      const stale = `${runtimeDir}.stale-${randomUUID()}`
      await rename(runtimeDir, stale)
      await removePathRecursively(stale).catch(() => undefined)
    }
    await rename(extractedRoot, runtimeDir)

    return {
      id: record.id,
      path: join(runtimeDir, record.binaryPath),
      version: record.version,
      major: record.major,
      arch: record.arch
    }
  } catch (error) {
    throw errorFromUnknown(error, 'JAVA_INSTALL_FAILED')
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    await rm(archivePath, { force: true }).catch(() => undefined)
  }
}

async function readRuntimeRecord(runtimeDir: string): Promise<RuntimeRecord | undefined> {
  try {
    const raw = await readFile(join(runtimeDir, 'runtime.json'), 'utf8')
    const record = JSON.parse(raw) as Partial<RuntimeRecord>
    if (
      typeof record.id === 'string' &&
      typeof record.version === 'string' &&
      typeof record.major === 'number' &&
      typeof record.arch === 'string' &&
      typeof record.binaryPath === 'string'
    ) {
      return record as RuntimeRecord
    }
    return undefined
  } catch {
    return undefined
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath)
    return true
  } catch {
    return false
  }
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

async function findJavaBinary(root: string): Promise<string | undefined> {
  const queue: Array<{ directory: string; depth: number }> = [{ directory: root, depth: 0 }]
  const binaryName = process.platform === 'win32' ? 'java.exe' : 'java'
  const found: string[] = []
  while (queue.length > 0) {
    const current = queue.shift()
    if (!current) break
    let entries
    try {
      entries = await readdir(current.directory, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const fullPath = join(current.directory, entry.name)
      if (entry.isDirectory() && current.depth < 6) {
        queue.push({ directory: fullPath, depth: current.depth + 1 })
      } else if (entry.isFile() && entry.name === binaryName) {
        const parent = current.directory.split(/[\\/]/).pop()
        if (parent === 'bin') found.push(fullPath)
      }
    }
  }
  if (found.length === 0) return undefined
  // Prefer the macOS bundle layout (Contents/Home/bin/java) when present.
  found.sort((a, b) => {
    const aMac = a.includes('/Contents/Home/bin/') ? 0 : 1
    const bMac = b.includes('/Contents/Home/bin/') ? 0 : 1
    return aMac - bMac || a.length - b.length
  })
  const binaryRelative = relative(root, found[0])
  return binaryRelative.startsWith('..') ? undefined : binaryRelative
}

interface AdoptiumPackage {
  checksum?: unknown
  link?: unknown
  name?: unknown
  size?: unknown
}

interface AdoptiumAsset {
  binary?: {
    architecture?: unknown
    image_type?: unknown
    os?: unknown
    package?: AdoptiumPackage
  }
  version?: {
    major?: unknown
    semver?: unknown
  }
}

export function normalizeAdoptiumResponse(
  payload: unknown,
  input: { major: number; arch: string; platform: string; mirrorBase?: string | null }
): ManagedRuntimeDescriptor | null {
  if (!Array.isArray(payload)) return null
  const architecture =
    input.arch === 'arm64' ? 'aarch64' : input.arch === 'x64' ? 'x64' : input.arch
  const os = input.platform === 'darwin' ? 'mac' : input.platform === 'win32' ? 'windows' : 'linux'
  for (const item of payload as AdoptiumAsset[]) {
    const binary = item.binary
    const pkg = binary?.package
    if (!binary || !pkg) continue
    if (binary.os !== os || binary.architecture !== architecture || binary.image_type !== 'jdk')
      continue
    if (
      typeof pkg.link !== 'string' ||
      typeof pkg.name !== 'string' ||
      typeof pkg.checksum !== 'string'
    )
      continue
    const lowerName = pkg.name.toLowerCase()
    const archiveType = lowerName.endsWith('.zip')
      ? 'zip'
      : lowerName.endsWith('.tar.gz')
        ? 'tar.gz'
        : undefined
    if (!archiveType) continue
    const major = typeof item.version?.major === 'number' ? item.version.major : input.major
    const version = typeof item.version?.semver === 'string' ? item.version.semver : String(major)
    return {
      id: `temurin-${major}-${input.arch}`,
      version,
      major,
      arch: input.arch,
      archiveName: pkg.name,
      archiveType,
      download: {
        official: [pkg.link],
        mirror: []
      },
      expected: {
        sha256: pkg.checksum,
        ...(typeof pkg.size === 'number' ? { size: pkg.size } : {})
      }
    }
  }
  return null
}

export class AdoptiumRuntimeProvider implements RuntimeProvider {
  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly apiBase = 'https://api.adoptium.net/v3'
  ) {}

  async resolve(input: {
    major: number
    arch: string
    platform: string
  }): Promise<ManagedRuntimeDescriptor | null> {
    const architecture =
      input.arch === 'arm64' ? 'aarch64' : input.arch === 'x64' ? 'x64' : input.arch
    const os =
      input.platform === 'darwin' ? 'mac' : input.platform === 'win32' ? 'windows' : 'linux'
    const url = `${this.apiBase.replace(/\/+$/, '')}/assets/latest/${input.major}/hotspot?architecture=${architecture}&image_type=jdk&os=${os}&vendor=eclipse`
    const response = await this.fetchImpl(url, { redirect: 'follow' })
    if (!response.ok) {
      throw businessError('JAVA_INSTALL_FAILED', {
        message: '查询 Java 运行时下载信息失败。',
        context: { status: response.status }
      })
    }
    const payload = await response.json()
    return normalizeAdoptiumResponse(payload, input)
  }
}
