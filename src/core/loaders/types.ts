import type { LoaderType } from '../../shared/dto'
import type { DownloadSourceId, DownloadProgressUpdate } from '../download/downloader'
import type { GamePlatform } from '../game/vanilla'
import type { SpawnLike } from '../java/detect'

export interface LoaderInstallContext {
  gameRoot: string
  minecraftVersion: string
  loaderVersion: string
  strategy: import('../../shared/dto').DownloadStrategy
  mirrorBase: string | null
  downloadRoot: string
  platform: GamePlatform
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  installerJavaPath?: string
  javaTimeoutMs?: number
  downloadTimeoutMs?: number
  spawnImpl?: SpawnLike
  onProgress?: (update: DownloadProgressUpdate) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}

export interface LoaderAdapterInstallResult {
  versionId: string
  fileCount: number
  sources: DownloadSourceId[]
  installerJavaMajor?: number
}

export interface LoaderAdapter {
  readonly type: LoaderType
  install(context: LoaderInstallContext): Promise<LoaderAdapterInstallResult>
}

export interface LoaderMaterializeStats {
  fileCount: number
  sources: Set<DownloadSourceId>
}
