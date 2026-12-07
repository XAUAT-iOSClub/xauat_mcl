import { Check, RotateCw, X } from 'lucide'
import type { TaskSnapshot } from '../../../../shared/dto'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { AppMorphIcon, StaticLucideIcon } from '../ui/AppIcon'
import {
  SOURCE_LABELS,
  TASK_STAGE_LABELS,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS
} from './taskLabels'

function formatProgressText(task: TaskSnapshot): string {
  if (typeof task.progress.percent === 'number') {
    return `${Math.round(task.progress.percent)}%`
  }
  if (typeof task.progress.totalFiles === 'number' && task.progress.totalFiles > 0) {
    return `${task.progress.completedFiles}/${task.progress.totalFiles} 文件`
  }
  if (task.status === 'succeeded') return '已完成'
  return TASK_STAGE_LABELS[task.stage]
}

export function TaskCenterPopover(): React.JSX.Element | null {
  const { activeOverlay, closeOverlay } = useUiPreferences()
  const { tasks, action, execute } = useLauncherData()

  if (activeOverlay !== 'tasks') return null

  const list = tasks.tasks ?? []

  return (
    <div
      role="dialog"
      aria-label="后台任务队列"
      className="glass-popover fixed top-11 right-6 z-40 w-[380px] max-w-[calc(100vw-48px)] p-4 text-base-content"
    >
      <div className="flex items-center justify-between pb-3 border-b divider-warm">
        <h2 className="text-[15px] font-semibold">后台任务</h2>
        <button
          type="button"
          onClick={closeOverlay}
          aria-label="关闭任务面板"
          className="rounded-full p-1 text-secondary-warm hover:text-base-content surface-tint-hover cursor-pointer"
        >
          <StaticLucideIcon icon={X} size={15} />
        </button>
      </div>

      {tasks.error ? (
        <p role="alert" className="mt-3 text-[13px] text-error">
          {tasks.error}
        </p>
      ) : null}

      {list.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-secondary-warm">当前没有后台任务</p>
      ) : (
        <ul className="mt-3 space-y-2.5 max-h-[340px] overflow-y-auto warm-scroll pr-1">
          {list.map((task) => {
            const isActive = task.status === 'queued' || task.status === 'running'
            const canRetry = task.status === 'failed' || task.status === 'cancelled'
            const hasPercent = typeof task.progress.percent === 'number'
            return (
              <li
                key={task.id}
                className="rounded-[14px] surface-tint p-3 space-y-2 border border-transparent"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium truncate">
                      {task.target.instanceName || TASK_TYPE_LABELS[task.type]}
                    </div>
                    <div className="text-[13px] text-secondary-warm flex flex-wrap items-center gap-x-1.5">
                      <span>{TASK_TYPE_LABELS[task.type]}</span>
                      <span>·</span>
                      <span>
                        {isActive ? TASK_STAGE_LABELS[task.stage] : TASK_STATUS_LABELS[task.status]}
                      </span>
                      {task.source ? (
                        <>
                          <span>·</span>
                          <span>{SOURCE_LABELS[task.source]}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[13px] font-medium tabular-nums text-secondary-warm">
                      {formatProgressText(task)}
                    </span>
                    {isActive ? (
                      <button
                        type="button"
                        disabled={action.pending}
                        aria-label="取消任务"
                        title="取消任务"
                        onClick={() =>
                          void execute(
                            '已请求取消任务',
                            () => window.api.tasks.cancel(task.id),
                            tasks.reload
                          )
                        }
                        className="rounded-full p-1 text-secondary-warm hover:text-error surface-tint-hover cursor-pointer"
                      >
                        <AppMorphIcon icon={X} size={15} />
                      </button>
                    ) : canRetry ? (
                      <button
                        type="button"
                        disabled={action.pending}
                        aria-label="重试任务"
                        title="重试任务"
                        onClick={() =>
                          void execute(
                            '已重新提交任务',
                            () => window.api.tasks.retry(task.id),
                            tasks.reload
                          )
                        }
                        className="rounded-full p-1 text-primary hover:bg-primary/12 cursor-pointer"
                      >
                        <AppMorphIcon icon={RotateCw} size={15} />
                      </button>
                    ) : task.status === 'succeeded' ? (
                      <AppMorphIcon icon={Check} size={15} className="text-success" />
                    ) : null}
                  </div>
                </div>

                {isActive ? (
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-base-300/70">
                    {hasPercent ? (
                      <div
                        className="xauat-progress-shimmer h-full rounded-full bg-accent transition-[width] duration-300 ease-out"
                        style={{
                          width: `${Math.min(100, Math.max(0, task.progress.percent ?? 0))}%`
                        }}
                      />
                    ) : (
                      <div className="xauat-progress-indeterminate h-full rounded-full bg-accent/85" />
                    )}
                  </div>
                ) : null}

                {task.error ? (
                  <p role="alert" className="text-[13px] text-error break-words">
                    {task.error.message}
                  </p>
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
