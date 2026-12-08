import { describe, expect, it, vi } from 'vitest'
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import type { ApplicationService } from '../src/main/services/application'

const ipcState = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  removed: [] as string[]
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<unknown>
    ) => {
      ipcState.handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => {
      ipcState.removed.push(channel)
      ipcState.handlers.delete(channel)
    }
  }
}))

import { registerIpc } from '../src/main/ipc/register'
import { IPC } from '../src/shared/ipc'
import type { IpcResult } from '../src/shared/ipc'
import { businessError } from '../src/shared/errors'

interface Harness {
  invoke(channel: string, ...args: unknown[]): Promise<IpcResult<unknown>>
  service: Record<string, ReturnType<typeof vi.fn>>
  window: BrowserWindow
  mainFrame: object
  dispose(): void
}

function createHarness(getWindowOverride?: () => BrowserWindow | null): Harness {
  ipcState.handlers.clear()
  ipcState.removed = []
  const mainFrame = { url: 'file:///app/index.html' }
  const webContents = { mainFrame }
  const window = {
    isDestroyed: () => false,
    webContents
  } as unknown as BrowserWindow
  const service = new Proxy(
    {},
    {
      get: (target: Record<string, unknown>, property: string) => {
        if (!(property in target)) target[property] = vi.fn(async () => undefined)
        return target[property]
      }
    }
  ) as Record<string, ReturnType<typeof vi.fn>>
  const registration = registerIpc({
    service: service as unknown as ApplicationService,
    getWindow: getWindowOverride ?? (() => window)
  })
  return {
    service,
    window,
    mainFrame,
    dispose: () => registration.dispose(),
    async invoke(channel, ...args) {
      const handler = ipcState.handlers.get(channel)
      if (!handler) throw new Error(`missing handler ${channel}`)
      const event = { sender: webContents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent
      return (await handler(event, ...args)) as IpcResult<unknown>
    }
  }
}

function expectInvalid(result: IpcResult<unknown>): void {
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.error.code).toBe('INVALID_INPUT')
}

describe('ipc registration', () => {
  it('registers every launcher channel and disposes handlers', () => {
    const harness = createHarness()
    expect(ipcState.handlers.size).toBe(Object.keys(IPC).length)
    harness.dispose()
    expect(ipcState.removed.length).toBe(Object.keys(IPC).length)
    expect(ipcState.handlers.size).toBe(0)
  })

  it('rejects invalid identifiers, links, login input and settings patches', async () => {
    const harness = createHarness()
    expectInvalid(await harness.invoke(IPC.instancesGet, '../etc/passwd'))
    expectInvalid(await harness.invoke(IPC.instancesLaunch, 'not-a-uuid'))
    expectInvalid(await harness.invoke(IPC.tasksCancel, {}))
    expectInvalid(await harness.invoke(IPC.tasksRemove, 'not-a-uuid'))
    expectInvalid(await harness.invoke(IPC.authSelectProfile, 'short'))
    expectInvalid(await harness.invoke(IPC.appOpenLink, 'https://evil.example'))
    expectInvalid(await harness.invoke(IPC.authLogin, { username: '', password: 'x' }))
    expectInvalid(
      await harness.invoke(IPC.authLogin, { username: 'user', password: 'x'.repeat(300) })
    )
    expectInvalid(await harness.invoke(IPC.settingsUpdate, { unexpected: true }))
    expectInvalid(await harness.invoke(IPC.settingsUpdate, { download: 'mirror' }))
    expectInvalid(await harness.invoke(IPC.settingsUpdate, { lastInstanceId: 'x'.repeat(81) }))
    expectInvalid(await harness.invoke(IPC.settingsUpdate, { note: 'y'.repeat(20 * 1024) }))
    expectInvalid(await harness.invoke(IPC.javaSelect, { mode: 'manual', path: '' }))
    expectInvalid(await harness.invoke(IPC.javaSelect, { mode: 'managed', runtimeId: 'bad id!' }))
    const contentInstanceId = '01234567-89ab-cdef-0123-456789abcdef'
    expectInvalid(await harness.invoke(IPC.instancesDeleteMod, contentInstanceId, '../mod.jar'))
    expectInvalid(await harness.invoke(IPC.instancesDeleteMod, contentInstanceId, 'mod.txt'))
    expectInvalid(
      await harness.invoke(IPC.instancesSetModEnabled, contentInstanceId, 'mod.jar', 'yes')
    )
    expectInvalid(
      await harness.invoke(IPC.instancesDeleteResourcePack, contentInstanceId, 'pack.jar')
    )
    expectInvalid(await harness.invoke(IPC.instancesOpenContentFolder, contentInstanceId, 'config'))
    expectInvalid(
      await harness.invoke(
        IPC.instancesRevealContentFile,
        contentInstanceId,
        'shaderpacks',
        'pack.jar'
      )
    )
    expectInvalid(await harness.invoke(IPC.instancesScanJava, 'not-a-uuid'))
    expectInvalid(
      await harness.invoke(IPC.instancesSelectJava, '01234567-89ab-cdef-0123-456789abcdef', {
        mode: 'manual'
      })
    )
    expectInvalid(await harness.invoke(IPC.instancesInstallJava, 'not-a-uuid'))
    expectInvalid(await harness.invoke(IPC.instancesCatalogLoaders, '../bad', 'fabric'))
    expectInvalid(await harness.invoke(IPC.instancesCatalogLoaders, '1.20.1', 'unknown'))
    expectInvalid(await harness.invoke(IPC.instancesCreate, undefined))
    expectInvalid(
      await harness.invoke(IPC.instancesCreate, {
        minecraftVersion: '1.20.1',
        loader: 'forge',
        loaderVersion: '1.20.1-47.2.0',
        java: { mode: 'manual' },
        extra: true
      })
    )
    expectInvalid(
      await harness.invoke(IPC.instancesCreate, {
        minecraftVersion: '1.20.1',
        loader: 'fabric',
        loaderVersion: '0.16.9',
        java: { mode: 'managed', runtimeId: 'bad id!' }
      })
    )
    expectInvalid(await harness.invoke(IPC.onboardingConfirmManualStep, 'everything'))

    for (const call of Object.values(harness.service)) expect(call).not.toHaveBeenCalled()
  })

  it('rejects nested settings patches and enforces the byte limit with legal fields', async () => {
    const harness = createHarness()
    expectInvalid(await harness.invoke(IPC.settingsUpdate, { java: { unexpected: true } }))
    expectInvalid(
      await harness.invoke(IPC.settingsUpdate, {
        java: { mode: 'manual', path: 'relative/java' }
      })
    )
    expectInvalid(
      await harness.invoke(IPC.settingsUpdate, {
        java: { mode: 'managed', runtimeId: '..' }
      })
    )
    expectInvalid(await harness.invoke(IPC.settingsUpdate, { memory: { maxMb: 128 } }))
    expectInvalid(
      await harness.invoke(IPC.settingsUpdate, {
        manualSteps: { registrationConfirmed: 'yes' }
      })
    )
    expectInvalid(await harness.invoke(IPC.settingsUpdate, { lastInstanceId: '..' }))

    const oversized = await harness.invoke(IPC.settingsUpdate, {
      java: { mode: 'x'.repeat(20 * 1024) }
    })
    expect(oversized.ok).toBe(false)
    if (!oversized.ok) {
      expect(oversized.error.code).toBe('INVALID_INPUT')
      expect(oversized.error.context).toMatchObject({ field: 'patch' })
    }
    expect(harness.service.updateSettings).not.toHaveBeenCalled()

    await harness.invoke(IPC.settingsUpdate, { lastInstanceId: null })
    expect(harness.service.updateSettings).toHaveBeenCalledWith({ lastInstanceId: null })
    const instanceId = '01234567-89ab-cdef-0123-456789abcdef'
    await harness.invoke(IPC.settingsUpdate, { lastInstanceId: instanceId })
    expect(harness.service.updateSettings).toHaveBeenCalledWith({ lastInstanceId: instanceId })
  })

  it('rejects invalid dot-segment identifiers before calling the service', async () => {
    const harness = createHarness()
    expectInvalid(await harness.invoke(IPC.instancesCatalogLoaders, '..', 'fabric'))
    expectInvalid(await harness.invoke(IPC.instancesCatalogLoaders, './1.20.1', 'fabric'))
    expectInvalid(await harness.invoke(IPC.javaSelect, { mode: 'managed', runtimeId: '..' }))
    expectInvalid(
      await harness.invoke(IPC.instancesCreate, {
        minecraftVersion: '../1.20.1',
        loader: 'fabric',
        loaderVersion: '0.16.9',
        java: { mode: 'auto' }
      })
    )
    expectInvalid(
      await harness.invoke(
        IPC.instancesDeleteMod,
        '01234567-89ab-cdef-0123-456789abcdef',
        '../mod.jar'
      )
    )
    for (const call of Object.values(harness.service)) expect(call).not.toHaveBeenCalled()
  })

  it('rejects when the target window is missing or destroyed', async () => {
    const missing = createHarness(() => null)
    expectInvalid(await missing.invoke(IPC.appGetInfo))
    expect(missing.service.getAppInfo).not.toHaveBeenCalled()

    const destroyed = createHarness()
    vi.spyOn(destroyed.window, 'isDestroyed').mockReturnValue(true)
    expectInvalid(await destroyed.invoke(IPC.appGetInfo))
    expect(destroyed.service.getAppInfo).not.toHaveBeenCalled()
  })

  it('does not leak unknown error messages or absolute paths to the renderer', async () => {
    const harness = createHarness()
    harness.service.getInstance.mockRejectedValue(
      new Error('failed at /Users/secret/project/instance.json')
    )
    const result = await harness.invoke(IPC.instancesGet, '01234567-89ab-cdef-0123-456789abcdef')
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('INTERNAL_ERROR')
      expect(JSON.stringify(result.error)).not.toContain('/Users/secret')
    }
  })

  it('rejects events from another sender or subframe', async () => {
    const harness = createHarness()
    const handler = ipcState.handlers.get(IPC.appGetInfo)
    if (!handler) throw new Error('missing handler')
    const foreign = await handler({
      sender: {},
      senderFrame: harness.mainFrame
    } as unknown as IpcMainInvokeEvent)
    expectInvalid(foreign as IpcResult<unknown>)
    const subframe = await handler({
      sender: harness.window.webContents,
      senderFrame: {}
    } as unknown as IpcMainInvokeEvent)
    expectInvalid(subframe as IpcResult<unknown>)
    expect(harness.service.getAppInfo).not.toHaveBeenCalled()
  })

  it('passes validated arguments and wraps business errors', async () => {
    const harness = createHarness()
    const instanceId = '01234567-89ab-cdef-0123-456789abcdef'
    const taskId = 'fedcba98-7654-3210-fedc-ba9876543210'

    harness.service.getInstance.mockResolvedValue({ id: instanceId })
    const ok = await harness.invoke(IPC.instancesGet, instanceId)
    expect(ok).toEqual({ ok: true, value: { id: instanceId } })
    expect(harness.service.getInstance).toHaveBeenCalledWith(instanceId)

    await harness.invoke(IPC.tasksCancel, taskId)
    expect(harness.service.cancelTask).toHaveBeenCalledWith(taskId)

    await harness.invoke(IPC.tasksRemove, taskId)
    expect(harness.service.removeTask).toHaveBeenCalledWith(taskId)

    await harness.invoke(IPC.appOpenLink, 'skinSite')
    expect(harness.service.openLink).toHaveBeenCalledWith('skinSite')

    await harness.invoke(IPC.settingsUpdate, {
      download: { strategy: 'mirror' },
      memory: { maxMb: 4096 }
    })
    expect(harness.service.updateSettings).toHaveBeenCalledWith({
      download: { strategy: 'mirror' },
      memory: { maxMb: 4096 }
    })

    await harness.invoke(IPC.authlibInjectorGetStatus)
    expect(harness.service.getAuthlibInjectorStatus).toHaveBeenCalledWith()
    await harness.invoke(IPC.authlibInjectorCheckMetadata)
    expect(harness.service.checkAuthlibInjectorMetadata).toHaveBeenCalledWith()
    await harness.invoke(IPC.authlibInjectorRepair)
    expect(harness.service.repairAuthlibInjector).toHaveBeenCalledWith()

    await harness.invoke(IPC.instancesListMods, instanceId)
    expect(harness.service.listInstanceMods).toHaveBeenCalledWith(instanceId)
    await harness.invoke(IPC.instancesSetModEnabled, instanceId, 'example.jar', false)
    expect(harness.service.setInstanceModEnabled).toHaveBeenCalledWith(
      instanceId,
      'example.jar',
      false
    )
    await harness.invoke(IPC.instancesImportMods, instanceId)
    expect(harness.service.importInstanceMods).toHaveBeenCalledWith(instanceId, harness.window)
    await harness.invoke(IPC.instancesDeleteResourcePack, instanceId, 'pack.zip')
    expect(harness.service.deleteInstanceResourcePack).toHaveBeenCalledWith(instanceId, 'pack.zip')
    await harness.invoke(IPC.instancesImportShaderPacks, instanceId)
    expect(harness.service.importInstanceShaderPacks).toHaveBeenCalledWith(
      instanceId,
      harness.window
    )
    await harness.invoke(IPC.instancesOpenContentFolder, instanceId, 'shaderpacks')
    expect(harness.service.openInstanceContentFolder).toHaveBeenCalledWith(
      instanceId,
      'shaderpacks'
    )
    await harness.invoke(IPC.instancesRevealContentFile, instanceId, 'mods', 'example.jar.disabled')
    expect(harness.service.revealInstanceContentFile).toHaveBeenCalledWith(
      instanceId,
      'mods',
      'example.jar.disabled'
    )

    const javaSelection = { mode: 'managed' as const, runtimeId: 'temurin-17-arm64' }
    await harness.invoke(IPC.instancesScanJava, instanceId, javaSelection)
    expect(harness.service.scanInstanceJava).toHaveBeenCalledWith(instanceId, javaSelection)
    await harness.invoke(IPC.instancesSelectJava, instanceId, javaSelection)
    expect(harness.service.selectInstanceJava).toHaveBeenCalledWith(instanceId, javaSelection)
    await harness.invoke(IPC.instancesInstallJava, instanceId)
    expect(harness.service.installInstanceJava).toHaveBeenCalledWith(instanceId)

    await harness.invoke(IPC.instancesCatalogGames)
    expect(harness.service.listGameCatalog).toHaveBeenCalledWith()
    await harness.invoke(IPC.instancesCatalogLoaders, '1.20.1', 'quilt')
    expect(harness.service.listLoaderCatalog).toHaveBeenCalledWith('1.20.1', 'quilt')

    const createInput = {
      name: '测试实例',
      minecraftVersion: '1.20.1',
      loader: 'fabric' as const,
      loaderVersion: '0.16.9',
      java: { mode: 'auto' as const }
    }
    await harness.invoke(IPC.instancesCreate, createInput)
    expect(harness.service.createInstance).toHaveBeenCalledWith(createInput)

    await harness.invoke(IPC.updatesOpenDownload)
    expect(harness.service.openDownload).toHaveBeenCalledWith()

    harness.service.getTask.mockImplementation(async () => {
      throw businessError('TASK_NOT_FOUND')
    })
    const failure = await harness.invoke(IPC.tasksGet, taskId)
    expect(failure.ok).toBe(false)
    if (!failure.ok) expect(failure.error.code).toBe('TASK_NOT_FOUND')
  })

  it('strips sensitive and leaking error context before sending it to the renderer', async () => {
    const harness = createHarness()
    harness.service.getInstance.mockRejectedValue(
      businessError('DOWNLOAD_FAILED', {
        context: {
          reason: 'checksum',
          status: 500,
          retryable: true,
          password: 'hunter2',
          accessToken: 'token-value',
          file: '/Users/secret/instance.json',
          url: 'https://secret.example/file',
          markerPath: 'marker',
          processGroup: -424242,
          output: 'secret stdout',
          pid: 4242
        }
      })
    )

    const result = await harness.invoke(IPC.instancesGet, '01234567-89ab-cdef-0123-456789abcdef')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.code).toBe('DOWNLOAD_FAILED')
    expect(result.error.context).toEqual({ reason: 'checksum', status: 500, retryable: true })
    const serialized = JSON.stringify(result.error)
    for (const secret of [
      'hunter2',
      'token-value',
      '/Users/secret',
      'secret.example',
      'marker',
      '424242',
      'secret stdout'
    ]) {
      expect(serialized).not.toContain(secret)
    }
  })
})
