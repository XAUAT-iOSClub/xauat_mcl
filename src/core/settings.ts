import { dirname } from 'node:path'
import { PUBLIC_CONFIG } from '../shared/config'
import type { DownloadProxySettings, Settings, SettingsPatch } from '../shared/dto'
import { businessError, errorFromUnknown, type BusinessError } from '../shared/errors'
import { isSafeJavaPathInput, isSafePathSegment } from '../shared/paths'
import { quarantineFile, readJsonFile, writeJsonAtomic } from './fs/atomic'

export const SETTINGS_SCHEMA_VERSION = 2
export const SETTINGS_LEGACY_SCHEMA_VERSION = 1
const FUTURE_SCHEMA_WARNING = 'SETTINGS_FUTURE_SCHEMA'

const DEFAULT_CONCURRENCY = 8
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_RETRY = 2
const DEFAULT_RETENTION_DAYS = 14

export function defaultSettings(): Settings {
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    download: {
      strategy: 'auto',
      concurrency: DEFAULT_CONCURRENCY,
      bandwidthKiB: 0,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      retry: DEFAULT_RETRY,
      proxy: { mode: 'none' }
    },
    storage: {
      autoCleanup: false,
      retentionDays: DEFAULT_RETENTION_DAYS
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

function validateIntegerRange(
  value: unknown,
  field: string,
  min: number,
  max: number
): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw businessError('SETTINGS_INVALID', { context: { field } })
  }
  return value
}

const HOST_PATTERN = /^[A-Za-z0-9.-]{1,253}$/
const PROXY_REF_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function validateProxySettings(value: unknown): DownloadProxySettings {
  if (!isRecord(value)) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'download.proxy' } })
  }
  if (value.mode === 'none') {
    return { mode: 'none' }
  }
  if (value.mode !== 'http') {
    throw businessError('SETTINGS_INVALID', { context: { field: 'download.proxy.mode' } })
  }
  if (typeof value.host !== 'string' || !HOST_PATTERN.test(value.host)) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'download.proxy.host' } })
  }
  if (
    typeof value.port !== 'number' ||
    !Number.isInteger(value.port) ||
    value.port < 1 ||
    value.port > 65535
  ) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'download.proxy.port' } })
  }
  if (value.proxyRef !== undefined) {
    if (typeof value.proxyRef !== 'string' || !PROXY_REF_PATTERN.test(value.proxyRef)) {
      throw businessError('SETTINGS_INVALID', { context: { field: 'download.proxy.proxyRef' } })
    }
  }
  return {
    mode: 'http',
    host: value.host,
    port: value.port,
    ...(typeof value.proxyRef === 'string' ? { proxyRef: value.proxyRef } : {})
  }
}

function validateStorageSettings(value: unknown): Settings['storage'] {
  if (!isRecord(value)) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'storage' } })
  }
  if (typeof value.autoCleanup !== 'boolean') {
    throw businessError('SETTINGS_INVALID', { context: { field: 'storage.autoCleanup' } })
  }
  const retentionDays = validateIntegerRange(value.retentionDays, 'storage.retentionDays', 1, 365)
  return { autoCleanup: value.autoCleanup, retentionDays }
}

function validateDownloadSettings(value: unknown, legacy: boolean): Settings['download'] {
  if (!isRecord(value)) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'download' } })
  }
  const strategy = validateDownloadStrategy(value.strategy)
  if (legacy) {
    return {
      ...defaultSettings().download,
      strategy
    }
  }
  return {
    strategy,
    concurrency: validateIntegerRange(value.concurrency, 'download.concurrency', 1, 32),
    bandwidthKiB: validateIntegerRange(value.bandwidthKiB, 'download.bandwidthKiB', 0, 1_048_576),
    timeoutMs: validateIntegerRange(value.timeoutMs, 'download.timeoutMs', 5_000, 300_000),
    retry: validateIntegerRange(value.retry, 'download.retry', 0, 5),
    proxy: validateProxySettings(value.proxy)
  }
}

export function validateSettings(value: unknown): Settings {
  if (!isRecord(value)) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'root' } })
  }
  const legacy = value.schemaVersion === SETTINGS_LEGACY_SCHEMA_VERSION
  if (!legacy && value.schemaVersion !== SETTINGS_SCHEMA_VERSION) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'schemaVersion' } })
  }
  if (
    !isRecord(value.java) ||
    !isRecord(value.memory) ||
    !isRecord(value.manualSteps) ||
    (!legacy && !isRecord(value.storage))
  ) {
    throw businessError('SETTINGS_INVALID', { context: { field: 'sections' } })
  }
  const download = validateDownloadSettings(value.download, legacy)
  const storage = legacy ? defaultSettings().storage : validateStorageSettings(value.storage)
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
    download,
    storage,
    java: { mode, ...(path ? { path } : {}), ...(runtimeId ? { runtimeId } : {}) },
    memory: { minMb, maxMb },
    ...(lastInstanceId ? { lastInstanceId } : {}),
    manualSteps: { registrationConfirmed: value.manualSteps.registrationConfirmed }
  }
}

export function mergeSettings(current: Settings, patch: SettingsPatch): Settings {
  if (!isRecord(patch)) throw businessError('SETTINGS_INVALID', { context: { field: 'patch' } })
  const patchValue = patch as SettingsPatch
  const requestedJavaMode = patchValue.java?.mode
  const requestedProxy = patchValue.download?.proxy
  const merged: Settings = {
    ...current,
    download: {
      ...current.download,
      ...(patchValue.download ?? {}),
      proxy: requestedProxy
        ? { ...current.download.proxy, ...requestedProxy }
        : { ...current.download.proxy }
    },
    storage: { ...current.storage, ...(patchValue.storage ?? {}) },
    java: { ...current.java, ...(patchValue.java ?? {}) },
    memory: { ...current.memory, ...(patchValue.memory ?? {}) },
    manualSteps: { ...current.manualSteps, ...(patchValue.manualSteps ?? {}) }
  }
  if (patchValue.download?.proxy && requestedProxy?.mode === 'none') {
    merged.download.proxy = { mode: 'none' }
  }
  if (patchValue.lastInstanceId === null) {
    delete (merged as Partial<Settings>).lastInstanceId
  } else if (typeof patchValue.lastInstanceId === 'string') {
    merged.lastInstanceId = patchValue.lastInstanceId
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
  private readOnly = false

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
    const rawVersion =
      isRecord(result.value) && typeof result.value.schemaVersion === 'number'
        ? result.value.schemaVersion
        : undefined
    if (rawVersion !== undefined && rawVersion > SETTINGS_SCHEMA_VERSION) {
      // A newer launcher wrote this file. Keep it untouched and run this session
      // with defaults rather than downgrading data behind the user's back.
      this.readOnly = true
      this.current = defaultSettings()
      return {
        settings: this.current,
        warnings: [
          businessError('SETTINGS_INVALID', {
            message: '设置文件来自更新版本的启动器，本次会话使用默认设置且不会覆盖原文件。',
            context: { reason: FUTURE_SCHEMA_WARNING, schemaVersion: rawVersion }
          })
        ]
      }
    }
    const legacy = rawVersion === SETTINGS_LEGACY_SCHEMA_VERSION
    try {
      this.current = validateSettings(result.value)
      if (legacy) await this.save(this.current).catch(() => undefined)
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
    if (this.readOnly) {
      throw businessError('SETTINGS_INVALID', {
        message: '设置文件由更新版本的启动器管理，无法在当前版本修改。'
      })
    }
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
