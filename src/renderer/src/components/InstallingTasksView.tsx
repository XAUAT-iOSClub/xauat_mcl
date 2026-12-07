import { Download, LoaderCircle, Plus, X } from 'lucide'
import type { TaskSnapshot, TaskStage } from '../../../shared/dto'
import { SOURCE_LABELS, TASK_STAGE_LABELS, TASK_TYPE_LABELS } from './layout/taskLabels'
import { StaticLucideIcon } from './ui/AppIcon'

const PIPELINE_STAGES: Array<{ stage: TaskStage; label: string }> = [
  { stage: 'resolving', label: '解析' },
  { stage: 'downloading', label: '下载' },
  { stage: 'verifying', label: '校验' },
  { stage: 'installing', label: '安装' }
]

const STAGE_RANK: Record<TaskStage, number> = {
  queued: -1,
  resolving: 0,
  downloading: 1,
  verifying: 2,
  installing: 3,
  committing: 3,
  done: 4
}

function formatBytes(bytes: number): string {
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

function formatMetrics(task: TaskSnapshot): string {
  const parts: string[] = []
  if (typeof task.progress.totalFiles === 'number' && task.progress.totalFiles > 0) {
    parts.push(`${task.progress.completedFiles}/${task.progress.totalFiles} 文件`)
  }
  if (typeof task.progress.totalBytes === 'number' && task.progress.totalBytes > 0) {
    parts.push(
      `${formatBytes(task.progress.completedBytes)} / ${formatBytes(task.progress.totalBytes)}`
    )
  } else if (task.progress.completedBytes > 0) {
    parts.push(`已下载 ${formatBytes(task.progress.completedBytes)}`)
  }
  if (task.source) {
    parts.push(SOURCE_LABELS[task.source])
  }
  return parts.join(' · ')
}

function ProgressBar({
  percent,
  heightClass = 'h-1.5'
}: {
  percent?: number
  heightClass?: string
}): React.JSX.Element {
  const hasPercent = typeof percent === 'number'
  const clamped = hasPercent ? Math.min(100, Math.max(0, percent)) : 0
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={hasPercent ? Math.round(clamped) : undefined}
      className={`${heightClass} w-full overflow-hidden rounded-full bg-base-300/65`}
    >
      {hasPercent ? (
        <div
          className="h-full rounded-full bg-primary transition-[width] duration-300 ease-out"
          style={{ width: `${clamped}%` }}
        />
      ) : (
        <div className="xauat-progress-indeterminate h-full rounded-full bg-primary/80" />
      )}
    </div>
  )
}

interface InstallingTasksHeroProps {
  tasks: TaskSnapshot[]
  disabled?: boolean
  onCancel: (taskId: string) => void
  onOpenTaskCenter: () => void
  onCreateAnother: () => void
}

export function InstallingTasksHero({
  tasks,
  disabled,
  onCancel,
  onOpenTaskCenter,
  onCreateAnother
}: InstallingTasksHeroProps): React.JSX.Element {
  return (
    <div className="flex flex-1 min-h-0 flex-col items-center justify-center overflow-y-auto warm-scroll px-6 py-10">
      <div className="w-full max-w-[500px] space-y-8">
        <div className="flex flex-col items-center text-center">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-primary/12 text-primary">
            <StaticLucideIcon icon={Download} size={22} />
          </div>
          <h2 className="text-[24px] font-semibold leading-[1.2] tracking-[-0.374px] text-base-content">
            正在下载并安装游戏实例
          </h2>
          <p className="mt-2 max-w-[380px] text-[14px] leading-[1.5] text-secondary-warm">
            正在拉取游戏核心、加载器与依赖资源，完成后将自动出现在已安装列表中。
          </p>
        </div>

        <ul className="space-y-3" aria-label="正在安装的实例">
          {tasks.map((task) => {
            const hasPercent = typeof task.progress.percent === 'number'
            const rank = STAGE_RANK[task.stage]
            const metrics = formatMetrics(task)
            return (
              <li
                key={task.id}
                className="xauat-card-enter rounded-[18px] border border-[var(--xauat-border-subtle)] bg-[var(--xauat-surface-tint)] px-5 py-4 space-y-3.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <StaticLucideIcon
                        icon={LoaderCircle}
                        size={15}
                        className="animate-spin shrink-0 text-primary"
                      />
                      <span className="truncate text-[16px] font-semibold tracking-tight text-base-content">
                        {task.target.instanceName || TASK_TYPE_LABELS[task.type]}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[13px] text-secondary-warm">
                      <span>{TASK_TYPE_LABELS[task.type]}</span>
                      <span>·</span>
                      <span className="text-primary font-semibold">
                        {TASK_STAGE_LABELS[task.stage]}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[15px] font-semibold tabular-nums text-base-content">
                      {hasPercent ? `${Math.round(task.progress.percent ?? 0)}%` : '准备中'}
                    </span>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`取消 ${task.target.instanceName || '安装任务'}`}
                      title="取消任务"
                      onClick={() => onCancel(task.id)}
                      className="flex h-7 w-7 items-center justify-center rounded-full text-secondary-warm hover:text-error surface-tint-hover cursor-pointer disabled:opacity-45"
                    >
                      <StaticLucideIcon icon={X} size={14} />
                    </button>
                  </div>
                </div>

                <ProgressBar percent={task.progress.percent} heightClass="h-1.5" />

                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[12px]">
                  <div className="flex items-center gap-2">
                    {PIPELINE_STAGES.map((step, index) => {
                      const done = rank > index
                      const active = rank === index
                      return (
                        <span
                          key={step.stage}
                          className={`transition-colors duration-200 ${
                            active
                              ? 'font-semibold text-primary'
                              : done
                                ? 'text-base-content/75'
                                : 'text-secondary-warm/45'
                          }`}
                        >
                          {step.label}
                        </span>
                      )
                    })}
                  </div>
                  {metrics ? (
                    <span className="text-secondary-warm tabular-nums">{metrics}</span>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>

        <div className="flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={onOpenTaskCenter}
            className="btn btn-ghost surface-tint h-9 min-h-0 rounded-full px-5 text-[13px] font-medium text-base-content"
          >
            查看任务队列
          </button>
          <button
            type="button"
            onClick={onCreateAnother}
            className="btn btn-primary h-9 min-h-0 rounded-full px-5 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={Plus} size={14} />
            <span>新建其他版本</span>
          </button>
        </div>
      </div>
    </div>
  )
}

interface InstallingTasksSidebarListProps {
  tasks: TaskSnapshot[]
  onOpenTaskCenter: () => void
}

export function InstallingTasksSidebarList({
  tasks,
  onOpenTaskCenter
}: InstallingTasksSidebarListProps): React.JSX.Element {
  return (
    <div className="mb-3 space-y-2 shrink-0" aria-label="正在下载的实例">
      <div className="flex items-center justify-between px-1 text-[12px] font-semibold text-secondary-warm">
        <span className="inline-flex items-center gap-1.5">
          <StaticLucideIcon icon={LoaderCircle} size={12} className="animate-spin text-primary" />
          <span>正在下载（{tasks.length}）</span>
        </span>
        <button
          type="button"
          onClick={onOpenTaskCenter}
          className="text-primary hover:underline cursor-pointer"
        >
          详情
        </button>
      </div>
      <ul className="space-y-1.5">
        {tasks.map((task) => {
          const hasPercent = typeof task.progress.percent === 'number'
          return (
            <li key={task.id} className="xauat-card-enter">
              <button
                type="button"
                onClick={onOpenTaskCenter}
                className="w-full rounded-[14px] border border-[var(--xauat-border-subtle)] bg-[var(--xauat-surface-tint)] px-3.5 py-2.5 text-left transition-colors duration-150 surface-tint-hover cursor-pointer space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-base-content">
                    <span className="truncate">
                      {task.target.instanceName || TASK_TYPE_LABELS[task.type]}
                    </span>
                  </span>
                  <span className="shrink-0 text-[12px] font-semibold tabular-nums text-primary">
                    {hasPercent
                      ? `${Math.round(task.progress.percent ?? 0)}%`
                      : TASK_STAGE_LABELS[task.stage]}
                  </span>
                </div>
                <ProgressBar percent={task.progress.percent} heightClass="h-1" />
                <div className="flex items-center justify-between gap-2 text-[11px] text-secondary-warm tabular-nums">
                  <span>{TASK_STAGE_LABELS[task.stage]}</span>
                  {typeof task.progress.totalFiles === 'number' && task.progress.totalFiles > 0 ? (
                    <span>
                      {task.progress.completedFiles}/{task.progress.totalFiles} 文件
                    </span>
                  ) : null}
                </div>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
