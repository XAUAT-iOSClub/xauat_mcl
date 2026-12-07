import { readFile, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { LoaderType } from '../../shared/dto'
import { businessError, isBusinessError } from '../../shared/errors'
import type { DataPaths } from '../data/paths'
import { loaderInstallLockPath } from '../data/paths'
import { isWithin } from '../fs/paths'
import { acquireFileLock } from '../locks'
import {
  clearLoaderTerminationQuarantine,
  isLoaderTerminationQuarantineActive,
  loaderTerminationQuarantinePath,
  persistLoaderTerminationQuarantine,
  readLoaderTerminationQuarantine,
  type LoaderTerminationQuarantine
} from './runtime'

function quarantinedError(
  record: LoaderTerminationQuarantine,
  lockPath: string,
  gameRoot: string
): ReturnType<typeof businessError> {
  return businessError('LOADER_INSTALL_FAILED', {
    message: '上一次加载器安装进程未确认终止，已隔离该游戏目录并保留安装锁以阻止重试。',
    retryable: false,
    context: {
      reason: 'termination-quarantined',
      lock: lockPath,
      marker: loaderTerminationQuarantinePath(gameRoot),
      pids: record.pids.join(','),
      processGroup: record.processGroup ?? 0,
      createdAt: record.createdAt
    }
  })
}

function terminationDetails(
  error: unknown
): { pids: number[]; processGroup?: number; platform: NodeJS.Platform } | undefined {
  if (!isBusinessError(error) || error.context?.reason !== 'termination-unconfirmed') {
    return undefined
  }
  const rawPids: unknown = error.context.pids
  const values =
    typeof rawPids === 'string' ? rawPids.split(',') : Array.isArray(rawPids) ? rawPids : []
  const pids = values
    .map((value) => (typeof value === 'string' ? Number(value) : value))
    .filter((pid): pid is number => typeof pid === 'number' && Number.isInteger(pid) && pid > 0)
  const group = error.context.processGroup
  return {
    pids,
    platform:
      typeof error.context.platform === 'string'
        ? (error.context.platform as NodeJS.Platform)
        : process.platform,
    ...(typeof group === 'number' && Number.isInteger(group) && group > 0
      ? { processGroup: group }
      : {})
  }
}

const QUARANTINE_RECOVERY_FILE = '.loader-install-recovery.lock'

function quarantineRecoveryLockPath(gameRoot: string): string {
  return join(gameRoot, QUARANTINE_RECOVERY_FILE)
}

/**
 * A quarantine marker means a previous installer may still own files in the
 * shared game directory. Retry stays blocked until every recorded process is
 * gone; recovery is serialized across processes so two recoverers cannot both
 * inspect the stale marker and delete each other's fresh install lock.
 */
async function clearQuarantineIfResolved(gameRoot: string, lockPath: string): Promise<void> {
  // No marker means no quarantined installer can own the game directory.
  // Avoiding the recovery lock here keeps unrelated loader installations
  // from failing with LOCKED on the common path.
  if (!(await readLoaderTerminationQuarantine(gameRoot))) return

  const recovery = await acquireFileLock(quarantineRecoveryLockPath(gameRoot), {
    purpose: 'quarantine-recovery'
  })
  try {
    const record = await readLoaderTerminationQuarantine(gameRoot)
    if (!record) return
    if (isLoaderTerminationQuarantineActive(record)) {
      throw quarantinedError(record, lockPath, gameRoot)
    }
    await removeBoundLockIfOwned(record, lockPath)
    await clearLoaderTerminationQuarantine(gameRoot, record)
  } finally {
    await recovery.release()
  }
}

/**
 * A quarantine record contains a path from readonly JSON, so only the exact
 * lock the quarantining installer kept is removable: it must live beside the
 * requested loader lock, carry the recorded token, and still carry that token
 * after a reread. A lock another request just created must survive.
 */
async function removeBoundLockIfOwned(
  record: LoaderTerminationQuarantine,
  requestedLockPath: string
): Promise<void> {
  const boundPath = record.lockPath
  const expectedToken = record.lockToken
  if (
    typeof boundPath !== 'string' ||
    typeof expectedToken !== 'string' ||
    expectedToken.length === 0
  ) {
    return
  }
  const locksDir = dirname(requestedLockPath)
  if (!isWithin(locksDir, boundPath) || boundPath === locksDir) return
  let token: string
  try {
    const payload = JSON.parse(await readFile(boundPath, 'utf8')) as {
      token?: unknown
      purpose?: unknown
    }
    if (
      payload.token !== expectedToken ||
      typeof payload.purpose !== 'string' ||
      !payload.purpose.startsWith('loader:')
    ) {
      return
    }
    token = payload.token
  } catch {
    return
  }
  try {
    const current = JSON.parse(await readFile(boundPath, 'utf8')) as { token?: unknown }
    if (current.token === token) await unlink(boundPath)
  } catch {
    // The lock vanished or was replaced by an unrelated lock.
  }
}

/**
 * Loader version files and processor outputs are shared by every instance using
 * the same game/loader pair, so adapter installation must be serialized even
 * when instance staging directories differ.
 *
 * A termination the runtime could not confirm keeps the lock and leaves a
 * quarantine marker behind, so a retry cannot race an orphaned processor tree.
 */
export function withLoaderInstallLock<T>(
  paths: DataPaths,
  loaderType: LoaderType,
  minecraftVersion: string,
  loaderVersion: string,
  action: () => Promise<T>
): Promise<T> {
  const lockPath = loaderInstallLockPath(paths, loaderType, minecraftVersion, loaderVersion)
  return runWithLoaderInstallLock(
    paths,
    lockPath,
    loaderType,
    minecraftVersion,
    loaderVersion,
    action
  )
}

async function runWithLoaderInstallLock<T>(
  paths: DataPaths,
  lockPath: string,
  loaderType: LoaderType,
  minecraftVersion: string,
  loaderVersion: string,
  action: () => Promise<T>
): Promise<T> {
  await clearQuarantineIfResolved(paths.gameDir, lockPath)
  const lock = await acquireFileLock(lockPath, {
    purpose: `loader:${loaderType}:${minecraftVersion}:${loaderVersion}`
  })
  let keepLock = false
  try {
    return await action()
  } catch (error) {
    let record: LoaderTerminationQuarantine | undefined
    try {
      record = await readLoaderTerminationQuarantine(paths.gameDir)
    } catch {
      record = undefined
    }
    const details = terminationDetails(error)
    if (details) {
      // The runtime persists its marker before rejecting, so an active marker
      // alone must not skip binding the current lock. Merge both views and
      // re-persist the exact lock ownership so recovery can remove it.
      const pids = [...new Set([...(record?.pids ?? []), ...details.pids])]
      const processGroup = details.processGroup ?? record?.processGroup
      const next: LoaderTerminationQuarantine = {
        schemaVersion: 1,
        reason: 'termination-unconfirmed',
        createdAt:
          record?.createdAt && record.createdAt.length > 0
            ? record.createdAt
            : new Date().toISOString(),
        platform: details.platform,
        pids,
        ...(processGroup !== undefined ? { processGroup } : {}),
        lockPath: lock.path,
        lockToken: lock.token,
        minecraftVersion,
        loaderVersion
      }
      keepLock = true
      // Either durable signal alone blocks retries: the kept lock carries its
      // own quarantine fields, and the marker carries the lock binding.
      const lockState = await lock
        .markTerminationUnconfirmed(pids, processGroup)
        .then(() => undefined)
        .catch((markError: unknown) => markError)
      const markerState = await persistLoaderTerminationQuarantine(paths.gameDir, next)
        .then(() => undefined)
        .catch((markerError: unknown) => markerError)
      if (lockState || markerState) {
        throw businessError('LOADER_INSTALL_FAILED', {
          message:
            '加载器安装进程未确认终止，且部分隔离状态写入失败。已保留安装锁与可用的隔离标记，请勿删除或重试。',
          retryable: false,
          context: {
            reason: 'termination-quarantine-unpersisted',
            lock: lock.path,
            pids: pids.join(','),
            lockState: lockState ? 'failed' : 'ok',
            markerState: markerState ? 'failed' : 'ok'
          }
        })
      }
      throw quarantinedError(next, lockPath, paths.gameDir)
    }
    if (record && isLoaderTerminationQuarantineActive(record)) {
      // The marker from another attempt already blocks retries. Do not pin
      // this unrelated request's lock; the marker alone is the barrier.
      throw quarantinedError(record, lockPath, paths.gameDir)
    }
    throw error
  } finally {
    if (!keepLock) await lock.release()
  }
}
