import { MinecraftFolder } from '@xmcl/core'
import {
  createModernForgeInstallWorkflow,
  executeInstallWorkflow,
  resolveForgeArtifactVersion,
  resolveForgeInstallerFile
} from '@xmcl/installer'
import { businessError, unwrapBusinessError, type BusinessError } from '../../shared/errors'
import { installResolvedLibraries } from './common'
import { createLoaderRuntime } from './runtime'
import type { LoaderAdapter, LoaderAdapterInstallResult, LoaderInstallContext } from './types'

function requireInstallerJava(context: LoaderInstallContext): string {
  const java = context.installerJavaPath?.trim()
  if (!java) {
    throw businessError('LOADER_INSTALL_FAILED', {
      message: 'Forge 安装需要安装处理器 Java，但当前上下文未提供 Java 路径。',
      context: { reason: 'installer-java-missing' }
    })
  }
  return java
}

function installError(
  error: unknown,
  context: LoaderInstallContext,
  reason: string
): BusinessError {
  if (context.signal?.aborted) return businessError('DOWNLOAD_CANCELLED')
  const carried = unwrapBusinessError(error)
  if (carried) return carried
  if (error instanceof Error && error.name === 'AbortError') {
    return businessError('DOWNLOAD_CANCELLED')
  }
  return businessError('LOADER_INSTALL_FAILED', {
    message: 'Forge 加载器安装失败，安装未完成。',
    context: { reason }
  })
}

export class ForgeLoaderAdapter implements LoaderAdapter {
  readonly type = 'forge' as const

  async install(context: LoaderInstallContext): Promise<LoaderAdapterInstallResult> {
    const java = requireInstallerJava(context)
    const runtime = createLoaderRuntime(context)
    const minecraft = MinecraftFolder.from(context.gameRoot)
    const artifactVersion = resolveForgeArtifactVersion(
      context.minecraftVersion,
      context.loaderVersion
    )
    const installer = resolveForgeInstallerFile(artifactVersion, undefined, minecraft, {}).file

    // The runtime fetches the official .sha1 before downloading, so the
    // installer and any cached copy stay bound to upstream content.
    await runtime.download([installer])

    let versionId: string
    try {
      const workflow = createModernForgeInstallWorkflow({
        id: `forge-${artifactVersion}`,
        minecraft,
        minecraftVersion: context.minecraftVersion,
        installer,
        artifactVersion,
        java,
        installOptions: {},
        side: 'client'
      })
      const result = await executeInstallWorkflow(workflow, runtime, {
        ...(context.signal ? { signal: context.signal } : {})
      })
      versionId = result.version
    } catch (error) {
      throw installError(error, context, 'forge-install')
    }

    const version = await installResolvedLibraries(runtime, context, versionId)
    context.log?.('loader.forge.ready', {
      versionId: version.id,
      loaderVersion: context.loaderVersion,
      artifactVersion
    })
    return {
      versionId: version.id,
      fileCount: runtime.stats.fileCount + 1,
      sources: runtime.stats.sources
    }
  }
}
