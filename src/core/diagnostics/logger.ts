import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { redactDeep } from './redact'

export type LogLevel = 'info' | 'warn' | 'error'

export interface LogRecord {
  at: string
  level: LogLevel
  event: string
  fields?: Record<string, unknown>
}

export class DiagnosticsLogger {
  private readonly records: LogRecord[] = []
  private directoryReady = false

  constructor(
    private readonly logDirectory: string,
    private readonly maxRecords = 500,
    private readonly now: () => Date = () => new Date()
  ) {}

  async append(level: LogLevel, event: string, fields?: Record<string, unknown>): Promise<void> {
    const record: LogRecord = {
      at: this.now().toISOString(),
      level,
      event,
      ...(fields ? { fields: redactDeep(fields) as Record<string, unknown> } : {})
    }
    this.records.push(record)
    if (this.records.length > this.maxRecords) {
      this.records.splice(0, this.records.length - this.maxRecords)
    }
    try {
      if (!this.directoryReady) {
        await mkdir(this.logDirectory, { recursive: true })
        this.directoryReady = true
      }
      const date = record.at.slice(0, 10)
      await appendFile(
        join(this.logDirectory, `app-${date}.jsonl`),
        `${JSON.stringify(record)}\n`,
        'utf8'
      )
    } catch {
      // Diagnostics logging must never break a business operation.
    }
  }

  info(event: string, fields?: Record<string, unknown>): Promise<void> {
    return this.append('info', event, fields)
  }

  warn(event: string, fields?: Record<string, unknown>): Promise<void> {
    return this.append('warn', event, fields)
  }

  error(event: string, fields?: Record<string, unknown>): Promise<void> {
    return this.append('error', event, fields)
  }

  recent(limit = 200): LogRecord[] {
    return this.records.slice(-limit).map((record) => redactDeep(record) as LogRecord)
  }
}
