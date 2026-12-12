import type { LoaderType } from '../../shared/dto'
import type {
  MissingModpackFile,
  ResourceVersionFile,
  ResourceVersionSummary
} from '../../shared/dto-capabilities'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import { readZipEntryText } from '../fs/extract'
import { inspectOverrides, type OverrideEntry } from './mrpack'
import type { ResourceCatalogApi } from '../resources/provider'
import {
  normalizeExpectedHashes,
  sanitizeInstallFileName,
  selectVersionFile,
  shortProjectSuffix
} from '../resources/resolve'

const MANIFEST_ENTRY = 'manifest.json'
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024
const MAX_MANIFEST_FILES = 10_000
const MAX_PLAN_FILES = 500
const MAX_PLAN_BYTES = 20 * 1024 * 1024 * 1024
const GAME_VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/
const LOADER_ID_PATTERN = /^(forge|fabric|neoforge|quilt|liteloader)-([0-9A-Za-z][0-9A-Za-z._+-]{0,79})$/

export interface CurseForgeManifestFileRecord {
  projectId: number
  fileId: number
  required: boolean
}

export interface CurseForgeManifest {
  name?: string
  minecraftVersion: string
  loader: {
    type: LoaderType
    version: string
  }
  files: CurseForgeManifestFileRecord[]
  overrides: OverrideEntry[]
}

export interface CurseForgePlanFile {
  projectId: string
  fileId: string
  fileName: string
  relativePath: string
  sha1?: string
  sizeBytes: number
  downloadUrl?: string
  restricted: boolean
}

export type CurseForgeMissingReason = 'restricted' | 'not-found' | 'weak-hash'

/**
 * The shared `MissingModpackFile` DTO has no project ID or reason fields, so
 * this local shape extends it with the extra context the pack UI needs.
 */
export type CurseForgeMissingFile = Omit<
  MissingModpackFile,
  'fileName' | 'sizeBytes' | 'sha1' | 'downloadUrl'
> & {
  projectId: string
  name?: string
  fileName?: string
  sizeBytes?: number
  sha1?: string
  downloadUrl?: string
  reason: CurseForgeMissingReason
}

export interface CurseForgeInstallPlanResult {
  manifest: CurseForgeManifest
  files: CurseForgePlanFile[]
  missing: CurseForgeMissingFile[]
  blocked: boolean
}

export interface BuildCurseForgeInstallPlanOptions {
  archivePath: string
  catalog: ResourceCatalogApi
  /**
   * Reserved for callers that share a transport policy with the catalog. The
   * plan itself performs no downloads and only uses catalog metadata.
   */
  fetchImpl?: typeof fetch
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function manifestInvalid(message: string, field: string): never {
  throw businessError('PACK_INVALID', { message, context: { field } })
}

function parseLoaderId(
  id: string
): { type: LoaderType; version: string } | undefined {
  const match = LOADER_ID_PATTERN.exec(id)
  if (!match) return undefined
  return { type: match[1] as LoaderType, version: match[2]! }
}

interface ParsedLoader {
  type: LoaderType
  version: string
  primary: boolean
}

function parseModLoaders(value: unknown): ParsedLoader[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 10) {
    manifestInvalid('整合包缺少有效的加载器声明。', 'minecraft.modLoaders')
  }
  const loaders: ParsedLoader[] = []
  for (const item of value) {
    if (!isRecord(item) || typeof item.id !== 'string') {
      manifestInvalid('整合包加载器条目无效。', 'minecraft.modLoaders')
    }
    if (item.primary !== undefined && typeof item.primary !== 'boolean') {
      manifestInvalid('整合包加载器 primary 字段无效。', 'minecraft.modLoaders')
    }
    const parsed = parseLoaderId(item.id)
    if (!parsed) {
      // A primary loader we cannot map must reject the pack instead of
      // guessing a launch profile from the ID prefix.
      if (item.primary === true) {
        throw businessError('PACK_UNSUPPORTED', {
          message: `暂不支持该整合包加载器：${item.id.slice(0, 80)}。`,
          context: { loader: item.id.slice(0, 80) }
        })
      }
      continue
    }
    loaders.push({ ...parsed, primary: item.primary === true })
  }
  return loaders
}

function selectLoader(loaders: ParsedLoader[]): { type: LoaderType; version: string } {
  const primary = loaders.filter((loader) => loader.primary)
  if (primary.length > 1) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '整合包声明了多个主加载器，无法确定安装方式。'
    })
  }
  const selected = primary.length === 1 ? primary[0]! : loaders.length === 1 ? loaders[0] : undefined
  if (!selected) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '整合包未指定主加载器，无法确定安装方式。'
    })
  }
  return { type: selected.type, version: selected.version }
}

function parseFiles(value: unknown): CurseForgeManifestFileRecord[] {
  if (!Array.isArray(value)) {
    manifestInvalid('整合包文件清单无效。', 'files')
  }
  if (value.length > MAX_MANIFEST_FILES) {
    throw businessError('PACK_LIMIT_EXCEEDED', { context: { files: value.length } })
  }
  const files: CurseForgeManifestFileRecord[] = []
  const seenFileIds = new Set<number>()
  for (const item of value) {
    if (!isRecord(item)) manifestInvalid('整合包文件条目无效。', 'files')
    if (!isPositiveInteger(item.projectID) || !isPositiveInteger(item.fileID)) {
      manifestInvalid('整合包文件缺少有效的项目或文件标识。', 'files')
    }
    if (item.required !== undefined && typeof item.required !== 'boolean') {
      manifestInvalid('整合包文件 required 字段无效。', 'files')
    }
    if (seenFileIds.has(item.fileID)) {
      manifestInvalid(`整合包包含重复的文件标识：${item.fileID}。`, 'files.fileID')
    }
    seenFileIds.add(item.fileID)
    files.push({
      projectId: item.projectID,
      fileId: item.fileID,
      required: item.required !== false
    })
  }
  return files
}

/**
 * Reads only `manifest.json` (bounded to 4 MiB) plus override entry metadata.
 * No file from the archive is extracted and no network request is issued.
 */
export async function readCurseForgeManifest(archivePath: string): Promise<CurseForgeManifest> {
  const raw = await readZipEntryText(archivePath, MANIFEST_ENTRY, MAX_MANIFEST_BYTES)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw businessError('PACK_INVALID', { message: 'manifest.json 不是合法 JSON。' })
  }
  if (!isRecord(parsed)) {
    throw businessError('PACK_INVALID', { message: 'manifest.json 格式无效。' })
  }
  const minecraft = parsed.minecraft
  if (
    !isRecord(minecraft) ||
    typeof minecraft.version !== 'string' ||
    !GAME_VERSION_PATTERN.test(minecraft.version)
  ) {
    manifestInvalid('整合包缺少有效的 Minecraft 版本。', 'minecraft.version')
  }
  const loader = selectLoader(parseModLoaders(minecraft.modLoaders))
  if (parsed.name !== undefined) {
    if (typeof parsed.name !== 'string' || parsed.name.trim().length === 0 || parsed.name.length > 120) {
      manifestInvalid('整合包名称无效。', 'name')
    }
  }
  const overrides = await inspectOverrides(archivePath)
  return {
    ...(typeof parsed.name === 'string' ? { name: parsed.name.trim() } : {}),
    minecraftVersion: minecraft.version,
    loader,
    files: parseFiles(parsed.files),
    overrides: overrides.entries
  }
}

function missingEntry(
  manifestFile: CurseForgeManifestFileRecord,
  reason: CurseForgeMissingReason,
  version?: ResourceVersionSummary,
  file?: ResourceVersionFile
): CurseForgeMissingFile {
  const hashes = normalizeExpectedHashes(file?.hashes)
  return {
    fileId: String(manifestFile.fileId),
    projectId: String(manifestFile.projectId),
    reason,
    ...(version ? { name: version.name } : {}),
    ...(file ? { fileName: file.fileName } : {}),
    ...(file ? { sizeBytes: file.sizeBytes } : {}),
    ...(hashes.sha1 ? { sha1: hashes.sha1 } : {}),
    ...(file?.url && file.url.startsWith('https://') ? { downloadUrl: file.url } : {})
  }
}

export function uniqueModsPath(
  fileName: string,
  projectId: string,
  used: Set<string>
): string {
  const candidate = `mods/${fileName}`
  const lower = candidate.toLowerCase()
  if (!used.has(lower)) {
    used.add(lower)
    return candidate
  }
  const dot = fileName.lastIndexOf('.')
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName
  const ext = dot > 0 ? fileName.slice(dot) : ''
  const suffix = shortProjectSuffix(projectId)
  let attempt = 0
  for (;;) {
    const tag = attempt === 0 ? suffix : `${suffix}-${attempt + 1}`
    const next = `mods/${stem}-${tag}${ext}`
    if (!used.has(next.toLowerCase())) {
      used.add(next.toLowerCase())
      return next
    }
    attempt += 1
  }
}

/**
 * Resolves every CurseForge manifest file ID through the catalog. Restricted,
 * removed or weak-hash files are collected as missing instead of guessed, and
 * the caller pauses the install to let the user supply them locally.
 */
export async function buildCurseForgeInstallPlan(
  options: BuildCurseForgeInstallPlanOptions
): Promise<CurseForgeInstallPlanResult> {
  const manifest = await readCurseForgeManifest(options.archivePath)
  if (manifest.files.length > MAX_PLAN_FILES) {
    throw businessError('PACK_LIMIT_EXCEEDED', {
      context: { files: manifest.files.length, limit: MAX_PLAN_FILES }
    })
  }
  const files: CurseForgePlanFile[] = []
  const missing: CurseForgeMissingFile[] = []
  const usedPaths = new Set<string>()
  let totalBytes = 0

  for (const manifestFile of manifest.files) {
    const projectId = String(manifestFile.projectId)
    const fileId = String(manifestFile.fileId)
    let version: ResourceVersionSummary
    try {
      version = await options.catalog.getVersion('curseforge', projectId, fileId, 'mod')
    } catch (error) {
      const detail = unwrapBusinessError(error)
      if (!detail || detail.code === 'RESOURCE_UNAVAILABLE') throw error
      const reason: CurseForgeMissingReason =
        detail.code === 'RESOURCE_RESTRICTED' ? 'restricted' : 'not-found'
      missing.push(missingEntry(manifestFile, reason))
      continue
    }
    if (version.projectId !== projectId) {
      missing.push(missingEntry(manifestFile, 'not-found', version))
      continue
    }
    const selection = selectVersionFile(version, fileId)
    if (!selection.file) {
      const reason: CurseForgeMissingReason =
        selection.issue === 'weak-hash'
          ? 'weak-hash'
          : selection.issue === 'restricted'
            ? 'restricted'
            : 'not-found'
      missing.push(
        missingEntry(manifestFile, reason, version, version.files[0])
      )
      continue
    }
    const file = selection.file
    const fileName = sanitizeInstallFileName(file.fileName, 'mod')
    const relativePath = uniqueModsPath(fileName, projectId, usedPaths)
    totalBytes += file.sizeBytes
    if (totalBytes > MAX_PLAN_BYTES) {
      throw businessError('PACK_LIMIT_EXCEEDED', {
        context: { bytes: totalBytes, limit: MAX_PLAN_BYTES }
      })
    }
    const hashes = normalizeExpectedHashes(file.hashes)
    files.push({
      projectId,
      fileId: file.fileId,
      fileName,
      relativePath,
      ...(hashes.sha1 ? { sha1: hashes.sha1 } : {}),
      sizeBytes: file.sizeBytes,
      ...(file.url && file.url.startsWith('https://') ? { downloadUrl: file.url } : {}),
      restricted: false
    })
  }

  return {
    manifest,
    files,
    missing,
    blocked: missing.length > 0
  }
}
