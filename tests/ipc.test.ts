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

function createHarness(): Harness {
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
    getWindow: () => window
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
    expectInvalid(await harness.invoke(IPC.onboardingConfirmManualStep, 'everything'))

    for (const call of Object.values(harness.service)) expect(call).not.toHaveBeenCalled()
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

    await harness.invoke(IPC.updatesOpenDownload)
    expect(harness.service.openDownload).toHaveBeenCalledWith()

    harness.service.getTask.mockImplementation(async () => {
      throw businessError('TASK_NOT_FOUND')
    })
    const failure = await harness.invoke(IPC.tasksGet, taskId)
    expect(failure.ok).toBe(false)
    if (!failure.ok) expect(failure.error.code).toBe('TASK_NOT_FOUND')
  })
})
