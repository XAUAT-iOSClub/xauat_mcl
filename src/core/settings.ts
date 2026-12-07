import { dirname } from 'node:path'
import { PUBLIC_CONFIG } from '../shared/config'
import type { Settings, SettingsPatch } from '../shared/dto'
import { businessError, errorFromUnknown, type BusinessError } from '../shared/errors'
import { isSafeJavaPathInput, isSafePathSegment } from '../shared/paths'
import { quarantineFile, readJsonFile, writeJsonAtomic } from './fs/atomic'

export const SETTINGS_SCHEMA_VERSION = 1

export function defaultSettings(): Settings {
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    download: {
      strategy: 'auto'
    },
    java: {
      mode: 'auto'
    },
    memory: {
      minMb: PUBLIC_CONFIG.game.defaultMinMemoryMb,
      maxMb: PUBLIC_CONFIG.game.defaultMaxMemoryMb
    },
    manualSteps: {
      registrationConfirmed: false
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateDownloadStrategy(value: unknown): 'official' | 'mirror' | 'auto' {
  if (value === 'official' || value === 'mirror' || value === 'auto') return value
  throw businessError('SETTINGS_INVALID', { context: { field: 'download.strategy' } })
}

function validateJavaMode(value: unknown): 'auto' | 'manual' | 'managed' {
  if (value === 'auto' || value === 'manual' || value === 'managed') return value
  throw businessError('SETTINGS_INVALID', { context: { field: 'java.mode' } })
}

function validateMemoryValue(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 256 || value > 65536) {
    throw businessError('SETTINGS_INVALID', { context: { field } })
  }
  return value
}

export function validateSettings(value: unknown): Settings {
  if (!isRecord(value)) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'root' } })
  }
  if (value.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'schemaVersion' } })
  }
  if (
    !isRecord(value.download) ||
    !isRecord(value.java) ||
    !isRecord(value.memory) ||
    !isRecord(value.manualSteps)
  ) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'sections' } })
  }
  const strategy = validateDownloadStrategy(value.download.strategy)
  const mode = validateJavaMode(value.java.mode)
  let path: string | undefined
  let runtimeId: string | undefined
  if (mode === 'auto' && (value.java.path !== undefined || value.java.runtimeId !== undefined)) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'java' } })
  }
  if (mode === 'manual') {
    if (value.java.runtimeId !== undefined) {
      throw businessError('SETTINGS_INVALID', { context: { field: 'java' } })
    }
    if (typeof value.java.path !== 'string') {
      throw businessError('SETTINGS_INVALID', { context: { field: 'java.path' } })
    }
    const candidate = value.java.path.trim()
    if (!isSafeJavaPathInput(candidate)) {
      throw businessError('SETTINGS_INVALID', { context: { field: 'java.path' } })
    }
    path = candidate
  }
  if (mode === 'managed') {
    if (value.java.path !== undefined) {
      throw businessError('SETTINGS_INVALID', { context: { field: 'java' } })
    }
    if (
      typeof value.java.runtimeId !== 'string' ||
      !/^[A-Za-z0-9._-]{1,80}$/.test(value.java.runtimeId) ||
      !isSafePathSegment(value.java.runtimeId)
    ) {
      throw businessError('SETTINGS_INVALID', { context: { field: 'java.runtimeId' } })
    }
    runtimeId = value.java.runtimeId
  }
  const minMb = validateMemoryValue(value.memory.minMb, 'memory.minMb')
  const maxMb = validateMemoryValue(value.memory.maxMb, 'memory.maxMb')
  if (minMb > maxMb) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'memory' } })
  }
  if (typeof value.manualSteps.registrationConfirmed !== 'boolean') {
    throw businessError('SETTINGS_INVALID', {
      context: { field: 'manualSteps.registrationConfirmed' }
    })
  }
  let lastInstanceId: string | undefined
  if (value.lastInstanceId !== undefined) {
    if (typeof value.lastInstanceId !== 'string' || value.lastInstanceId.length > 80) {
      throw businessError('SETTINGS_INVALID', { context: { field: 'lastInstanceId' } })
    }
    lastInstanceId = value.lastInstanceId
  }
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    download: { strategy },
    java: { mode, ...(path ? { path } : {}), ...(runtimeId ? { runtimeId } : {}) },
    memory: { minMb, maxMb },
    ...(lastInstanceId ? { lastInstanceId } : {}),
    manualSteps: { registrationConfirmed: value.manualSteps.registrationConfirmed }
  }
}

export function mergeSettings(current: Settings, patch: SettingsPatch): Settings {
  if (!isRecord(patch)) throw businessError('SETTINGS_INVALID', { context: { field: 'patch' } })
  const requestedJavaMode = (patch as SettingsPatch | undefined)?.java?.mode
  const merged: Settings = {
    ...current,
    download: { ...current.download, ...(patch.download ?? {}) },
    java: { ...current.java, ...(patch.java ?? {}) },
    memory: { ...current.memory, ...(patch.memory ?? {}) },
    manualSteps: { ...current.manualSteps, ...(patch.manualSteps ?? {}) }
  }
  if (patch.lastInstanceId === null) {
    delete (merged as Partial<Settings>).lastInstanceId
  } else if (typeof patch.lastInstanceId === 'string') {
    merged.lastInstanceId = patch.lastInstanceId
  }
  if (requestedJavaMode === 'auto') {
    delete merged.java.path
    delete merged.java.runtimeId
  }
  return validateSettings(merged)
}

export interface SettingsLoadResult {
  settings: Settings
  warnings: BusinessError[]
}

export class SettingsStore {
  private current?: Settings
  private updateQueue: Promise<void> = Promise.resolve()

  constructor(private readonly filePath: string) {}

  async load(): Promise<SettingsLoadResult> {
    const result = await readJsonFile(this.filePath)
    if (!result.ok) {
      if (result.reason === 'missing') {
        this.current = defaultSettings()
        return { settings: this.current, warnings: [] }
      }
      if (result.reason === 'corrupt') {
        return this.recoverFromCorruption(result.error)
      }
      throw businessError('IO_ERROR', {
        message: '读取设置文件失败，请检查文件权限。',
        stage: 'settings',
        context: { reason: result.error.name }
      })
    }
    try {
      this.current = validateSettings(result.value)
      return { settings: this.current, warnings: [] }
    } catch (error) {
      const mapped = errorFromUnknown(error, 'SETTINGS_INVALID')
      if (mapped.code === 'SETTINGS_INVALID') {
        const recoveryPath = await quarantineFile(this.filePath).catch(() => null)
        const settings = defaultSettings()
        try {
          await this.save(settings)
        } catch {
          // The defaults still apply for this session; the write error is reported by save().
        }
        this.current = settings
        return {
          settings,
          warnings: [
            businessError('SETTINGS_CORRUPTED', {
              message: '设置内容不兼容，原文件已备份并使用默认设置。',
              context: recoveryPath ? { recoveryPath } : {}
            })
          ]
        }
      }
      throw mapped
    }
  }

  private async recoverFromCorruption(cause: Error): Promise<SettingsLoadResult> {
    const recoveryPath = await quarantineFile(this.filePath).catch(() => null)
    const settings = defaultSettings()
    this.current = settings
    try {
      await this.save(settings)
    } catch {
      // Keep the in-memory defaults; the app can still show settings.
    }
    return {
      settings,
      warnings: [
        businessError('SETTINGS_CORRUPTED', {
          message: '设置文件已损坏，原文件已备份并使用默认设置。',
          context: {
            ...(recoveryPath ? { recoveryPath } : {}),
            reason: cause.name
          }
        })
      ]
    }
  }

  async save(settings: Settings): Promise<void> {
    const validated = validateSettings(settings)
    try {
      await writeJsonAtomic(this.filePath, validated)
      this.current = validated
    } catch (error) {
      throw businessError('SETTINGS_WRITE_FAILED', {
        context: {
          directory: dirname(this.filePath),
          reason: (error as NodeJS.ErrnoException).code ?? 'unknown'
        }
      })
    }
  }

  async update(patch: SettingsPatch): Promise<Settings> {
    const previous = this.updateQueue
    let release!: () => void
    this.updateQueue = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    try {
      const current = this.current ?? (await this.load()).settings
      const merged = mergeSettings(current, patch)
      await this.save(merged)
      return merged
    } finally {
      release()
    }
  }
}
