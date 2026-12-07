import type { DownloadStrategy, LoaderType } from '../../shared/dto'
import type { DownloadProgressUpdate } from '../download/downloader'
import { businessError } from '../../shared/errors'
import { normalizeArch, scanJava } from './detect'
import { installerJavaMajorFor } from './rules'
import { AdoptiumRuntimeProvider, installManagedRuntime } from './runtime'

export interface InstallerJavaOptions {
  loader: LoaderType
  minecraftVersion: string
  loaderVersion: string
  runtimeJavaMajor?: number
  runtimesDir: string
  downloadsDir: string
  strategy: DownloadStrategy
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  onProgress?: (update: DownloadProgressUpdate) => void
  onStage?: (stage: 'downloading' | 'installing') => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}

export interface InstallerJava {
  major?: number
  path?: string
}

/**
 * Resolves the Java executable used by loader installer processors. Only
 * Forge/NeoForge run processors; when no compatible Java is installed this
 * downloads a managed runtime instead of reusing the game runtime blindly.
 */
export async function resolveInstallerJava(options: InstallerJavaOptions): Promise<InstallerJava> {
  const major = installerJavaMajorFor(
    options.loader,
    options.minecraftVersion,
    options.runtimeJavaMajor
  )
  if (options.loader !== 'forge' && options.loader !== 'neoforge') return {}
  if (major === undefined) {
    throw businessError('JAVA_INCOMPATIBLE', {
      message: '无法确定该加载器安装处理器所需的 Java 版本。',
      context: {
        reason: 'installer-java-requirement-unknown',
        loader: options.loader,
        minecraftVersion: options.minecraftVersion,
        loaderVersion: options.loaderVersion
      }
    })
  }
  const arch = normalizeArch(process.arch)
  const scan = await scanJava({
    requiredMajor: major,
    systemArch: arch,
    managedRuntimesRoot: options.runtimesDir
  })
  const candidate = scan.candidates.find((item) => item.compatible && item.arch === arch)
  if (candidate) {
    options.log?.('java.installerResolved', {
      loader: options.loader,
      major,
      source: candidate.source
    })
    return { major, path: candidate.path }
  }

  options.onStage?.('downloading')
  const provider = new AdoptiumRuntimeProvider(options.fetchImpl ?? fetch)
  const descriptor = await provider.resolve({ major, arch, platform: process.platform })
  if (!descriptor) {
    throw businessError('JAVA_INSTALL_FAILED', {
      message: `当前平台没有可用的 Java ${major} 安装处理器运行时。`,
      context: { major, arch, loader: options.loader }
    })
  }
  const runtime = await installManagedRuntime({
    runtimesRoot: options.runtimesDir,
    downloadsRoot: options.downloadsDir,
    descriptor,
    strategy: options.strategy,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.onProgress ? { onProgress: options.onProgress } : {})
  })
  options.log?.('java.installerRuntimeInstalled', {
    loader: options.loader,
    runtimeId: runtime.id,
    major: runtime.major
  })
  return { major: runtime.major, path: runtime.path }
}
