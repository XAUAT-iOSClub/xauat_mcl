import { contextBridge, ipcRenderer } from 'electron'
import { IPC, IPC_EVENTS, type IpcResult, type LauncherApi } from '../shared/ipc'

function invoke<T>(channel: string, ...args: unknown[]): Promise<IpcResult<T>> {
  return ipcRenderer.invoke(channel, ...args) as Promise<IpcResult<T>>
}

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T): void => listener(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const api: LauncherApi = {
  app: {
    getInfo: () => invoke(IPC.appGetInfo),
    openLink: (linkId) => invoke(IPC.appOpenLink, linkId)
  },
  settings: {
    get: () => invoke(IPC.settingsGet),
    update: (patch) => invoke(IPC.settingsUpdate, patch)
  },
  java: {
    scan: () => invoke(IPC.javaScan),
    select: (selection) => invoke(IPC.javaSelect, selection),
    install: () => invoke(IPC.javaInstall)
  },
  auth: {
    getSession: () => invoke(IPC.authGetSession),
    login: (input) => invoke(IPC.authLogin, input),
    selectProfile: (profileId) => invoke(IPC.authSelectProfile, profileId),
    restore: () => invoke(IPC.authRestore),
    logout: () => invoke(IPC.authLogout)
  },
  instances: {
    list: () => invoke(IPC.instancesList),
    get: (instanceId) => invoke(IPC.instancesGet, instanceId),
    importLocal: () => invoke(IPC.instancesImportLocal),
    installFeatured: () => invoke(IPC.instancesInstallFeatured),
    launch: (instanceId) => invoke(IPC.instancesLaunch, instanceId)
  },
  game: {
    getRun: () => invoke(IPC.gameGetRun),
    subscribe: (listener) => subscribe(IPC_EVENTS.gameUpdated, listener)
  },
  tasks: {
    list: () => invoke(IPC.tasksList),
    get: (taskId) => invoke(IPC.tasksGet, taskId),
    cancel: (taskId) => invoke(IPC.tasksCancel, taskId),
    retry: (taskId) => invoke(IPC.tasksRetry, taskId),
    subscribe: (listener) => subscribe(IPC_EVENTS.taskUpdated, listener)
  },
  onboarding: {
    getStatus: () => invoke(IPC.onboardingGetStatus),
    confirmManualStep: (step) => invoke(IPC.onboardingConfirmManualStep, step)
  },
  diagnostics: {
    export: () => invoke(IPC.diagnosticsExport)
  },
  updates: {
    check: () => invoke(IPC.updatesCheck),
    download: () => invoke(IPC.updatesDownload),
    openDownload: () => invoke(IPC.updatesOpenDownload)
  }
}

contextBridge.exposeInMainWorld('api', api)
