import type { BusinessError } from './errors'
import type { InstanceSummary } from './dto'

/* ------------------------------------------------------------------ */
/* Roots                                                               */
/* ------------------------------------------------------------------ */

export interface RootRegistration {
  id: string
  name: string
  path: string
  kind: 'default' | 'user'
  createdAt: string
}

export interface RootScanEntry {
  relativePath: string
  name: string
  minecraftVersion: string
  loaderType: string
  loaderVersion: string
  supported: boolean
  reason?: string
  sizeBytes?: number
  modCount: number
}

export interface RootScanResult {
  rootId: string
  entries: RootScanEntry[]
  truncated: boolean
}

export interface RootImportRequest {
  rootId: string
  relativePaths: string[]
}

export interface RootImportPlanEntry {
  relativePath: string
  name: string
  supported: boolean
  reason?: string
  fileCount: number
  sizeBytes: number
  skipped: string[]
}

export interface RootImportPlan {
  planId: string
  rootId: string
  entries: RootImportPlanEntry[]
  totalBytes: number
  createdAt: string
  expiresAt: string
}

export interface RootMigrationPlan {
  planId: string
  rootId: string
  targetPath: string
  requiredBytes: number
  availableBytes: number
  sufficient: boolean
  createdAt: string
  expiresAt: string
}

export interface RootMigrationResult {
  rootId: string
  path: string
  bytes: number
  files: number
}

/* ------------------------------------------------------------------ */
/* Instance operations                                                 */
/* ------------------------------------------------------------------ */

export interface InstancePreferencesPatch {
  memory?: { minMb: number; maxMb: number } | null
  window?: { width: number; height: number; fullscreen?: boolean } | null
  accountRef?: string | null
}

export interface InstanceCopyInput {
  name?: string
  includeSaves: boolean
  includeScreenshots: boolean
}

export interface InstanceCopyPreview {
  sourceId: string
  name: string
  fileCount: number
  totalBytes: number
  includesSaves: boolean
  includesScreenshots: boolean
  excluded: string[]
}

export interface InstanceBackupInput {
  includeSaves: boolean
  includeScreenshots: boolean
}

export interface InstanceBackupSummary {
  id: string
  fileName: string
  sizeBytes: number
  createdAt: string
  includeSaves: boolean
  includeScreenshots: boolean
}

export interface InstanceRestoreInput {
  backupId: string
  name?: string
}

export interface RestorePreview {
  backupId: string
  name: string
  minecraftVersion: string
  loaderType: string
  loaderVersion: string
  fileCount: number
  totalBytes: number
  includeSaves: boolean
  includeScreenshots: boolean
}

/* ------------------------------------------------------------------ */
/* Instance content                                                    */
/* ------------------------------------------------------------------ */

export interface WorldInfo {
  id: string
  name: string
  sizeBytes: number
  lastModifiedAt: string
  gameVersion?: string
  corrupted?: boolean
}

export interface WorldBackupResult {
  fileName: string
  sizeBytes: number
  sha256: string
}

export interface WorldBackupEntry {
  fileName: string
  sizeBytes: number
  createdAt: string
}

export interface WorldDeleteResult {
  worldId: string
  backupFileName?: string
}

export interface ScreenshotInfo {
  fileName: string
  sizeBytes: number
  takenAt: string
}

export interface ScreenshotPreview {
  fileName: string
  dataUrl: string
  sizeBytes: number
  width?: number
  height?: number
}

export interface ScreenshotExportResult {
  exported: string[]
  targetDirectory?: string
}

export interface ServerEntry {
  index: number
  name: string
  ip: string
  iconDataUrl?: string
}

export interface ServerInput {
  name: string
  ip: string
}

export type ServerPingState = 'online' | 'offline' | 'unknown'

export interface ServerPingResult {
  index: number
  ip: string
  state: ServerPingState
  playersOnline?: number
  playersMax?: number
  versionName?: string
  latencyMs?: number
  error?: BusinessError
}

/* ------------------------------------------------------------------ */
/* Resource providers                                                  */
/* ------------------------------------------------------------------ */

export type ResourceProviderId = 'modrinth' | 'curseforge'
export type ResourceKind = 'mod' | 'resourcepack' | 'shaderpack' | 'modpack'

export const RESOURCE_PROVIDER_IDS: readonly ResourceProviderId[] = ['modrinth', 'curseforge']
export const RESOURCE_KINDS: readonly ResourceKind[] = [
  'mod',
  'resourcepack',
  'shaderpack',
  'modpack'
]

export interface ProviderCapabilities {
  provider: ResourceProviderId
  label: string
  available: boolean
  reason?: BusinessError
  kinds: ResourceKind[]
  search: boolean
  filters: {
    gameVersions: boolean
    loaders: boolean
    categories: boolean
  }
}

export type ResourceSort = 'relevance' | 'downloads' | 'updated' | 'newest'

export interface ResourceSearchQuery {
  provider: ResourceProviderId
  kind: ResourceKind
  query: string
  gameVersion?: string
  loader?: string
  category?: string
  sort: ResourceSort
  offset: number
  limit: number
}

export interface ResourceProjectSummary {
  provider: ResourceProviderId
  projectId: string
  slug?: string
  name: string
  description: string
  author?: string
  iconUrl?: string
  downloads?: number
  categories: string[]
  kind: ResourceKind
  updatedAt?: string
}

export interface ResourceSearchResult {
  provider: ResourceProviderId
  kind: ResourceKind
  total: number
  offset: number
  limit: number
  items: ResourceProjectSummary[]
  fetchedAt: string
  fromCache: boolean
  offline: boolean
}

export type ResourceDependencyKind = 'required' | 'optional' | 'incompatible' | 'embedded'

export interface ResourceDependency {
  kind: ResourceDependencyKind
  projectId?: string
  versionId?: string
  name?: string
}

export type ResourceFileHash = {
  sha1?: string
  sha256?: string
  sha512?: string
}

export interface ResourceVersionFile {
  fileId: string
  fileName: string
  sizeBytes: number
  hashes: ResourceFileHash
  url?: string
  /** Provider forbids third-party downloads; user must supply the file locally. */
  restricted: boolean
}

export interface ResourceVersionSummary {
  provider: ResourceProviderId
  projectId: string
  versionId: string
  name: string
  versionNumber: string
  gameVersions: string[]
  loaders: string[]
  downloadCount?: number
  publishedAt?: string
  dependencies: ResourceDependency[]
  files: ResourceVersionFile[]
  changelog?: string
}

export interface ResourceProjectDetail extends ResourceProjectSummary {
  body: string
  license?: string
  sourceUrl?: string
  versions: ResourceVersionSummary[]
}

export interface InstallPlanFile {
  relativePath: string
  fileName: string
  downloadUrl?: string
  expected: ResourceFileHash & { size?: number }
  restricted: boolean
  projectId?: string
  versionId?: string
}

export interface InstallPlanWarning {
  kind: 'optional-dependency' | 'conflict' | 'restricted' | 'unresolved' | 'replaces-file'
  message: string
  fileName?: string
  projectId?: string
}

export interface InstallPlan {
  planId: string
  instanceId: string
  instanceRevision: number
  provider: ResourceProviderId
  kind: ResourceKind
  projectId: string
  versionId: string
  projectName: string
  versionName: string
  files: InstallPlanFile[]
  totalBytes: number
  warnings: InstallPlanWarning[]
  blocked: boolean
  createdAt: string
  expiresAt: string
}

export interface InstallPlanRequest {
  instanceId: string
  provider: ResourceProviderId
  kind: ResourceKind
  projectId: string
  versionId: string
}

export interface InstallCommitRequest {
  planId: string
}

export interface ResourceUpdateEntry {
  instanceId: string
  relativePath: string
  provider: ResourceProviderId
  projectId: string
  currentVersionId: string
  latestVersionId: string
  latestVersionNumber: string
  fileName: string
  modifiedLocally: boolean
  compatible: boolean
}

export interface ResourceUpdateCheck {
  instanceId: string
  checkedAt: string
  entries: ResourceUpdateEntry[]
  skipped: number
}

export interface ModpackInstallInput {
  provider: ResourceProviderId
  projectId: string
  versionId: string
  /** Preparation returned by `prepareModpack`; required for provider files. */
  preparationId?: string
}

export type ModpackInstallMode = 'modrinth-mrpack' | 'curseforge-manifest'

export interface MissingModpackFile {
  fileId: string
  fileName?: string
  sizeBytes?: number
  sha1?: string
  downloadUrl?: string
}

export interface ModpackPreparation {
  preparationId: string
  provider: ResourceProviderId
  projectId: string
  versionId: string
  mode: ModpackInstallMode
  name: string
  minecraftVersion: string
  loader: {
    type: string
    version: string
  }
  files: number
  totalBytes: number
  missing: MissingModpackFile[]
  supplied: string[]
  createdAt: string
  expiresAt: string
}

/* ------------------------------------------------------------------ */
/* Accounts                                                            */
/* ------------------------------------------------------------------ */

export type AuthProviderId = 'yggdrasil' | 'microsoft'

export interface AuthProviderStatus {
  id: AuthProviderId
  label: string
  available: boolean
  reason?: BusinessError
}

export interface IssuerSummary {
  id: string
  name: string
  url: string
  builtin: boolean
  accountCount: number
  lastCheckedAt?: string
}

export interface AccountSummary {
  key: string
  providerId: AuthProviderId
  issuerId?: string
  displayName: string
  profiles: Array<{ id: string; name: string }>
  selectedProfileId?: string
  valid: boolean
  storage: 'secure' | 'memory'
  active: boolean
}

export interface DeviceCodeChallenge {
  operationId: string
  userCode: string
  verificationUri: string
  expiresAt: string
  intervalMs: number
  message: string
}

export interface LoginPollResult {
  status: 'pending' | 'completed' | 'failed' | 'cancelled' | 'expired'
  account?: AccountSummary
  error?: BusinessError
}

/* ------------------------------------------------------------------ */
/* Diagnostics                                                         */
/* ------------------------------------------------------------------ */

export type DiagnosticConfidence = 'low' | 'medium' | 'high'

export type DiagnosticCategory =
  | 'java'
  | 'memory'
  | 'graphics'
  | 'mods'
  | 'integrity'
  | 'auth'
  | 'network'
  | 'storage'
  | 'unknown'

export type DiagnosticActionId =
  | 'install-java'
  | 'choose-java'
  | 'relogin'
  | 'retry-download'
  | 'open-settings'
  | 'verify-files'
  | 'disable-mod'
  | 'open-logs'
  | 'export-report'

export interface DiagnosticActionRef {
  actionId: DiagnosticActionId
  label: string
  destructive?: boolean
}

export interface DiagnosticEvidence {
  line: number
  text: string
}

export interface DiagnosticFinding {
  ruleId: string
  version: number
  category: DiagnosticCategory
  confidence: DiagnosticConfidence
  title: string
  description: string
  evidence: DiagnosticEvidence[]
  actions: DiagnosticActionRef[]
}

export interface DiagnosticReport {
  instanceId?: string
  instanceRevision?: number
  runId?: string
  analyzedAt: string
  findings: DiagnosticFinding[]
  logSource: 'launcher' | 'game' | 'crash-report' | 'runtime' | 'none'
  truncated: boolean
  unknown: boolean
  readBytes: number
  readLines: number
}

export interface RepairAction {
  actionId: 'install-java' | 'choose-java' | 'relogin' | 'retry-download' | 'verify-files'
  description: string
  files: string[]
  requiresBackup: boolean
}

export interface RepairPlan {
  planId: string
  instanceId: string
  revision: number
  runId?: string
  actions: RepairAction[]
  createdAt: string
  expiresAt: string
}

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

export type StorageCategoryId =
  | 'instances'
  | 'backups'
  | 'downloads'
  | 'java'
  | 'logs'
  | 'temp'

export interface StorageUsageCategory {
  id: StorageCategoryId
  label: string
  bytes: number
  reclaimableBytes: number
}

export interface StorageUsage {
  categories: StorageUsageCategory[]
  totalBytes: number
  reclaimableBytes: number
  scannedAt: string
  truncated: boolean
}

export interface CleanupCandidate {
  id: string
  category: StorageCategoryId
  relativePath: string
  sizeBytes: number
  reason: string
}

export interface CleanupPlan {
  planId: string
  candidates: CleanupCandidate[]
  totalBytes: number
  createdAt: string
  expiresAt: string
}

export interface CleanupResult {
  removed: number
  skipped: number
  bytes: number
}

/* ------------------------------------------------------------------ */
/* Configuration                                                       */
/* ------------------------------------------------------------------ */

export interface IntegrationStatus {
  curseforge: 'configured' | 'missing' | 'invalid'
  microsoft: 'configured' | 'missing' | 'invalid'
}

export interface EnvironmentInfo {
  integrations: IntegrationStatus
  envSource: 'process' | 'external-file' | 'dev-file' | 'none'
}

export type ExportWorldsResult = { archived: string[] }

export type InstanceActionState =
  | { state: 'idle' }
  | { state: 'running'; taskId: string }
  | { state: 'done'; value: unknown }

/** Convenience alias used by renderer panels. */
export type InstanceWithRoot = InstanceSummary
