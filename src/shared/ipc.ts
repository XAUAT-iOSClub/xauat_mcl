import type { BusinessError } from './errors'
import type {
  AccountSummary,
  AuthProviderStatus,
  CleanupPlan,
  CleanupResult,
  DeviceCodeChallenge,
  DiagnosticReport,
  EnvironmentInfo,
  InstallPlan,
  InstallPlanRequest,
  InstallCommitRequest,
  InstanceBackupInput,
  InstanceBackupSummary,
  InstanceCopyInput,
  InstanceCopyPreview,
  InstancePreferencesPatch,
  IssuerSummary,
  LoginPollResult,
  ModpackInstallInput,
  ProviderCapabilities,
  RepairPlan,
  ResourceKind,
  ResourceProjectDetail,
  ResourceProviderId,
  ResourceSearchQuery,
  ResourceSearchResult,
  ResourceUpdateCheck,
  ModpackPreparation,
  ResourceVersionSummary,
  RestorePreview,
  RootImportPlan,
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
} from './dto-capabilities'
import type {
  AppInfo,
  AuthlibInjectorStatus,
  ContentImportResult,
  CreateInstanceInput,
  FixedLinkId,
  GameRunSummary,
  GameVersionInfo,
  InstanceContentKind,
  InstanceSummary,
  InstalledModInfo,
  JavaScanResult,
  LoaderCatalog,
  LoaderType,
  ManualOnboardingStep,
  OnboardingStatus,
  ProfileTextures,
  ResourcePackInfo,
  RootSummary,
  SessionSummary,
  Settings,
  SettingsPatch,
  ShaderPackImportResult,
  ShaderPackInfo,
  TaskSnapshot,
  UpdateCheckResult
} from './dto'

export const IPC = {
  appGetInfo: 'app:get-info',
  appOpenLink: 'app:open-link',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  javaScan: 'java:scan',
  javaSelect: 'java:select',
  javaInstall: 'java:install',
  authGetSession: 'auth:get-session',
  authGetProfileTextures: 'auth:get-profile-textures',
  authLogin: 'auth:login',
  authSelectProfile: 'auth:select-profile',
  authRestore: 'auth:restore',
  authLogout: 'auth:logout',
  authSwitchAccount: 'auth:switch-account',
  authRemoveAccount: 'auth:remove-account',
  authlibInjectorGetStatus: 'authlib-injector:get-status',
  authlibInjectorCheckMetadata: 'authlib-injector:check-metadata',
  authlibInjectorRepair: 'authlib-injector:repair',
  instancesList: 'instances:list',
  instancesGet: 'instances:get',
  instancesCatalogGames: 'instances:catalog-games',
  instancesCatalogLoaders: 'instances:catalog-loaders',
  instancesCreate: 'instances:create',
  instancesImportLocal: 'instances:import-local',
  instancesInstallFeatured: 'instances:install-featured',
  instancesDelete: 'instances:delete',
  instancesLaunch: 'instances:launch',
  instancesScanJava: 'instances:scan-java',
  instancesSelectJava: 'instances:select-java',
  instancesInstallJava: 'instances:install-java',
  instancesListMods: 'instances:list-mods',
  instancesSetModEnabled: 'instances:set-mod-enabled',
  instancesDeleteMod: 'instances:delete-mod',
  instancesImportMods: 'instances:import-mods',
  instancesListResourcePacks: 'instances:list-resource-packs',
  instancesImportResourcePacks: 'instances:import-resource-packs',
  instancesDeleteResourcePack: 'instances:delete-resource-pack',
  instancesListShaderPacks: 'instances:list-shader-packs',
  instancesImportShaderPacks: 'instances:import-shader-packs',
  instancesDeleteShaderPack: 'instances:delete-shader-pack',
  instancesOpenContentFolder: 'instances:open-content-folder',
  instancesRevealContentFile: 'instances:reveal-content-file',
  gameGetRun: 'game:get-run',
  tasksList: 'tasks:list',
  tasksGet: 'tasks:get',
  tasksCancel: 'tasks:cancel',
  tasksRetry: 'tasks:retry',
  tasksRemove: 'tasks:remove',
  onboardingGetStatus: 'onboarding:get-status',
  onboardingConfirmManualStep: 'onboarding:confirm-manual-step',
  diagnosticsExport: 'diagnostics:export',
  updatesCheck: 'updates:check',
  updatesDownload: 'updates:download',
  updatesOpenDownload: 'updates:open-download',
  rootsList: 'roots:list',
  rootsChooseAndRegister: 'roots:choose-and-register',
  rootsScanImport: 'roots:scan-import',
  rootsPlanImport: 'roots:plan-import',
  rootsCommitImport: 'roots:commit-import',
  rootsPlanMigration: 'roots:plan-migration',
  rootsMigrate: 'roots:migrate',
  instancesRename: 'instances:rename',
  instancesUpdatePreferences: 'instances:update-preferences',
  instancesCopyPreview: 'instances:copy-preview',
  instancesCopy: 'instances:copy',
  instancesBackup: 'instances:backup',
  instancesListBackups: 'instances:list-backups',
  instancesRestorePreview: 'instances:restore-preview',
  instancesRestore: 'instances:restore',
  contentListWorlds: 'instance-content:list-worlds',
  contentBackupWorld: 'instance-content:backup-world',
  contentListWorldBackups: 'instance-content:list-world-backups',
  contentRestoreWorld: 'instance-content:restore-world',
  contentDeleteWorld: 'instance-content:delete-world',
  contentListScreenshots: 'instance-content:list-screenshots',
  contentReadScreenshot: 'instance-content:read-screenshot',
  contentExportScreenshots: 'instance-content:export-screenshots',
  contentListServers: 'instance-content:list-servers',
  contentAddServer: 'instance-content:add-server',
  contentUpdateServer: 'instance-content:update-server',
  contentRemoveServer: 'instance-content:remove-server',
  contentPingServer: 'instance-content:ping-server',
  resourcesCapabilities: 'resources:capabilities',
  resourcesSearch: 'resources:search',
  resourcesGetProject: 'resources:get-project',
  resourcesListVersions: 'resources:list-versions',
  resourcesPlanInstall: 'resources:plan-install',
  resourcesCommitInstall: 'resources:commit-install',
  resourcesCheckUpdates: 'resources:check-updates',
  resourcesInstallModpack: 'resources:install-modpack',
  resourcesPrepareModpack: 'resources:prepare-modpack',
  resourcesProvideModpackFiles: 'resources:provide-modpack-files',
  accountsListProviders: 'accounts:list-providers',
  accountsListIssuers: 'accounts:list-issuers',
  accountsAddIssuer: 'accounts:add-issuer',
  accountsRemoveIssuer: 'accounts:remove-issuer',
  accountsList: 'accounts:list',
  accountsSelect: 'accounts:select',
  accountsRemove: 'accounts:remove',
  accountsBeginDeviceLogin: 'accounts:begin-device-login',
  accountsPollDeviceLogin: 'accounts:poll-device-login',
  accountsCancelLogin: 'accounts:cancel-login',
  diagnosticsAnalyze: 'diagnostics:analyze',
  diagnosticsPlanRepair: 'diagnostics:plan-repair',
  diagnosticsApplyRepair: 'diagnostics:apply-repair',
  storageUsage: 'storage:usage',
  storagePlanCleanup: 'storage:plan-cleanup',
  storageCleanup: 'storage:cleanup',
  networkSetProxy: 'network:set-proxy',
  environmentGetStatus: 'environment:get-status'
} as const

export const IPC_EVENTS = {
  taskUpdated: 'event:task-updated',
  gameUpdated: 'event:game-updated'
} as const

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: BusinessError }

export interface LaunchSelection {
  mode: 'auto' | 'manual' | 'managed'
  path?: string
  runtimeId?: string
}

export interface LoginInput {
  username: string
  password: string
}

export interface DiagnosticsExportResult {
  path: string
}

export interface UpdateDownloadResult {
  version: string
  path: string
}

export interface LauncherApi {
  app: {
    getInfo(): Promise<IpcResult<AppInfo>>
    openLink(linkId: FixedLinkId): Promise<IpcResult<void>>
  }
  settings: {
    get(): Promise<IpcResult<Settings>>
    update(patch: SettingsPatch): Promise<IpcResult<Settings>>
  }
  java: {
    scan(): Promise<IpcResult<JavaScanResult>>
    select(selection: LaunchSelection): Promise<IpcResult<Settings>>
    install(): Promise<IpcResult<TaskSnapshot>>
  }
  auth: {
    getSession(): Promise<IpcResult<SessionSummary>>
    getProfileTextures(profileId: string): Promise<IpcResult<ProfileTextures>>
    login(input: LoginInput): Promise<IpcResult<SessionSummary>>
    selectProfile(profileId: string): Promise<IpcResult<SessionSummary>>
    restore(): Promise<IpcResult<SessionSummary>>
    logout(): Promise<IpcResult<SessionSummary>>
    switchAccount(accountKey: string): Promise<IpcResult<SessionSummary>>
    removeAccount(accountKey: string): Promise<IpcResult<SessionSummary>>
  }
  authlibInjector: {
    getStatus(): Promise<IpcResult<AuthlibInjectorStatus>>
    checkMetadata(): Promise<IpcResult<AuthlibInjectorStatus>>
    repair(): Promise<IpcResult<AuthlibInjectorStatus>>
  }
  instances: {
    list(): Promise<IpcResult<InstanceSummary[]>>
    get(instanceId: string): Promise<IpcResult<InstanceSummary>>
    catalogGames(): Promise<IpcResult<GameVersionInfo[]>>
    catalogLoaders(minecraftVersion: string, loader: LoaderType): Promise<IpcResult<LoaderCatalog>>
    create(input: CreateInstanceInput): Promise<IpcResult<TaskSnapshot>>
    importLocal(): Promise<IpcResult<TaskSnapshot | null>>
    installFeatured(): Promise<IpcResult<TaskSnapshot>>
    delete(instanceId: string): Promise<IpcResult<void>>
    launch(instanceId: string): Promise<IpcResult<GameRunSummary>>
    scanJava(instanceId: string, selection?: LaunchSelection): Promise<IpcResult<JavaScanResult>>
    selectJava(instanceId: string, selection: LaunchSelection): Promise<IpcResult<InstanceSummary>>
    installJava(instanceId: string): Promise<IpcResult<TaskSnapshot>>
    listMods(instanceId: string): Promise<IpcResult<InstalledModInfo[]>>
    setModEnabled(
      instanceId: string,
      fileName: string,
      enabled: boolean
    ): Promise<IpcResult<InstanceSummary>>
    deleteMod(instanceId: string, fileName: string): Promise<IpcResult<InstanceSummary>>
    importMods(instanceId: string): Promise<IpcResult<ContentImportResult | null>>
    listResourcePacks(instanceId: string): Promise<IpcResult<ResourcePackInfo[]>>
    importResourcePacks(instanceId: string): Promise<IpcResult<ContentImportResult | null>>
    deleteResourcePack(instanceId: string, fileName: string): Promise<IpcResult<void>>
    listShaderPacks(instanceId: string): Promise<IpcResult<ShaderPackInfo[]>>
    importShaderPacks(instanceId: string): Promise<IpcResult<ShaderPackImportResult | null>>
    deleteShaderPack(instanceId: string, fileName: string): Promise<IpcResult<void>>
    openContentFolder(instanceId: string, kind: InstanceContentKind): Promise<IpcResult<void>>
    revealContentFile(
      instanceId: string,
      kind: InstanceContentKind,
      fileName: string
    ): Promise<IpcResult<void>>
  }
  tasks: {
    list(): Promise<IpcResult<TaskSnapshot[]>>
    get(taskId: string): Promise<IpcResult<TaskSnapshot>>
    cancel(taskId: string): Promise<IpcResult<TaskSnapshot>>
    retry(taskId: string): Promise<IpcResult<TaskSnapshot>>
    remove(taskId: string): Promise<IpcResult<void>>
    subscribe(listener: (task: TaskSnapshot) => void): () => void
  }
  game: {
    getRun(): Promise<IpcResult<GameRunSummary | null>>
    subscribe(listener: (run: GameRunSummary) => void): () => void
  }
  onboarding: {
    getStatus(): Promise<IpcResult<OnboardingStatus>>
    confirmManualStep(step: ManualOnboardingStep): Promise<IpcResult<OnboardingStatus>>
  }
  updates: {
    check(): Promise<IpcResult<UpdateCheckResult>>
    download(): Promise<IpcResult<UpdateDownloadResult>>
    openDownload(): Promise<IpcResult<void>>
  }
  roots: {
    list(): Promise<IpcResult<RootSummary[]>>
    chooseAndRegister(): Promise<IpcResult<RootSummary | null>>
    scanImport(rootId: string): Promise<IpcResult<RootScanResult>>
    planImport(rootId: string, relativePaths: string[]): Promise<IpcResult<RootImportPlan>>
    commitImport(planId: string): Promise<IpcResult<TaskSnapshot>>
    planMigration(rootId: string): Promise<IpcResult<RootMigrationPlan | null>>
    migrate(planId: string): Promise<IpcResult<TaskSnapshot>>
  }
  instanceOperations: {
    rename(instanceId: string, name: string): Promise<IpcResult<InstanceSummary>>
    updatePreferences(
      instanceId: string,
      patch: InstancePreferencesPatch
    ): Promise<IpcResult<InstanceSummary>>
    copyPreview(instanceId: string, input: InstanceCopyInput): Promise<IpcResult<InstanceCopyPreview>>
    copy(instanceId: string, input: InstanceCopyInput): Promise<IpcResult<TaskSnapshot>>
    backup(instanceId: string, input: InstanceBackupInput): Promise<IpcResult<TaskSnapshot>>
    listBackups(instanceId: string): Promise<IpcResult<InstanceBackupSummary[]>>
    restorePreview(instanceId: string, backupId: string): Promise<IpcResult<RestorePreview>>
    restore(
      instanceId: string,
      backupId: string,
      name?: string
    ): Promise<IpcResult<TaskSnapshot>>
  }
  instanceContent: {
    listWorlds(instanceId: string): Promise<IpcResult<WorldInfo[]>>
    backupWorld(instanceId: string, worldId: string): Promise<IpcResult<WorldBackupResult>>
    listWorldBackups(instanceId: string): Promise<IpcResult<WorldBackupEntry[]>>
    restoreWorld(instanceId: string, backupFileName: string): Promise<IpcResult<void>>
    deleteWorld(
      instanceId: string,
      worldId: string,
      createBackup: boolean
    ): Promise<IpcResult<WorldDeleteResult>>
    listScreenshots(instanceId: string): Promise<IpcResult<ScreenshotInfo[]>>
    readScreenshot(instanceId: string, fileName: string): Promise<IpcResult<ScreenshotPreview>>
    exportScreenshots(
      instanceId: string,
      fileNames: string[]
    ): Promise<IpcResult<ScreenshotExportResult | null>>
    listServers(instanceId: string): Promise<IpcResult<ServerEntry[]>>
    addServer(instanceId: string, input: ServerInput): Promise<IpcResult<ServerEntry[]>>
    updateServer(
      instanceId: string,
      index: number,
      input: ServerInput
    ): Promise<IpcResult<ServerEntry[]>>
    removeServer(instanceId: string, index: number): Promise<IpcResult<ServerEntry[]>>
    pingServer(instanceId: string, index: number): Promise<IpcResult<ServerPingResult>>
  }
  resources: {
    capabilities(): Promise<IpcResult<ProviderCapabilities[]>>
    search(query: ResourceSearchQuery): Promise<IpcResult<ResourceSearchResult>>
    getProject(
      provider: ResourceProviderId,
      projectId: string,
      kind: ResourceKind
    ): Promise<IpcResult<ResourceProjectDetail>>
    listVersions(
      provider: ResourceProviderId,
      projectId: string,
      kind: ResourceKind,
      gameVersion?: string,
      loader?: string
    ): Promise<IpcResult<ResourceVersionSummary[]>>
    planInstall(request: InstallPlanRequest): Promise<IpcResult<InstallPlan>>
    commitInstall(request: InstallCommitRequest): Promise<IpcResult<TaskSnapshot>>
    checkUpdates(instanceId: string): Promise<IpcResult<ResourceUpdateCheck>>
    installModpack(input: ModpackInstallInput): Promise<IpcResult<TaskSnapshot>>
    prepareModpack(input: ModpackInstallInput): Promise<IpcResult<ModpackPreparation>>
    provideModpackFiles(preparationId: string): Promise<IpcResult<ModpackPreparation | null>>
  }
  accounts: {
    listProviders(): Promise<IpcResult<AuthProviderStatus[]>>
    listIssuers(): Promise<IpcResult<IssuerSummary[]>>
    addIssuer(url: string): Promise<IpcResult<IssuerSummary>>
    removeIssuer(issuerId: string): Promise<IpcResult<IssuerSummary[]>>
    list(): Promise<IpcResult<AccountSummary[]>>
    select(accountKey: string): Promise<IpcResult<AccountSummary[]>>
    remove(accountKey: string): Promise<IpcResult<AccountSummary[]>>
    beginDeviceLogin(): Promise<IpcResult<DeviceCodeChallenge>>
    pollDeviceLogin(operationId: string): Promise<IpcResult<LoginPollResult>>
    cancelLogin(operationId: string): Promise<IpcResult<void>>
  }
  diagnostics: {
    export(): Promise<IpcResult<DiagnosticsExportResult | null>>
    analyze(instanceId?: string): Promise<IpcResult<DiagnosticReport>>
    planRepair(instanceId: string): Promise<IpcResult<RepairPlan>>
    applyRepair(planId: string): Promise<IpcResult<TaskSnapshot>>
  }
  storage: {
    usage(): Promise<IpcResult<StorageUsage>>
    planCleanup(): Promise<IpcResult<CleanupPlan>>
    cleanup(planId: string): Promise<IpcResult<CleanupResult>>
  }
  network: {
    setProxy(input: SetProxyInput): Promise<IpcResult<Settings>>
  }
  environment: {
    getStatus(): Promise<IpcResult<EnvironmentInfo>>
  }
}

export interface SetProxyInput {
  mode: 'none' | 'http'
  host?: string
  port?: number
  username?: string
  password?: string
}

export const TASK_ID_PATTERN = /^[0-9a-f-]{36}$/i
export const INSTANCE_ID_PATTERN = /^[0-9a-f-]{36}$/i
export const PROFILE_ID_PATTERN = /^[0-9a-f-]{32,36}$/i
export const ACCOUNT_KEY_PATTERN = /^(?:[0-9a-f-]{32,36}|token-[0-9a-f-]{8})$/i
export const LINK_ID_PATTERN = /^[a-zA-Z]{3,20}$/
