import { Download, Gamepad2, X } from 'lucide'
import type { GameRunState } from '../../../../shared/dto'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { StaticLucideIcon } from '../ui/AppIcon'

const RUN_STATE_LABELS: Record<GameRunState, string> = {
  starting: '正在启动',
  running: '运行中',
  exited: '已退出',
  failed: '启动或运行失败'
}

export function GameRunDialog(): React.JSX.Element | null {
  const { activeOverlay, closeOverlay } = useUiPreferences()
  const { game, instances, action, showToast } = useLauncherData()

  if (activeOverlay !== 'game-run') return null

  const run = game.run
  const matchedInstance = run
    ? (instances.value ?? []).find((item) => item.id === run.instanceId)
    : null

  const handleExportDiagnostics = async (): Promise<void> => {
    try {
      const result = await action.run(() => window.api.diagnostics.export())
      showToast('success', result ? `诊断信息已导出：${result.path}` : '已取消导出')
    } catch {
      // Error surfaced via action.error toast
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/28 backdrop-blur-xs p-6"
      onClick={(event) => {
        if (event.target === event.currentTarget) closeOverlay()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="游戏运行状态与日志"
        className="glass-popover w-full max-w-[680px] max-h-[82vh] flex flex-col p-5 text-base-content"
      >
        <div className="flex items-start justify-between gap-3 pb-3.5 border-b divider-warm">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full surface-tint text-accent">
              <StaticLucideIcon icon={Gamepad2} size={18} />
            </div>
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold truncate">
                {matchedInstance ? matchedInstance.name : '游戏运行状态'}
              </h2>
              <p className="text-[13px] text-secondary-warm tabular-nums">
                {run ? (
                  <>
                    状态：{RUN_STATE_LABELS[run.state]}
                    {run.exitCode !== undefined ? ` · 退出码 ${run.exitCode}` : ''}
                    {run.signal ? ` · 信号 ${run.signal}` : ''}
                  </>
                ) : (
                  '当前没有活跃的游戏进程'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeOverlay}
            aria-label="关闭日志弹窗"
            className="rounded-full p-1.5 text-secondary-warm hover:text-base-content surface-tint-hover cursor-pointer"
          >
            <StaticLucideIcon icon={X} size={16} />
          </button>
        </div>

        {run?.error ? (
          <div
            role="alert"
            className="mt-3 rounded-[12px] bg-error/12 px-3.5 py-2.5 text-[13px] text-error"
          >
            {run.error.message}
          </div>
        ) : null}

        <div className="mt-3 flex-1 min-h-[200px] overflow-auto warm-scroll rounded-[14px] bg-base-200/75 p-3.5 border border-[var(--xauat-border-subtle)]">
          {run?.lastOutput && run.lastOutput.length > 0 ? (
            <pre className="m-0 whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed text-base-content">
              {run.lastOutput.join('\n')}
            </pre>
          ) : (
            <p className="text-[13px] text-secondary-warm">暂无游戏输出日志。</p>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <span className="text-[13px] text-secondary-warm">
            日志已自动脱敏，不包含账号密码与登录令牌。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={action.pending}
              onClick={() => void handleExportDiagnostics()}
              className="btn btn-sm btn-ghost rounded-[10px] gap-1.5 text-[13px]"
            >
              <StaticLucideIcon icon={Download} size={14} />
              <span>导出诊断包</span>
            </button>
            <button
              type="button"
              onClick={closeOverlay}
              className="btn btn-sm btn-primary rounded-[10px] px-4 text-[13px]"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
