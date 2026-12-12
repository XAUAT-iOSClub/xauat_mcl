import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type { InstanceRecord } from '../../shared/dto'
import type {
  InstallPlan,
  InstallPlanFile,
  InstallPlanRequest,
  InstallPlanWarning,
  ResourceDependency,
  ResourceFileHash,
  ResourceKind,
  ResourceProviderId,
  ResourceVersionFile,
  ResourceVersionSummary
} from '../../shared/dto-capabilities'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import { isSafePathSegment } from '../../shared/paths'
import { resolveInside } from '../fs/paths'
import {
  MAX_DEPENDENCY_DEPTH,
  MAX_DEPENDENCY_NODES,
  PLANNED_PLAN_TTL_MS,
  type ResourceCatalogApi
} from './provider'

/** A single resource file install never deals with modpacks; those use the pack pipeline. */
export type InstallableResourceKind = Exclude<ResourceKind, 'modpack'>

const KIND_FOLDERS: Record<InstallableResourceKind, string> = {
  mod: 'mods',
  resourcepack: 'resourcepacks',
  shaderpack: 'shaderpacks'
}

const SHA1_PATTERN = /^[0-9a-f]{40}$/i
const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const SHA512_PATTERN = /^[0-9a-f]{128}$/i
// Control characters and characters Windows rejects in file names are replaced
// rather than carried into a target path.
// eslint-disable-next-line no-control-regex
const UNSAFE_FILE_NAME_CHARS = /[\u0000-\u001f\u007f<>:"/\\|?*]/g

export interface ResolveInstallPlanOptions {
  catalog: ResourceCatalogApi
  request: InstallPlanRequest
  instance: InstanceRecord
  now?: () => Date
  /**
   * Canonical `.minecraft` directory of the instance. When supplied, existing
   * target files are detected and reported as `replaces-file` warnings.
   */
  instanceMinecraftDir?: string
}

export interface VersionFileSelection {
  file?: ResourceVersionFile
  /** Why no installable file exists; `weak-hash` covers missing size/hash metadata. */
  issue?: 'missing' | 'restricted' | 'weak-hash'
}

function normalizeHash(value: unknown, pattern: RegExp): string | undefined {
  if (typeof value !== 'string' || !pattern.test(value)) return undefined
  return value.toLowerCase()
}

export function normalizeExpectedHashes(hashes: ResourceFileHash | undefined): ResourceFileHash {
  const normalized: ResourceFileHash = {}
  if (!hashes) return normalized
  const sha1 = normalizeHash(hashes.sha1, SHA1_PATTERN)
  const sha256 = normalizeHash(hashes.sha256, SHA256_PATTERN)
  const sha512 = normalizeHash(hashes.sha512, SHA512_PATTERN)
  if (sha1) normalized.sha1 = sha1
  if (sha256) normalized.sha256 = sha256
  if (sha512) normalized.sha512 = sha512
  return normalized
}

export function hasStrongHash(hashes: ResourceFileHash | undefined): boolean {
  const normalized = normalizeExpectedHashes(hashes)
  return Boolean(normalized.sha1 || normalized.sha256 || normalized.sha512)
}

function isValidSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function normalizeLoaderName(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[\s_-]+/g, '')
  if (normalized.startsWith('neoforge')) return 'neoforge'
  if (normalized.startsWith('liteloader')) return 'liteloader'
  if (normalized.startsWith('fabric')) return 'fabric'
  if (normalized.startsWith('quilt')) return 'quilt'
  if (normalized.startsWith('forge')) return 'forge'
  return normalized
}

/**
 * Compatibility is strict: the version must list the instance game version and,
 * for mods, the exact installed loader family. Aliases are limited to known
 * provider spellings (e.g. `fabric-loader`), never a name-similarity guess.
 */
export function versionSupportsInstance(
  version: ResourceVersionSummary,
  instance: InstanceRecord,
  kind: InstallableResourceKind
): boolean {
  const gameVersion = instance.minecraftVersion.toLowerCase()
  if (!version.gameVersions.some((entry) => entry.toLowerCase() === gameVersion)) {
    return false
  }
  if (kind !== 'mod') return true
  const loader = normalizeLoaderName(instance.loader.type)
  return version.loaders.some((entry) => normalizeLoaderName(entry) === loader)
}

/** Newest compatible version, stable to provider ordering when dates are absent. */
export function selectLatestCompatible(
  versions: readonly ResourceVersionSummary[],
  instance: InstanceRecord,
  kind: InstallableResourceKind
): ResourceVersionSummary | undefined {
  const compatible = versions.filter((version) => versionSupportsInstance(version, instance, kind))
  if (compatible.length === 0) return undefined
  const publishedMs = (version: ResourceVersionSummary): number => {
    const parsed = version.publishedAt ? Date.parse(version.publishedAt) : Number.NaN
    return Number.isNaN(parsed) ? 0 : parsed
  }
  // Array.prototype.sort is stable, so equal/absent dates keep provider order
  // (providers list newest first).
  return [...compatible].sort((left, right) => publishedMs(right) - publishedMs(left))[0]
}

/**
 * Picks the file to install. A provider-declared `primary` file is not part of
 * the shared DTO, so selection is: usable (not restricted, HTTPS URL, strong
 * hash, valid size) → prefer SHA-512/SHA-1 over SHA-256-only → provider order.
 */
export function selectVersionFile(
  version: ResourceVersionSummary,
  preferredFileId?: string
): VersionFileSelection {
  const files = Array.isArray(version.files) ? version.files : []
  if (files.length === 0) return { issue: 'missing' }
  const hashed = files.filter((file) => hasStrongHash(file.hashes))
  if (hashed.length === 0) return { issue: 'weak-hash' }
  const openable = hashed.filter((file) => !file.restricted && isHttpsUrl(file.url))
  if (openable.length === 0) return { issue: 'restricted' }
  const sized = openable.filter((file) => isValidSize(file.sizeBytes))
  if (sized.length === 0) return { issue: 'weak-hash' }
  const preferred = preferredFileId
    ? sized.filter((file) => file.fileId === preferredFileId)
    : []
  const candidates = preferred.length > 0 ? preferred : sized
  const strongPreferred = candidates.find((file) => {
    const hashes = normalizeExpectedHashes(file.hashes)
    return Boolean(hashes.sha512 || hashes.sha1)
  })
  return { file: strongPreferred ?? candidates[0]! }
}

export function sanitizeInstallFileName(fileName: string, kind: InstallableResourceKind): string {
  const fallback =
    kind === 'mod' ? 'mod.jar' : kind === 'resourcepack' ? 'resourcepack.zip' : 'shaderpack.zip'
  if (typeof fileName !== 'string') return fallback
  let name = fileName.trim()
  if (name.length === 0) return fallback
  name = name
    .replace(UNSAFE_FILE_NAME_CHARS, '_')
    .replace(/^[. ]+/, '')
    .replace(/[. ]+$/, '')
  if (name.length === 0) return fallback
  if (name.length > 180) {
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : ''
    name = `${name.slice(0, 180 - ext.length)}${ext}`
  }
  if (!isSafePathSegment(name)) name = `_${name}`
  if (!isSafePathSegment(name)) return fallback
  return name
}

export function shortProjectSuffix(projectId: string): string {
  const compact = projectId.replace(/[^A-Za-z0-9]/g, '')
  return (compact.slice(0, 8) || 'resource').toLowerCase()
}

function splitExtension(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { stem: name, ext: '' }
  return { stem: name.slice(0, dot), ext: name.slice(dot) }
}

function uniqueTargetPath(
  folder: string,
  fileName: string,
  projectId: string,
  used: Set<string>
): { relativePath: string; renamed: boolean } {
  const candidate = `${folder}/${fileName}`
  if (!used.has(candidate.toLowerCase())) {
    used.add(candidate.toLowerCase())
    return { relativePath: candidate, renamed: false }
  }
  const { stem, ext } = splitExtension(fileName)
  const suffix = shortProjectSuffix(projectId)
  let attempt = 0
  for (;;) {
    const tag = attempt === 0 ? suffix : `${suffix}-${attempt + 1}`
    const next = `${folder}/${stem}-${tag}${ext}`
    if (!used.has(next.toLowerCase())) {
      used.add(next.toLowerCase())
      return { relativePath: next, renamed: true }
    }
    attempt += 1
  }
}

function expectedFor(file: ResourceVersionFile): InstallPlanFile['expected'] {
  const hashes = normalizeExpectedHashes(file.hashes)
  return {
    ...hashes,
    size: isValidSize(file.sizeBytes) ? file.sizeBytes : 0
  }
}

export function isInstallableResourceKind(value: string): value is InstallableResourceKind {
  return value === 'mod' || value === 'resourcepack' || value === 'shaderpack'
}

function dependencyLabel(dependency: ResourceDependency): string {
  if (dependency.name) return dependency.name
  if (dependency.projectId) return dependency.projectId
  if (dependency.versionId) return dependency.versionId
  return '未知依赖'
}

interface PlannedNode {
  version: ResourceVersionSummary
  kind: InstallableResourceKind
  depth: number
}

/**
 * Resolves a root resource version plus its required dependency graph into an
 * install plan. Provider metadata is never cached across plans: every call
 * re-fetches versions so a plan cannot embed stale download URLs or hashes.
 */
export async function resolveInstallPlan(
  options: ResolveInstallPlanOptions
): Promise<InstallPlan> {
  const { catalog, request, instance } = options
  const now = options.now ?? (() => new Date())
  if (typeof request.kind !== 'string' || !isInstallableResourceKind(request.kind)) {
    if (request.kind === 'modpack') {
      throw businessError('RESOURCE_CONFLICT', {
        message: '整合包不能作为单资源文件安装，请使用整合包安装流程。'
      })
    }
    throw businessError('INVALID_INPUT', { context: { field: 'kind' } })
  }
  const kind: InstallableResourceKind = request.kind
  const provider: ResourceProviderId = request.provider
  const projectId = typeof request.projectId === 'string' ? request.projectId.trim() : ''
  if (projectId.length === 0) {
    throw businessError('INVALID_INPUT', { context: { field: 'projectId' } })
  }

  const createdAt = now()
  const warnings: InstallPlanWarning[] = []
  const warningKeys = new Set<string>()
  const pushWarning = (warning: InstallPlanWarning): void => {
    const key = [warning.kind, warning.message, warning.fileName ?? '', warning.projectId ?? ''].join(
      '|'
    )
    if (warningKeys.has(key)) return
    warningKeys.add(key)
    warnings.push(warning)
  }
  let blocked = false

  const requestedVersionId =
    typeof request.versionId === 'string' ? request.versionId.trim() : ''
  let rootVersion: ResourceVersionSummary
  if (requestedVersionId.length > 0) {
    rootVersion = await catalog.getVersion(provider, projectId, requestedVersionId, kind)
    if (rootVersion.projectId !== projectId) {
      throw businessError('RESOURCE_NOT_FOUND', {
        message: '资源版本与项目不匹配。',
        context: { projectId, versionId: requestedVersionId }
      })
    }
  } else {
    const versions = await catalog.listVersions(
      provider,
      projectId,
      kind,
      instance.minecraftVersion,
      kind === 'mod' ? instance.loader.type : undefined
    )
    const latest = selectLatestCompatible(versions, instance, kind)
    if (!latest) {
      throw businessError('RESOURCE_NO_COMPATIBLE_VERSION', {
        context: {
          minecraftVersion: instance.minecraftVersion,
          loader: instance.loader.type,
          kind
        }
      })
    }
    rootVersion = latest
  }

  const nodes: PlannedNode[] = [{ version: rootVersion, kind, depth: 0 }]
  const plannedProjects = new Map<string, string>([[rootVersion.projectId, rootVersion.versionId]])
  let nodeCount = 1
  let stopAddingNodes = false

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    if (stopAddingNodes) break
    const dependencies = Array.isArray(node.version.dependencies) ? node.version.dependencies : []
    for (const dependency of dependencies) {
      if (dependency.kind === 'embedded') continue
      if (dependency.kind === 'optional') {
        pushWarning({
          kind: 'optional-dependency',
          message: `可选依赖 ${dependencyLabel(dependency)} 未安装；如需使用请单独安装。`,
          ...(dependency.projectId ? { projectId: dependency.projectId } : {})
        })
        continue
      }
      if (dependency.kind === 'incompatible') {
        const target = dependency.projectId?.trim()
        const conflicts = Boolean(target && plannedProjects.has(target))
        if (conflicts) blocked = true
        pushWarning({
          kind: 'conflict',
          message: conflicts
            ? `依赖 ${dependencyLabel(dependency)} 与已选择的资源不兼容，安装已阻断。`
            : `资源声明与 ${dependencyLabel(dependency)} 不兼容。`,
          ...(target ? { projectId: target } : {})
        })
        continue
      }
      // Required dependency.
      const dependencyProjectId =
        typeof dependency.projectId === 'string' ? dependency.projectId.trim() : ''
      if (dependencyProjectId.length === 0) {
        blocked = true
        pushWarning({
          kind: 'unresolved',
          message: `必需依赖 ${dependencyLabel(dependency)} 缺少项目标识，无法解析。`,
          ...(dependency.name ? { fileName: dependency.name } : {})
        })
        continue
      }
      if (plannedProjects.has(dependencyProjectId)) {
        const plannedVersionId = plannedProjects.get(dependencyProjectId)
        if (
          typeof dependency.versionId === 'string' &&
          dependency.versionId.length > 0 &&
          plannedVersionId !== dependency.versionId
        ) {
          blocked = true
          pushWarning({
            kind: 'conflict',
            message: `依赖 ${dependencyLabel(dependency)} 要求多个版本，无法同时安装。`,
            projectId: dependencyProjectId
          })
        }
        // Repeats and cycles by project ID are skipped; the first planned version wins.
        continue
      }
      if (node.depth + 1 > MAX_DEPENDENCY_DEPTH) {
        blocked = true
        pushWarning({
          kind: 'unresolved',
          message: `依赖层级超过 ${MAX_DEPENDENCY_DEPTH} 层，安装计划已阻断。`,
          projectId: dependencyProjectId
        })
        continue
      }
      if (nodeCount >= MAX_DEPENDENCY_NODES) {
        blocked = true
        pushWarning({
          kind: 'unresolved',
          message: `依赖数量超过 ${MAX_DEPENDENCY_NODES} 个，安装计划已阻断。`,
          projectId: dependencyProjectId
        })
        stopAddingNodes = true
        break
      }

      let dependencyVersion: ResourceVersionSummary | undefined
      try {
        if (typeof dependency.versionId === 'string' && dependency.versionId.length > 0) {
          const fetched = await catalog.getVersion(
            provider,
            dependencyProjectId,
            dependency.versionId,
            node.kind
          )
          if (fetched.projectId !== dependencyProjectId) {
            throw businessError('RESOURCE_NOT_FOUND', { context: { projectId: dependencyProjectId } })
          }
          dependencyVersion = fetched
        } else {
          const versions = await catalog.listVersions(
            provider,
            dependencyProjectId,
            node.kind,
            instance.minecraftVersion,
            node.kind === 'mod' ? instance.loader.type : undefined
          )
          dependencyVersion = selectLatestCompatible(versions, instance, node.kind)
        }
      } catch (error) {
        const detail = unwrapBusinessError(error)
        if (!detail) throw error
        blocked = true
        pushWarning({
          kind: 'unresolved',
          message: `无法解析必需依赖 ${dependencyLabel(dependency)}（${detail.code}）。`,
          projectId: dependencyProjectId
        })
        continue
      }
      if (!dependencyVersion) {
        blocked = true
        pushWarning({
          kind: 'unresolved',
          message: `必需依赖 ${dependencyLabel(dependency)} 没有适配当前实例的版本。`,
          projectId: dependencyProjectId
        })
        continue
      }
      if (!versionSupportsInstance(dependencyVersion, instance, node.kind)) {
        blocked = true
        pushWarning({
          kind: 'conflict',
          message: `依赖 ${dependencyLabel(dependency)} 与实例的游戏版本或加载器不兼容，安装已阻断。`,
          projectId: dependencyProjectId
        })
        continue
      }
      plannedProjects.set(dependencyVersion.projectId, dependencyVersion.versionId)
      nodeCount += 1
      nodes.push({ version: dependencyVersion, kind: node.kind, depth: node.depth + 1 })
    }
  }

  const files: InstallPlanFile[] = []
  const usedPaths = new Set<string>()
  let totalBytes = 0
  for (const node of nodes) {
    const selection = selectVersionFile(node.version)
    if (!selection.file) {
      blocked = true
      const issueMessage =
        selection.issue === 'weak-hash'
          ? '缺少可信哈希或文件大小，无法安全下载。'
          : selection.issue === 'missing'
            ? '没有可下载的文件。'
            : '文件禁止第三方下载或缺少 HTTPS 地址。'
      pushWarning({
        kind: 'restricted',
        message: `资源 ${node.version.name} ${issueMessage}`,
        fileName: node.version.files[0]?.fileName ?? node.version.name,
        projectId: node.version.projectId
      })
      continue
    }
    const file = selection.file
    const fileName = sanitizeInstallFileName(file.fileName, node.kind)
    const target = uniqueTargetPath(
      KIND_FOLDERS[node.kind],
      fileName,
      node.version.projectId,
      usedPaths
    )
    if (target.renamed) {
      pushWarning({
        kind: 'conflict',
        message: `目标文件重名，已重命名为 ${target.relativePath}。`,
        fileName,
        projectId: node.version.projectId
      })
    }
    const expected = expectedFor(file)
    totalBytes += expected.size ?? 0
    files.push({
      relativePath: target.relativePath,
      fileName,
      ...(typeof file.url === 'string' ? { downloadUrl: file.url } : {}),
      expected,
      restricted: false,
      projectId: node.version.projectId,
      versionId: node.version.versionId
    })
  }

  if (options.instanceMinecraftDir) {
    for (const file of files) {
      const target = resolveInside(options.instanceMinecraftDir, file.relativePath)
      const info = await stat(target).catch(() => undefined)
      if (info?.isFile()) {
        pushWarning({
          kind: 'replaces-file',
          message: `将替换实例中已存在的文件：${file.relativePath}`,
          fileName: file.fileName,
          ...(file.projectId ? { projectId: file.projectId } : {})
        })
      }
    }
  }

  const expiresAt = new Date(createdAt.getTime() + PLANNED_PLAN_TTL_MS)
  return {
    planId: randomUUID(),
    instanceId: request.instanceId,
    instanceRevision: instance.revision,
    provider: rootVersion.provider,
    kind,
    projectId: rootVersion.projectId,
    versionId: rootVersion.versionId,
    projectName: rootVersion.name,
    versionName: rootVersion.versionNumber || rootVersion.name,
    files,
    totalBytes,
    warnings,
    blocked,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString()
  }
}
