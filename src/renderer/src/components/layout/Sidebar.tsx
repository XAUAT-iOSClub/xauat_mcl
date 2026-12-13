import { useRef, type KeyboardEvent } from 'react'
import {
  ChevronsUpDown,
  Download,
  Gamepad2,
  House,
  Layers,
  LoaderCircle,
  Moon,
  Play,
  RotateCcw,
  Settings,
  Sun,
  UserCheck,
  UserRound,
  type IconNode
} from 'lucide'
import brandLogoUrl from '../../assets/brand/logo.jpeg'
import { LOADER_LABELS } from '../../../../shared/dto'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences, type ActivePage } from '../../contexts/UiPreferencesContext'
import { AppMorphIcon, StaticLucideIcon } from '../ui/AppIcon'

interface SidebarNavItem {
  id: ActivePage
  label: string
  icon: IconNode
}

const NAV_ITEMS: readonly SidebarNavItem[] = [
  { id: 'home', label: '首页', icon: House },
  { id: 'instances', label: '版本与整合包', icon: Layers },
  { id: 'settings', label: '设置', icon: Settings }
]

export interface SidebarProps {
  avatarDataUrl?: string | null
}

export function Sidebar({ avatarDataUrl }: SidebarProps): React.JSX.Element {
  const {
    resolvedTheme,
    setThemeMode,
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

  const launchText = isStarting
    ? '正在启动…'
    : isRunning
      ? '游戏运行中'
      : !activeInstance
        ? '安装整合包'
        : isRunFailed
          ? '重新启动'
          : '启动游戏'

  const launchAriaLabel = isStarting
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
      navigateToInstances('list')
      return
    }
    if (!isLoggedIn || !selectedProfile) {
      showToast('info', isLoggedIn ? '请先选择一个游戏角色' : '请先登录仙建世界社团账号')
      openOverlay('account')
      return
    }
    if (!activeInstance.playable) {
      showToast('error', activeInstance.issue?.message ?? '当前实例暂不可启动，请检查配置')
      navigateToInstances('list')
      return
    }
    void execute(
      `正在启动 ${activeInstance.name}`,
      () => window.api.instances.launch(activeInstance.id),
      () => game.reload()
    )
  }

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const delta = event.key === 'ArrowDown' ? 1 : -1
    const nextIndex = (index + delta + NAV_ITEMS.length) % NAV_ITEMS.length
    const nextItem = NAV_ITEMS[nextIndex]
    setActivePage(nextItem.id)
    tabRefs.current.get(nextItem.id)?.focus()
  }

  const accountTitle = selectedProfile
    ? selectedProfile.name
    : isLoggedIn
      ? (currentSession?.accountName ?? '请选择角色')
      : '登录社团账号'

  const accountSubtitle = accountNeedsAttention
    ? currentSession?.valid
      ? '待选择角色'
      : '会话已过期'
    : isLoggedIn
      ? '已登录'
      : '点击登录皮肤站'

  const accountSelected = activeOverlay === 'account'
  const quickSwitchOpen = activeOverlay === 'quick-switch'
  const isDark = resolvedTheme === 'dark'

  return (
    <aside
      aria-label="主侧边栏"
      className="glass-dock relative z-20 flex h-full w-[236px] shrink-0 flex-col justify-between p-3.5 text-foreground"
    >
      <div className="flex flex-col gap-3.5 min-h-0">
        {/* 1. 品牌与昼夜切换 */}
        <div className="flex items-center justify-between gap-2 px-1 pt-0.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src={brandLogoUrl}
              alt="仙建世界"
              className="h-8 w-8 shrink-0 rounded-[10px] object-cover shadow-xs"
              draggable={false}
            />
            <div className="min-w-0">
              <div className="text-[15px] font-semibold tracking-tight truncate leading-tight">
                仙建世界
              </div>
            </div>
          </div>

          <button
            type="button"
            aria-label={isDark ? '切换到午后花房（亮色）' : '切换到炉火木屋（暗色）'}
            data-tip={isDark ? '切到亮色' : '切到暗色'}
            onClick={() => setThemeMode(isDark ? 'light' : 'dark')}
            className="tip tip-right flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-secondary-warm surface-tint surface-tint-hover hover:text-foreground transition-[background-color,color,transform] duration-150 cursor-pointer"
          >
            <StaticLucideIcon icon={isDark ? Sun : Moon} size={15} />
          </button>
        </div>

        {/* 2. 玩家小名片 */}
        <button
          type="button"
          aria-label={
            selectedProfile ? `当前角色：${selectedProfile.name}，管理账号` : '登录仙建世界账号'
          }
          aria-expanded={accountSelected}
          data-tour="account"
          onClick={() => toggleOverlay('account')}
          className={`group flex w-full items-center gap-3 rounded-[16px] p-2.5 text-left transition-[background-color,transform] duration-150 cursor-pointer ${
            accountNeedsAttention
              ? 'bg-warning/14 hover:bg-warning/20'
              : accountSelected
                ? 'bg-[var(--xauat-pill-bg)]'
                : 'surface-tint surface-tint-hover'
          }`}
        >
          <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-[12px] bg-primary/14">
            {selectedProfile && avatarDataUrl ? (
              <img
                src={avatarDataUrl}
                alt={selectedProfile.name}
                className="h-10 w-10 rounded-[12px] object-cover"
                style={{ imageRendering: 'pixelated' }}
              />
            ) : selectedProfile ? (
              <span className="text-[15px] font-semibold text-primary">
                {selectedProfile.name.slice(0, 1).toUpperCase()}
              </span>
            ) : (
              <AppMorphIcon
                icon={isLoggedIn ? UserCheck : UserRound}
                size={19}
                className={isLoggedIn ? 'text-primary' : 'text-secondary-warm'}
              />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold truncate leading-snug">{accountTitle}</div>
            <div className="mt-0.5 text-[12px] text-secondary-warm truncate">{accountSubtitle}</div>
          </div>
        </button>

        {/* 3. 主导航列表 */}
        <nav
          role="tablist"
          aria-orientation="vertical"
          aria-label="主导航"
          data-tour="nav"
          className="flex flex-col gap-1"
        >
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
                className={`flex h-10 w-full items-center gap-3 rounded-[13px] px-3 text-[14px] font-medium transition-[background-color,color,transform] duration-150 cursor-pointer ${
                  selected
                    ? 'bg-[var(--xauat-pill-bg)] text-primary'
                    : 'text-secondary-warm hover:bg-[var(--xauat-surface-hover)] hover:text-foreground'
                }`}
              >
                <StaticLucideIcon
                  icon={item.icon}
                  size={17}
                  className={selected ? 'text-primary' : 'text-secondary-warm'}
                />
                <span className="truncate">{item.label}</span>
              </button>
            )
          })}
        </nav>
      </div>

      {/* 4. 底部实例选择与一键启动 */}
      <div className="mt-4 flex flex-col gap-2.5 border-t border-[var(--xauat-divider)] pt-3">
        <button
          type="button"
          aria-label="快速切换实例"
          aria-expanded={quickSwitchOpen}
          onClick={() => toggleOverlay('quick-switch')}
          className={`flex w-full items-center justify-between gap-2 rounded-[13px] px-3 py-2 text-left transition-[background-color] duration-150 cursor-pointer ${
            quickSwitchOpen ? 'bg-[var(--xauat-pill-bg)]' : 'surface-tint surface-tint-hover'
          }`}
        >
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium truncate">
              {activeInstance ? activeInstance.name : '尚未安装实例'}
            </div>
            <div className="mt-0.5 text-[11px] text-secondary-warm truncate tabular-nums">
              {activeInstance
                ? `MC ${activeInstance.minecraftVersion} · ${LOADER_LABELS[activeInstance.loader.type]}`
                : '点击前往导入或创建'}
            </div>
          </div>
          <StaticLucideIcon
            icon={ChevronsUpDown}
            size={14}
            className="shrink-0 text-secondary-warm"
          />
        </button>

        <button
          type="button"
          aria-label={launchAriaLabel}
          data-tour="launch"
          disabled={action.pending}
          onClick={handleLaunchClick}
          onContextMenu={(event) => {
            event.preventDefault()
            toggleOverlay('quick-switch')
          }}
          className={`${launchOrbClass} flex h-11 w-full items-center justify-center gap-2 rounded-[14px] px-4 text-[14px] font-semibold tracking-wide transition-[transform,box-shadow,filter] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-0.5 disabled:opacity-65 cursor-pointer`}
        >
          <AppMorphIcon icon={launchIcon} size={17} className={isStarting ? 'animate-spin' : ''} />
          <span>{launchText}</span>
        </button>
      </div>
    </aside>
  )
}
