import type { ReactNode } from 'react'
import { Activity, Gamepad2, LoaderCircle } from 'lucide'
import brandLogoUrl from '../../assets/brand/logo.jpeg'
import wallpaperDarkUrl from '../../assets/wallpapers/Florwyn-dark.jpg'
import wallpaperXauatUrl from '../../assets/wallpapers/xauat.png'
import wallpaperLightUrl from '../../assets/wallpapers/Florwyn-light.jpg'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { AccountsManagerPopover } from '../AccountsManagerPopover'
import { StaticLucideIcon } from '../ui/AppIcon'
import { ToastBanner } from '../ui/ToastBanner'
import { AccountPopover } from './AccountPopover'
import { BottomDock } from './BottomDock'
import { GameRunDialog } from './GameRunDialog'
import { GuidedTour } from './GuidedTour'
import { InstanceQuickSwitch } from './InstanceQuickSwitch'
import { TaskCenterPopover } from './TaskCenterPopover'
import { getTaskStageLabel } from './taskLabels'

export interface AppShellProps {
  children: ReactNode
  avatarDataUrl?: string | null
}

export function AppShell({ children, avatarDataUrl }: AppShellProps): React.JSX.Element {
  const { resolvedTheme, lightWallpaper, activeOverlay, closeOverlay, toggleOverlay, openOverlay } =
    useUiPreferences()
  const { appInfo, tasks, game, toast, dismissToast, isPreviewMock } = useLauncherData()

  const isMac =
    appInfo.value?.platform === 'darwin' ||
    (appInfo.value === null &&
      typeof navigator !== 'undefined' &&
      /Mac/i.test(navigator.platform || navigator.userAgent))

  const taskList = tasks.tasks ?? []
  const activeTasks = taskList.filter(
    (task) => task.status === 'running' || task.status === 'queued'
  )
  const failedTasks = taskList.filter((task) => task.status === 'failed')
  const primaryTask = activeTasks[0] ?? failedTasks[0] ?? null
  const showTaskPill = activeTasks.length > 0 || failedTasks.length > 0

  const showGamePill =
    game.run !== null &&
    (game.run.state === 'starting' ||
      game.run.state === 'running' ||
      game.run.state === 'failed' ||
      (game.run.state === 'exited' && game.run.exitCode !== undefined && game.run.exitCode !== 0))

  const hasPopoverBackdrop =
    activeOverlay === 'account' ||
    activeOverlay === 'accounts-manager' ||
    activeOverlay === 'quick-switch' ||
    activeOverlay === 'tasks'

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden text-foreground">
      {/* L0 Full-bleed Wallpaper */}
      <div className="stage-wallpaper">
        <img
          src={
            resolvedTheme === 'dark'
              ? wallpaperDarkUrl
              : lightWallpaper === 'xauat'
                ? wallpaperXauatUrl
                : wallpaperLightUrl
          }
          alt=""
          aria-hidden="true"
          className="h-full w-full object-cover select-none"
          draggable={false}
        />
        <div className="stage-wallpaper-scrim" />
      </div>

      {/* Top Lightweight Status Strip */}
      <header
        className={`app-drag relative z-20 flex h-9 shrink-0 items-center justify-between pr-5 ${
          isMac ? 'pl-[84px]' : 'pl-5'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="glass-dock flex h-7 items-center gap-2 rounded-full pl-1.5 pr-3">
            <img
              src={brandLogoUrl}
              alt="仙建世界"
              className="h-4.5 w-4.5 rounded-[5px] object-cover"
              draggable={false}
            />
            <span className="text-[13px] font-semibold tracking-tight text-foreground">
              仙建世界
            </span>
          </div>
          {isPreviewMock ? (
            <span className="glass-dock rounded-full px-2.5 py-0.5 text-[12px] font-medium text-warning">
              预览模拟数据
            </span>
          ) : null}
        </div>

        <div className="app-no-drag flex items-center gap-2">
          {showGamePill && game.run ? (
            <button
              type="button"
              onClick={() => openOverlay('game-run')}
              className="glass-dock flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-foreground transition-[transform,opacity] duration-150 hover:opacity-95 cursor-pointer"
            >
              <StaticLucideIcon
                icon={Gamepad2}
                size={14}
                className={
                  game.run.state === 'failed' ||
                  (game.run.state === 'exited' && (game.run.exitCode ?? 0) !== 0)
                    ? 'text-destructive'
                    : 'text-brand'
                }
              />
              <span>
                {game.run.state === 'starting'
                  ? '正在启动'
                  : game.run.state === 'running'
                    ? '游戏运行中'
                    : '查看游戏日志'}
              </span>
            </button>
          ) : null}

          {showTaskPill && primaryTask ? (
            <button
              type="button"
              aria-expanded={activeOverlay === 'tasks'}
              onClick={() => toggleOverlay('tasks')}
              className="glass-dock flex h-7 items-center gap-2 rounded-full px-3 text-[13px] font-medium text-foreground transition-[transform,opacity] duration-150 hover:opacity-95 cursor-pointer"
            >
              {activeTasks.length > 0 ? (
                <StaticLucideIcon
                  icon={LoaderCircle}
                  size={14}
                  className="animate-spin text-primary"
                />
              ) : (
                <StaticLucideIcon icon={Activity} size={14} className="text-destructive" />
              )}
              <span className="max-w-[140px] truncate">
                {activeTasks.length > 0
                  ? getTaskStageLabel(primaryTask.stage)
                  : `任务失败（${failedTasks.length}）`}
              </span>
              {activeTasks.length > 0 && typeof primaryTask.progress.percent === 'number' ? (
                <span className="tabular-nums text-secondary-warm">
                  {Math.round(primaryTask.progress.percent)}%
                </span>
              ) : null}
            </button>
          ) : null}
        </div>
      </header>

      {/* Upper Page Stage */}
      <main className="relative z-10 flex flex-1 min-h-0 flex-col px-6 pt-2 pb-3 overflow-hidden">
        {children}
      </main>

      {/* Floating Toast above Dock */}
      <div className="pointer-events-none fixed bottom-[86px] left-1/2 z-40 -translate-x-1/2">
        <ToastBanner toast={toast} onDismiss={dismissToast} />
      </div>

      {/* Click-outside dismissal backdrop for popovers */}
      {hasPopoverBackdrop ? (
        <div aria-hidden="true" className="fixed inset-0 z-30" onClick={closeOverlay} />
      ) : null}

      <AccountPopover avatarDataUrl={avatarDataUrl} />
      <AccountsManagerPopover />
      <InstanceQuickSwitch />
      <TaskCenterPopover />
      <GameRunDialog />
      <GuidedTour />

      {/* Bottom Floating Dock */}
      <BottomDock avatarDataUrl={avatarDataUrl} />
    </div>
  )
}
