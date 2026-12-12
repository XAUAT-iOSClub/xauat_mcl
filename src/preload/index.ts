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
    export: () => invoke(IPC.diagnosticsExport),
    analyze: (instanceId) => invoke(IPC.diagnosticsAnalyze, instanceId),
    planRepair: (instanceId) => invoke(IPC.diagnosticsPlanRepair, instanceId),
    applyRepair: (planId) => invoke(IPC.diagnosticsApplyRepair, planId)
  },
  roots: {
    list: () => invoke(IPC.rootsList),
    chooseAndRegister: () => invoke(IPC.rootsChooseAndRegister),
    scanImport: (rootId) => invoke(IPC.rootsScanImport, rootId),
    planImport: (rootId, relativePaths) =>
      invoke(IPC.rootsPlanImport, rootId, relativePaths),
    commitImport: (planId) => invoke(IPC.rootsCommitImport, planId),
    planMigration: (rootId) => invoke(IPC.rootsPlanMigration, rootId),
    migrate: (planId) => invoke(IPC.rootsMigrate, planId)
  },
  instanceOperations: {
    rename: (instanceId, name) => invoke(IPC.instancesRename, instanceId, name),
    updatePreferences: (instanceId, patch) =>
      invoke(IPC.instancesUpdatePreferences, instanceId, patch),
    copyPreview: (instanceId, input) =>
      invoke(IPC.instancesCopyPreview, instanceId, input),
    copy: (instanceId, input) => invoke(IPC.instancesCopy, instanceId, input),
    backup: (instanceId, input) => invoke(IPC.instancesBackup, instanceId, input),
    listBackups: (instanceId) => invoke(IPC.instancesListBackups, instanceId),
    restorePreview: (instanceId, backupId) =>
      invoke(IPC.instancesRestorePreview, instanceId, backupId),
    restore: (instanceId, backupId, name) =>
      invoke(IPC.instancesRestore, instanceId, backupId, name)
  },
  instanceContent: {
    listWorlds: (instanceId) => invoke(IPC.contentListWorlds, instanceId),
    backupWorld: (instanceId, worldId) =>
      invoke(IPC.contentBackupWorld, instanceId, worldId),
    listWorldBackups: (instanceId) => invoke(IPC.contentListWorldBackups, instanceId),
    restoreWorld: (instanceId, backupFileName) =>
      invoke(IPC.contentRestoreWorld, instanceId, backupFileName),
    deleteWorld: (instanceId, worldId, createBackup) =>
      invoke(IPC.contentDeleteWorld, instanceId, worldId, createBackup),
    listScreenshots: (instanceId) => invoke(IPC.contentListScreenshots, instanceId),
    readScreenshot: (instanceId, fileName) =>
      invoke(IPC.contentReadScreenshot, instanceId, fileName),
    exportScreenshots: (instanceId, fileNames) =>
      invoke(IPC.contentExportScreenshots, instanceId, fileNames),
    listServers: (instanceId) => invoke(IPC.contentListServers, instanceId),
    addServer: (instanceId, input) => invoke(IPC.contentAddServer, instanceId, input),
    updateServer: (instanceId, index, input) =>
      invoke(IPC.contentUpdateServer, instanceId, index, input),
    removeServer: (instanceId, index) =>
      invoke(IPC.contentRemoveServer, instanceId, index),
    pingServer: (instanceId, index) =>
      invoke(IPC.contentPingServer, instanceId, index)
  },
  resources: {
    capabilities: () => invoke(IPC.resourcesCapabilities),
    search: (query) => invoke(IPC.resourcesSearch, query),
    getProject: (provider, projectId, kind) =>
      invoke(IPC.resourcesGetProject, provider, projectId, kind),
    listVersions: (provider, projectId, kind, gameVersion, loader) =>
      invoke(IPC.resourcesListVersions, provider, projectId, kind, gameVersion, loader),
    planInstall: (request) => invoke(IPC.resourcesPlanInstall, request),
    commitInstall: (request) => invoke(IPC.resourcesCommitInstall, request),
    checkUpdates: (instanceId) => invoke(IPC.resourcesCheckUpdates, instanceId),
    installModpack: (input) => invoke(IPC.resourcesInstallModpack, input),
    prepareModpack: (input) => invoke(IPC.resourcesPrepareModpack, input),
    provideModpackFiles: (preparationId) =>
      invoke(IPC.resourcesProvideModpackFiles, preparationId)
  },
  accounts: {
    listProviders: () => invoke(IPC.accountsListProviders),
    listIssuers: () => invoke(IPC.accountsListIssuers),
    addIssuer: (url) => invoke(IPC.accountsAddIssuer, url),
    removeIssuer: (issuerId) => invoke(IPC.accountsRemoveIssuer, issuerId),
    list: () => invoke(IPC.accountsList),
    select: (accountKey) => invoke(IPC.accountsSelect, accountKey),
    remove: (accountKey) => invoke(IPC.accountsRemove, accountKey),
    beginDeviceLogin: () => invoke(IPC.accountsBeginDeviceLogin),
    pollDeviceLogin: (operationId) =>
      invoke(IPC.accountsPollDeviceLogin, operationId),
    cancelLogin: (operationId) => invoke(IPC.accountsCancelLogin, operationId)
  },
  storage: {
    usage: () => invoke(IPC.storageUsage),
    planCleanup: () => invoke(IPC.storagePlanCleanup),
    cleanup: (planId) => invoke(IPC.storageCleanup, planId)
  },
  network: {
    setProxy: (input) => invoke(IPC.networkSetProxy, input)
  },
  environment: {
    getStatus: () => invoke(IPC.environmentGetStatus)
  },
  updates: {
    check: () => invoke(IPC.updatesCheck),
    download: () => invoke(IPC.updatesDownload),
    openDownload: () => invoke(IPC.updatesOpenDownload)
  }
}

contextBridge.exposeInMainWorld('api', api)
