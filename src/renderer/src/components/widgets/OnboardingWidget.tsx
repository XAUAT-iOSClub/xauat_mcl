import { CheckCircle2, ChevronDown, ChevronUp, Circle } from 'lucide'
import type { OnboardingStepStatus } from '../../../../shared/dto'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { StaticLucideIcon } from '../ui/AppIcon'
import { GlassSheet } from '../ui/GlassSheet'

export function OnboardingWidget(): React.JSX.Element {
  const { onboarding, action, execute, refreshAll, tasks } = useLauncherData()
  const {
    onboardingForceOpen,
    setOnboardingForceOpen,
    openOverlay,
    navigateToInstances,
    navigateToSettings
  } = useUiPreferences()

  const status = onboarding.value
  const allComplete = Boolean(status && status.completed >= status.total && status.total > 0)
  const expanded = !allComplete || onboardingForceOpen

  const handleStepAction = (step: OnboardingStepStatus): void => {
    switch (step.action) {
      case 'install-java':
        void execute(
          '已创建 Java 安装任务',
          () => window.api.java.install(),
          () => tasks.reload()
        )
        break
      case 'choose-java':
        navigateToSettings('game-java')
        break
      case 'open-skin-site':
        void execute('已打开皮肤站', () => window.api.app.openLink('skinSite'))
        break
      case 'login':
        openOverlay('account')
        break
      case 'import-local':
        navigateToInstances('modpacks')
        break
      case 'install-featured':
        void execute(
          '已创建社团整合包安装任务',
          () => window.api.instances.installFeatured(),
          () => tasks.reload()
        )
        break
      default:
        break
    }
  }

  const actionLabel = (step: OnboardingStepStatus): string => {
    switch (step.action) {
      case 'install-java':
        return '安装 Java'
      case 'choose-java':
        return '选择 Java'
      case 'open-skin-site':
        return '打开皮肤站'
      case 'login':
        return '去登录'
      case 'import-local':
        return '导入整合包'
      case 'install-featured':
        return '安装社团包'
      default:
        return '处理'
    }
  }

  return (
    <GlassSheet variant="widget" className="p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <h2 className="text-[16px] font-semibold tracking-tight">首启入服清单</h2>
          {status ? (
            <span className="text-[13px] text-secondary-warm tabular-nums">
              {status.completed}/{status.total}
            </span>
          ) : null}
        </div>
        {allComplete ? (
          <button
            type="button"
            onClick={() => setOnboardingForceOpen(!onboardingForceOpen)}
            className="inline-flex items-center gap-1 text-[13px] font-medium text-secondary-warm hover:text-base-content cursor-pointer"
          >
            <span>{expanded ? '收起' : '展开'}</span>
            <StaticLucideIcon icon={expanded ? ChevronUp : ChevronDown} size={14} />
          </button>
        ) : null}
      </div>

      {onboarding.error ? (
        <p role="alert" className="mt-2.5 text-[13px] text-error">
          {onboarding.error}
        </p>
      ) : null}

      {!expanded && allComplete ? (
        <p className="mt-2 text-[13px] text-secondary-warm flex items-center gap-1.5">
          <StaticLucideIcon icon={CheckCircle2} size={15} className="text-success shrink-0" />
          <span>入服准备工作已全部完成，点击右下角即可启动游戏。</span>
        </p>
      ) : status ? (
        <ul className="mt-3 divide-y divider-warm">
          {status.steps.map((step) => {
            const done = step.status === 'complete'
            return (
              <li
                key={step.id}
                className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <StaticLucideIcon
                    icon={done ? CheckCircle2 : Circle}
                    size={16}
                    className={`shrink-0 ${done ? 'text-success' : 'text-secondary-warm'}`}
                  />
                  <span
                    className={`text-[14px] truncate ${
                      done ? 'text-secondary-warm line-through' : 'text-base-content font-medium'
                    }`}
                  >
                    {step.label}
                  </span>
                </div>

                {!done ? (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {step.action ? (
                      <button
                        type="button"
                        disabled={action.pending}
                        onClick={() => handleStepAction(step)}
                        className="rounded-[9px] px-2.5 py-1 text-[13px] font-medium text-primary hover:bg-primary/12 transition-[background-color] duration-150 cursor-pointer"
                      >
                        {actionLabel(step)}
                      </button>
                    ) : null}
                    {step.id === 'registration' ? (
                      <button
                        type="button"
                        disabled={action.pending}
                        onClick={() =>
                          void execute(
                            '已确认完成皮肤站注册',
                            () => window.api.onboarding.confirmManualStep('registration'),
                            refreshAll
                          )
                        }
                        className="rounded-[9px] px-2.5 py-1 text-[13px] font-medium surface-tint surface-tint-hover text-base-content transition-[background-color] duration-150 cursor-pointer"
                      >
                        我已注册
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : onboarding.loading ? (
        <p className="mt-3 text-[13px] text-secondary-warm">正在检查入服准备状态…</p>
      ) : null}
    </GlassSheet>
  )
}
