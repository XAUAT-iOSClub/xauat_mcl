import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { FIXED_LINK_IDS } from '../../shared/config'
import {
  LOADER_TYPES,
  type CreateInstanceInput,
  type FixedLinkId,
  type InstanceContentKind,
  type LoaderType,
  type ManualOnboardingStep,
  type SettingsPatch
} from '../../shared/dto'
import { businessError, errorFromUnknown, type BusinessError } from '../../shared/errors'
import {
  hasControlChars,
  isAbsolutePath,
  isSafeJavaPathInput,
  isSafePathSegment
} from '../../shared/paths'
import {
  INSTANCE_ID_PATTERN,
  IPC,
  LINK_ID_PATTERN,
  ACCOUNT_KEY_PATTERN,
  PROFILE_ID_PATTERN,
  TASK_ID_PATTERN,
  type IpcResult,
  type LaunchSelection,
  type LoginInput
} from '../../shared/ipc'
import type { ApplicationService } from '../services/application'

const MAX_ID_LENGTH = 80
const MAX_PATH_LENGTH = 4096
const MAX_NAME_LENGTH = 120
const MAX_USERNAME_LENGTH = 64
const MAX_PASSWORD_LENGTH = 256
const MAX_PATCH_BYTES = 16 * 1024
const PATCH_KEYS = new Set(['download', 'java', 'memory', 'lastInstanceId', 'manualSteps'])
const DOWNLOAD_PATCH_KEYS = new Set(['strategy'])
const JAVA_PATCH_KEYS = new Set(['mode', 'path', 'runtimeId'])
const MEMORY_PATCH_KEYS = new Set(['minMb', 'maxMb'])
const MANUAL_STEP_PATCH_KEYS = new Set(['registrationConfirmed'])
const GAME_VERSION_PATTERN = /^[A-Za-z0-9._-]{1,40}$/
const LOADER_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,79}$/
const RUNTIME_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MOD_FILE_NAME_PATTERN = /\.(jar|litemod)(\.disabled)?$/i
const ZIP_FILE_NAME_PATTERN = /\.zip$/i
const CONTENT_FILE_NAME_MAX = 200
const CONTENT_KINDS = new Set<InstanceContentKind>(['mods', 'resourcepacks', 'shaderpacks'])
const SENSITIVE_CONTEXT_KEY =
  /(?:path|file|url|archive|directory|cwd|executable|lock|marker|pid|processgroup|token|secret|password|output)/i
const CREATE_INSTANCE_KEYS = new Set([
  'name',
  'minecraftVersion',
  'loader',
  'loaderVersion',
  'java'
])

export interface IpcRegistration {
  dispose(): void
}

interface IpcContext {
  service: ApplicationService
  getWindow(): BrowserWindow | null
}

function invalid(field: string): never {
  throw businessError('INVALID_INPUT', { context: { field } })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireString(value: unknown, field: string, maxLength = MAX_ID_LENGTH): string {
  if (typeof value !== 'string') invalid(field)
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) invalid(field)
  return trimmed
}

function requirePattern(value: unknown, pattern: RegExp, field: string): string {
  const text = requireString(value, field)
  if (!pattern.test(text)) invalid(field)
  return text
}

function requireUuid(value: unknown, field: string): string {
  return requirePattern(value, INSTANCE_ID_PATTERN, field)
}

function requireTaskId(value: unknown, field: string): string {
  return requirePattern(value, TASK_ID_PATTERN, field)
}

function requireLinkId(value: unknown): FixedLinkId {
  const text = requirePattern(value, LINK_ID_PATTERN, 'linkId')
  if (!FIXED_LINK_IDS.includes(text as FixedLinkId)) invalid('linkId')
  return text as FixedLinkId
}

function requireGameVersion(value: unknown): string {
  const text = requirePattern(value, GAME_VERSION_PATTERN, 'minecraftVersion')
  if (!isSafePathSegment(text)) invalid('minecraftVersion')
  return text
}

function requireRuntimeId(value: unknown, field: string): string {
  const text = requirePattern(value, RUNTIME_ID_PATTERN, field)
  if (!isSafePathSegment(text)) invalid(field)
  return text
}

function sanitizeErrorContext(
  context: BusinessError['context']
): BusinessError['context'] | undefined {
  if (!context) return undefined
  const safe: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(context)) {
    if (SENSITIVE_CONTEXT_KEY.test(key)) continue
    if (typeof value === 'string') {
      if (hasControlChars(value)) continue
      if (isAbsolutePath(value) || /^[A-Za-z]:[\\/]/.test(value)) continue
      if (value.includes('://')) continue
      safe[key] = value.slice(0, 200)
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      safe[key] = value
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined
}

function sanitizeIpcError(error: unknown): BusinessError {
  const { context: _context, ...mapped } = errorFromUnknown(error)
  const context = sanitizeErrorContext(_context)
  return { ...mapped, ...(context ? { context } : {}) }
}

function requireLoginInput(value: unknown): LoginInput {
  if (!isRecord(value)) invalid('input')
  const username = requireString(value.username, 'username', MAX_USERNAME_LENGTH)
  if (typeof value.password !== 'string') invalid('password')
  if (value.password.length === 0 || value.password.length > MAX_PASSWORD_LENGTH)
    invalid('password')
  return { username, password: value.password }
}

function requireJavaSelection(value: unknown): LaunchSelection {
  if (!isRecord(value)) invalid('selection')
  if (value.mode === 'auto') return { mode: 'auto' }
  if (value.mode === 'manual') {
    const path = requireString(value.path, 'java.path', MAX_PATH_LENGTH)
    if (!isSafeJavaPathInput(path)) invalid('java.path')
    return { mode: 'manual', path }
  }
  if (value.mode === 'managed') {
    return {
      mode: 'managed',
      runtimeId: requireRuntimeId(value.runtimeId, 'java.runtimeId')
    }
  }
  return invalid('java.mode')
}

function requireManualStep(value: unknown): ManualOnboardingStep {
  if (value !== 'registration') invalid('step')
  return 'registration'
}

function requireLoaderType(value: unknown): LoaderType {
  if (typeof value !== 'string' || !LOADER_TYPES.includes(value as LoaderType)) {
    invalid('loader')
  }
  return value as LoaderType
}

function requireContentFileName(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== 'string') invalid(field)
  if (value.length === 0 || value.length > CONTENT_FILE_NAME_MAX) invalid(field)
  if (value !== value.trim() || value.startsWith('.')) invalid(field)
  if (!isSafePathSegment(value) || !pattern.test(value)) invalid(field)
  return value
}

function requireModFileName(value: unknown): string {
  return requireContentFileName(value, MOD_FILE_NAME_PATTERN, 'fileName')
}

function requireZipFileName(value: unknown): string {
  return requireContentFileName(value, ZIP_FILE_NAME_PATTERN, 'fileName')
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') invalid(field)
  return value
}

function requireContentKind(value: unknown): InstanceContentKind {
  if (typeof value !== 'string' || !CONTENT_KINDS.has(value as InstanceContentKind)) {
    invalid('kind')
  }
  return value as InstanceContentKind
}

function requireCreateInstanceInput(value: unknown): CreateInstanceInput {
  if (!isRecord(value)) invalid('input')
  for (const key of Object.keys(value)) {
    if (!CREATE_INSTANCE_KEYS.has(key)) invalid(`input.${key}`)
  }
  const input: CreateInstanceInput = {
    minecraftVersion: requireGameVersion(value.minecraftVersion),
    loader: requireLoaderType(value.loader),
    loaderVersion: requirePattern(value.loaderVersion, LOADER_VERSION_PATTERN, 'loaderVersion'),
    java: requireJavaSelection(value.java)
  }
  if (value.name !== undefined) {
    input.name = requireString(value.name, 'name', MAX_NAME_LENGTH)
  }
  return input
}

function requirePatchKeys(
  value: Record<string, unknown>,
  allowed: Set<string>,
  prefix: string
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalid(`${prefix}.${key}`)
  }
}

function requireSettingsPatch(value: unknown): SettingsPatch {
  if (!isRecord(value)) invalid('patch')
  requirePatchKeys(value, PATCH_KEYS, 'patch')
  let serialized: string
  try {
    serialized = JSON.stringify(value)
  } catch {
    invalid('patch')
  }
  if (serialized.length > MAX_PATCH_BYTES) invalid('patch')

  const patch: SettingsPatch = {}
  if (value.download !== undefined) {
    if (!isRecord(value.download)) invalid('patch.download')
    requirePatchKeys(value.download, DOWNLOAD_PATCH_KEYS, 'patch.download')
    const strategy = value.download.strategy
    if (
      strategy !== undefined &&
      strategy !== 'official' &&
      strategy !== 'mirror' &&
      strategy !== 'auto'
    ) {
      invalid('patch.download.strategy')
    }
    patch.download = { ...(strategy !== undefined ? { strategy } : {}) }
  }
  if (value.java !== undefined) {
    if (!isRecord(value.java)) invalid('patch.java')
    requirePatchKeys(value.java, JAVA_PATCH_KEYS, 'patch.java')
    const mode = value.java.mode
    if (mode !== undefined && mode !== 'auto' && mode !== 'manual' && mode !== 'managed') {
      invalid('patch.java.mode')
    }
    let path: string | undefined
    if (value.java.path !== undefined) {
      path = requireString(value.java.path, 'patch.java.path', MAX_PATH_LENGTH)
      if (!isSafeJavaPathInput(path)) invalid('patch.java.path')
    }
    const runtimeId =
      value.java.runtimeId === undefined
        ? undefined
        : requireRuntimeId(value.java.runtimeId, 'patch.java.runtimeId')
    patch.java = {
      ...(mode !== undefined ? { mode } : {}),
      ...(path !== undefined ? { path } : {}),
      ...(runtimeId !== undefined ? { runtimeId } : {})
    }
  }
  if (value.memory !== undefined) {
    if (!isRecord(value.memory)) invalid('patch.memory')
    requirePatchKeys(value.memory, MEMORY_PATCH_KEYS, 'patch.memory')
    const readMemory = (candidate: unknown, field: string): number | undefined => {
      if (candidate === undefined) return undefined
      if (
        typeof candidate !== 'number' ||
        !Number.isInteger(candidate) ||
        candidate < 256 ||
        candidate > 65536
      ) {
        invalid(field)
      }
      return candidate
    }
    const minMb = readMemory(value.memory.minMb, 'patch.memory.minMb')
    const maxMb = readMemory(value.memory.maxMb, 'patch.memory.maxMb')
    patch.memory = {
      ...(minMb !== undefined ? { minMb } : {}),
      ...(maxMb !== undefined ? { maxMb } : {})
    }
  }
  if (value.manualSteps !== undefined) {
    if (!isRecord(value.manualSteps)) invalid('patch.manualSteps')
    requirePatchKeys(value.manualSteps, MANUAL_STEP_PATCH_KEYS, 'patch.manualSteps')
    const confirmed = value.manualSteps.registrationConfirmed
    if (confirmed !== undefined && typeof confirmed !== 'boolean') {
      invalid('patch.manualSteps.registrationConfirmed')
    }
    patch.manualSteps = { ...(confirmed !== undefined ? { registrationConfirmed: confirmed } : {}) }
  }
  if (value.lastInstanceId !== undefined) {
    if (value.lastInstanceId === null) {
      patch.lastInstanceId = null
    } else if (
      typeof value.lastInstanceId === 'string' &&
      UUID_PATTERN.test(value.lastInstanceId)
    ) {
      patch.lastInstanceId = value.lastInstanceId
    } else {
      invalid('patch.lastInstanceId')
    }
  }
  return patch
}

function assertTrustedSender(event: IpcMainInvokeEvent, window: BrowserWindow | null): void {
  if (!window || window.isDestroyed()) invalid('sender')
  if (event.sender !== window.webContents) invalid('sender')
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) invalid('frame')
}

export function registerIpc(context: IpcContext): IpcRegistration {
  const { service, getWindow } = context
  const channels: string[] = []

  function handle<T>(
    channel: string,
    handler: (event: IpcMainInvokeEvent, args: unknown[]) => Promise<T> | T
  ): void {
    channels.push(channel)
    ipcMain.handle(channel, async (event, ...args): Promise<IpcResult<T>> => {
      try {
        assertTrustedSender(event, getWindow())
        return { ok: true, value: await handler(event, args) }
      } catch (error) {
        return { ok: false, error: sanitizeIpcError(error) }
      }
    })
  }

  handle(IPC.appGetInfo, () => service.getAppInfo())
  handle(IPC.appOpenLink, (_event, [linkId]) => service.openLink(requireLinkId(linkId)))
  handle(IPC.settingsGet, () => service.getSettings())
  handle(IPC.settingsUpdate, (_event, [patch]) =>
    service.updateSettings(requireSettingsPatch(patch))
  )
  handle(IPC.javaScan, () => service.scanJava())
  handle(IPC.javaSelect, (_event, [selection]) =>
    service.selectJava(requireJavaSelection(selection))
  )
  handle(IPC.javaInstall, () => service.installJava())
  handle(IPC.authGetSession, () => service.getSession())
  handle(IPC.authGetProfileTextures, (_event, [profileId]) =>
    service.getProfileTextures(requirePattern(profileId, PROFILE_ID_PATTERN, 'profileId'))
  )
  handle(IPC.authLogin, (_event, [input]) => {
    const login = requireLoginInput(input)
    return service.login(login.username, login.password)
  })
  handle(IPC.authSelectProfile, (_event, [profileId]) =>
    service.selectProfile(requirePattern(profileId, PROFILE_ID_PATTERN, 'profileId'))
  )
  handle(IPC.authRestore, () => service.restoreSession())
  handle(IPC.authLogout, () => service.logout())
  handle(IPC.authSwitchAccount, (_event, [accountKey]) =>
    service.switchAccount(requirePattern(accountKey, ACCOUNT_KEY_PATTERN, 'accountKey'))
  )
  handle(IPC.authRemoveAccount, (_event, [accountKey]) =>
    service.removeAccount(requirePattern(accountKey, ACCOUNT_KEY_PATTERN, 'accountKey'))
  )
  handle(IPC.authlibInjectorGetStatus, () => service.getAuthlibInjectorStatus())
  handle(IPC.authlibInjectorCheckMetadata, () => service.checkAuthlibInjectorMetadata())
  handle(IPC.authlibInjectorRepair, () => service.repairAuthlibInjector())
  handle(IPC.instancesList, () => service.listInstances())
  handle(IPC.instancesGet, (_event, [instanceId]) =>
    service.getInstance(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesCatalogGames, () => service.listGameCatalog())
  handle(IPC.instancesCatalogLoaders, (_event, [minecraftVersion, loader]) =>
    service.listLoaderCatalog(requireGameVersion(minecraftVersion), requireLoaderType(loader))
  )
  handle(IPC.instancesCreate, (_event, [input]) =>
    service.createInstance(requireCreateInstanceInput(input))
  )
  handle(IPC.instancesImportLocal, () => service.importLocal(getWindow() ?? undefined))
  handle(IPC.instancesInstallFeatured, () => service.installFeatured())
  handle(IPC.instancesDelete, (_event, [instanceId]) =>
    service.deleteInstance(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesLaunch, (_event, [instanceId]) =>
    service.launch(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesScanJava, (_event, [instanceId, selection]) =>
    service.scanInstanceJava(
      requireUuid(instanceId, 'instanceId'),
      selection === undefined ? undefined : requireJavaSelection(selection)
    )
  )
  handle(IPC.instancesSelectJava, (_event, [instanceId, selection]) =>
    service.selectInstanceJava(
      requireUuid(instanceId, 'instanceId'),
      requireJavaSelection(selection)
    )
  )
  handle(IPC.instancesInstallJava, (_event, [instanceId]) =>
    service.installInstanceJava(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesListMods, (_event, [instanceId]) =>
    service.listInstanceMods(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesSetModEnabled, (_event, [instanceId, fileName, enabled]) =>
    service.setInstanceModEnabled(
      requireUuid(instanceId, 'instanceId'),
      requireModFileName(fileName),
      requireBoolean(enabled, 'enabled')
    )
  )
  handle(IPC.instancesDeleteMod, (_event, [instanceId, fileName]) =>
    service.deleteInstanceMod(requireUuid(instanceId, 'instanceId'), requireModFileName(fileName))
  )
  handle(IPC.instancesImportMods, (_event, [instanceId]) =>
    service.importInstanceMods(requireUuid(instanceId, 'instanceId'), getWindow() ?? undefined)
  )
  handle(IPC.instancesListResourcePacks, (_event, [instanceId]) =>
    service.listInstanceResourcePacks(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesImportResourcePacks, (_event, [instanceId]) =>
    service.importInstanceResourcePacks(
      requireUuid(instanceId, 'instanceId'),
      getWindow() ?? undefined
    )
  )
  handle(IPC.instancesDeleteResourcePack, (_event, [instanceId, fileName]) =>
    service.deleteInstanceResourcePack(
      requireUuid(instanceId, 'instanceId'),
      requireZipFileName(fileName)
    )
  )
  handle(IPC.instancesListShaderPacks, (_event, [instanceId]) =>
    service.listInstanceShaderPacks(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesImportShaderPacks, (_event, [instanceId]) =>
    service.importInstanceShaderPacks(
      requireUuid(instanceId, 'instanceId'),
      getWindow() ?? undefined
    )
  )
  handle(IPC.instancesDeleteShaderPack, (_event, [instanceId, fileName]) =>
    service.deleteInstanceShaderPack(
      requireUuid(instanceId, 'instanceId'),
      requireZipFileName(fileName)
    )
  )
  handle(IPC.instancesOpenContentFolder, (_event, [instanceId, kind]) =>
    service.openInstanceContentFolder(
      requireUuid(instanceId, 'instanceId'),
      requireContentKind(kind)
    )
  )
  handle(IPC.instancesRevealContentFile, (_event, [instanceId, kind, fileName]) => {
    const dirKind = requireContentKind(kind)
    return service.revealInstanceContentFile(
      requireUuid(instanceId, 'instanceId'),
      dirKind,
      dirKind === 'mods' ? requireModFileName(fileName) : requireZipFileName(fileName)
    )
  })
  handle(IPC.gameGetRun, () => service.getRun())
  handle(IPC.tasksList, () => service.listTasks())
  handle(IPC.tasksGet, (_event, [taskId]) => service.getTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.tasksCancel, (_event, [taskId]) => service.cancelTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.tasksRetry, (_event, [taskId]) => service.retryTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.tasksRemove, (_event, [taskId]) => service.removeTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.onboardingGetStatus, () => service.getOnboarding())
  handle(IPC.onboardingConfirmManualStep, (_event, [step]) =>
    service.confirmManualStep(requireManualStep(step))
  )
  handle(IPC.diagnosticsExport, () => service.exportDiagnostics(getWindow() ?? undefined))
  handle(IPC.updatesCheck, () => service.checkUpdates())
  handle(IPC.updatesDownload, () => service.downloadUpdate())
  handle(IPC.updatesOpenDownload, () => service.openDownload())

  return {
    dispose(): void {
      for (const channel of channels) ipcMain.removeHandler(channel)
      channels.length = 0
    }
  }
}
