import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rm, unlink } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import type {
  DiagnosticActionId,
  DiagnosticReport,
  RepairAction,
  RepairPlan
} from '../../shared/dto-capabilities'
import type { InstanceRecord } from '../../shared/dto'
import { businessError, isBusinessError } from '../../shared/errors'
import {
  hasControlChars,
  isAbsolutePath,
  isSafePathSegment,
  isSafeRelativePath
} from '../../shared/paths'
import { readJsonFile, writeJsonAtomic } from '../fs/atomic'
import { hashFile } from '../fs/hash'

export const REPAIR_PLAN_TTL_MS = 10 * 60 * 1000
export const MAX_MOD_FILES = 100
export const REPAIR_JOURNAL_FILE = 'journal.json'

const MAX_LOCKED_FILES = 5000
const RESOURCE_LOCK_MAX_BYTES = 4 * 1024 * 1024
const MAX_RELATIVE_PATH_LENGTH = 512
const MAX_MOD_NAME_LENGTH = 200

/** DTO `RepairAction.actionId` only carries the action ids a plan can express. */
const REPAIR_ACTION_IDS: readonly RepairAction['actionId'][] = [
  'install-java',
  'choose-java',
  'relogin',
  'retry-download',
  'verify-files'
]

const REPAIR_ACTION_DESCRIPTIONS: Record<RepairAction['actionId'], string> = {
  'install-java': '安装或更新 Java 运行时',
  'choose-java': '选择已有的 Java 运行时',
  relogin: '重新登录当前账号',
  'retry-download': '重试受管文件下载',
  'verify-files': '校验受管文件并隔离损坏文件'
}

const USER_CONTENT_ROOTS = new Set(['saves', 'screenshots', 'config', 'defaultconfigs'])
const USER_CONTENT_FILES = new Set([
  'options.txt',
  'optionsof.txt',
  'servers.dat',
  'usercache.json'
])

export interface RepairPlanOptions {
  instance: InstanceRecord
  report: DiagnosticReport
  actions: DiagnosticActionId[]
  now?: () => Date
}

export interface RepairResultSkipped {
  action: DiagnosticActionId
  reason: string
}

export interface FileRepairResult {
  done: DiagnosticActionId[]
  skipped: RepairResultSkipped[]
  modsDisabled: string[]
  filesQuarantined: string[]
}

export interface ExecuteFileRepairOptions {
  instance: InstanceRecord
  plan: RepairPlan
  /**
   * Absolute instance directory (the parent of `.minecraft`). When omitted the
   * launcher data layout `<dataRoot>/instances/<id>` is derived from trashDir.
   */
  instanceDir?: string
  /** `mods/*.jar` basenames selected by the user for disabling. */
  selectedModFiles?: string[]
  trashDir: string
  signal?: AbortSignal
  now?: () => Date
}

export interface RepairJournalEntry {
  action: 'disable-mod' | 'verify-files'
  source: string
  target: string
  relativePath: string
}

export interface RepairJournal {
  schemaVersion: 1
  planId: string
  instanceId: string
  revision: number
  createdAt: string
  entries: RepairJournalEntry[]
}

export interface RepairRecheckSummary {
  improved: boolean
  resolvedFindingIds: string[]
  remainingFindingIds: string[]
  newFindingIds: string[]
}

function isRepairActionId(value: DiagnosticActionId): value is RepairAction['actionId'] {
  return (REPAIR_ACTION_IDS as readonly string[]).includes(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidInput(field: string): never {
  throw businessError('INVALID_INPUT', { context: { field } })
}

/**
 * Builds a repair plan bound to the instance revision. Only actions allowed by
 * the report findings may be requested. `disable-mod` is accepted when allowed
 * but cannot be represented in the DTO's RepairAction union (which has no such
 * actionId); it is therefore executed through explicit `selectedModFiles` in
 * executeFileRepair with the plan's revision/expiry guard still in force.
 */
export function createRepairPlan(options: RepairPlanOptions): RepairPlan {
  const now = options.now ?? (() => new Date())
  if (!options.report || !Array.isArray(options.report.findings)) {
    invalidInput('report')
  }
  if (!Array.isArray(options.actions) || options.actions.length === 0) {
    invalidInput('actions')
  }
  const requested: DiagnosticActionId[] = []
  for (const action of options.actions) {
    if (typeof action !== 'string') invalidInput('actions')
    if (!requested.includes(action)) requested.push(action)
  }

  const allowed = new Set<DiagnosticActionId>()
  for (const finding of options.report.findings) {
    for (const action of finding.actions) allowed.add(action.actionId)
  }
  for (const action of requested) {
    if (!allowed.has(action)) {
      throw businessError('REPAIR_NOT_APPLICABLE', {
        message: `修复动作 ${action} 不适用于当前诊断结果。`,
        context: { action }
      })
    }
  }

  const createdAt = now()
  if (!Number.isFinite(createdAt.getTime())) invalidInput('now')
  const expiresAt = new Date(createdAt.getTime() + REPAIR_PLAN_TTL_MS)
  const actions: RepairAction[] = requested.filter(isRepairActionId).map((actionId) => ({
    actionId,
    description: REPAIR_ACTION_DESCRIPTIONS[actionId],
    files: [],
    requiresBackup: actionId === 'verify-files'
  }))

  return {
    planId: randomUUID(),
    instanceId: options.instance.id,
    revision: options.instance.revision,
    ...(options.report.runId ? { runId: options.report.runId } : {}),
    actions,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString()
  }
}

/** Rejects stale or expired plans before any file is touched. */
export function assertRepairPlan(
  plan: RepairPlan,
  instance: InstanceRecord,
  now: () => Date = () => new Date()
): void {
  if (!plan || plan.instanceId !== instance.id || plan.revision !== instance.revision) {
    throw businessError('REPAIR_NOT_APPLICABLE', {
      message: '实例信息已变化，请重新分析后再修复。'
    })
  }
  const expiresAt = Date.parse(plan.expiresAt)
  if (!Number.isFinite(expiresAt)) {
    throw businessError('REPAIR_NOT_APPLICABLE', {
      message: '修复计划无效，请重新分析。'
    })
  }
  if (now().getTime() >= expiresAt) {
    throw businessError('REPAIR_PLAN_EXPIRED')
  }
}

function cancelledError(journalPath?: string): ReturnType<typeof businessError> {
  return businessError('TASK_CANCELLED', {
    message: '修复已取消；已移动的文件记录在修复日志中，可稍后恢复。',
    ...(journalPath ? { context: { journal: journalPath } } : {})
  })
}

function normalizeSelectedModFiles(value: string[] | undefined): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_MOD_FILES) invalidInput('selectedModFiles')
  const names = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') invalidInput('selectedModFiles')
    const name = item.trim()
    if (
      name !== item ||
      name.length === 0 ||
      name.length > MAX_MOD_NAME_LENGTH ||
      !name.toLowerCase().endsWith('.jar') ||
      name.toLowerCase() === '.jar' ||
      !isSafePathSegment(name)
    ) {
      invalidInput('selectedModFiles')
    }
    if (names.has(name)) invalidInput('selectedModFiles')
    names.add(name)
  }
  return [...names]
}

async function resolveInstanceDir(options: ExecuteFileRepairOptions): Promise<string> {
  if (options.instanceDir !== undefined) {
    if (
      typeof options.instanceDir !== 'string' ||
      !isAbsolutePath(options.instanceDir) ||
      hasControlChars(options.instanceDir)
    ) {
      invalidInput('instanceDir')
    }
    const info = await lstat(options.instanceDir).catch(() => undefined)
    if (!info?.isDirectory()) {
      throw businessError('INSTANCE_INVALID', { message: '实例目录不存在或不可用。' })
    }
    return options.instanceDir
  }
  if (
    typeof options.instance.directory === 'string' &&
    isAbsolutePath(options.instance.directory)
  ) {
    return options.instance.directory
  }
  // Default launcher layout: <dataRoot>/trash and <dataRoot>/instances/<id>.
  const derived = join(dirname(options.trashDir), 'instances', options.instance.id)
  const info = await lstat(derived).catch(() => undefined)
  if (!info?.isDirectory()) {
    throw businessError('INVALID_INPUT', {
      message: '缺少实例目录，无法执行文件修复。',
      context: { field: 'instanceDir' }
    })
  }
  return derived
}

interface LockedFile {
  relativePath: string
  sha256?: string
}

function normalizeSha256(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim().toLowerCase()
  return /^[0-9a-f]{64}$/.test(normalized) ? normalized : undefined
}

function extractSha256(entry: Record<string, unknown>): string | undefined {
  const direct =
    normalizeSha256(entry.sha256) ??
    normalizeSha256(entry.localSha256) ??
    normalizeSha256(entry.local_sha256) ??
    normalizeSha256(entry.hash)
  if (direct) return direct
  for (const key of ['hashes', 'upstreamHashes', 'upstream_hashes']) {
    const hashes = entry[key]
    if (isRecord(hashes)) {
      const nested = normalizeSha256(hashes.sha256) ?? normalizeSha256(hashes.SHA256)
      if (nested) return nested
    }
  }
  return undefined
}

function normalizeLockRelativePath(raw: string): string | undefined {
  if (hasControlChars(raw)) return undefined
  let value = raw.trim().replace(/\\/g, '/')
  while (value.startsWith('./')) value = value.slice(2)
  if (value.toLowerCase().startsWith('.minecraft/')) {
    value = value.slice('.minecraft/'.length)
  }
  if (value.length === 0 || value.length > MAX_RELATIVE_PATH_LENGTH || !isSafeRelativePath(value)) {
    return undefined
  }
  return value
}

function lockEntryList(parsed: unknown): unknown[] | undefined {
  if (Array.isArray(parsed)) return parsed
  if (!isRecord(parsed)) return undefined
  for (const key of ['entries', 'files', 'resources', 'artifacts']) {
    const value = parsed[key]
    if (Array.isArray(value)) return value
    if (isRecord(value)) {
      return Object.entries(value).map(([relativePath, item]) =>
        isRecord(item) ? { relativePath, ...item } : { relativePath }
      )
    }
  }
  // Direct map keyed by relative path.
  const mapped = Object.entries(parsed).filter(
    ([key, item]) => isRecord(item) && (key.includes('/') || key.includes('\\'))
  )
  return mapped.length > 0
    ? mapped.map(([relativePath, item]) => ({ relativePath, ...(item as Record<string, unknown>) }))
    : undefined
}

function extractLockedFiles(parsed: unknown): LockedFile[] | null {
  const entries = lockEntryList(parsed)
  if (!entries) return null
  const files: LockedFile[] = []
  const seen = new Set<string>()
  for (const entry of entries) {
    if (files.length >= MAX_LOCKED_FILES) break
    if (!isRecord(entry)) continue
    const rawPath = [entry.relativePath, entry.path, entry.fileName, entry.file].find(
      (value): value is string => typeof value === 'string'
    )
    if (!rawPath) continue
    const relativePath = normalizeLockRelativePath(rawPath)
    if (!relativePath || seen.has(relativePath)) continue
    seen.add(relativePath)
    files.push({ relativePath, sha256: extractSha256(entry) })
  }
  return files
}

/** `undefined` = no usable lock, `null` = corrupt lock, array = entries. */
async function readLockedFiles(lockPath: string): Promise<LockedFile[] | null | undefined> {
  const info = await lstat(lockPath).catch(() => undefined)
  if (!info?.isFile()) return undefined
  if (info.size > RESOURCE_LOCK_MAX_BYTES) return null
  let raw: string
  try {
    raw = await readFile(lockPath, 'utf8')
  } catch {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  return extractLockedFiles(parsed)
}

function isUserContentPath(relativePath: string): boolean {
  const segments = relativePath.split('/')
  const first = (segments[0] ?? '').toLowerCase()
  if (USER_CONTENT_ROOTS.has(first)) return true
  return segments.length === 1 && USER_CONTENT_FILES.has(first)
}

function resolveManagedPath(minecraftDir: string, relativePath: string): string | undefined {
  const root = resolve(minecraftDir)
  const target = resolve(root, relativePath)
  if (target !== root && !target.startsWith(root + sep)) return undefined
  return target
}

interface PlannedMove {
  action: 'disable-mod' | 'verify-files'
  source: string
  target: string
  relativePath: string
  name?: string
}

async function moveWithoutOverwrite(source: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  await copyFile(source, target, constants.COPYFILE_EXCL)
  await unlink(source)
}

function journalDirectoryName(date: Date, planId: string): string {
  return `${date.toISOString().replace(/[:.]/g, '-')}-${planId.slice(0, 8)}`
}

function isRepairJournal(value: unknown): value is RepairJournal {
  if (!isRecord(value) || value.schemaVersion !== 1) return false
  if (
    typeof value.planId !== 'string' ||
    typeof value.instanceId !== 'string' ||
    typeof value.revision !== 'number' ||
    !Number.isInteger(value.revision) ||
    typeof value.createdAt !== 'string' ||
    !Array.isArray(value.entries)
  ) {
    return false
  }
  return value.entries.every(
    (entry) =>
      isRecord(entry) &&
      (entry.action === 'disable-mod' || entry.action === 'verify-files') &&
      typeof entry.source === 'string' &&
      typeof entry.target === 'string' &&
      typeof entry.relativePath === 'string'
  )
}

export async function readRepairJournal(journalPath: string): Promise<RepairJournal | undefined> {
  const result = await readJsonFile<unknown>(journalPath)
  if (!result.ok) {
    if (result.reason === 'missing') return undefined
    throw businessError('IO_ERROR', {
      message: '修复日志无法读取。',
      context: { reason: result.reason }
    })
  }
  if (!isRepairJournal(result.value)) {
    throw businessError('IO_ERROR', { message: '修复日志格式无效。' })
  }
  return result.value
}

/** Removes a journal only after every planned source file has left its place. */
export async function completeRepairJournal(journalPath: string): Promise<void> {
  const journal = await readRepairJournal(journalPath)
  if (!journal) return
  for (const entry of journal.entries) {
    const info = await lstat(entry.source).catch(() => undefined)
    if (info?.isFile()) {
      throw businessError('IO_ERROR', {
        message: `修复未完成：${entry.relativePath} 仍在原位置。`,
        context: { journal: journalPath, relativePath: entry.relativePath }
      })
    }
  }
  await rm(journalPath, { force: true })
  await rm(dirname(journalPath), { recursive: false }).catch(() => undefined)
}

/** Lists journals left by interrupted repairs (one directory level under trash). */
export async function listRepairJournals(trashDir: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(trashDir, { withFileTypes: true })
  } catch {
    return []
  }
  const journals: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const candidate = join(trashDir, entry.name, REPAIR_JOURNAL_FILE)
    const info = await lstat(candidate).catch(() => undefined)
    if (info?.isFile()) journals.push(candidate)
  }
  journals.sort()
  return journals
}

/**
 * Executes only filesystem actions:
 * - selected `mods/*.jar` files are renamed to `<name>.jar.disabled`;
 * - managed files recorded in `resource-lock.json` are re-hashed and mismatches
 *   are moved into `trashDir/<timestamp>-<plan>/<relativePath>`.
 *
 * Manual, session and Java actions are returned as skipped so the caller can
 * guide the user. Nothing outside the instance/recycle directory is touched.
 */
export async function executeFileRepair(
  options: ExecuteFileRepairOptions
): Promise<FileRepairResult> {
  const now = options.now ?? (() => new Date())
  const signal = options.signal
  const throwIfAborted = (journalPath?: string): void => {
    if (signal?.aborted) throw cancelledError(journalPath)
  }

  assertRepairPlan(options.plan, options.instance, now)
  if (
    typeof options.trashDir !== 'string' ||
    !isAbsolutePath(options.trashDir) ||
    hasControlChars(options.trashDir)
  ) {
    invalidInput('trashDir')
  }
  throwIfAborted()

  const result: FileRepairResult = {
    done: [],
    skipped: [],
    modsDisabled: [],
    filesQuarantined: []
  }
  const planActionIds = new Set(options.plan.actions.map((action) => action.actionId))
  for (const action of options.plan.actions) {
    if (action.actionId !== 'verify-files') {
      result.skipped.push({ action: action.actionId, reason: 'manual' })
    }
  }

  const instanceDir = await resolveInstanceDir(options)
  const minecraftDir = join(instanceDir, '.minecraft')

  const modOps: PlannedMove[] = []
  const selectedModFiles = normalizeSelectedModFiles(options.selectedModFiles)
  if (selectedModFiles.length > 0) {
    const modsDir = join(minecraftDir, 'mods')
    for (const name of selectedModFiles) {
      throwIfAborted()
      const source = join(modsDir, name)
      const info = await lstat(source).catch(() => undefined)
      if (!info?.isFile()) {
        result.skipped.push({ action: 'disable-mod', reason: `missing:${name}` })
        continue
      }
      const target = `${source}.disabled`
      if (
        await lstat(target).then(
          () => true,
          () => false
        )
      ) {
        result.skipped.push({ action: 'disable-mod', reason: `target-exists:${name}` })
        continue
      }
      modOps.push({
        action: 'disable-mod',
        source,
        target,
        relativePath: `mods/${name}`,
        name
      })
    }
  }

  const quarantineOps: PlannedMove[] = []
  let verifyRan = false
  if (planActionIds.has('verify-files')) {
    throwIfAborted()
    const lockPath = join(instanceDir, 'resource-lock.json')
    const lockedFiles = await readLockedFiles(lockPath)
    if (lockedFiles === undefined) {
      result.skipped.push({ action: 'verify-files', reason: 'resource-lock-missing' })
    } else if (lockedFiles === null) {
      result.skipped.push({ action: 'verify-files', reason: 'resource-lock-invalid' })
    } else {
      verifyRan = true
      for (const locked of lockedFiles) {
        throwIfAborted()
        if (isUserContentPath(locked.relativePath)) {
          result.skipped.push({
            action: 'verify-files',
            reason: `user-content:${locked.relativePath}`
          })
          continue
        }
        const source = resolveManagedPath(minecraftDir, locked.relativePath)
        if (!source) {
          result.skipped.push({
            action: 'verify-files',
            reason: `unsafe-path:${locked.relativePath}`
          })
          continue
        }
        if (!locked.sha256) {
          result.skipped.push({
            action: 'verify-files',
            reason: `unverifiable:${locked.relativePath}`
          })
          continue
        }
        const info = await lstat(source).catch(() => undefined)
        if (!info?.isFile()) {
          result.skipped.push({
            action: 'verify-files',
            reason: `missing:${locked.relativePath}`
          })
          continue
        }
        const actual = await hashFile(source, 'sha256').catch(() => undefined)
        throwIfAborted()
        if (!actual) {
          result.skipped.push({
            action: 'verify-files',
            reason: `read-failed:${locked.relativePath}`
          })
          continue
        }
        if (actual.toLowerCase() === locked.sha256) continue
        quarantineOps.push({
          action: 'verify-files',
          source,
          target: '',
          relativePath: locked.relativePath
        })
      }
    }
  }
  if (verifyRan) result.done.push('verify-files')

  const allOps = [...modOps, ...quarantineOps]
  if (allOps.length === 0) return result

  const createdAt = now()
  if (!Number.isFinite(createdAt.getTime())) invalidInput('now')
  const stampDir = join(options.trashDir, journalDirectoryName(createdAt, options.plan.planId))
  for (const op of quarantineOps) {
    op.target = join(stampDir, ...op.relativePath.split('/'))
  }
  const journalPath = join(stampDir, REPAIR_JOURNAL_FILE)
  const journal: RepairJournal = {
    schemaVersion: 1,
    planId: options.plan.planId,
    instanceId: options.instance.id,
    revision: options.instance.revision,
    createdAt: createdAt.toISOString(),
    entries: allOps.map((op) => ({
      action: op.action,
      source: op.source,
      target: op.target,
      relativePath: op.relativePath
    }))
  }
  try {
    await writeJsonAtomic(journalPath, journal)
  } catch (error) {
    throw businessError('IO_ERROR', {
      message: '无法写入修复日志，未移动任何文件。',
      context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
    })
  }
  throwIfAborted(journalPath)

  try {
    for (const op of allOps) {
      throwIfAborted(journalPath)
      await moveWithoutOverwrite(op.source, op.target)
      if (op.action === 'disable-mod') {
        if (op.name) result.modsDisabled.push(op.name)
      } else {
        result.filesQuarantined.push(op.relativePath)
      }
    }
    throwIfAborted(journalPath)
  } catch (error) {
    if (signal?.aborted) throw cancelledError(journalPath)
    if (isBusinessError(error)) throw error
    throw businessError('IO_ERROR', {
      message: '文件修复未完成，修复日志已保留以便恢复。',
      context: {
        reason: (error as NodeJS.ErrnoException).code ?? 'unknown',
        journal: journalPath
      }
    })
  }

  await completeRepairJournal(journalPath)
  if (result.modsDisabled.length > 0) result.done.push('disable-mod')
  return result
}

/**
 * Compares two reports after a repair attempt. `improved` is intentionally
 * conservative: at least one known cause resolved and no new cause appeared.
 */
export function buildRecheckSummary(
  before: DiagnosticReport,
  after: DiagnosticReport
): RepairRecheckSummary {
  const beforeIds = new Set(before.findings.map((finding) => finding.ruleId))
  const afterIds = new Set(after.findings.map((finding) => finding.ruleId))
  const resolvedFindingIds = [...beforeIds].filter((id) => !afterIds.has(id))
  const remainingFindingIds = [...afterIds].filter((id) => beforeIds.has(id))
  const newFindingIds = [...afterIds].filter((id) => !beforeIds.has(id))
  const unknownImproved = before.unknown && !after.unknown
  return {
    improved: newFindingIds.length === 0 && (resolvedFindingIds.length > 0 || unknownImproved),
    resolvedFindingIds,
    remainingFindingIds,
    newFindingIds
  }
}
