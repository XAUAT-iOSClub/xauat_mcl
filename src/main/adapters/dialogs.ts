import { dialog, type BrowserWindow } from 'electron'
import { extname } from 'node:path'

export interface PackFileChoice {
  path: string
  fileName: string
}

export async function pickPackFile(window?: BrowserWindow): Promise<PackFileChoice | null> {
  const result = window
    ? await dialog.showOpenDialog(window, {
        title: '选择整合包',
        properties: ['openFile'],
        filters: [{ name: 'Modrinth 整合包', extensions: ['mrpack'] }]
      })
    : await dialog.showOpenDialog({
        title: '选择整合包',
        properties: ['openFile'],
        filters: [{ name: 'Modrinth 整合包', extensions: ['mrpack'] }]
      })
  if (result.canceled || result.filePaths.length !== 1) return null
  const chosen = result.filePaths[0]
  if (extname(chosen).toLowerCase() !== '.mrpack') return null
  const fileName = chosen.split(/[\\/]/).pop() ?? 'pack.mrpack'
  return { path: chosen, fileName }
}

export async function pickLitemodFile(window?: BrowserWindow): Promise<PackFileChoice | null> {
  const options = {
    title: '选择 LiteLoader Mod',
    properties: ['openFile' as const],
    filters: [{ name: 'LiteLoader Mod', extensions: ['litemod'] }]
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length !== 1) return null
  const chosen = result.filePaths[0]
  if (extname(chosen).toLowerCase() !== '.litemod') return null
  const fileName = chosen.split(/[\\/]/).pop() ?? 'mod.litemod'
  return { path: chosen, fileName }
}

export async function pickDiagnosticsPath(window?: BrowserWindow): Promise<string | null> {
  const date = new Date().toISOString().slice(0, 10)
  const options = {
    title: '导出诊断信息',
    defaultPath: `xauatmc-diagnostics-${date}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }]
  }
  const result = window
    ? await dialog.showSaveDialog(window, options)
    : await dialog.showSaveDialog(options)
  if (result.canceled || !result.filePath) return null
  return result.filePath
}

export async function confirmQuitWithRunningGame(
  window: BrowserWindow | undefined,
  count: number
): Promise<boolean> {
  const options = {
    type: 'question' as const,
    buttons: ['退出启动器（游戏继续运行）', '取消'],
    defaultId: 1,
    cancelId: 1,
    title: '游戏仍在运行',
    message: `当前有 ${count} 个游戏进程正在运行。退出启动器不会关闭游戏。`,
    detail: '确定要退出启动器吗？'
  }
  const result = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options)
  return result.response === 0
}
