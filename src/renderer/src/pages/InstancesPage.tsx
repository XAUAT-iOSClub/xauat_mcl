import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  Check,
  FolderOpen,
  FolderUp,
  Layers,
  Play,
  Plus,
  Search,
  Trash2
} from 'lucide'
import { PUBLIC_CONFIG } from '../../../shared/config'
import { LOADER_LABELS, type InstanceSource, type InstanceSummary } from '../../../shared/dto'
import { CloudModpacksSection, type CloudModpackEntry } from '../components/CloudModpacksSection'
import { InstanceDetailTabs, type InstanceDetailTab } from '../components/InstanceDetailTabs'
import { InstanceJavaControls } from '../components/InstanceJavaControls'
import { InstanceManagePanel } from '../components/InstanceManagePanel'
import { InstanceModsPanel } from '../components/InstanceModsPanel'
import { InstanceOnlineResourcesPanel } from '../components/InstanceOnlineResourcesPanel'
import { InstanceResourcePacksPanel } from '../components/InstanceResourcePacksPanel'
import { InstanceScreenshotsPanel } from '../components/InstanceScreenshotsPanel'
import { InstanceServersPanel } from '../components/InstanceServersPanel'
import { InstanceShaderPacksPanel } from '../components/InstanceShaderPacksPanel'
import { InstanceWorldsPanel } from '../components/InstanceWorldsPanel'
import { InstallingTasksHero, InstallingTasksSidebarList } from '../components/InstallingTasksView'
import { isActiveInstanceInstallTask } from '../components/layout/taskLabels'
import { StaticLucideIcon } from '../components/ui/AppIcon'
import { GlassSheet } from '../components/ui/GlassSheet'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { useUiPreferences } from '../contexts/UiPreferencesContext'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'

function describeSource(source: InstanceSource): string {
  switch (source.kind) {
    case 'featured':
      return `社团包 ${source.packVersion}`
    case 'local':
      return `本地包 ${source.fileName}`
    case 'resource':
      return `在线包 ${source.provider}`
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
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [detailTab, setDetailTab] = useState<InstanceDetailTab>('overview')
  const [tabInstanceId, setTabInstanceId] = useState<string | null>(null)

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
  const selectedRunning =
    selectedInstance !== null &&
    game.run !== null &&
    game.run.instanceId === selectedInstance.id &&
    (game.run.state === 'starting' || game.run.state === 'running')

  if (selectedInstance && selectedInstance.id !== tabInstanceId) {
    setTabInstanceId(selectedInstance.id)
    setDetailTab('overview')
    setConfirmDeleteId(null)
  }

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
        summary: '',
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

  const handleDeleteInstance = (instance: InstanceSummary): void => {
    setConfirmDeleteId(null)
    void execute(
      `已删除 ${instance.name}`,
      () => window.api.instances.delete(instance.id),
      () => {
        setSelectedId(null)
        instances.reload()
      }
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
      <div className="flex flex-wrap items-center justify-between gap-3 px-6 pt-5 pb-3 shrink-0">
        <h1 className="text-[22px] font-semibold tracking-[-0.02em]">版本与整合包</h1>
        <div className="flex items-center gap-2 shrink-0">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={action.pending}
            onClick={handleImportLocal}
            className="surface-tint h-9 rounded-full px-4 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={FolderUp} size={15} />
            <span>导入 .mrpack</span>
          </Button>
          <Button
            size="sm"
            type="button"
            disabled={action.pending}
            onClick={() => setInstancesView('create')}
            className="h-9 rounded-full px-4 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={Plus} size={15} />
            <span>新建 MC 版本</span>
          </Button>
        </div>
      </div>

      {/* Main Content: Installed Instances + Cloud Modpacks */}
      {list.length === 0 && !instances.loading ? (
        <div className="flex-1 min-h-0 overflow-y-auto warm-scroll px-6 py-7">
          <div className="mx-auto w-full max-w-[720px] space-y-7">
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
              <section
                aria-label="已安装实例"
                className="flex flex-col items-center py-6 text-center"
              >
                <StaticLucideIcon icon={Layers} size={24} className="mb-2.5 text-secondary-warm" />
                <h2 className="text-[16px] font-semibold text-foreground">尚未安装游戏实例</h2>
              </section>
            )}

            <div className="pt-2">
              <CloudModpacksSection
                variant="full"
                packs={cloudPacks}
                disabled={action.pending}
                onDownload={handleDownloadCloudPack}
              />
            </div>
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
                <h2 className="text-[13px] font-semibold text-secondary-warm tabular-nums">
                  已安装实例（{list.length}）
                </h2>
              </div>

              {list.length > 4 ? (
                <div className="relative mb-3 shrink-0">
                  <StaticLucideIcon
                    icon={Search}
                    size={15}
                    className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-secondary-warm"
                  />
                  <Input
                    type="text"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder="筛选实例"
                    aria-label="筛选实例"
                    className="pl-9"
                  />
                </div>
              ) : null}

              {instances.error ? (
                <p role="alert" className="mb-2 text-[13px] text-destructive">
                  {instances.error}
                </p>
              ) : null}

              <ul
                aria-label="已安装实例列表"
                className="flex-1 min-h-0 space-y-0.5 overflow-y-auto overflow-x-hidden warm-scroll pr-1"
              >
                {filteredList.map((instance) => {
                  const isSelected = selectedInstance?.id === instance.id
                  const isDefault = activeInstance?.id === instance.id
                  return (
                    <li key={instance.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(instance.id)}
                        className={`w-full rounded-[11px] px-3 py-2.5 text-left transition-[background-color] duration-150 cursor-pointer ${
                          isSelected
                            ? 'bg-[var(--xauat-pill-bg)]'
                            : 'hover:bg-[var(--xauat-surface-tint)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[14px] font-semibold truncate text-foreground">
                            {instance.name}
                          </span>
                          <span
                            className={`tip tip-left h-2 w-2 shrink-0 rounded-full ${
                              instance.playable ? 'bg-success' : 'bg-warning'
                            }`}
                            data-tip={instance.playable ? '可启动' : '需修复'}
                          />
                        </div>
                        <div className="mt-0.5 flex items-center justify-between gap-2 text-[13px] text-secondary-warm tabular-nums">
                          <span className="truncate">
                            MC {instance.minecraftVersion} · {LOADER_LABELS[instance.loader.type]}
                          </span>
                          {isDefault ? (
                            <span className="shrink-0 text-primary font-semibold">默认</span>
                          ) : null}
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>

            <div className="mt-5 shrink-0 max-h-[42%] overflow-y-auto warm-scroll pr-1">
              <CloudModpacksSection
                variant="compact"
                packs={cloudPacks}
                disabled={action.pending}
                onDownload={handleDownloadCloudPack}
              />
            </div>
          </aside>

          {/* Right Detail Workbench */}
          <div className="min-h-0 overflow-y-auto warm-scroll px-7 py-5">
            {selectedInstance ? (
              <div className="space-y-7">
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
                    {confirmDeleteId === selectedInstance.id ? (
                      <>
                        <span className="text-[13px] text-destructive">
                          将永久删除存档与模组，确认？
                        </span>
                        <Button
                          variant="destructive"
                          size="sm"
                          type="button"
                          disabled={action.pending}
                          onClick={() => handleDeleteInstance(selectedInstance)}
                          className="h-9 rounded-full px-3.5 text-[13px] font-medium"
                        >
                          确认删除
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="surface-tint h-9 rounded-full px-3.5 text-[13px] font-medium"
                        >
                          取消
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={action.pending || isRunning}
                        onClick={() => setConfirmDeleteId(selectedInstance.id)}
                        className="surface-tint h-9 rounded-full px-3.5 text-[13px] font-medium gap-1.5"
                      >
                        <StaticLucideIcon icon={Trash2} size={14} />
                        <span>删除</span>
                      </Button>
                    )}
                    {activeInstance?.id !== selectedInstance.id ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={action.pending}
                        onClick={() => void selectActiveInstance(selectedInstance.id)}
                        className="surface-tint h-9 rounded-full px-3.5 text-[13px] font-medium gap-1.5"
                      >
                        <StaticLucideIcon icon={Check} size={14} />
                        <span>设为默认</span>
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      type="button"
                      disabled={action.pending || !selectedInstance.playable || isRunning}
                      onClick={() => handleLaunchInstance(selectedInstance)}
                      className="h-9 rounded-full px-4 text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={Play} size={14} />
                      <span>{isRunning ? '游戏运行中' : '启动该实例'}</span>
                    </Button>
                  </div>
                </div>

                {!selectedInstance.playable ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-[11px] bg-warning/15 px-4 py-3 text-[13px] text-foreground"
                  >
                    <StaticLucideIcon
                      icon={AlertTriangle}
                      size={16}
                      className="mt-0.5 shrink-0 text-warning"
                    />
                    <div className="min-w-0">
                      <span className="font-semibold">暂不可启动</span>
                      <span className="ml-2 text-secondary-warm">
                        {selectedInstance.issue?.message ?? '请检查 Java 配置或重新导入。'}
                      </span>
                    </div>
                  </div>
                ) : null}

                <InstanceDetailTabs
                  value={detailTab}
                  onChange={setDetailTab}
                  modsCount={selectedInstance.modCount}
                />

                <div
                  role="tabpanel"
                  id={`instance-tabpanel-${detailTab}`}
                  aria-labelledby={`instance-tab-${detailTab}`}
                  className="space-y-7"
                >
                  {detailTab === 'overview' ? (
                    <>
                      <InstanceJavaControls
                        key={selectedInstance.id}
                        instance={selectedInstance}
                        disabled={action.pending}
                        onChanged={instances.reload}
                        onTasksChanged={tasks.reload}
                      />

                      <section className="flex items-center gap-2 text-[13px] text-secondary-warm">
                        <StaticLucideIcon icon={FolderOpen} size={15} className="shrink-0" />
                        <span className="truncate">{selectedInstance.directory}</span>
                      </section>
                    </>
                  ) : detailTab === 'mods' ? (
                    <InstanceModsPanel
                      key={`${selectedInstance.id}:mods`}
                      instance={selectedInstance}
                      running={selectedRunning}
                      onChanged={instances.reload}
                    />
                  ) : detailTab === 'resourcepacks' ? (
                    <InstanceResourcePacksPanel
                      key={`${selectedInstance.id}:resourcepacks`}
                      instance={selectedInstance}
                      running={selectedRunning}
                      onChanged={instances.reload}
                    />
                  ) : detailTab === 'shaderpacks' ? (
                    <InstanceShaderPacksPanel
                      key={`${selectedInstance.id}:shaderpacks`}
                      instance={selectedInstance}
                      running={selectedRunning}
                      onChanged={instances.reload}
                    />
                  ) : detailTab === 'online' ? (
                    <InstanceOnlineResourcesPanel
                      key={`${selectedInstance.id}:online`}
                      instance={selectedInstance}
                      disabled={action.pending}
                      onChanged={instances.reload}
                      onTasksChanged={tasks.reload}
                    />
                  ) : detailTab === 'worlds' ? (
                    <InstanceWorldsPanel
                      key={`${selectedInstance.id}:worlds`}
                      instance={selectedInstance}
                      running={selectedRunning}
                      disabled={action.pending}
                    />
                  ) : detailTab === 'screenshots' ? (
                    <InstanceScreenshotsPanel
                      key={`${selectedInstance.id}:screenshots`}
                      instance={selectedInstance}
                      disabled={action.pending}
                    />
                  ) : detailTab === 'servers' ? (
                    <InstanceServersPanel
                      key={`${selectedInstance.id}:servers`}
                      instance={selectedInstance}
                      disabled={action.pending}
                    />
                  ) : (
                    <InstanceManagePanel
                      key={`${selectedInstance.id}:manage`}
                      instance={selectedInstance}
                      running={selectedRunning}
                      disabled={action.pending}
                      onChanged={instances.reload}
                      onTasksChanged={tasks.reload}
                    />
                  )}
                </div>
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
