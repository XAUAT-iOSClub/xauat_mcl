import type { BusinessError } from './errors'

export type DownloadStrategy = 'official' | 'mirror' | 'auto'
export type JavaSelectionMode = 'auto' | 'manual' | 'managed'
export type LoaderType = 'fabric' | 'forge' | 'neoforge' | 'quilt' | 'liteloader'

export const LOADER_TYPES: readonly LoaderType[] = [
  'fabric',
  'forge',
  'neoforge',
  'quilt',
  'liteloader'
]

export const LOADER_LABELS: Record<LoaderType, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  liteloader: 'LiteLoader'
}

export interface DownloadProxySettings {
  mode: 'none' | 'http'
  host?: string
  port?: number
  /** Opaque reference to credentials held by the main process; never a secret itself. */
  proxyRef?: string
}

export interface Settings {
  schemaVersion: 2
  download: {
    strategy: DownloadStrategy
    concurrency: number
    /** 0 means unlimited; unit KiB/s across all tasks. */
    bandwidthKiB: number
    timeoutMs: number
    retry: number
    proxy: DownloadProxySettings
  }
  storage: {
    autoCleanup: boolean
    retentionDays: number
  }
  java: {
    mode: JavaSelectionMode
    path?: string
    runtimeId?: string
  }
  memory: {
    minMb: number
    maxMb: number
  }
  lastInstanceId?: string
  manualSteps: {
    registrationConfirmed: boolean
  }
}

export interface SettingsPatch {
  download?: {
    strategy?: DownloadStrategy
    concurrency?: number
    bandwidthKiB?: number
    timeoutMs?: number
    retry?: number
    proxy?: Partial<DownloadProxySettings>
  }
  storage?: {
    autoCleanup?: boolean
    retentionDays?: number
  }
  java?: {
    mode?: JavaSelectionMode
    path?: string
    runtimeId?: string
  }
  memory?: {
    minMb?: number
    maxMb?: number
  }
  lastInstanceId?: string | null
  manualSteps?: {
    registrationConfirmed?: boolean
  }
}

export interface AppInfo {
  name: string
  version: string
  appId: string
  platform: string
  arch: string
  electron: string
  node: string
  packaged: boolean
  dataRoot: string
}

export interface JavaCandidate {
  path: string
  version: string
  major: number
  arch: string
  vendor?: string
  source: 'manual' | 'java-home' | 'path' | 'common' | 'managed'
  managedRuntimeId?: string
  compatible: boolean
  issue?: string
}

export interface JavaScanResult {
  candidates: JavaCandidate[]
  selected?: JavaCandidate
  requiredMajor: number
  systemArch: string
}

export interface ManagedJavaRuntime {
  id: string
  path: string
  version: string
  major: number
  arch: string
}

export interface PlayerProfile {
  id: string
  name: string
}

export interface ProfileTextures {
  profileId: string
  model: 'classic' | 'slim'
  skinDataUrl?: string
  capeDataUrl?: string
  fetchedAt: string
  fromCache: boolean
}

/** 已登录但当前未激活的账号（不含任何令牌）。 */
export interface SavedAccountSummary {
  key: string
  name: string
  profileCount: number
}

export interface SessionSummary {
  accountId?: string
  accountName?: string
  profiles: PlayerProfile[]
  selectedProfileId?: string
  valid: boolean
  persistence: 'secure' | 'memory' | 'none'
  /** 仅在存在其他已保存账号时出现。 */
  savedAccounts?: SavedAccountSummary[]
}

export type PackSource =
  | { kind: 'local'; fileName: string; sha256: string }
  | { kind: 'featured'; packVersion: string; sha256: string }
  | {
      kind: 'resource'
      provider: 'modrinth' | 'curseforge'
      projectId: string
      versionId: string
      sha256: string
    }

export type InstanceSource = PackSource | { kind: 'manual' }

export interface InstanceLoader {
  type: LoaderType
  version: string
  /** Actual version directory installed by the loader adapter. */
  versionId: string
}

export interface InstanceWindowPreference {
  width: number
  height: number
  fullscreen?: boolean
}

export interface InstancePreferences {
  memory?: {
    minMb: number
    maxMb: number
  }
  window?: InstanceWindowPreference
  /** Opaque account key (provider scoped); resolved before launch. */
  accountRef?: string
}

export interface InstanceRecord {
  schemaVersion: 3
  id: string
  name: string
  directory: string
  /** Stable id of the registered game root that owns this instance directory. */
  rootId: string
  minecraftVersion: string
  loader: InstanceLoader
  java: {
    mode: JavaSelectionMode
    path?: string
    runtimeId?: string
  }
  preferences?: InstancePreferences
  /** Monotonic revision for plan validation; incremented on every record write. */
  revision: number
  /**
   * Java major resolved from game/loader metadata or the verified version rules.
   * Absent for legacy records whose metadata did not establish it; launch must
   * then resolve it explicitly instead of guessing.
   */
  runtimeJavaMajor?: number
  /** Java major required to run the loader installer/processors, when applicable. */
  installerJavaMajor?: number
  source: InstanceSource
  installedAt: string
  installTaskId: string
  modCount: number
}

export interface InstanceSummary extends InstanceRecord {
  playable: boolean
  rootState: RootState
  issue?: BusinessError
}

export type RootKind = 'default' | 'user'
export type RootState = 'ready' | 'offline'

export interface RootSummary {
  id: string
  name: string
  path: string
  kind: RootKind
  state: RootState
  instanceCount: number
  createdAt: string
}

export type InstalledModLoaderKind =
  'fabric' | 'quilt' | 'forge' | 'neoforge' | 'liteloader' | 'unknown'

export interface InstalledModInfo {
  fileName: string
  enabled: boolean
  name: string
  modId?: string
  version?: string
  description?: string
  loaderKind: InstalledModLoaderKind
  iconDataUrl?: string
}

export interface ResourcePackInfo {
  fileName: string
  name: string
  description?: string
  packFormat?: number
  iconDataUrl?: string
}

export interface ShaderPackInfo {
  fileName: string
  name: string
}

export type InstanceContentKind = 'mods' | 'resourcepacks' | 'shaderpacks'

export type ContentSkipReason = 'exists' | 'duplicate' | 'unsupported' | 'invalid'

export interface ContentSkip {
  fileName: string
  reason: ContentSkipReason
}

export interface ContentImportResult {
  imported: string[]
  skipped: ContentSkip[]
}

export type ContentImportWarningReason = 'compute-shader-unsupported'

/** 已成功导入、但当前平台无法使用的文件。 */
export interface ContentImportWarning {
  fileName: string
  reason: ContentImportWarningReason
}

export interface ShaderPackImportResult extends ContentImportResult {
  /** macOS 的 OpenGL 4.1 缺少 Iris 光影包使用的计算着色器支持，仅提示不阻止导入。 */
  warnings: ContentImportWarning[]
}

export interface GameVersionInfo {
  id: string
  type: string
}

export interface LoaderVersionInfo {
  version: string
  gameVersion?: string
  stable?: boolean
}

export interface LoaderCatalog {
  game: GameVersionInfo
  loader: LoaderType
  versions: LoaderVersionInfo[]
}

export interface CreateInstanceInput {
  name?: string
  minecraftVersion: string
  loader: LoaderType
  loaderVersion: string
  java: {
    mode: JavaSelectionMode
    path?: string
    runtimeId?: string
  }
}

export type InjectorState = 'not-configured' | 'missing' | 'ready' | 'error'

export interface AuthlibInjectorStatus {
  state: InjectorState
  configuredVersion?: string
  installedVersion?: string
  installedSha256?: string
  source?: 'official' | 'mirror' | 'cache'
  updateAvailable?: {
    version: string
    buildNumber?: number
    url: string
    sha256: string
  }
  /** Remote metadata contradicts the pinned artifact; it is ignored for activation. */
  metadataIssue?: BusinessError
  error?: BusinessError
}

export type TaskType =
  | 'install-local'
  | 'install-featured'
  | 'create-instance'
  | 'java-install'
  | 'instance-copy'
  | 'instance-import'
  | 'instance-backup'
  | 'instance-restore'
  | 'instance-migrate'
  | 'resource-install'
  | 'resource-update'
  | 'modpack-import'
  | 'diagnostics-repair'

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export type TaskStage =
  | 'queued'
  | 'resolving'
  | 'downloading'
  | 'verifying'
  | 'installing'
  | 'committing'
  | 'done'
  | 'needs-action'
  | 'recovering'

export interface TaskTarget {
  instanceName: string
  instanceId?: string
  packSha256?: string
  packVersion?: string
  runtimeId?: string
  resourceName?: string
  provider?: string
  projectId?: string
  versionId?: string
}

export interface TaskProgress {
  completedBytes: number
  totalBytes?: number
  completedFiles: number
  totalFiles?: number
  percent?: number
  bytesPerSecond?: number
}

export interface TaskSnapshot {
  id: string
  type: TaskType
  target: TaskTarget
  status: TaskStatus
  stage: TaskStage
  progress: TaskProgress
  source?: 'official' | 'mirror' | 'cache'
  error?: BusinessError
  retryOf?: string
  result?: {
    instanceId?: string
    runtimeId?: string
  }
  revision: number
  createdAt: string
  updatedAt: string
}

export type GameRunState = 'starting' | 'running' | 'exited' | 'failed'

export interface GameRunSummary {
  runId: string
  instanceId: string
  state: GameRunState
  startedAt: string
  exitedAt?: string
  exitCode?: number
  signal?: string
  error?: BusinessError
  lastOutput?: string[]
}

export interface OnboardingStepStatus {
  id: 'java' | 'registration' | 'login' | 'instance'
  label: string
  status: 'complete' | 'pending' | 'manual-confirm'
  action?:
    | 'install-java'
    | 'choose-java'
    | 'open-skin-site'
    | 'login'
    | 'import-local'
    | 'install-featured'
}

export interface OnboardingStatus {
  steps: OnboardingStepStatus[]
  completed: number
  total: number
}

export type ManualOnboardingStep = 'registration'

export type UpdateStatus = 'disabled' | 'unavailable' | 'up-to-date' | 'available'

export interface UpdateArtifact {
  version: string
  notes?: string
  platform: string
  arch: string
  format: 'nsis' | 'dmg' | 'zip' | 'appimage' | 'exe' | 'unknown'
  sizeBytes?: number
  sha256: string
  url: string
}

export interface UpdateCheckResult {
  status: UpdateStatus
  currentVersion: string
  reason?: string
  artifact?: UpdateArtifact
}

export type FixedLinkId = 'website' | 'skinSite' | 'qqGroup' | 'feedback'
