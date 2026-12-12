import { app, BrowserWindow, dialog } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { PUBLIC_CONFIG } from '../shared/config'
import { ApplicationService } from './services/application'
import { registerIpc, type IpcRegistration } from './ipc/register'
import { confirmQuitWithRunningGame } from './adapters/dialogs'
import { loadIntegrationEnvironment } from './adapters/environment'
import { NetworkProxyAdapter } from './adapters/proxy'

let mainWindow: BrowserWindow | null = null
let application: ApplicationService | null = null
let ipcRegistration: IpcRegistration | null = null
let networkProxy: NetworkProxyAdapter | null = null
let shutdownDone = false
let quitting = false

function broadcast(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
}

function isAllowedNavigation(url: string): boolean {
  const devUrl = is.dev ? process.env['ELECTRON_RENDERER_URL'] : undefined
  if (devUrl) {
    try {
      return new URL(url).origin === new URL(devUrl).origin
    } catch {
      return false
    }
  }
  const expected = pathToFileURL(join(__dirname, '../renderer/index.html')).href
  return url.split(/[?#]/)[0] === expected
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 920,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 14 }
        }
      : {}),
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  mainWindow = window

  window.on('ready-to-show', () => window.show())
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) event.preventDefault()
  })
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    window.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

async function start(): Promise<void> {
  const dataRoot = app.getPath('userData')
  const environment = await loadIntegrationEnvironment({
    isPackaged: app.isPackaged,
    dataRoot,
    devRoot: process.cwd()
  })
  networkProxy = new NetworkProxyAdapter()
  application = await ApplicationService.create({
    dataRoot,
    broadcast,
    fetchImpl: networkProxy.fetchImpl,
    environment,
    applyProxy: (proxy, credentials) => networkProxy!.configure(proxy, credentials)
  })
  ipcRegistration = registerIpc({ service: application, getWindow: () => mainWindow })
  createWindow()
}

function requestQuit(): void {
  const service = application
  const activeGames = service?.getActiveGameCount() ?? 0
  void (async () => {
    if (service && !shutdownDone && activeGames > 0) {
      const proceed = mainWindow
        ? await confirmQuitWithRunningGame(mainWindow, activeGames).catch(() => false)
        : await confirmQuitWithRunningGame(undefined, activeGames).catch(() => false)
      if (!proceed) return
    }
    if (service && !shutdownDone) {
      shutdownDone = true
      await service.shutdown().catch(() => undefined)
    }
    quitting = true
    app.quit()
  })()
}

const hasSingleInstanceLock = app.requestSingleInstanceLock()

if (!hasSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) {
      createWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    if (process.platform === 'darwin') app.dock?.setIcon(icon)
    electronApp.setAppUserModelId(PUBLIC_CONFIG.app.appId)
    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    try {
      await start()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      dialog.showErrorBox('启动失败', `启动器初始化失败：${message}`)
      quitting = true
      app.quit()
      return
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    requestQuit()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('will-quit', () => {
    ipcRegistration?.dispose()
    ipcRegistration = null
    networkProxy?.dispose()
    networkProxy = null
  })
}
