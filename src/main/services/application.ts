import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { shell, type BrowserWindow } from 'electron'
import { PUBLIC_CONFIG } from '../../shared/config'
import type {
  AppInfo,
  GameRunSummary,
  InstanceSummary,
  JavaCandidate,
  JavaScanResult,
  OnboardingStatus,
  SessionSummary,
  Settings,
  SettingsPatch,
  TaskProgress,
  TaskSnapshot,
  UpdateCheckResult
} from '../../shared/dto'
import { businessError } from '../../shared/errors'
import {
  IPC_EVENTS,
  type DiagnosticsExportResult,
  type LaunchSelection,
  type UpdateDownloadResult
} from '../../shared/ipc'
import { AuthService, type CredentialStore } from '../../core/auth/service'
import { createDataPaths, type DataPaths } from '../../core/data/paths'
import { buildDiagnosticsReport } from '../../core/diagnostics/export'
import { DiagnosticsLogger } from '../../core/diagnostics/logger'
import { downloadFiles, type DownloadProgressUpdate } from '../../core/download/downloader'
import { hashFile } from '../../core/fs/hash'
import { installPack } from '../../core/pack/install'
import { InstanceStore } from '../../core/instances/store'
import { readMrpackIndex } from '../../core/pack/mrpack'
import { GameService } from '../../core/launch/service'
import { deriveOnboardingStatus } from '../../core/onboarding'
import { SettingsStore } from '../../core/settings'
import { TaskManager, type TaskRunner } from '../../core/tasks/manager'
import {
  AdoptiumRuntimeProvider,
  installManagedRuntime,
  type ManagedRuntimeDescriptor
} from '../../core/java/runtime'
import { normalizeArch, probeJava, resolveJavaExecutable, scanJava } from '../../core/java/detect'
import { UpdateClient, createHttpUpdateProvider } from '../../core/update/client'
import { createElectronCredentialStore, removeStaleCredentialFile } from '../adapters/credentials'
import { createAppInfo } from '../adapters/appInfo'
import { pickDiagnosticsPath, pickPackFile } from '../adapters/dialogs'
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
    const game = new GameService({
      paths,
      fallbackJavaMajor: PUBLIC_CONFIG.game.requiredJavaMajor,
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
    void this.logger.info('settings.updated', { keys: Object.keys(patch) })
    return this.settings
  }

  async scanJava(): Promise<JavaScanResult> {
    return this.scanJavaFor(this.settings.java)
  }

  private scanJavaFor(selection: Settings['java']): Promise<JavaScanResult> {
    return scanJava({
      requiredMajor: PUBLIC_CONFIG.game.requiredJavaMajor,
      manualPath: selection.mode === 'manual' ? selection.path : undefined,
      managedRuntimesRoot: this.paths.runtimesDir
    })
  }

  async selectJava(selection: LaunchSelection): Promise<Settings> {
    const scan = await this.scanJava()
    if (selection.mode === 'manual') {
      if (typeof selection.path !== 'string' || selection.path.trim().length === 0) {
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
      if (typeof selection.runtimeId !== 'string' || selection.runtimeId.length === 0) {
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
    descriptor?: ManagedRuntimeDescriptor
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
      this.settings = await this.updateSettings({
        java: { mode: 'managed', runtimeId: runtime.id }
      })
      return { runtimeId: runtime.id }
    }
  }

  async listInstances(): Promise<InstanceSummary[]> {
    return new InstanceStore(this.paths).list()
  }

  async getInstance(instanceId: string): Promise<InstanceSummary> {
    return new InstanceStore(this.paths).get(instanceId)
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
        ? this.buildJavaRunner()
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

  // An explicit global selection always wins so the Java settings UI remains
  // authoritative; otherwise the Java recorded when the instance was installed.
  private async resolveLaunchJava(instance: InstanceSummary): Promise<string> {
    const selection = this.settings.java.mode === 'auto' ? instance.java : this.settings.java
    try {
      const scan = await this.scanJavaFor(selection)
      return this.resolveJavaPath(scan, selection)
    } catch (error) {
      if (selection.mode === 'auto') throw error
      void this.logger.info('game.javaFallback', {
        instanceId: instance.id,
        mode: selection.mode
      })
      return this.resolveJavaPath(await this.scanJavaFor({ mode: 'auto' }), { mode: 'auto' })
    }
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
    const config = PUBLIC_CONFIG.authlibInjector
    if (!config.version || !config.url || !config.sha256) {
      throw businessError('NOT_CONFIGURED', {
        message: '可信 authlib-injector 尚未配置，暂时无法连接社团服务器。',
        stage: 'launch',
        context: { reason: 'authlib-injector' }
      })
    }
    const destination = join(this.paths.agentsDir, `authlib-injector-${config.version}.jar`)
    await downloadFiles(
      [
        {
          id: 'authlib-injector',
          destination,
          sources: { official: [config.url], mirror: [] },
          expected: { sha256: config.sha256.toLowerCase() },
          cache: { root: this.paths.downloadsDir, key: `agent-${config.sha256.toLowerCase()}` }
        }
      ],
      {
        strategy: 'official',
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
      }
    )
    return { jar: destination, server: PUBLIC_CONFIG.auth.endpoint }
  }

  getSession(): SessionSummary {
    return this.auth.getSummary()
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
    if (!url) throw businessError('NOT_CONFIGURED', { context: { linkId } })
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

  private async probeCandidate(executable: string): Promise<JavaCandidate> {
    const info = await probeJava(executable)
    return {
      path: info.path,
      version: info.version,
      major: info.major,
      arch: info.arch,
      source: 'manual' as const,
      compatible:
        info.major === PUBLIC_CONFIG.game.requiredJavaMajor &&
        info.arch === normalizeArch(process.arch)
    }
  }
}
