import { useCallback } from 'react'
import type {
  ContentImportResult,
  InstalledModInfo,
  ResourcePackInfo,
  ShaderPackImportResult,
  ShaderPackInfo
} from '../../../shared/dto'
import type { IpcResult } from '../../../shared/ipc'
import { useIpcQuery, type IpcQuery } from './useIpcQuery'

function empty<T>(): Promise<IpcResult<T[]>> {
  return Promise.resolve({ ok: true, value: [] })
}

export function describeContentImport(
  result: ContentImportResult,
  noun: string
): { kind: 'success' | 'info'; text: string } {
  const parts: string[] = []
  if (result.imported.length > 0) parts.push(`已导入 ${result.imported.length} 个${noun}`)
  if (result.skipped.length > 0) parts.push(`跳过 ${result.skipped.length} 个文件`)
  if (parts.length === 0) parts.push('没有可导入的文件')
  return { kind: result.imported.length > 0 ? 'success' : 'info', text: parts.join('，') }
}

export function describeShaderPackImport(result: ShaderPackImportResult): {
  kind: 'success' | 'info' | 'warning'
  text: string
} {
  const summary = describeContentImport(result, '光影包')
  if (result.warnings.length === 0) return summary
  const names = result.warnings.map((warning) => warning.fileName).join('、')
  return {
    kind: 'warning',
    text: `${summary.text}；${names} 含计算着色器，macOS 上 Iris 无法加载（需要 OpenGL 4.3），文件已保留`
  }
}

export function useInstanceMods(instanceId: string): IpcQuery<InstalledModInfo[]> {
  const loader = useCallback(
    () => (instanceId ? window.api.instances.listMods(instanceId) : empty<InstalledModInfo>()),
    [instanceId]
  )
  return useIpcQuery(loader)
}

export function useInstanceResourcePacks(instanceId: string): IpcQuery<ResourcePackInfo[]> {
  const loader = useCallback(
    () =>
      instanceId ? window.api.instances.listResourcePacks(instanceId) : empty<ResourcePackInfo>(),
    [instanceId]
  )
  return useIpcQuery(loader)
}

export function useInstanceShaderPacks(instanceId: string): IpcQuery<ShaderPackInfo[]> {
  const loader = useCallback(
    () => (instanceId ? window.api.instances.listShaderPacks(instanceId) : empty<ShaderPackInfo>()),
    [instanceId]
  )
  return useIpcQuery(loader)
}
