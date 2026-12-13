import { Check, Layers, Plus } from 'lucide'
import { LOADER_LABELS } from '../../../../shared/dto'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { StaticLucideIcon } from '../ui/AppIcon'
import { Button } from '../ui/button'

export function InstanceQuickSwitch(): React.JSX.Element | null {
  const { activeOverlay, closeOverlay, navigateToInstances } = useUiPreferences()
  const { instances, activeInstance, selectActiveInstance, action } = useLauncherData()

  if (activeOverlay !== 'quick-switch') return null

  const list = instances.value ?? []

  return (
    <div
      role="dialog"
      aria-label="快速切换启动实例"
      className="glass-popover xauat-card-enter fixed bottom-5 left-[268px] z-40 w-[320px] max-w-[calc(100vw-288px)] p-4 text-foreground"
    >
      <div className="flex items-center justify-between pb-2.5">
        <h2 className="text-[15px] font-semibold">切换启动实例</h2>
        <button
          type="button"
          onClick={() => navigateToInstances('list')}
          className="text-[13px] font-medium text-primary hover:underline cursor-pointer"
        >
          管理全部
        </button>
      </div>

      {list.length === 0 ? (
        <div className="py-6 text-center space-y-3">
          <p className="text-[13px] text-secondary-warm">暂无实例</p>
          <Button
            size="sm"
            type="button"
            onClick={() => navigateToInstances('list')}
            className="rounded-full px-4 gap-1.5"
          >
            <StaticLucideIcon icon={Plus} size={15} />
            <span>前往安装</span>
          </Button>
        </div>
      ) : (
        <ul className="mt-2 space-y-0.5 max-h-[240px] overflow-y-auto warm-scroll pr-1">
          {list.map((instance) => {
            const selected = activeInstance?.id === instance.id
            return (
              <li key={instance.id}>
                <button
                  type="button"
                  disabled={action.pending}
                  onClick={() => {
                    void selectActiveInstance(instance.id).then(() => closeOverlay())
                  }}
                  className={`w-full flex items-center justify-between gap-2.5 rounded-[11px] px-3 py-2 text-left transition-[background-color] duration-150 cursor-pointer ${
                    selected ? 'bg-[var(--xauat-pill-bg)]' : 'surface-tint-hover'
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2.5">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        instance.playable ? 'bg-success' : 'bg-warning'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="text-[14px] font-semibold truncate">{instance.name}</div>
                      <div className="text-[13px] text-secondary-warm truncate tabular-nums">
                        MC {instance.minecraftVersion} · {LOADER_LABELS[instance.loader.type]}{' '}
                        {instance.loader.version}
                      </div>
                    </div>
                  </div>
                  {selected ? (
                    <StaticLucideIcon icon={Check} size={16} className="shrink-0 text-primary" />
                  ) : (
                    <StaticLucideIcon
                      icon={Layers}
                      size={15}
                      className="shrink-0 text-secondary-warm opacity-60"
                    />
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
