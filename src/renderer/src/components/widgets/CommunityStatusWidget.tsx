import { useState } from 'react'
import { Check, Copy, Gamepad2, Server } from 'lucide'
import { PUBLIC_CONFIG } from '../../../../shared/config'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { AppMorphIcon, StaticLucideIcon } from '../ui/AppIcon'
import { GlassSheet } from '../ui/GlassSheet'

export function CommunityStatusWidget(): React.JSX.Element {
  const { game, showToast } = useLauncherData()
  const { openOverlay } = useUiPreferences()
  const [copiedIp, setCopiedIp] = useState<string | null>(null)

  const copyAddress = async (ip: string): Promise<void> => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(ip)
      }
      setCopiedIp(ip)
      showToast('success', `已复制服务器地址：${ip}`)
      window.setTimeout(() => {
        setCopiedIp((current) => (current === ip ? null : current))
      }, 2000)
    } catch {
      showToast('error', `无法访问剪贴板，请手动复制：${ip}`)
    }
  }

  const run = game.run
  const hasRunSummary = Boolean(run)

  return (
    <GlassSheet variant="widget" className="p-5 space-y-3.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[16px] font-semibold tracking-tight">社团服务器</h2>
        <StaticLucideIcon icon={Server} size={16} className="text-secondary-warm" />
      </div>

      <ul className="divide-y divider-warm">
        {PUBLIC_CONFIG.servers.map((server) => {
          const copied = copiedIp === server.ip
          return (
            <li
              key={server.ip}
              className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
            >
              <div className="min-w-0">
                <div className="text-[14px] font-medium text-base-content truncate">
                  {server.name}
                </div>
                <div className="text-[13px] text-secondary-warm truncate">{server.ip}</div>
              </div>
              <button
                type="button"
                aria-label={`复制 ${server.name} 地址`}
                onClick={() => void copyAddress(server.ip)}
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] px-2.5 text-[13px] font-medium surface-tint surface-tint-hover text-base-content transition-[background-color] duration-150 cursor-pointer"
              >
                <AppMorphIcon
                  icon={copied ? Check : Copy}
                  size={14}
                  className={copied ? 'text-success' : 'text-secondary-warm'}
                />
                <span>{copied ? '已复制' : '复制'}</span>
              </button>
            </li>
          )
        })}
      </ul>

      {hasRunSummary && run ? (
        <div className="pt-3 border-t divider-warm flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0 text-[13px]">
            <StaticLucideIcon
              icon={Gamepad2}
              size={15}
              className={`shrink-0 ${
                run.state === 'failed' ||
                (run.state === 'exited' && run.exitCode !== undefined && run.exitCode !== 0)
                  ? 'text-error'
                  : run.state === 'running' || run.state === 'starting'
                    ? 'text-accent'
                    : 'text-secondary-warm'
              }`}
            />
            <span className="truncate text-secondary-warm">
              {run.state === 'starting'
                ? '游戏正在启动…'
                : run.state === 'running'
                  ? '游戏运行中'
                  : run.state === 'failed'
                    ? (run.error?.message ?? '游戏启动失败')
                    : `上次游戏已退出${run.exitCode !== undefined ? `（退出码 ${run.exitCode}）` : ''}`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => openOverlay('game-run')}
            className="shrink-0 text-[13px] font-medium text-primary hover:underline cursor-pointer"
          >
            查看日志
          </button>
        </div>
      ) : null}
    </GlassSheet>
  )
}
