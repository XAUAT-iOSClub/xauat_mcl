import { join } from 'node:path'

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
    locksDir: join(root, 'locks')
  }
}

export function instancePath(paths: DataPaths, instanceId: string): string {
  return join(paths.instancesDir, instanceId)
}

export function instanceMinecraftPath(paths: DataPaths, instanceId: string): string {
  return join(instancePath(paths, instanceId), '.minecraft')
}

export function instanceLockPath(paths: DataPaths, instanceId: string): string {
  return join(paths.locksDir, `instance-${instanceId}.lock`)
}

export function taskFilePath(paths: DataPaths, taskId: string): string {
  return join(paths.tasksDir, `${taskId}.json`)
}
