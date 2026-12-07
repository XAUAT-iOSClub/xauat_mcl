import type { LoaderType } from '../../shared/dto'

interface MinecraftNumber {
  major: number
  minor?: number
  patch?: number
}

export function parseMinecraftVersion(version: string): MinecraftNumber | undefined {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(version.trim())
  if (!match) return undefined
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    ...(match[3] !== undefined ? { patch: Number(match[3]) } : {})
  }
}

/**
 * Fallback rules for official version metadata that omits `javaVersion`.
 * Verified against Mojang version manifests: 1.12-1.16.5 need Java 8, 1.17
 * needs 16, 1.18-1.20.4 need 17, 1.20.5-1.20.6 need 21 and the 1.21 series
 * needs 21. The new year-based versioning is only mapped where evidence
 * exists: the 26.2 baseline uses Java 25. Unknown versions (for example 1.22
 * or 1.99) return undefined and callers must fail with an explicit error
 * instead of guessing a Java major.
 */
export function javaMajorForMinecraft(minecraftVersion: string): number | undefined {
  const parsed = parseMinecraftVersion(minecraftVersion)
  if (!parsed) return undefined
  if (parsed.major === 1) {
    if (parsed.minor === undefined) return undefined
    if (parsed.minor <= 16) return 8
    if (parsed.minor === 17) return 16
    if (parsed.minor < 20) return 17
    if (parsed.minor === 20) {
      if (parsed.patch === undefined) return 17
      if (parsed.patch <= 4) return 17
      if (parsed.patch <= 6) return 21
      return undefined
    }
    if (parsed.minor === 21) return 21
    return undefined
  }
  if (parsed.major === 26 && parsed.minor === 2) return 25
  return undefined
}

/**
 * Java needed by loader installer processors. Legacy Forge installers run on
 * Java 8 regardless of the runtime Java; modern Forge/NeoForge processors use
 * the same Java generation as the game. Fabric/Quilt/LiteLoader have no
 * processor stage, so they must not trigger installer Java resolution.
 */
export function installerJavaMajorFor(
  loader: LoaderType,
  minecraftVersion: string,
  runtimeJavaMajor?: number
): number | undefined {
  if (loader === 'fabric' || loader === 'quilt' || loader === 'liteloader') return undefined
  const parsed = parseMinecraftVersion(minecraftVersion)
  // Legacy Forge processors require Java 8 even when the game runtime is newer.
  if (loader === 'forge' && parsed?.major === 1 && (parsed.minor ?? 0) <= 16) return 8
  return runtimeJavaMajor ?? javaMajorForMinecraft(minecraftVersion)
}

export function resolveRuntimeJavaMajor(
  minecraftVersion: string,
  metadataMajor: number | undefined,
  recordedMajor?: number
): number | undefined {
  return metadataMajor ?? recordedMajor ?? javaMajorForMinecraft(minecraftVersion)
}
