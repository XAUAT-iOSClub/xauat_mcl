import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  showOpenDialog: vi.fn(),
  showSaveDialog: vi.fn(),
  showMessageBox: vi.fn()
}))

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: mocks.showOpenDialog,
    showSaveDialog: mocks.showSaveDialog,
    showMessageBox: mocks.showMessageBox
  }
}))

import {
  confirmQuitWithRunningGame,
  pickContentFiles,
  pickDiagnosticsPath,
  pickPackFile
} from '../src/main/adapters/dialogs'

const window = {} as never

beforeEach(() => {
  mocks.showOpenDialog.mockReset()
  mocks.showSaveDialog.mockReset()
  mocks.showMessageBox.mockReset()
})

describe('pickPackFile', () => {
  it('returns null when the dialog is cancelled or has no file', async () => {
    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect(await pickPackFile()).toBeNull()

    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [] })
    expect(await pickPackFile(window)).toBeNull()
  })

  it('rejects unsupported extensions and multiple files', async () => {
    mocks.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/pack.jar']
    })
    expect(await pickPackFile(window)).toBeNull()

    mocks.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/a.mrpack', '/tmp/b.mrpack']
    })
    expect(await pickPackFile(window)).toBeNull()
  })

  it('returns the selected path and file name for a single mrpack or zip', async () => {
    mocks.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['C:\\Packs\\XAUAT 8.1.0.MRPACK']
    })
    expect(await pickPackFile(window)).toEqual({
      path: 'C:\\Packs\\XAUAT 8.1.0.MRPACK',
      fileName: 'XAUAT 8.1.0.MRPACK'
    })
    expect(mocks.showOpenDialog).toHaveBeenCalledWith(
      window,
      expect.objectContaining({
        filters: [{ name: 'Minecraft 整合包', extensions: ['mrpack', 'zip'] }]
      })
    )

    mocks.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/curseforge-pack.zip']
    })
    expect(await pickPackFile(window)).toEqual({
      path: '/tmp/curseforge-pack.zip',
      fileName: 'curseforge-pack.zip'
    })
  })
})

describe('pickContentFiles', () => {
  it('returns an empty list when the dialog is cancelled', async () => {
    mocks.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: ['/tmp/a.jar'] })
    expect(await pickContentFiles(window, 'mods')).toEqual([])
  })

  it('keeps supported mod files and maps their names', async () => {
    mocks.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/create-6.0.4.jar', '/tmp/notes.txt', '/tmp/legacy.LITEMOD']
    })
    expect(await pickContentFiles(window, 'mods')).toEqual([
      { path: '/tmp/create-6.0.4.jar', fileName: 'create-6.0.4.jar' },
      { path: '/tmp/legacy.LITEMOD', fileName: 'legacy.LITEMOD' }
    ])
    expect(mocks.showOpenDialog).toHaveBeenCalledWith(
      window,
      expect.objectContaining({
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '模组文件', extensions: ['jar', 'litemod'] }]
      })
    )
  })

  it('uses zip-only filters for resource packs and shader packs', async () => {
    mocks.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/pack.zip', '/tmp/pack.jar']
    })
    expect(await pickContentFiles(window, 'resourcepacks')).toEqual([
      { path: '/tmp/pack.zip', fileName: 'pack.zip' }
    ])
    expect(mocks.showOpenDialog).toHaveBeenLastCalledWith(
      window,
      expect.objectContaining({
        filters: [{ name: '材质包', extensions: ['zip'] }]
      })
    )

    mocks.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/bsl.zip']
    })
    expect(await pickContentFiles(window, 'shaderpacks')).toEqual([
      { path: '/tmp/bsl.zip', fileName: 'bsl.zip' }
    ])
    expect(mocks.showOpenDialog).toHaveBeenLastCalledWith(
      window,
      expect.objectContaining({
        filters: [{ name: '光影包', extensions: ['zip'] }]
      })
    )
  })
})

describe('pickDiagnosticsPath', () => {
  it('returns null when cancelled or without a path', async () => {
    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: true })
    expect(await pickDiagnosticsPath()).toBeNull()

    mocks.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: '' })
    expect(await pickDiagnosticsPath(window)).toBeNull()
  })

  it('returns the chosen JSON path with a dated default name', async () => {
    mocks.showSaveDialog.mockResolvedValueOnce({
      canceled: false,
      filePath: '/tmp/diagnostics.json'
    })
    expect(await pickDiagnosticsPath(window)).toBe('/tmp/diagnostics.json')
    expect(mocks.showSaveDialog).toHaveBeenCalledWith(
      window,
      expect.objectContaining({
        defaultPath: expect.stringMatching(/^xauatmc-diagnostics-\d{4}-\d{2}-\d{2}\.json$/)
      })
    )
  })
})

describe('confirmQuitWithRunningGame', () => {
  it('confirms only the explicit quit response', async () => {
    mocks.showMessageBox.mockResolvedValueOnce({ response: 0 })
    expect(await confirmQuitWithRunningGame(window, 2)).toBe(true)

    mocks.showMessageBox.mockResolvedValueOnce({ response: 1 })
    expect(await confirmQuitWithRunningGame(undefined, 1)).toBe(false)
    expect(mocks.showMessageBox).toHaveBeenLastCalledWith(
      expect.objectContaining({ defaultId: 1, cancelId: 1, detail: '确定要退出启动器吗？' })
    )
  })
})
