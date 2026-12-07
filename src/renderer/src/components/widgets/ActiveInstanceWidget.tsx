import { AlertTriangle, CheckCircle2, FolderUp, PackagePlus, SlidersHorizontal } from 'lucide'
import { PUBLIC_CONFIG } from '../../../../shared/config'
import { LOADER_LABELS } from '../../../../shared/dto'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { StaticLucideIcon } from '../ui/AppIcon'
import { GlassSheet } from '../ui/GlassSheet'

export function ActiveInstanceWidget(): React.JSX.Element {
  const { activeInstance, instances, action, execute, tasks } = useLauncherData()
  const { navigateToInstances } = useUiPreferences()

  const featuredReady = Boolean(PUBLIC_CONFIG.featuredPack.url && PUBLIC_CONFIG.featuredPack.sha256)

  return (
    <GlassSheet variant="widget" className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold tracking-tight">当前实例</h2>
          {activeInstance ? (
            <p className="mt-1 text-[14px] font-medium text-base-content truncate">
              {activeInstance.name}
            </p>
          ) : (
            <p className="mt-1 text-[13px] text-secondary-warm">
              {instances.loading ? '正在读取本地实例…' : '尚未安装游戏实例'}
            </p>
          )}
        </div>

        {activeInstance ? (
          <button
            type="button"
            onClick={() => navigateToInstances('installed')}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] px-3 text-[13px] font-medium text-secondary-warm hover:text-base-content surface-tint surface-tint-hover transition-[background-color,color] duration-150 cursor-pointer"
          >
            <StaticLucideIcon icon={SlidersHorizontal} size={14} />
            <span>配置</span>
          </button>
        ) : null}
      </div>

      {activeInstance ? (
        <div className="mt-3 space-y-2.5">
          <div className="text-[13px] text-secondary-warm tabular-nums">
            MC {activeInstance.minecraftVersion} · {LOADER_LABELS[activeInstance.loader.type]}{' '}
            {activeInstance.loader.version} · {activeInstance.modCount} 个模组
          </div>

          <div className="flex items-center gap-2 text-[13px]">
            {activeInstance.playable ? (
              <>
                <StaticLucideIcon icon={CheckCircle2} size={15} className="shrink-0 text-success" />
                <span className="text-base-content">
                  可启动
                  {activeInstance.runtimeJavaMajor
                    ? ` · 需要 Java ${activeInstance.runtimeJavaMajor}`
                    : ''}
                </span>
              </>
            ) : (
              <>
                <StaticLucideIcon
                  icon={AlertTriangle}
                  size={15}
                  className="shrink-0 text-warning"
                />
                <span className="text-warning truncate">
                  {activeInstance.issue?.message ?? '实例配置不完整，点击右上角配置修复'}
                </span>
              </>
            )}
          </div>
        </div>
      ) : !instances.loading ? (
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={action.pending}
            onClick={() =>
              void execute(
                '本地整合包导入任务已创建',
                () => window.api.instances.importLocal(),
                () => {
                  tasks.reload()
                  instances.reload()
                }
              )
            }
            className="btn btn-primary btn-sm h-9 rounded-[11px] px-3.5 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={FolderUp} size={15} />
            <span>导入本地 .mrpack</span>
          </button>

          {featuredReady ? (
            <button
              type="button"
              disabled={action.pending}
              onClick={() =>
                void execute(
                  '已创建社团整合包安装任务',
                  () => window.api.instances.installFeatured(),
                  () => tasks.reload()
                )
              }
              className="btn btn-sm btn-ghost h-9 rounded-[11px] px-3 text-[13px] font-medium surface-tint gap-1.5"
            >
              <StaticLucideIcon icon={PackagePlus} size={15} />
              <span>安装 {PUBLIC_CONFIG.featuredPack.name}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigateToInstances('create')}
              className="btn btn-sm btn-ghost h-9 rounded-[11px] px-3 text-[13px] font-medium surface-tint gap-1.5"
            >
              <StaticLucideIcon icon={PackagePlus} size={15} />
              <span>新建 MC 版本</span>
            </button>
          )}
        </div>
      ) : null}
    </GlassSheet>
  )
}
