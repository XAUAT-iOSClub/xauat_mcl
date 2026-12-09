import type { BusinessError } from './errors'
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
  updatesOpenDownload: 'updates:open-download'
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
  diagnostics: {
    export(): Promise<IpcResult<DiagnosticsExportResult | null>>
  }
  updates: {
    check(): Promise<IpcResult<UpdateCheckResult>>
    download(): Promise<IpcResult<UpdateDownloadResult>>
    openDownload(): Promise<IpcResult<void>>
  }
}

export const TASK_ID_PATTERN = /^[0-9a-f-]{36}$/i
export const INSTANCE_ID_PATTERN = /^[0-9a-f-]{36}$/i
export const PROFILE_ID_PATTERN = /^[0-9a-f-]{32,36}$/i
export const ACCOUNT_KEY_PATTERN = /^(?:[0-9a-f-]{32,36}|token-[0-9a-f-]{8})$/i
export const LINK_ID_PATTERN = /^[a-zA-Z]{3,20}$/
