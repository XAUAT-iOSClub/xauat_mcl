import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { DEFAULT_ROOT_ID } from '../src/core/instances/roots'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildDiagnosticsReport } from '../src/core/diagnostics/export'
import { DiagnosticsLogger, type LogRecord } from '../src/core/diagnostics/logger'
import { redactDeep, redactLines, redactText } from '../src/core/diagnostics/redact'
import type {
  AppInfo,
  GameRunSummary,
  InstanceSummary,
  Settings,
  TaskSnapshot
} from '../src/shared/dto'
import { businessError } from '../src/shared/errors'

const USERNAME = 'user-synthetic'
const PASSWORD = 'PASSWORD-SYNTHETIC-DO-NOT-PERSIST'
const ACCESS_TOKEN = 'ACCESS-TOKEN-SYNTHETIC-123'
const CLIENT_TOKEN = 'CLIENT-TOKEN-SYNTHETIC-456'
const MAX_REPORT_BYTES = 2 * 1024 * 1024

let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmc-diagnostics-'))
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

function makeAppInfo(): AppInfo {
  return {
    name: 'xauatmcl',
    version: '1.0.0',
    appId: 'com.xauatmc.launcher',
    platform: 'darwin',
    arch: 'arm64',
    electron: '44.0.0',
    node: '24.14.1',
    packaged: false,
    dataRoot: join(root, 'app-data')
  }
}

function makeSettings(): Settings {
  return {
    schemaVersion: 2,
    download: { strategy: 'auto', concurrency: 8, bandwidthKiB: 0, timeoutMs: 30000, retry: 2, proxy: { mode: 'none' } },
    java: { mode: 'manual', path: `/opt/java/bin/java?accessToken=${ACCESS_TOKEN}` },
    memory: { minMb: 1024, maxMb: 4096 },
    storage: { autoCleanup: false, retentionDays: 14 },
    manualSteps: { registrationConfirmed: true }
  }
}

function makeTask(index: number, overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    id: `task-${index}`,
    type: 'install-local',
    target: { instanceName: `Synthetic Instance ${index}` },
    status: 'succeeded',
    stage: 'done',
    progress: { completedBytes: 1024, totalBytes: 2048, completedFiles: 4, totalFiles: 8 },
    revision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:05:00.000Z',
    ...overrides
  }
}

function makeRun(index: number, overrides: Partial<GameRunSummary> = {}): GameRunSummary {
  return {
    runId: `run-${index}`,
    instanceId: 'instance-1',
    state: 'exited',
    startedAt: '2026-01-01T01:00:00.000Z',
    exitedAt: '2026-01-01T01:10:00.000Z',
    exitCode: 0,
    ...overrides
  }
}

describe('redactText', () => {
  it('redacts JSON-encoded secret fields', () => {
    const text = JSON.stringify({
      username: USERNAME,
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN,
      password: PASSWORD
    })

    const redacted = redactText(text)

    expect(redacted).toContain('"accessToken":"[REDACTED]"')
    expect(redacted).not.toContain(USERNAME)
    expect(redacted).not.toContain(ACCESS_TOKEN)
    expect(redacted).not.toContain(CLIENT_TOKEN)
    expect(redacted).not.toContain(PASSWORD)
  })

  it('redacts key/value pairs, JVM arguments, and bearer tokens', () => {
    const samples = [
      `accessToken: ${ACCESS_TOKEN}`,
      `clientToken=${CLIENT_TOKEN}`,
      `--accessToken ${ACCESS_TOKEN}`,
      `--accessToken=${ACCESS_TOKEN}`,
      `Bearer ${ACCESS_TOKEN}`,
      `Authorization: Bearer ${ACCESS_TOKEN}`,
      `password="${PASSWORD}"`
    ]

    for (const sample of samples) {
      const redacted = redactText(sample)
      expect(redacted).toContain('[REDACTED]')
      expect(redacted).not.toContain(ACCESS_TOKEN)
      expect(redacted).not.toContain(CLIENT_TOKEN)
      expect(redacted).not.toContain(PASSWORD)
    }
  })

  it('redacts credentials embedded in URL query strings', () => {
    const url = `https://auth.example.invalid/validate?username=${USERNAME}&accessToken=${ACCESS_TOKEN}&clientToken=${CLIENT_TOKEN}&lang=zh`

    const redacted = redactText(url)

    expect(redacted.startsWith('https://auth.example.invalid/validate?')).toBe(true)
    expect(redacted).not.toContain(USERNAME)
    expect(redacted).not.toContain(ACCESS_TOKEN)
    expect(redacted).not.toContain(CLIENT_TOKEN)
    expect(redacted).toContain('lang=zh')
  })
})

describe('redactDeep and redactLines', () => {
  it('redacts secret-keyed fields, caps arrays, and truncates deep nesting', () => {
    const redacted = redactDeep({
      username: USERNAME,
      password: PASSWORD,
      accessToken: ACCESS_TOKEN,
      AccessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN,
      nested: { credential: 'synthetic-credential', keep: 'visible' },
      list: Array.from({ length: 250 }, (_, index) => index)
    }) as Record<string, unknown>

    expect(redacted.username).toBe('[REDACTED]')
    expect(redacted.password).toBe('[REDACTED]')
    expect(redacted.accessToken).toBe('[REDACTED]')
    expect(redacted.AccessToken).toBe('[REDACTED]')
    expect(redacted.clientToken).toBe('[REDACTED]')
    expect(redacted.nested).toEqual({ credential: '[REDACTED]', keep: 'visible' })
    expect((redacted.list as unknown[]).length).toBe(200)

    const deep = {
      l1: { l2: { l3: { l4: { l5: { l6: { l7: { l8: { l9: { l10: 'leaf-value' } } } } } } } } }
    }
    const deepJson = JSON.stringify(redactDeep(deep))
    expect(deepJson).toContain('[TRUNCATED]')
    expect(deepJson).not.toContain('leaf-value')

    const error = redactDeep(new Error(`request failed accessToken: ${ACCESS_TOKEN}`)) as {
      name: string
      message: string
    }
    expect(error).toEqual({ name: 'Error', message: 'request failed accessToken: [REDACTED]' })
  })

  it('keeps only the most recent lines in redactLines and redacts each of them', () => {
    const lines = [
      `line-1 accessToken=${ACCESS_TOKEN}`,
      'line-2',
      'line-3',
      `line-4 clientToken=${CLIENT_TOKEN}`,
      'line-5'
    ]

    const kept = redactLines(lines, 3)

    expect(kept).toHaveLength(3)
    expect(kept[0]).toBe('line-3')
    expect(kept[1]).toBe('line-4 clientToken=[REDACTED]')
    expect(kept[2]).toBe('line-5')
    expect(kept.join('\n')).not.toContain(CLIENT_TOKEN)
  })
})

describe('DiagnosticsLogger', () => {
  it('redacts fields in memory and on disk, and caps retained records', async () => {
    const directory = join(root, 'logs')
    const clock = new Date('2026-01-02T03:04:05.000Z')
    const logger = new DiagnosticsLogger(directory, 2, () => clock)

    await logger.info('app-start', { accessToken: ACCESS_TOKEN, platform: 'darwin' })
    await logger.warn('auth-attempt', {
      username: USERNAME,
      password: PASSWORD,
      detail: `clientToken=${CLIENT_TOKEN}`
    })
    await logger.error('network-error', {
      error: new Error(`request failed accessToken: ${ACCESS_TOKEN}`)
    })

    const recent = logger.recent()
    expect(recent).toHaveLength(2)
    expect(recent.map((record) => record.event)).toEqual(['auth-attempt', 'network-error'])
    expect(recent[0].at).toBe('2026-01-02T03:04:05.000Z')
    expect(recent[0].fields).toMatchObject({ username: '[REDACTED]', password: '[REDACTED]' })
    expect(recent[1].fields?.error).toEqual({
      name: 'Error',
      message: 'request failed accessToken: [REDACTED]'
    })
    const recentJson = JSON.stringify(recent)
    expect(recentJson).not.toContain(USERNAME)
    expect(recentJson).not.toContain(PASSWORD)
    expect(recentJson).not.toContain(ACCESS_TOKEN)
    expect(recentJson).not.toContain(CLIENT_TOKEN)
    expect(logger.recent(1)).toEqual([recent[1]])

    const fileContent = await readFile(join(directory, 'app-2026-01-02.jsonl'), 'utf8')
    const fileLines = fileContent.trim().split('\n')
    expect(fileLines).toHaveLength(3)
    expect(fileContent).not.toContain(USERNAME)
    expect(fileContent).not.toContain(PASSWORD)
    expect(fileContent).not.toContain(ACCESS_TOKEN)
    expect(fileContent).not.toContain(CLIENT_TOKEN)

    const firstRecord = JSON.parse(fileLines[0]) as LogRecord
    expect(firstRecord.event).toBe('app-start')
    expect(firstRecord.fields).toMatchObject({ platform: 'darwin', accessToken: '[REDACTED]' })
  })

  it('never throws when the log directory cannot be created', async () => {
    const blockedPath = join(root, 'blocked')
    await writeFile(blockedPath, 'not a directory')

    const logger = new DiagnosticsLogger(blockedPath)

    await expect(logger.error('should-not-throw', { password: PASSWORD })).resolves.toBeUndefined()
    expect(JSON.stringify(logger.recent())).not.toContain(PASSWORD)
  })
})

describe('buildDiagnosticsReport', () => {
  it('redacts synthetic settings, errors, and output in the exported report', () => {
    const instances: InstanceSummary[] = [
      {
        schemaVersion: 3,
        rootId: DEFAULT_ROOT_ID,
        revision: 1,
        id: 'instance-1',
        name: 'Synthetic Instance',
        directory: join(root, 'instances', 'instance-1'),
        minecraftVersion: '1.21.1',
        loader: {
          type: 'fabric',
          version: '0.16.9',
          versionId: 'fabric-loader-0.16.9-1.21.1'
        },
        java: { mode: 'auto' },
        runtimeJavaMajor: 21,
        source: { kind: 'local', fileName: 'synthetic-pack.mrpack', sha256: 'a'.repeat(64) },
        installedAt: '2026-01-01T00:00:00.000Z',
        installTaskId: 'task-0',
        modCount: 42,
        playable: false,
        rootState: 'ready',
        issue: businessError('AUTH_NETWORK', { message: `clientToken=${CLIENT_TOKEN}` })
      }
    ]
    const tasks = [
      makeTask(0, {
        status: 'failed',
        stage: 'downloading',
        error: businessError('AUTH_INVALID_CREDENTIALS', {
          message: `request failed accessToken: ${ACCESS_TOKEN}`
        })
      }),
      makeTask(1)
    ]
    const runs = [
      makeRun(0, {
        lastOutput: [
          `--accessToken ${ACCESS_TOKEN}`,
          `password=${PASSWORD}`,
          'starting synthetic game'
        ]
      })
    ]
    const logLines = [
      `[auth] clientToken=${CLIENT_TOKEN}`,
      `GET https://auth.example.invalid/validate?accessToken=${ACCESS_TOKEN}&lang=zh`,
      'normal diagnostic line'
    ]

    const report = buildDiagnosticsReport({
      app: makeAppInfo(),
      settings: makeSettings(),
      instances,
      tasks,
      runs,
      logLines,
      java: {
        path: '/usr/bin/java',
        version: '21.0.4',
        major: 21,
        arch: 'aarch64',
        vendor: 'Synthetic',
        source: 'manual',
        compatible: true
      }
    })

    expect(report.truncated).toBe(false)
    expect(report.content).toContain('[REDACTED]')
    expect(report.content).toContain('normal diagnostic line')
    expect(report.content).not.toContain(USERNAME)
    expect(report.content).not.toContain(PASSWORD)
    expect(report.content).not.toContain(ACCESS_TOKEN)
    expect(report.content).not.toContain(CLIENT_TOKEN)

    const parsed = JSON.parse(report.content) as {
      app: AppInfo
      settings: Settings
      java: { path: string }
      instances: InstanceSummary[]
      tasks: TaskSnapshot[]
      runs: GameRunSummary[]
      logs: string[]
    }
    expect(parsed.app.name).toBe('xauatmcl')
    expect(parsed.app.packaged).toBe(false)
    expect(parsed.java.path).toBe('/usr/bin/java')
    expect(parsed.settings.java.path).toContain('[REDACTED]')
    expect(parsed.instances[0].issue?.message).toContain('[REDACTED]')
    expect(parsed.tasks[0].error?.message).toContain('[REDACTED]')
    expect(parsed.runs[0].lastOutput).toEqual([
      '--accessToken [REDACTED]',
      'password=[REDACTED]',
      'starting synthetic game'
    ])
    expect(parsed.logs).toEqual([
      '[auth] clientToken=[REDACTED]',
      'GET https://auth.example.invalid/validate?accessToken=[REDACTED]&lang=zh',
      'normal diagnostic line'
    ])
  })

  it('caps tasks, runs, and retained log lines', () => {
    const tasks = Array.from({ length: 250 }, (_, index) => makeTask(index))
    const runs = Array.from({ length: 60 }, (_, index) => makeRun(index))
    const logLines = Array.from({ length: 2500 }, (_, index) => `line-${index}`)

    const report = buildDiagnosticsReport({
      app: makeAppInfo(),
      settings: makeSettings(),
      instances: [],
      tasks,
      runs,
      logLines
    })

    expect(report.truncated).toBe(false)
    const parsed = JSON.parse(report.content) as {
      tasks: TaskSnapshot[]
      runs: GameRunSummary[]
      logs: string[]
    }
    expect(parsed.tasks).toHaveLength(200)
    expect(parsed.tasks[0].id).toBe('task-0')
    expect(parsed.tasks[199].id).toBe('task-199')
    expect(parsed.runs).toHaveLength(50)
    expect(parsed.runs[49].runId).toBe('run-49')
    // Logs are redacted and capped separately so the report keeps the newest lines.
    expect(parsed.logs).toHaveLength(2000)
    expect(parsed.logs[0]).toBe('line-500')
    expect(parsed.logs[1999]).toBe('line-2499')
  })

  it('truncates oversized reports while keeping synthetic tokens redacted', () => {
    const oversizedLine = 'x'.repeat(2_500_000)

    const report = buildDiagnosticsReport({
      app: makeAppInfo(),
      settings: makeSettings(),
      instances: [],
      tasks: [makeTask(0)],
      runs: [makeRun(0, { lastOutput: [`accessToken=${ACCESS_TOKEN}`, oversizedLine] })],
      logLines: []
    })

    expect(report.truncated).toBe(true)
    expect(Buffer.byteLength(report.content, 'utf8')).toBeLessThanOrEqual(MAX_REPORT_BYTES)
    expect(report.content).not.toContain(ACCESS_TOKEN)
    expect(report.content).not.toContain(CLIENT_TOKEN)
    expect(report.content).not.toContain(PASSWORD)
  })

  it('keeps multibyte truncation within the byte cap', () => {
    const report = buildDiagnosticsReport({
      app: makeAppInfo(),
      settings: makeSettings(),
      instances: [],
      tasks: [],
      runs: [],
      logLines: ['汉'.repeat(1_000_000)]
    })

    expect(report.truncated).toBe(true)
    expect(Buffer.byteLength(report.content, 'utf8')).toBeLessThanOrEqual(MAX_REPORT_BYTES)
    expect(report.content).not.toContain('\uFFFD')
  })
})
