import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { UpdateArtifact, UpdateCheckResult } from '../../shared/dto'
import { businessError } from '../../shared/errors'
import { downloadFiles } from '../download/downloader'

export type UpdateProvider = () => Promise<unknown>

export function createHttpUpdateProvider(options: {
  baseUrl: string
  appId: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): UpdateProvider {
  const base = options.baseUrl.replace(/\/+$/, '')
  const url = `${base}/api/app/${encodeURIComponent(options.appId)}/latest`
  return async () => {
    const fetchImpl = options.fetchImpl ?? fetch
    const controller = new AbortController()
    const timeoutMs = options.timeoutMs ?? 10_000
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const response = await fetchImpl(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: { accept: 'application/json' }
      })
      if (!response.ok) {
        throw businessError('UPDATE_UNAVAILABLE', { context: { status: response.status } })
      }
      return await response.json()
    } catch (error) {
      if (controller.signal.aborted) {
        throw businessError('UPDATE_UNAVAILABLE', { context: { reason: 'timeout', timeoutMs } })
      }
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
}

export interface UpdateClientOptions {
  enabled: boolean
  provider?: UpdateProvider | null
  appId?: string | null
  channel: string
  currentVersion: string
  platform: string
  arch: string
  packaged: boolean
  fetchImpl?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
}

export interface UpdateDownloadOptions {
  directory: string
  signal?: AbortSignal
  fetchImpl?: typeof fetch
}

interface NormalizedManifest {
  version: string
  notes?: string
  artifacts: UpdateArtifact[]
}

const FORMATS: readonly UpdateArtifact['format'][] = [
  'nsis',
  'dmg',
  'zip',
  'appimage',
  'exe',
  'unknown'
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizePlatform(value: string): string {
  const normalized = value.trim().toLowerCase()
  if (normalized === 'windows' || normalized === 'win32' || normalized === 'win') return 'win32'
  if (
    normalized === 'macos' ||
    normalized === 'mac' ||
    normalized === 'osx' ||
    normalized === 'darwin'
  )
    return 'darwin'
  return normalized
}

function normalizeArch(value: string): string {
  const normalized = value.trim().toLowerCase()
  if (normalized === 'x86_64' || normalized === 'amd64' || normalized === 'x64') return 'x64'
  if (normalized === 'aarch64' || normalized === 'arm64') return 'arm64'
  return normalized
}

function parseArtifact(value: unknown, manifestVersion: string): UpdateArtifact | undefined {
  if (!isRecord(value)) return undefined
  if (
    typeof value.url !== 'string' ||
    typeof value.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(value.sha256)
  )
    return undefined
  let url: URL
  try {
    url = new URL(value.url)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  if (typeof value.platform !== 'string' || typeof value.arch !== 'string') return undefined
  const format =
    typeof value.format === 'string' && FORMATS.includes(value.format as UpdateArtifact['format'])
      ? (value.format as UpdateArtifact['format'])
      : 'unknown'
  const artifact: UpdateArtifact = {
    version:
      typeof value.version === 'string' && value.version.length > 0 && value.version.length <= 64
        ? value.version
        : manifestVersion,
    platform: normalizePlatform(value.platform),
    arch: normalizeArch(value.arch),
    format,
    sha256: value.sha256.toLowerCase(),
    url: url.toString()
  }
  if (typeof value.notes === 'string' && value.notes.length <= 4000) artifact.notes = value.notes
  if (
    typeof value.sizeBytes === 'number' &&
    Number.isInteger(value.sizeBytes) &&
    value.sizeBytes >= 0
  ) {
    artifact.sizeBytes = value.sizeBytes
  }
  return artifact
}

function parseManifest(raw: unknown): NormalizedManifest | undefined {
  if (!isRecord(raw)) return undefined
  const source = isRecord(raw.data) ? raw.data : raw
  if (
    typeof source.version !== 'string' ||
    source.version.length === 0 ||
    source.version.length > 64
  )
    return undefined
  if (
    !Array.isArray(source.artifacts) ||
    source.artifacts.length === 0 ||
    source.artifacts.length > 32
  )
    return undefined
  const artifacts: UpdateArtifact[] = []
  const seen = new Set<string>()
  for (const item of source.artifacts) {
    const artifact = parseArtifact(item, source.version)
    if (!artifact) return undefined
    if (artifact.version !== source.version) continue
    const key = `${artifact.platform}:${artifact.arch}`
    if (seen.has(key)) continue
    seen.add(key)
    artifacts.push(artifact)
  }
  if (artifacts.length === 0) return undefined
  return {
    version: source.version,
    ...(typeof source.notes === 'string' && source.notes.length <= 4000
      ? { notes: source.notes }
      : {}),
    artifacts
  }
}

function versionParts(version: string): number[] {
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?/.exec(version.trim().replace(/^v/i, ''))
  if (!match) return []
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0), Number(match[4] ?? 0)]
}

export function compareVersions(a: string, b: string): number {
  const left = versionParts(a)
  const right = versionParts(b)
  if (left.length === 0 || right.length === 0) {
    if (left.length === 0 && right.length === 0) return a.localeCompare(b)
    return left.length === 0 ? -1 : 1
  }
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0)
    if (diff !== 0) return diff > 0 ? 1 : -1
  }
  return 0
}

export class UpdateClient {
  constructor(private readonly options: UpdateClientOptions) {}

  async check(): Promise<UpdateCheckResult> {
    const { enabled, packaged, provider, appId } = this.options
    if (!enabled || !packaged) {
      return {
        status: 'disabled',
        currentVersion: this.options.currentVersion,
        reason: packaged ? 'not-configured' : 'development-build'
      }
    }
    if (!provider || !appId) {
      return {
        status: 'disabled',
        currentVersion: this.options.currentVersion,
        reason: 'not-configured'
      }
    }
    let raw: unknown
    try {
      raw = await provider()
    } catch (error) {
      return {
        status: 'unavailable',
        currentVersion: this.options.currentVersion,
        reason: error instanceof Error ? error.name : 'provider-error'
      }
    }
    const manifest = parseManifest(raw)
    if (!manifest) {
      return {
        status: 'unavailable',
        currentVersion: this.options.currentVersion,
        reason: 'invalid-response'
      }
    }
    if (compareVersions(manifest.version, this.options.currentVersion) <= 0) {
      return { status: 'up-to-date', currentVersion: this.options.currentVersion }
    }
    const platform = normalizePlatform(this.options.platform)
    const arch = normalizeArch(this.options.arch)
    const artifact = manifest.artifacts.find(
      (item) => item.platform === platform && item.arch === arch
    )
    if (!artifact) {
      return {
        status: 'unavailable',
        currentVersion: this.options.currentVersion,
        reason: 'no-matching-artifact'
      }
    }
    return {
      status: 'available',
      currentVersion: this.options.currentVersion,
      artifact: { ...artifact, ...(manifest.notes ? { notes: manifest.notes } : {}) }
    }
  }

  async download(
    artifact: UpdateArtifact,
    options: UpdateDownloadOptions
  ): Promise<{ path: string; bytes: number }> {
    if (!artifact || typeof artifact.url !== 'string' || !/^[0-9a-f]{64}$/i.test(artifact.sha256)) {
      throw businessError('INVALID_INPUT', { context: { field: 'artifact' } })
    }
    await mkdir(options.directory, { recursive: true })
    const safe = `${artifact.version}-${artifact.platform}-${artifact.arch}`
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .slice(0, 120)
    const extension =
      artifact.format === 'dmg'
        ? 'dmg'
        : artifact.format === 'exe' || artifact.format === 'nsis'
          ? 'exe'
          : artifact.format === 'appimage'
            ? 'AppImage'
            : 'zip'
    const destination = join(options.directory, `update-${safe}.${extension}`)
    const outcomes = await downloadFiles(
      [
        {
          id: 'launcher-update',
          destination,
          sources: { official: [artifact.url], mirror: [] },
          expected: {
            sha256: artifact.sha256.toLowerCase(),
            ...(artifact.sizeBytes !== undefined ? { size: artifact.sizeBytes } : {})
          }
        }
      ],
      {
        strategy: 'official',
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(this.options.timeoutMs ? { timeoutMs: this.options.timeoutMs } : {})
      }
    )
    const outcome = outcomes[0]
    if (!outcome) throw businessError('UPDATE_UNAVAILABLE')
    return { path: destination, bytes: outcome.bytes }
  }
}
