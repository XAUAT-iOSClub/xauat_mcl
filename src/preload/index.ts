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
    getProfileTextures: (profileId) => invoke(IPC.authGetProfileTextures, profileId),
    login: (input) => invoke(IPC.authLogin, input),
    selectProfile: (profileId) => invoke(IPC.authSelectProfile, profileId),
    restore: () => invoke(IPC.authRestore),
    logout: () => invoke(IPC.authLogout),
    switchAccount: (accountKey) => invoke(IPC.authSwitchAccount, accountKey),
    removeAccount: (accountKey) => invoke(IPC.authRemoveAccount, accountKey)
  },
  authlibInjector: {
    getStatus: () => invoke(IPC.authlibInjectorGetStatus),
    checkMetadata: () => invoke(IPC.authlibInjectorCheckMetadata),
    repair: () => invoke(IPC.authlibInjectorRepair)
  },
  instances: {
    list: () => invoke(IPC.instancesList),
    get: (instanceId) => invoke(IPC.instancesGet, instanceId),
    catalogGames: () => invoke(IPC.instancesCatalogGames),
    catalogLoaders: (minecraftVersion, loader) =>
      invoke(IPC.instancesCatalogLoaders, minecraftVersion, loader),
    create: (input) => invoke(IPC.instancesCreate, input),
    importLocal: () => invoke(IPC.instancesImportLocal),
    installFeatured: () => invoke(IPC.instancesInstallFeatured),
    delete: (instanceId) => invoke(IPC.instancesDelete, instanceId),
    launch: (instanceId) => invoke(IPC.instancesLaunch, instanceId),
    scanJava: (instanceId, selection) => invoke(IPC.instancesScanJava, instanceId, selection),
    selectJava: (instanceId, selection) => invoke(IPC.instancesSelectJava, instanceId, selection),
    installJava: (instanceId) => invoke(IPC.instancesInstallJava, instanceId),
    listMods: (instanceId) => invoke(IPC.instancesListMods, instanceId),
    setModEnabled: (instanceId, fileName, enabled) =>
      invoke(IPC.instancesSetModEnabled, instanceId, fileName, enabled),
    deleteMod: (instanceId, fileName) => invoke(IPC.instancesDeleteMod, instanceId, fileName),
    importMods: (instanceId) => invoke(IPC.instancesImportMods, instanceId),
    listResourcePacks: (instanceId) => invoke(IPC.instancesListResourcePacks, instanceId),
    importResourcePacks: (instanceId) => invoke(IPC.instancesImportResourcePacks, instanceId),
    deleteResourcePack: (instanceId, fileName) =>
      invoke(IPC.instancesDeleteResourcePack, instanceId, fileName),
    listShaderPacks: (instanceId) => invoke(IPC.instancesListShaderPacks, instanceId),
    importShaderPacks: (instanceId) => invoke(IPC.instancesImportShaderPacks, instanceId),
    deleteShaderPack: (instanceId, fileName) =>
      invoke(IPC.instancesDeleteShaderPack, instanceId, fileName),
    openContentFolder: (instanceId, kind) =>
      invoke(IPC.instancesOpenContentFolder, instanceId, kind),
    revealContentFile: (instanceId, kind, fileName) =>
      invoke(IPC.instancesRevealContentFile, instanceId, kind, fileName)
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
    remove: (taskId) => invoke(IPC.tasksRemove, taskId),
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
