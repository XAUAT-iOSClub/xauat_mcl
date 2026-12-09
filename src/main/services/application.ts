import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { shell, type BrowserWindow } from 'electron'
import { PUBLIC_CONFIG } from '../../shared/config'
import type {
  AppInfo,
  AuthlibInjectorStatus,
  ContentImportResult,
  CreateInstanceInput,
  GameRunSummary,
  GameVersionInfo,
  InstanceContentKind,
  InstanceSummary,
  InstalledModInfo,
  JavaCandidate,
  JavaScanResult,
  LoaderCatalog,
  LoaderType,
  OnboardingStatus,
  ProfileTextures,
  ResourcePackInfo,
  SessionSummary,
  Settings,
  SettingsPatch,
  ShaderPackImportResult,
  ShaderPackInfo,
  TaskProgress,
  TaskSnapshot,
  UpdateCheckResult
} from '../../shared/dto'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import { isJavaExecutablePath, isSafeJavaPathInput, isSafePathSegment } from '../../shared/paths'
import {
  IPC_EVENTS,
  type DiagnosticsExportResult,
  type LaunchSelection,
  type UpdateDownloadResult
} from '../../shared/ipc'
import { AuthlibInjectorService } from '../../core/auth/injector'
import { AuthService, type CredentialStore } from '../../core/auth/service'
import { fetchProfileTextures, normalizeProfileUuid } from '../../core/auth/textures'
import {
  createDataPaths,
  instanceContentPath,
  instanceLockPath,
  type DataPaths
} from '../../core/data/paths'
import { buildDiagnosticsReport } from '../../core/diagnostics/export'
import { DiagnosticsLogger } from '../../core/diagnostics/logger'
import { downloadFiles, type DownloadProgressUpdate } from '../../core/download/downloader'
import { hashFile } from '../../core/fs/hash'
import { requireRegularContentFile } from '../../core/fs/content'
import { resolveInside } from '../../core/fs/paths'
import { installPack } from '../../core/pack/install'
import {
  countEnabledMods,
  deleteModFile,
  importModFiles,
  isValidModFileName,
  listInstalledMods,
  setModEnabled
} from '../../core/mods/inventory'
import {
  deleteResourcePackFile,
  importResourcePackFiles,
  isValidZipFileName,
  listInstalledResourcePacks
} from '../../core/resourcepacks/inventory'
import {
  deleteShaderPackFile,
  importShaderPackFiles,
  isValidShaderPackFileName,
  listInstalledShaderPacks
} from '../../core/shaderpacks/inventory'
import { withFileLock } from '../../core/locks'
import {
  createInstance as createInstanceCore,
  defaultInstanceName,
  normalizeCreateInstanceInput
} from '../../core/instances/create'
import { listGameVersions } from '../../core/game/catalog'
import { listLoaderVersions } from '../../core/loaders/catalog'
import { createLoaderAdapter } from '../../core/loaders/registry'
import { InstanceStore } from '../../core/instances/store'
import { readMrpackIndex } from '../../core/pack/mrpack'
import { GameService } from '../../core/launch/service'
import { deriveOnboardingStatus } from '../../core/onboarding'
import { SettingsStore } from '../../core/settings'
import { TaskManager, type TaskMetadata, type TaskRunner } from '../../core/tasks/manager'
import {
  AdoptiumRuntimeProvider,
  installManagedRuntime,
  type ManagedRuntimeDescriptor
} from '../../core/java/runtime'
import { normalizeArch, probeJava, resolveJavaExecutable, scanJava } from '../../core/java/detect'
import { readExplicitJavaMajor } from '../../core/java/metadata'
import { resolveRuntimeJavaMajor } from '../../core/java/rules'
import { UpdateClient, createHttpUpdateProvider } from '../../core/update/client'
import { createElectronCredentialStore, removeStaleCredentialFile } from '../adapters/credentials'
import { createAppInfo } from '../adapters/appInfo'
import { pickContentFiles, pickDiagnosticsPath, pickPackFile } from '../adapters/dialogs'
import type { PackSource } from '../../shared/dto'

export interface ApplicationServiceOptions {
  dataRoot: string
  broadcast: (channel: string, payload: unknown) => void
  fetchImpl?: typeof fetch
  credentialStore?: CredentialStore | null
}

function toTaskProgress(update: DownloadProgressUpdate): TaskProgress {
  const progress: TaskProgress = {
    completedBytes: update.completedBytes,
    completedFiles: update.filesDone
  }
  if (update.totalBytes !== undefined) {
    progress.totalBytes = update.totalBytes
    progress.percent =
      update.totalBytes > 0
        ? Math.min(100, Math.round((update.completedBytes / update.totalBytes) * 100))
        : 0
  }
  if (update.filesTotal > 0) progress.totalFiles = update.filesTotal
  if (typeof update.bytesPerSecond === 'number' && Number.isFinite(update.bytesPerSecond)) {
    progress.bytesPerSecond = Math.max(0, Math.round(update.bytesPerSecond))
  }
  return progress
}

export class ApplicationService {
  private constructor(
    private readonly options: ApplicationServiceOptions,
    private readonly paths: DataPaths,
    private readonly logger: DiagnosticsLogger,
    private readonly settingsStore: SettingsStore,
    private readonly tasks: TaskManager,
    private readonly auth: AuthService,
    private readonly injector: AuthlibInjectorService,
    private readonly game: GameService,
    private readonly updates: UpdateClient,
    private settings: Settings
  ) {}

  static async create(options: ApplicationServiceOptions): Promise<ApplicationService> {
    const paths = createDataPaths(options.dataRoot)
    const logger = new DiagnosticsLogger(paths.logsDir)
    const settingsStore = new SettingsStore(paths.settingsFile)
    const loaded = await settingsStore.load()
    for (const warning of loaded.warnings) {
      void logger.warn('settings.warning', {
        code: warning.code,
        context: warning.context
      })
    }
    const taskManager = new TaskManager(paths, (error) => {
      void logger.error('task.internal-error', {
        reason: error instanceof Error ? error.name : 'unknown'
      })
    })
    await taskManager.init()
    let credentials: CredentialStore | null
    if (options.credentialStore === undefined) {
      const credentialsPath = join(options.dataRoot, 'credentials.bin')
      credentials = createElectronCredentialStore(credentialsPath)
      if (!credentials) {
        await removeStaleCredentialFile(credentialsPath).catch(() => undefined)
        void logger.warn('auth.credentials-unavailable', { persistence: 'memory' })
      }
    } else {
      credentials = options.credentialStore
    }
    const auth = new AuthService({
      endpoint: PUBLIC_CONFIG.auth.endpoint,
      store: credentials,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {})
    })
    const injector = new AuthlibInjectorService({
      agentsDir: paths.agentsDir,
      downloadsDir: paths.downloadsDir,
      config: PUBLIC_CONFIG.authlibInjector,
      strategy: loaded.settings.download.strategy,
      server: PUBLIC_CONFIG.auth.endpoint,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      log: (event, fields) => {
        void logger.info(event, fields)
      }
    })
    const game = new GameService({
      paths,
      onUpdate: (summary) => options.broadcast(IPC_EVENTS.gameUpdated, summary),
      onError: (error) => {
        void logger.error('game.internal-error', {
          reason: error instanceof Error ? error.name : 'unknown'
        })
      }
    })
    const updates = new UpdateClient({
      enabled: Boolean(PUBLIC_CONFIG.update.baseUrl && PUBLIC_CONFIG.update.appId),
      provider:
        PUBLIC_CONFIG.update.baseUrl && PUBLIC_CONFIG.update.appId
          ? createHttpUpdateProvider({
              baseUrl: PUBLIC_CONFIG.update.baseUrl,
              appId: PUBLIC_CONFIG.update.appId,
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {})
            })
          : null,
      appId: PUBLIC_CONFIG.update.appId,
      channel: PUBLIC_CONFIG.update.channel,
      currentVersion: createAppInfo(options.dataRoot).version,
      platform: process.platform,
      arch: normalizeArch(process.arch),
      packaged: createAppInfo(options.dataRoot).packaged,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {})
    })
    const service = new ApplicationService(
      options,
      paths,
      logger,
      settingsStore,
      taskManager,
      auth,
      injector,
      game,
      updates,
      loaded.settings
    )
    taskManager.subscribe((snapshot) => options.broadcast(IPC_EVENTS.taskUpdated, snapshot))
    return service
  }

  getAppInfo(): AppInfo {
    return createAppInfo(this.paths.root)
  }

  getSettings(): Settings {
    return this.settings
  }

  async updateSettings(patch: SettingsPatch): Promise<Settings> {
    this.settings = await this.settingsStore.update(patch)
    this.injector.setStrategy(this.settings.download.strategy)
    void this.logger.info('settings.updated', { keys: Object.keys(patch) })
    return this.settings
  }

  async scanJava(): Promise<JavaScanResult> {
    return this.scanJavaFor(this.settings.java)
  }

  private scanJavaFor(
    selection: Settings['java'],
    requiredMajor = PUBLIC_CONFIG.game.requiredJavaMajor
  ): Promise<JavaScanResult> {
    return scanJava({
      requiredMajor,
      systemArch: normalizeArch(process.arch),
      manualPath: selection.mode === 'manual' ? selection.path : undefined,
      managedRuntimesRoot: this.paths.runtimesDir
    })
  }

  private async instanceRequiredJava(instance: InstanceSummary): Promise<number> {
    const metadataMajor = await readExplicitJavaMajor(this.paths.gameDir, instance.loader.versionId)
    const major = resolveRuntimeJavaMajor(
      instance.minecraftVersion,
      metadataMajor,
      instance.runtimeJavaMajor
    )
    if (major === undefined) {
      throw businessError('JAVA_INCOMPATIBLE', {
        message: '无法确定该实例所需的 Java 版本，请重新安装实例或选择明确版本。',
        context: {
          reason: 'java-requirement-unknown',
          minecraftVersion: instance.minecraftVersion
        }
      })
    }
    return major
  }

  async scanInstanceJava(instanceId: string, selection?: LaunchSelection): Promise<JavaScanResult> {
    const instance = await this.getInstance(instanceId)
    const requiredMajor = await this.instanceRequiredJava(instance)
    return this.scanJavaFor(selection ?? instance.java, requiredMajor)
  }

  async selectInstanceJava(
    instanceId: string,
    selection: LaunchSelection
  ): Promise<InstanceSummary> {
    const instance = await this.getInstance(instanceId)
    const requiredMajor = await this.instanceRequiredJava(instance)
    const store = new InstanceStore(this.paths)
    if (selection.mode === 'manual') {
      if (typeof selection.path !== 'string' || !isSafeJavaPathInput(selection.path)) {
        throw businessError('INVALID_INPUT', { context: { field: 'java.path' } })
      }
      const executable = await resolveJavaExecutable(selection.path.trim())
      if (!executable) throw businessError('JAVA_NOT_FOUND')
      const scan = await this.scanJavaFor({ mode: 'manual', path: executable }, requiredMajor)
      const candidate = scan.candidates.find((item) => item.path === executable)
      if (!candidate) throw businessError('JAVA_NOT_FOUND')
      if (!candidate.compatible) {
        throw businessError('JAVA_INCOMPATIBLE', { context: { path: candidate.path } })
      }
      await store.updateJava(instanceId, { mode: 'manual', path: executable })
      return this.getInstance(instanceId)
    }
    if (selection.mode === 'managed') {
      if (typeof selection.runtimeId !== 'string' || !isSafePathSegment(selection.runtimeId)) {
        throw businessError('INVALID_INPUT', { context: { field: 'java.runtimeId' } })
      }
      const scan = await this.scanJavaFor(
        { mode: 'managed', runtimeId: selection.runtimeId },
        requiredMajor
      )
      const candidate = scan.candidates.find(
        (item) => item.managedRuntimeId === selection.runtimeId
      )
      if (!candidate) throw businessError('JAVA_NOT_FOUND')
      if (!candidate.compatible) {
        throw businessError('JAVA_INCOMPATIBLE', { context: { path: candidate.path } })
      }
      await store.updateJava(instanceId, { mode: 'managed', runtimeId: selection.runtimeId })
      return this.getInstance(instanceId)
    }
    await store.updateJava(instanceId, { mode: 'auto' })
    return this.getInstance(instanceId)
  }

  async installInstanceJava(instanceId: string): Promise<TaskSnapshot> {
    const instance = await this.getInstance(instanceId)
    const major = await this.instanceRequiredJava(instance)
    const arch = normalizeArch(process.arch)
    const runtimeId = `temurin-${major}-${arch}`
    const descriptor = await this.resolveJavaDescriptor(major, arch)
    const runner = this.buildJavaRunner(major, arch, descriptor, instanceId)
    const result = await this.tasks.create({
      type: 'java-install',
      target: { instanceName: instance.name, runtimeId },
      dedupeKey: `java-install:${instanceId}:${runtimeId}`,
      metadata: { major, arch, instanceId },
      runner
    })
    void this.logger.info('java.instanceInstall', {
      instanceId,
      runtimeId,
      reused: result.reused
    })
    return result.snapshot
  }

  async selectJava(selection: LaunchSelection): Promise<Settings> {
    const scan = await this.scanJava()
    if (selection.mode === 'manual') {
      if (typeof selection.path !== 'string' || !isSafeJavaPathInput(selection.path)) {
        throw businessError('INVALID_INPUT', { context: { field: 'java.path' } })
      }
      const executable = await resolveJavaExecutable(selection.path.trim())
      if (!executable) throw businessError('JAVA_NOT_FOUND')
      const candidate =
        scan.candidates.find((item) => item.path === executable) ??
        (await this.probeCandidate(executable))
      if (!candidate.compatible)
        throw businessError('JAVA_INCOMPATIBLE', { context: { path: executable } })
      return this.updateSettings({ java: { mode: 'manual', path: executable } })
    }
    if (selection.mode === 'managed') {
      if (typeof selection.runtimeId !== 'string' || !isSafePathSegment(selection.runtimeId)) {
        throw businessError('INVALID_INPUT', { context: { field: 'java.runtimeId' } })
      }
      const candidate = scan.candidates.find(
        (item) => item.managedRuntimeId === selection.runtimeId
      )
      if (!candidate) throw businessError('JAVA_NOT_FOUND')
      if (!candidate.compatible)
        throw businessError('JAVA_INCOMPATIBLE', { context: { path: candidate.path } })
      return this.updateSettings({ java: { mode: 'managed', runtimeId: selection.runtimeId } })
    }
    return this.updateSettings({ java: { mode: 'auto' } })
  }

  async installJava(): Promise<TaskSnapshot> {
    const major = PUBLIC_CONFIG.game.requiredJavaMajor
    const arch = normalizeArch(process.arch)
    const runtimeId = `temurin-${major}-${arch}`
    const descriptor = await this.resolveJavaDescriptor(major, arch)
    const runner = this.buildJavaRunner(major, arch, descriptor)
    const result = await this.tasks.create({
      type: 'java-install',
      target: { instanceName: 'Java 运行时', runtimeId },
      dedupeKey: `java-install:${runtimeId}`,
      metadata: { major, arch },
      runner
    })
    return result.snapshot
  }

  private async resolveJavaDescriptor(
    major: number,
    arch: string
  ): Promise<ManagedRuntimeDescriptor> {
    const provider = new AdoptiumRuntimeProvider(this.options.fetchImpl ?? fetch)
    const descriptor = await provider.resolve({ major, arch, platform: process.platform })
    if (!descriptor) {
      throw businessError('JAVA_INSTALL_FAILED', {
        message: '当前平台没有可用的 Java 下载。',
        context: { major, arch }
      })
    }
    return descriptor
  }

  private buildJavaRunner(
    major = PUBLIC_CONFIG.game.requiredJavaMajor,
    arch = normalizeArch(process.arch),
    descriptor?: ManagedRuntimeDescriptor,
    targetInstanceId?: string
  ): TaskRunner {
    return async (context) => {
      const resolved = descriptor ?? (await this.resolveJavaDescriptor(major, arch))
      context.setStage('downloading')
      const runtime = await installManagedRuntime({
        runtimesRoot: this.paths.runtimesDir,
        downloadsRoot: this.paths.downloadsDir,
        descriptor: resolved,
        strategy: this.settings.download.strategy,
        signal: context.signal,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
        onProgress: (update) => {
          context.setProgress(toTaskProgress(update))
          if (update.source) context.setSource(update.source)
        }
      })
      context.setStage('installing')
      if (targetInstanceId) {
        await new InstanceStore(this.paths).updateJava(targetInstanceId, {
          mode: 'managed',
          runtimeId: runtime.id
        })
      } else {
        this.settings = await this.updateSettings({
          java: { mode: 'managed', runtimeId: runtime.id }
        })
      }
      return { runtimeId: runtime.id }
    }
  }

  async listInstances(): Promise<InstanceSummary[]> {
    return new InstanceStore(this.paths).list()
  }

  async getInstance(instanceId: string): Promise<InstanceSummary> {
    return new InstanceStore(this.paths).get(instanceId)
  }

  async deleteInstance(instanceId: string): Promise<void> {
    const store = new InstanceStore(this.paths)
    await store.get(instanceId)
    if (this.game.getActive().some((run) => run.instanceId === instanceId)) {
      throw businessError('INSTANCE_BUSY', { message: '该实例正在运行，无法删除。' })
    }
    try {
      await withFileLock(instanceLockPath(this.paths, instanceId), () => store.remove(instanceId), {
        purpose: 'instance-delete'
      })
    } catch (error) {
      if (unwrapBusinessError(error)?.code === 'LOCKED') {
        throw businessError('INSTANCE_BUSY', { message: '该实例正被占用，无法删除。' })
      }
      throw error
    }
    if (this.settings.lastInstanceId === instanceId) {
      await this.updateSettings({ lastInstanceId: null })
    }
    void this.logger.info('instance.deleted', { instanceId })
  }

  async importLocal(window?: BrowserWindow): Promise<TaskSnapshot | null> {
    const choice = await pickPackFile(window)
    if (!choice) return null
    const sha256 = (await hashFile(choice.path, 'sha256')).toLowerCase()
    const index = await readMrpackIndex(choice.path)
    const source: PackSource = { kind: 'local', fileName: choice.fileName, sha256 }
    return this.createInstallTask(
      {
        type: 'install-local',
        target: { instanceName: index.name, packSha256: sha256 },
        dedupeKey: `install-local:${sha256}`,
        metadata: { archivePath: choice.path, fileName: choice.fileName, sha256 }
      },
      source
    )
  }

  private async requireWritableInstance(instanceId: string): Promise<InstanceSummary> {
    const instance = await new InstanceStore(this.paths).get(instanceId)
    if (!instance.playable) throw businessError('INSTANCE_INVALID')
    return instance
  }

  /**
   * Content mutations share the game-launch lock, so a running game makes them
   * fail fast. File pickers must stay outside this critical section because a
   * dialog can remain open indefinitely.
   */
  private async withInstanceContentLock<T>(
    instanceId: string,
    purpose: string,
    action: () => Promise<T>
  ): Promise<T> {
    if (this.game.getActive().some((run) => run.instanceId === instanceId)) {
      throw businessError('INSTANCE_BUSY', { message: '该实例正在运行，无法修改内容。' })
    }
    try {
      return await withFileLock(instanceLockPath(this.paths, instanceId), action, { purpose })
    } catch (error) {
      if (unwrapBusinessError(error)?.code === 'LOCKED') {
        throw businessError('INSTANCE_BUSY', { message: '该实例正被占用，请稍后再试。' })
      }
      throw error
    }
  }

  async listInstanceMods(instanceId: string): Promise<InstalledModInfo[]> {
    await new InstanceStore(this.paths).get(instanceId)
    return listInstalledMods(instanceContentPath(this.paths, instanceId, 'mods'))
  }

  async setInstanceModEnabled(
    instanceId: string,
    fileName: string,
    enabled: boolean
  ): Promise<InstanceSummary> {
    if (!isValidModFileName(fileName)) {
      throw businessError('INVALID_INPUT', { context: { field: 'name' } })
    }
    const store = new InstanceStore(this.paths)
    await this.requireWritableInstance(instanceId)
    const modsDir = instanceContentPath(this.paths, instanceId, 'mods')
    const modCount = await this.withInstanceContentLock(instanceId, 'mod-toggle', async () => {
      await setModEnabled(modsDir, fileName, enabled)
      const count = await countEnabledMods(modsDir)
      await store.updateModCount(instanceId, count)
      return count
    })
    void this.logger.info('instance.modToggled', { instanceId, enabled, modCount })
    return store.get(instanceId)
  }

  async deleteInstanceMod(instanceId: string, fileName: string): Promise<InstanceSummary> {
    if (!isValidModFileName(fileName)) {
      throw businessError('INVALID_INPUT', { context: { field: 'name' } })
    }
    const store = new InstanceStore(this.paths)
    await this.requireWritableInstance(instanceId)
    const modsDir = instanceContentPath(this.paths, instanceId, 'mods')
    const modCount = await this.withInstanceContentLock(instanceId, 'mod-delete', async () => {
      await deleteModFile(modsDir, fileName)
      const count = await countEnabledMods(modsDir)
      await store.updateModCount(instanceId, count)
      return count
    })
    void this.logger.info('instance.modDeleted', { instanceId, modCount })
    return store.get(instanceId)
  }

  async importInstanceMods(
    instanceId: string,
    window?: BrowserWindow
  ): Promise<ContentImportResult | null> {
    const instance = await this.requireWritableInstance(instanceId)
    const choices = await pickContentFiles(window, 'mods')
    if (choices.length === 0) return null
    const store = new InstanceStore(this.paths)
    const modsDir = instanceContentPath(this.paths, instanceId, 'mods')
    const result = await this.withInstanceContentLock(instanceId, 'mod-import', async () => {
      const imported = await importModFiles({
        filePaths: choices.map((choice) => choice.path),
        minecraftVersion: instance.minecraftVersion,
        loaderType: instance.loader.type,
        modsDir
      })
      await store.updateModCount(instanceId, imported.modCount)
      return imported
    })
    void this.logger.info('instance.modsImported', {
      instanceId,
      imported: result.imported.length,
      skipped: result.skipped.length
    })
    return { imported: result.imported, skipped: result.skipped }
  }

  async listInstanceResourcePacks(instanceId: string): Promise<ResourcePackInfo[]> {
    await new InstanceStore(this.paths).get(instanceId)
    return listInstalledResourcePacks(instanceContentPath(this.paths, instanceId, 'resourcepacks'))
  }

  async importInstanceResourcePacks(
    instanceId: string,
    window?: BrowserWindow
  ): Promise<ContentImportResult | null> {
    await this.requireWritableInstance(instanceId)
    const choices = await pickContentFiles(window, 'resourcepacks')
    if (choices.length === 0) return null
    const dir = instanceContentPath(this.paths, instanceId, 'resourcepacks')
    const result = await this.withInstanceContentLock(instanceId, 'resource-pack-import', () =>
      importResourcePackFiles({ filePaths: choices.map((choice) => choice.path), dir })
    )
    void this.logger.info('instance.resourcePacksImported', {
      instanceId,
      imported: result.imported.length,
      skipped: result.skipped.length
    })
    return result
  }

  async deleteInstanceResourcePack(instanceId: string, fileName: string): Promise<void> {
    if (!isValidZipFileName(fileName)) {
      throw businessError('INVALID_INPUT', { context: { field: 'name' } })
    }
    await this.requireWritableInstance(instanceId)
    const dir = instanceContentPath(this.paths, instanceId, 'resourcepacks')
    await this.withInstanceContentLock(instanceId, 'resource-pack-delete', () =>
      deleteResourcePackFile(dir, fileName)
    )
    void this.logger.info('instance.resourcePackDeleted', { instanceId })
  }

  async listInstanceShaderPacks(instanceId: string): Promise<ShaderPackInfo[]> {
    await new InstanceStore(this.paths).get(instanceId)
    return listInstalledShaderPacks(instanceContentPath(this.paths, instanceId, 'shaderpacks'))
  }

  async importInstanceShaderPacks(
    instanceId: string,
    window?: BrowserWindow
  ): Promise<ShaderPackImportResult | null> {
    await this.requireWritableInstance(instanceId)
    const choices = await pickContentFiles(window, 'shaderpacks')
    if (choices.length === 0) return null
    const dir = instanceContentPath(this.paths, instanceId, 'shaderpacks')
    const result = await this.withInstanceContentLock(instanceId, 'shader-pack-import', () =>
      importShaderPackFiles({
        filePaths: choices.map((choice) => choice.path),
        dir,
        platform: process.platform
      })
    )
    void this.logger.info('instance.shaderPacksImported', {
      instanceId,
      imported: result.imported.length,
      skipped: result.skipped.length,
      warnings: result.warnings.length
    })
    return result
  }

  async deleteInstanceShaderPack(instanceId: string, fileName: string): Promise<void> {
    if (!isValidShaderPackFileName(fileName)) {
      throw businessError('INVALID_INPUT', { context: { field: 'name' } })
    }
    await this.requireWritableInstance(instanceId)
    const dir = instanceContentPath(this.paths, instanceId, 'shaderpacks')
    await this.withInstanceContentLock(instanceId, 'shader-pack-delete', () =>
      deleteShaderPackFile(dir, fileName)
    )
    void this.logger.info('instance.shaderPackDeleted', { instanceId })
  }

  async openInstanceContentFolder(instanceId: string, kind: InstanceContentKind): Promise<void> {
    await new InstanceStore(this.paths).get(instanceId)
    const dir = instanceContentPath(this.paths, instanceId, kind)
    try {
      await mkdir(dir, { recursive: true })
    } catch {
      throw businessError('IO_ERROR', { context: { reason: 'content-folder' } })
    }
    const failure = await shell.openPath(dir)
    if (failure) throw businessError('IO_ERROR', { context: { reason: 'content-folder-open' } })
  }

  async revealInstanceContentFile(
    instanceId: string,
    kind: InstanceContentKind,
    fileName: string
  ): Promise<void> {
    await new InstanceStore(this.paths).get(instanceId)
    const valid =
      kind === 'mods'
        ? isValidModFileName(fileName)
        : kind === 'resourcepacks'
          ? isValidZipFileName(fileName)
          : isValidShaderPackFileName(fileName)
    if (!valid) throw businessError('INVALID_INPUT', { context: { field: 'name' } })
    const dir = instanceContentPath(this.paths, instanceId, kind)
    const target = resolveInside(dir, fileName)
    await requireRegularContentFile(target)
    shell.showItemInFolder(target)
  }

  async installFeatured(): Promise<TaskSnapshot> {
    const pack = PUBLIC_CONFIG.featuredPack
    if (!pack.url || !pack.sha256) {
      throw businessError('NOT_CONFIGURED', {
        message: '固定整合包下载信息尚未配置，请使用本地导入。',
        context: { packVersion: pack.version }
      })
    }
    const sha256 = pack.sha256.toLowerCase()
    const source: PackSource = { kind: 'featured', packVersion: pack.version, sha256 }
    return this.createInstallTask(
      {
        type: 'install-featured',
        target: { instanceName: pack.name, packVersion: pack.version, packSha256: sha256 },
        dedupeKey: `install-featured:${pack.version}:${sha256}`,
        metadata: { packVersion: pack.version, sha256 }
      },
      source
    )
  }

  async listGameCatalog(): Promise<GameVersionInfo[]> {
    return listGameVersions({
      mirrorBase: PUBLIC_CONFIG.mirror.baseUrl || null,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
    })
  }

  async listLoaderCatalog(minecraftVersion: string, loader: LoaderType): Promise<LoaderCatalog> {
    const games = await this.listGameCatalog()
    const game = games.find((entry) => entry.id === minecraftVersion)
    if (!game) {
      throw businessError('INVALID_INPUT', { context: { field: 'minecraftVersion' } })
    }
    const versions = await listLoaderVersions(loader, {
      minecraftVersion,
      mirrorBase: PUBLIC_CONFIG.mirror.baseUrl || null,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
    })
    return { game, loader, versions }
  }

  async createInstance(input: CreateInstanceInput): Promise<TaskSnapshot> {
    const normalized = normalizeCreateInstanceInput(input)
    if (!createLoaderAdapter(normalized.loader)) {
      throw businessError('LOADER_UNSUPPORTED', {
        message: '该加载器尚未接入实例创建。',
        context: { loader: normalized.loader }
      })
    }
    let java = normalized.java
    if (java.mode === 'manual') {
      const executable = await resolveJavaExecutable(java.path ?? '')
      if (!executable) throw businessError('JAVA_NOT_FOUND')
      java = { mode: 'manual', path: executable }
    }
    const name =
      normalized.name ?? defaultInstanceName(normalized.loader, normalized.minecraftVersion)
    const metadata: TaskMetadata = {
      name,
      minecraftVersion: normalized.minecraftVersion,
      loader: normalized.loader,
      loaderVersion: normalized.loaderVersion,
      javaMode: java.mode
    }
    if (java.mode === 'manual') metadata.javaPath = java.path ?? ''
    if (java.mode === 'managed') metadata.javaRuntimeId = java.runtimeId ?? ''
    const result = await this.tasks.create({
      type: 'create-instance',
      target: { instanceName: name },
      dedupeKey: `create-instance:${normalized.loader}:${normalized.minecraftVersion}:${normalized.loaderVersion}:${name}`,
      metadata,
      runner: this.buildCreateInstanceRunner(metadata)
    })
    void this.logger.info('instance.createTask', {
      taskId: result.snapshot.id,
      loader: normalized.loader,
      minecraftVersion: normalized.minecraftVersion,
      loaderVersion: normalized.loaderVersion,
      reused: result.reused
    })
    return result.snapshot
  }

  private javaSelectionFromMetadata(metadata: TaskMetadata): CreateInstanceInput['java'] {
    const mode = metadata.javaMode
    if (mode === 'auto') return { mode: 'auto' }
    if (mode === 'manual') {
      const path = typeof metadata.javaPath === 'string' ? metadata.javaPath.trim() : ''
      if (!isJavaExecutablePath(path)) {
        throw businessError('INVALID_INPUT', { context: { field: 'javaPath' } })
      }
      return { mode: 'manual', path }
    }
    if (mode === 'managed') {
      const runtimeId =
        typeof metadata.javaRuntimeId === 'string' ? metadata.javaRuntimeId.trim() : ''
      if (!isSafePathSegment(runtimeId)) {
        throw businessError('INVALID_INPUT', { context: { field: 'javaRuntimeId' } })
      }
      return { mode: 'managed', runtimeId }
    }
    throw businessError('INVALID_INPUT', { context: { field: 'javaMode' } })
  }

  private buildCreateInstanceRunner(metadata: TaskMetadata): TaskRunner {
    return async (context) => {
      const minecraftVersion = metadata.minecraftVersion
      const loader = metadata.loader
      const loaderVersion = metadata.loaderVersion
      if (
        typeof minecraftVersion !== 'string' ||
        typeof loaderVersion !== 'string' ||
        typeof loader !== 'string'
      ) {
        throw businessError('INVALID_INPUT', { context: { field: 'create-instance' } })
      }
      const java = this.javaSelectionFromMetadata(metadata)
      const installed = await createInstanceCore({
        dataPaths: this.paths,
        ...(typeof metadata.name === 'string' ? { name: metadata.name } : {}),
        minecraftVersion,
        loader: loader as LoaderType,
        loaderVersion,
        java,
        servers: PUBLIC_CONFIG.servers,
        strategy: this.settings.download.strategy,
        mirrorBase: PUBLIC_CONFIG.mirror.baseUrl || null,
        taskId: context.taskId,
        signal: context.signal,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
        onStage: context.setStage,
        onDownloadProgress: (update) => {
          context.setProgress(toTaskProgress(update))
          if (update.source) context.setSource(update.source)
        },
        log: (event, fields) => {
          void this.logger.info(event, fields)
        }
      })
      await this.settingsStore
        .update({ lastInstanceId: installed.record.id })
        .then((settings) => {
          this.settings = settings
        })
        .catch(() => undefined)
      return { instanceId: installed.record.id }
    }
  }

  private async createInstallTask(
    definition: {
      type: 'install-local' | 'install-featured'
      target: TaskSnapshot['target']
      dedupeKey: string
      metadata: Record<string, string>
    },
    source: PackSource
  ): Promise<TaskSnapshot> {
    const runner = this.buildInstallRunner(definition.metadata, source)
    const result = await this.tasks.create({
      type: definition.type,
      target: definition.target,
      dedupeKey: definition.dedupeKey,
      metadata: definition.metadata,
      runner
    })
    void this.logger.info('task.created', {
      taskId: result.snapshot.id,
      type: definition.type,
      reused: result.reused,
      packSha256: definition.target.packSha256
    })
    return result.snapshot
  }

  private buildInstallRunner(
    metadata: Record<string, string | number | boolean>,
    source: PackSource
  ): TaskRunner {
    return async (context) => {
      let archivePath: string
      if (metadata.archivePath && typeof metadata.archivePath === 'string') {
        archivePath = metadata.archivePath
      } else if (source.kind === 'featured') {
        const pack = PUBLIC_CONFIG.featuredPack
        if (!pack.url || !pack.sha256) {
          throw businessError('NOT_CONFIGURED', { message: '固定整合包下载信息尚未配置。' })
        }
        context.setStage('downloading')
        archivePath = join(this.paths.downloadsDir, `featured-${pack.version}.mrpack`)
        await downloadFiles(
          [
            {
              id: 'featured-pack',
              destination: archivePath,
              sources: { official: [pack.url], mirror: [] },
              expected: {
                sha256: pack.sha256.toLowerCase(),
                ...(pack.sizeBytes !== null ? { size: pack.sizeBytes } : {})
              },
              cache: { root: this.paths.downloadsDir, key: `featured-${pack.sha256.toLowerCase()}` }
            }
          ],
          {
            strategy: this.settings.download.strategy,
            signal: context.signal,
            ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
            onProgress: (update) => {
              context.setProgress(toTaskProgress(update))
              if (update.source) context.setSource(update.source)
            }
          }
        )
      } else {
        throw businessError('TASK_CONFLICT', { message: '本地整合包需要重新选择文件后重试。' })
      }
      const installed = await installPack({
        archivePath,
        source,
        dataPaths: this.paths,
        strategy: this.settings.download.strategy,
        java: this.settings.java,
        servers: PUBLIC_CONFIG.servers,
        taskId: context.taskId,
        signal: context.signal,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
        ...(PUBLIC_CONFIG.mirror.baseUrl ? { mirrorBase: PUBLIC_CONFIG.mirror.baseUrl } : {}),
        onStage: context.setStage,
        onDownloadProgress: (update) => {
          context.setProgress(toTaskProgress(update))
          if (update.source) context.setSource(update.source)
        }
      })
      await this.settingsStore
        .update({ lastInstanceId: installed.record.id })
        .then((settings) => {
          this.settings = settings
        })
        .catch(() => undefined)
      return { instanceId: installed.record.id }
    }
  }

  async retryTask(taskId: string): Promise<TaskSnapshot> {
    const definition = this.tasks.getDefinition(taskId)
    if (!definition) throw businessError('TASK_NOT_FOUND')
    const runner =
      definition.snapshot.type === 'java-install'
        ? this.buildJavaRunner(
            typeof definition.metadata.major === 'number'
              ? definition.metadata.major
              : PUBLIC_CONFIG.game.requiredJavaMajor,
            typeof definition.metadata.arch === 'string'
              ? definition.metadata.arch
              : normalizeArch(process.arch),
            undefined,
            typeof definition.metadata.instanceId === 'string'
              ? definition.metadata.instanceId
              : undefined
          )
        : definition.snapshot.type === 'create-instance'
          ? this.buildCreateInstanceRunner(definition.metadata)
          : this.buildInstallRunner(definition.metadata, this.sourceFromTask(definition.snapshot))
    const result = await this.tasks.retry(taskId, runner)
    return result.snapshot
  }

  private sourceFromTask(task: TaskSnapshot): PackSource {
    if (task.type === 'install-featured') {
      return {
        kind: 'featured',
        packVersion: task.target.packVersion ?? '',
        sha256: task.target.packSha256 ?? ''
      }
    }
    const sha256 = task.target.packSha256 ?? ''
    return { kind: 'local', fileName: `${task.target.instanceName}.mrpack`, sha256 }
  }

  listTasks(): TaskSnapshot[] {
    return this.tasks.list()
  }

  getTask(taskId: string): TaskSnapshot {
    const task = this.tasks.get(taskId)
    if (!task) throw businessError('TASK_NOT_FOUND')
    return task
  }

  async cancelTask(taskId: string): Promise<TaskSnapshot> {
    return this.tasks.cancel(taskId)
  }

  async removeTask(taskId: string): Promise<void> {
    return this.tasks.remove(taskId)
  }

  async launch(instanceId: string): Promise<GameRunSummary> {
    const instance = await this.getInstance(instanceId)
    const javaPath = await this.resolveLaunchJava(instance)
    const credentials = await this.auth.ensureLaunchCredentials()
    const agent = await this.resolveAuthlibInjector()
    void this.logger.info('game.launch', {
      instanceId,
      minecraftVersion: instance.minecraftVersion
    })
    return this.game.launch({
      instance,
      java: { path: javaPath },
      memory: this.settings.memory,
      credentials: {
        accessToken: credentials.accessToken,
        clientToken: credentials.clientToken,
        profile: { id: credentials.profile.id, name: credentials.profile.name }
      },
      yggdrasilAgent: agent
    })
  }

  private async resolveLaunchJava(instance: InstanceSummary): Promise<string> {
    const selection = instance.java
    const requiredMajor = await this.instanceRequiredJava(instance)
    const scan = await this.scanJavaFor(selection, requiredMajor)
    return this.resolveJavaPath(scan, selection)
  }

  private resolveJavaPath(
    scan: JavaScanResult,
    selection: Settings['java'] = this.settings.java
  ): string {
    const mode = selection.mode
    if (mode === 'manual') {
      const candidate = scan.candidates.find((item) => item.source === 'manual')
      if (!candidate) throw businessError('JAVA_NOT_FOUND')
      if (!candidate.compatible)
        throw businessError('JAVA_INCOMPATIBLE', { context: { path: candidate.path } })
      return candidate.path
    }
    if (mode === 'managed') {
      const candidate = scan.candidates.find(
        (item) => item.managedRuntimeId === selection.runtimeId
      )
      if (!candidate) throw businessError('JAVA_NOT_FOUND')
      if (!candidate.compatible)
        throw businessError('JAVA_INCOMPATIBLE', { context: { path: candidate.path } })
      return candidate.path
    }
    const candidate = scan.candidates.find((item) => item.compatible)
    if (!candidate) {
      if (scan.candidates.length > 0) throw businessError('JAVA_INCOMPATIBLE')
      throw businessError('JAVA_NOT_FOUND')
    }
    return candidate.path
  }

  private async resolveAuthlibInjector(): Promise<{ jar: string; server: string }> {
    const resolved = await this.injector.resolve()
    void this.logger.info('game.authlibInjector', {
      version: resolved.version,
      source: resolved.source
    })
    return { jar: resolved.jar, server: resolved.server }
  }

  async getAuthlibInjectorStatus(): Promise<AuthlibInjectorStatus> {
    return this.injector.status()
  }

  async checkAuthlibInjectorMetadata(): Promise<AuthlibInjectorStatus> {
    const status = await this.injector.checkMetadata()
    void this.logger.info('authlib-injector.metadataChecked', {
      state: status.state,
      updateAvailable: status.updateAvailable?.version ?? null,
      metadataIssue: status.metadataIssue?.code ?? null
    })
    return status
  }

  async repairAuthlibInjector(): Promise<AuthlibInjectorStatus> {
    const resolved = await this.injector.resolve()
    void this.logger.info('authlib-injector.repaired', {
      version: resolved.version,
      source: resolved.source
    })
    return this.injector.status()
  }

  getSession(): SessionSummary {
    return this.auth.getSummary()
  }

  async getProfileTextures(profileId: string): Promise<ProfileTextures> {
    const normalized = normalizeProfileUuid(profileId)
    const summary = this.auth.getSummary()
    const allowed = summary.profiles.some(
      (profile) => profile.id.replace(/-/g, '').toLowerCase() === normalized
    )
    if (!summary.valid || !allowed) {
      throw businessError('AUTH_PROFILE_INVALID', {
        message: '仅允许查询当前登录账号的角色贴图。'
      })
    }
    return fetchProfileTextures({
      endpoint: PUBLIC_CONFIG.auth.endpoint,
      allowedOrigin: PUBLIC_CONFIG.auth.skinSiteUrl,
      profileId,
      skinsDir: this.paths.skinsDir,
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
    })
  }

  async login(username: string, password: string): Promise<SessionSummary> {
    const summary = await this.auth.login(username, password)
    void this.logger.info('auth.login', { accountId: summary.accountId ?? null })
    return summary
  }

  async selectProfile(profileId: string): Promise<SessionSummary> {
    return this.auth.selectProfile(profileId)
  }

  async restoreSession(): Promise<SessionSummary> {
    const summary = await this.auth.restore()
    void this.logger.info('auth.restore', {
      valid: summary.valid,
      persistence: summary.persistence
    })
    return summary
  }

  async logout(): Promise<SessionSummary> {
    const summary = await this.auth.logout()
    void this.logger.info('auth.logout')
    return summary
  }

  async switchAccount(accountKey: string): Promise<SessionSummary> {
    const summary = await this.auth.switchAccount(accountKey)
    void this.logger.info('auth.switchAccount', { accountId: summary.accountId ?? null })
    return summary
  }

  async removeAccount(accountKey: string): Promise<SessionSummary> {
    const summary = await this.auth.removeAccount(accountKey)
    void this.logger.info('auth.removeAccount')
    return summary
  }

  async getOnboarding(): Promise<OnboardingStatus> {
    let javaCompatible = false
    try {
      const scan = await this.scanJava()
      javaCompatible = scan.candidates.some((candidate) => candidate.compatible)
    } catch {
      // Java 扫描失败时按未就绪处理，不影响引导页展示。
    }
    const instances = await this.listInstances()
    return deriveOnboardingStatus({
      javaCompatible,
      session: this.auth.getSummary(),
      hasPlayableInstance: instances.some((instance) => instance.playable),
      registrationConfirmed: this.settings.manualSteps.registrationConfirmed
    })
  }

  async confirmManualStep(step: string): Promise<OnboardingStatus> {
    if (step !== 'registration')
      throw businessError('INVALID_INPUT', { context: { field: 'step' } })
    await this.updateSettings({ manualSteps: { registrationConfirmed: true } })
    return this.getOnboarding()
  }

  getRun(): GameRunSummary | null {
    return this.game.getActive()[0] ?? this.game.list()[0] ?? null
  }

  getActiveGameCount(): number {
    return this.game.getActive().length
  }

  async checkUpdates(): Promise<UpdateCheckResult> {
    const result = await this.updates.check()
    this.lastUpdateArtifact =
      result.status === 'available' && result.artifact ? result.artifact : undefined
    return result
  }

  private lastUpdateArtifact?: UpdateCheckResult['artifact']
  private lastDownloadedPath?: string

  async downloadUpdate(): Promise<UpdateDownloadResult> {
    const artifact = this.lastUpdateArtifact
    if (!artifact)
      throw businessError('UPDATE_NO_MATCH', { message: '请先检查更新并确认有可用版本。' })
    const result = await this.updates.download(artifact, {
      directory: join(this.paths.cacheDir, 'updates')
    })
    this.lastDownloadedPath = result.path
    void this.logger.info('update.downloaded', { version: artifact.version, bytes: result.bytes })
    return { version: artifact.version, path: result.path }
  }

  async openDownload(): Promise<void> {
    const target = this.lastDownloadedPath
    if (!target) throw businessError('UPDATE_NO_MATCH', { message: '没有已校验的更新文件。' })
    const error = await shell.openPath(target)
    if (error) throw businessError('IO_ERROR', { message: '无法打开更新文件。' })
  }

  async openLink(linkId: string): Promise<void> {
    const url = PUBLIC_CONFIG.links[linkId as keyof typeof PUBLIC_CONFIG.links]
    if (!url || !/^https?:\/\//i.test(url)) {
      throw businessError('NOT_CONFIGURED', { context: { linkId } })
    }
    await shell.openExternal(url)
  }

  async exportDiagnostics(window?: BrowserWindow): Promise<DiagnosticsExportResult | null> {
    const target = await pickDiagnosticsPath(window)
    if (!target) return null
    const java = (await this.scanJava().catch(() => undefined))?.selected
    const report = buildDiagnosticsReport({
      app: this.getAppInfo(),
      settings: this.settings,
      instances: await this.listInstances(),
      tasks: this.tasks.list(),
      runs: this.game.list(),
      ...(java ? { java } : {}),
      logLines: this.logger.recent(500).map((record) => JSON.stringify(record))
    })
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, report.content, { mode: 0o600 })
    void this.logger.info('diagnostics.exported', { truncated: report.truncated })
    return { path: target }
  }

  async shutdown(): Promise<void> {
    await this.tasks.shutdown()
    void this.logger.info('app.shutdown', { activeGames: this.game.getActive().length })
  }

  private async probeCandidate(
    executable: string,
    requiredMajor = PUBLIC_CONFIG.game.requiredJavaMajor
  ): Promise<JavaCandidate> {
    const info = await probeJava(executable)
    return {
      path: info.path,
      version: info.version,
      major: info.major,
      arch: info.arch,
      source: 'manual' as const,
      compatible: info.major === requiredMajor && info.arch === normalizeArch(process.arch)
    }
  }
}
