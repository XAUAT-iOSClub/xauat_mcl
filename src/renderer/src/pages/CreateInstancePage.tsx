import { ArrowLeft } from 'lucide'
import { InstanceCreateForm } from '../components/InstanceCreateForm'
import { StaticLucideIcon } from '../components/ui/AppIcon'
import { GlassSheet } from '../components/ui/GlassSheet'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { useUiPreferences } from '../contexts/UiPreferencesContext'

export function CreateInstancePage(): React.JSX.Element {
  const { setInstancesView } = useUiPreferences()
  const { instances, tasks, action, showToast } = useLauncherData()

  return (
    <GlassSheet variant="stage" className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b divider-warm shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setInstancesView('list')}
            aria-label="返回版本与整合包"
            className="btn btn-sm btn-ghost surface-tint h-9 min-h-0 rounded-[11px] px-3 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={ArrowLeft} size={15} />
            <span>返回</span>
          </button>
          <h1 className="text-[20px] font-semibold tracking-[-0.02em] truncate">新建 MC 版本</h1>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto warm-scroll px-6 py-8">
        <div className="mx-auto w-full max-w-[720px]">
          <InstanceCreateForm
            autoLoad
            disabled={action.pending}
            onCreated={() => {
              showToast('info', '已创建实例安装任务，正在后台下载')
              tasks.reload()
              instances.reload()
              setInstancesView('list')
            }}
          />
        </div>
      </div>
    </GlassSheet>
  )
}
