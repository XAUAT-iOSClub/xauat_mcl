import { useRef, type KeyboardEvent } from 'react'
import {
  ChevronUp,
  Download,
  Gamepad2,
  House,
  Layers,
  LoaderCircle,
  Play,
  RotateCcw,
  Settings,
  UserCheck,
  UserRound,
  type IconNode
} from 'lucide'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences, type ActivePage } from '../../contexts/UiPreferencesContext'
import { AppMorphIcon, StaticLucideIcon } from '../ui/AppIcon'

interface DockNavItem {
  id: ActivePage
  label: string
  icon: IconNode
}

const NAV_ITEMS: readonly DockNavItem[] = [
  { id: 'home', label: '首页', icon: House },
  { id: 'instances', label: '版本与整合包', icon: Layers },
  { id: 'settings', label: '设置', icon: Settings }
]

function DockDivider(): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      role="separator"
      aria-orientation="vertical"
      className="mx-1 h-7 w-px shrink-0 bg-[var(--xauat-divider)]"
    />
  )
}

export interface BottomDockProps {
  avatarDataUrl?: string | null
}

export function BottomDock({ avatarDataUrl }: BottomDockProps): React.JSX.Element {
  const {
    activePage,
    setActivePage,
    activeOverlay,
    openOverlay,
    toggleOverlay,
    navigateToInstances
  } = useUiPreferences()
  const { session, activeInstance, game, action, execute, showToast } = useLauncherData()

  const tabRefs = useRef<Map<ActivePage, HTMLButtonElement>>(new Map())

  const currentSession = session.value
  const isLoggedIn = Boolean(currentSession?.valid && currentSession.accountName)
  const selectedProfile = currentSession?.profiles.find(
    (profile) => profile.id === currentSession.selectedProfileId
  )
  const accountNeedsAttention = Boolean(
    (currentSession?.accountName && !currentSession.valid) ||
    (isLoggedIn && (currentSession?.profiles.length ?? 0) > 1 && !selectedProfile)
  )

  const runState = game.run?.state
  const isStarting = runState === 'starting'
  const isRunning = runState === 'running'
  const isRunFailed =
    runState === 'failed' ||
    (runState === 'exited' && game.run?.exitCode !== undefined && game.run.exitCode !== 0)

  const launchIcon: IconNode = isStarting
    ? LoaderCircle
    : isRunning
      ? Gamepad2
      : isRunFailed
        ? RotateCcw
        : !activeInstance
          ? Download
          : Play

  const launchOrbClass =
    isRunning || isStarting
      ? 'launch-orb-running'
      : isRunFailed
        ? 'launch-orb-error'
        : 'launch-orb-ready'

  const launchLabel = isStarting
    ? '游戏正在启动，点击查看日志'
    : isRunning
      ? '游戏运行中，点击查看状态与日志'
      : !activeInstance
        ? '尚未安装实例，前往导入或创建'
        : isRunFailed
          ? `上次运行异常，点击重新启动 ${activeInstance.name}`
          : `启动 ${activeInstance.name}`

  const launchTooltip = isStarting
    ? '正在启动'
    : isRunning
      ? '运行中'
      : activeInstance
        ? `启动 ${activeInstance.name}`
        : '安装实例'

  const handleLaunchClick = (): void => {
    if (isStarting || isRunning) {
      openOverlay('game-run')
      return
    }
    if (!activeInstance) {
      showToast('info', '请先导入社团整合包或新建一个 MC 版本')
      navigateToInstances('modpacks')
      return
    }
    if (!isLoggedIn || !selectedProfile) {
      showToast('info', isLoggedIn ? '请先选择一个游戏角色' : '请先登录仙建世界社团账号')
      openOverlay('account')
      return
    }
    if (!activeInstance.playable) {
      showToast('error', activeInstance.issue?.message ?? '当前实例暂不可启动，请检查配置')
      navigateToInstances('installed')
      return
    }
    void execute(
      `正在启动 ${activeInstance.name}`,
      () => window.api.instances.launch(activeInstance.id),
      () => game.reload()
    )
  }

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const delta = event.key === 'ArrowRight' ? 1 : -1
    const nextIndex = (index + delta + NAV_ITEMS.length) % NAV_ITEMS.length
    const nextItem = NAV_ITEMS[nextIndex]
    setActivePage(nextItem.id)
    tabRefs.current.get(nextItem.id)?.focus()
  }

  const userTooltip = selectedProfile
    ? `当前角色：${selectedProfile.name}`
    : isLoggedIn
      ? `${currentSession?.accountName}（请选择角色）`
      : '登录仙建世界账号'

  const userShortTooltip = selectedProfile
    ? selectedProfile.name
    : isLoggedIn
      ? '选择角色'
      : '账号登录'

  const accountSelected = activeOverlay === 'account'

  return (
    <footer className="relative z-30 shrink-0 px-6 pb-[18px] pt-1 flex items-center justify-center">
      <div className="glass-dock flex items-center gap-1.5 rounded-[22px] px-2.5 py-2">
        {/* 1. User Account IconButton */}
        <div className="dock-item flex flex-col items-center" data-tooltip={userShortTooltip}>
          <button
            type="button"
            aria-label={userTooltip}
            aria-expanded={accountSelected}
            title={userTooltip}
            data-tour="account"
            onClick={() => toggleOverlay('account')}
            className={`relative flex h-[44px] w-[44px] items-center justify-center overflow-hidden rounded-full transition-[transform,background-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 cursor-pointer ${
              accountNeedsAttention
                ? 'ring-2 ring-warning/85'
                : accountSelected
                  ? 'bg-[var(--xauat-pill-bg)]'
                  : 'surface-tint surface-tint-hover'
            }`}
          >
            {selectedProfile && avatarDataUrl ? (
              <img
                src={avatarDataUrl}
                alt={selectedProfile.name}
                className="h-9 w-9 rounded-full object-cover"
                style={{ imageRendering: 'pixelated' }}
              />
            ) : selectedProfile ? (
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/18 text-[14px] font-semibold text-primary">
                {selectedProfile.name.slice(0, 1).toUpperCase()}
              </span>
            ) : (
              <AppMorphIcon
                icon={isLoggedIn ? UserCheck : UserRound}
                size={20}
                className={isLoggedIn ? 'text-primary' : 'text-secondary-warm'}
              />
            )}
          </button>
        </div>

        <DockDivider />

        {/* 2. Three Route Menu IconButtons */}
        <nav
          role="tablist"
          aria-label="主导航"
          data-tour="nav"
          className="flex items-center gap-1.5"
        >
          {NAV_ITEMS.map((item, index) => {
            const selected = activePage === item.id
            return (
              <div
                key={item.id}
                className="dock-item flex flex-col items-center"
                data-tooltip={item.label}
              >
                <button
                  ref={(node) => {
                    if (node) tabRefs.current.set(item.id, node)
                    else tabRefs.current.delete(item.id)
                  }}
                  type="button"
                  role="tab"
                  data-tour={`tab-${item.id}`}
                  aria-label={item.label}
                  aria-selected={selected}
                  title={item.label}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setActivePage(item.id)}
                  onKeyDown={(event) => handleTabKeyDown(event, index)}
                  className={`flex h-[44px] w-[44px] items-center justify-center rounded-[14px] transition-[transform,background-color,color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 cursor-pointer ${
                    selected
                      ? 'bg-[var(--xauat-pill-bg)] text-primary'
                      : 'text-secondary-warm hover:bg-[var(--xauat-surface-hover)] hover:text-base-content'
                  }`}
                >
                  <StaticLucideIcon icon={item.icon} size={20} />
                </button>
              </div>
            )
          })}
        </nav>

        <DockDivider />

        {/* 3. Game Launch IconButton + Quick Switch Trigger */}
        <div className="dock-item flex flex-col items-center" data-tooltip={launchTooltip}>
          <div className="relative">
            <button
              type="button"
              aria-label={launchLabel}
              title={launchLabel}
              data-tour="launch"
              disabled={action.pending}
              onClick={handleLaunchClick}
              onContextMenu={(event) => {
                event.preventDefault()
                toggleOverlay('quick-switch')
              }}
              className={`${launchOrbClass} flex h-[44px] w-[44px] items-center justify-center rounded-full transition-[transform,filter] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 disabled:opacity-65 cursor-pointer`}
            >
              <AppMorphIcon
                icon={launchIcon}
                size={20}
                className={
                  isStarting ? 'animate-spin' : launchIcon === Play ? 'translate-x-0.5' : ''
                }
              />
            </button>

            <button
              type="button"
              aria-label="快速切换实例"
              aria-expanded={activeOverlay === 'quick-switch'}
              title={activeInstance ? `切换实例（当前：${activeInstance.name}）` : '切换实例'}
              onClick={() => toggleOverlay('quick-switch')}
              className="absolute -top-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-[var(--xauat-border-subtle)] bg-[var(--xauat-popover-bg)] text-secondary-warm hover:text-base-content transition-[transform,color] duration-150 hover:-translate-y-0.5 cursor-pointer"
            >
              <StaticLucideIcon icon={ChevronUp} size={11} />
            </button>
          </div>
        </div>
      </div>
    </footer>
  )
}
