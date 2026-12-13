import { Bell, Check, Compass, Copy, ExternalLink, Sparkles } from 'lucide'
import { PUBLIC_CONFIG } from '../../../shared/config'
import type { OnboardingStepStatus } from '../../../shared/dto'
import { StaticLucideIcon } from '../components/ui/AppIcon'
import { GlassSheet } from '../components/ui/GlassSheet'
import { Button } from '../components/ui/button'
import { SkinCapeWidget } from '../components/widgets/SkinCapeWidget'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { useUiPreferences } from '../contexts/UiPreferencesContext'

export interface HomePageProps {
  skinDataUrl?: string | null
  capeDataUrl?: string | null
  skinModel?: 'classic' | 'slim'
  loadingTextures?: boolean
}

function getLightGreeting(): string {
  const hour = new Date().getHours()
  if (hour >= 5 && hour < 11) return '早安，阳光正洒进仙建世界'
  if (hour >= 11 && hour < 18) return '午后好，欢迎回到仙建世界'
  return '傍晚好，回来主城看看吧'
}

export function HomePage({
  skinDataUrl,
  capeDataUrl,
  skinModel = 'classic',
  loadingTextures = false
}: HomePageProps): React.JSX.Element {
  const { resolvedTheme, openOverlay, navigateToInstances, navigateToSettings, startTour } =
    useUiPreferences()
  const { activeInstance, onboarding, game, execute, showToast } = useLauncherData()

  const isDark = resolvedTheme === 'dark'
  const greeting = isDark ? '夜色渐深，主城的灯笼还亮着' : getLightGreeting()

  const primaryServer = PUBLIC_CONFIG.servers[0]
  const isGameRunning = game.run?.state === 'running' || game.run?.state === 'starting'

  const onboardingValue = onboarding.value
  const pendingSteps = onboardingValue
    ? onboardingValue.steps.filter((step) => step.status !== 'complete')
    : []
  const needsOnboarding = Boolean(onboardingValue && pendingSteps.length > 0)

  const handleCopyServer = (): void => {
    if (!primaryServer) return
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(primaryServer.ip).then(
        () => showToast('success', `已复制服务器地址：${primaryServer.ip}`),
        () => showToast('info', `服务器地址：${primaryServer.ip}`)
      )
      return
    }
    showToast('info', `服务器地址：${primaryServer.ip}`)
  }

  const handleOnboardingAction = (step: OnboardingStepStatus): void => {
    switch (step.action) {
      case 'login':
        openOverlay('account')
        break
      case 'open-skin-site':
        void execute('已打开皮肤站', () => window.api.app.openLink('skinSite'))
        break
      case 'install-java':
      case 'choose-java':
        navigateToSettings('game-java')
        break
      case 'import-local':
      case 'install-featured':
        navigateToInstances('list')
        break
      default:
        startTour()
        break
    }
  }

  return (
    <div className="xauat-card-enter relative flex h-full min-h-0 gap-4">
      {/* 左半客厅主区：顶部昼夜问候 + 底部精简社团卡片 */}
      <div className="flex flex-1 min-w-0 min-h-0 flex-col justify-between py-2 pl-1">
        {/* 顶部问候与轻量胶囊 */}
        <section className="max-w-[540px] space-y-3 pt-1">
          <h1 className="hero-greeting-shadow text-[28px] leading-[1.24] font-semibold tracking-tight text-foreground">
            {greeting}
          </h1>

          <div className="flex flex-wrap items-center gap-2">
            {isGameRunning ? (
              <button
                type="button"
                onClick={() => openOverlay('game-run')}
                className="glass-dock inline-flex h-8 items-center gap-2 rounded-full border-0 px-3.5 text-[12.5px] font-medium text-foreground transition-[transform,opacity] duration-150 hover:opacity-95 cursor-pointer"
              >
                <span>
                  {game.run?.state === 'starting' ? '正在启动' : '正在游玩'}
                  {activeInstance ? ` · ${activeInstance.name}` : ''}
                </span>
              </button>
            ) : null}

            {needsOnboarding && onboardingValue ? (
              <button
                type="button"
                onClick={() => {
                  if (pendingSteps[0]) handleOnboardingAction(pendingSteps[0])
                }}
                className="glass-dock inline-flex h-8 items-center gap-1.5 rounded-full border-0 px-3 text-[12.5px] font-medium text-secondary-warm hover:text-foreground transition-[color,opacity] duration-150 cursor-pointer"
              >
                <StaticLucideIcon icon={Sparkles} size={13} className="text-primary" />
                <span className="tabular-nums">
                  入服准备 {onboardingValue.completed}/{onboardingValue.total}
                </span>
              </button>
            ) : null}
          </div>
        </section>

        {/* 底部社团驿站 / 入服指引卡片 */}
        <section aria-label="首页快捷卡片" className="max-w-[340px]">
          <GlassSheet
            variant="widget"
            className="flex flex-col justify-between gap-3 p-4 min-h-[140px]"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold tracking-tight">
                {needsOnboarding ? '入服准备' : '社团驿站'}
              </h2>
              <StaticLucideIcon
                icon={needsOnboarding ? Compass : Bell}
                size={15}
                className="text-primary shrink-0"
              />
            </div>

            {needsOnboarding && onboardingValue ? (
              <div className="space-y-1.5">
                {onboardingValue.steps.slice(0, 3).map((step) => {
                  const done = step.status === 'complete'
                  return (
                    <button
                      key={step.id}
                      type="button"
                      disabled={done}
                      onClick={() => handleOnboardingAction(step)}
                      className={`flex w-full items-center justify-between gap-2 rounded-[10px] px-2 py-1 text-left text-[12.5px] transition-[background-color] duration-150 ${
                        done
                          ? 'text-secondary-warm/80 cursor-default'
                          : 'text-foreground surface-tint-hover cursor-pointer'
                      }`}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                            done
                              ? 'bg-success/20 text-success'
                              : 'bg-[var(--xauat-pill-bg)] text-primary'
                          }`}
                        >
                          {done ? (
                            <StaticLucideIcon icon={Check} size={10} strokeWidth={3} />
                          ) : null}
                        </span>
                        <span className={`truncate ${done ? 'line-through' : ''}`}>
                          {step.label}
                        </span>
                      </span>
                      {!done ? (
                        <span className="shrink-0 text-[11.5px] font-medium text-primary">
                          前往
                        </span>
                      ) : null}
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="space-y-2.5">
                <p className="text-[12.5px] leading-relaxed text-secondary-warm">
                  西安建筑科技大学 MC 社专属客户端，环境与认证已为你预置妥当。
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant="subtle"
                    size="xs"
                    type="button"
                    onClick={() =>
                      void execute('已打开皮肤站', () => window.api.app.openLink('skinSite'))
                    }
                    className="gap-1"
                  >
                    <span>皮肤站</span>
                    <StaticLucideIcon icon={ExternalLink} size={11} />
                  </Button>
                  <Button
                    variant="subtle"
                    size="xs"
                    type="button"
                    onClick={startTour}
                    className="gap-1"
                  >
                    <StaticLucideIcon icon={Compass} size={12} />
                    <span>新手引导</span>
                  </Button>
                </div>
              </div>
            )}
          </GlassSheet>
        </section>
      </div>

      {/* 右半开放式 3D 角色立绘 */}
      <div className="h-full min-h-0 w-[clamp(210px,28%,270px)] shrink-0">
        <SkinCapeWidget
          skinDataUrl={skinDataUrl}
          capeDataUrl={capeDataUrl}
          model={skinModel}
          loadingTextures={loadingTextures}
        />
      </div>
    </div>
  )
}
