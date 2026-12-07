import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent
} from 'react'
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

  const navContainerRef = useRef<HTMLDivElement | null>(null)
  const tabRefs = useRef<Map<ActivePage, HTMLButtonElement>>(new Map())
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null)

  const measureNav = useCallback(() => {
    const activeTab = tabRefs.current.get(activePage)
    if (!activeTab) return
    setIndicator({
      left: activeTab.offsetLeft,
      width: activeTab.offsetWidth
    })
  }, [activePage])

  useLayoutEffect(() => {
    measureNav()
  }, [measureNav])

  useEffect(() => {
    const container = navContainerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measureNav())
    observer.observe(container)
    for (const button of tabRefs.current.values()) {
      observer.observe(button)
    }
    return () => observer.disconnect()
  }, [measureNav])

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

  return (
    <footer className="relative z-30 shrink-0 px-6 pb-[18px] pt-1 flex items-center justify-center">
      <div className="flex items-center gap-4">
        {/* Left: User Login / Profile Switch Circular Orb */}
        <div className="relative">
          <button
            type="button"
            aria-label={userTooltip}
            aria-expanded={activeOverlay === 'account'}
            title={userTooltip}
            data-tour="account"
            onClick={() => toggleOverlay('account')}
            className={`glass-orb relative flex h-[56px] w-[56px] items-center justify-center overflow-hidden transition-[transform,box-shadow] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 active:translate-y-0 cursor-pointer ${
              accountNeedsAttention
                ? 'ring-2 ring-warning/85 ring-offset-2 ring-offset-transparent'
                : activeOverlay === 'account'
                  ? 'ring-2 ring-primary/65'
                  : ''
            }`}
          >
            {selectedProfile && avatarDataUrl ? (
              <img
                src={avatarDataUrl}
                alt={selectedProfile.name}
                className="h-9 w-9 rounded-[10px] object-cover"
                style={{ imageRendering: 'pixelated' }}
              />
            ) : selectedProfile ? (
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/18 text-[15px] font-semibold text-primary">
                {selectedProfile.name.slice(0, 1).toUpperCase()}
              </span>
            ) : (
              <AppMorphIcon
                icon={isLoggedIn ? UserCheck : UserRound}
                size={22}
                className={isLoggedIn ? 'text-primary' : 'text-secondary-warm'}
              />
            )}
          </button>
        </div>

        {/* Center: Rounded-Rectangle Navigation Capsule */}
        <nav
          ref={navContainerRef}
          role="tablist"
          aria-label="主导航"
          data-tour="nav"
          className="glass-dock relative flex h-[56px] items-center p-1.5"
        >
          {indicator && indicator.width > 0 ? (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1.5 bottom-1.5 left-0 rounded-[14px] border transition-[transform,width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
              style={{
                width: `${indicator.width}px`,
                transform: `translateX(${indicator.left}px)`,
                backgroundColor: 'var(--xauat-pill-bg)',
                borderColor: 'var(--xauat-pill-border)'
              }}
            />
          ) : null}

          {NAV_ITEMS.map((item, index) => {
            const selected = activePage === item.id
            return (
              <button
                key={item.id}
                ref={(node) => {
                  if (node) tabRefs.current.set(item.id, node)
                  else tabRefs.current.delete(item.id)
                }}
                type="button"
                role="tab"
                data-tour={`tab-${item.id}`}
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActivePage(item.id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                className={`relative z-10 flex h-[44px] items-center gap-2 rounded-[14px] px-4 max-[980px]:px-3 text-[14px] font-medium whitespace-nowrap transition-[color] duration-150 cursor-pointer ${
                  selected ? 'text-base-content' : 'text-secondary-warm hover:text-base-content'
                }`}
              >
                <StaticLucideIcon
                  icon={item.icon}
                  size={18}
                  className={selected ? 'text-primary' : undefined}
                />
                <span>{item.label}</span>
              </button>
            )
          })}
        </nav>

        {/* Right: Game Launch Circular Orb + Quick Switch Trigger */}
        <div className="relative flex items-center">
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
            className={`${launchOrbClass} relative flex h-[56px] w-[56px] items-center justify-center rounded-full transition-[transform,box-shadow,filter] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-65 cursor-pointer`}
          >
            <AppMorphIcon
              icon={launchIcon}
              size={22}
              className={isStarting ? 'animate-spin' : launchIcon === Play ? 'translate-x-0.5' : ''}
            />
          </button>

          <button
            type="button"
            aria-label="快速切换实例"
            aria-expanded={activeOverlay === 'quick-switch'}
            title={activeInstance ? `切换实例（当前：${activeInstance.name}）` : '切换实例'}
            onClick={() => toggleOverlay('quick-switch')}
            className="glass-orb -ml-2.5 -mt-8 flex h-6 w-6 items-center justify-center text-secondary-warm hover:text-base-content transition-[transform,color] duration-150 hover:-translate-y-0.5 cursor-pointer"
          >
            <StaticLucideIcon icon={ChevronUp} size={13} />
          </button>
        </div>
      </div>
    </footer>
  )
}
