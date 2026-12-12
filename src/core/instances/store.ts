import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  LOADER_TYPES,
  type InstanceLoader,
  type InstancePreferences,
  type InstanceRecord,
  type InstanceSource,
  type InstanceSummary,
  type LoaderType,
  type RootState
} from '../../shared/dto'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import { isJavaExecutablePath, isSafePathSegment } from '../../shared/paths'
import type { DataPaths } from '../data/paths'
import {
  instanceMinecraftPathForRoot,
  instanceRecordLockPath,
  rootInstancesDir
} from '../data/paths'
import { writeJsonAtomic } from '../fs/atomic'
import { javaMajorForMinecraft } from '../java/rules'
import { withFileLock } from '../locks'
import { DEFAULT_ROOT_ID, RootStore } from './roots'

const INSTANCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VERSION_VALUE = /^[A-Za-z0-9._+-]{1,80}$/
const VERSION_ID = /^[A-Za-z0-9._+-]{1,120}$/
const ACCOUNT_REF = /^[A-Za-z0-9._:-]{1,200}$/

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
  if (value.kind === 'resource') {
    if (
      (value.provider !== 'modrinth' && value.provider !== 'curseforge') ||
      typeof value.projectId !== 'string' ||
      value.projectId.length === 0 ||
      value.projectId.length > 80 ||
      typeof value.versionId !== 'string' ||
      value.versionId.length === 0 ||
      value.versionId.length > 80
    ) {
      throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
    }
    return {
      kind: 'resource',
      provider: value.provider,
      projectId: value.projectId,
      versionId: value.versionId,
      sha256
    }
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

export function validateInstancePreferences(value: unknown): InstancePreferences | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    throw businessError('INSTANCE_INVALID', { message: '实例偏好设置无效。' })
  }
  const preferences: InstancePreferences = {}
  if (value.memory !== undefined) {
    if (!isRecord(value.memory)) {
      throw businessError('INSTANCE_INVALID', { message: '实例内存设置无效。' })
    }
    const { minMb, maxMb } = value.memory
    if (
      typeof minMb !== 'number' ||
      !Number.isInteger(minMb) ||
      minMb < 256 ||
      minMb > 65536 ||
      typeof maxMb !== 'number' ||
      !Number.isInteger(maxMb) ||
      maxMb < 256 ||
      maxMb > 65536 ||
      minMb > maxMb
    ) {
      throw businessError('INSTANCE_INVALID', { message: '实例内存设置无效。' })
    }
    preferences.memory = { minMb, maxMb }
  }
  if (value.window !== undefined) {
    if (!isRecord(value.window)) {
      throw businessError('INSTANCE_INVALID', { message: '实例窗口设置无效。' })
    }
    const { width, height, fullscreen } = value.window
    if (
      typeof width !== 'number' ||
      !Number.isInteger(width) ||
      width < 320 ||
      width > 7680 ||
      typeof height !== 'number' ||
      !Number.isInteger(height) ||
      height < 240 ||
      height > 4320
    ) {
      throw businessError('INSTANCE_INVALID', { message: '实例窗口设置无效。' })
    }
    if (fullscreen !== undefined && typeof fullscreen !== 'boolean') {
      throw businessError('INSTANCE_INVALID', { message: '实例窗口设置无效。' })
    }
    preferences.window = { width, height, ...(fullscreen !== undefined ? { fullscreen } : {}) }
  }
  if (value.accountRef !== undefined) {
    if (typeof value.accountRef !== 'string' || !ACCOUNT_REF.test(value.accountRef)) {
      throw businessError('INSTANCE_INVALID', { message: '实例账号偏好无效。' })
    }
    preferences.accountRef = value.accountRef
  }
  return Object.keys(preferences).length > 0 ? preferences : undefined
}

export function validateInstanceRecord(value: unknown): InstanceRecord {
  if (!isRecord(value)) throw businessError('INSTANCE_INVALID', { message: '实例元数据格式无效。' })
  const legacyV1 = value.schemaVersion === 1
  const legacyV2 = value.schemaVersion === 2
  if (!legacyV1 && !legacyV2 && value.schemaVersion !== 3) {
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
    legacyV1 && isRecord(value.loader)
      ? { ...value.loader, minecraftVersion: value.minecraftVersion }
      : value.loader,
    legacyV1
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
  let rootId = DEFAULT_ROOT_ID
  if (!legacyV1 && !legacyV2) {
    if (typeof value.rootId !== 'string' || !INSTANCE_ID.test(value.rootId)) {
      throw businessError('INSTANCE_INVALID', { message: '实例根目录标识无效。' })
    }
    rootId = value.rootId
  }
  let revision = 1
  if (!legacyV1 && !legacyV2) {
    if (
      typeof value.revision !== 'number' ||
      !Number.isInteger(value.revision) ||
      value.revision < 1
    ) {
      throw businessError('INSTANCE_INVALID', { message: '实例修订号无效。' })
    }
    revision = value.revision
  }
  const runtimeJavaMajor = legacyV1
    ? javaMajorForMinecraft(value.minecraftVersion)
    : validateJavaMajor(value.runtimeJavaMajor, '运行 Java 主版本')
  const installerJavaMajor = legacyV1
    ? undefined
    : validateJavaMajor(value.installerJavaMajor, '安装 Java 主版本')
  const preferences = legacyV1 ? undefined : validateInstancePreferences(value.preferences)
  return {
    schemaVersion: 3,
    id: value.id,
    name: value.name,
    directory: value.id,
    rootId,
    minecraftVersion: value.minecraftVersion,
    loader,
    java,
    ...(preferences ? { preferences } : {}),
    revision,
    ...(runtimeJavaMajor !== undefined ? { runtimeJavaMajor } : {}),
    ...(installerJavaMajor !== undefined ? { installerJavaMajor } : {}),
    source: validateInstanceSource(value.source),
    installedAt: value.installedAt,
    installTaskId: value.installTaskId,
    modCount: value.modCount
  }
}

interface RootCandidate {
  rootId: string
  path: string
  state: RootState
}

interface LocatedInstance {
  recordPath: string
  raw: string
  record: InstanceRecord
  sourceSchema: 1 | 2 | 3
  rootPath: string
  rootState: RootState
}

export class InstanceStore {
  constructor(
    private readonly paths: DataPaths,
    private readonly roots?: RootStore
  ) {}

  private async rootCandidates(): Promise<RootCandidate[]> {
    if (!this.roots) {
      return [{ rootId: DEFAULT_ROOT_ID, path: this.paths.root, state: 'ready' }]
    }
    const summaries = await this.roots.list()
    return summaries.map((root) => ({ rootId: root.id, path: root.path, state: root.state }))
  }

  private async findInstanceRoot(instanceId: string): Promise<RootCandidate | undefined> {
    assertInstanceId(instanceId)
    for (const candidate of await this.rootCandidates()) {
      if (candidate.state !== 'ready') continue
      try {
        const info = await stat(join(rootInstancesDir(candidate.path), instanceId, 'instance.json'))
        if (info.isFile()) return candidate
      } catch {
        // Not in this root; try the next registered root.
      }
    }
    return undefined
  }

  async rootPathFor(rootId: string): Promise<string> {
    if (!this.roots) {
      if (rootId !== DEFAULT_ROOT_ID) throw businessError('ROOT_NOT_FOUND')
      return this.paths.root
    }
    return this.roots.pathOf(rootId)
  }

  async list(): Promise<InstanceSummary[]> {
    const instances: InstanceSummary[] = []
    for (const candidate of await this.rootCandidates()) {
      if (candidate.state !== 'ready') continue
      let entries: DirectoryEntry[]
      try {
        entries = await readdir(rootInstancesDir(candidate.path), { withFileTypes: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
        continue
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        if (!INSTANCE_ID.test(entry.name)) continue
        try {
          const record = await this.readRecordFromRoot(entry.name, candidate)
          instances.push({
            ...record,
            playable: await this.isPlayable(record),
            rootState: 'ready'
          })
        } catch {
          // Incomplete or corrupted instance directories are not listed as playable.
        }
      }
    }
    instances.sort((a, b) => b.installedAt.localeCompare(a.installedAt))
    return instances
  }

  async get(instanceId: string): Promise<InstanceSummary> {
    assertInstanceId(instanceId)
    const located = await this.locate(instanceId)
    await this.migrateIfNeeded(located)
    const playable = await this.isPlayableAt(located.record, located.rootPath)
    return {
      ...located.record,
      playable,
      rootState: located.rootState,
      ...(playable ? {} : { issue: businessError('INSTANCE_INVALID') })
    }
  }

  private async migrateIfNeeded(located: LocatedInstance): Promise<void> {
    if (located.sourceSchema === 3) return
    const needsVersionMetadata = located.sourceSchema === 1
    if (needsVersionMetadata && !(await this.versionMetadataExists(located.record.loader.versionId))) {
      return
    }
    // Migration is opportunistic: if another process is writing the record,
    // this read still succeeds and the next read retries the migration.
    await withFileLock(
      instanceRecordLockPath(this.paths, located.record.id),
      () => this.migrateLegacyRecord(located.record.id),
      { purpose: 'instance-migration', staleAfterMs: 60_000 }
    ).catch(() => undefined)
  }

  private async locate(instanceId: string): Promise<LocatedInstance> {
    assertInstanceId(instanceId)
    const candidate = await this.findInstanceRoot(instanceId)
    if (!candidate) throw businessError('INSTANCE_NOT_FOUND')
    return this.readLocated(instanceId, candidate)
  }

  async readRecord(instanceId: string): Promise<InstanceRecord> {
    const current = await this.locate(instanceId)
    await this.migrateIfNeeded(current)
    return current.record
  }

  private async readLocated(instanceId: string, candidate: RootCandidate): Promise<LocatedInstance> {
    assertInstanceId(instanceId)
    const recordPath = join(rootInstancesDir(candidate.path), instanceId, 'instance.json')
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
    if (record.rootId !== candidate.rootId) throw businessError('INSTANCE_INVALID')
    const sourceSchema =
      isRecord(parsed) && (parsed.schemaVersion === 1 || parsed.schemaVersion === 2)
        ? parsed.schemaVersion
        : 3
    return {
      recordPath,
      raw,
      record,
      sourceSchema,
      rootPath: candidate.path,
      rootState: candidate.state
    }
  }

  private async readRecordFromRoot(
    instanceId: string,
    candidate: RootCandidate
  ): Promise<InstanceRecord> {
    const located = await this.readLocated(instanceId, candidate)
    return located.record
  }

  private async migrateLegacyRecord(instanceId: string): Promise<void> {
    let latest: LocatedInstance
    try {
      latest = await this.locate(instanceId)
    } catch {
      return
    }
    if (latest.sourceSchema === 3) return
    if (latest.sourceSchema === 1 && !(await this.versionMetadataExists(latest.record.loader.versionId)))
      return
    await this.persistLegacyMigration(latest.recordPath, latest.raw, latest.record, latest.sourceSchema)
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
    record: InstanceRecord,
    sourceSchema: 1 | 2 | 3
  ): Promise<void> {
    if (sourceSchema === 3) return
    const backupPath = `${recordPath}.schema${sourceSchema}.bak`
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

  async rename(instanceId: string, name: string): Promise<InstanceRecord> {
    const normalized = name.trim()
    if (normalized.length === 0 || normalized.length > 120) {
      throw businessError('INVALID_INPUT', { context: { field: 'name' } })
    }
    return this.updateRecord(instanceId, 'instance-rename', (current) => ({
      ...current,
      name: normalized
    }))
  }

  async updateJava(instanceId: string, java: InstanceRecord['java']): Promise<InstanceRecord> {
    return this.updateRecord(instanceId, 'instance-update-java', (current) => ({ ...current, java }))
  }

  async updateModCount(instanceId: string, modCount: number): Promise<InstanceRecord> {
    return this.updateRecord(instanceId, 'instance-update-mod-count', (current) => ({
      ...current,
      modCount
    }))
  }

  async updatePreferences(
    instanceId: string,
    patch: {
      memory?: { minMb: number; maxMb: number } | null
      window?: { width: number; height: number; fullscreen?: boolean } | null
      accountRef?: string | null
    }
  ): Promise<InstanceRecord> {
    return this.updateRecord(instanceId, 'instance-update-preferences', (current) => {
      const preferences: InstancePreferences = { ...(current.preferences ?? {}) }
      if (patch.memory === null) delete preferences.memory
      else if (patch.memory) preferences.memory = patch.memory
      if (patch.window === null) delete preferences.window
      else if (patch.window) preferences.window = patch.window
      if (patch.accountRef === null) delete preferences.accountRef
      else if (typeof patch.accountRef === 'string') preferences.accountRef = patch.accountRef
      return {
        ...current,
        ...(Object.keys(preferences).length > 0 ? { preferences } : { preferences: undefined })
      }
    })
  }

  private async updateRecord(
    instanceId: string,
    purpose: string,
    update: (current: InstanceRecord) => InstanceRecord
  ): Promise<InstanceRecord> {
    assertInstanceId(instanceId)
    return enqueueInstanceWrite(instanceId, () =>
      this.withRecordLock(instanceId, purpose, async () => {
        const located = await this.locate(instanceId)
        const candidate = update(located.record)
        const next = validateInstanceRecord({
          ...candidate,
          preferences: candidate.preferences,
          revision: located.record.revision + 1
        })
        await this.persistLegacyMigration(
          located.recordPath,
          located.raw,
          located.record,
          located.sourceSchema
        )
        await writeJsonAtomic(located.recordPath, next)
        return next
      })
    )
  }

  /** Removes the whole instance directory, including saves and mods. */
  async remove(instanceId: string): Promise<void> {
    assertInstanceId(instanceId)
    await enqueueInstanceWrite(instanceId, () =>
      this.withRecordLock(instanceId, 'instance-remove', async () => {
        const located = await this.locate(instanceId)
        try {
          await rm(join(rootInstancesDir(located.rootPath), instanceId), {
            recursive: true,
            force: true
          })
        } catch (error) {
          throw businessError('IO_ERROR', {
            context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
          })
        }
      })
    )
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
    let rootPath: string
    try {
      rootPath = await this.rootPathFor(record.rootId)
    } catch {
      return false
    }
    return this.isPlayableAt(record, rootPath)
  }

  private async isPlayableAt(record: InstanceRecord, rootPath: string): Promise<boolean> {
    const instanceDir = join(rootInstancesDir(rootPath), record.id)
    try {
      // instance.json is the commit marker: installs rename a fully staged
      // directory into place, so a marker without a content directory means
      // the instance was damaged after commit and must not be launched.
      const [marker, content] = await Promise.all([
        stat(join(instanceDir, 'instance.json')),
        stat(instanceMinecraftPathForRoot(rootPath, record.id))
      ])
      return marker.isFile() && content.isDirectory()
    } catch {
      return false
    }
  }
}
