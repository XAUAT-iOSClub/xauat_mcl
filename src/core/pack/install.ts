import { randomUUID } from 'node:crypto'
import { readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DownloadStrategy,
  InstanceRecord,
  JavaSelectionMode,
  PackSource,
  TaskStage
} from '../../shared/dto'
import { businessError, errorFromUnknown, isBusinessError } from '../../shared/errors'
import type { DataPaths } from '../data/paths'
import { instanceMinecraftPath, instancePath } from '../data/paths'
import type { DownloadProgressUpdate, DownloadRequest } from '../download/downloader'
import { downloadFiles } from '../download/downloader'
import { ensureDirectory, writeJsonAtomic } from '../fs/atomic'
import { extractZipEntries } from '../fs/extract'
import { hashFile } from '../fs/hash'
import { resolveInside } from '../fs/paths'
import { currentPlatform, provisionVanilla } from '../game/vanilla'
import type { ServerEntry } from '../install/serversDat'
import { seedServersDat } from '../install/serversDat'
import { resolveInstallerJava } from '../java/installer'
import { javaMajorForMinecraft } from '../java/rules'
import { withLoaderInstallLock } from '../loaders/install'
import { createLoaderAdapter } from '../loaders/registry'
import {
  findPathConflicts,
  inspectOverrides,
  readMrpackIndex,
  selectClientFiles,
  verifyModIds
} from './mrpack'

export interface PackJavaSelection {
  mode: JavaSelectionMode
  path?: string
  runtimeId?: string
}

export interface InstallPackOptions {
  archivePath: string
  source: PackSource
  dataPaths: DataPaths
  strategy: DownloadStrategy
  java: PackJavaSelection
  includeOptional?: boolean
  servers?: readonly ServerEntry[]
  taskId?: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  mirrorBase?: string | null
  onStage?: (stage: TaskStage) => void
  onDownloadProgress?: (update: DownloadProgressUpdate) => void
}

export interface InstalledPack {
  record: InstanceRecord
  instanceDir: string
  minecraftDir: string
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/

function assertNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
}

interface DirectoryEntry {
  name: string
  isDirectory(): boolean
  isFile(): boolean
}

async function listJarFiles(root: string, relative = '', depth = 0): Promise<string[]> {
  if (depth > 6) return []
  let entries: DirectoryEntry[]
  try {
    entries = await readdir(join(root, relative), { withFileTypes: true })
  } catch {
    return []
  }
  const jars: string[] = []
  for (const entry of entries) {
    const next = relative ? `${relative}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      jars.push(...(await listJarFiles(root, next, depth + 1)))
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jar')) {
      jars.push(next)
    }
  }
  return jars
}

async function pathTaken(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

export async function installPack(options: InstallPackOptions): Promise<InstalledPack> {
  const { dataPaths: paths } = options
  const expectedSha256 = options.source.sha256.toLowerCase()
  if (!SHA256_PATTERN.test(expectedSha256)) {
    throw businessError('PACK_INVALID', { message: '整合包校验信息无效。' })
  }

  options.onStage?.('resolving')
  let actualSha256: string
  try {
    actualSha256 = await hashFile(options.archivePath, 'sha256')
  } catch (error) {
    throw businessError('PACK_INVALID', {
      message: '无法读取整合包文件。',
      context: { reason: errorFromUnknown(error).code }
    })
  }
  if (actualSha256.toLowerCase() !== expectedSha256) {
    throw businessError('PACK_HASH_MISMATCH', {
      message: '整合包文件校验失败，可能下载不完整或已被篡改。'
    })
  }

  const index = await readMrpackIndex(options.archivePath)
  const overrides = await inspectOverrides(options.archivePath)
  const conflicts = findPathConflicts(index, overrides)
  if (conflicts.length > 0) {
    throw businessError('PACK_PATH_UNSAFE', {
      message: '整合包文件清单与覆盖层包含相同路径。',
      context: { path: conflicts[0] }
    })
  }
  const selection = selectClientFiles(index, { includeOptional: options.includeOptional })
  const loaderAdapter = createLoaderAdapter(index.loader.type)
  if (!loaderAdapter) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '该整合包加载器尚未接入安装。',
      context: { loader: index.loader.type }
    })
  }
  const loaderVersion = index.loader.version

  const instanceId = randomUUID()
  const stagingRoot = join(paths.stagingDir, instanceId)
  const minecraftDir = join(stagingRoot, '.minecraft')
  const normalizedSource: PackSource =
    options.source.kind === 'local'
      ? { kind: 'local', fileName: options.source.fileName, sha256: expectedSha256 }
      : { kind: 'featured', packVersion: options.source.packVersion, sha256: expectedSha256 }

  try {
    assertNotCancelled(options.signal)
    await ensureDirectory(minecraftDir)

    options.onStage?.('downloading')
    const vanilla = await provisionVanilla({
      gameRoot: paths.gameDir,
      minecraftVersion: index.dependencies.minecraft,
      strategy: options.strategy,
      mirrorBase: options.mirrorBase ?? null,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.onDownloadProgress ? { onProgress: options.onDownloadProgress } : {})
    })

    assertNotCancelled(options.signal)
    const runtimeJavaMajor =
      vanilla.javaMajor ?? javaMajorForMinecraft(index.dependencies.minecraft)
    if (runtimeJavaMajor === undefined) {
      throw businessError('JAVA_INCOMPATIBLE', {
        message: '无法确定该整合包所需的 Java 版本，暂不能安装。',
        context: {
          reason: 'java-requirement-unknown',
          minecraftVersion: index.dependencies.minecraft
        }
      })
    }
    const installerJava = await resolveInstallerJava({
      loader: index.loader.type,
      minecraftVersion: index.dependencies.minecraft,
      loaderVersion,
      runtimeJavaMajor,
      runtimesDir: paths.runtimesDir,
      downloadsDir: paths.downloadsDir,
      strategy: options.strategy,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.onDownloadProgress ? { onProgress: options.onDownloadProgress } : {}),
      ...(options.onStage ? { onStage: options.onStage } : {})
    })
    assertNotCancelled(options.signal)
    options.onStage?.('installing')
    const loader = await withLoaderInstallLock(
      paths,
      index.loader.type,
      index.dependencies.minecraft,
      loaderVersion,
      () =>
        loaderAdapter.install({
          gameRoot: paths.gameDir,
          minecraftVersion: index.dependencies.minecraft,
          loaderVersion,
          strategy: options.strategy,
          mirrorBase: options.mirrorBase ?? null,
          downloadRoot: paths.downloadsDir,
          platform: currentPlatform(),
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(installerJava.path ? { installerJavaPath: installerJava.path } : {}),
          ...(options.onDownloadProgress ? { onProgress: options.onDownloadProgress } : {})
        })
    )
    const installerJavaMajor = installerJava.major ?? loader.installerJavaMajor
    const record: InstanceRecord = {
      schemaVersion: 2,
      id: instanceId,
      name: index.name,
      directory: instanceId,
      minecraftVersion: index.dependencies.minecraft,
      loader: {
        type: index.loader.type,
        version: loaderVersion,
        versionId: loader.versionId
      },
      java: { ...options.java },
      ...(runtimeJavaMajor !== undefined ? { runtimeJavaMajor } : {}),
      ...(installerJavaMajor !== undefined ? { installerJavaMajor } : {}),
      source: normalizedSource,
      installedAt: new Date().toISOString(),
      installTaskId: options.taskId ?? `manual-${instanceId}`,
      modCount: 0
    }

    assertNotCancelled(options.signal)
    const requests: DownloadRequest[] = selection.install.map((file) => ({
      id: file.path,
      destination: resolveInside(minecraftDir, file.path),
      sources: { official: file.downloads, mirror: [] },
      expected: { size: file.fileSize, sha1: file.hashes.sha1, sha512: file.hashes.sha512 },
      cache: { root: paths.downloadsDir, key: file.hashes.sha512 }
    }))
    if (requests.length > 0) {
      await downloadFiles(requests, {
        strategy: options.strategy,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.onDownloadProgress ? { onProgress: options.onDownloadProgress } : {})
      })
    }

    assertNotCancelled(options.signal)
    await extractZipEntries(options.archivePath, minecraftDir, { stripPrefix: 'overrides/' })
    for (const entry of overrides.entries) {
      if (entry.layer !== 'client-overrides') continue
      await rm(resolveInside(minecraftDir, entry.path), { recursive: true, force: true })
    }
    await extractZipEntries(options.archivePath, minecraftDir, { stripPrefix: 'client-overrides/' })

    if (options.servers && options.servers.length > 0) {
      await seedServersDat(minecraftDir, options.servers)
    }

    assertNotCancelled(options.signal)
    options.onStage?.('verifying')

    const modPaths = await listJarFiles(join(minecraftDir, 'mods'))
    await verifyModIds(
      modPaths.map((path) => ({ path, absolutePath: join(minecraftDir, 'mods', path) }))
    )
    record.modCount = modPaths.length

    assertNotCancelled(options.signal)
    options.onStage?.('committing')
    await writeJsonAtomic(join(stagingRoot, 'instance.json'), record)
    await ensureDirectory(paths.instancesDir)
    const targetDir = instancePath(paths, instanceId)
    if (await pathTaken(targetDir)) {
      throw businessError('INSTANCE_INVALID', { message: '实例目录已存在。' })
    }
    await rename(stagingRoot, targetDir)
    options.onStage?.('done')
    return {
      record,
      instanceDir: targetDir,
      minecraftDir: instanceMinecraftPath(paths, instanceId)
    }
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined)
    if (isBusinessError(error)) throw error
    const reason = (error as NodeJS.ErrnoException)?.code
    if (typeof reason === 'string') {
      throw businessError('IO_ERROR', { stage: 'install', context: { reason } })
    }
    throw errorFromUnknown(error)
  }
}
