import { randomUUID } from 'node:crypto'
import { constants, type Dirent } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DiagnosticActionId,
  DiagnosticEvidence,
  DiagnosticFinding,
  DiagnosticReport
} from '../../shared/dto-capabilities'
import { businessError } from '../../shared/errors'
import { hasControlChars, isAbsolutePath } from '../../shared/paths'
import { redactText } from './redact'
import { actionRefs, matchRules, RULES_VERSION, type RuleMatch } from './rules'

/** Hard upper bounds; callers may lower them but never raise them. */
const HARD_MAX_BYTES = 2 * 1024 * 1024
const HARD_MAX_LINES = 5000
const PER_FILE_MAX_BYTES = 1024 * 1024
const ANALYSIS_BUDGET_MS = 3_000
const MAX_LINE_LENGTH = 2000
const MAX_EXTRA_FILES = 32
const MAX_LAUNCHER_NOTES = 100
const MAX_EVIDENCE_PER_FINDING = 3

// Control characters are intentional: ANSI CSI/OSC sequences start with ESC (U+001B)
// and OSC terminates with BEL (U+0007).
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\))/g

export interface AnalyzeInput {
  instanceId?: string
  instanceDir?: string
  extraLogFiles?: string[]
  exitCode?: number | null
  launcherNotes?: string[]
  now?: () => Date
  signal?: AbortSignal
  maxBytes?: number
  maxLines?: number
}

type LogSourceKind = 'game' | 'crash-report' | 'extra'

interface SourceRead {
  kind: LogSourceKind
  lines: string[]
  bytesRead: number
  truncated: boolean
  mtimeMs: number
}

function clampLimit(value: number | undefined, hardLimit: number, field: string): number {
  if (value === undefined) return hardLimit
  if (!Number.isInteger(value) || value <= 0) {
    throw businessError('INVALID_INPUT', { context: { field } })
  }
  return Math.min(value, hardLimit)
}

function validateAbsoluteFileList(value: string[] | undefined, field: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > MAX_EXTRA_FILES) {
    throw businessError('INVALID_INPUT', { context: { field } })
  }
  for (const item of value) {
    if (typeof item !== 'string' || !isAbsolutePath(item) || hasControlChars(item)) {
      throw businessError('INVALID_INPUT', { context: { field } })
    }
  }
  return [...value]
}

function normalizeLine(raw: string): string {
  const withoutAnsi = raw.replace(ANSI_ESCAPE, '')
  const capped =
    withoutAnsi.length > MAX_LINE_LENGTH ? withoutAnsi.slice(0, MAX_LINE_LENGTH) : withoutAnsi
  return redactText(capped)
}

function splitLines(text: string): string[] {
  if (text.length === 0) return []
  const lines = text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.map((line) => normalizeLine(line.endsWith('\r') ? line.slice(0, -1) : line))
}

/**
 * Reads only the tail of a regular file. Symlinks, directories and unreadable
 * files are skipped instead of failing the whole report.
 */
async function readTail(filePath: string, maxBytes: number): Promise<SourceRead | undefined> {
  let info
  try {
    info = await lstat(filePath)
  } catch {
    return undefined
  }
  if (!info.isFile()) return undefined

  const size = info.size
  const readBytes = Math.min(size, maxBytes)
  const start = size - readBytes
  let text = ''
  let bytesRead = 0
  if (readBytes > 0) {
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
    let handle: Awaited<ReturnType<typeof open>> | undefined
    try {
      handle = await open(filePath, flags)
      const buffer = Buffer.alloc(readBytes)
      while (bytesRead < readBytes) {
        const chunk = await handle.read(buffer, bytesRead, readBytes - bytesRead, start + bytesRead)
        if (chunk.bytesRead === 0) break
        bytesRead += chunk.bytesRead
      }
      text = buffer.subarray(0, bytesRead).toString('utf8')
    } catch {
      return undefined
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  if (start > 0) {
    // The first line is a byte-cut fragment; drop everything before the first newline.
    const newline = text.indexOf('\n')
    text = newline === -1 ? '' : text.slice(newline + 1)
  }

  return {
    kind: 'game',
    lines: splitLines(text),
    bytesRead,
    truncated: start > 0,
    mtimeMs: info.mtimeMs
  }
}

async function newestCrashReport(directory: string): Promise<string | undefined> {
  let entries: Dirent[]
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    return undefined
  }
  const candidates: Array<{ path: string; mtimeMs: number }> = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!/\.(?:txt|log)$/i.test(entry.name)) continue
    const path = join(directory, entry.name)
    const info = await lstat(path).catch(() => undefined)
    if (!info?.isFile()) continue
    candidates.push({ path, mtimeMs: info.mtimeMs })
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))
  return candidates[0]?.path
}

function primaryLogSource(
  sources: readonly SourceRead[],
  noteCount: number
): DiagnosticReport['logSource'] {
  if (sources.some((source) => source.kind === 'game')) return 'game'
  if (sources.some((source) => source.kind === 'crash-report')) return 'crash-report'
  if (sources.some((source) => source.kind === 'extra')) return 'runtime'
  if (noteCount > 0) return 'launcher'
  return 'none'
}

function findingFromMatch(match: RuleMatch, evidence: DiagnosticEvidence[]): DiagnosticFinding {
  return {
    ruleId: match.rule.id,
    version: match.rule.version,
    category: match.rule.category,
    confidence: match.rule.confidence,
    title: match.rule.title,
    description: match.rule.summary,
    evidence: evidence.slice(0, MAX_EVIDENCE_PER_FINDING),
    actions: actionRefs(match.rule.actions)
  }
}

const UNKNOWN_CRASH_ACTIONS: DiagnosticActionId[] = ['open-logs', 'export-report']

/**
 * Bounded, read-only analysis of game logs, the newest crash report and
 * optional launcher/runtime notes. Logs are data: nothing here is executed,
 * and every line is redacted before matching or becoming evidence.
 */
export async function analyzeLogs(input: AnalyzeInput): Promise<DiagnosticReport> {
  const now = input.now ?? (() => new Date())
  const totalMaxBytes = clampLimit(input.maxBytes, HARD_MAX_BYTES, 'maxBytes')
  const maxLines = clampLimit(input.maxLines, HARD_MAX_LINES, 'maxLines')

  if (
    input.instanceId !== undefined &&
    (typeof input.instanceId !== 'string' ||
      input.instanceId.length === 0 ||
      input.instanceId.length > 120 ||
      hasControlChars(input.instanceId))
  ) {
    throw businessError('INVALID_INPUT', { context: { field: 'instanceId' } })
  }
  if (input.instanceDir !== undefined) {
    if (
      typeof input.instanceDir !== 'string' ||
      !isAbsolutePath(input.instanceDir) ||
      hasControlChars(input.instanceDir)
    ) {
      throw businessError('INVALID_INPUT', { context: { field: 'instanceDir' } })
    }
  }
  if (
    input.exitCode !== undefined &&
    input.exitCode !== null &&
    (!Number.isInteger(input.exitCode) || input.exitCode < -1 || input.exitCode > 255)
  ) {
    throw businessError('INVALID_INPUT', { context: { field: 'exitCode' } })
  }
  if (input.launcherNotes !== undefined && !Array.isArray(input.launcherNotes)) {
    throw businessError('INVALID_INPUT', { context: { field: 'launcherNotes' } })
  }
  const launcherNotes = (input.launcherNotes ?? []).slice(-MAX_LAUNCHER_NOTES)
  if (launcherNotes.some((note) => typeof note !== 'string')) {
    throw businessError('INVALID_INPUT', { context: { field: 'launcherNotes' } })
  }
  const extraLogFiles = validateAbsoluteFileList(input.extraLogFiles, 'extraLogFiles')

  const startedAt = now().getTime()
  const overBudget = (): boolean => now().getTime() - startedAt >= ANALYSIS_BUDGET_MS

  const candidates: Array<{ path: string; kind: LogSourceKind }> = []
  if (input.instanceDir) {
    candidates.push({
      path: join(input.instanceDir, '.minecraft', 'logs', 'latest.log'),
      kind: 'game'
    })
    const crashReport = await newestCrashReport(
      join(input.instanceDir, '.minecraft', 'crash-reports')
    )
    if (crashReport) candidates.push({ path: crashReport, kind: 'crash-report' })
  }
  for (const path of extraLogFiles) candidates.push({ path, kind: 'extra' })

  const sources: SourceRead[] = []
  let remainingBytes = totalMaxBytes
  let stoppedEarly = false
  for (const candidate of candidates) {
    if (input.signal?.aborted) {
      stoppedEarly = true
      break
    }
    if (overBudget() || remainingBytes <= 0) {
      stoppedEarly = true
      break
    }
    const read = await readTail(candidate.path, Math.min(PER_FILE_MAX_BYTES, remainingBytes))
    if (!read) continue
    let lines = read.lines
    let truncated = read.truncated
    if (lines.length > maxLines) {
      lines = lines.slice(-maxLines)
      truncated = true
    }
    sources.push({ ...read, kind: candidate.kind, lines, truncated })
    remainingBytes -= read.bytesRead
  }

  const ordered = sources
    .map((source, order) => ({ ...source, order }))
    .sort((a, b) => a.mtimeMs - b.mtimeMs || a.order - b.order)
  let merged: string[] = []
  for (const source of ordered) merged.push(...source.lines)
  if (merged.length > maxLines) {
    merged = merged.slice(-maxLines)
    stoppedEarly = true
  }

  const noteLines = launcherNotes.map(normalizeLine)
  const fileMatches = matchRules(merged)
  const noteMatches = matchRules(noteLines)

  const findings: DiagnosticFinding[] = []
  const indexByRule = new Map<string, number>()
  for (const match of fileMatches) {
    indexByRule.set(match.rule.id, findings.length)
    findings.push(findingFromMatch(match, [{ line: match.lineIndex + 1, text: match.matchedLine }]))
  }
  for (const match of noteMatches) {
    const existing = indexByRule.get(match.rule.id)
    if (existing !== undefined) {
      findings[existing]?.evidence.push({ line: 0, text: match.matchedLine })
    } else {
      indexByRule.set(match.rule.id, findings.length)
      findings.push(findingFromMatch(match, [{ line: 0, text: match.matchedLine }]))
    }
  }

  if (findings.length === 0 && typeof input.exitCode === 'number' && input.exitCode !== 0) {
    findings.push({
      ruleId: 'unknown-crash',
      version: RULES_VERSION,
      category: 'unknown',
      confidence: 'low',
      title: '未能确定崩溃原因',
      description: `游戏进程以非零退出码 ${input.exitCode} 结束，未匹配到已知原因；可导出诊断报告后人工排查。`,
      evidence: [
        {
          line: 0,
          text: redactText(`游戏进程非零退出（退出码 ${input.exitCode}）`)
        }
      ],
      actions: actionRefs(UNKNOWN_CRASH_ACTIONS)
    })
  }

  const readBytes = sources.reduce((total, source) => total + source.bytesRead, 0)
  const truncated = stoppedEarly || sources.some((source) => source.truncated)

  return {
    ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
    runId: randomUUID(),
    analyzedAt: now().toISOString(),
    findings,
    logSource: primaryLogSource(sources, noteLines.length),
    truncated,
    unknown: findings.every((finding) => finding.category === 'unknown'),
    readBytes,
    readLines: merged.length
  }
}
