import { join } from 'node:path'
import type { InstanceContentKind } from '../../shared/dto'

export interface DataPaths {
  root: string
  settingsFile: string
  instancesDir: string
  stagingDir: string
  tasksDir: string
  logsDir: string
  cacheDir: string
  gameDir: string
  downloadsDir: string
  runtimesDir: string
  agentsDir: string
  skinsDir: string
  locksDir: string
}

export function createDataPaths(root: string): DataPaths {
  const cacheDir = join(root, 'cache')
  return {
    root,
    settingsFile: join(root, 'settings.json'),
    instancesDir: join(root, 'instances'),
    stagingDir: join(root, 'staging'),
    tasksDir: join(root, 'tasks'),
    logsDir: join(root, 'logs'),
    cacheDir,
    gameDir: join(cacheDir, 'game'),
    downloadsDir: join(cacheDir, 'downloads'),
    runtimesDir: join(cacheDir, 'runtimes'),
    agentsDir: join(cacheDir, 'agents'),
    skinsDir: join(cacheDir, 'skins'),
    locksDir: join(root, 'locks')
  }
}

export function instancePath(paths: DataPaths, instanceId: string): string {
  return join(paths.instancesDir, instanceId)
}

export function instanceMinecraftPath(paths: DataPaths, instanceId: string): string {
  return join(instancePath(paths, instanceId), '.minecraft')
}

export function instanceContentPath(
  paths: DataPaths,
  instanceId: string,
  kind: InstanceContentKind
): string {
  return join(instanceMinecraftPath(paths, instanceId), kind)
}

export function instanceLockPath(paths: DataPaths, instanceId: string): string {
  return join(paths.locksDir, `instance-${instanceId}.lock`)
}

/**
 * Short-lived cross-process lock for instance.json writes. It is separate from
 * instanceLockPath because a game-launch lock legitimately lives for the whole
 * session and must not block record maintenance.
 */
export function instanceRecordLockPath(paths: DataPaths, instanceId: string): string {
  return join(paths.locksDir, `instance-record-${instanceId}.lock`)
}

export function loaderInstallLockPath(
  paths: DataPaths,
  loaderType: string,
  minecraftVersion: string,
  loaderVersion: string
): string {
  const key = [loaderType, minecraftVersion, loaderVersion]
    .map((part) => part.replace(/[^A-Za-z0-9._+-]/g, '_'))
    .join('-')
  return join(paths.locksDir, `loader-${key}.lock`)
}

export function taskFilePath(paths: DataPaths, taskId: string): string {
  return join(paths.tasksDir, `${taskId}.json`)
}
