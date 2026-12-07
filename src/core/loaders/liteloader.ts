import { join } from 'node:path'
import type { InstallFile } from '@xmcl/installer'
import { businessError } from '../../shared/errors'
import { writeJsonAtomic } from '../fs/atomic'
import { fetchJson, fetchSha1Sidecar } from '../game/vanilla'
import { installResolvedLibraries } from './common'
import { createLoaderRuntime } from './runtime'
import type { LoaderAdapter, LoaderAdapterInstallResult, LoaderInstallContext } from './types'

export const LITELOADER_VERSIONS_URL = 'https://dl.liteloader.com/versions/versions.json'

const LITELOADER_GROUP = 'com.mumfrey'
const LITELOADER_ARTIFACT = 'liteloader'
const LITELOADER_ARTEFACT_KEY = `${LITELOADER_GROUP}:${LITELOADER_ARTIFACT}`
const LITELOADER_REPO_FALLBACK = 'https://repo.mumfrey.com/content/repositories/liteloader/'
const LAUNCHWRAPPER_MAIN_CLASS = 'net.minecraft.launchwrapper.Launch'
const LAUNCHWRAPPER_LIBRARY_PREFIX = 'net.minecraft:launchwrapper:'
const MOJANG_MAVEN_BASE = 'https://libraries.minecraft.net/'
const MAVEN_CENTRAL_BASE = 'https://repo1.maven.org/maven2/'
const METADATA_TIMEOUT_MS = 30_000
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/
const FILE_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._-]*\.jar$/
const TWEAK_CLASS_PATTERN = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/

interface MavenCoordinate {
  name: string
  group: string
  artifact: string
  version: string
  relativePath: string
}

interface LiteLoaderLatest {
  tweakClass: string
  version: string
  file: string
  repository: string
  libraries: MavenCoordinate[]
}

interface ResolvedArtifact {
  name: string
  relativePath: string
  urls: string[]
  url: string
  sha1: string
}

interface LiteLoaderProfileLibrary {
  name: string
  downloads: {
    artifact: {
      path: string
      url: string
      sha1: string
    }
  }
}

interface LiteLoaderProfile {
  id: string
  inheritsFrom: string
  type: 'release'
  mainClass: string
  arguments: { game: string[] }
  libraries: LiteLoaderProfileLibrary[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function metadataError(
  reason: string,
  message: string,
  context: Record<string, unknown> = {}
): never {
  throw businessError('LOADER_INSTALL_FAILED', {
    message,
    context: { reason, ...context }
  })
}

function parseMavenCoordinate(name: string): MavenCoordinate | undefined {
  const match = /^([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+):([A-Za-z0-9_.+-]+)$/.exec(name)
  if (!match) return undefined
  const group = match[1]
  const artifact = match[2]
  const version = match[3]
  return {
    name,
    group,
    artifact,
    version,
    relativePath: `${group.replace(/\./g, '/')}/${artifact}/${version}/${artifact}-${version}.jar`
  }
}

function repositoryBase(raw: string | undefined): string {
  if (!raw) return LITELOADER_REPO_FALLBACK
  try {
    const url = new URL(raw)
    if (url.protocol === 'http:') url.protocol = 'https:'
    if (url.protocol !== 'https:') return LITELOADER_REPO_FALLBACK
    return url.toString().endsWith('/') ? url.toString() : `${url.toString()}/`
  } catch {
    return LITELOADER_REPO_FALLBACK
  }
}

function artifactCandidates(relativePath: string, bases: string[]): string[] {
  const urls = bases.map((base) => new URL(relativePath, base).toString())
  return [...new Set(urls)]
}

function selectLatestMetadata(document: unknown, minecraftVersion: string): LiteLoaderLatest {
  if (!isRecord(document) || !isRecord(document.versions)) {
    metadataError('metadata-shape', 'LiteLoader 加载器元数据格式无效，已停止安装。')
  }
  const game = document.versions[minecraftVersion]
  if (!isRecord(game) || !isRecord(game.artefacts)) {
    metadataError('metadata-missing', '该 Minecraft 版本没有可用的 LiteLoader 正式版本。', {
      minecraftVersion
    })
  }
  const artefact = game.artefacts[LITELOADER_ARTEFACT_KEY]
  if (!isRecord(artefact) || !isRecord(artefact.latest)) {
    metadataError('metadata-missing', '该 Minecraft 版本没有可用的 LiteLoader 正式版本。', {
      minecraftVersion
    })
  }
  const latest = artefact.latest
  if (
    typeof latest.tweakClass !== 'string' ||
    !TWEAK_CLASS_PATTERN.test(latest.tweakClass) ||
    typeof latest.version !== 'string' ||
    !VERSION_PATTERN.test(latest.version) ||
    typeof latest.file !== 'string' ||
    !FILE_PATTERN.test(latest.file) ||
    !Array.isArray(latest.libraries)
  ) {
    metadataError('metadata-invalid', 'LiteLoader 加载器元数据不完整，已停止安装。', {
      minecraftVersion
    })
  }
  const libraries: MavenCoordinate[] = []
  for (const item of latest.libraries) {
    if (!isRecord(item) || typeof item.name !== 'string') {
      metadataError('metadata-invalid', 'LiteLoader 加载器元数据不完整，已停止安装。', {
        minecraftVersion
      })
    }
    const coordinate = parseMavenCoordinate(item.name)
    if (!coordinate) {
      metadataError('metadata-invalid', 'LiteLoader 加载器依赖坐标无效，已停止安装。', {
        minecraftVersion
      })
    }
    libraries.push(coordinate)
  }
  return {
    tweakClass: latest.tweakClass,
    version: latest.version,
    file: latest.file,
    repository: repositoryBase(
      isRecord(game.repo) && typeof game.repo.url === 'string' ? game.repo.url : undefined
    ),
    libraries
  }
}

async function resolveArtifact(
  name: string,
  relativePath: string,
  candidates: string[],
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal: AbortSignal | undefined
): Promise<ResolvedArtifact> {
  for (const url of candidates) {
    if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    try {
      const sha1 = await fetchSha1Sidecar(`${url}.sha1`, fetchImpl, timeoutMs, signal)
      return { name, relativePath, urls: candidates, url, sha1 }
    } catch {
      if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    }
  }
  return metadataError(
    'checksum-unavailable',
    '无法获取 LiteLoader 物料的上游校验值，已停止安装。',
    {
      artifact: name
    }
  )
}

function buildProfile(
  versionId: string,
  minecraftVersion: string,
  latest: LiteLoaderLatest,
  loaderArtifact: ResolvedArtifact,
  libraryArtifacts: ResolvedArtifact[]
): LiteLoaderProfile {
  const artifact = (
    resolved: ResolvedArtifact
  ): LiteLoaderProfileLibrary['downloads']['artifact'] => ({
    path: resolved.relativePath,
    url: resolved.url,
    sha1: resolved.sha1
  })
  return {
    id: versionId,
    inheritsFrom: minecraftVersion,
    type: 'release',
    mainClass: LAUNCHWRAPPER_MAIN_CLASS,
    // arguments.game appends to the inherited vanilla game arguments; a
    // minecraftArguments string would replace them in @xmcl/core.
    arguments: { game: ['--tweakClass', latest.tweakClass] },
    libraries: [
      {
        name: `${LITELOADER_ARTEFACT_KEY}:${latest.version}`,
        downloads: { artifact: artifact(loaderArtifact) }
      },
      ...libraryArtifacts.map((library) => ({
        name: library.name,
        downloads: { artifact: artifact(library) }
      }))
    ]
  }
}

export class LiteLoaderAdapter implements LoaderAdapter {
  readonly type = 'liteloader' as const

  async install(context: LoaderInstallContext): Promise<LoaderAdapterInstallResult> {
    if (!VERSION_PATTERN.test(context.minecraftVersion)) {
      throw businessError('INVALID_INPUT', { context: { field: 'minecraftVersion' } })
    }
    const runtime = createLoaderRuntime(context)
    const fetchImpl = context.fetchImpl ?? fetch
    const timeoutMs = context.downloadTimeoutMs ?? METADATA_TIMEOUT_MS

    let document: unknown
    try {
      document = await fetchJson(LITELOADER_VERSIONS_URL, {
        mirrorBase: null,
        fetchImpl,
        timeoutMs,
        ...(context.signal ? { signal: context.signal } : {})
      })
    } catch {
      if (context.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
      throw businessError('LOADER_INSTALL_FAILED', {
        message: 'LiteLoader 加载器元数据获取失败。',
        context: { reason: 'metadata-fetch', minecraftVersion: context.minecraftVersion }
      })
    }

    const latest = selectLatestMetadata(document, context.minecraftVersion)
    if (latest.version !== context.loaderVersion) {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: '请求的 LiteLoader 版本不是该游戏版本的官方 latest。',
        context: {
          reason: 'version-mismatch',
          requested: context.loaderVersion,
          latest: latest.version,
          minecraftVersion: context.minecraftVersion
        }
      })
    }

    const loaderRelativePath = `${LITELOADER_GROUP.replace(/\./g, '/')}/${LITELOADER_ARTIFACT}/${latest.version}/${latest.file}`
    const loaderArtifact = await resolveArtifact(
      `${LITELOADER_ARTEFACT_KEY}:${latest.version}`,
      loaderRelativePath,
      artifactCandidates(loaderRelativePath, [latest.repository, LITELOADER_REPO_FALLBACK]),
      fetchImpl,
      timeoutMs,
      context.signal
    )
    const libraryArtifacts: ResolvedArtifact[] = []
    for (const coordinate of latest.libraries) {
      libraryArtifacts.push(
        await resolveArtifact(
          coordinate.name,
          coordinate.relativePath,
          artifactCandidates(coordinate.relativePath, [MOJANG_MAVEN_BASE, MAVEN_CENTRAL_BASE]),
          fetchImpl,
          timeoutMs,
          context.signal
        )
      )
    }

    const files: InstallFile[] = [loaderArtifact, ...libraryArtifacts].map((artifact) => ({
      path: join(context.gameRoot, 'libraries', ...artifact.relativePath.split('/')),
      urls: artifact.urls,
      checksum: { algorithm: 'sha1', value: artifact.sha1 }
    }))
    await runtime.download(files)

    const versionId = `liteloader-${latest.version}-${context.minecraftVersion}`
    await writeJsonAtomic(
      join(context.gameRoot, 'versions', versionId, `${versionId}.json`),
      buildProfile(versionId, context.minecraftVersion, latest, loaderArtifact, libraryArtifacts)
    )

    const version = await installResolvedLibraries(runtime, context, versionId)
    if (
      !version.libraries.some((library) => library.name.startsWith(LAUNCHWRAPPER_LIBRARY_PREFIX))
    ) {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: 'LiteLoader 安装结果缺少 launchwrapper，无法进入旧式启动路径。',
        context: { reason: 'launchwrapper-missing', versionId }
      })
    }
    context.log?.('loader.liteloader.ready', {
      versionId: version.id,
      loaderVersion: latest.version,
      minecraftVersion: context.minecraftVersion
    })
    return {
      versionId: version.id,
      fileCount: runtime.stats.fileCount + 1,
      sources: runtime.stats.sources
    }
  }
}
