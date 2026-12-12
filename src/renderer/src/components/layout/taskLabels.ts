import type { TaskSnapshot, TaskStage, TaskStatus, TaskType } from '../../../../shared/dto'

const INSTANCE_INSTALL_TYPES = new Set<TaskType>([
  'create-instance',
  'install-local',
  'install-featured'
])

export function isActiveInstanceInstallTask(task: TaskSnapshot): boolean {
  return (
    INSTANCE_INSTALL_TYPES.has(task.type) && (task.status === 'queued' || task.status === 'running')
  )
}

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  'install-local': '本地整合包安装',
  'install-featured': '社团整合包安装',
  'create-instance': '创建 MC 实例',
  'java-install': '受管 Java 安装',
  'instance-copy': '复制实例',
  'instance-import': '导入实例',
  'instance-backup': '备份实例',
  'instance-restore': '恢复实例',
  'instance-migrate': '迁移存储位置',
  'resource-install': '安装资源',
  'resource-update': '更新资源',
  'modpack-import': '导入整合包',
  'diagnostics-repair': '修复实例文件'
}

export const TASK_STAGE_LABELS: Record<TaskStage, string> = {
  queued: '排队中',
  resolving: '解析依赖',
  downloading: '下载文件',
  verifying: '校验完整性',
  installing: '写入与安装',
  committing: '提交实例',
  done: '已完成',
  'needs-action': '等待用户操作',
  recovering: '恢复中'
}

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  queued: '等待中',
  running: '进行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

export const SOURCE_LABELS: Record<'official' | 'mirror' | 'cache', string> = {
  official: '官方源',
  mirror: '镜像源',
  cache: '本地缓存'
}

export function getTaskStageLabel(stage: TaskStage): string {
  return TASK_STAGE_LABELS[stage]
}

export function formatTaskBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value >= 100 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`
}

export function formatTransferSpeed(bytesPerSecond: number): string {
  return `${formatTaskBytes(bytesPerSecond)}/s`
}
