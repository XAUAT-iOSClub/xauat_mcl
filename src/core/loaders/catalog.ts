import { getForgeVersionList } from '@xmcl/installer'
import type { LoaderType, LoaderVersionInfo } from '../../shared/dto'
import { businessError, isBusinessError } from '../../shared/errors'
import { isSafePathSegment } from '../../shared/paths'
import { fetchJson, fetchWithinDeadline } from '../game/vanilla'
import { LITELOADER_VERSIONS_URL } from './liteloader'

export const LOADER_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/
const GAME_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,40}$/
const DEFAULT_METADATA_TIMEOUT_MS = 30_000
const FABRIC_META_VERSIONS_BASE = 'https://meta.fabricmc.net/v2/versions'
const QUILT_META_VERSIONS_BASE = 'https://meta.quiltmc.org/v3/versions'
const LITELOADER_ARTEFACT_KEY = 'com.mumfrey:liteloader'
const NEOFORGE_MAVEN_METADATA =
  'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml'
const NEOFORGE_LEGACY_METADATA =
  'https://maven.neoforged.net/releases/net/neoforged/forge/maven-metadata.xml'
const NEOFORGE_METADATA_MAX_BYTES = 4 * 1024 * 1024

export interface LoaderCatalogOptions {
  minecraftVersion: string
  mirrorBase?: string | null
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unsupported(loader: LoaderType, reason: string, minecraftVersion: string): never {
  throw businessError('LOADER_UNSUPPORTED', {
    message: '该游戏版本没有可用的加载器版本。',
    context: { loader, reason, minecraftVersion }
  })
}

function fetchFailure(loader: LoaderType, reason: string): never {
  throw businessError('DOWNLOAD_FAILED', {
    message: '获取加载器版本目录失败，请检查网络后重试。',
    stage: 'install',
    context: { loader, reason }
  })
}

async function withDeadline<T>(
  loader: LoaderType,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  action: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onAbort = (): void => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    return await action(controller.signal)
  } catch (error) {
    if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    if (timedOut) fetchFailure(loader, 'timeout')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

async function query<T>(
  loader: LoaderType,
  label: string,
  options: LoaderCatalogOptions,
  action: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  try {
    return await withDeadline(
      loader,
      options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS,
      options.signal,
      action
    )
  } catch (error) {
    if (isBusinessError(error)) throw error
    fetchFailure(loader, `${label}-${error instanceof Error ? error.name : 'unknown'}`)
  }
}

function fetchOptions(
  fetchImpl: typeof fetch | undefined,
  signal: AbortSignal
): { fetch?: typeof fetch; signal: AbortSignal } {
  return {
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    signal
  }
}

// NeoForge maven metadata is parsed as text; cap the stream so an oversized
// response aborts before the full body is buffered.
function capResponseBytes(fetchImpl: typeof fetch, maxBytes: number): typeof fetch {
  return (async (input, init) => {
    const response = await fetchImpl(input, init)
    if (!response.ok || !response.body) return response
    const reader = response.body.getReader()
    let received = 0
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            controller.close()
            return
          }
          received += value.byteLength
          if (received > maxBytes) {
            const error = new Error('loader metadata exceeds the size limit')
            error.name = 'metadata-too-large'
            controller.error(error)
            await reader.cancel().catch(() => undefined)
            return
          }
          controller.enqueue(value)
        } catch (error) {
          controller.error(error)
        }
      },
      cancel(reason) {
        return reader.cancel(reason)
      }
    })
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers
    })
  }) as typeof fetch
}

function dedupe(
  entries: Iterable<{ version: string; stable: boolean }>,
  minecraftVersion: string
): LoaderVersionInfo[] {
  const versions = new Map<string, LoaderVersionInfo>()
  for (const entry of entries) {
    if (!LOADER_VERSION_PATTERN.test(entry.version) || !isSafePathSegment(entry.version)) continue
    const existing = versions.get(entry.version)
    if (existing && (existing.stable || !entry.stable)) continue
    versions.set(entry.version, {
      version: entry.version,
      gameVersion: minecraftVersion,
      stable: entry.stable
    })
  }
  return [...versions.values()]
}

async function metaLoaderVersions(
  loader: 'fabric' | 'quilt',
  baseUrl: string,
  options: LoaderCatalogOptions
): Promise<LoaderVersionInfo[]> {
  const { minecraftVersion, fetchImpl } = options
  const mirrorBase = options.mirrorBase ?? null
  const timeoutMs = options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS
  const rawGames = await query(loader, 'games', options, (signal) =>
    fetchJson(`${baseUrl}/game`, {
      mirrorBase,
      fetchImpl: fetchImpl ?? fetch,
      timeoutMs,
      signal
    })
  )
  if (!Array.isArray(rawGames)) {
    fetchFailure(loader, 'games-metadata-shape')
  }
  const supported = rawGames.some((entry) =>
    typeof entry === 'string'
      ? entry === minecraftVersion
      : isRecord(entry) && entry.version === minecraftVersion
  )
  if (!supported) {
    unsupported(loader, 'minecraft-unsupported', minecraftVersion)
  }
  const rawArtifacts = await query(loader, 'versions', options, (signal) =>
    fetchJson(`${baseUrl}/loader/${encodeURIComponent(minecraftVersion)}`, {
      mirrorBase,
      fetchImpl: fetchImpl ?? fetch,
      timeoutMs,
      signal
    })
  )
  if (!Array.isArray(rawArtifacts)) {
    fetchFailure(loader, 'versions-metadata-shape')
  }
  const versions = dedupe(
    rawArtifacts.map((artifact) => ({
      version:
        isRecord(artifact) &&
        isRecord(artifact.loader) &&
        typeof artifact.loader.version === 'string'
          ? artifact.loader.version
          : '',
      stable: isRecord(artifact) && isRecord(artifact.loader) && Boolean(artifact.loader.stable)
    })),
    minecraftVersion
  )
  if (versions.length === 0) unsupported(loader, 'no-loader-version', minecraftVersion)
  return versions
}

async function fabricVersions(options: LoaderCatalogOptions): Promise<LoaderVersionInfo[]> {
  return metaLoaderVersions('fabric', FABRIC_META_VERSIONS_BASE, options)
}

async function quiltVersions(options: LoaderCatalogOptions): Promise<LoaderVersionInfo[]> {
  return metaLoaderVersions('quilt', QUILT_META_VERSIONS_BASE, options)
}

async function liteloaderVersions(options: LoaderCatalogOptions): Promise<LoaderVersionInfo[]> {
  const { minecraftVersion, fetchImpl } = options
  const document = await query('liteloader', 'versions', options, (signal) =>
    fetchJson(LITELOADER_VERSIONS_URL, {
      mirrorBase: null,
      fetchImpl: fetchImpl ?? fetch,
      timeoutMs: options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS,
      signal
    })
  )
  if (!isRecord(document) || !isRecord(document.versions)) {
    fetchFailure('liteloader', 'metadata-shape')
  }
  const game = document.versions[minecraftVersion]
  if (!isRecord(game) || !isRecord(game.artefacts)) {
    unsupported('liteloader', 'minecraft-unsupported', minecraftVersion)
  }
  const artefact = game.artefacts[LITELOADER_ARTEFACT_KEY]
  const latest = isRecord(artefact) && isRecord(artefact.latest) ? artefact.latest : undefined
  const version = latest?.version
  if (
    typeof version !== 'string' ||
    !LOADER_VERSION_PATTERN.test(version) ||
    !isSafePathSegment(version)
  ) {
    fetchFailure('liteloader', 'metadata-invalid')
  }
  return [{ version, gameVersion: minecraftVersion, stable: true }]
}

function isNumericToken(value: string): boolean {
  return /^\d+$/.test(value)
}

function compareNumericToken(a: string, b: string): number {
  const left = a.replace(/^0+(?=\d)/, '')
  const right = b.replace(/^0+(?=\d)/, '')
  if (left.length !== right.length) return left.length < right.length ? -1 : 1
  return left < right ? -1 : left > right ? 1 : 0
}

/**
 * Loader versions are not strict semver: Fabric/Quilt use dots and dashes,
 * NeoForge uses numeric builds, and prereleases use text tokens. Compare
 * token-by-token without parseInt so non-numeric tokens never yield NaN, and
 * order a release above its prerelease suffix. Returned order is newest-first.
 */
export function compareLoaderVersions(a: string, b: string): number {
  const left = a.split(/[._+-]/).filter(Boolean)
  const right = b.split(/[._+-]/).filter(Boolean)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const l = left[index]
    const r = right[index]
    if (l === undefined) {
      // A release with no extra tokens is newer than a text prerelease suffix,
      // but older than an additional numeric version component.
      return r !== undefined && isNumericToken(r) ? 1 : -1
    }
    if (r === undefined) {
      return isNumericToken(l) ? -1 : 1
    }
    if (isNumericToken(l) && isNumericToken(r)) {
      const diff = compareNumericToken(l, r)
      if (diff !== 0) return -diff
    } else if (isNumericToken(l) !== isNumericToken(r)) {
      return isNumericToken(l) ? -1 : 1
    } else {
      const diff = l.localeCompare(r)
      if (diff !== 0) return -diff
    }
  }
  return b.localeCompare(a)
}

function sortVersions(versions: LoaderVersionInfo[]): LoaderVersionInfo[] {
  return versions.sort(
    (a, b) => compareLoaderVersions(a.version, b.version) || Number(b.stable) - Number(a.stable)
  )
}

async function forgeVersions(options: LoaderCatalogOptions): Promise<LoaderVersionInfo[]> {
  const { minecraftVersion, fetchImpl } = options
  const list = await query('forge', 'versions', options, (signal) =>
    getForgeVersionList({
      minecraft: minecraftVersion,
      ...fetchOptions(fetchImpl, signal)
    })
  )
  if (!isRecord(list) || !Array.isArray(list.versions)) {
    fetchFailure('forge', 'metadata-shape')
  }
  const versions = dedupe(
    (list.versions as unknown[]).map((entry) => ({
      version: isRecord(entry) && typeof entry.version === 'string' ? entry.version : '',
      stable: isRecord(entry) && entry.type !== 'buggy' && entry.type !== 'latest'
    })),
    minecraftVersion
  )
  if (versions.length === 0) unsupported('forge', 'no-loader-version', minecraftVersion)
  return sortVersions(versions)
}

function neoForgeSelection(minecraftVersion: string): { url: string; prefix: string } | undefined {
  if (minecraftVersion === '1.20.1') {
    return { url: NEOFORGE_LEGACY_METADATA, prefix: '1.20.1-' }
  }
  const match = /^(?:1\.(\d+)(?:\.(\d+))?|(\d{2})\.(\d+))$/.exec(minecraftVersion)
  if (!match) return undefined
  const minor = match[1] ?? match[3]
  const patch = match[2] ?? match[4] ?? '0'
  return { url: NEOFORGE_MAVEN_METADATA, prefix: `${minor}.${patch}.` }
}

async function neoForgeVersions(options: LoaderCatalogOptions): Promise<LoaderVersionInfo[]> {
  const { minecraftVersion, fetchImpl } = options
  const selection = neoForgeSelection(minecraftVersion)
  if (!selection) unsupported('neoforge', 'minecraft-unsupported', minecraftVersion)
  const xml = await query('neoforge', 'versions', options, async (signal) => {
    const response = await fetchWithinDeadline(
      capResponseBytes(fetchImpl ?? fetch, NEOFORGE_METADATA_MAX_BYTES),
      selection.url,
      options.timeoutMs ?? DEFAULT_METADATA_TIMEOUT_MS,
      signal,
      NEOFORGE_METADATA_MAX_BYTES
    )
    if (!response.ok) throw new Error(`http-${response.status}`)
    return response.text
  })
  const versions = dedupe(
    [...xml.matchAll(/<version>([^<]+)<\/version>/g)]
      .map((match) => match[1].trim())
      .filter((version) => version.startsWith(selection.prefix))
      .map((version) => ({
        version,
        stable: !/(?:alpha|beta|snapshot|pre)/i.test(version)
      })),
    minecraftVersion
  )
  if (versions.length === 0) unsupported('neoforge', 'no-loader-version', minecraftVersion)
  return sortVersions(versions)
}

/**
 * Queries official loader metadata for one game version. The returned entries
 * are only combinations whose adapters and installers are registered here.
 */
export async function listLoaderVersions(
  loader: LoaderType,
  options: LoaderCatalogOptions
): Promise<LoaderVersionInfo[]> {
  if (
    !GAME_VERSION_PATTERN.test(options.minecraftVersion) ||
    !isSafePathSegment(options.minecraftVersion)
  ) {
    throw businessError('INVALID_INPUT', { context: { field: 'minecraftVersion' } })
  }
  switch (loader) {
    case 'fabric':
      return fabricVersions(options)
    case 'quilt':
      return quiltVersions(options)
    case 'liteloader':
      return liteloaderVersions(options)
    case 'forge':
      return forgeVersions(options)
    case 'neoforge':
      return neoForgeVersions(options)
    default:
      throw businessError('INVALID_INPUT', { context: { field: 'loader' } })
  }
}
