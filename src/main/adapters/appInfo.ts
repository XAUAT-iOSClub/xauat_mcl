import { app } from 'electron'
import { join } from 'node:path'
import type { AppInfo } from '../../shared/dto'
import { PUBLIC_CONFIG } from '../../shared/config'

export function createAppInfo(dataRoot: string): AppInfo {
  return {
    name: PUBLIC_CONFIG.app.name,
    version: app.getVersion(),
    appId: PUBLIC_CONFIG.app.appId,
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron ?? '',
    node: process.versions.node,
    packaged: app.isPackaged,
    dataRoot
  }
}

export function diagnosticsFilePath(dataRoot: string, name: string): string {
  return join(dataRoot, 'exports', name)
}
