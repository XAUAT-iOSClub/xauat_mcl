import { randomUUID } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import type {
  TaskProgress,
  TaskSnapshot,
  TaskStage,
  TaskStatus,
  TaskTarget,
  TaskType
} from '../../shared/dto'
import {
  businessError,
  errorFromUnknown,
  isBusinessError,
  type BusinessError
} from '../../shared/errors'
import type { DataPaths } from '../data/paths'
import { taskFilePath } from '../data/paths'
import { ensureDirectory, writeJsonAtomic } from '../fs/atomic'
import { InstanceStore } from '../instances/store'

export type TaskSource = 'official' | 'mirror' | 'cache'

export interface TaskRunnerContext {
  taskId: string
  signal: AbortSignal
  setStage(stage: TaskStage): void
  setProgress(progress: TaskProgress): void
  setSource(source: TaskSource): void
}

export interface TaskResult {
  instanceId?: string
  runtimeId?: string
}

export type TaskRunner = (context: TaskRunnerContext) => Promise<TaskResult | void>

export type TaskMetadata = Record<string, string | number | boolean>

export interface TaskDefinition {
  type: TaskType
  target: TaskTarget
  dedupeKey: string
  metadata?: TaskMetadata
  runner: TaskRunner
  retryOf?: string
}

export interface CreateTaskResult {
  snapshot: TaskSnapshot
  reused: boolean
}

interface StoredTask {
  snapshot: TaskSnapshot
  dedupeKey: string
  metadata: TaskMetadata
}

interface PersistedTask {
  schemaVersion: 1
  dedupeKey: string
  metadata: TaskMetadata
  snapshot: TaskSnapshot
}

const TASK_TYPES: readonly TaskType[] = [
  'install-local',
  'install-featured',
  'create-instance',
  'java-install',
  'instance-copy',
  'instance-import',
  'instance-backup',
  'instance-restore',
  'instance-migrate',
  'resource-install',
  'resource-update',
  'modpack-import',
  'diagnostics-repair'
]
const TASK_STATUSES: readonly TaskStatus[] = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled'
]
const TASK_STAGES: readonly TaskStage[] = [
  'queued',
  'resolving',
  'downloading',
  'verifying',
  'installing',
  'committing',
  'done',
  'needs-action',
  'recovering'
]
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TASK_FILE_PATTERN = /^[0-9a-f-]{36}\.json$/i
const PROGRESS_PERSIST_INTERVAL_MS = 2_000

function clearSpeed(progress: TaskProgress): TaskProgress {
  if (progress.bytesPerSecond === undefined) return progress
  const next: TaskProgress = { ...progress }
  delete next.bytesPerSecond
  return next
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTerminal(status: TaskStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

function normalizeProgress(value: unknown): TaskProgress | undefined {
  if (!isRecord(value)) return undefined
  const completedBytes = value.completedBytes
  const completedFiles = value.completedFiles
  if (typeof completedBytes !== 'number' || !Number.isFinite(completedBytes) || completedBytes < 0)
    return undefined
  if (typeof completedFiles !== 'number' || !Number.isInteger(completedFiles) || completedFiles < 0)
    return undefined
  const progress: TaskProgress = { completedBytes, completedFiles }
  if (
    typeof value.totalBytes === 'number' &&
    Number.isFinite(value.totalBytes) &&
    value.totalBytes >= 0
  ) {
    progress.totalBytes = value.totalBytes
  }
  if (
    typeof value.totalFiles === 'number' &&
    Number.isInteger(value.totalFiles) &&
    value.totalFiles >= 0
  ) {
    progress.totalFiles = value.totalFiles
  }
  if (
    typeof value.percent === 'number' &&
    Number.isFinite(value.percent) &&
    value.percent >= 0 &&
    value.percent <= 100
  ) {
    progress.percent = value.percent
  }
  if (
    typeof value.bytesPerSecond === 'number' &&
    Number.isFinite(value.bytesPerSecond) &&
    value.bytesPerSecond >= 0
  ) {
    progress.bytesPerSecond = value.bytesPerSecond
  }
  return progress
}

function normalizeTarget(value: unknown): TaskTarget | undefined {
  if (
    !isRecord(value) ||
    typeof value.instanceName !== 'string' ||
    value.instanceName.length === 0 ||
    value.instanceName.length > 200
  ) {
    return undefined
  }
  const target: TaskTarget = { instanceName: value.instanceName }
  if (typeof value.instanceId === 'string' && UUID_PATTERN.test(value.instanceId))
    target.instanceId = value.instanceId
  if (typeof value.packSha256 === 'string' && /^[0-9a-f]{64}$/i.test(value.packSha256))
    target.packSha256 = value.packSha256
  if (typeof value.packVersion === 'string' && value.packVersion.length <= 80)
    target.packVersion = value.packVersion
  if (typeof value.runtimeId === 'string' && value.runtimeId.length <= 80)
    target.runtimeId = value.runtimeId
  if (typeof value.resourceName === 'string' && value.resourceName.length <= 200)
    target.resourceName = value.resourceName
  if (typeof value.provider === 'string' && /^[a-z]{2,20}$/.test(value.provider))
    target.provider = value.provider
  if (typeof value.projectId === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(value.projectId))
    target.projectId = value.projectId
  if (typeof value.versionId === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(value.versionId))
    target.versionId = value.versionId
  return target
}

function normalizeError(value: unknown): BusinessError | undefined {
  if (!isBusinessError(value)) return undefined
  return value
}

function normalizeMetadata(value: unknown): TaskMetadata | undefined {
  if (!isRecord(value)) return undefined
  const metadata: TaskMetadata = {}
  let count = 0
  for (const [key, item] of Object.entries(value)) {
    if (key.length > 80) return undefined
    if (typeof item === 'string') {
      if (item.length > 2048) return undefined
      metadata[key] = item
    } else if (typeof item === 'number' && Number.isFinite(item)) {
      metadata[key] = item
    } else if (typeof item === 'boolean') {
      metadata[key] = item
    } else {
      return undefined
    }
    count += 1
    if (count > 16) return undefined
  }
  return metadata
}

function normalizeSnapshot(value: unknown): TaskSnapshot | undefined {
  if (!isRecord(value)) return undefined
  const id = value.id
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) return undefined
  if (!TASK_TYPES.includes(value.type as TaskType)) return undefined
  if (!TASK_STATUSES.includes(value.status as TaskStatus)) return undefined
  if (!TASK_STAGES.includes(value.stage as TaskStage)) return undefined
  const target = normalizeTarget(value.target)
  const progress = normalizeProgress(value.progress)
  if (!target || !progress) return undefined
  if (typeof value.revision !== 'number' || !Number.isInteger(value.revision) || value.revision < 1)
    return undefined
  if (typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt)))
    return undefined
  if (typeof value.updatedAt !== 'string' || Number.isNaN(Date.parse(value.updatedAt)))
    return undefined
  const snapshot: TaskSnapshot = {
    id,
    type: value.type as TaskType,
    target,
    status: value.status as TaskStatus,
    stage: value.stage as TaskStage,
    progress,
    revision: value.revision,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt
  }
  if (value.source === 'official' || value.source === 'mirror' || value.source === 'cache')
    snapshot.source = value.source
  const error = normalizeError(value.error)
  if (error) snapshot.error = error
  if (typeof value.retryOf === 'string' && UUID_PATTERN.test(value.retryOf))
    snapshot.retryOf = value.retryOf
  if (isRecord(value.result)) {
    const result: TaskSnapshot['result'] = {}
    if (typeof value.result.instanceId === 'string') result.instanceId = value.result.instanceId
    if (typeof value.result.runtimeId === 'string') result.runtimeId = value.result.runtimeId
    if (Object.keys(result).length > 0) snapshot.result = result
  }
  return snapshot
}

export class TaskManager {
  private readonly tasks = new Map<string, StoredTask>()
  private readonly controllers = new Map<string, AbortController>()
  private readonly running = new Map<string, Promise<void>>()
  private readonly listeners = new Set<(snapshot: TaskSnapshot) => void>()
  private readonly writeChains = new Map<string, Promise<void>>()
  private readonly pendingWrites = new Set<string>()
  private readonly persistTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly lastPersistedAt = new Map<string, number>()
  private readonly cancelRequested = new Set<string>()
  private initialized = false
  private shuttingDown = false

  constructor(
    private readonly paths: DataPaths,
    private readonly onError?: (error: unknown) => void,
    private readonly instanceStore?: InstanceStore
  ) {}

  async init(): Promise<void> {
    if (this.initialized) return
    await ensureDirectory(this.paths.tasksDir)
    let files: string[]
    try {
      files = await readdir(this.paths.tasksDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') files = []
      else throw error
    }

    const instanceStore = this.instanceStore ?? new InstanceStore(this.paths)
    let instances: Awaited<ReturnType<InstanceStore['list']>> | undefined
    for (const file of files) {
      if (!TASK_FILE_PATTERN.test(file)) continue
      const parsed = await this.readPersistedTask(file)
      if (!parsed) continue
      this.tasks.set(parsed.snapshot.id, parsed)
    }

    for (const task of this.tasks.values()) {
      if (isTerminal(task.snapshot.status)) continue
      const isInstallTask = task.snapshot.type !== 'java-install'
      if (isInstallTask) {
        instances ??= await instanceStore.list().catch(() => [])
        const committed = instances.find((instance) => instance.installTaskId === task.snapshot.id)
        if (committed) {
          this.mutate(task.snapshot.id, (snapshot) => ({
            ...snapshot,
            status: 'succeeded',
            stage: 'done',
            result: { instanceId: committed.id }
          }))
          continue
        }
      }
      this.mutate(task.snapshot.id, (snapshot) => ({
        ...snapshot,
        status: 'failed',
        error: businessError('TASK_INTERRUPTED')
      }))
    }

    this.initialized = true
    await this.flush()
  }

  list(): TaskSnapshot[] {
    return [...this.tasks.values()]
      .map((task) => task.snapshot)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  get(taskId: string): TaskSnapshot | undefined {
    return this.tasks.get(taskId)?.snapshot
  }

  getDefinition(
    taskId: string
  ): { snapshot: TaskSnapshot; dedupeKey: string; metadata: TaskMetadata } | undefined {
    const task = this.tasks.get(taskId)
    if (!task) return undefined
    return { snapshot: task.snapshot, dedupeKey: task.dedupeKey, metadata: { ...task.metadata } }
  }

  subscribe(listener: (snapshot: TaskSnapshot) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async create(definition: TaskDefinition): Promise<CreateTaskResult> {
    if (this.shuttingDown)
      throw businessError('TASK_CONFLICT', { message: '应用正在退出，无法创建任务。' })
    const active = [...this.tasks.values()].find(
      (task) => task.dedupeKey === definition.dedupeKey && !isTerminal(task.snapshot.status)
    )
    if (active) return { snapshot: active.snapshot, reused: true }

    const now = new Date().toISOString()
    const snapshot: TaskSnapshot = {
      id: randomUUID(),
      type: definition.type,
      target: { ...definition.target },
      status: 'queued',
      stage: 'queued',
      progress: { completedBytes: 0, completedFiles: 0 },
      revision: 1,
      createdAt: now,
      updatedAt: now,
      ...(definition.retryOf ? { retryOf: definition.retryOf } : {})
    }
    const stored: StoredTask = {
      snapshot,
      dedupeKey: definition.dedupeKey,
      metadata: { ...(definition.metadata ?? {}) }
    }
    this.tasks.set(snapshot.id, stored)
    this.schedulePersist(snapshot.id)
    this.emit(snapshot)
    this.start(snapshot.id, definition.runner)
    return { snapshot, reused: false }
  }

  async cancel(taskId: string): Promise<TaskSnapshot> {
    const task = this.tasks.get(taskId)
    if (!task) throw businessError('TASK_NOT_FOUND')
    if (isTerminal(task.snapshot.status)) {
      throw businessError('TASK_CONFLICT', { message: '任务已结束，无法取消。' })
    }
    const controller = this.controllers.get(taskId)
    if (!controller) {
      this.mutate(taskId, (snapshot) => ({
        ...snapshot,
        status: 'cancelled',
        stage: snapshot.stage
      }))
      return this.tasks.get(taskId)!.snapshot
    }
    this.cancelRequested.add(taskId)
    controller.abort()
    return this.tasks.get(taskId)!.snapshot
  }

  async retry(taskId: string, runner: TaskRunner, dedupeKey?: string): Promise<CreateTaskResult> {
    const task = this.tasks.get(taskId)
    if (!task) throw businessError('TASK_NOT_FOUND')
    if (!isTerminal(task.snapshot.status) || task.snapshot.status === 'succeeded') {
      throw businessError('TASK_CONFLICT', { message: '仅失败或取消的任务可以重试。' })
    }
    return this.create({
      type: task.snapshot.type,
      target: { ...task.snapshot.target },
      dedupeKey: dedupeKey ?? task.dedupeKey,
      metadata: { ...task.metadata },
      runner,
      retryOf: taskId
    })
  }

  async remove(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId)
    if (!task) throw businessError('TASK_NOT_FOUND')
    if (!isTerminal(task.snapshot.status)) {
      throw businessError('TASK_CONFLICT', { message: '进行中的任务无法删除，请先取消。' })
    }
    this.clearPersistTimer(taskId)
    this.pendingWrites.delete(taskId)
    const pending = this.writeChains.get(taskId)
    if (pending) await pending
    this.tasks.delete(taskId)
    this.writeChains.delete(taskId)
    this.lastPersistedAt.delete(taskId)
    await rm(taskFilePath(this.paths, taskId), { force: true })
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    for (const controller of this.controllers.values()) controller.abort()
    await Promise.allSettled([...this.running.values()])
    await this.flush()
  }

  private start(taskId: string, runner: TaskRunner): void {
    const promise = this.run(taskId, runner).catch((error: unknown) => {
      this.onError?.(error)
    })
    this.running.set(taskId, promise)
    void promise.finally(() => {
      this.running.delete(taskId)
    })
  }

  private async run(taskId: string, runner: TaskRunner): Promise<void> {
    const task = this.tasks.get(taskId)
    if (!task) return
    const controller = new AbortController()
    this.controllers.set(taskId, controller)
    this.mutate(taskId, (snapshot) => ({ ...snapshot, status: 'running' }))

    const context: TaskRunnerContext = {
      taskId,
      signal: controller.signal,
      setStage: (stage) => {
        this.mutate(taskId, (snapshot) =>
          snapshot.stage === stage
            ? snapshot
            : {
                ...snapshot,
                stage,
                progress:
                  stage === 'downloading' ? snapshot.progress : clearSpeed(snapshot.progress)
              }
        )
      },
      setProgress: (progress) => {
        this.mutate(taskId, (snapshot) => ({ ...snapshot, progress: { ...progress } }), 'throttled')
      },
      setSource: (source) => {
        this.mutate(taskId, (snapshot) =>
          snapshot.source === source ? snapshot : { ...snapshot, source }
        )
      }
    }

    try {
      const result = await runner(context)
      this.mutate(taskId, (snapshot) => ({
        ...snapshot,
        status: 'succeeded',
        stage: 'done',
        progress: clearSpeed(snapshot.progress),
        ...(result ? { result: { ...result } } : {})
      }))
    } catch (error) {
      const mapped = errorFromUnknown(error)
      const cancelled =
        mapped.code === 'DOWNLOAD_CANCELLED' ||
        (controller.signal.aborted && mapped.code === 'TASK_CANCELLED')
      this.mutate(taskId, (snapshot) =>
        cancelled
          ? { ...snapshot, status: 'cancelled', progress: clearSpeed(snapshot.progress) }
          : {
              ...snapshot,
              status: 'failed',
              progress: clearSpeed(snapshot.progress),
              error: mapped
            }
      )
    } finally {
      this.controllers.delete(taskId)
      this.cancelRequested.delete(taskId)
    }
  }

  private mutate(
    taskId: string,
    update: (snapshot: TaskSnapshot) => TaskSnapshot,
    persistMode: 'immediate' | 'throttled' = 'immediate'
  ): void {
    const task = this.tasks.get(taskId)
    if (!task) return
    const next = update(task.snapshot)
    if (next === task.snapshot) return
    const snapshot: TaskSnapshot = {
      ...next,
      revision: task.snapshot.revision + 1,
      updatedAt: new Date().toISOString()
    }
    task.snapshot = snapshot
    if (persistMode === 'throttled') {
      this.scheduleThrottledPersist(taskId)
    } else {
      this.clearPersistTimer(taskId)
      this.schedulePersist(taskId)
    }
    this.emit(snapshot)
  }

  private emit(snapshot: TaskSnapshot): void {
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch (error) {
        this.onError?.(error)
      }
    }
  }

  private clearPersistTimer(taskId: string): void {
    const timer = this.persistTimers.get(taskId)
    if (!timer) return
    clearTimeout(timer)
    this.persistTimers.delete(taskId)
  }

  private scheduleThrottledPersist(taskId: string): void {
    if (this.persistTimers.has(taskId)) return
    const elapsed = Date.now() - (this.lastPersistedAt.get(taskId) ?? 0)
    if (elapsed >= PROGRESS_PERSIST_INTERVAL_MS) {
      this.schedulePersist(taskId)
      return
    }
    const timer = setTimeout(() => {
      this.persistTimers.delete(taskId)
      if (this.tasks.has(taskId)) this.schedulePersist(taskId)
    }, PROGRESS_PERSIST_INTERVAL_MS - elapsed)
    timer.unref?.()
    this.persistTimers.set(taskId, timer)
  }

  private schedulePersist(taskId: string): void {
    this.lastPersistedAt.set(taskId, Date.now())
    this.pendingWrites.add(taskId)
    if (this.writeChains.has(taskId)) return
    const loop = (async () => {
      while (this.pendingWrites.has(taskId)) {
        this.pendingWrites.delete(taskId)
        const current = this.tasks.get(taskId)
        if (!current) break
        const payload: PersistedTask = {
          schemaVersion: 1,
          dedupeKey: current.dedupeKey,
          metadata: { ...current.metadata },
          snapshot: current.snapshot
        }
        try {
          await writeJsonAtomic(taskFilePath(this.paths, taskId), payload)
        } catch (error: unknown) {
          this.onError?.(error)
        }
      }
    })().finally(() => {
      if (this.writeChains.get(taskId) === loop) {
        this.writeChains.delete(taskId)
      }
      if (this.pendingWrites.has(taskId) && this.tasks.has(taskId)) {
        this.schedulePersist(taskId)
      }
    })
    this.writeChains.set(taskId, loop)
  }

  private async flush(): Promise<void> {
    for (const [taskId, timer] of [...this.persistTimers.entries()]) {
      clearTimeout(timer)
      this.persistTimers.delete(taskId)
      if (this.tasks.has(taskId)) this.schedulePersist(taskId)
    }
    while (this.writeChains.size > 0) {
      await Promise.allSettled([...this.writeChains.values()])
    }
  }

  private async readPersistedTask(file: string): Promise<StoredTask | undefined> {
    const path = `${this.paths.tasksDir}/${file}`
    let raw: string
    try {
      raw = await readFile(path, 'utf8')
    } catch {
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return undefined
    }
    if (!isRecord(parsed) || parsed.schemaVersion !== 1) return undefined
    const snapshot = normalizeSnapshot(parsed.snapshot)
    const dedupeKey = parsed.dedupeKey
    if (!snapshot || snapshot.id !== file.slice(0, -'.json'.length)) return undefined
    if (typeof dedupeKey !== 'string' || dedupeKey.length === 0 || dedupeKey.length > 300)
      return undefined
    const metadata = normalizeMetadata(parsed.metadata) ?? {}
    return { snapshot, dedupeKey, metadata }
  }
}
