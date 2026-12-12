import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { InstanceRecord } from '../../shared/dto'
import type {
  InstallPlan,
  InstallPlanFile,
  InstallPlanRequest,
  ResourceUpdateCheck,
  ResourceUpdateEntry
} from '../../shared/dto-capabilities'
import { businessError, unwrapBusinessError, type BusinessError } from '../../shared/errors'
import type { DataPaths } from '../data/paths'
import {
  instanceMinecraftPathForRoot,
  instancePathForRoot,
  instanceResourceLockPathForRoot
} from '../data/paths'
import { downloadFiles, type DownloadRequest } from '../download/downloader'
import { hashFile } from '../fs/hash'
import { isWithin, resolveInside } from '../fs/paths'
import type { RootStore } from '../instances/roots'
import type { InstanceStore } from '../instances/store'
import { withFileLock } from '../locks'
import {
  findEntry,
  readResourceLock,
  upsertEntries,
  writeResourceLock,
  type ResourceLockEntry
} from './lockfile'
import type { ResourceCatalogApi } from './provider'
import {
  isInstallableResourceKind,
  resolveInstallPlan,
  selectLatestCompatible,
  type InstallableResourceKind
} from './resolve'

const MAX_REMEMBERED_PLANS = 128
const DEFAULT_TIMEOUT_MS = 30_000
const LOCK_STALE_AFTER_MS = 60_000

export interface ResourceInstallerOptions {
  catalog: ResourceCatalogApi
  instances: InstanceStore
  roots: RootStore
  paths: DataPaths
  fetchImpl: typeof fetch
  timeoutMs?: number
  now?: () => Date
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void
}

export interface ResourceCommitOptions {
  signal?: AbortSignal
}

export interface ResourceCommitResult {
  instanceId: string
  installed: string[]
  lockUpdatedAt: string
}

interface TargetPreview {
  exists: boolean
  sizeBytes?: number
  sha256?: string
}

interface StoredPlan {
  plan: InstallPlan
  instanceId: string
  expiresAtMs: number
  previews: Map<string, TargetPreview>
}

interface StagedFile {
  relativePath: string
  stagedPath: string
  sha256: string
  sizeBytes: number
}

interface InstanceDirectories {
  rootPath: string
  instanceDir: string
  minecraftDir: string
}

/**
 * Cross-process write lock for one instance's resources. It lives in the
 * launcher lock directory (like the instance-record lock) so the lock file is
 * never copied with the instance or exposed as game content.
 */
export function resourceWriteLockPath(paths: DataPaths, instanceId: string): string {
  return join(paths.locksDir, `resource-${instanceId}.lock`)
}

function assertNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
}

function isErrno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException)?.code === code
}

function mapCommitError(error: unknown): BusinessError {
  const carried = unwrapBusinessError(error)
  if (carried) return carried
  const code = (error as NodeJS.ErrnoException)?.code
  if (typeof code === 'string' && /^E[A-Z]+$/.test(code)) {
    return businessError('IO_ERROR', { stage: 'install', context: { reason: code } })
  }
  return businessError('INTERNAL_ERROR', {
    context: error instanceof Error ? { name: error.name } : undefined
  })
}

async function moveFile(source: string, destination: string): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  try {
    await rename(source, destination)
    return
  } catch (error) {
    // Staging and trash may live on another volume than a user-selected game
    // root; copy then publish with a rename inside the target directory.
    if (!isErrno(error, 'EXDEV')) throw error
  }
  const temporary = `${destination}.${process.pid}-${randomUUID()}.move`
  try {
    await copyFile(source, temporary)
    await rename(temporary, destination)
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined)
  }
  await rm(source, { force: true })
}

function relativeParent(relativePath: string): string {
  const segments = relativePath.split('/')
  segments.pop()
  return segments.join('/')
}

function cacheKeyFor(file: InstallPlanFile): string {
  return (
    file.expected.sha512 ??
    file.expected.sha1 ??
    file.expected.sha256 ??
    randomUUID().replace(/-/g, '')
  )
}

function blockedPlanError(plan: InstallPlan): BusinessError {
  if (plan.warnings.some((warning) => warning.kind === 'restricted')) {
    return businessError('RESOURCE_RESTRICTED', {
      message: '安装计划包含受限或缺少可信哈希的文件，已阻断提交。',
      context: { planId: plan.planId }
    })
  }
  return businessError('RESOURCE_CONFLICT', {
    message: '安装计划存在未解决的冲突，已阻断提交。',
    context: { planId: plan.planId }
  })
}

function buildLockEntry(
  plan: InstallPlan,
  file: InstallPlanFile,
  staged: StagedFile,
  installedAt: string
): ResourceLockEntry {
  const entry: ResourceLockEntry = {
    kind: plan.kind,
    provider: plan.provider,
    projectId: file.projectId ?? plan.projectId,
    versionId: file.versionId ?? plan.versionId,
    fileName: file.fileName,
    relativePath: file.relativePath,
    sha256: staged.sha256,
    sizeBytes: staged.sizeBytes,
    installedAt
  }
  if (file.expected.sha1) entry.sha1 = file.expected.sha1
  if (file.expected.sha512) entry.sha512 = file.expected.sha512
  if (file.projectId === plan.projectId && file.versionId === plan.versionId) {
    entry.versionNumber = plan.versionName
    entry.primary = true
  }
  if (file.downloadUrl && file.downloadUrl.startsWith('https://')) {
    entry.sourceUrl = file.downloadUrl
  }
  return entry
}

function sameVersion(
  entry: ResourceLockEntry,
  file: InstallPlanFile,
  plan: InstallPlan
): boolean {
  return (
    entry.projectId === (file.projectId ?? plan.projectId) &&
    entry.versionId === (file.versionId ?? plan.versionId)
  )
}

/**
 * Creates install plans and commits verified files into an instance. All
 * provider network calls and plan bookkeeping happen before the instance lock;
 * the commit itself re-validates the record revision and every target file
 * while holding the per-instance resource lock.
 */
export class ResourceInstaller {
  private readonly plans = new Map<string, StoredPlan>()
  private readonly now: () => Date
  private readonly timeoutMs: number
  private readonly log?: ResourceInstallerOptions['log']

  constructor(private readonly options: ResourceInstallerOptions) {
    this.now = options.now ?? (() => new Date())
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.log = options.log
  }

  async plan(request: InstallPlanRequest, instanceId?: string): Promise<InstallPlan> {
    const targetId = instanceId ?? request.instanceId
    if (!targetId || targetId !== request.instanceId) {
      throw businessError('INVALID_INPUT', { context: { field: 'instanceId' } })
    }
    const record = await this.options.instances.get(targetId)
    if (!record.playable) throw businessError('INSTANCE_INVALID')
    const directories = await this.instanceDirectories(record)
    const plan = await resolveInstallPlan({
      catalog: this.options.catalog,
      request: { ...request, instanceId: targetId },
      instance: record,
      now: this.now,
      instanceMinecraftDir: directories.minecraftDir
    })
    const lockPath = instanceResourceLockPathForRoot(directories.rootPath, targetId)
    const snapshot = await readResourceLock(lockPath)
    if (snapshot.corrupt) {
      plan.warnings.push({
        kind: 'conflict',
        message: '资源锁定清单已损坏并已隔离，提交时将重建。'
      })
    }
    for (const file of plan.files) {
      const existing = findEntry(snapshot.lock, file.relativePath)
      if (existing && !sameVersion(existing, file, plan)) {
        plan.warnings.push({
          kind: 'replaces-file',
          message: `将替换已由其他来源安装的文件：${file.relativePath}`,
          fileName: file.fileName,
          ...(file.projectId ? { projectId: file.projectId } : {})
        })
      }
    }
    const previews = await this.capturePreviews(directories.minecraftDir, plan.files)
    const nowMs = this.now().getTime()
    this.prunePlans(nowMs)
    this.plans.set(plan.planId, {
      plan,
      instanceId: targetId,
      expiresAtMs: Date.parse(plan.expiresAt),
      previews
    })
    return plan
  }

  async commit(planId: string, options: ResourceCommitOptions = {}): Promise<ResourceCommitResult> {
    const stored = this.plans.get(planId)
    if (!stored || this.now().getTime() > stored.expiresAtMs) {
      this.plans.delete(planId)
      throw businessError('RESOURCE_PLAN_EXPIRED', { context: { planId } })
    }
    if (stored.plan.blocked) throw blockedPlanError(stored.plan)
    assertNotCancelled(options.signal)

    const initial = await this.options.instances.get(stored.instanceId)
    if (initial.revision !== stored.plan.instanceRevision) {
      throw businessError('RESOURCE_PLAN_STALE', {
        message: '实例已发生变化，请重新生成安装计划。',
        context: { instanceId: stored.instanceId }
      })
    }
    if (!initial.playable) throw businessError('INSTANCE_INVALID')

    const result = await withFileLock(
      resourceWriteLockPath(this.options.paths, stored.instanceId),
      () => this.commitUnderLock(stored, options.signal),
      { purpose: 'resource-install', staleAfterMs: LOCK_STALE_AFTER_MS }
    )
    this.plans.delete(planId)
    return result
  }

  async checkUpdates(instanceId: string): Promise<ResourceUpdateCheck> {
    const record = await this.options.instances.get(instanceId)
    const directories = await this.instanceDirectories(record)
    const lockPath = instanceResourceLockPathForRoot(directories.rootPath, instanceId)
    const snapshot = await readResourceLock(lockPath)
    const entries: ResourceUpdateEntry[] = []
    let skipped = 0

    for (const locked of snapshot.lock.entries) {
      if (!isInstallableResourceKind(locked.kind)) {
        skipped += 1
        continue
      }
      const kind: InstallableResourceKind = locked.kind
      const target = resolveInside(directories.minecraftDir, locked.relativePath)
      let modifiedLocally = false
      try {
        const info = await lstat(target)
        if (info.isSymbolicLink() || !info.isFile()) {
          modifiedLocally = true
        } else {
          const localSha256 = await hashFile(target, 'sha256')
          if (localSha256 !== locked.sha256) modifiedLocally = true
        }
      } catch {
        modifiedLocally = true
      }
      if (modifiedLocally) {
        // The file no longer matches the trusted record; it is surfaced but
        // never overwritten automatically.
        entries.push({
          instanceId,
          relativePath: locked.relativePath,
          provider: locked.provider,
          projectId: locked.projectId,
          currentVersionId: locked.versionId,
          latestVersionId: locked.versionId,
          latestVersionNumber: locked.versionNumber ?? '',
          fileName: locked.fileName,
          modifiedLocally: true,
          compatible: true
        })
        continue
      }

      let versions
      try {
        versions = await this.options.catalog.listVersions(
          locked.provider,
          locked.projectId,
          kind,
          record.minecraftVersion,
          kind === 'mod' ? record.loader.type : undefined
        )
      } catch (error) {
        this.log?.('resource-update-check-failed', {
          projectId: locked.projectId,
          reason: unwrapBusinessError(error)?.code ?? 'unknown'
        })
        skipped += 1
        continue
      }
      const latest = selectLatestCompatible(versions, record, kind)
      if (!latest || latest.versionId === locked.versionId) {
        skipped += 1
        continue
      }
      entries.push({
        instanceId,
        relativePath: locked.relativePath,
        provider: locked.provider,
        projectId: locked.projectId,
        currentVersionId: locked.versionId,
        latestVersionId: latest.versionId,
        latestVersionNumber: latest.versionNumber || latest.name,
        fileName: locked.fileName,
        modifiedLocally: false,
        compatible: true
      })
    }

    return {
      instanceId,
      checkedAt: this.now().toISOString(),
      entries,
      skipped
    }
  }

  private async commitUnderLock(
    stored: StoredPlan,
    signal?: AbortSignal
  ): Promise<ResourceCommitResult> {
    const { plan } = stored
    assertNotCancelled(signal)
    const initial = await this.options.instances.get(stored.instanceId)
    if (initial.revision !== plan.instanceRevision) {
      throw businessError('RESOURCE_PLAN_STALE', {
        message: '实例已发生变化，请重新生成安装计划。',
        context: { instanceId: stored.instanceId }
      })
    }
    if (!initial.playable) throw businessError('INSTANCE_INVALID')
    const directories = await this.instanceDirectories(initial)
    const stagingDir = join(this.options.paths.stagingDir, `resource-${plan.planId}`)
    await rm(stagingDir, { recursive: true, force: true })
    await mkdir(stagingDir, { recursive: true })

    try {
      const staged = await this.downloadToStaging(plan, stagingDir, signal)
      assertNotCancelled(signal)
      const current = await this.options.instances.get(stored.instanceId)
      if (current.revision !== plan.instanceRevision) {
        throw businessError('RESOURCE_PLAN_STALE', {
          message: '实例在下载期间发生变化，请重新生成安装计划。',
          context: { instanceId: stored.instanceId }
        })
      }
      await this.assertTargetsUnchanged(stored, directories.minecraftDir)
      assertNotCancelled(signal)
      await this.placeStagedFiles(stored, directories.minecraftDir, staged)

      const lockPath = instanceResourceLockPathForRoot(directories.rootPath, stored.instanceId)
      const snapshot = await readResourceLock(lockPath)
      if (snapshot.corrupt) {
        this.log?.('resource-lock-rebuilt', { instanceId: stored.instanceId })
      }
      const installedAt = this.now().toISOString()
      const entries = plan.files.map((file, index) =>
        buildLockEntry(plan, file, staged[index]!, installedAt)
      )
      const lock = upsertEntries(snapshot.lock, entries)
      lock.instanceRevision = current.revision
      lock.updatedAt = installedAt
      await writeResourceLock(lockPath, lock)
      this.log?.('resource-install-committed', {
        instanceId: stored.instanceId,
        files: plan.files.length
      })
      return {
        instanceId: stored.instanceId,
        installed: plan.files.map((file) => file.relativePath),
        lockUpdatedAt: installedAt
      }
    } catch (error) {
      throw mapCommitError(error)
    } finally {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  private async downloadToStaging(
    plan: InstallPlan,
    stagingDir: string,
    signal?: AbortSignal
  ): Promise<StagedFile[]> {
    const requests: DownloadRequest[] = plan.files.map((file) => ({
      id: file.relativePath,
      destination: resolveInside(stagingDir, file.relativePath),
      sources: {
        official: file.downloadUrl ? [file.downloadUrl] : [],
        mirror: []
      },
      expected: { ...file.expected },
      cache: { root: this.options.paths.downloadsDir, key: cacheKeyFor(file) }
    }))
    if (requests.length > 0) {
      await downloadFiles(requests, {
        strategy: 'official',
        ...(signal ? { signal } : {}),
        fetchImpl: this.options.fetchImpl,
        timeoutMs: this.timeoutMs
      })
    }
    const staged: StagedFile[] = []
    for (const file of plan.files) {
      const stagedPath = resolveInside(stagingDir, file.relativePath)
      const sha256 = await hashFile(stagedPath, 'sha256')
      if (file.expected.sha256 && file.expected.sha256.toLowerCase() !== sha256) {
        throw businessError('DOWNLOAD_HASH_MISMATCH', {
          context: { file: file.relativePath }
        })
      }
      const info = await stat(stagedPath)
      staged.push({
        relativePath: file.relativePath,
        stagedPath,
        sha256,
        sizeBytes: info.size
      })
    }
    return staged
  }

  private async assertTargetsUnchanged(
    stored: StoredPlan,
    minecraftDir: string
  ): Promise<void> {
    for (const file of stored.plan.files) {
      const target = resolveInside(minecraftDir, file.relativePath)
      await assertNoSymlinkParents(minecraftDir, relativeParent(file.relativePath))
      const info = await lstat(target).catch((error: unknown) => {
        if (isErrno(error, 'ENOENT')) return undefined
        throw error
      })
      const preview = stored.previews.get(file.relativePath)
      if (!preview?.exists) {
        if (info) throw staleTargetError(file.relativePath)
        continue
      }
      if (!info || info.isSymbolicLink() || !info.isFile()) {
        throw staleTargetError(file.relativePath)
      }
      if (preview.sizeBytes !== undefined && info.size !== preview.sizeBytes) {
        throw staleTargetError(file.relativePath)
      }
      if (preview.sha256) {
        const currentSha256 = await hashFile(target, 'sha256')
        if (currentSha256 !== preview.sha256) throw staleTargetError(file.relativePath)
      }
    }
  }

  private async placeStagedFiles(
    stored: StoredPlan,
    minecraftDir: string,
    staged: readonly StagedFile[]
  ): Promise<void> {
    const timestamp = this.now().toISOString().replace(/[:.]/g, '-')
    const trashRoot = join(this.options.paths.trashDir, 'resources', stored.instanceId, timestamp)
    const placed: string[] = []
    const trashed: Array<{ target: string; trashPath: string }> = []
    try {
      for (const file of staged) {
        const planFile = stored.plan.files.find(
          (candidate) => candidate.relativePath === file.relativePath
        )
        if (!planFile) throw businessError('RESOURCE_CONFLICT', { context: { path: file.relativePath } })
        const target = resolveInside(minecraftDir, file.relativePath)
        await assertNoSymlinkParents(minecraftDir, relativeParent(file.relativePath))
        await mkdir(dirname(target), { recursive: true })
        const preview = stored.previews.get(file.relativePath)
        if (preview?.exists) {
          const trashPath = resolveInside(trashRoot, file.relativePath)
          await mkdir(dirname(trashPath), { recursive: true })
          await moveFile(target, trashPath)
          trashed.push({ target, trashPath })
        }
        await moveFile(file.stagedPath, target)
        placed.push(target)
      }
    } catch (error) {
      await rollbackPlacements(placed, trashed)
      throw error
    }
  }

  private async capturePreviews(
    minecraftDir: string,
    files: readonly InstallPlanFile[]
  ): Promise<Map<string, TargetPreview>> {
    const previews = new Map<string, TargetPreview>()
    for (const file of files) {
      const target = resolveInside(minecraftDir, file.relativePath)
      const info = await lstat(target).catch((error: unknown) => {
        if (isErrno(error, 'ENOENT')) return undefined
        throw mapCommitError(error)
      })
      if (!info) {
        previews.set(file.relativePath, { exists: false })
        continue
      }
      if (info.isSymbolicLink() || !info.isFile()) {
        throw businessError('RESOURCE_CONFLICT', {
          message: '目标位置已存在无法替换的条目。',
          context: { path: file.relativePath }
        })
      }
      previews.set(file.relativePath, {
        exists: true,
        sizeBytes: info.size,
        sha256: await hashFile(target, 'sha256')
      })
    }
    return previews
  }

  private async instanceDirectories(record: InstanceRecord): Promise<InstanceDirectories> {
    const rootPath = await this.options.roots.requirePath(record.rootId)
    const declaredInstance = instancePathForRoot(rootPath, record.id)
    const declaredMinecraft = instanceMinecraftPathForRoot(rootPath, record.id)
    let instanceDir: string
    let minecraftDir: string
    try {
      instanceDir = await realpath(declaredInstance)
      minecraftDir = await realpath(declaredMinecraft)
    } catch {
      throw businessError('INSTANCE_INVALID', { message: '实例目录不可访问。' })
    }
    // Canonical containment blocks a symlinked instance directory that would
    // redirect writes outside the registered root.
    if (!isWithin(instanceDir, minecraftDir)) {
      throw businessError('INSTANCE_INVALID', { message: '实例目录结构无效。' })
    }
    return { rootPath, instanceDir, minecraftDir }
  }

  private prunePlans(nowMs: number): void {
    for (const [id, stored] of this.plans) {
      if (nowMs > stored.expiresAtMs) this.plans.delete(id)
    }
    while (this.plans.size >= MAX_REMEMBERED_PLANS) {
      const oldest = this.plans.keys().next().value
      if (!oldest) break
      this.plans.delete(oldest)
    }
  }
}

function staleTargetError(relativePath: string): BusinessError {
  return businessError('RESOURCE_PLAN_STALE', {
    message: '目标文件在生成计划后发生了变化，请重新确认安装计划。',
    context: { path: relativePath }
  })
}

async function assertNoSymlinkParents(root: string, relativeDir: string): Promise<void> {
  if (relativeDir.length === 0) return
  let current = root
  for (const segment of relativeDir.split('/')) {
    current = join(current, segment)
    let info
    try {
      info = await lstat(current)
    } catch (error) {
      if (isErrno(error, 'ENOENT')) return
      throw error
    }
    if (info.isSymbolicLink()) {
      throw businessError('PACK_PATH_UNSAFE', {
        message: '目标目录包含符号链接，已拒绝写入。',
        context: { path: relativeDir }
      })
    }
    if (!info.isDirectory()) {
      throw businessError('RESOURCE_CONFLICT', {
        message: '目标路径被非目录占用。',
        context: { path: relativeDir }
      })
    }
  }
}

async function rollbackPlacements(
  placed: readonly string[],
  trashed: ReadonlyArray<{ target: string; trashPath: string }>
): Promise<void> {
  for (const target of [...placed].reverse()) {
    await rm(target, { force: true }).catch(() => undefined)
  }
  for (const item of [...trashed].reverse()) {
    await moveFile(item.trashPath, item.target).catch(() => undefined)
  }
}
