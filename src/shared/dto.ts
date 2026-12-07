import type { BusinessError } from './errors'

export type DownloadStrategy = 'official' | 'mirror' | 'auto'
export type JavaSelectionMode = 'auto' | 'manual' | 'managed'

export interface Settings {
  schemaVersion: 1
  download: {
    strategy: DownloadStrategy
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

export interface SessionSummary {
  accountId?: string
  accountName?: string
  profiles: PlayerProfile[]
  selectedProfileId?: string
  valid: boolean
  persistence: 'secure' | 'memory' | 'none'
}

export type PackSource =
  | { kind: 'local'; fileName: string; sha256: string }
  | { kind: 'featured'; packVersion: string; sha256: string }

export interface InstanceRecord {
  schemaVersion: 1
  id: string
  name: string
  directory: string
  minecraftVersion: string
  loader: {
    type: 'fabric'
    version: string
  }
  java: {
    mode: JavaSelectionMode
    path?: string
    runtimeId?: string
  }
  source: PackSource
  installedAt: string
  installTaskId: string
  modCount: number
}

export interface InstanceSummary extends InstanceRecord {
  playable: boolean
  issue?: BusinessError
}

export type TaskType = 'install-local' | 'install-featured' | 'java-install'
export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
export type TaskStage =
  'queued' | 'resolving' | 'downloading' | 'verifying' | 'installing' | 'committing' | 'done'

export interface TaskTarget {
  instanceName: string
  packSha256?: string
  packVersion?: string
  runtimeId?: string
}

export interface TaskProgress {
  completedBytes: number
  totalBytes?: number
  completedFiles: number
  totalFiles?: number
  percent?: number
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
