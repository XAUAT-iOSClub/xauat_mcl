import { randomUUID } from 'node:crypto'
import { rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  LOADER_LABELS,
  LOADER_TYPES,
  type CreateInstanceInput,
  type DownloadStrategy,
  type InstanceRecord,
  type JavaSelectionMode,
  type LoaderType,
  type TaskStage
} from '../../shared/dto'
import { businessError, errorFromUnknown, isBusinessError } from '../../shared/errors'
import { isSafeJavaPathInput, isSafePathSegment } from '../../shared/paths'
import type { DataPaths } from '../data/paths'
import { instanceMinecraftPath, instancePath } from '../data/paths'
import type { DownloadProgressUpdate } from '../download/downloader'
import { ensureDirectory, writeJsonAtomic } from '../fs/atomic'
import { seedServersDat, type ServerEntry } from '../install/serversDat'
import { currentPlatform, provisionVanilla } from '../game/vanilla'
import { resolveJavaExecutable } from '../java/detect'
import { resolveInstallerJava } from '../java/installer'
import { javaMajorForMinecraft } from '../java/rules'
import { withLoaderInstallLock } from '../loaders/install'
import { createLoaderAdapter } from '../loaders/registry'
import { validateInstanceRecord } from './store'
import { DEFAULT_ROOT_ID } from './roots'

const GAME_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,40}$/
const LOADER_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/
const RUNTIME_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/
const NAME_LIMIT = 120
const PATH_LIMIT = 4096

function invalid(field: string): never {
  throw businessError('INVALID_INPUT', { context: { field } })
}

function normalizeJavaSelection(java: CreateInstanceInput['java']): CreateInstanceInput['java'] {
  if (!java || typeof java !== 'object') invalid('java')
  const mode = java.mode as JavaSelectionMode
  if (mode === 'auto') {
    if (java.path !== undefined || java.runtimeId !== undefined) invalid('java')
    return { mode: 'auto' }
  }
  if (mode === 'manual') {
    if (java.runtimeId !== undefined) invalid('java')
    if (typeof java.path !== 'string') invalid('java.path')
    const path = java.path.trim()
    if (path.length > PATH_LIMIT || !isSafeJavaPathInput(path)) invalid('java.path')
    return { mode: 'manual', path }
  }
  if (mode === 'managed') {
    if (java.path !== undefined) invalid('java')
    if (
      typeof java.runtimeId !== 'string' ||
      !RUNTIME_ID_PATTERN.test(java.runtimeId) ||
      !isSafePathSegment(java.runtimeId)
    ) {
      invalid('java.runtimeId')
    }
    return { mode: 'managed', runtimeId: java.runtimeId }
  }
  return invalid('java.mode')
}

export function defaultInstanceName(loader: LoaderType, minecraftVersion: string): string {
  return `${LOADER_LABELS[loader]} ${minecraftVersion}`
}

export function normalizeCreateInstanceInput(input: CreateInstanceInput): CreateInstanceInput {
  if (!input || typeof input !== 'object') invalid('input')
  if (!LOADER_TYPES.includes(input.loader)) invalid('loader')
  if (
    typeof input.minecraftVersion !== 'string' ||
    !GAME_VERSION_PATTERN.test(input.minecraftVersion) ||
    !isSafePathSegment(input.minecraftVersion)
  ) {
    invalid('minecraftVersion')
  }
  if (
    typeof input.loaderVersion !== 'string' ||
    !LOADER_VERSION_PATTERN.test(input.loaderVersion) ||
    !isSafePathSegment(input.loaderVersion)
  ) {
    invalid('loaderVersion')
  }
  let name: string | undefined
  if (input.name !== undefined) {
    if (typeof input.name !== 'string') invalid('name')
    const trimmed = input.name.trim()
    if (trimmed.length === 0 || trimmed.length > NAME_LIMIT) invalid('name')
    name = trimmed
  }
  return {
    ...(name !== undefined ? { name } : {}),
    minecraftVersion: input.minecraftVersion,
    loader: input.loader,
    loaderVersion: input.loaderVersion,
    java: normalizeJavaSelection(input.java)
  }
}

export interface CreateInstanceOptions {
  dataPaths: DataPaths
  minecraftVersion: string
  loader: LoaderType
  loaderVersion: string
  java: CreateInstanceInput['java']
  name?: string
  servers?: readonly ServerEntry[]
  strategy: DownloadStrategy
  mirrorBase: string | null
  taskId?: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  onStage?: (stage: TaskStage) => void
  onDownloadProgress?: (update: DownloadProgressUpdate) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}

export interface CreatedInstance {
  record: InstanceRecord
  instanceDir: string
  minecraftDir: string
}

function assertNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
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

/**
 * Installs vanilla files and one loader profile, then commits an empty instance
 * directory. Pack-specific content is owned by installPack; this path only
 * provisions the game/loader combination selected by the user.
 */
export async function createInstance(options: CreateInstanceOptions): Promise<CreatedInstance> {
  const normalized = normalizeCreateInstanceInput({
    ...(options.name !== undefined ? { name: options.name } : {}),
    minecraftVersion: options.minecraftVersion,
    loader: options.loader,
    loaderVersion: options.loaderVersion,
    java: options.java
  })
  const { dataPaths: paths } = options
  let java = normalized.java
  if (java.mode === 'manual') {
    const executable = await resolveJavaExecutable(java.path ?? '')
    if (!executable) throw businessError('JAVA_NOT_FOUND')
    java = { mode: 'manual', path: executable }
  }
  const adapter = createLoaderAdapter(normalized.loader)
  if (!adapter) {
    throw businessError('LOADER_UNSUPPORTED', {
      message: '该加载器尚未接入实例创建。',
      context: { loader: normalized.loader }
    })
  }

  const instanceId = randomUUID()
  const stagingRoot = join(paths.stagingDir, instanceId)
  const minecraftDir = join(stagingRoot, '.minecraft')
  const name =
    normalized.name ?? defaultInstanceName(normalized.loader, normalized.minecraftVersion)

  try {
    assertNotCancelled(options.signal)
    await ensureDirectory(minecraftDir)
    if (options.servers && options.servers.length > 0) {
      await seedServersDat(minecraftDir, options.servers)
    }

    options.onStage?.('downloading')
    const vanilla = await provisionVanilla({
      gameRoot: paths.gameDir,
      minecraftVersion: normalized.minecraftVersion,
      strategy: options.strategy,
      mirrorBase: options.mirrorBase,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.onDownloadProgress ? { onProgress: options.onDownloadProgress } : {}),
      ...(options.log ? { log: options.log } : {})
    })

    const runtimeJavaMajor = vanilla.javaMajor ?? javaMajorForMinecraft(normalized.minecraftVersion)
    if (runtimeJavaMajor === undefined) {
      throw businessError('JAVA_INCOMPATIBLE', {
        message: '无法确定该游戏版本所需的 Java 版本，暂不能创建实例。',
        context: {
          reason: 'java-requirement-unknown',
          minecraftVersion: normalized.minecraftVersion
        }
      })
    }

    assertNotCancelled(options.signal)
    options.onStage?.('installing')
    const installerJava = await resolveInstallerJava({
      loader: normalized.loader,
      minecraftVersion: normalized.minecraftVersion,
      loaderVersion: normalized.loaderVersion,
      runtimeJavaMajor,
      runtimesDir: paths.runtimesDir,
      downloadsDir: paths.downloadsDir,
      strategy: options.strategy,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.onDownloadProgress ? { onProgress: options.onDownloadProgress } : {}),
      ...(options.onStage ? { onStage: options.onStage } : {}),
      ...(options.log ? { log: options.log } : {})
    })
    assertNotCancelled(options.signal)
    options.onStage?.('installing')
    const loader = await withLoaderInstallLock(
      paths,
      normalized.loader,
      normalized.minecraftVersion,
      normalized.loaderVersion,
      () =>
        adapter.install({
          gameRoot: paths.gameDir,
          minecraftVersion: normalized.minecraftVersion,
          loaderVersion: normalized.loaderVersion,
          strategy: options.strategy,
          mirrorBase: options.mirrorBase,
          downloadRoot: paths.downloadsDir,
          platform: currentPlatform(),
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(installerJava.path ? { installerJavaPath: installerJava.path } : {}),
          ...(options.onDownloadProgress ? { onProgress: options.onDownloadProgress } : {})
        })
    )

    assertNotCancelled(options.signal)
    options.onStage?.('committing')
    const installerJavaMajor = installerJava.major ?? loader.installerJavaMajor
    const record = validateInstanceRecord({
      schemaVersion: 3,
      id: instanceId,
      name,
      directory: instanceId,
      rootId: DEFAULT_ROOT_ID,
      revision: 1,
      minecraftVersion: normalized.minecraftVersion,
      loader: {
        type: normalized.loader,
        version: normalized.loaderVersion,
        versionId: loader.versionId
      },
      java,
      runtimeJavaMajor,
      ...(installerJavaMajor !== undefined ? { installerJavaMajor } : {}),
      source: { kind: 'manual' },
      installedAt: new Date().toISOString(),
      installTaskId: options.taskId ?? `manual-${instanceId}`,
      modCount: 0
    })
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
