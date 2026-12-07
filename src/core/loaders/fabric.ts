import { executeInstallManifest, resolveFabricInstallManifest } from '@xmcl/installer'
import { businessError, isBusinessError } from '../../shared/errors'
import type { LoaderAdapter, LoaderAdapterInstallResult, LoaderInstallContext } from './types'
import { installResolvedLibraries } from './common'
import { createLoaderRuntime } from './runtime'

function installError(error: unknown, context: LoaderInstallContext): unknown {
  if (context.signal?.aborted) return businessError('DOWNLOAD_CANCELLED')
  if (isBusinessError(error)) return error
  return businessError('LOADER_INSTALL_FAILED', {
    message: 'Fabric 加载器安装失败，安装未完成。',
    context: { reason: error instanceof Error ? error.name : 'unknown' }
  })
}

export class FabricLoaderAdapter implements LoaderAdapter {
  readonly type = 'fabric' as const

  async install(context: LoaderInstallContext): Promise<LoaderAdapterInstallResult> {
    const runtime = createLoaderRuntime(context)
    let resolved: Awaited<ReturnType<typeof resolveFabricInstallManifest>>
    try {
      resolved = await resolveFabricInstallManifest({
        minecraftVersion: context.minecraftVersion,
        version: context.loaderVersion,
        minecraft: context.gameRoot,
        side: 'client',
        ...(context.fetchImpl ? { fetch: context.fetchImpl } : {}),
        ...(context.signal ? { signal: context.signal } : {})
      })
    } catch (error) {
      if (context.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
      throw businessError('LOADER_INSTALL_FAILED', {
        message: 'Fabric 加载器元数据获取失败。',
        context: { reason: error instanceof Error ? error.name : 'unknown' }
      })
    }
    let version
    try {
      await executeInstallManifest(resolved.plan, runtime, {
        ...(context.signal ? { signal: context.signal } : {})
      })
      version = await installResolvedLibraries(runtime, context, resolved.version)
    } catch (error) {
      throw installError(error, context)
    }
    context.log?.('loader.fabric.ready', {
      versionId: version.id,
      loaderVersion: context.loaderVersion
    })
    return {
      versionId: version.id,
      fileCount: runtime.stats.fileCount + 1,
      sources: runtime.stats.sources
    }
  }
}
