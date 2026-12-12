import type { ResourceKind, ResourceProviderId } from '../../shared/dto-capabilities'
import {
  RESOURCE_KINDS,
  RESOURCE_PROVIDER_IDS
} from '../../shared/dto-capabilities'
import { businessError } from '../../shared/errors'
import { isSafePathSegment, isSafeRelativePath } from '../../shared/paths'
import { quarantineFile, readJsonFile, writeJsonAtomic } from '../fs/atomic'

export const RESOURCE_LOCK_SCHEMA_VERSION = 1

const SHA1_PATTERN = /^[0-9a-f]{40}$/i
const SHA256_PATTERN = /^[0-9a-f]{64}$/i
const SHA512_PATTERN = /^[0-9a-f]{128}$/i
const MAX_ID_LENGTH = 200
const MAX_FILE_NAME_LENGTH = 200
const MAX_RELATIVE_PATH_LENGTH = 1024
const MAX_SOURCE_URL_LENGTH = 2048

/** One installed resource file tracked by the per-instance lock. */
export interface ResourceLockEntry {
  kind: ResourceKind
  provider: ResourceProviderId
  projectId: string
  versionId: string
  versionNumber?: string
  fileName: string
  relativePath: string
  sha1?: string
  sha512?: string
  sha256: string
  sizeBytes: number
  sourceUrl?: string
  installedAt: string
  primary?: boolean
}

export interface ResourceLock {
  schemaVersion: 1
  instanceRevision: number
  updatedAt: string
  entries: ResourceLockEntry[]
}

export interface ResourceLockSnapshot {
  lock: ResourceLock
  /** The file was unreadable as JSON or failed schema validation and was quarantined. */
  corrupt: boolean
  quarantinedPath?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeHash(value: unknown, pattern: RegExp): string | undefined {
  if (typeof value !== 'string' || !pattern.test(value)) return undefined
  return value.toLowerCase()
}

function isValidDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function isValidId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
}

function isValidSourceUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_SOURCE_URL_LENGTH) {
    return false
  }
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function parseEntry(value: unknown): ResourceLockEntry | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.kind !== 'string' || !RESOURCE_KINDS.includes(value.kind as ResourceKind)) {
    return undefined
  }
  if (
    typeof value.provider !== 'string' ||
    !RESOURCE_PROVIDER_IDS.includes(value.provider as ResourceProviderId)
  ) {
    return undefined
  }
  if (!isValidId(value.projectId) || !isValidId(value.versionId)) return undefined
  if (!isValidDate(value.installedAt)) return undefined
  if (
    typeof value.fileName !== 'string' ||
    value.fileName.length === 0 ||
    value.fileName.length > MAX_FILE_NAME_LENGTH ||
    !isSafePathSegment(value.fileName)
  ) {
    return undefined
  }
  if (
    typeof value.relativePath !== 'string' ||
    value.relativePath.length === 0 ||
    value.relativePath.length > MAX_RELATIVE_PATH_LENGTH ||
    !isSafeRelativePath(value.relativePath)
  ) {
    return undefined
  }
  const sha256 = normalizeHash(value.sha256, SHA256_PATTERN)
  if (!sha256) return undefined
  if (
    typeof value.sizeBytes !== 'number' ||
    !Number.isInteger(value.sizeBytes) ||
    value.sizeBytes < 0
  ) {
    return undefined
  }
  if (
    value.versionNumber !== undefined &&
    (typeof value.versionNumber !== 'string' || value.versionNumber.length > MAX_ID_LENGTH)
  ) {
    return undefined
  }
  if (value.primary !== undefined && typeof value.primary !== 'boolean') return undefined
  if (value.sourceUrl !== undefined && !isValidSourceUrl(value.sourceUrl)) return undefined
  const entry: ResourceLockEntry = {
    kind: value.kind as ResourceKind,
    provider: value.provider as ResourceProviderId,
    projectId: value.projectId,
    versionId: value.versionId,
    fileName: value.fileName,
    relativePath: value.relativePath,
    sha256,
    sizeBytes: value.sizeBytes,
    installedAt: value.installedAt
  }
  const sha1 = normalizeHash(value.sha1, SHA1_PATTERN)
  if (sha1) entry.sha1 = sha1
  const sha512 = normalizeHash(value.sha512, SHA512_PATTERN)
  if (sha512) entry.sha512 = sha512
  if (typeof value.versionNumber === 'string') entry.versionNumber = value.versionNumber
  if (typeof value.sourceUrl === 'string') entry.sourceUrl = value.sourceUrl
  if (typeof value.primary === 'boolean') entry.primary = value.primary
  return entry
}

/** Strict schema validation shared by read and write so a corrupt file is never trusted. */
export function parseResourceLock(value: unknown): ResourceLock | undefined {
  if (!isRecord(value)) return undefined
  if (value.schemaVersion !== RESOURCE_LOCK_SCHEMA_VERSION) return undefined
  if (
    typeof value.instanceRevision !== 'number' ||
    !Number.isInteger(value.instanceRevision) ||
    value.instanceRevision < 0
  ) {
    return undefined
  }
  if (!isValidDate(value.updatedAt)) return undefined
  if (!Array.isArray(value.entries)) return undefined
  const entries: ResourceLockEntry[] = []
  const seenPaths = new Set<string>()
  for (const item of value.entries) {
    const entry = parseEntry(item)
    if (!entry) return undefined
    // Two entries for one target path cannot both describe the installed file.
    const key = entry.relativePath.toLowerCase()
    if (seenPaths.has(key)) return undefined
    seenPaths.add(key)
    entries.push(entry)
  }
  return {
    schemaVersion: RESOURCE_LOCK_SCHEMA_VERSION,
    instanceRevision: value.instanceRevision,
    updatedAt: value.updatedAt,
    entries
  }
}

export function createEmptyResourceLock(): ResourceLock {
  return {
    schemaVersion: RESOURCE_LOCK_SCHEMA_VERSION,
    instanceRevision: 0,
    updatedAt: new Date(0).toISOString(),
    entries: []
  }
}

/**
 * Reads the per-instance resource lock. A corrupt file never crashes the
 * caller: it is quarantined next to the original and an empty lock is
 * returned with `corrupt: true` so the caller can warn and rebuild it.
 */
export async function readResourceLock(filePath: string): Promise<ResourceLockSnapshot> {
  const result = await readJsonFile(filePath)
  if (result.ok) {
    const parsed = parseResourceLock(result.value)
    if (parsed) return { lock: parsed, corrupt: false }
  } else if (result.reason === 'read-error') {
    throw businessError('IO_ERROR', {
      message: '读取资源锁定清单失败，请检查文件权限。',
      context: { reason: result.error.name }
    })
  }
  if (result.ok || result.reason === 'corrupt') {
    // Parsed but schema-invalid content is as untrustworthy as invalid JSON and
    // is preserved for diagnosis instead of being silently overwritten.
    const quarantinedPath = await quarantineFile(filePath).catch(() => undefined)
    return {
      lock: createEmptyResourceLock(),
      corrupt: true,
      ...(quarantinedPath ? { quarantinedPath } : {})
    }
  }
  return { lock: createEmptyResourceLock(), corrupt: false }
}

export async function writeResourceLock(filePath: string, lock: ResourceLock): Promise<void> {
  const parsed = parseResourceLock(lock)
  if (!parsed) {
    throw businessError('INVALID_INPUT', {
      message: '资源锁定清单内容无效，已拒绝写入。',
      context: { field: 'entries' }
    })
  }
  await writeJsonAtomic(filePath, parsed)
}

function samePath(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

/** Adds or replaces entries by target path, keeping the list free of duplicates. */
export function upsertEntries(
  lock: ResourceLock,
  entries: readonly ResourceLockEntry[]
): ResourceLock {
  if (entries.length === 0) return lock
  const incoming = new Map<string, ResourceLockEntry>()
  for (const entry of entries) incoming.set(entry.relativePath.toLowerCase(), entry)
  const retained = lock.entries.filter(
    (entry) => !incoming.has(entry.relativePath.toLowerCase())
  )
  return { ...lock, entries: [...retained, ...incoming.values()] }
}

export function removeEntry(lock: ResourceLock, relativePath: string): ResourceLock {
  return {
    ...lock,
    entries: lock.entries.filter((entry) => !samePath(entry.relativePath, relativePath))
  }
}

/** Finds an entry by target path first, then by project ID. */
export function findEntry(lock: ResourceLock, key: string): ResourceLockEntry | undefined {
  const byPath = lock.entries.find((entry) => samePath(entry.relativePath, key))
  if (byPath) return byPath
  return lock.entries.find((entry) => entry.projectId === key)
}
