import type {
  AppInfo,
  AuthlibInjectorStatus,
  InstanceSummary,
  OnboardingStatus,
  SessionSummary,
  Settings
} from '../../../shared/dto'
import type { IpcResult } from '../../../shared/ipc'
import { useIpcQuery, type IpcQuery } from './useIpcQuery'

const loadAppInfo = (): Promise<IpcResult<AppInfo>> => window.api.app.getInfo()
const loadSettings = (): Promise<IpcResult<Settings>> => window.api.settings.get()
const loadSession = (): Promise<IpcResult<SessionSummary>> => window.api.auth.getSession()
const loadInstances = (): Promise<IpcResult<InstanceSummary[]>> => window.api.instances.list()
const loadOnboarding = (): Promise<IpcResult<OnboardingStatus>> => window.api.onboarding.getStatus()
const loadAuthlibInjector = (): Promise<IpcResult<AuthlibInjectorStatus>> =>
  window.api.authlibInjector.getStatus()

let pendingRestore: Promise<IpcResult<SessionSummary>> | null = null

export function restoreSessionOnce(): Promise<IpcResult<SessionSummary>> {
  if (!pendingRestore) {
    const restore = window.api.auth.restore().finally(() => {
      if (pendingRestore === restore) pendingRestore = null
    })
    pendingRestore = restore
  }
  return pendingRestore
}

export function useAppInfo(): IpcQuery<AppInfo> {
  return useIpcQuery(loadAppInfo)
}

export function useSettings(): IpcQuery<Settings> {
  return useIpcQuery(loadSettings)
}

export function useSession(): IpcQuery<SessionSummary> {
  return useIpcQuery(loadSession)
}

export function useInstances(): IpcQuery<InstanceSummary[]> {
  return useIpcQuery(loadInstances)
}

export function useOnboarding(): IpcQuery<OnboardingStatus> {
  return useIpcQuery(loadOnboarding)
}

export function useAuthlibInjector(): IpcQuery<AuthlibInjectorStatus> {
  return useIpcQuery(loadAuthlibInjector)
}
