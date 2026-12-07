import { useState } from 'react'
import { RotateCcw, SlidersHorizontal } from 'lucide'
import { StaticLucideIcon } from '../components/ui/AppIcon'
import { ActiveInstanceWidget } from '../components/widgets/ActiveInstanceWidget'
import { CommunityStatusWidget } from '../components/widgets/CommunityStatusWidget'
import { OnboardingWidget } from '../components/widgets/OnboardingWidget'
import { HOME_WIDGET_REGISTRY, type HomeWidgetId } from '../components/widgets/registry'
import { SkinCapeWidget } from '../components/widgets/SkinCapeWidget'
import { useUiPreferences } from '../contexts/UiPreferencesContext'

export interface HomePageProps {
  skinDataUrl?: string | null
  capeDataUrl?: string | null
  skinModel?: 'classic' | 'slim'
  loadingTextures?: boolean
}

export function HomePage({
  skinDataUrl,
  capeDataUrl,
  skinModel = 'classic',
  loadingTextures = false
}: HomePageProps): React.JSX.Element {
  const { hiddenWidgets, toggleWidgetVisibility, resetWidgetVisibility } = useUiPreferences()
  const [customizeOpen, setCustomizeOpen] = useState(false)

  const isVisible = (id: HomeWidgetId): boolean => !hiddenWidgets.includes(id)
  const removableWidgets = HOME_WIDGET_REGISTRY.filter((widget) => widget.removable)

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {/* Subtle Top-right Widget Customizer */}
      <div className="mb-2.5 flex items-center justify-end">
        <div className="relative">
          <button
            type="button"
            aria-expanded={customizeOpen}
            onClick={() => setCustomizeOpen((open) => !open)}
            className="glass-dock inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-base-content transition-[opacity] duration-150 hover:opacity-95 cursor-pointer"
          >
            <StaticLucideIcon icon={SlidersHorizontal} size={13} className="text-secondary-warm" />
            <span>自定义小组件</span>
          </button>

          {customizeOpen ? (
            <div
              role="dialog"
              aria-label="自定义首页小组件"
              className="glass-popover absolute right-0 top-10 z-30 w-[264px] p-4 text-base-content"
            >
              <div className="flex items-center justify-between pb-2.5 border-b divider-warm">
                <span className="text-[14px] font-semibold">首页小组件</span>
                {hiddenWidgets.length > 0 ? (
                  <button
                    type="button"
                    onClick={resetWidgetVisibility}
                    className="inline-flex items-center gap-1 text-[13px] text-primary hover:underline cursor-pointer"
                  >
                    <StaticLucideIcon icon={RotateCcw} size={12} />
                    <span>恢复默认</span>
                  </button>
                ) : null}
              </div>

              <ul className="mt-2.5 space-y-2">
                {removableWidgets.map((widget) => {
                  const visible = isVisible(widget.id)
                  return (
                    <li key={widget.id}>
                      <label className="flex items-center justify-between gap-2.5 cursor-pointer py-1">
                        <span className="text-[14px]">{widget.title}</span>
                        <input
                          type="checkbox"
                          checked={visible}
                          onChange={() => toggleWidgetVisibility(widget.id)}
                          className="toggle toggle-sm toggle-primary"
                        />
                      </label>
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}
        </div>
      </div>

      {/* Transparent Widget Grid over Florwyn Wallpaper */}
      <div className="grid flex-1 min-h-0 grid-cols-[minmax(280px,38%)_1fr] gap-4">
        <div className="min-h-0">
          <SkinCapeWidget
            skinDataUrl={skinDataUrl}
            capeDataUrl={capeDataUrl}
            model={skinModel}
            loadingTextures={loadingTextures}
          />
        </div>

        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto warm-scroll pr-1">
          <ActiveInstanceWidget />
          {isVisible('onboarding') ? <OnboardingWidget /> : null}
          {isVisible('community-status') ? <CommunityStatusWidget /> : null}
        </div>
      </div>
    </div>
  )
}
