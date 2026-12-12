import { randomUUID } from 'node:crypto'
import { copyFile, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type {
  DownloadStrategy,
  InstanceRecord,
  JavaSelectionMode,
  PackSource,
  TaskStage
} from '../../shared/dto'
import { businessError, errorFromUnknown, isBusinessError } from '../../shared/errors'
import type { DataPaths } from '../data/paths'
import { instanceMinecraftPathForRoot, instancePathForRoot } from '../data/paths'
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
import {
  buildCurseForgeInstallPlan,
  uniqueModsPath,
  type CurseForgeMissingFile
} from './curseforge'
import type { ResourceCatalogApi } from '../resources/provider'
import { sanitizeInstallFileName } from '../resources/resolve'
import { DEFAULT_ROOT_ID } from '../instances/roots'

export interface PackJavaSelection {
  mode: JavaSelectionMode
  path?: string
  runtimeId?: string
}

export interface InstallPackOptions {
  archivePath: string
  source: PackSource
  dataPaths: DataPaths
  targetRoot?: { id: string; path: string }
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
      : options.source.kind === 'featured'
        ? { kind: 'featured', packVersion: options.source.packVersion, sha256: expectedSha256 }
        : { ...options.source, sha256: expectedSha256 }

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
      schemaVersion: 3,
      id: instanceId,
      name: index.name,
      directory: instanceId,
      rootId: options.targetRoot?.id ?? DEFAULT_ROOT_ID,
      revision: 1,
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
    const targetRootPath = options.targetRoot?.path ?? paths.root
    const targetInstancesDir = join(targetRootPath, 'instances')
    await ensureDirectory(targetInstancesDir)
    const targetDir = instancePathForRoot(targetRootPath, instanceId)
    if (await pathTaken(targetDir)) {
      throw businessError('INSTANCE_INVALID', { message: '实例目录已存在。' })
    }
    await rename(stagingRoot, targetDir)
    options.onStage?.('done')
    return {
      record,
      instanceDir: targetDir,
      minecraftDir: instanceMinecraftPathForRoot(targetRootPath, instanceId)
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

export interface InstallCurseForgePackOptions {
  archivePath: string
  source: Extract<PackSource, { kind: 'resource' }>
  catalog: ResourceCatalogApi
  dataPaths: DataPaths
  targetRoot?: { id: string; path: string }
  strategy: DownloadStrategy
  java: PackJavaSelection
  servers?: readonly ServerEntry[]
  taskId?: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  mirrorBase?: string | null
  /** Maps manifest file IDs to user-provided local files, validated by SHA-1. */
  suppliedFiles?: ReadonlyMap<string, string>
  onMissingFiles?: (missing: CurseForgeMissingFile[]) => void
  onStage?: (stage: TaskStage) => void
  onDownloadProgress?: (update: DownloadProgressUpdate) => void
}

async function stageSuppliedFile(
  sourcePath: string,
  destination: string,
  expected: { sha1: string; sizeBytes?: number }
): Promise<void> {
  await ensureDirectory(dirname(destination))
  await copyFile(sourcePath, destination)
  const info = await stat(destination)
  if (expected.sizeBytes !== undefined && info.size !== expected.sizeBytes) {
    await rm(destination, { force: true }).catch(() => undefined)
    throw businessError('DOWNLOAD_HASH_MISMATCH', {
      context: { file: basename(sourcePath), reason: 'size' }
    })
  }
  const digest = await hashFile(destination, 'sha1')
  if (digest.toLowerCase() !== expected.sha1.toLowerCase()) {
    await rm(destination, { force: true }).catch(() => undefined)
    throw businessError('DOWNLOAD_HASH_MISMATCH', {
      context: { file: basename(sourcePath), reason: 'sha1' }
    })
  }
}

/**
 * CurseForge manifest.zip install. Mirrors the mrpack transaction: staging
 * instance, vanilla + loader provisioning through the shared global cache,
 * verified mod downloads, overrides extraction and an atomic commit. Files
 * the provider restricts are never guessed: the caller supplies local copies
 * that are re-verified against the upstream API hashes.
 */
export async function installCurseForgePack(
  options: InstallCurseForgePackOptions
): Promise<InstalledPack> {
  const { dataPaths: paths } = options
  const expectedSha256 = options.source.sha256.toLowerCase()
  if (!SHA256_PATTERN.test(expectedSha256)) {
    throw businessError('PACK_INVALID', { message: '整合包校验信息无效。' })
  }
  assertNotCancelled(options.signal)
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

  const plan = await buildCurseForgeInstallPlan({
    archivePath: options.archivePath,
    catalog: options.catalog,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {})
  })
  const supplied = options.suppliedFiles ?? new Map<string, string>()
  const unsupplied = plan.missing.filter(
    (entry) => !supplied.has(entry.fileId) || !entry.sha1
  )
  if (unsupplied.length > 0) {
    options.onMissingFiles?.(plan.missing)
    throw businessError('MODPACK_FILES_MISSING', {
      message: `整合包有 ${unsupplied.length} 个文件需要手动提供后继续安装。`,
      context: {
        missing: plan.missing.length,
        unsupplied: unsupplied.length
      }
    })
  }

  const manifest = plan.manifest
  const loaderAdapter = createLoaderAdapter(manifest.loader.type)
  if (!loaderAdapter) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '该整合包加载器尚未接入安装。',
      context: { loader: manifest.loader.type }
    })
  }

  const instanceId = randomUUID()
  const stagingRoot = join(paths.stagingDir, instanceId)
  const minecraftDir = join(stagingRoot, '.minecraft')

  try {
    await ensureDirectory(minecraftDir)

    options.onStage?.('downloading')
    const vanilla = await provisionVanilla({
      gameRoot: paths.gameDir,
      minecraftVersion: manifest.minecraftVersion,
      strategy: options.strategy,
      mirrorBase: options.mirrorBase ?? null,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.onDownloadProgress ? { onProgress: options.onDownloadProgress } : {})
    })
    assertNotCancelled(options.signal)
    const runtimeJavaMajor =
      vanilla.javaMajor ?? javaMajorForMinecraft(manifest.minecraftVersion)
    if (runtimeJavaMajor === undefined) {
      throw businessError('JAVA_INCOMPATIBLE', {
        message: '无法确定该整合包所需的 Java 版本，暂不能安装。',
        context: {
          reason: 'java-requirement-unknown',
          minecraftVersion: manifest.minecraftVersion
        }
      })
    }
    const installerJava = await resolveInstallerJava({
      loader: manifest.loader.type,
      minecraftVersion: manifest.minecraftVersion,
      loaderVersion: manifest.loader.version,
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
      manifest.loader.type,
      manifest.minecraftVersion,
      manifest.loader.version,
      () =>
        loaderAdapter.install({
          gameRoot: paths.gameDir,
          minecraftVersion: manifest.minecraftVersion,
          loaderVersion: manifest.loader.version,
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
      schemaVersion: 3,
      id: instanceId,
      name: manifest.name ?? 'CurseForge 整合包',
      directory: instanceId,
      rootId: options.targetRoot?.id ?? DEFAULT_ROOT_ID,
      revision: 1,
      minecraftVersion: manifest.minecraftVersion,
      loader: {
        type: manifest.loader.type,
        version: manifest.loader.version,
        versionId: loader.versionId
      },
      java: { ...options.java },
      runtimeJavaMajor,
      ...(installerJavaMajor !== undefined ? { installerJavaMajor } : {}),
      source: {
        kind: 'resource',
        provider: 'curseforge',
        projectId: options.source.projectId,
        versionId: options.source.versionId,
        sha256: expectedSha256
      },
      installedAt: new Date().toISOString(),
      installTaskId: options.taskId ?? `manual-${instanceId}`,
      modCount: 0
    }

    const requests: DownloadRequest[] = plan.files.map((file) => ({
      id: file.relativePath,
      destination: resolveInside(minecraftDir, file.relativePath),
      sources: {
        official: file.downloadUrl ? [file.downloadUrl] : [],
        mirror: []
      },
      expected: {
        size: file.sizeBytes,
        ...(file.sha1 ? { sha1: file.sha1 } : {})
      },
      cache: { root: paths.downloadsDir, key: file.sha1 ? `sha1:${file.sha1}` : file.relativePath }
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
    const usedPaths = new Set(plan.files.map((file) => file.relativePath.toLowerCase()))
    for (const missing of plan.missing) {
      const localPath = supplied.get(missing.fileId)
      if (!localPath || !missing.sha1) continue
      const fileName = sanitizeInstallFileName(missing.fileName ?? 'mod.jar', 'mod')
      const relativePath = uniqueModsPath(fileName, missing.projectId, usedPaths)
      await stageSuppliedFile(localPath, resolveInside(minecraftDir, relativePath), {
        sha1: missing.sha1,
        ...(missing.sizeBytes !== undefined ? { sizeBytes: missing.sizeBytes } : {})
      })
    }

    assertNotCancelled(options.signal)
    await extractZipEntries(options.archivePath, minecraftDir, { stripPrefix: 'overrides/' })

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
    const targetRootPath = options.targetRoot?.path ?? paths.root
    const targetInstancesDir = join(targetRootPath, 'instances')
    await ensureDirectory(targetInstancesDir)
    const targetDir = instancePathForRoot(targetRootPath, instanceId)
    if (await pathTaken(targetDir)) {
      throw businessError('INSTANCE_INVALID', { message: '实例目录已存在。' })
    }
    await rename(stagingRoot, targetDir)
    options.onStage?.('done')
    return {
      record,
      instanceDir: targetDir,
      minecraftDir: instanceMinecraftPathForRoot(targetRootPath, instanceId)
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
