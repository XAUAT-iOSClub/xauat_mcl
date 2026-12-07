import type {
  AppInfo,
  GameRunSummary,
  InstanceSummary,
  Settings,
  TaskSnapshot
} from '../../shared/dto'
import type { JavaCandidate } from '../../shared/dto'
import { redactDeep, redactLines } from './redact'

export interface DiagnosticsInput {
  app: AppInfo
  settings: Settings
  instances: InstanceSummary[]
  tasks: TaskSnapshot[]
  runs: GameRunSummary[]
  java?: JavaCandidate
  logLines?: string[]
}

const MAX_REPORT_BYTES = 2 * 1024 * 1024
const MAX_LOG_LINES = 2000
const MAX_TASKS = 200
const MAX_RUNS = 50

export interface DiagnosticsReport {
  content: string
  truncated: boolean
}

export function buildDiagnosticsReport(input: DiagnosticsInput): DiagnosticsReport {
  const report = {
    generatedAt: new Date().toISOString(),
    app: {
      name: input.app.name,
      version: input.app.version,
      appId: input.app.appId,
      platform: input.app.platform,
      arch: input.app.arch,
      electron: input.app.electron,
      node: input.app.node,
      packaged: input.app.packaged,
      dataRoot: input.app.dataRoot
    },
    settings: input.settings,
    java: input.java ?? null,
    instances: input.instances.map((instance) => ({
      id: instance.id,
      name: instance.name,
      minecraftVersion: instance.minecraftVersion,
      loader: instance.loader,
      source: instance.source,
      installedAt: instance.installedAt,
      modCount: instance.modCount,
      playable: instance.playable,
      ...(instance.issue ? { issue: instance.issue } : {})
    })),
    tasks: input.tasks.slice(0, MAX_TASKS),
    runs: input.runs.slice(0, MAX_RUNS).map((run) => ({
      ...run,
      lastOutput: redactLines(run.lastOutput ?? [])
    }))
  }

  const sanitized = redactDeep(report) as Record<string, unknown>
  sanitized.logs = redactLines(input.logLines ?? [], MAX_LOG_LINES)
  let content = JSON.stringify(sanitized, null, 2)
  let truncated = false
  const bytes = Buffer.from(content, 'utf8')
  if (bytes.length > MAX_REPORT_BYTES) {
    truncated = true
    let end = MAX_REPORT_BYTES
    while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1
    content = bytes.subarray(0, end).toString('utf8')
    while (Buffer.byteLength(content, 'utf8') > MAX_REPORT_BYTES) {
      content = content.slice(0, -1)
    }
  }
  return { content, truncated }
}
