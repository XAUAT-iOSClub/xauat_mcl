import { dialog, type BrowserWindow } from 'electron'
import { basename, extname } from 'node:path'
import type { InstanceContentKind } from '../../shared/dto'

export interface PackFileChoice {
  path: string
  fileName: string
}

const MAX_CONTENT_FILES = 100

const CONTENT_FILTERS: Record<
  InstanceContentKind,
  { title: string; name: string; extensions: string[] }
> = {
  mods: { title: '选择模组文件', name: '模组文件', extensions: ['jar', 'litemod'] },
  resourcepacks: { title: '选择材质包', name: '材质包', extensions: ['zip'] },
  shaderpacks: { title: '选择光影包', name: '光影包', extensions: ['zip'] }
}

export async function pickPackFile(window?: BrowserWindow): Promise<PackFileChoice | null> {
  const result = window
    ? await dialog.showOpenDialog(window, {
        title: '选择整合包',
        properties: ['openFile'],
        filters: [
          { name: 'Minecraft 整合包', extensions: ['mrpack', 'zip'] }
        ]
      })
    : await dialog.showOpenDialog({
        title: '选择整合包',
        properties: ['openFile'],
        filters: [
          { name: 'Minecraft 整合包', extensions: ['mrpack', 'zip'] }
        ]
      })
  if (result.canceled || result.filePaths.length !== 1) return null
  const chosen = result.filePaths[0]
  const extension = extname(chosen).toLowerCase()
  if (extension !== '.mrpack' && extension !== '.zip') return null
  const fileName = chosen.split(/[\\/]/).pop() ?? 'pack.mrpack'
  return { path: chosen, fileName }
}

export async function pickRootDirectory(window?: BrowserWindow): Promise<string | null> {
  const options = {
    title: '选择游戏目录',
    properties: ['openDirectory' as const, 'createDirectory' as const]
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length !== 1) return null
  return result.filePaths[0]
}

export async function pickMigrationTarget(window?: BrowserWindow): Promise<string | null> {
  const options = {
    title: '选择迁移目标文件夹',
    properties: ['openDirectory' as const, 'createDirectory' as const]
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length !== 1) return null
  return result.filePaths[0]
}

export async function pickScreenshotExportDirectory(
  window?: BrowserWindow
): Promise<string | null> {
  const options = {
    title: '选择截图导出位置',
    properties: ['openDirectory' as const, 'createDirectory' as const]
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length !== 1) return null
  return result.filePaths[0]
}

export async function pickBackupDirectory(window?: BrowserWindow): Promise<string | null> {
  const options = {
    title: '选择备份保存位置',
    properties: ['openDirectory' as const, 'createDirectory' as const]
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length !== 1) return null
  return result.filePaths[0]
}

export async function pickContentFiles(
  window: BrowserWindow | undefined,
  kind: InstanceContentKind
): Promise<PackFileChoice[]> {
  const config = CONTENT_FILTERS[kind]
  const options = {
    title: config.title,
    properties: ['openFile' as const, 'multiSelections' as const],
    filters: [{ name: config.name, extensions: config.extensions }]
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled) return []
  const extensions = new Set(config.extensions.map((extension) => `.${extension}`))
  return result.filePaths
    .filter((filePath) => extensions.has(extname(filePath).toLowerCase()))
    .slice(0, MAX_CONTENT_FILES)
    .map((filePath) => ({ path: filePath, fileName: basename(filePath) }))
}

export async function pickModpackFiles(
  window: BrowserWindow | undefined
): Promise<PackFileChoice[]> {
  const options = {
    title: '选择整合包缺件',
    properties: ['openFile' as const, 'multiSelections' as const],
    filters: [{ name: '整合包资源文件', extensions: ['jar', 'zip'] }]
  }
  const result = window
    ? await dialog.showOpenDialog(window, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled) return []
  const extensions = new Set(['.jar', '.zip'])
  return result.filePaths
    .filter((filePath) => extensions.has(extname(filePath).toLowerCase()))
    .slice(0, 64)
    .map((filePath) => ({ path: filePath, fileName: basename(filePath) }))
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
