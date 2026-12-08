import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  LOADER_TYPES,
  type InstanceLoader,
  type InstanceRecord,
  type InstanceSource,
  type InstanceSummary,
  type LoaderType
} from '../../shared/dto'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import { isJavaExecutablePath, isSafePathSegment } from '../../shared/paths'
import type { DataPaths } from '../data/paths'
import { instanceMinecraftPath, instancePath, instanceRecordLockPath } from '../data/paths'
import { writeJsonAtomic } from '../fs/atomic'
import { javaMajorForMinecraft } from '../java/rules'
import { withFileLock } from '../locks'

const INSTANCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VERSION_VALUE = /^[A-Za-z0-9._+-]{1,80}$/
const VERSION_ID = /^[A-Za-z0-9._+-]{1,120}$/

const instanceWriteQueues = new Map<string, Promise<unknown>>()
const RECORD_LOCK_RETRY_MS = 25
const RECORD_LOCK_WAIT_MS = 2_000

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function enqueueInstanceWrite<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = instanceWriteQueues.get(key) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(action)
  instanceWriteQueues.set(key, next)
  const cleanup = (): void => {
    if (instanceWriteQueues.get(key) === next) instanceWriteQueues.delete(key)
  }
  void next.then(cleanup, cleanup)
  return next
}

interface DirectoryEntry {
  name: string
  isDirectory(): boolean
}

export function assertInstanceId(instanceId: string): void {
  if (typeof instanceId !== 'string' || !INSTANCE_ID.test(instanceId)) {
    throw businessError('INSTANCE_NOT_FOUND')
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateInstanceSource(value: unknown): InstanceSource {
  if (
    !isRecord(value) ||
    typeof value.kind !== 'string' ||
    (value.kind !== 'manual' && typeof value.sha256 !== 'string') ||
    (value.kind !== 'manual' && !/^[0-9a-f]{64}$/i.test(value.sha256 as string))
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
  }
  if (value.kind === 'manual') return { kind: 'manual' }
  const sha256 = (value.sha256 as string).toLowerCase()
  if (value.kind === 'local') {
    if (typeof value.fileName !== 'string' || value.fileName.length === 0) {
      throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
    }
    return { kind: 'local', fileName: value.fileName, sha256 }
  }
  if (value.kind === 'featured') {
    if (typeof value.packVersion !== 'string' || value.packVersion.length === 0) {
      throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
    }
    return { kind: 'featured', packVersion: value.packVersion, sha256 }
  }
  throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
}

export function legacyFabricVersionId(minecraftVersion: string, loaderVersion: string): string {
  return `fabric-loader-${loaderVersion}-${minecraftVersion}`
}

function validateLoader(value: unknown, legacy: boolean): InstanceLoader {
  if (!isRecord(value)) {
    throw businessError('INSTANCE_INVALID', { message: '实例加载器信息无效。' })
  }
  const type = value.type
  if (typeof type !== 'string' || !LOADER_TYPES.includes(type as LoaderType)) {
    throw businessError('INSTANCE_INVALID', { message: '实例加载器类型无效。' })
  }
  if (legacy && type !== 'fabric') {
    throw businessError('INSTANCE_INVALID', { message: '旧版实例加载器信息无效。' })
  }
  if (
    typeof value.version !== 'string' ||
    !VERSION_VALUE.test(value.version) ||
    !isSafePathSegment(value.version)
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例加载器版本无效。' })
  }
  const versionId = legacy
    ? legacyFabricVersionId(
        typeof value.minecraftVersion === 'string' ? value.minecraftVersion : '',
        value.version
      )
    : value.versionId
  if (
    typeof versionId !== 'string' ||
    !VERSION_ID.test(versionId) ||
    !isSafePathSegment(versionId)
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例加载器版本目录无效。' })
  }
  return { type: type as LoaderType, version: value.version, versionId }
}

function validateJavaMajor(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 8 || value > 99) {
    throw businessError('INSTANCE_INVALID', { message: `实例 ${field} 无效。` })
  }
  return value
}

const JAVA_RUNTIME_ID = /^[A-Za-z0-9._-]{1,80}$/
const JAVA_PATH_LIMIT = 4096

function validateJavaSelection(value: unknown): InstanceRecord['java'] {
  if (!isRecord(value) || typeof value.mode !== 'string') {
    throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
  }
  if (value.mode === 'auto') {
    if (value.path !== undefined || value.runtimeId !== undefined) {
      throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
    }
    return { mode: 'auto' }
  }
  if (value.mode === 'manual') {
    if (value.runtimeId !== undefined) {
      throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
    }
    if (typeof value.path !== 'string') {
      throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
    }
    const path = value.path.trim()
    if (path.length > JAVA_PATH_LIMIT || !isJavaExecutablePath(path)) {
      throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
    }
    return { mode: 'manual', path }
  }
  if (value.mode === 'managed') {
    if (value.path !== undefined) {
      throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
    }
    if (
      typeof value.runtimeId !== 'string' ||
      !JAVA_RUNTIME_ID.test(value.runtimeId) ||
      !isSafePathSegment(value.runtimeId)
    ) {
      throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
    }
    return { mode: 'managed', runtimeId: value.runtimeId }
  }
  throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
}

export function validateInstanceRecord(value: unknown): InstanceRecord {
  if (!isRecord(value)) throw businessError('INSTANCE_INVALID', { message: '实例元数据格式无效。' })
  const legacy = value.schemaVersion === 1
  if (!legacy && value.schemaVersion !== 2) {
    throw businessError('INSTANCE_INVALID', { message: '实例元数据版本不兼容。' })
  }
  if (typeof value.id !== 'string' || !INSTANCE_ID.test(value.id)) {
    throw businessError('INSTANCE_INVALID', { message: '实例 ID 无效。' })
  }
  if (value.directory !== value.id) {
    throw businessError('INSTANCE_INVALID', { message: '实例目录与 ID 不一致。' })
  }
  if (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > 120) {
    throw businessError('INSTANCE_INVALID', { message: '实例名称无效。' })
  }
  if (
    typeof value.minecraftVersion !== 'string' ||
    !/^[A-Za-z0-9._-]{1,40}$/.test(value.minecraftVersion) ||
    !isSafePathSegment(value.minecraftVersion)
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例游戏版本无效。' })
  }
  const loader = validateLoader(
    legacy && isRecord(value.loader)
      ? { ...value.loader, minecraftVersion: value.minecraftVersion }
      : value.loader,
    legacy
  )
  const java = validateJavaSelection(value.java)
  if (typeof value.installedAt !== 'string' || Number.isNaN(Date.parse(value.installedAt))) {
    throw businessError('INSTANCE_INVALID', { message: '实例安装时间无效。' })
  }
  if (typeof value.installTaskId !== 'string' || value.installTaskId.length === 0) {
    throw businessError('INSTANCE_INVALID', { message: '实例安装任务无效。' })
  }
  if (
    typeof value.modCount !== 'number' ||
    !Number.isInteger(value.modCount) ||
    value.modCount < 0
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例 Mod 数量无效。' })
  }
  const runtimeJavaMajor = legacy
    ? javaMajorForMinecraft(value.minecraftVersion)
    : validateJavaMajor(value.runtimeJavaMajor, '运行 Java 主版本')
  const installerJavaMajor = legacy
    ? undefined
    : validateJavaMajor(value.installerJavaMajor, '安装 Java 主版本')
  return {
    schemaVersion: 2,
    id: value.id,
    name: value.name,
    directory: value.id,
    minecraftVersion: value.minecraftVersion,
    loader,
    java,
    ...(runtimeJavaMajor !== undefined ? { runtimeJavaMajor } : {}),
    ...(installerJavaMajor !== undefined ? { installerJavaMajor } : {}),
    source: validateInstanceSource(value.source),
    installedAt: value.installedAt,
    installTaskId: value.installTaskId,
    modCount: value.modCount
  }
}

export class InstanceStore {
  constructor(private readonly paths: DataPaths) {}

  async list(): Promise<InstanceSummary[]> {
    let entries: DirectoryEntry[]
    try {
      entries = await readdir(this.paths.instancesDir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw businessError('IO_ERROR', {
        context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
      })
    }
    const instances: InstanceSummary[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!INSTANCE_ID.test(entry.name)) continue
      try {
        const record = await this.readRecord(entry.name)
        instances.push({
          ...record,
          playable: await this.isPlayable(record)
        })
      } catch {
        // Incomplete or corrupted instance directories are not listed as playable.
      }
    }
    instances.sort((a, b) => b.installedAt.localeCompare(a.installedAt))
    return instances
  }

  async get(instanceId: string): Promise<InstanceSummary> {
    assertInstanceId(instanceId)
    const record = await this.readRecord(instanceId)
    const playable = await this.isPlayable(record)
    return {
      ...record,
      playable,
      ...(playable ? {} : { issue: businessError('INSTANCE_INVALID') })
    }
  }

  async readRecord(instanceId: string): Promise<InstanceRecord> {
    const current = await this.readValidatedRecord(instanceId)
    if (current.legacy && (await this.versionMetadataExists(current.record.loader.versionId))) {
      // Migration is opportunistic: if another process is writing the record,
      // this read still succeeds and the next read retries the migration.
      await withFileLock(
        instanceRecordLockPath(this.paths, instanceId),
        () => this.migrateLegacyRecord(instanceId),
        { purpose: 'instance-migration', staleAfterMs: 60_000 }
      ).catch(() => undefined)
    }
    return current.record
  }

  private async readValidatedRecord(instanceId: string): Promise<{
    recordPath: string
    raw: string
    record: InstanceRecord
    legacy: boolean
  }> {
    assertInstanceId(instanceId)
    const recordPath = join(instancePath(this.paths, instanceId), 'instance.json')
    let raw: string
    try {
      raw = await readFile(recordPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw businessError('INSTANCE_NOT_FOUND')
      throw businessError('IO_ERROR', {
        context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
      })
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw businessError('INSTANCE_INVALID')
    }
    const record = validateInstanceRecord(parsed)
    if (record.id !== instanceId) throw businessError('INSTANCE_INVALID')
    return { recordPath, raw, record, legacy: isRecord(parsed) && parsed.schemaVersion === 1 }
  }

  private async migrateLegacyRecord(instanceId: string): Promise<void> {
    let latest: Awaited<ReturnType<InstanceStore['readValidatedRecord']>>
    try {
      latest = await this.readValidatedRecord(instanceId)
    } catch {
      return
    }
    if (!latest.legacy) return
    if (!(await this.versionMetadataExists(latest.record.loader.versionId))) return
    await this.persistLegacyMigration(latest.recordPath, latest.raw, latest.record)
  }

  private async versionMetadataExists(versionId: string): Promise<boolean> {
    if (!VERSION_ID.test(versionId)) return false
    try {
      const info = await stat(join(this.paths.gameDir, 'versions', versionId, `${versionId}.json`))
      return info.isFile()
    } catch {
      return false
    }
  }

  private async persistLegacyMigration(
    recordPath: string,
    originalRaw: string,
    record: InstanceRecord
  ): Promise<void> {
    const backupPath = `${recordPath}.schema1.bak`
    try {
      await writeFile(backupPath, originalRaw, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return
    }
    try {
      await writeJsonAtomic(recordPath, record)
    } catch {
      // The original record remains authoritative; a later read can retry the
      // migration after the write problem is resolved.
    }
  }

  async updateJava(instanceId: string, java: InstanceRecord['java']): Promise<InstanceRecord> {
    assertInstanceId(instanceId)
    return enqueueInstanceWrite(instanceId, () =>
      this.withRecordLock(instanceId, 'instance-update-java', async () => {
        const current = await this.readValidatedRecord(instanceId)
        const updated = validateInstanceRecord({ ...current.record, java })
        await this.writeLegacyBackup(current.recordPath, current.raw, current.legacy)
        await writeJsonAtomic(current.recordPath, updated)
        return updated
      })
    )
  }

  async updateModCount(instanceId: string, modCount: number): Promise<InstanceRecord> {
    assertInstanceId(instanceId)
    return enqueueInstanceWrite(instanceId, () =>
      this.withRecordLock(instanceId, 'instance-update-mod-count', async () => {
        const current = await this.readValidatedRecord(instanceId)
        const updated = validateInstanceRecord({ ...current.record, modCount })
        await this.writeLegacyBackup(current.recordPath, current.raw, current.legacy)
        await writeJsonAtomic(current.recordPath, updated)
        return updated
      })
    )
  }

  /** Removes the whole instance directory, including saves and mods. */
  async remove(instanceId: string): Promise<void> {
    assertInstanceId(instanceId)
    await enqueueInstanceWrite(instanceId, () =>
      this.withRecordLock(instanceId, 'instance-remove', async () => {
        try {
          await rm(instancePath(this.paths, instanceId), { recursive: true, force: true })
        } catch (error) {
          throw businessError('IO_ERROR', {
            context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
          })
        }
      })
    )
  }

  private async writeLegacyBackup(recordPath: string, raw: string, legacy: boolean): Promise<void> {
    if (!legacy) return
    try {
      await writeFile(`${recordPath}.schema1.bak`, raw, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return
    }
  }

  /**
   * In-process writes are already queued per instance; this lock additionally
   * serializes instance.json writers across launcher processes. A short retry
   * hides normal contention without masking a genuinely stuck holder.
   */
  private async withRecordLock<T>(
    instanceId: string,
    purpose: string,
    action: () => Promise<T>
  ): Promise<T> {
    const lockPath = instanceRecordLockPath(this.paths, instanceId)
    const deadline = Date.now() + RECORD_LOCK_WAIT_MS
    for (;;) {
      try {
        return await withFileLock(lockPath, action, { purpose, staleAfterMs: 60_000 })
      } catch (error) {
        const detail = unwrapBusinessError(error)
        if (detail?.code !== 'LOCKED' || Date.now() >= deadline) throw error
        await wait(RECORD_LOCK_RETRY_MS)
      }
    }
  }

  async isPlayable(record: InstanceRecord): Promise<boolean> {
    const instanceDir = instancePath(this.paths, record.id)
    try {
      // instance.json is the commit marker: installs rename a fully staged
      // directory into place, so a marker without a content directory means
      // the instance was damaged after commit and must not be launched.
      const [marker, content] = await Promise.all([
        stat(join(instanceDir, 'instance.json')),
        stat(instanceMinecraftPath(this.paths, record.id))
      ])
      return marker.isFile() && content.isDirectory()
    } catch {
      return false
    }
  }
}
