import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { analyzeLogs } from '../src/core/diagnostics/analyze'
import {
  MAX_EVIDENCE_LENGTH,
  matchRules,
  RULES,
  RULES_VERSION
} from '../src/core/diagnostics/rules'
import type { BusinessError } from '../src/shared/errors'

const INSTANCE_ID = 'aaaaaaaa-1111-4222-8333-444444444444'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-diagnostics-rules-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function instanceDirFor(id = INSTANCE_ID): string {
  return join(root, 'instances', id)
}

async function writeGameLog(instanceDir: string, content: string | Buffer): Promise<void> {
  const logDir = join(instanceDir, '.minecraft', 'logs')
  await mkdir(logDir, { recursive: true })
  await writeFile(join(logDir, 'latest.log'), content)
}

async function writeCrashReport(
  instanceDir: string,
  name: string,
  content: string,
  mtime?: Date
): Promise<string> {
  const crashDir = join(instanceDir, '.minecraft', 'crash-reports')
  await mkdir(crashDir, { recursive: true })
  const path = join(crashDir, name)
  await writeFile(path, content)
  if (mtime) await utimes(path, mtime, mtime)
  return path
}

async function captureAsync(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('diagnostic rule catalog', () => {
  const actionIds = new Set([
    'install-java',
    'choose-java',
    'relogin',
    'retry-download',
    'open-settings',
    'verify-files',
    'disable-mod',
    'open-logs',
    'export-report'
  ])

  it('exposes unique, versioned rules with valid actions', () => {
    const ids = RULES.map((rule) => rule.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const rule of RULES) {
      expect(rule.version).toBe(RULES_VERSION)
      expect(rule.patterns.length).toBeGreaterThan(0)
      expect(rule.title.length).toBeGreaterThan(0)
      expect(rule.summary.length).toBeGreaterThan(0)
      for (const action of rule.actions) expect(actionIds.has(action)).toBe(true)
      for (const pattern of rule.patterns) expect(pattern.global).toBe(false)
    }
  })

  it('matches representative failure lines and redacts evidence', () => {
    const matches = matchRules([
      '[12:00:00] [main/ERROR]: java.lang.UnsupportedClassVersionError: bad class file version (--accessToken SECRET-TOKEN-123)',
      'java.lang.OutOfMemoryError: Java heap space',
      'org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: Mixin apply failed',
      'java.net.UnknownHostException: authserver.example.invalid',
      'java.io.IOException: No space left on device'
    ])
    const byId = new Map(matches.map((match) => [match.rule.id, match]))

    const java = byId.get('java-unsupported-class-version')
    expect(java?.rule.category).toBe('java')
    expect(java?.rule.confidence).toBe('high')
    expect(java?.rule.actions).toEqual(['install-java', 'choose-java'])
    expect(java?.matchedLine).toContain('[REDACTED]')
    expect(java?.matchedLine).not.toContain('SECRET-TOKEN-123')

    expect(byId.get('memory-out-of-memory')?.rule.category).toBe('memory')
    expect(byId.get('mods-mixin-failed')?.rule.category).toBe('mods')
    expect(byId.get('network-unknown-host')?.rule.category).toBe('network')
    expect(byId.get('storage-no-space')?.rule.category).toBe('storage')
  })

  it('dedupes by rule id and keeps the first matching line', () => {
    const matches = matchRules([
      'OutOfMemoryError first',
      'OutOfMemoryError second',
      'OutOfMemoryError third'
    ]).filter((match) => match.rule.id === 'memory-out-of-memory')
    expect(matches).toHaveLength(1)
    expect(matches[0]?.matchedLine).toBe('OutOfMemoryError first')
    expect(matches[0]?.lineIndex).toBe(0)
  })

  it('caps evidence length', () => {
    const matches = matchRules([`${'x'.repeat(1000)} UnsupportedClassVersionError`])
    const match = matches.find((item) => item.rule.id === 'java-unsupported-class-version')
    expect(match).toBeDefined()
    expect(match?.matchedLine.length).toBeLessThanOrEqual(MAX_EVIDENCE_LENGTH)
  })
})

describe('analyzeLogs', () => {
  it('reads bounded log tails and the newest crash report', async () => {
    const instanceDir = instanceDirFor()
    const line = `${'x'.repeat(99)}\n`
    await writeGameLog(instanceDir, line.repeat(32_000)) // ~3.1 MiB
    const now = Date.now()
    await writeCrashReport(
      instanceDir,
      'crash-old.txt',
      'java.net.UnknownHostException: old.example.invalid\n',
      new Date(now - 10_000)
    )
    await writeCrashReport(
      instanceDir,
      'crash-new.log',
      'java.lang.OutOfMemoryError: Java heap space\n',
      new Date(now + 5_000)
    )

    const report = await analyzeLogs({ instanceId: INSTANCE_ID, instanceDir })

    expect(report.readBytes).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(report.readLines).toBeLessThanOrEqual(5000)
    expect(report.truncated).toBe(true)
    expect(report.logSource).toBe('game')
    expect(report.findings.some((finding) => finding.ruleId === 'memory-out-of-memory')).toBe(true)
    expect(report.findings.some((finding) => finding.ruleId === 'network-unknown-host')).toBe(false)
    expect(report.runId).toBeTruthy()
  })

  it('matches known failures and redacts evidence', async () => {
    const instanceDir = instanceDirFor()
    await writeGameLog(
      instanceDir,
      [
        '[12:00:00] [main/INFO]: Loading Minecraft 1.20.1',
        '[12:00:01] [main/ERROR]: java.lang.UnsupportedClassVersionError: old Java --accessToken SUPER-SECRET-TOKEN'
      ].join('\n')
    )

    const report = await analyzeLogs({ instanceDir })
    expect(report.unknown).toBe(false)
    const finding = report.findings.find((item) => item.ruleId === 'java-unsupported-class-version')
    expect(finding?.evidence[0]?.text).toContain('[REDACTED]')
    expect(JSON.stringify(report)).not.toContain('SUPER-SECRET-TOKEN')
  })

  it('returns unknown for benign logs and skips corrupt or missing files', async () => {
    const instanceDir = instanceDirFor()
    await writeGameLog(instanceDir, Buffer.from([0xff, 0xfe, 0x00, 0x41, 0x0a]))
    await mkdir(join(instanceDir, '.minecraft', 'crash-reports', 'not-a-file.txt'), {
      recursive: true
    })

    const report = await analyzeLogs({ instanceDir })
    expect(report.unknown).toBe(true)
    expect(report.findings).toEqual([])
    expect(report.logSource).toBe('game')

    const missing = await analyzeLogs({ extraLogFiles: [join(root, 'missing.log')] })
    expect(missing.unknown).toBe(true)
    expect(missing.logSource).toBe('none')
  })

  it('rejects invalid explicit paths but tolerates missing ones', async () => {
    await expect(analyzeLogs({ extraLogFiles: ['relative.log'] })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(analyzeLogs({ instanceDir: 'relative/dir' })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(analyzeLogs({ maxBytes: -1 })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(analyzeLogs({ extraLogFiles: ['/tmp/ok.log'] })).resolves.toMatchObject({
      unknown: true
    })
  })

  it('adds launcher-note evidence with line 0', async () => {
    const report = await analyzeLogs({
      launcherNotes: ['启动失败：requires Java 17']
    })
    expect(report.logSource).toBe('launcher')
    const finding = report.findings.find((item) => item.ruleId === 'java-version-required')
    expect(finding?.evidence[0]).toMatchObject({ line: 0 })
  })

  it('stops reading further files after the soft budget', async () => {
    const instanceDir = instanceDirFor()
    await writeGameLog(instanceDir, 'java.lang.OutOfMemoryError: Java heap space\n')
    await writeCrashReport(instanceDir, 'crash.txt', 'Mixin apply failed\n')

    const base = Date.parse('2026-01-01T00:00:00.000Z')
    let calls = 0
    const now = (): Date => new Date(base + calls++ * 1500)

    const report = await analyzeLogs({ instanceDir, now })
    expect(report.findings.some((finding) => finding.ruleId === 'memory-out-of-memory')).toBe(true)
    expect(report.findings.some((finding) => finding.ruleId === 'mods-mixin-failed')).toBe(false)
    expect(report.truncated).toBe(true)
  })

  it('honors lower maxLines and reports truncation', async () => {
    const instanceDir = instanceDirFor()
    await writeGameLog(
      instanceDir,
      Array.from({ length: 50 }, (_, index) => `line ${index}`).join('\n')
    )
    const report = await analyzeLogs({ instanceDir, maxLines: 10 })
    expect(report.readLines).toBe(10)
    expect(report.truncated).toBe(true)
    expect(report.unknown).toBe(true)
  })

  it('adds a low-confidence generic finding for non-zero exit codes', async () => {
    const report = await analyzeLogs({ exitCode: 1 })
    expect(report.unknown).toBe(true)
    expect(report.findings).toHaveLength(1)
    expect(report.findings[0]).toMatchObject({
      ruleId: 'unknown-crash',
      category: 'unknown',
      confidence: 'low'
    })
  })

  it('reports invalid input codes for malformed exit codes and notes', async () => {
    expect((await captureAsync(analyzeLogs({ exitCode: 999 }))).code).toBe('INVALID_INPUT')
    expect(
      (await captureAsync(analyzeLogs({ launcherNotes: ['ok', 42] as unknown as string[] }))).code
    ).toBe('INVALID_INPUT')
  })
})
