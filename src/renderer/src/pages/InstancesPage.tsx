import { useMemo, useState } from 'react'
import { AlertTriangle, Check, FolderOpen, FolderUp, Layers, Play, Plus, Search } from 'lucide'
import { PUBLIC_CONFIG } from '../../../shared/config'
import { LOADER_LABELS, type InstanceSource, type InstanceSummary } from '../../../shared/dto'
import { CloudModpacksSection, type CloudModpackEntry } from '../components/CloudModpacksSection'
import { InstanceJavaControls } from '../components/InstanceJavaControls'
import { InstallingTasksHero, InstallingTasksSidebarList } from '../components/InstallingTasksView'
import { isActiveInstanceInstallTask } from '../components/layout/taskLabels'
import { StaticLucideIcon } from '../components/ui/AppIcon'
import { GlassSheet } from '../components/ui/GlassSheet'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { useUiPreferences } from '../contexts/UiPreferencesContext'

function describeSource(source: InstanceSource): string {
  switch (source.kind) {
    case 'featured':
      return `社团包 ${source.packVersion}`
    case 'local':
      return `本地包 ${source.fileName}`
    case 'manual':
      return '手动创建'
  }
}

export function InstancesPage(): React.JSX.Element {
  const { setInstancesView, openOverlay } = useUiPreferences()
  const {
    instances,
    activeInstance,
    selectActiveInstance,
    session,
    game,
    tasks,
    action,
    execute,
    showToast
  } = useLauncherData()

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')

  const list = useMemo(() => instances.value ?? [], [instances.value])

  const installingTasks = useMemo(
    () => (tasks.tasks ?? []).filter(isActiveInstanceInstallTask),
    [tasks.tasks]
  )

  const filteredList = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    if (!query) return list
    return list.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        item.minecraftVersion.toLowerCase().includes(query) ||
        LOADER_LABELS[item.loader.type].toLowerCase().includes(query)
    )
  }, [list, searchQuery])

  const selectedInstance: InstanceSummary | null = useMemo(() => {
    if (selectedId) {
      const found = list.find((item) => item.id === selectedId)
      if (found) return found
    }
    return activeInstance ?? list[0] ?? null
  }, [selectedId, list, activeInstance])

  const isRunning = game.run?.state === 'starting' || game.run?.state === 'running'

  const cloudPacks = useMemo<CloudModpackEntry[]>(() => {
    const pack = PUBLIC_CONFIG.featuredPack
    const ready = Boolean(pack.url && pack.sha256)
    const downloading = installingTasks.some((task) => task.type === 'install-featured')
    const installed = list.some(
      (item) => item.source.kind === 'featured' && item.source.packVersion === pack.version
    )
    return [
      {
        id: `featured:${pack.version}`,
        name: pack.name,
        version: pack.version,
        minecraftVersion: PUBLIC_CONFIG.game.minecraftVersion,
        loaderLabel: `Fabric ${PUBLIC_CONFIG.game.fabricLoader}`,
        summary: ready
          ? '一键下载、校验并安装仙建世界官方预配置整合包。'
          : '远端下载地址尚未发布，当前可直接点击右上角「导入 .mrpack」安装本地整合包。',
        sizeBytes: pack.sizeBytes,
        ready,
        installed,
        downloading
      }
    ]
  }, [installingTasks, list])

  const handleImportLocal = (): void => {
    void execute(
      '本地整合包导入任务已创建',
      () => window.api.instances.importLocal(),
      () => {
        tasks.reload()
        instances.reload()
      }
    )
  }

  const handleDownloadCloudPack = (): void => {
    void execute(
      '已创建社团整合包安装任务',
      () => window.api.instances.installFeatured(),
      () => tasks.reload()
    )
  }

  const handleLaunchInstance = (instance: InstanceSummary): void => {
    const currentSession = session.value
    if (!currentSession?.valid || !currentSession.selectedProfileId) {
      showToast('info', '请先登录并选择角色后再启动游戏')
      openOverlay('account')
      return
    }
    void execute(
      `正在启动 ${instance.name}`,
      () => window.api.instances.launch(instance.id),
      () => {
        if (activeInstance?.id !== instance.id) {
          void selectActiveInstance(instance.id)
        }
        game.reload()
      }
    )
  }

  return (
    <GlassSheet variant="stage" className="flex h-full min-h-0 flex-col overflow-hidden">
      {/* Compact Single-row Page Header with Direct Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b divider-warm shrink-0">
        <h1 className="text-[22px] font-semibold tracking-[-0.02em]">版本与整合包</h1>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={action.pending}
            onClick={handleImportLocal}
            className="btn btn-sm btn-ghost surface-tint h-9 min-h-0 rounded-[11px] px-3.5 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={FolderUp} size={15} />
            <span>导入 .mrpack</span>
          </button>
          <button
            type="button"
            disabled={action.pending}
            onClick={() => setInstancesView('create')}
            className="btn btn-primary btn-sm h-9 min-h-0 rounded-[11px] px-3.5 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={Plus} size={15} />
            <span>新建 MC 版本</span>
          </button>
        </div>
      </div>

      {/* Main Content: Installed Instances + Cloud Modpacks */}
      {list.length === 0 && !instances.loading ? (
        <div className="flex-1 min-h-0 overflow-y-auto warm-scroll px-6 py-7">
          <div className="mx-auto w-full max-w-[760px] space-y-8">
            {installingTasks.length > 0 ? (
              <InstallingTasksHero
                tasks={installingTasks}
                disabled={action.pending}
                onCancel={(taskId) =>
                  void execute(
                    '已请求取消任务',
                    () => window.api.tasks.cancel(taskId),
                    tasks.reload
                  )
                }
                onOpenTaskCenter={() => openOverlay('tasks')}
                onCreateAnother={() => setInstancesView('create')}
              />
            ) : (
              <section aria-label="已安装实例" className="space-y-3">
                <h2 className="text-[16px] font-semibold text-base-content">已安装实例</h2>
                <div className="flex flex-col items-center rounded-[18px] border border-[var(--xauat-border-subtle)] surface-tint px-6 py-8 text-center">
                  <div className="mb-3.5 flex h-12 w-12 items-center justify-center rounded-[14px] bg-primary/12 text-primary">
                    <StaticLucideIcon icon={Layers} size={22} />
                  </div>
                  <h3 className="text-[16px] font-semibold">尚未安装游戏实例</h3>
                  <p className="mt-1.5 max-w-[420px] text-[13px] leading-[1.5] text-secondary-warm">
                    可直接从下方云整合包列表下载安装，或导入本地 `.mrpack` 整合包、新建自定义
                    Minecraft 版本。
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      disabled={action.pending}
                      onClick={handleImportLocal}
                      className="btn btn-primary btn-sm h-9 min-h-0 rounded-[11px] px-4 text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={FolderUp} size={14} />
                      <span>导入本地 .mrpack</span>
                    </button>
                    <button
                      type="button"
                      disabled={action.pending}
                      onClick={() => setInstancesView('create')}
                      className="btn btn-sm btn-ghost surface-tint h-9 min-h-0 rounded-[11px] border border-[var(--xauat-border-subtle)] px-4 text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={Plus} size={14} />
                      <span>新建 MC 版本</span>
                    </button>
                  </div>
                </div>
              </section>
            )}

            <CloudModpacksSection
              variant="full"
              packs={cloudPacks}
              disabled={action.pending}
              onDownload={handleDownloadCloudPack}
            />
          </div>
        </div>
      ) : (
        <div className="grid flex-1 min-h-0 grid-cols-[minmax(270px,36%)_1fr]">
          {/* Left Column: Installed Instances + Cloud Modpacks */}
          <aside className="flex min-h-0 flex-col border-r divider-warm p-4">
            <div className="flex flex-1 min-h-0 flex-col">
              {installingTasks.length > 0 ? (
                <InstallingTasksSidebarList
                  tasks={installingTasks}
                  onOpenTaskCenter={() => openOverlay('tasks')}
                />
              ) : null}

              <div className="mb-2 flex items-center justify-between px-1 shrink-0">
                <h2 className="text-[12px] font-semibold text-secondary-warm">
                  已安装实例（{list.length}）
                </h2>
              </div>

              {list.length > 4 ? (
                <div className="relative mb-3 shrink-0">
                  <StaticLucideIcon
                    icon={Search}
                    size={15}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-secondary-warm"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="筛选实例名称或版本"
                    aria-label="筛选实例"
                    className="input input-bordered w-full h-9 pl-9 rounded-[11px] bg-base-100/70 text-[13px] border-[var(--xauat-border-subtle)] focus:border-primary focus:outline-none"
                  />
                </div>
              ) : null}

              {instances.error ? (
                <p role="alert" className="mb-2 text-[13px] text-error">
                  {instances.error}
                </p>
              ) : null}

              <ul
                aria-label="已安装实例列表"
                className="flex-1 min-h-0 space-y-1.5 overflow-y-auto warm-scroll pr-1"
              >
                {filteredList.map((instance) => {
                  const isSelected = selectedInstance?.id === instance.id
                  const isDefault = activeInstance?.id === instance.id
                  return (
                    <li key={instance.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(instance.id)}
                        className={`w-full rounded-[14px] px-3.5 py-3 text-left transition-[background-color,border-color] duration-150 cursor-pointer border ${
                          isSelected
                            ? 'border-[var(--xauat-pill-border)] bg-[var(--xauat-pill-bg)]'
                            : 'border-transparent hover:bg-[var(--xauat-surface-tint)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[14px] font-medium truncate text-base-content">
                            {instance.name}
                          </span>
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              instance.playable ? 'bg-success' : 'bg-warning'
                            }`}
                            title={instance.playable ? '可启动' : '需修复'}
                          />
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[13px] text-secondary-warm tabular-nums">
                          <span className="truncate">
                            MC {instance.minecraftVersion} · {LOADER_LABELS[instance.loader.type]}
                          </span>
                          {isDefault ? (
                            <span className="shrink-0 text-primary font-medium">默认</span>
                          ) : null}
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>

            <div className="mt-3 pt-3 border-t divider-warm shrink-0 max-h-[42%] overflow-y-auto warm-scroll pr-1">
              <CloudModpacksSection
                variant="compact"
                packs={cloudPacks}
                disabled={action.pending}
                onDownload={handleDownloadCloudPack}
              />
            </div>
          </aside>

          {/* Right Detail Workbench */}
          <div className="min-h-0 overflow-y-auto warm-scroll p-6">
            {selectedInstance ? (
              <div className="space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="text-[18px] font-semibold tracking-tight truncate">
                      {selectedInstance.name}
                    </h2>
                    <p className="mt-1 text-[13px] text-secondary-warm tabular-nums">
                      MC {selectedInstance.minecraftVersion} ·{' '}
                      {LOADER_LABELS[selectedInstance.loader.type]}{' '}
                      {selectedInstance.loader.version} · {selectedInstance.modCount} 个模组 ·{' '}
                      {describeSource(selectedInstance.source)}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {activeInstance?.id !== selectedInstance.id ? (
                      <button
                        type="button"
                        disabled={action.pending}
                        onClick={() => void selectActiveInstance(selectedInstance.id)}
                        className="btn btn-sm btn-ghost surface-tint h-9 rounded-[11px] px-3 text-[13px] font-medium gap-1.5"
                      >
                        <StaticLucideIcon icon={Check} size={14} />
                        <span>设为默认</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={action.pending || !selectedInstance.playable || isRunning}
                      onClick={() => handleLaunchInstance(selectedInstance)}
                      className="btn btn-primary btn-sm h-9 rounded-[11px] px-4 text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={Play} size={14} />
                      <span>{isRunning ? '游戏运行中' : '启动该实例'}</span>
                    </button>
                  </div>
                </div>

                {!selectedInstance.playable ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-[14px] bg-warning/15 px-4 py-3 text-[13px] text-base-content"
                  >
                    <StaticLucideIcon
                      icon={AlertTriangle}
                      size={16}
                      className="mt-0.5 shrink-0 text-warning"
                    />
                    <div>
                      <div className="font-medium">该实例暂不可启动</div>
                      <p className="mt-0.5 text-secondary-warm">
                        {selectedInstance.issue?.message ??
                          '请检查下方 Java 配置或重新导入整合包。'}
                      </p>
                    </div>
                  </div>
                ) : null}

                <InstanceJavaControls
                  key={selectedInstance.id}
                  instance={selectedInstance}
                  disabled={action.pending}
                  onChanged={instances.reload}
                  onTasksChanged={tasks.reload}
                />

                {selectedInstance.loader.type === 'liteloader' ? (
                  <section className="pt-5 border-t divider-warm flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-[16px] font-semibold">LiteLoader 模组</h2>
                      <p className="mt-0.5 text-[13px] text-secondary-warm">
                        选择本地 `.litemod` 文件并安全导入该实例的模组目录。
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={action.pending || !selectedInstance.playable}
                      onClick={() =>
                        void execute(
                          'LiteLoader Mod 已导入',
                          () => window.api.instances.importLitemod(selectedInstance.id),
                          instances.reload
                        )
                      }
                      className="btn btn-sm btn-ghost surface-tint h-9 rounded-[11px] px-3.5 text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={FolderUp} size={14} />
                      <span>导入 .litemod</span>
                    </button>
                  </section>
                ) : null}

                <section className="pt-5 border-t divider-warm flex items-center gap-2 text-[13px] text-secondary-warm">
                  <StaticLucideIcon icon={FolderOpen} size={15} className="shrink-0" />
                  <span className="truncate">实例目录标识：{selectedInstance.directory}</span>
                </section>
              </div>
            ) : (
              <p className="text-[13px] text-secondary-warm">正在加载实例信息…</p>
            )}
          </div>
        </div>
      )}
    </GlassSheet>
  )
}
