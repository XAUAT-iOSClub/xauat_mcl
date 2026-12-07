import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { FIXED_LINK_IDS } from '../../shared/config'
import type { FixedLinkId, ManualOnboardingStep, SettingsPatch } from '../../shared/dto'
import { businessError, errorFromUnknown } from '../../shared/errors'
import {
  INSTANCE_ID_PATTERN,
  IPC,
  LINK_ID_PATTERN,
  PROFILE_ID_PATTERN,
  TASK_ID_PATTERN,
  type IpcResult,
  type LaunchSelection,
  type LoginInput
} from '../../shared/ipc'
import type { ApplicationService } from '../services/application'

const MAX_ID_LENGTH = 80
const MAX_PATH_LENGTH = 4096
const MAX_USERNAME_LENGTH = 64
const MAX_PASSWORD_LENGTH = 256
const MAX_PATCH_BYTES = 16 * 1024
const PATCH_KEYS = new Set(['download', 'java', 'memory', 'lastInstanceId', 'manualSteps'])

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
    return { mode: 'manual', path: requireString(value.path, 'java.path', MAX_PATH_LENGTH) }
  }
  if (value.mode === 'managed') {
    return {
      mode: 'managed',
      runtimeId: requirePattern(value.runtimeId, /^[A-Za-z0-9._-]{1,80}$/, 'java.runtimeId')
    }
  }
  return invalid('java.mode')
}

function requireManualStep(value: unknown): ManualOnboardingStep {
  if (value !== 'registration') invalid('step')
  return 'registration'
}

function requireSettingsPatch(value: unknown): SettingsPatch {
  if (!isRecord(value)) invalid('patch')
  for (const key of Object.keys(value)) {
    if (!PATCH_KEYS.has(key)) invalid(`patch.${key}`)
  }
  let serialized: string
  try {
    serialized = JSON.stringify(value)
  } catch {
    invalid('patch')
  }
  if (serialized.length > MAX_PATCH_BYTES) invalid('patch')
  for (const section of ['download', 'java', 'memory', 'manualSteps'] as const) {
    const entry = value[section]
    if (entry !== undefined && !isRecord(entry)) invalid(`patch.${section}`)
  }
  if (value.lastInstanceId !== undefined && value.lastInstanceId !== null) {
    if (typeof value.lastInstanceId !== 'string' || value.lastInstanceId.length > MAX_ID_LENGTH) {
      invalid('patch.lastInstanceId')
    }
  }
  return value as SettingsPatch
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
        return { ok: false, error: errorFromUnknown(error) }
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
  handle(IPC.authLogin, (_event, [input]) => {
    const login = requireLoginInput(input)
    return service.login(login.username, login.password)
  })
  handle(IPC.authSelectProfile, (_event, [profileId]) =>
    service.selectProfile(requirePattern(profileId, PROFILE_ID_PATTERN, 'profileId'))
  )
  handle(IPC.authRestore, () => service.restoreSession())
  handle(IPC.authLogout, () => service.logout())
  handle(IPC.instancesList, () => service.listInstances())
  handle(IPC.instancesGet, (_event, [instanceId]) =>
    service.getInstance(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.instancesImportLocal, () => service.importLocal(getWindow() ?? undefined))
  handle(IPC.instancesInstallFeatured, () => service.installFeatured())
  handle(IPC.instancesLaunch, (_event, [instanceId]) =>
    service.launch(requireUuid(instanceId, 'instanceId'))
  )
  handle(IPC.gameGetRun, () => service.getRun())
  handle(IPC.tasksList, () => service.listTasks())
  handle(IPC.tasksGet, (_event, [taskId]) => service.getTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.tasksCancel, (_event, [taskId]) => service.cancelTask(requireTaskId(taskId, 'taskId')))
  handle(IPC.tasksRetry, (_event, [taskId]) => service.retryTask(requireTaskId(taskId, 'taskId')))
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
