import { Download, LoaderCircle, Plus, X } from 'lucide'
import type { TaskSnapshot, TaskStage } from '../../../shared/dto'
import {
  formatTaskBytes,
  formatTransferSpeed,
  SOURCE_LABELS,
  TASK_STAGE_LABELS,
  TASK_TYPE_LABELS
} from './layout/taskLabels'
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

function formatMetrics(task: TaskSnapshot): string {
  const parts: string[] = []
  if (typeof task.progress.totalFiles === 'number' && task.progress.totalFiles > 0) {
    parts.push(`${task.progress.completedFiles}/${task.progress.totalFiles} 文件`)
  }
  if (typeof task.progress.totalBytes === 'number' && task.progress.totalBytes > 0) {
    parts.push(
      `${formatTaskBytes(task.progress.completedBytes)} / ${formatTaskBytes(task.progress.totalBytes)}`
    )
  } else if (task.progress.completedBytes > 0) {
    parts.push(`已下载 ${formatTaskBytes(task.progress.completedBytes)}`)
  }
  if (
    task.stage === 'downloading' &&
    typeof task.progress.bytesPerSecond === 'number' &&
    task.progress.bytesPerSecond > 0
  ) {
    parts.push(formatTransferSpeed(task.progress.bytesPerSecond))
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
    <section className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <StaticLucideIcon icon={Download} size={18} className="shrink-0 text-primary" />
          <h2 className="text-[18px] font-semibold tracking-tight text-base-content">
            正在下载并安装游戏实例
          </h2>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenTaskCenter}
            className="btn btn-ghost surface-tint h-8 min-h-0 rounded-full px-3.5 text-[13px] font-medium text-base-content"
          >
            查看任务队列
          </button>
          <button
            type="button"
            onClick={onCreateAnother}
            className="btn btn-primary h-8 min-h-0 rounded-full px-3.5 text-[13px] font-medium gap-1"
          >
            <StaticLucideIcon icon={Plus} size={14} />
            <span>新建其他版本</span>
          </button>
        </div>
      </div>

      <ul className="divide-y divider-warm" aria-label="正在安装的实例">
        {tasks.map((task) => {
          const hasPercent = typeof task.progress.percent === 'number'
          const rank = STAGE_RANK[task.stage]
          const metrics = formatMetrics(task)
          return (
            <li key={task.id} className="xauat-card-enter py-4 first:pt-1 space-y-3">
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
                  <span className="text-[14px] font-semibold tabular-nums text-base-content">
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

              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[13px]">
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
    </section>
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
    <div className="mb-3 pb-3 border-b divider-warm space-y-2 shrink-0" aria-label="正在下载的实例">
      <div className="flex items-center justify-between px-1 text-[13px] font-semibold text-secondary-warm">
        <span className="inline-flex items-center gap-1.5 tabular-nums">
          <StaticLucideIcon icon={LoaderCircle} size={13} className="animate-spin text-primary" />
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
      <ul className="divide-y divider-warm">
        {tasks.map((task) => {
          const hasPercent = typeof task.progress.percent === 'number'
          return (
            <li key={task.id} className="xauat-card-enter">
              <button
                type="button"
                onClick={onOpenTaskCenter}
                className="w-full rounded-[11px] px-2.5 py-2 text-left transition-[background-color] duration-150 surface-tint-hover cursor-pointer space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold text-base-content">
                    <span className="truncate">
                      {task.target.instanceName || TASK_TYPE_LABELS[task.type]}
                    </span>
                  </span>
                  <span className="shrink-0 text-[13px] font-semibold tabular-nums text-primary">
                    {hasPercent
                      ? `${Math.round(task.progress.percent ?? 0)}%`
                      : TASK_STAGE_LABELS[task.stage]}
                  </span>
                </div>
                <ProgressBar percent={task.progress.percent} heightClass="h-1" />
                <div className="flex items-center justify-between gap-2 text-[13px] text-secondary-warm tabular-nums">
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
