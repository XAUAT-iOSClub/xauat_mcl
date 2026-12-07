export interface MirrorContext {
  versionId?: string
}

export function mirrorUrlFor(
  originalUrl: string,
  mirrorBase: string | null,
  context: MirrorContext = {}
): string | undefined {
  if (!mirrorBase) return undefined
  let url: URL
  try {
    url = new URL(originalUrl)
  } catch {
    return undefined
  }
  const base = mirrorBase.replace(/\/+$/, '')
  switch (url.hostname) {
    case 'launchermeta.mojang.com':
      if (
        url.pathname === '/mc/game/version_manifest.json' ||
        url.pathname === '/mc/game/version_manifest_v2.json'
      ) {
        return `${base}/mc/game/version_manifest_v2.json`
      }
      return undefined
    case 'piston-meta.mojang.com': {
      if (
        url.pathname === '/mc/game/version_manifest.json' ||
        url.pathname === '/mc/game/version_manifest_v2.json'
      ) {
        return `${base}/mc/game/version_manifest_v2.json`
      }
      const match = /^\/v1\/packages\/[0-9a-f]+\/([^/]+)\.json$/i.exec(url.pathname)
      const versionId = context.versionId ?? match?.[1]
      return versionId ? `${base}/version/${encodeURIComponent(versionId)}/json` : undefined
    }
    case 'launcher.mojang.com':
    case 'piston-data.mojang.com': {
      if (!context.versionId) return undefined
      if (url.pathname.endsWith('/client.jar'))
        return `${base}/version/${encodeURIComponent(context.versionId)}/client`
      if (url.pathname.endsWith('/server.jar'))
        return `${base}/version/${encodeURIComponent(context.versionId)}/server`
      return undefined
    }
    case 'libraries.minecraft.net':
    case 'maven.minecraftforge.net':
      return `${base}/libraries${url.pathname}`
    case 'resources.download.minecraft.net':
      return `${base}/assets${url.pathname}`
    case 'meta.fabricmc.net':
      return `${base}/fabric-meta${url.pathname}`
    default:
      return undefined
  }
}

export function candidatesFor(
  url: string,
  mirrorBase: string | null,
  context?: MirrorContext
): { official: string[]; mirror: string[] } {
  const mirror = mirrorUrlFor(url, mirrorBase, context)
  return {
    official: [url],
    mirror: mirror ? [mirror] : []
  }
}
