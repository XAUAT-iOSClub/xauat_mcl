import { MinecraftFolder, Version, type ResolvedVersion } from '@xmcl/core'
import { resolveLibraryInstallFiles } from '@xmcl/installer'
import { businessError } from '../../shared/errors'
import { toXmclPlatform } from '../game/vanilla'
import type { LoaderRuntime } from './runtime'
import type { LoaderInstallContext } from './types'

export async function installResolvedLibraries(
  runtime: LoaderRuntime,
  context: LoaderInstallContext,
  versionId: string
): Promise<ResolvedVersion> {
  let version: ResolvedVersion
  try {
    version = await Version.parse(context.gameRoot, versionId, toXmclPlatform(context.platform))
  } catch {
    throw businessError('LOADER_INSTALL_FAILED', {
      message: '加载器安装结果无法解析，安装未完成。',
      context: { reason: 'version-parse', versionId }
    })
  }
  if (!version.mainClass || version.libraries.length === 0) {
    throw businessError('LOADER_INSTALL_FAILED', {
      message: '加载器安装结果缺少主类或运行库，安装未完成。',
      context: { versionId }
    })
  }
  const files = resolveLibraryInstallFiles(
    version.libraries,
    MinecraftFolder.from(context.gameRoot),
    { timestamp: Date.now() }
  )
  await runtime.download(files)
  return version
}
