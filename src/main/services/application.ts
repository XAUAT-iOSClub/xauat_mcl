import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { shell, type BrowserWindow } from 'electron'
import { PUBLIC_CONFIG } from '../../shared/config'
import type {
  AppInfo,
  AuthlibInjectorStatus,
  ContentImportResult,
  CreateInstanceInput,
  DownloadProxySettings,
  GameRunSummary,
  GameVersionInfo,
  InstanceContentKind,
  InstanceRecord,
  InstanceSummary,
  InstalledModInfo,
  JavaCandidate,
  JavaScanResult,
  LoaderCatalog,
  LoaderType,
  OnboardingStatus,
  ProfileTextures,
  ResourcePackInfo,
  RootSummary,
  SessionSummary,
  Settings,
  SettingsPatch,
  ShaderPackImportResult,
  ShaderPackInfo,
  TaskProgress,
  TaskSnapshot,
  UpdateCheckResult
} from '../../shared/dto'
import type {
  AccountSummary,
  AuthProviderStatus,
  CleanupPlan,
  CleanupResult,
  DeviceCodeChallenge,
  DiagnosticActionId,
  DiagnosticReport,
  EnvironmentInfo,
  InstanceBackupInput,
  InstanceBackupSummary,
  InstanceCopyInput,
  InstanceCopyPreview,
  InstancePreferencesPatch,
  InstallCommitRequest,
  InstallPlan,
  InstallPlanRequest,
  IssuerSummary,
  LoginPollResult,
  MissingModpackFile,
  ModpackInstallInput,
  ModpackPreparation,
  ProviderCapabilities,
  RepairPlan,
  ResourceKind,
  ResourceProjectDetail,
  ResourceProviderId,
  ResourceSearchQuery,
  ResourceSearchResult,
  ResourceUpdateCheck,
  ResourceVersionSummary,
  RestorePreview,
  RootImportPlan,
  RootImportPlanEntry,
  RootMigrationPlan,
  RootScanResult,
  ScreenshotExportResult,
  ScreenshotInfo,
  ScreenshotPreview,
  ServerEntry,
  ServerInput,
  ServerPingResult,
  StorageUsage,
  WorldBackupEntry,
  WorldBackupResult,
  WorldDeleteResult,
  WorldInfo
} from '../../shared/dto-capabilities'
import { LOADER_TYPES } from '../../shared/dto'
import { businessError, unwrapBusinessError } from '../../shared/errors'
import { isJavaExecutablePath, isSafeJavaPathInput, isSafePathSegment } from '../../shared/paths'
import {
  IPC_EVENTS,
  type DiagnosticsExportResult,
  type LaunchSelection,
  type SetProxyInput,
  type UpdateDownloadResult
} from '../../shared/ipc'
import { AuthlibInjectorService } from '../../core/auth/injector'
import { AuthService, type CredentialStore } from '../../core/auth/service'
import { fetchProfileTextures, normalizeProfileUuid } from '../../core/auth/textures'
import {
  createDataPaths,
  instanceContentPathForRoot,
  instanceLockPath,
  instanceMinecraftPathForRoot,
  instancePathForRoot,
  rootInstancesDir,
  type DataPaths
} from '../../core/data/paths'
import { analyzeLogs } from '../../core/diagnostics/analyze'
import { buildDiagnosticsReport } from '../../core/diagnostics/export'
import { DiagnosticsLogger } from '../../core/diagnostics/logger'
import { createRepairPlan, executeFileRepair } from '../../core/diagnostics/repair'
import {
  copyInstance,
  previewInstanceCopy,
  type InstanceCopyPreviewDetail
} from '../../core/instances/operations'
import {
  createInstanceBackup,
  listInstanceBackups,
  previewInstanceRestore,
  restoreInstanceBackup,
  type RestorePreviewDetail
} from '../../core/instances/backup'
import {
  backupWorld,
  deleteWorld,
  exportScreenshots,
  listScreenshots,
  listWorldBackups,
  listWorlds,
  restoreWorld,
  type ScreenshotExportDetail
} from '../../core/instances/content'
import {
  addServer,
  listServers,
  pingServer,
  removeServer,
  updateServer
} from '../../core/instances/servers'
import { downloadFiles, type DownloadProgressUpdate } from '../../core/download/downloader'
import { hashFile } from '../../core/fs/hash'
import { requireRegularContentFile } from '../../core/fs/content'
import { resolveInside } from '../../core/fs/paths'
import { installCurseForgePack, installPack, type InstalledPack } from '../../core/pack/install'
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
import {
  importExternalInstance,
  newImportPlanId,
  planExternalImport,
  scanRootForInstances,
  versionIdFor,
  type ExternalImportEntry
} from '../../core/instances/import'
import { readMrpackIndex } from '../../core/pack/mrpack'
import {
  buildCurseForgeInstallPlan,
  readCurseForgeManifest,
  type CurseForgeMissingFile
} from '../../core/pack/curseforge'
import { GameService } from '../../core/launch/service'
import { deriveOnboardingStatus } from '../../core/onboarding'
import { SettingsStore, validateProxySettings } from '../../core/settings'
import { RootStore } from '../../core/instances/roots'
import { configureDownloadBudget } from '../../core/network/budget'
import { ModrinthAdapter } from '../../core/resources/modrinth'
import { CurseForgeAdapter } from '../../core/resources/curseforge'
import { createResourceCatalog } from '../../core/resources/catalog'
import type { ResourceCatalogApi } from '../../core/resources/provider'
import { ResourceInstaller } from '../../core/resources/install'
import { normalizeExpectedHashes, selectVersionFile } from '../../core/resources/resolve'
import { scanStorageUsage } from '../../core/storage/usage'
import {
  executeCleanup,
  planCleanup,
  type CleanupPlanRecord
} from '../../core/storage/cleanup'
import {
  clearMigrationJournal,
  copyRootInstances,
  planRootMigration,
  verifyRootMigration,
  writeMigrationJournal,
  type MigrationJournal
} from '../../core/storage/migration'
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
import type { LoadedEnvironment } from '../adapters/environment'
import { createAppInfo } from '../adapters/appInfo'
import {
  pickContentFiles,
  pickDiagnosticsPath,
  pickMigrationTarget,
  pickModpackFiles,
  pickPackFile,
  pickRootDirectory,
  pickScreenshotExportDirectory
} from '../adapters/dialogs'
import { createElectronAccountsStore } from '../adapters/accountsStore'
import { AccountService, type LaunchIdentity } from './accounts'
import type { PackSource } from '../../shared/dto'

export interface ProxyCredentialsInput {
  host: string
  port: number
  username: string
  password: string
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IMPORT_PLAN_TTL_MS = 15 * 60_000
const SCREENSHOT_PREVIEW_MAX_BYTES = 32 * 1024 * 1024

interface PendingImportPlan {
  rootId: string
  entries: ExternalImportEntry[]
  expiresAt: number
}

interface PendingMigrationPlan {
  rootId: string
  sourceRoot: string
  targetRoot: string
  expiresAt: number
}

interface PendingModpackPreparation {
  input: Required<Pick<ModpackInstallInput, 'provider' | 'projectId' | 'versionId'>>
  preparationId: string
  archivePath: string
  archiveSha256: string
  mode: 'modrinth-mrpack' | 'curseforge-manifest'
  name: string
  minecraftVersion: string
  loader: { type: LoaderType; version: string }
  files: number
  totalBytes: number
  missing: CurseForgeMissingFile[]
  supplied: Map<string, string>
  createdAt: string
  expiresAt: number
}

export interface ApplicationServiceOptions {
  dataRoot: string
  broadcast: (channel: string, payload: unknown) => void
  fetchImpl?: typeof fetch
  credentialStore?: CredentialStore | null
  environment?: LoadedEnvironment
  applyProxy?: (
    proxy: DownloadProxySettings,
    credentials?: ProxyCredentialsInput
  ) => Promise<void>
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
  private readonly importPlans = new Map<string, PendingImportPlan>()
  private readonly cleanupPlans = new Map<string, CleanupPlanRecord>()
  private readonly migrationPlans = new Map<string, PendingMigrationPlan>()
  private readonly modpackPreparations = new Map<string, PendingModpackPreparation>()
  private readonly repairPlans = new Map<string, RepairPlan>()

  private constructor(
    private readonly options: ApplicationServiceOptions,
    private readonly paths: DataPaths,
    private readonly logger: DiagnosticsLogger,
    private readonly settingsStore: SettingsStore,
    private readonly roots: RootStore,
    private readonly instances: InstanceStore,
    private readonly catalog: ResourceCatalogApi,
    private readonly resources: ResourceInstaller,
    private readonly tasks: TaskManager,
    private readonly auth: AuthService,
    private readonly accountService: AccountService,
    private readonly injector: AuthlibInjectorService,
    private readonly game: GameService,
    private readonly updates: UpdateClient,
    private readonly environment: LoadedEnvironment,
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
    const roots = new RootStore(paths)
    await roots.init()
    const instances = new InstanceStore(paths, roots)
    const taskManager = new TaskManager(
      paths,
      (error) => {
        void logger.error('task.internal-error', {
          reason: error instanceof Error ? error.name : 'unknown'
        })
      },
      instances
    )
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
      store: instances,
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
    const environment: LoadedEnvironment = options.environment ?? {
      secrets: {},
      info: {
        integrations: { curseforge: 'missing', microsoft: 'missing' },
        envSource: 'none'
      }
    }
    const accountService = new AccountService({
      dataRoot: options.dataRoot,
      store: createElectronAccountsStore(join(options.dataRoot, 'accounts.bin')),
      legacyCredentials: credentials,
      ...(environment.secrets.microsoftClientId
        ? { microsoftClientId: environment.secrets.microsoftClientId }
        : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      timeoutMs: loaded.settings.download.timeoutMs,
      log: (event, fields) => {
        void logger.info(event, fields)
      }
    })
    await accountService.initialize()
    const catalog = createResourceCatalog({
      providers: [new ModrinthAdapter(), new CurseForgeAdapter()],
      fetchImpl: options.fetchImpl ?? fetch,
      cacheDir: paths.cacheDir,
      timeoutMs: loaded.settings.download.timeoutMs,
      ...(environment.secrets.curseforgeApiKey
        ? { curseforgeApiKey: environment.secrets.curseforgeApiKey }
        : {}),
      log: (event, fields) => {
        void logger.info(event, fields)
      }
    })
    const resources = new ResourceInstaller({
      catalog,
      instances,
      roots,
      paths,
      fetchImpl: options.fetchImpl ?? fetch,
      timeoutMs: loaded.settings.download.timeoutMs,
      log: (event, fields) => {
        void logger.info(event, fields)
      }
    })
    const service = new ApplicationService(
      options,
      paths,
      logger,
      settingsStore,
      roots,
      instances,
      catalog,
      resources,
      taskManager,
      auth,
      accountService,
      injector,
      game,
      updates,
      environment,
      loaded.settings
    )
    taskManager.subscribe((snapshot) => options.broadcast(IPC_EVENTS.taskUpdated, snapshot))
    await service.applyNetworkPolicy()
    return service
  }

  getAppInfo(): AppInfo {
    return createAppInfo(this.paths.root)
  }

  getSettings(): Settings {
    return this.settings
  }

  getEnvironmentInfo(): EnvironmentInfo {
    return this.environment.info
  }

  async setProxy(input: SetProxyInput): Promise<Settings> {
    if (input.mode === 'none') {
      await this.options.applyProxy?.({ mode: 'none' })
      const settings = await this.updateSettings({ download: { proxy: { mode: 'none' } } })
      void this.logger.info('network.proxyUpdated', { mode: 'none' })
      return settings
    }
    const host = typeof input.host === 'string' ? input.host.trim() : ''
    const port = input.port
    if (host.length === 0 || typeof port !== 'number' || !Number.isInteger(port)) {
      throw businessError('INVALID_INPUT', { context: { field: 'proxy' } })
    }
    const proxy = validateProxySettings({ mode: 'http', host, port })
    const proxyHost = proxy.host ?? host
    const proxyPort = proxy.port ?? port
    const hasCredentials =
      typeof input.username === 'string' &&
      input.username.length > 0 &&
      typeof input.password === 'string' &&
      input.password.length > 0
    if (hasCredentials) {
      if (input.username!.length > 200 || input.password!.length > 400) {
        throw businessError('INVALID_INPUT', { context: { field: 'proxy.credentials' } })
      }
      const proxyRef = randomUUID()
      await this.options.applyProxy?.(
        { ...proxy, proxyRef },
        {
          host: proxyHost,
          port: proxyPort,
          username: input.username!,
          password: input.password!
        }
      )
      const settings = await this.updateSettings({
        download: { proxy: { ...proxy, proxyRef } }
      })
      void this.logger.info('network.proxyUpdated', { mode: 'http', auth: true })
      return settings
    }
    await this.options.applyProxy?.(proxy)
    const settings = await this.updateSettings({ download: { proxy } })
    void this.logger.info('network.proxyUpdated', { mode: 'http', auth: false })
    return settings
  }

  async applyNetworkPolicy(): Promise<void> {
    configureDownloadBudget({
      concurrency: this.settings.download.concurrency,
      bandwidthKiB: this.settings.download.bandwidthKiB
    })
    try {
      await this.options.applyProxy?.(this.settings.download.proxy)
    } catch (error) {
      void this.logger.warn('network.proxyApplyFailed', {
        reason: error instanceof Error ? error.name : 'unknown'
      })
    }
  }

  async updateSettings(patch: SettingsPatch): Promise<Settings> {
    const previous = this.settings
    this.settings = await this.settingsStore.update(patch)
    this.injector.setStrategy(this.settings.download.strategy)
    configureDownloadBudget({
      concurrency: this.settings.download.concurrency,
      bandwidthKiB: this.settings.download.bandwidthKiB
    })
    const proxyChanged =
      JSON.stringify(previous.download.proxy) !== JSON.stringify(this.settings.download.proxy)
    if (proxyChanged) {
      await this.options.applyProxy?.(this.settings.download.proxy)
    }
    void this.logger.info('settings.updated', { keys: Object.keys(patch) })
    return this.settings
  }

  async listRoots(): Promise<RootSummary[]> {
    return this.roots.list()
  }

  async chooseAndRegisterRoot(window?: BrowserWindow): Promise<RootSummary | null> {
    const path = await pickRootDirectory(window)
    if (!path) return null
    const summary = await this.roots.register(path)
    void this.logger.info('root.registered', { rootId: summary.id, kind: summary.kind })
    return summary
  }

  async scanRootImport(rootId: string): Promise<RootScanResult> {
    const root = await this.roots.get(rootId)
    const rootPath = await this.roots.requirePath(root.id)
    const scan = await scanRootForInstances({ rootPath })
    void this.logger.info('root.importScanned', {
      rootId: root.id,
      entries: scan.entries.length,
      truncated: scan.truncated
    })
    return { rootId: root.id, entries: scan.entries, truncated: scan.truncated }
  }

  async planRootImport(rootId: string, relativePaths: string[]): Promise<RootImportPlan> {
    const root = await this.roots.get(rootId)
    const rootPath = await this.roots.requirePath(root.id)
    const { entries, totalBytes } = await planExternalImport({ rootPath, relativePaths })
    this.pruneImportPlans()
    const planId = newImportPlanId()
    const createdAt = new Date()
    const expiresAt = new Date(createdAt.getTime() + IMPORT_PLAN_TTL_MS)
    this.importPlans.set(planId, {
      rootId: root.id,
      entries,
      expiresAt: expiresAt.getTime()
    })
    const publicEntries: RootImportPlanEntry[] = entries.map((entry) => ({
      relativePath: entry.relativePath,
      name: entry.name,
      supported: entry.supported,
      ...(entry.reason ? { reason: entry.reason } : {}),
      fileCount: entry.fileCount,
      sizeBytes: entry.sizeBytes,
      skipped: entry.skipped
    }))
    void this.logger.info('root.importPlanned', {
      rootId: root.id,
      entries: entries.length,
      supported: entries.filter((entry) => entry.supported).length
    })
    return {
      planId,
      rootId: root.id,
      entries: publicEntries,
      totalBytes,
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString()
    }
  }

  async commitRootImport(planId: string): Promise<TaskSnapshot> {
    if (typeof planId !== 'string' || !UUID_PATTERN.test(planId)) {
      throw businessError('INVALID_INPUT', { context: { field: 'planId' } })
    }
    this.pruneImportPlans()
    const plan = this.importPlans.get(planId)
    if (!plan) {
      throw businessError('INVALID_INPUT', {
        message: '导入计划已失效，请重新扫描。',
        context: { field: 'planId' }
      })
    }
    this.importPlans.delete(planId)
    const supported = plan.entries.filter((entry) => entry.supported)
    if (supported.length === 0) {
      throw businessError('INVALID_INPUT', {
        message: '没有可导入的实例。',
        context: { field: 'relativePaths' }
      })
    }
    const runner: TaskRunner = async (context) => {
      const rootPath = await this.roots.requirePath(plan.rootId)
      const instancesDir = rootInstancesDir(rootPath)
      await mkdir(instancesDir, { recursive: true })
      const importedIds: string[] = []
      for (const entry of supported) {
        if (context.signal.aborted) throw businessError('DOWNLOAD_CANCELLED')
        context.setStage('installing')
        const instanceId = randomUUID()
        const targetDir = join(instancesDir, instanceId)
        const record = this.buildImportedRecord(instanceId, plan.rootId, entry, context.taskId)
        await importExternalInstance({
          gameDir: entry.gameDir,
          targetDir,
          record,
          signal: context.signal,
          onProgress: (copiedBytes, totalBytes) => {
            context.setProgress({
              completedBytes: copiedBytes,
              completedFiles: 0,
              totalBytes,
              percent: totalBytes > 0 ? Math.round((copiedBytes / totalBytes) * 100) : 0
            })
          }
        })
        const mods = await listInstalledMods(join(targetDir, '.minecraft', 'mods'))
        if (mods.length !== record.modCount) {
          await this.instances.updateModCount(instanceId, mods.length).catch(() => undefined)
        }
        importedIds.push(instanceId)
      }
      context.setStage('done')
      void this.logger.info('root.importCommitted', {
        rootId: plan.rootId,
        instances: importedIds.length
      })
      return importedIds.length === 1 ? { instanceId: importedIds[0] } : {}
    }
    const result = await this.tasks.create({
      type: 'instance-import',
      target: {
        instanceName:
          supported.length === 1 ? supported[0].name : `${supported.length} 个外部实例`
      },
      dedupeKey: `instance-import:${planId}`,
      metadata: { planId, rootId: plan.rootId },
      runner
    })
    return result.snapshot
  }

  private buildImportedRecord(
    instanceId: string,
    rootId: string,
    entry: ExternalImportEntry,
    taskId: string
  ): InstanceRecord {
    const fallbackName = '导入实例'
    const name =
      [...entry.name]
        .filter((character) => character.charCodeAt(0) >= 0x20)
        .join('')
        .trim()
        .slice(0, 80) || fallbackName
    return {
      schemaVersion: 3,
      id: instanceId,
      name,
      directory: instanceId,
      rootId,
      revision: 1,
      minecraftVersion: entry.minecraftVersion,
      loader: {
        type: entry.loaderType,
        version: entry.loaderVersion,
        versionId: versionIdFor(entry.loaderType, entry.loaderVersion, entry.minecraftVersion)
      },
      java: { ...this.settings.java },
      source: { kind: 'manual' },
      installedAt: new Date().toISOString(),
      installTaskId: taskId,
      modCount: 0
    }
  }

  private pruneImportPlans(): void {
    const now = Date.now()
    for (const [planId, plan] of this.importPlans) {
      if (plan.expiresAt <= now) this.importPlans.delete(planId)
    }
  }

  async storageUsage(): Promise<StorageUsage> {
    const result = await scanStorageUsage({ roots: this.roots, dataPaths: this.paths })
    const { unknownCount, ...usage } = result
    if (unknownCount > 0) {
      void this.logger.warn('storage.unknownFiles', { count: unknownCount })
    }
    return usage
  }

  async planStorageCleanup(): Promise<CleanupPlan> {
    const plan = await planCleanup({
      roots: this.roots,
      dataPaths: this.paths,
      retentionDays: this.settings.storage.retentionDays
    })
    this.pruneCleanupPlans()
    this.cleanupPlans.set(plan.planId, plan)
    void this.logger.info('storage.cleanupPlanned', {
      candidates: plan.candidates.length,
      bytes: plan.totalBytes
    })
    return plan
  }

  async cleanupStorage(planId: string): Promise<CleanupResult> {
    if (typeof planId !== 'string' || !UUID_PATTERN.test(planId)) {
      throw businessError('INVALID_INPUT', { context: { field: 'planId' } })
    }
    this.pruneCleanupPlans()
    const plan = this.cleanupPlans.get(planId)
    if (!plan) {
      throw businessError('INVALID_INPUT', {
        message: '清理计划已失效，请重新扫描。',
        context: { field: 'planId' }
      })
    }
    const result = await executeCleanup({
      plan,
      dataPaths: this.paths,
      roots: this.roots
    })
    this.cleanupPlans.delete(planId)
    void this.logger.info('storage.cleaned', {
      removed: result.removed,
      skipped: result.skipped,
      bytes: result.bytes
    })
    return { removed: result.removed, skipped: result.skipped, bytes: result.bytes }
  }

  private pruneCleanupPlans(): void {
    const now = Date.now()
    for (const [planId, plan] of this.cleanupPlans) {
      if (Date.parse(plan.expiresAt) <= now) this.cleanupPlans.delete(planId)
    }
  }

  async planRootMigration(rootId: string): Promise<RootMigrationPlan | null> {
    const root = await this.roots.get(rootId)
    const sourceRoot = await this.roots.requirePath(root.id)
    const targetPath = await pickMigrationTarget()
    if (!targetPath) return null
    const detail = await planRootMigration({
      sourceRoot,
      targetPath,
      dataPaths: this.paths
    })
    this.pruneMigrationPlans()
    this.migrationPlans.set(detail.planId, {
      rootId: root.id,
      sourceRoot,
      targetRoot: detail.targetRoot,
      expiresAt: Date.parse(detail.expiresAt)
    })
    void this.logger.info('root.migrationPlanned', {
      rootId: root.id,
      sufficient: detail.canProceed
    })
    return {
      planId: detail.planId,
      rootId: root.id,
      targetPath: detail.targetRoot,
      requiredBytes: detail.requiredBytes,
      availableBytes: detail.freeBytes,
      sufficient: detail.canProceed,
      createdAt: detail.createdAt,
      expiresAt: detail.expiresAt
    }
  }

  async migrateRoot(planId: string): Promise<TaskSnapshot> {
    if (typeof planId !== 'string' || !UUID_PATTERN.test(planId)) {
      throw businessError('INVALID_INPUT', { context: { field: 'planId' } })
    }
    this.pruneMigrationPlans()
    const plan = this.migrationPlans.get(planId)
    if (!plan) {
      throw businessError('INVALID_INPUT', {
        message: '迁移计划已失效，请重新选择目标。',
        context: { field: 'planId' }
      })
    }
    if (this.game.getActive().length > 0) {
      throw businessError('ROOT_BUSY', { message: '游戏正在运行，无法迁移目录。' })
    }
    if (
      this.tasks
        .list()
        .some((task) => task.status === 'running' || task.status === 'queued')
    ) {
      throw businessError('ROOT_BUSY', { message: '存在运行中的任务，请稍后再迁移。' })
    }
    const currentPath = await this.roots.requirePath(plan.rootId)
    if (currentPath !== plan.sourceRoot) {
      throw businessError('ROOT_BUSY', { message: '目录已被移动，请重新生成迁移计划。' })
    }
    this.migrationPlans.delete(planId)
    const journalPath = join(this.paths.root, 'migrations', `${planId}.json`)
    await mkdir(dirname(journalPath), { recursive: true })
    const runner: TaskRunner = async (context) => {
      const base: MigrationJournal = {
        schemaVersion: 1,
        migrationId: planId,
        rootId: plan.rootId,
        sourceRoot: plan.sourceRoot,
        targetRoot: plan.targetRoot,
        state: 'copying',
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }
      const writeJournal = async (
        state: MigrationJournal['state'],
        error?: string
      ): Promise<void> => {
        await writeMigrationJournal(journalPath, {
          ...base,
          state,
          updatedAt: new Date().toISOString(),
          ...(error ? { error } : {})
        }).catch(() => undefined)
      }
      await writeJournal('copying')
      try {
        context.setStage('installing')
        const copied = await copyRootInstances({
          sourceRoot: plan.sourceRoot,
          targetRoot: plan.targetRoot,
          signal: context.signal,
          onProgress: (progress) => {
            context.setProgress({
              completedBytes: progress.bytes,
              completedFiles: progress.files,
              totalBytes: progress.totalBytes,
              percent:
                progress.totalBytes > 0
                  ? Math.min(100, Math.round((progress.bytes / progress.totalBytes) * 100))
                  : 0
            })
          }
        })
        context.setStage('verifying')
        await writeJournal('verifying')
        const verified = await verifyRootMigration({
          targetRoot: plan.targetRoot,
          manifest: copied.manifest
        })
        if (!verified.ok) {
          throw businessError('MIGRATION_FAILED', {
            message: '迁移后的文件校验失败，已保留原目录。',
            context: { mismatches: verified.mismatches.length }
          })
        }
        context.setStage('committing')
        await writeJournal('switching')
        await this.roots.updatePath(plan.rootId, plan.targetRoot)
        await writeJournal('done')
        await clearMigrationJournal(journalPath).catch(() => undefined)
        context.setStage('done')
        void this.logger.info('root.migrated', {
          rootId: plan.rootId,
          files: copied.files,
          bytes: copied.bytes
        })
        return {}
      } catch (error) {
        await writeJournal('failed', error instanceof Error ? error.name : 'unknown')
        throw error
      }
    }
    const result = await this.tasks.create({
      type: 'instance-migrate',
      target: { instanceName: '游戏目录迁移' },
      dedupeKey: `instance-migrate:${planId}`,
      metadata: { planId, rootId: plan.rootId },
      runner
    })
    return result.snapshot
  }

  private pruneMigrationPlans(): void {
    const now = Date.now()
    for (const [planId, plan] of this.migrationPlans) {
      if (plan.expiresAt <= now) this.migrationPlans.delete(planId)
    }
  }

  resourceCapabilities(): ProviderCapabilities[] {
    return this.catalog.capabilities()
  }

  async searchResources(query: ResourceSearchQuery): Promise<ResourceSearchResult> {
    return this.catalog.search(query)
  }

  async getResourceProject(
    provider: ResourceProviderId,
    projectId: string,
    kind: ResourceKind
  ): Promise<ResourceProjectDetail> {
    return this.catalog.getProject(provider, projectId, kind)
  }

  async listResourceVersions(
    provider: ResourceProviderId,
    projectId: string,
    kind: ResourceKind,
    gameVersion?: string,
    loader?: string
  ): Promise<ResourceVersionSummary[]> {
    return this.catalog.listVersions(provider, projectId, kind, gameVersion, loader)
  }

  async planResourceInstall(request: InstallPlanRequest): Promise<InstallPlan> {
    await this.requireWritableInstance(request.instanceId)
    const plan = await this.resources.plan(request)
    void this.logger.info('resource.planCreated', {
      instanceId: plan.instanceId,
      kind: plan.kind,
      files: plan.files.length,
      blocked: plan.blocked
    })
    return plan
  }

  async commitResourceInstall(request: InstallCommitRequest): Promise<TaskSnapshot> {
    if (typeof request.planId !== 'string' || !UUID_PATTERN.test(request.planId)) {
      throw businessError('INVALID_INPUT', { context: { field: 'planId' } })
    }
    const runner: TaskRunner = async (context) => {
      context.setStage('installing')
      const result = await this.resources.commit(request.planId, { signal: context.signal })
      context.setStage('done')
      return { instanceId: result.instanceId }
    }
    const result = await this.tasks.create({
      type: 'resource-install',
      target: { instanceName: '资源安装' },
      dedupeKey: `resource-install:${request.planId}`,
      metadata: { planId: request.planId },
      runner
    })
    return result.snapshot
  }

  async checkResourceUpdates(instanceId: string): Promise<ResourceUpdateCheck> {
    await this.instances.get(instanceId)
    return this.resources.checkUpdates(instanceId)
  }

  private pruneModpackPreparations(): void {
    const now = Date.now()
    for (const [preparationId, preparation] of this.modpackPreparations) {
      if (preparation.expiresAt <= now) this.modpackPreparations.delete(preparationId)
    }
  }

  private preparationDto(preparation: PendingModpackPreparation): ModpackPreparation {
    const missing: MissingModpackFile[] = preparation.missing.map((entry) => ({
      fileId: entry.fileId,
      ...(entry.fileName ? { fileName: entry.fileName } : {}),
      ...(entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes } : {}),
      ...(entry.sha1 ? { sha1: entry.sha1 } : {}),
      ...(entry.downloadUrl ? { downloadUrl: entry.downloadUrl } : {})
    }))
    return {
      preparationId: preparation.preparationId,
      provider: preparation.input.provider,
      projectId: preparation.input.projectId,
      versionId: preparation.input.versionId,
      mode: preparation.mode,
      name: preparation.name,
      minecraftVersion: preparation.minecraftVersion,
      loader: preparation.loader,
      files: preparation.files,
      totalBytes: preparation.totalBytes,
      missing,
      supplied: [...preparation.supplied.keys()],
      createdAt: preparation.createdAt,
      expiresAt: new Date(preparation.expiresAt).toISOString()
    }
  }

  async prepareModpack(input: ModpackInstallInput): Promise<ModpackPreparation> {
    const version = await this.catalog.getVersion(
      input.provider,
      input.projectId,
      input.versionId,
      'modpack'
    )
    if (version.projectId !== input.projectId) {
      throw businessError('RESOURCE_UNAVAILABLE', { message: '整合包版本与项目不匹配。' })
    }
    const selection = selectVersionFile(version)
    if (!selection.file) {
      if (selection.issue === 'restricted') {
        throw businessError('RESOURCE_RESTRICTED', { message: '该整合包禁止第三方下载。' })
      }
      throw businessError('RESOURCE_UNAVAILABLE', {
        message: '该整合包缺少可自动下载且带强哈希的文件。'
      })
    }
    const file = selection.file
    const hashes = normalizeExpectedHashes(file.hashes)
    if (!file.url || (!hashes.sha1 && !hashes.sha512 && !hashes.sha256)) {
      throw businessError('RESOURCE_UNAVAILABLE', { message: '该整合包文件缺少可信下载信息。' })
    }
    const token = (value: string): string =>
      /^[A-Za-z0-9._-]{1,80}$/.test(value) ? value : randomUUID()
    await mkdir(join(this.paths.downloadsDir, 'modpacks'), { recursive: true })
    const archivePath = join(
      this.paths.downloadsDir,
      'modpacks',
      `${input.provider}-${token(version.versionId)}-${token(file.fileId)}.pack`
    )
    await downloadFiles(
      [
        {
          id: 'modpack-archive',
          destination: archivePath,
          sources: { official: [file.url], mirror: [] },
          expected: { ...hashes, ...(file.sizeBytes > 0 ? { size: file.sizeBytes } : {}) },
          cache: {
            root: this.paths.downloadsDir,
            key: `modpack-${input.provider}-${version.versionId}-${hashes.sha512 ?? hashes.sha1 ?? hashes.sha256}`
          }
        }
      ],
      {
        strategy: this.settings.download.strategy,
        timeoutMs: this.settings.download.timeoutMs,
        attemptsPerUrl: this.settings.download.retry + 1,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
      }
    )
    const archiveSha256 = (await hashFile(archivePath, 'sha256')).toLowerCase()
    let mode: PendingModpackPreparation['mode']
    let name: string
    let minecraftVersion: string
    let loader: { type: LoaderType; version: string }
    let files: number
    let totalBytes: number
    let missing: CurseForgeMissingFile[] = []
    if (input.provider === 'modrinth') {
      const index = await readMrpackIndex(archivePath)
      mode = 'modrinth-mrpack'
      name = index.name
      minecraftVersion = index.dependencies.minecraft
      loader = { type: index.loader.type, version: index.loader.version }
      files = index.files.length
      totalBytes = index.files.reduce((sum, entry) => sum + entry.fileSize, 0)
    } else {
      const manifest = await readCurseForgeManifest(archivePath)
      const plan = await buildCurseForgeInstallPlan({
        archivePath,
        catalog: this.catalog,
        ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {})
      })
      mode = 'curseforge-manifest'
      name = manifest.name ?? `${input.provider} 整合包`
      minecraftVersion = manifest.minecraftVersion
      loader = { type: manifest.loader.type, version: manifest.loader.version }
      files = plan.files.length + plan.missing.length
      totalBytes = plan.files.reduce((sum, entry) => sum + entry.sizeBytes, 0)
      missing = plan.missing
    }
    this.pruneModpackPreparations()
    const createdAt = new Date()
    const preparationId = randomUUID()
    const preparation: PendingModpackPreparation = {
      input: {
        provider: input.provider,
        projectId: input.projectId,
        versionId: input.versionId
      },
      preparationId,
      archivePath,
      archiveSha256,
      mode,
      name,
      minecraftVersion,
      loader,
      files,
      totalBytes,
      missing,
      supplied: new Map(),
      createdAt: createdAt.toISOString(),
      expiresAt: createdAt.getTime() + IMPORT_PLAN_TTL_MS
    }
    this.modpackPreparations.set(preparationId, preparation)
    void this.logger.info('modpack.prepared', {
      provider: input.provider,
      mode,
      files,
      missing: missing.length
    })
    return this.preparationDto(preparation)
  }

  async provideModpackFiles(
    preparationId: string,
    window?: BrowserWindow
  ): Promise<ModpackPreparation | null> {
    if (typeof preparationId !== 'string' || !UUID_PATTERN.test(preparationId)) {
      throw businessError('INVALID_INPUT', { context: { field: 'preparationId' } })
    }
    this.pruneModpackPreparations()
    const preparation = this.modpackPreparations.get(preparationId)
    if (!preparation) {
      throw businessError('INVALID_INPUT', {
        message: '整合包准备已失效，请重新准备。',
        context: { field: 'preparationId' }
      })
    }
    if (preparation.missing.length === 0) return this.preparationDto(preparation)
    const choices = await pickModpackFiles(window)
    if (choices.length === 0) return null
    const unmatched: string[] = []
    for (const choice of choices) {
      const digest = (await hashFile(choice.path, 'sha1')).toLowerCase()
      const entry = preparation.missing.find((candidate) => candidate.sha1 === digest)
      if (!entry) {
        unmatched.push(choice.fileName)
        continue
      }
      preparation.supplied.set(entry.fileId, choice.path)
    }
    if (unmatched.length > 0) {
      throw businessError('INVALID_INPUT', {
        message: `以下文件与整合包缺件清单或上游哈希不匹配：${unmatched.join('、')}`,
        context: { files: unmatched.length }
      })
    }
    void this.logger.info('modpack.filesSupplied', {
      preparationId,
      supplied: preparation.supplied.size
    })
    return this.preparationDto(preparation)
  }

  async installModpack(input: ModpackInstallInput): Promise<TaskSnapshot> {
    let preparationId = input.preparationId
    if (!preparationId) {
      const prepared = await this.prepareModpack(input)
      if (prepared.missing.length > 0) {
        throw businessError('MODPACK_FILES_MISSING', {
          message: `整合包有 ${prepared.missing.length} 个受限文件需要手动提供。`,
          context: {
            preparationId: prepared.preparationId,
            missing: prepared.missing.length
          }
        })
      }
      preparationId = prepared.preparationId
    }
    if (!UUID_PATTERN.test(preparationId)) {
      throw businessError('INVALID_INPUT', { context: { field: 'preparationId' } })
    }
    this.pruneModpackPreparations()
    const preparation = this.modpackPreparations.get(preparationId)
    if (!preparation) {
      throw businessError('INVALID_INPUT', {
        message: '整合包准备已失效，请重新准备。',
        context: { field: 'preparationId' }
      })
    }
    if (
      preparation.input.provider !== input.provider ||
      preparation.input.projectId !== input.projectId ||
      preparation.input.versionId !== input.versionId
    ) {
      throw businessError('INVALID_INPUT', { message: '整合包准备与请求不匹配。' })
    }
    const source: Extract<PackSource, { kind: 'resource' }> = {
      kind: 'resource',
      provider: preparation.input.provider,
      projectId: preparation.input.projectId,
      versionId: preparation.input.versionId,
      sha256: preparation.archiveSha256
    }
    const runner: TaskRunner = async (context) => {
      const common = {
        archivePath: preparation.archivePath,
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
        onDownloadProgress: (update: DownloadProgressUpdate) => {
          context.setProgress(toTaskProgress(update))
          if (update.source) context.setSource(update.source)
        }
      }
      let installed: InstalledPack
      try {
        installed =
          preparation.mode === 'modrinth-mrpack'
            ? await installPack(common)
            : await installCurseForgePack({
                ...common,
                catalog: this.catalog,
                suppliedFiles: preparation.supplied,
                onMissingFiles: (missing) => {
                  preparation.missing = missing
                }
              })
      } catch (error) {
        const detail = unwrapBusinessError(error)
        if (detail?.code === 'MODPACK_FILES_MISSING') {
          context.setStage('needs-action')
          throw businessError('MODPACK_FILES_MISSING', {
            message: detail.message,
            context: { ...detail.context, preparationId }
          })
        }
        throw error
      }
      await this.settingsStore
        .update({ lastInstanceId: installed.record.id })
        .then((settings) => {
          this.settings = settings
        })
        .catch(() => undefined)
      return { instanceId: installed.record.id }
    }
    const result = await this.tasks.create({
      type: 'modpack-import',
      target: {
        instanceName: preparation.name,
        resourceName: preparation.name,
        provider: preparation.input.provider,
        projectId: preparation.input.projectId,
        versionId: preparation.input.versionId,
        packSha256: preparation.archiveSha256
      },
      dedupeKey: `modpack-import:${preparationId}`,
      metadata: {
        preparationId,
        provider: preparation.input.provider,
        projectId: preparation.input.projectId,
        versionId: preparation.input.versionId
      },
      runner
    })
    void this.logger.info('modpack.installTask', {
      taskId: result.snapshot.id,
      provider: preparation.input.provider,
      reused: result.reused
    })
    return result.snapshot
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
    const store = this.instances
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
        await this.instances.updateJava(targetInstanceId, {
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
    return this.instances.list()
  }

  async getInstance(instanceId: string): Promise<InstanceSummary> {
    return this.instances.get(instanceId)
  }

  async deleteInstance(instanceId: string): Promise<void> {
    const store = this.instances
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
    const instance = await this.instances.get(instanceId)
    if (!instance.playable) throw businessError('INSTANCE_INVALID')
    return instance
  }

  private async instanceContentDirectory(
    instanceId: string,
    kind: InstanceContentKind
  ): Promise<string> {
    const instance = await this.instances.get(instanceId)
    const rootPath = await this.instances.rootPathFor(instance.rootId)
    return instanceContentPathForRoot(rootPath, instanceId, kind)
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
    return listInstalledMods(await this.instanceContentDirectory(instanceId, 'mods'))
  }

  async setInstanceModEnabled(
    instanceId: string,
    fileName: string,
    enabled: boolean
  ): Promise<InstanceSummary> {
    if (!isValidModFileName(fileName)) {
      throw businessError('INVALID_INPUT', { context: { field: 'name' } })
    }
    const store = this.instances
    await this.requireWritableInstance(instanceId)
    const modsDir = await this.instanceContentDirectory(instanceId, 'mods')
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
    const store = this.instances
    await this.requireWritableInstance(instanceId)
    const modsDir = await this.instanceContentDirectory(instanceId, 'mods')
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
    const store = this.instances
    const modsDir = await this.instanceContentDirectory(instanceId, 'mods')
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
    return listInstalledResourcePacks(
      await this.instanceContentDirectory(instanceId, 'resourcepacks')
    )
  }

  async importInstanceResourcePacks(
    instanceId: string,
    window?: BrowserWindow
  ): Promise<ContentImportResult | null> {
    await this.requireWritableInstance(instanceId)
    const choices = await pickContentFiles(window, 'resourcepacks')
    if (choices.length === 0) return null
    const dir = await this.instanceContentDirectory(instanceId, 'resourcepacks')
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
    const dir = await this.instanceContentDirectory(instanceId, 'resourcepacks')
    await this.withInstanceContentLock(instanceId, 'resource-pack-delete', () =>
      deleteResourcePackFile(dir, fileName)
    )
    void this.logger.info('instance.resourcePackDeleted', { instanceId })
  }

  async listInstanceShaderPacks(instanceId: string): Promise<ShaderPackInfo[]> {
    return listInstalledShaderPacks(await this.instanceContentDirectory(instanceId, 'shaderpacks'))
  }

  async importInstanceShaderPacks(
    instanceId: string,
    window?: BrowserWindow
  ): Promise<ShaderPackImportResult | null> {
    await this.requireWritableInstance(instanceId)
    const choices = await pickContentFiles(window, 'shaderpacks')
    if (choices.length === 0) return null
    const dir = await this.instanceContentDirectory(instanceId, 'shaderpacks')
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
    const dir = await this.instanceContentDirectory(instanceId, 'shaderpacks')
    await this.withInstanceContentLock(instanceId, 'shader-pack-delete', () =>
      deleteShaderPackFile(dir, fileName)
    )
    void this.logger.info('instance.shaderPackDeleted', { instanceId })
  }

  async openInstanceContentFolder(instanceId: string, kind: InstanceContentKind): Promise<void> {
    const dir = await this.instanceContentDirectory(instanceId, kind)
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
    await this.instances.get(instanceId)
    const valid =
      kind === 'mods'
        ? isValidModFileName(fileName)
        : kind === 'resourcepacks'
          ? isValidZipFileName(fileName)
          : isValidShaderPackFileName(fileName)
    if (!valid) throw businessError('INVALID_INPUT', { context: { field: 'name' } })
    const dir = await this.instanceContentDirectory(instanceId, kind)
    const target = resolveInside(dir, fileName)
    await requireRegularContentFile(target)
    shell.showItemInFolder(target)
  }

  private async instanceDirectories(instanceId: string): Promise<{
    instance: InstanceSummary
    instanceDir: string
    minecraftDir: string
  }> {
    const instance = await this.instances.get(instanceId)
    const rootPath = await this.instances.rootPathFor(instance.rootId)
    return {
      instance,
      instanceDir: instancePathForRoot(rootPath, instanceId),
      minecraftDir: instanceMinecraftPathForRoot(rootPath, instanceId)
    }
  }

  private instanceBackupDirectory(instanceId: string): string {
    return join(this.paths.backupsDir, 'instances', instanceId)
  }

  private worldBackupDirectory(instanceId: string): string {
    return join(this.paths.backupsDir, 'worlds', instanceId)
  }

  private normalizeInstanceName(value: unknown, field: string, fallback?: string): string {
    if (value === undefined && fallback !== undefined) return fallback
    if (typeof value !== 'string') throw businessError('INVALID_INPUT', { context: { field } })
    const name = value.trim()
    // eslint-disable-next-line no-control-regex -- 控制字符不能出现在实例名称中
    if (name.length === 0 || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) {
      throw businessError('INVALID_INPUT', { context: { field } })
    }
    return name
  }

  async renameInstance(instanceId: string, name: string): Promise<InstanceSummary> {
    const normalized = this.normalizeInstanceName(name, 'name')
    await this.instances.rename(instanceId, normalized)
    void this.logger.info('instance.renamed', { instanceId })
    return this.instances.get(instanceId)
  }

  async updateInstancePreferences(
    instanceId: string,
    patch: InstancePreferencesPatch
  ): Promise<InstanceSummary> {
    await this.instances.get(instanceId)
    if (this.game.getActive().some((run) => run.instanceId === instanceId)) {
      throw businessError('INSTANCE_BUSY', { message: '该实例正在运行，无法修改设置。' })
    }
    await this.instances.updatePreferences(instanceId, patch)
    return this.instances.get(instanceId)
  }

  async previewInstanceCopy(
    instanceId: string,
    input: InstanceCopyInput
  ): Promise<InstanceCopyPreview> {
    const { instance, instanceDir } = await this.instanceDirectories(instanceId)
    const detail: InstanceCopyPreviewDetail = await previewInstanceCopy({
      instanceDir,
      record: { id: instance.id, name: instance.name },
      includeSaves: Boolean(input.includeSaves),
      includeScreenshots: Boolean(input.includeScreenshots)
    })
    return detail
  }

  async copyInstance(instanceId: string, input: InstanceCopyInput): Promise<TaskSnapshot> {
    const { instance, instanceDir } = await this.instanceDirectories(instanceId)
    const name = this.normalizeInstanceName(input.name, 'name', `${instance.name} 副本`)
    const includeSaves = Boolean(input.includeSaves)
    const includeScreenshots = Boolean(input.includeScreenshots)
    const newId = randomUUID()
    const rootPath = await this.instances.rootPathFor(instance.rootId)
    const targetDir = instancePathForRoot(rootPath, newId)
    const runner: TaskRunner = async (context) => {
      await this.withInstanceContentLock(instanceId, 'instance-copy', async () => {
        context.setStage('installing')
        await copyInstance({
          sourceDir: instanceDir,
          targetDir,
          record: instance,
          rootId: instance.rootId,
          name,
          includeSaves,
          includeScreenshots,
          signal: context.signal,
          onProgress: (progress) => context.setProgress(progress)
        })
      })
      context.setStage('done')
      return { instanceId: newId }
    }
    const result = await this.tasks.create({
      type: 'instance-copy',
      target: { instanceName: name },
      dedupeKey: `instance-copy:${instanceId}:${newId}`,
      metadata: { sourceId: instanceId, instanceId: newId },
      runner
    })
    return result.snapshot
  }

  async backupInstance(instanceId: string, input: InstanceBackupInput): Promise<TaskSnapshot> {
    const { instance, instanceDir } = await this.instanceDirectories(instanceId)
    const backupDir = this.instanceBackupDirectory(instanceId)
    const includeSaves = Boolean(input.includeSaves)
    const includeScreenshots = Boolean(input.includeScreenshots)
    const runner: TaskRunner = async (context) => {
      await mkdir(backupDir, { recursive: true })
      const summary = await this.withInstanceContentLock(instanceId, 'instance-backup', () =>
        createInstanceBackup({
          instanceDir,
          record: instance,
          backupDir,
          includeSaves,
          includeScreenshots,
          taskId: context.taskId,
          signal: context.signal,
          onProgress: (progress) => context.setProgress(progress)
        })
      )
      context.setStage('done')
      void this.logger.info('instance.backupCreated', {
        instanceId,
        fileName: summary.fileName,
        sizeBytes: summary.sizeBytes
      })
    }
    const result = await this.tasks.create({
      type: 'instance-backup',
      target: { instanceName: instance.name },
      dedupeKey: `instance-backup:${instanceId}:${Date.now()}`,
      metadata: { instanceId, includeSaves, includeScreenshots },
      runner
    })
    return result.snapshot
  }

  async listInstanceBackups(instanceId: string): Promise<InstanceBackupSummary[]> {
    await this.instances.get(instanceId)
    return listInstanceBackups(this.instanceBackupDirectory(instanceId))
  }

  async previewInstanceRestore(instanceId: string, backupId: string): Promise<RestorePreview> {
    await this.instances.get(instanceId)
    if (!isSafePathSegment(backupId) || backupId.startsWith('.')) {
      throw businessError('INVALID_INPUT', { context: { field: 'backupId' } })
    }
    const archivePath = join(this.instanceBackupDirectory(instanceId), backupId)
    const detail: RestorePreviewDetail = await previewInstanceRestore(archivePath)
    return detail
  }

  async restoreInstance(
    instanceId: string,
    backupId: string,
    name?: string
  ): Promise<TaskSnapshot> {
    if (!isSafePathSegment(backupId) || backupId.startsWith('.')) {
      throw businessError('INVALID_INPUT', { context: { field: 'backupId' } })
    }
    const { instance } = await this.instanceDirectories(instanceId)
    const archivePath = join(this.instanceBackupDirectory(instanceId), backupId)
    const preview = await previewInstanceRestore(archivePath)
    if (!LOADER_TYPES.includes(preview.loaderType as LoaderType)) {
      throw businessError('INSTANCE_INVALID', { message: '备份中的加载器类型不受支持。' })
    }
    const loaderType = preview.loaderType as LoaderType
    const restoredName = this.normalizeInstanceName(
      name,
      'name',
      `${preview.name.slice(0, 100)}（恢复）`
    )
    const newId = randomUUID()
    const rootPath = await this.instances.rootPathFor(instance.rootId)
    const targetDir = instancePathForRoot(rootPath, newId)
    const runner: TaskRunner = async (context) => {
      const record: InstanceRecord = {
        schemaVersion: 3,
        id: newId,
        name: restoredName,
        directory: newId,
        rootId: instance.rootId,
        revision: 1,
        minecraftVersion: preview.minecraftVersion,
        loader: {
          type: loaderType,
          version: preview.loaderVersion,
          versionId: versionIdFor(loaderType, preview.loaderVersion, preview.minecraftVersion)
        },
        java: { ...this.settings.java },
        source: { kind: 'manual' },
        installedAt: new Date().toISOString(),
        installTaskId: context.taskId,
        modCount: 0
      }
      await this.withInstanceContentLock(instanceId, 'instance-restore', async () => {
        context.setStage('installing')
        await restoreInstanceBackup({
          archivePath,
          targetDir,
          record,
          signal: context.signal,
          onProgress: (progress) => context.setProgress(progress)
        })
      })
      const mods = await listInstalledMods(join(targetDir, '.minecraft', 'mods'))
      if (mods.length !== 0) {
        await this.instances.updateModCount(newId, mods.length).catch(() => undefined)
      }
      context.setStage('done')
      return { instanceId: newId }
    }
    const result = await this.tasks.create({
      type: 'instance-restore',
      target: { instanceName: restoredName },
      dedupeKey: `instance-restore:${instanceId}:${backupId}:${newId}`,
      metadata: { sourceId: instanceId, backupId, instanceId: newId },
      runner
    })
    return result.snapshot
  }

  async listInstanceWorlds(instanceId: string): Promise<WorldInfo[]> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    return listWorlds(minecraftDir)
  }

  async backupInstanceWorld(instanceId: string, worldId: string): Promise<WorldBackupResult> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    const worlds = await listWorlds(minecraftDir)
    if (!worlds.some((world) => world.id === worldId)) {
      throw businessError('CONTENT_NOT_FOUND', { message: '找不到该存档。' })
    }
    const backupRoot = this.worldBackupDirectory(instanceId)
    return this.withInstanceContentLock(instanceId, 'world-backup', () =>
      backupWorld(minecraftDir, worldId, backupRoot)
    )
  }

  async listInstanceWorldBackups(instanceId: string): Promise<WorldBackupEntry[]> {
    await this.instances.get(instanceId)
    return listWorldBackups(this.worldBackupDirectory(instanceId))
  }

  async restoreInstanceWorld(instanceId: string, backupFileName: string): Promise<void> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    const backupRoot = this.worldBackupDirectory(instanceId)
    await this.withInstanceContentLock(instanceId, 'world-restore', async () => {
      await restoreWorld(minecraftDir, backupRoot, backupFileName)
    })
  }

  async deleteInstanceWorld(
    instanceId: string,
    worldId: string,
    createBackup: boolean
  ): Promise<WorldDeleteResult> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    return this.withInstanceContentLock(instanceId, 'world-delete', async () => {
      const worlds = await listWorlds(minecraftDir)
      if (!worlds.some((world) => world.id === worldId)) {
        throw businessError('CONTENT_NOT_FOUND', { message: '找不到该存档。' })
      }
      let backupFileName: string | undefined
      if (createBackup) {
        const backup = await backupWorld(
          minecraftDir,
          worldId,
          this.worldBackupDirectory(instanceId)
        )
        backupFileName = backup.fileName
      }
      await deleteWorld(minecraftDir, worldId)
      return { worldId, ...(backupFileName ? { backupFileName } : {}) }
    })
  }

  async listInstanceScreenshots(instanceId: string): Promise<ScreenshotInfo[]> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    return listScreenshots(minecraftDir)
  }

  async readInstanceScreenshot(
    instanceId: string,
    fileName: string
  ): Promise<ScreenshotPreview> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    const screenshots = await listScreenshots(minecraftDir)
    const matched = screenshots.find((entry) => entry.fileName === fileName)
    if (!matched) {
      throw businessError('CONTENT_NOT_FOUND', { message: '找不到该截图。' })
    }
    const filePath = join(minecraftDir, 'screenshots', fileName)
    const info = await requireRegularContentFile(filePath)
    if (info.size > SCREENSHOT_PREVIEW_MAX_BYTES) {
      throw businessError('INVALID_INPUT', {
        message: '截图文件过大，已拒绝预览。',
        context: { field: 'fileName' }
      })
    }
    const buffer = await readFile(filePath)
    return {
      fileName,
      dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
      sizeBytes: info.size,
      ...(matched.width ? { width: matched.width } : {}),
      ...(matched.height ? { height: matched.height } : {})
    }
  }

  async exportInstanceScreenshots(
    instanceId: string,
    fileNames: string[],
    window?: BrowserWindow
  ): Promise<ScreenshotExportResult | null> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    const target = await pickScreenshotExportDirectory(window)
    if (!target) return null
    const detail: ScreenshotExportDetail = await exportScreenshots(minecraftDir, fileNames, target)
    return detail
  }

  async listInstanceServers(instanceId: string): Promise<ServerEntry[]> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    return listServers(minecraftDir)
  }

  async addInstanceServer(instanceId: string, input: ServerInput): Promise<ServerEntry[]> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    return this.withInstanceContentLock(instanceId, 'server-add', () =>
      addServer(minecraftDir, input)
    )
  }

  async updateInstanceServer(
    instanceId: string,
    index: number,
    input: ServerInput
  ): Promise<ServerEntry[]> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    return this.withInstanceContentLock(instanceId, 'server-update', () =>
      updateServer(minecraftDir, index, input)
    )
  }

  async removeInstanceServer(instanceId: string, index: number): Promise<ServerEntry[]> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    return this.withInstanceContentLock(instanceId, 'server-remove', () =>
      removeServer(minecraftDir, index)
    )
  }

  async pingInstanceServer(instanceId: string, index: number): Promise<ServerPingResult> {
    const { minecraftDir } = await this.instanceDirectories(instanceId)
    const servers = await listServers(minecraftDir)
    const entry = servers.find((server) => server.index === index)
    if (!entry) throw businessError('CONTENT_NOT_FOUND', { message: '找不到该服务器条目。' })
    return pingServer(entry.ip, {
      index,
      timeoutMs: Math.min(this.settings.download.timeoutMs, 60_000)
    })
  }

  listAuthProviders(): AuthProviderStatus[] {
    return this.accountService.listProviders()
  }

  async listIssuers(): Promise<IssuerSummary[]> {
    return this.accountService.listIssuers()
  }

  async addIssuer(url: string): Promise<IssuerSummary> {
    return this.accountService.addIssuer(url)
  }

  async removeIssuer(issuerId: string): Promise<IssuerSummary[]> {
    return this.accountService.removeIssuer(issuerId)
  }

  async listAccounts(): Promise<AccountSummary[]> {
    return this.accountService.listAccounts()
  }

  async selectAccount(accountKey: string): Promise<AccountSummary[]> {
    return this.accountService.selectAccount(accountKey)
  }

  async removeAccountEntry(accountKey: string): Promise<AccountSummary[]> {
    return this.accountService.removeAccount(accountKey)
  }

  async beginDeviceLogin(): Promise<DeviceCodeChallenge> {
    return this.accountService.beginDeviceLogin()
  }

  async pollDeviceLogin(operationId: string): Promise<LoginPollResult> {
    return this.accountService.pollDeviceLogin(operationId)
  }

  async cancelDeviceLogin(operationId: string): Promise<void> {
    this.accountService.cancelLogin(operationId)
  }

  private pruneRepairPlans(): void {
    const now = Date.now()
    for (const [planId, plan] of this.repairPlans) {
      if (Date.parse(plan.expiresAt) <= now) this.repairPlans.delete(planId)
    }
  }

  private launcherNotes(): string[] {
    return this.logger.recent(100).map((record) => {
      const fields = record.fields ? JSON.stringify(record.fields) : ''
      return `[launcher] ${record.level} ${record.event} ${fields}`.trim()
    })
  }

  async analyzeDiagnostics(instanceId?: string): Promise<DiagnosticReport> {
    let instanceDir: string | undefined
    let run: { instanceId: string; exitCode?: number } | null = null
    if (instanceId !== undefined) {
      const dirs = await this.instanceDirectories(instanceId)
      instanceDir = dirs.instanceDir
      const current = this.game.list().find((entry) => entry.instanceId === instanceId)
      if (current && current.exitCode !== undefined) {
        run = { instanceId, exitCode: current.exitCode }
      }
    }
    return analyzeLogs({
      ...(instanceId !== undefined ? { instanceId } : {}),
      ...(instanceDir !== undefined ? { instanceDir } : {}),
      ...(run && typeof run.exitCode === 'number' ? { exitCode: run.exitCode } : {}),
      launcherNotes: this.launcherNotes()
    })
  }

  async planInstanceRepair(instanceId: string): Promise<RepairPlan> {
    this.pruneRepairPlans()
    const instance = await this.instances.get(instanceId)
    const report = await this.analyzeDiagnostics(instanceId)
    const actions: DiagnosticActionId[] = []
    for (const finding of report.findings) {
      for (const action of finding.actions) {
        if (!actions.includes(action.actionId)) actions.push(action.actionId)
      }
    }
    if (actions.length === 0) {
      throw businessError('REPAIR_NOT_APPLICABLE', {
        message: '当前诊断结果没有可执行的修复动作。'
      })
    }
    const plan = createRepairPlan({ instance, report, actions })
    this.repairPlans.set(plan.planId, plan)
    void this.logger.info('diagnostics.repairPlanned', {
      instanceId,
      actions: plan.actions.length
    })
    return plan
  }

  async applyInstanceRepair(planId: string): Promise<TaskSnapshot> {
    if (!UUID_PATTERN.test(planId)) {
      throw businessError('INVALID_INPUT', { context: { field: 'planId' } })
    }
    this.pruneRepairPlans()
    const plan = this.repairPlans.get(planId)
    if (!plan) {
      throw businessError('REPAIR_PLAN_EXPIRED', {
        message: '修复计划已失效，请重新分析后再试。'
      })
    }
    const instance = await this.instances.get(plan.instanceId)
    const instanceDir = instancePathForRoot(
      await this.instances.rootPathFor(instance.rootId),
      plan.instanceId
    )
    const trashDir = join(this.paths.trashDir, 'repairs')
    const runner: TaskRunner = async (context) => {
      context.setStage('installing')
      const result = await this.withInstanceContentLock(instance.id, 'diagnostics-repair', () =>
        executeFileRepair({
          instance,
          plan,
          instanceDir,
          trashDir,
          signal: context.signal
        })
      )
      context.setStage('done')
      void this.logger.info('diagnostics.repairApplied', {
        instanceId: instance.id,
        done: result.done.length
      })
    }
    const result = await this.tasks.create({
      type: 'diagnostics-repair',
      target: { instanceName: instance.name },
      dedupeKey: `diagnostics-repair:${planId}`,
      metadata: { instanceId: instance.id, planId },
      runner
    })
    return result.snapshot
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
    const identity = await this.accountService.resolveLaunchIdentity(
      instance.preferences?.accountRef
    )
    let credentials: LaunchIdentity
    let agent: { jar: string; server: string } | undefined
    if (identity) {
      credentials = identity
      if (identity.yggdrasilServer) {
        const injector = await this.injector.resolve()
        agent = { jar: injector.jar, server: identity.yggdrasilServer }
      }
    } else {
      const legacy = await this.auth.ensureLaunchCredentials()
      credentials = {
        accessToken: legacy.accessToken,
        clientToken: legacy.clientToken,
        profile: { id: legacy.profile.id, name: legacy.profile.name },
        profiles: legacy.profiles.map((profile) => ({ id: profile.id, name: profile.name })),
        userType: 'mojang'
      }
      agent = await this.resolveAuthlibInjector()
    }
    void this.logger.info('game.launch', {
      instanceId,
      minecraftVersion: instance.minecraftVersion,
      accountProvider: identity ? (identity.userType === 'msa' ? 'microsoft' : 'yggdrasil') : 'legacy'
    })
    return this.game.launch({
      instance,
      java: { path: javaPath },
      memory: instance.preferences?.memory ?? this.settings.memory,
      credentials: {
        accessToken: credentials.accessToken,
        clientToken: credentials.clientToken,
        profile: { id: credentials.profile.id, name: credentials.profile.name },
        userType: credentials.userType
      },
      ...(agent ? { yggdrasilAgent: agent } : {})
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
    await this.accountService.syncLegacyActiveSession()
    void this.logger.info('auth.login', { accountId: summary.accountId ?? null })
    return summary
  }

  async selectProfile(profileId: string): Promise<SessionSummary> {
    const summary = await this.auth.selectProfile(profileId)
    await this.accountService.syncLegacyActiveSession()
    return summary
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
    await this.accountService.clearActive().catch(() => undefined)
    void this.logger.info('auth.logout')
    return summary
  }

  async switchAccount(accountKey: string): Promise<SessionSummary> {
    const summary = await this.auth.switchAccount(accountKey)
    await this.accountService.syncLegacyActiveSession()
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
    this.accountService.dispose()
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
