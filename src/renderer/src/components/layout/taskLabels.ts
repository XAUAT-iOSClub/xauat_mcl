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
  'java-install': '受管 Java 安装'
}

export const TASK_STAGE_LABELS: Record<TaskStage, string> = {
  queued: '排队中',
  resolving: '解析依赖',
  downloading: '下载文件',
  verifying: '校验完整性',
  installing: '写入与安装',
  committing: '提交实例',
  done: '已完成'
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
