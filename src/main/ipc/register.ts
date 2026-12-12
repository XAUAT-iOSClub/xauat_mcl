import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { FIXED_LINK_IDS } from '../../shared/config'
import {
  LOADER_TYPES,
  type CreateInstanceInput,
  type FixedLinkId,
  type InstanceContentKind,
  type LoaderType,
  type ManualOnboardingStep,
  type SettingsPatch
} from '../../shared/dto'
import { businessError, errorFromUnknown, type BusinessError } from '../../shared/errors'
import type {
  InstallCommitRequest,
  InstallPlanRequest,
  InstanceBackupInput,
  InstanceCopyInput,
  InstancePreferencesPatch,
  ModpackInstallInput,
  ResourceKind,
  ResourceProviderId,
  ResourceSearchQuery,
  ResourceSort,
  ServerInput
} from '../../shared/dto-capabilities'
import {
  hasControlChars,
  isAbsolutePath,
  isSafeJavaPathInput,
  isSafePathSegment
} from '../../shared/paths'
import {
  INSTANCE_ID_PATTERN,
  IPC,
  LINK_ID_PATTERN,
  ACCOUNT_KEY_PATTERN,
  PROFILE_ID_PATTERN,
  TASK_ID_PATTERN,
  type IpcResult,
  type LaunchSelection,
  type LoginInput,
  type SetProxyInput
} from '../../shared/ipc'
import type { ApplicationService } from '../services/application'

const MAX_ID_LENGTH = 80
const MAX_PATH_LENGTH = 4096
const MAX_NAME_LENGTH = 120
const MAX_USERNAME_LENGTH = 64
const MAX_PASSWORD_LENGTH = 256
const MAX_PATCH_BYTES = 16 * 1024
const PATCH_KEYS = new Set([
  'download',
  'storage',
  'java',
  'memory',
  'lastInstanceId',
  'manualSteps'
])
const DOWNLOAD_PATCH_KEYS = new Set([
  'strategy',
  'concurrency',
  'bandwidthKiB',
  'timeoutMs',
  'retry',
  'proxy'
])
const PROXY_PATCH_KEYS = new Set(['mode', 'host', 'port', 'proxyRef'])
const STORAGE_PATCH_KEYS = new Set(['autoCleanup', 'retentionDays'])
const JAVA_PATCH_KEYS = new Set(['mode', 'path', 'runtimeId'])
const MEMORY_PATCH_KEYS = new Set(['minMb', 'maxMb'])
const MANUAL_STEP_PATCH_KEYS = new Set(['registrationConfirmed'])
const HOST_PATTERN = /^[A-Za-z0-9.-]{1,253}$/
const PROXY_REF_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const GAME_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,40}$/
const LOADER_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/
const RUNTIME_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MOD_FILE_NAME_PATTERN = /\.(jar|litemod)(\.disabled)?$/i
const ZIP_FILE_NAME_PATTERN = /\.zip$/i
const CONTENT_FILE_NAME_MAX = 200
const CONTENT_KINDS = new Set<InstanceContentKind>(['mods', 'resourcepacks', 'shaderpacks'])
const SENSITIVE_CONTEXT_KEY =
  /(?:path|file|url|archive|directory|cwd|executable|lock|marker|pid|processgroup|token|secret|password|output)/i
const RESOURCE_PROVIDERS = new Set<ResourceProviderId>(['modrinth', 'curseforge'])
const RESOURCE_KINDS = new Set<ResourceKind>(['mod', 'resourcepack', 'shaderpack', 'modpack'])
const INSTALLABLE_RESOURCE_KINDS = new Set<ResourceKind>(['mod', 'resourcepack', 'shaderpack'])
const RESOURCE_SORTS = new Set<ResourceSort>(['relevance', 'downloads', 'updated', 'newest'])
const RESOURCE_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/
const RESOURCE_QUERY_MAX = 200
const RESOURCE_QUERY_KEYS = new Set([
  'provider',
  'kind',
  'query',
  'gameVersion',
  'loader',
  'category',
  'sort',
  'offset',
  'limit'
])
const MODPACK_INPUT_KEYS = new Set(['provider', 'projectId', 'versionId', 'preparationId'])
const INSTANCE_PREFERENCE_KEYS = new Set(['memory', 'window', 'accountRef'])
const BACKUP_FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.tar\.gz$/i
const PNG_FILE_PATTERN = /^[^./\\][^/\\]{0,198}\.png$/i
const ACCOUNT_REF_PATTERN = /^[A-Za-z0-9:|._-]{1,200}$/
const SERVER_ADDRESS_PATTERN = /^[A-Za-z0-9.[\]:_-]{1,255}$/
const CREATE_INSTANCE_KEYS = new Set([
  'name',
  'minecraftVersion',
  'loader',
  'loaderVersion',
  'java'
])

export interface IpcRegistration {
  dispose(): void
}

interface IpcContext {
  service: ApplicationService
  getWindow(): BrowserWindow | null
}

function invalid(field: string): never {
  throw businessError('INVALID_INPUT', { context: { field } })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, field: string, maxLength = MAX_ID_LENGTH): string {
  if (typeof value !== 'string') invalid(field)
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) invalid(field)
  return trimmed
}

function requirePattern(value: unknown, pattern: RegExp, field: string): string {
  const text = requireString(value, field)
  if (!pattern.test(text)) invalid(field)
  return text
}

function requireUuid(value: unknown, field: string): string {
  return requirePattern(value, INSTANCE_ID_PATTERN, field)
}

function requireTaskId(value: unknown, field: string): string {
  return requirePattern(value, TASK_ID_PATTERN, field)
}

function requireLinkId(value: unknown): FixedLinkId {
  const text = requirePattern(value, LINK_ID_PATTERN, 'linkId')
  if (!FIXED_LINK_IDS.includes(text as FixedLinkId)) invalid('linkId')
  return text as FixedLinkId
}

function requireGameVersion(value: unknown): string {
  const text = requirePattern(value, GAME_VERSION_PATTERN, 'minecraftVersion')
  if (!isSafePathSegment(text)) invalid('minecraftVersion')
  return text
}

function requireRuntimeId(value: unknown, field: string): string {
  const text = requirePattern(value, RUNTIME_ID_PATTERN, field)
  if (!isSafePathSegment(text)) invalid(field)
  return text
}

function sanitizeErrorContext(
  context: BusinessError['context']
): BusinessError['context'] | undefined {
  if (!context) return undefined
  const safe: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(context)) {
    if (SENSITIVE_CONTEXT_KEY.test(key)) continue
    if (typeof value === 'string') {
      if (hasControlChars(value)) continue
      if (isAbsolutePath(value) || /^[A-Za-z]:[\\/]/.test(value)) continue
      if (value.includes('://')) continue
      safe[key] = value.slice(0, 200)
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      safe[key] = value
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined
}

function sanitizeIpcError(error: unknown): BusinessError {
  const { context: _context, ...mapped } = errorFromUnknown(error)
  const context = sanitizeErrorContext(_context)
  return { ...mapped, ...(context ? { context } : {}) }
}

function requireLoginInput(value: unknown): LoginInput {
  if (!isRecord(value)) invalid('input')
  const username = requireString(value.username, 'username', MAX_USERNAME_LENGTH)
  if (typeof value.password !== 'string') invalid('password')
  if (value.password.length === 0 || value.password.length > MAX_PASSWORD_LENGTH)
    invalid('password')
  return { username, password: value.password }
}

function requireJavaSelection(value: unknown): LaunchSelection {
  if (!isRecord(value)) invalid('selection')
  if (value.mode === 'auto') return { mode: 'auto' }
  if (value.mode === 'manual') {
    const path = requireString(value.path, 'java.path', MAX_PATH_LENGTH)
    if (!isSafeJavaPathInput(path)) invalid('java.path')
    return { mode: 'manual', path }
  }
  if (value.mode === 'managed') {
    return {
      mode: 'managed',
      runtimeId: requireRuntimeId(value.runtimeId, 'java.runtimeId')
    }
  }
  return invalid('java.mode')
}

function requireManualStep(value: unknown): ManualOnboardingStep {
  if (value !== 'registration') invalid('step')
  return 'registration'
}

function requireLoaderType(value: unknown): LoaderType {
  if (typeof value !== 'string' || !LOADER_TYPES.includes(value as LoaderType)) {
    invalid('loader')
  }
  return value as LoaderType
}

function requireContentFileName(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== 'string') invalid(field)
  if (value.length === 0 || value.length > CONTENT_FILE_NAME_MAX) invalid(field)
  if (value !== value.trim() || value.startsWith('.')) invalid(field)
  if (!isSafePathSegment(value) || !pattern.test(value)) invalid(field)
  return value
}

function requireModFileName(value: unknown): string {
  return requireContentFileName(value, MOD_FILE_NAME_PATTERN, 'fileName')
}

function requireZipFileName(value: unknown): string {
  return requireContentFileName(value, ZIP_FILE_NAME_PATTERN, 'fileName')
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') invalid(field)
  return value
}

function requireContentKind(value: unknown): InstanceContentKind {
  if (typeof value !== 'string' || !CONTENT_KINDS.has(value as InstanceContentKind)) {
    invalid('kind')
  }
  return value as InstanceContentKind
}

function requireRootId(value: unknown): string {
  return requirePattern(value, UUID_PATTERN, 'rootId')
}

function requirePlanId(value: unknown): string {
  return requirePattern(value, UUID_PATTERN, 'planId')
}

function requireRelativePaths(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) invalid('relativePaths')
  return value.map((entry) => {
    if (typeof entry !== 'string') invalid('relativePaths')
    if (entry.length === 0 || entry.length > 1024) invalid('relativePaths')
    if (hasControlChars(entry)) invalid('relativePaths')
    if (isAbsolutePath(entry) || entry.startsWith('/') || entry.includes('\\')) {
      invalid('relativePaths')
    }
    if (entry.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      invalid('relativePaths')
    }
    return entry
  })
}

function requireResourceProvider(value: unknown): ResourceProviderId {
  if (typeof value !== 'string' || !RESOURCE_PROVIDERS.has(value as ResourceProviderId)) {
    invalid('provider')
  }
  return value as ResourceProviderId
}

function requireResourceKind(value: unknown, installableOnly = false): ResourceKind {
  const allowed = installableOnly ? INSTALLABLE_RESOURCE_KINDS : RESOURCE_KINDS
  if (typeof value !== 'string' || !allowed.has(value as ResourceKind)) invalid('kind')
  return value as ResourceKind
}

function requireResourceId(value: unknown, field: string): string {
  return requirePattern(value, RESOURCE_ID_PATTERN, field)
}

function requireOptionalFilter(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  return requirePattern(value, RESOURCE_ID_PATTERN, field)
}

function requireResourceQuery(value: unknown): ResourceSearchQuery {
  if (!isRecord(value)) invalid('query')
  for (const key of Object.keys(value)) {
    if (!RESOURCE_QUERY_KEYS.has(key)) invalid(`query.${key}`)
  }
  if (typeof value.query !== 'string' || value.query.length > RESOURCE_QUERY_MAX) {
    invalid('query.query')
  }
  const text = value.query.trim()
  if (hasControlChars(text)) invalid('query.query')
  const sort = value.sort
  if (typeof sort !== 'string' || !RESOURCE_SORTS.has(sort as ResourceSort)) {
    invalid('query.sort')
  }
  const offset = value.offset
  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0 || offset > 100_000) {
    invalid('query.offset')
  }
  const limit = value.limit
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) {
    invalid('query.limit')
  }
  const query: ResourceSearchQuery = {
    provider: requireResourceProvider(value.provider),
    kind: requireResourceKind(value.kind),
    query: text,
    sort: sort as ResourceSort,
    offset,
    limit
  }
  const gameVersion = requireOptionalFilter(value.gameVersion, 'query.gameVersion')
  const loader = requireOptionalFilter(value.loader, 'query.loader')
  const category = requireOptionalFilter(value.category, 'query.category')
  if (gameVersion) query.gameVersion = gameVersion
  if (loader) query.loader = loader
  if (category) query.category = category
  return query
}

function requireInstallPlanRequest(value: unknown): InstallPlanRequest {
  if (!isRecord(value)) invalid('request')
  for (const key of Object.keys(value)) {
    if (!['instanceId', 'provider', 'kind', 'projectId', 'versionId'].includes(key)) {
      invalid(`request.${key}`)
    }
  }
  return {
    instanceId: requireUuid(value.instanceId, 'instanceId'),
    provider: requireResourceProvider(value.provider),
    kind: requireResourceKind(value.kind, true),
    projectId: requireResourceId(value.projectId, 'projectId'),
    versionId: requireResourceId(value.versionId, 'versionId')
  }
}

function requireInstallCommitRequest(value: unknown): InstallCommitRequest {
  if (!isRecord(value)) invalid('request')
  for (const key of Object.keys(value)) {
    if (key !== 'planId') invalid(`request.${key}`)
  }
  return { planId: requirePlanId(value.planId) }
}

function requireModpackInput(value: unknown): ModpackInstallInput {
  if (!isRecord(value)) invalid('input')
  for (const key of Object.keys(value)) {
    if (!MODPACK_INPUT_KEYS.has(key)) invalid(`input.${key}`)
  }
  const input: ModpackInstallInput = {
    provider: requireResourceProvider(value.provider),
    projectId: requireResourceId(value.projectId, 'projectId'),
    versionId: requireResourceId(value.versionId, 'versionId')
  }
  if (value.preparationId !== undefined) {
    input.preparationId = requirePattern(value.preparationId, UUID_PATTERN, 'preparationId')
  }
  return input
}

function requireCreateInstanceInput(value: unknown): CreateInstanceInput {
  if (!isRecord(value)) invalid('input')
  for (const key of Object.keys(value)) {
    if (!CREATE_INSTANCE_KEYS.has(key)) invalid(`input.${key}`)
  }
  const input: CreateInstanceInput = {
    minecraftVersion: requireGameVersion(value.minecraftVersion),
    loader: requireLoaderType(value.loader),
    loaderVersion: requirePattern(value.loaderVersion, LOADER_VERSION_PATTERN, 'loaderVersion'),
    java: requireJavaSelection(value.java)
  }
  if (value.name !== undefined) {
    input.name = requireString(value.name, 'name', MAX_NAME_LENGTH)
  }
  return input
}

function requireProxyInput(value: unknown): SetProxyInput {
  if (!isRecord(value)) invalid('input')
  if (value.mode === 'none') {
    if (Object.keys(value).length !== 1) invalid('input')
    return { mode: 'none' }
  }
  if (value.mode !== 'http') invalid('input.mode')
  for (const key of Object.keys(value)) {
    if (!['mode', 'host', 'port', 'username', 'password'].includes(key)) invalid(`input.${key}`)
  }
  const host = requirePattern(value.host, HOST_PATTERN, 'input.host')
  const port = value.port
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    invalid('input.port')
  }
  const result: SetProxyInput = { mode: 'http', host, port }
  if (value.username !== undefined || value.password !== undefined) {
    if (typeof value.username !== 'string' || typeof value.password !== 'string') {
      invalid('input.username')
    }
    if (value.username.length === 0 || value.username.length > 200) invalid('input.username')
    if (value.password.length === 0 || value.password.length > 400) invalid('input.password')
    result.username = value.username
    result.password = value.password
  }
  return result
}

function requirePatchKeys(
  value: Record<string, unknown>,
  allowed: Set<string>,
  prefix: string
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalid(`${prefix}.${key}`)
  }
}

function requireSettingsPatch(value: unknown): SettingsPatch {
  if (!isRecord(value)) invalid('patch')
  requirePatchKeys(value, PATCH_KEYS, 'patch')
  let serialized: string
  try {
    serialized = JSON.stringify(value)
  } catch {
    invalid('patch')
  }
  if (serialized.length > MAX_PATCH_BYTES) invalid('patch')

  const patch: SettingsPatch = {}
  if (value.download !== undefined) {
    if (!isRecord(value.download)) invalid('patch.download')
    requirePatchKeys(value.download, DOWNLOAD_PATCH_KEYS, 'patch.download')
    const download: NonNullable<SettingsPatch['download']> = {}
    const strategy = value.download.strategy
    if (strategy !== undefined) {
      if (strategy !== 'official' && strategy !== 'mirror' && strategy !== 'auto') {
        invalid('patch.download.strategy')
      }
      download.strategy = strategy
    }
    const readRange = (
      candidate: unknown,
      field: string,
      min: number,
      max: number
    ): number | undefined => {
      if (candidate === undefined) return undefined
      if (
        typeof candidate !== 'number' ||
        !Number.isInteger(candidate) ||
        candidate < min ||
        candidate > max
      ) {
        invalid(field)
      }
      return candidate
    }
    const concurrency = readRange(value.download.concurrency, 'patch.download.concurrency', 1, 32)
    if (concurrency !== undefined) download.concurrency = concurrency
    const bandwidthKiB = readRange(
      value.download.bandwidthKiB,
      'patch.download.bandwidthKiB',
      0,
      1_048_576
    )
    if (bandwidthKiB !== undefined) download.bandwidthKiB = bandwidthKiB
    const timeoutMs = readRange(
      value.download.timeoutMs,
      'patch.download.timeoutMs',
      5_000,
      300_000
    )
    if (timeoutMs !== undefined) download.timeoutMs = timeoutMs
    const retry = readRange(value.download.retry, 'patch.download.retry', 0, 5)
    if (retry !== undefined) download.retry = retry
    if (value.download.proxy !== undefined) {
      if (!isRecord(value.download.proxy)) invalid('patch.download.proxy')
      requirePatchKeys(value.download.proxy, PROXY_PATCH_KEYS, 'patch.download.proxy')
      const proxy: NonNullable<NonNullable<SettingsPatch['download']>['proxy']> = {}
      const mode = value.download.proxy.mode
      if (mode !== undefined) {
        if (mode !== 'none' && mode !== 'http') invalid('patch.download.proxy.mode')
        proxy.mode = mode
      }
      let host: string | undefined
      if (value.download.proxy.host !== undefined) {
        if (
          typeof value.download.proxy.host !== 'string' ||
          !HOST_PATTERN.test(value.download.proxy.host)
        ) {
          invalid('patch.download.proxy.host')
        }
        host = value.download.proxy.host
        proxy.host = host
      }
      let port: number | undefined
      if (value.download.proxy.port !== undefined) {
        const candidate = value.download.proxy.port
        if (
          typeof candidate !== 'number' ||
          !Number.isInteger(candidate) ||
          candidate < 1 ||
          candidate > 65535
        ) {
          invalid('patch.download.proxy.port')
        }
        port = candidate
        proxy.port = port
      }
      if (value.download.proxy.proxyRef !== undefined) {
        if (
          typeof value.download.proxy.proxyRef !== 'string' ||
          !PROXY_REF_PATTERN.test(value.download.proxy.proxyRef)
        ) {
          invalid('patch.download.proxy.proxyRef')
        }
        proxy.proxyRef = value.download.proxy.proxyRef
      }
      if (mode === 'none' && (host !== undefined || port !== undefined || proxy.proxyRef)) {
        invalid('patch.download.proxy')
      }
      download.proxy = proxy
    }
    patch.download = download
  }
  if (value.storage !== undefined) {
    if (!isRecord(value.storage)) invalid('patch.storage')
    requirePatchKeys(value.storage, STORAGE_PATCH_KEYS, 'patch.storage')
    const storage: NonNullable<SettingsPatch['storage']> = {}
    if (value.storage.autoCleanup !== undefined) {
      if (typeof value.storage.autoCleanup !== 'boolean') invalid('patch.storage.autoCleanup')
      storage.autoCleanup = value.storage.autoCleanup
    }
    if (value.storage.retentionDays !== undefined) {
      const days = value.storage.retentionDays
      if (
        typeof days !== 'number' ||
        !Number.isInteger(days) ||
        days < 1 ||
        days > 365
      ) {
        invalid('patch.storage.retentionDays')
      }
      storage.retentionDays = days
    }
    patch.storage = storage
  }
  if (value.java !== undefined) {
    if (!isRecord(value.java)) invalid('patch.java')
    requirePatchKeys(value.java, JAVA_PATCH_KEYS, 'patch.java')
    const mode = value.java.mode
    if (mode !== undefined && mode !== 'auto' && mode !== 'manual' && mode !== 'managed') {
      invalid('patch.java.mode')
    }
    let path: string | undefined
    if (value.java.path !== undefined) {
      path = requireString(value.java.path, 'patch.java.path', MAX_PATH_LENGTH)
      if (!isSafeJavaPathInput(path)) invalid('patch.java.path')
    }
    const runtimeId =
      value.java.runtimeId === undefined
        ? undefined
        : requireRuntimeId(value.java.runtimeId, 'patch.java.runtimeId')
    patch.java = {
      ...(mode !== undefined ? { mode } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(runtimeId !== undefined ? { runtimeId } : {})
    }
  }
  if (value.memory !== undefined) {
    if (!isRecord(value.memory)) invalid('patch.memory')
    requirePatchKeys(value.memory, MEMORY_PATCH_KEYS, 'patch.memory')
    const readMemory = (candidate: unknown, field: string): number | undefined => {
      if (candidate === undefined) return undefined
      if (
        typeof candidate !== 'number' ||
        !Number.isInteger(candidate) ||
        candidate < 256 ||
        candidate > 65536
      ) {
        invalid(field)
      }
      return candidate
    }
    const minMb = readMemory(value.memory.minMb, 'patch.memory.minMb')
    const maxMb = readMemory(value.memory.maxMb, 'patch.memory.maxMb')
    patch.memory = {
      ...(minMb !== undefined ? { minMb } : {}),
      ...(maxMb !== undefined ? { maxMb } : {})
    }
  }
  if (value.manualSteps !== undefined) {
    if (!isRecord(value.manualSteps)) invalid('patch.manualSteps')
    requirePatchKeys(value.manualSteps, MANUAL_STEP_PATCH_KEYS, 'patch.manualSteps')
    const confirmed = value.manualSteps.registrationConfirmed
    if (confirmed !== undefined && typeof confirmed !== 'boolean') {
      invalid('patch.manualSteps.registrationConfirmed')
    }
    patch.manualSteps = { ...(confirmed !== undefined ? { registrationConfirmed: confirmed } : {}) }
  }
  if (value.lastInstanceId !== undefined) {
    if (value.lastInstanceId === null) {
      patch.lastInstanceId = null
    } else if (
      typeof value.lastInstanceId === 'string' &&
      UUID_PATTERN.test(value.lastInstanceId)
    ) {
      patch.lastInstanceId = value.lastInstanceId
    } else {
      invalid('patch.lastInstanceId')
    }
  }
  return patch
}

function requireInstancePreferencesPatch(value: unknown): InstancePreferencesPatch {
  if (!isRecord(value) || Object.keys(value).length === 0) invalid('patch')
  requirePatchKeys(value, INSTANCE_PREFERENCE_KEYS, 'patch')
  const patch: InstancePreferencesPatch = {}
  if (value.memory !== undefined) {
    if (value.memory === null) {
      patch.memory = null
    } else {
      if (!isRecord(value.memory)) invalid('patch.memory')
      requirePatchKeys(value.memory, new Set(['minMb', 'maxMb']), 'patch.memory')
      const readMemory = (candidate: unknown, field: string): number => {
        if (
          typeof candidate !== 'number' ||
          !Number.isInteger(candidate) ||
          candidate < 256 ||
          candidate > 65536
        ) {
          invalid(field)
        }
        return candidate
      }
      const minMb = readMemory(value.memory.minMb, 'patch.memory.minMb')
      const maxMb = readMemory(value.memory.maxMb, 'patch.memory.maxMb')
      if (minMb > maxMb) invalid('patch.memory')
      patch.memory = { minMb, maxMb }
    }
  }
  if (value.window !== undefined) {
    if (value.window === null) {
      patch.window = null
    } else {
      if (!isRecord(value.window)) invalid('patch.window')
      requirePatchKeys(value.window, new Set(['width', 'height', 'fullscreen']), 'patch.window')
      const readSize = (candidate: unknown, field: string, min: number, max: number): number => {
        if (
          typeof candidate !== 'number' ||
          !Number.isInteger(candidate) ||
          candidate < min ||
          candidate > max
        ) {
          invalid(field)
        }
        return candidate
      }
      const width = readSize(value.window.width, 'patch.window.width', 320, 7680)
      const height = readSize(value.window.height, 'patch.window.height', 240, 4320)
      const window: { width: number; height: number; fullscreen?: boolean } = { width, height }
      if (value.window.fullscreen !== undefined) {
        if (typeof value.window.fullscreen !== 'boolean') invalid('patch.window.fullscreen')
        window.fullscreen = value.window.fullscreen
      }
      patch.window = window
    }
  }
  if (value.accountRef !== undefined) {
    if (value.accountRef === null) {
      patch.accountRef = null
    } else {
      patch.accountRef = requirePattern(value.accountRef, ACCOUNT_REF_PATTERN, 'patch.accountRef')
    }
  }
  return patch
}

function requireInstanceName(value: unknown, field = 'name'): string {
  const text = requireString(value, field, MAX_NAME_LENGTH)
  if (hasControlChars(text)) invalid(field)
  return text
}

function requireInstanceCopyInput(value: unknown): InstanceCopyInput {
  if (!isRecord(value)) invalid('input')
  requirePatchKeys(value, new Set(['name', 'includeSaves', 'includeScreenshots']), 'input')
  const input: InstanceCopyInput = {
    includeSaves: requireBoolean(value.includeSaves, 'input.includeSaves'),
    includeScreenshots: requireBoolean(value.includeScreenshots, 'input.includeScreenshots')
  }
  if (value.name !== undefined) input.name = requireInstanceName(value.name)
  return input
}

function requireInstanceBackupInput(value: unknown): InstanceBackupInput {
  if (!isRecord(value)) invalid('input')
  requirePatchKeys(value, new Set(['includeSaves', 'includeScreenshots']), 'input')
  return {
    includeSaves: requireBoolean(value.includeSaves, 'input.includeSaves'),
    includeScreenshots: requireBoolean(value.includeScreenshots, 'input.includeScreenshots')
  }
}

function requireArchiveFileName(value: unknown, field: string): string {
  const text = requirePattern(value, BACKUP_FILE_PATTERN, field)
  if (!isSafePathSegment(text)) invalid(field)
  return text
}

function requirePngFileName(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > CONTENT_FILE_NAME_MAX) {
    invalid('fileName')
  }
  if (value !== value.trim() || hasControlChars(value)) invalid('fileName')
  if (!isSafePathSegment(value) || !PNG_FILE_PATTERN.test(value)) invalid('fileName')
  return value
}

function requirePngFileNames(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) invalid('fileNames')
  return value.map((entry) => requirePngFileName(entry))
}

function requireServerInput(value: unknown): ServerInput {
  if (!isRecord(value)) invalid('input')
  requirePatchKeys(value, new Set(['name', 'ip']), 'input')
  const name = requireInstanceName(value.name, 'input.name')
  const ip = requirePattern(value.ip, SERVER_ADDRESS_PATTERN, 'input.ip')
  return { name, ip }
}

function requireServerIndex(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 1000
  ) {
    invalid('index')
  }
  return value
}

function requireIssuerUrl(value: unknown): string {
  const text = requireString(value, 'url', 2048)
  if (hasControlChars(text)) invalid('url')
  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    return invalid('url')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') invalid('url')
  return text
}

function assertTrustedSender(event: IpcMainInvokeEvent, window: BrowserWindow | null): void {
  if (!window || window.isDestroyed()) invalid('sender')
  if (event.sender !== window.webContents) invalid('sender')
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) invalid('frame')
}

export function registerIpc(context: IpcContext): IpcRegistration {
  const { service, getWindow } = context
  const channels: string[] = []

  function handle<T>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, args: unknown[]) => Promise<T> | T
  ): void {
    channels.push(channel)
    ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
      try {
        assertTrustedSender(event, getWindow())
        return { ok: true, value: await handler(event, args) }
      } catch (error) {
        return { ok: false, error: sanitizeIpcError(error) }
      }
    })
  }

  handle(IPC.appGetInfo, () => service.getAppInfo())
  handle(IPC.appOpenLink, (_event, [linkId]) => service.openLink(requireLinkId(linkId)))
  handle(IPC.settingsGet, () => service.getSettings())
  handle(IPC.settingsUpdate, (_event, [patch]) =>
    service.updateSettings(requireSettingsPatch(patch))
  )
  handle(IPC.javaScan, () => service.scanJava())
  handle(IPC.javaSelect, (_event, [selection]) =>
    service.selectJava(requireJavaSelection(selection))
  )
  handle(IPC.javaInstall, () => service.installJava())
  handle(IPC.authGetSession, () => service.getSession())
  handle(IPC.authGetProfileTextures, (_event, [profileId]) =>
    service.getProfileTextures(requirePattern(profileId, PROFILE_ID_PATTERN, 'profileId'))
  )
  handle(IPC.authLogin, (_event, [input]) => {
    const login = requireLoginInput(input)
    return service.login(login.username, login.password)
  })
  handle(IPC.authSelectProfile, (_event, [profileId]) =>
    service.selectProfile(requirePattern(profileId, PROFILE_ID_PATTERN, 'profileId'))
  )
  handle(IPC.authRestore, () => service.restoreSession())
  handle(IPC.authLogout, () => service.logout())
  handle(IPC.authSwitchAccount, (_event, [accountKey]) =>
    service.switchAccount(requirePattern(accountKey, ACCOUNT_KEY_PATTERN, 'accountKey'))
  )
  handle(IPC.authRemoveAccount, (_event, [accountKey]) =>
    service.removeAccount(requirePattern(accountKey, ACCOUNT_KEY_PATTERN, 'accountKey'))
  )
  handle(IPC.authlibInjectorGetStatus, () => service.getAuthlibInjectorStatus())
  handle(IPC.authlibInjectorCheckMetadata, () => service.checkAuthlibInjectorMetadata())
  handle(IPC.authlibInjectorRepair, () => service.repairAuthlibInjector())
  handle(IPC.instancesList, () => service.listInstances())
  handle(IPC.rootsList, () => service.listRoots())
  handle(IPC.rootsChooseAndRegister, () => service.chooseAndRegisterRoot(getWindow() ?? undefined))
  handle(IPC.rootsScanImport, (_event, [rootId]) => service.scanRootImport(requireRootId(rootId)))
  handle(IPC.rootsPlanImport, (_event, [rootId, relativePaths]) =>
    service.planRootImport(requireRootId(rootId), requireRelativePaths(relativePaths))
  )
  handle(IPC.rootsCommitImport, (_event, [planId]) => service.commitRootImport(requirePlanId(planId)))
  handle(IPC.rootsPlanMigration, (_event, [rootId]) =>
    service.planRootMigration(requireRootId(rootId))
  )
  handle(IPC.rootsMigrate, (_event, [planId]) => service.migrateRoot(requirePlanId(planId)))
  handle(IPC.storageUsage, () => service.storageUsage())
  handle(IPC.storagePlanCleanup, () => service.planStorageCleanup())
  handle(IPC.storageCleanup, (_event, [planId]) => service.cleanupStorage(requirePlanId(planId)))
  handle(IPC.networkSetProxy, (_event, [input]) => service.setProxy(requireProxyInput(input)))
  handle(IPC.environmentGetStatus, () => service.getEnvironmentInfo())
  handle(IPC.resourcesCapabilities, () => service.resourceCapabilities())
  handle(IPC.resourcesSearch, (_event, [query]) =>
    service.searchResources(requireResourceQuery(query))
  )
  handle(IPC.resourcesGetProject, (_event, [provider, projectId, kind]) =>
    service.getResourceProject(
      requireResourceProvider(provider),
      requireResourceId(projectId, 'projectId'),
      requireResourceKind(kind)
    )
  )
  handle(IPC.resourcesListVersions, (_event, [provider, projectId, kind, gameVersion, loader]) =>
    service.listResourceVersions(
      requireResourceProvider(provider),
      requireResourceId(projectId, 'projectId'),
      requireResourceKind(kind),
      gameVersion === undefined ? undefined : requireGameVersion(gameVersion),
      loader === undefined ? undefined : requireResourceId(loader, 'loader')
    )
  )
  handle(IPC.resourcesPlanInstall, (_event, [request]) =>
    service.planResourceInstall(requireInstallPlanRequest(request))
  )
  handle(IPC.resourcesCommitInstall, (_event, [request]) =>
    service.commitResourceInstall(requireInstallCommitRequest(request))
  )
  handle(IPC.resourcesCheckUpdates, (_event, [instanceId]) =>
    service.checkResourceUpdates(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.resourcesInstallModpack, (_event, [input]) =>
    service.installModpack(requireModpackInput(input))
  )
  handle(IPC.resourcesPrepareModpack, (_event, [input]) =>
    service.prepareModpack(requireModpackInput(input))
  )
  handle(IPC.resourcesProvideModpackFiles, (_event, [preparationId]) =>
    service.provideModpackFiles(
      requirePattern(preparationId, UUID_PATTERN, 'preparationId'),
      getWindow() ?? undefined
    )
  )
  handle(IPC.instancesGet, (_event, [instanceId]) =>
    service.getInstance(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesCatalogGames, () => service.listGameCatalog())
  handle(IPC.instancesCatalogLoaders, (_event, [minecraftVersion, loader]) =>
    service.listLoaderCatalog(requireGameVersion(minecraftVersion), requireLoaderType(loader))
  )
  handle(IPC.instancesCreate, (_event, [input]) =>
    service.createInstance(requireCreateInstanceInput(input))
  )
  handle(IPC.instancesImportLocal, () => service.importLocal(getWindow() ?? undefined))
  handle(IPC.instancesInstallFeatured, () => service.installFeatured())
  handle(IPC.instancesDelete, (_event, [instanceId]) =>
    service.deleteInstance(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesLaunch, (_event, [instanceId]) =>
    service.launch(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesScanJava, (_event, [instanceId, selection]) =>
    service.scanInstanceJava(
      requireUuid(instanceId, 'instanceId'),
      selection === undefined ? undefined : requireJavaSelection(selection)
    )
  )
  handle(IPC.instancesSelectJava, (_event, [instanceId, selection]) =>
    service.selectInstanceJava(
      requireUuid(instanceId, 'instanceId'),
      requireJavaSelection(selection)
    )
  )
  handle(IPC.instancesInstallJava, (_event, [instanceId]) =>
    service.installInstanceJava(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesListMods, (_event, [instanceId]) =>
    service.listInstanceMods(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesSetModEnabled, (_event, [instanceId, fileName, enabled]) =>
    service.setInstanceModEnabled(
      requireUuid(instanceId, 'instanceId'),
      requireModFileName(fileName),
      requireBoolean(enabled, 'enabled')
    )
  )
  handle(IPC.instancesDeleteMod, (_event, [instanceId, fileName]) =>
    service.deleteInstanceMod(requireUuid(instanceId, 'instanceId'), requireModFileName(fileName))
  )
  handle(IPC.instancesImportMods, (_event, [instanceId]) =>
    service.importInstanceMods(requireUuid(instanceId, 'instanceId'), getWindow() ?? undefined)
  )
  handle(IPC.instancesListResourcePacks, (_event, [instanceId]) =>
    service.listInstanceResourcePacks(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesImportResourcePacks, (_event, [instanceId]) =>
    service.importInstanceResourcePacks(
      requireUuid(instanceId, 'instanceId'),
      getWindow() ?? undefined
    )
  )
  handle(IPC.instancesDeleteResourcePack, (_event, [instanceId, fileName]) =>
    service.deleteInstanceResourcePack(
      requireUuid(instanceId, 'instanceId'),
      requireZipFileName(fileName)
    )
  )
  handle(IPC.instancesListShaderPacks, (_event, [instanceId]) =>
    service.listInstanceShaderPacks(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesImportShaderPacks, (_event, [instanceId]) =>
    service.importInstanceShaderPacks(
      requireUuid(instanceId, 'instanceId'),
      getWindow() ?? undefined
    )
  )
  handle(IPC.instancesDeleteShaderPack, (_event, [instanceId, fileName]) =>
    service.deleteInstanceShaderPack(
      requireUuid(instanceId, 'instanceId'),
      requireZipFileName(fileName)
    )
  )
  handle(IPC.instancesOpenContentFolder, (_event, [instanceId, kind]) =>
    service.openInstanceContentFolder(
      requireUuid(instanceId, 'instanceId'),
      requireContentKind(kind)
    )
  )
  handle(IPC.instancesRevealContentFile, (_event, [instanceId, kind, fileName]) => {
    const dirKind = requireContentKind(kind)
    return service.revealInstanceContentFile(
      requireUuid(instanceId, 'instanceId'),
      dirKind,
      dirKind === 'mods' ? requireModFileName(fileName) : requireZipFileName(fileName)
    )
  })
  handle(IPC.instancesRename, (_event, [instanceId, name]) =>
    service.renameInstance(requireUuid(instanceId, 'instanceId'), requireInstanceName(name))
  )
  handle(IPC.instancesUpdatePreferences, (_event, [instanceId, patch]) =>
    service.updateInstancePreferences(
      requireUuid(instanceId, 'instanceId'),
      requireInstancePreferencesPatch(patch)
    )
  )
  handle(IPC.instancesCopyPreview, (_event, [instanceId, input]) =>
    service.previewInstanceCopy(
      requireUuid(instanceId, 'instanceId'),
      requireInstanceCopyInput(input)
    )
  )
  handle(IPC.instancesCopy, (_event, [instanceId, input]) =>
    service.copyInstance(requireUuid(instanceId, 'instanceId'), requireInstanceCopyInput(input))
  )
  handle(IPC.instancesBackup, (_event, [instanceId, input]) =>
    service.backupInstance(requireUuid(instanceId, 'instanceId'), requireInstanceBackupInput(input))
  )
  handle(IPC.instancesListBackups, (_event, [instanceId]) =>
    service.listInstanceBackups(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesRestorePreview, (_event, [instanceId, backupId]) =>
    service.previewInstanceRestore(
      requireUuid(instanceId, 'instanceId'),
      requireArchiveFileName(backupId, 'backupId')
    )
  )
  handle(IPC.instancesRestore, (_event, [instanceId, backupId, name]) =>
    service.restoreInstance(
      requireUuid(instanceId, 'instanceId'),
      requireArchiveFileName(backupId, 'backupId'),
      name === undefined ? undefined : requireInstanceName(name)
    )
  )
  handle(IPC.contentListWorlds, (_event, [instanceId]) =>
    service.listInstanceWorlds(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.contentBackupWorld, (_event, [instanceId, worldId]) =>
    service.backupInstanceWorld(
      requireUuid(instanceId, 'instanceId'),
      requireResourceId(worldId, 'worldId')
    )
  )
  handle(IPC.contentListWorldBackups, (_event, [instanceId]) =>
    service.listInstanceWorldBackups(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.contentRestoreWorld, (_event, [instanceId, backupFileName]) =>
    service.restoreInstanceWorld(
      requireUuid(instanceId, 'instanceId'),
      requireArchiveFileName(backupFileName, 'backupFileName')
    )
  )
  handle(IPC.contentDeleteWorld, (_event, [instanceId, worldId, createBackup]) =>
    service.deleteInstanceWorld(
      requireUuid(instanceId, 'instanceId'),
      requireResourceId(worldId, 'worldId'),
      requireBoolean(createBackup, 'createBackup')
    )
  )
  handle(IPC.contentListScreenshots, (_event, [instanceId]) =>
    service.listInstanceScreenshots(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.contentReadScreenshot, (_event, [instanceId, fileName]) =>
    service.readInstanceScreenshot(
      requireUuid(instanceId, 'instanceId'),
      requirePngFileName(fileName)
    )
  )
  handle(IPC.contentExportScreenshots, (_event, [instanceId, fileNames]) =>
    service.exportInstanceScreenshots(
      requireUuid(instanceId, 'instanceId'),
      requirePngFileNames(fileNames),
      getWindow() ?? undefined
    )
  )
  handle(IPC.contentListServers, (_event, [instanceId]) =>
    service.listInstanceServers(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.contentAddServer, (_event, [instanceId, input]) =>
    service.addInstanceServer(requireUuid(instanceId, 'instanceId'), requireServerInput(input))
  )
  handle(IPC.contentUpdateServer, (_event, [instanceId, index, input]) =>
    service.updateInstanceServer(
      requireUuid(instanceId, 'instanceId'),
      requireServerIndex(index),
      requireServerInput(input)
    )
  )
  handle(IPC.contentRemoveServer, (_event, [instanceId, index]) =>
    service.removeInstanceServer(requireUuid(instanceId, 'instanceId'), requireServerIndex(index))
  )
  handle(IPC.contentPingServer, (_event, [instanceId, index]) =>
    service.pingInstanceServer(requireUuid(instanceId, 'instanceId'), requireServerIndex(index))
  )
  handle(IPC.accountsListProviders, () => service.listAuthProviders())
  handle(IPC.accountsListIssuers, () => service.listIssuers())
  handle(IPC.accountsAddIssuer, (_event, [url]) => service.addIssuer(requireIssuerUrl(url)))
  handle(IPC.accountsRemoveIssuer, (_event, [issuerId]) =>
    service.removeIssuer(requirePattern(issuerId, UUID_PATTERN, 'issuerId'))
  )
  handle(IPC.accountsList, () => service.listAccounts())
  handle(IPC.accountsSelect, (_event, [accountKey]) =>
    service.selectAccount(requireUuid(accountKey, 'accountKey'))
  )
  handle(IPC.accountsRemove, (_event, [accountKey]) =>
    service.removeAccountEntry(requireUuid(accountKey, 'accountKey'))
  )
  handle(IPC.accountsBeginDeviceLogin, () => service.beginDeviceLogin())
  handle(IPC.accountsPollDeviceLogin, (_event, [operationId]) =>
    service.pollDeviceLogin(requirePattern(operationId, UUID_PATTERN, 'operationId'))
  )
  handle(IPC.accountsCancelLogin, (_event, [operationId]) => {
    service.cancelDeviceLogin(requirePattern(operationId, UUID_PATTERN, 'operationId'))
  })
  handle(IPC.diagnosticsAnalyze, (_event, [instanceId]) =>
    service.analyzeDiagnostics(
      instanceId === undefined ? undefined : requireUuid(instanceId, 'instanceId')
    )
  )
  handle(IPC.diagnosticsPlanRepair, (_event, [instanceId]) =>
    service.planInstanceRepair(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.diagnosticsApplyRepair, (_event, [planId]) =>
    service.applyInstanceRepair(requirePattern(planId, UUID_PATTERN, 'planId'))
  )
  handle(IPC.gameGetRun, () => service.getRun())
  handle(IPC.tasksList, () => service.listTasks())
  handle(IPC.tasksGet, (_event, [taskId]) => service.getTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.tasksCancel, (_event, [taskId]) => service.cancelTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.tasksRetry, (_event, [taskId]) => service.retryTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.tasksRemove, (_event, [taskId]) => service.removeTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.onboardingGetStatus, () => service.getOnboarding())
  handle(IPC.onboardingConfirmManualStep, (_event, [step]) =>
    service.confirmManualStep(requireManualStep(step))
  )
  handle(IPC.diagnosticsExport, () => service.exportDiagnostics(getWindow() ?? undefined))
  handle(IPC.updatesCheck, () => service.checkUpdates())
  handle(IPC.updatesDownload, () => service.downloadUpdate())
  handle(IPC.updatesOpenDownload, () => service.openDownload())

  return {
    dispose(): void {
      for (const channel of channels) ipcMain.removeHandler(channel)
      channels.length = 0
    }
  }
}
