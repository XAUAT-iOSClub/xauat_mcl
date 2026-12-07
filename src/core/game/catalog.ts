import type { GameVersionInfo } from '../../shared/dto'
import { businessError } from '../../shared/errors'
import { isSafePathSegment } from '../../shared/paths'
import { VERSION_MANIFEST_URL, fetchJson, validateManifest } from './vanilla'

const GAME_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,40}$/
const DEFAULT_METADATA_TIMEOUT_MS = 30_000

export interface GameCatalogOptions {
  mirrorBase: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
}

export function isGameVersionId(value: string): boolean {
  return GAME_VERSION_PATTERN.test(value) && isSafePathSegment(value)
}

/**
 * Lists installable game versions from the official manifest. Malformed entries
 * are skipped instead of failing the whole catalog; an empty result is treated
 * as a broken manifest rather than an empty game list.
 */
export async function listGameVersions(options: GameCatalogOptions): Promise<GameVersionInfo[]> {
  const raw = await fetchJson(VERSION_MANIFEST_URL, {
    mirrorBase: options.mirrorBase,
    fetchImpl: options.fetchImpl ?? fetch,
    timeoutMs: options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS,
    ...(options.signal ? { signal: options.signal } : {})
  })
  const manifest = validateManifest(raw)
  const versions: GameVersionInfo[] = []
  const seen = new Set<string>()
  for (const entry of manifest.versions ?? []) {
    if (
      !entry ||
      typeof entry.id !== 'string' ||
      !GAME_VERSION_PATTERN.test(entry.id) ||
      !isSafePathSegment(entry.id) ||
      typeof entry.type !== 'string' ||
      entry.type.length === 0 ||
      entry.type.length > 32 ||
      seen.has(entry.id)
    ) {
      continue
    }
    seen.add(entry.id)
    versions.push({ id: entry.id, type: entry.type })
  }
  if (versions.length === 0) {
    throw businessError('DOWNLOAD_FAILED', {
      message: '游戏版本清单中没有可用版本，请稍后重试。',
      stage: 'install',
      context: { reason: 'manifest-empty' }
    })
  }
  return versions
}
