import { useCallback, useState, type FormEvent } from 'react'
import { ArrowRightLeft, FolderPlus, FolderSearch, HardDrive, RefreshCw, Trash2 } from 'lucide'
import type {
  CleanupPlan,
  RootImportPlan,
  RootMigrationPlan,
  RootScanResult,
  StorageUsage
} from '../../../../shared/dto-capabilities'
import type { RootSummary } from '../../../../shared/dto'
import { formatBytes, formatDateTime } from '../../features/format'
import { useIpcQuery } from '../../features/useIpcQuery'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { StaticLucideIcon } from '../ui/AppIcon'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Input } from '../ui/input'

const INPUT_CLASS = 'h-9 rounded-[11px] bg-background/75 text-[13px]'

const ROOT_STATE_LABELS = {
  ready: '可用',
  offline: '离线'
} as const

export function StorageSettings(): React.JSX.Element {
  const { settings, instances, tasks, action, execute, showToast } = useLauncherData()

  const storage = settings.value?.storage
  const [autoCleanup, setAutoCleanup] = useState(false)
  const [retentionDays, setRetentionDays] = useState('30')
  const [syncedStorageKey, setSyncedStorageKey] = useState<string | null>(null)
  const nextStorageKey = storage ? `${storage.autoCleanup}-${storage.retentionDays}` : null
  if (storage && nextStorageKey !== syncedStorageKey) {
    setSyncedStorageKey(nextStorageKey)
    setAutoCleanup(storage.autoCleanup)
    setRetentionDays(String(storage.retentionDays))
  }
  const parsedRetention = Number(retentionDays)
  const retentionValid =
    Number.isInteger(parsedRetention) && parsedRetention >= 1 && parsedRetention <= 365

  const handleSaveStorage = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!retentionValid) return
    void execute(
      '存储策略已保存',
      () =>
        window.api.settings.update({ storage: { autoCleanup, retentionDays: parsedRetention } }),
      () => settings.reload()
    )
  }

  const loadUsage = useCallback(() => window.api.storage.usage(), [])
  const usage = useIpcQuery<StorageUsage>(loadUsage)
  const [cleanupPlan, setCleanupPlan] = useState<CleanupPlan | null>(null)

  const handlePlanCleanup = async (): Promise<void> => {
    try {
      const plan = await action.run(() => window.api.storage.planCleanup())
      setCleanupPlan(plan)
      showToast(
        'info',
        plan.candidates.length === 0
          ? '没有可清理的文件'
          : `发现 ${plan.candidates.length} 个可清理项，共 ${formatBytes(plan.totalBytes)}`
      )
    } catch {
      // Error surfaced via toast
    }
  }

  const handleCleanup = (): void => {
    if (!cleanupPlan) return
    void execute(
      '清理完成',
      () => window.api.storage.cleanup(cleanupPlan.planId),
      (result) => {
        setCleanupPlan(null)
        usage.reload()
        showToast(
          'info',
          `已清理 ${result.removed} 项，释放 ${formatBytes(result.bytes)}${
            result.skipped > 0 ? `；跳过 ${result.skipped} 项` : ''
          }`
        )
      }
    )
  }

  const loadRoots = useCallback(() => window.api.roots.list(), [])
  const roots = useIpcQuery<RootSummary[]>(loadRoots)
  const [scans, setScans] = useState<Record<string, RootScanResult>>({})
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [importPlans, setImportPlans] = useState<Record<string, RootImportPlan>>({})
  const [migrationPlans, setMigrationPlans] = useState<Record<string, RootMigrationPlan>>({})
  const busy = action.pending

  const handleRegisterRoot = async (): Promise<void> => {
    try {
      const root = await action.run(() => window.api.roots.chooseAndRegister())
      if (!root) {
        showToast('info', '已取消选择目录')
        return
      }
      showToast('success', `已注册目录「${root.name}」`)
      roots.reload()
    } catch {
      // Error surfaced via toast
    }
  }

  const handleScan = async (root: RootSummary): Promise<void> => {
    try {
      const result = await action.run(() => window.api.roots.scanImport(root.id))
      setScans((current) => ({ ...current, [root.id]: result }))
      setSelected((current) => ({ ...current, [root.id]: [] }))
      setImportPlans((current) => {
        const next = { ...current }
        delete next[root.id]
        return next
      })
      showToast(
        'info',
        result.entries.length === 0
          ? '未在目录中发现可导入的实例'
          : `扫描到 ${result.entries.length} 个候选实例${result.truncated ? '（结果已截断）' : ''}`
      )
    } catch {
      // Error surfaced via toast
    }
  }

  const toggleScanEntry = (rootId: string, relativePath: string): void => {
    setSelected((current) => {
      const list = current[rootId] ?? []
      return {
        ...current,
        [rootId]: list.includes(relativePath)
          ? list.filter((entry) => entry !== relativePath)
          : [...list, relativePath]
      }
    })
  }

  const handlePlanImport = async (rootId: string): Promise<void> => {
    const relativePaths = selected[rootId] ?? []
    if (relativePaths.length === 0) return
    try {
      const plan = await action.run(() => window.api.roots.planImport(rootId, relativePaths))
      setImportPlans((current) => ({ ...current, [rootId]: plan }))
      showToast('info', `导入计划已生成，共 ${formatBytes(plan.totalBytes)}`)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleCommitImport = (rootId: string): void => {
    const plan = importPlans[rootId]
    if (!plan) return
    void execute(
      '导入任务已创建',
      () => window.api.roots.commitImport(plan.planId),
      () => {
        tasks.reload()
        instances.reload()
        usage.reload()
        setImportPlans((current) => {
          const next = { ...current }
          delete next[rootId]
          return next
        })
        setScans((current) => {
          const next = { ...current }
          delete next[rootId]
          return next
        })
      }
    )
  }

  const handlePlanMigration = async (root: RootSummary): Promise<void> => {
    try {
      const plan = await action.run(() => window.api.roots.planMigration(root.id))
      if (!plan) {
        showToast('info', '默认目录或当前环境不支持迁移')
        return
      }
      setMigrationPlans((current) => ({ ...current, [root.id]: plan }))
      showToast(
        plan.sufficient ? 'info' : 'warning',
        plan.sufficient
          ? `目标位置可用空间 ${formatBytes(plan.availableBytes)}`
          : '目标位置空间不足，仍可创建任务并在迁移前确认'
      )
    } catch {
      // Error surfaced via toast
    }
  }

  const handleMigrate = (rootId: string): void => {
    const plan = migrationPlans[rootId]
    if (!plan) return
    void execute(
      '迁移任务已创建',
      () => window.api.roots.migrate(plan.planId),
      () => {
        tasks.reload()
        instances.reload()
        roots.reload()
        usage.reload()
        setMigrationPlans((current) => {
          const next = { ...current }
          delete next[rootId]
          return next
        })
      }
    )
  }

  return (
    <>
      <section className="space-y-4">
        <div>
          <h2 className="text-[16px] font-semibold">自动清理</h2>
          <p className="mt-0.5 text-[13px] text-secondary-warm">
            启动时按保留天数清理旧的备份、下载缓存、日志与临时文件，不会触碰游戏实例本身。
          </p>
        </div>
        <form onSubmit={handleSaveStorage} className="space-y-3">
          <label className="flex cursor-pointer items-center gap-2 text-[13px]">
            <Checkbox
              checked={autoCleanup}
              onCheckedChange={(checked) => setAutoCleanup(checked === true)}
            />
            <span>启用自动清理</span>
          </label>
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <label htmlFor="storage-retention" className="text-secondary-warm">
              保留天数
            </label>
            <Input
              id="storage-retention"
              type="number"
              min={1}
              max={365}
              value={retentionDays}
              onChange={(event) => setRetentionDays(event.target.value)}
              className={`${INPUT_CLASS} w-24 tabular-nums`}
            />
            <span className="text-secondary-warm">天（1–365）</span>
          </div>
          <div className="flex justify-end">
            <Button
              size="sm"
              type="submit"
              disabled={busy || !retentionValid || !storage}
              className="h-9 rounded-full px-5 text-[13px] font-medium"
            >
              保存存储策略
            </Button>
          </div>
        </form>
      </section>

      <section className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[16px] font-semibold">存储占用</h2>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={busy}
            onClick={() => usage.reload()}
            className="surface-tint h-8 rounded-full px-3.5 text-[13px] gap-1.5"
          >
            <StaticLucideIcon icon={RefreshCw} size={13} />
            <span>重新扫描</span>
          </Button>
        </div>

        {usage.error ? (
          <p role="alert" className="text-[13px] text-destructive">
            {usage.error}
          </p>
        ) : null}

        {usage.value ? (
          <div className="space-y-2.5">
            <ul className="space-y-1.5">
              {usage.value.categories.map((category) => (
                <li
                  key={category.id}
                  className="flex items-center justify-between gap-3 rounded-[11px] bg-background/55 px-3.5 py-2 text-[13px]"
                >
                  <span className="font-medium">{category.label}</span>
                  <span className="text-secondary-warm tabular-nums">
                    {formatBytes(category.bytes)}
                    {category.reclaimableBytes > 0
                      ? ` · 可清理 ${formatBytes(category.reclaimableBytes)}`
                      : ''}
                  </span>
                </li>
              ))}
            </ul>
            <p className="text-[12px] text-secondary-warm tabular-nums">
              总计 {formatBytes(usage.value.totalBytes)} · 可清理{' '}
              {formatBytes(usage.value.reclaimableBytes)} · 扫描于{' '}
              {formatDateTime(usage.value.scannedAt)}
              {usage.value.truncated ? ' · 结果已截断' : ''}
            </p>
          </div>
        ) : (
          <p className="text-[13px] text-secondary-warm">
            {usage.loading ? '扫描存储占用…' : '暂无数据'}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={busy}
            onClick={() => void handlePlanCleanup()}
            className="surface-tint h-8 rounded-full px-3.5 text-[13px] gap-1.5"
          >
            <StaticLucideIcon icon={FolderSearch} size={13} />
            <span>生成清理计划</span>
          </Button>
        </div>

        {cleanupPlan ? (
          <div className="space-y-2 rounded-[11px] border border-[var(--xauat-border-subtle)] p-3 text-[13px]">
            {cleanupPlan.candidates.length === 0 ? (
              <p className="text-secondary-warm">没有可清理的文件。</p>
            ) : (
              <ul className="max-h-56 space-y-1 overflow-y-auto warm-scroll">
                {cleanupPlan.candidates.map((candidate) => (
                  <li key={candidate.id} className="flex items-start justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{candidate.relativePath}</span>
                      <span className="block text-[12px] text-secondary-warm">
                        {candidate.reason}
                      </span>
                    </span>
                    <span className="shrink-0 text-secondary-warm tabular-nums">
                      {formatBytes(candidate.sizeBytes)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-secondary-warm tabular-nums">
                合计 {formatBytes(cleanupPlan.totalBytes)}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() => setCleanupPlan(null)}
                  className="h-8 rounded-full px-3 text-[13px]"
                >
                  取消
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  type="button"
                  disabled={busy || cleanupPlan.candidates.length === 0}
                  onClick={handleCleanup}
                  className="h-8 rounded-full px-3.5 text-[13px] gap-1"
                >
                  <StaticLucideIcon icon={Trash2} size={13} />
                  <span>确认清理</span>
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      <section className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <StaticLucideIcon icon={HardDrive} size={16} className="text-primary" />
            <h2 className="text-[16px] font-semibold">游戏目录</h2>
          </div>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={busy}
            onClick={() => void handleRegisterRoot()}
            className="surface-tint h-8 rounded-full px-3.5 text-[13px] gap-1.5"
          >
            <StaticLucideIcon icon={FolderPlus} size={13} />
            <span>添加自定义目录</span>
          </Button>
        </div>

        {roots.error ? (
          <p role="alert" className="text-[13px] text-destructive">
            {roots.error}
          </p>
        ) : null}

        {roots.value && roots.value.length > 0 ? (
          <ul className="space-y-2.5">
            {roots.value.map((root) => {
              const scan = scans[root.id]
              const importPlan = importPlans[root.id]
              const migrationPlan = migrationPlans[root.id]
              const selectedPaths = selected[root.id] ?? []
              return (
                <li
                  key={root.id}
                  className="space-y-2.5 rounded-[13px] border border-[var(--xauat-border-subtle)] p-3.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
                        <span>{root.name}</span>
                        <span className="rounded-full bg-[var(--xauat-pill-bg)] px-2 py-0.5 text-[11px] font-medium text-primary">
                          {root.kind === 'default' ? '默认' : '自定义'}
                        </span>
                        <span
                          className={`text-[11px] font-medium ${
                            root.state === 'ready' ? 'text-success' : 'text-warning'
                          }`}
                        >
                          {ROOT_STATE_LABELS[root.state]}
                        </span>
                      </div>
                      <div className="break-all text-[12px] text-secondary-warm">{root.path}</div>
                      <div className="text-[12px] text-secondary-warm tabular-nums">
                        {root.instanceCount} 个实例
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={busy || root.state !== 'ready'}
                        onClick={() => void handleScan(root)}
                        className="surface-tint h-8 rounded-full px-3 text-[13px] gap-1"
                      >
                        <StaticLucideIcon icon={FolderSearch} size={13} />
                        <span>扫描导入</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={busy || root.state !== 'ready'}
                        onClick={() => void handlePlanMigration(root)}
                        className="surface-tint h-8 rounded-full px-3 text-[13px] gap-1"
                      >
                        <StaticLucideIcon icon={ArrowRightLeft} size={13} />
                        <span>迁移位置</span>
                      </Button>
                    </div>
                  </div>

                  {migrationPlan ? (
                    <div className="space-y-1.5 rounded-[11px] bg-background/55 px-3 py-2 text-[13px]">
                      <div className="font-medium">迁移计划</div>
                      <div className="break-all text-secondary-warm">
                        目标位置：{migrationPlan.targetPath}
                      </div>
                      <div
                        className={`tabular-nums ${
                          migrationPlan.sufficient ? 'text-secondary-warm' : 'text-warning'
                        }`}
                      >
                        需要 {formatBytes(migrationPlan.requiredBytes)} · 可用{' '}
                        {formatBytes(migrationPlan.availableBytes)}
                        {migrationPlan.sufficient ? '' : ' · 空间不足'}
                      </div>
                      <div className="flex justify-end gap-1.5">
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          onClick={() =>
                            setMigrationPlans((current) => {
                              const next = { ...current }
                              delete next[root.id]
                              return next
                            })
                          }
                          className="h-8 rounded-full px-3 text-[13px]"
                        >
                          取消
                        </Button>
                        <Button
                          size="sm"
                          type="button"
                          disabled={busy}
                          onClick={() => handleMigrate(root.id)}
                          className="h-8 rounded-full px-3.5 text-[13px]"
                        >
                          开始迁移
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {scan ? (
                    <div className="space-y-2 rounded-[11px] bg-background/55 px-3 py-2.5 text-[13px]">
                      {scan.entries.length === 0 ? (
                        <p className="text-secondary-warm">未发现可导入的实例目录。</p>
                      ) : (
                        <>
                          <div className="font-medium">候选实例（{scan.entries.length}）</div>
                          <ul className="max-h-64 space-y-1 overflow-y-auto warm-scroll">
                            {scan.entries.map((entry) => (
                              <li key={entry.relativePath} className="flex items-start gap-2">
                                <Checkbox
                                  checked={selectedPaths.includes(entry.relativePath)}
                                  disabled={!entry.supported || busy}
                                  onCheckedChange={() =>
                                    toggleScanEntry(root.id, entry.relativePath)
                                  }
                                  aria-label={`选择导入 ${entry.name}`}
                                  className="mt-0.5 shrink-0"
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="truncate font-medium">{entry.name}</div>
                                  <div className="text-[12px] text-secondary-warm tabular-nums">
                                    {entry.minecraftVersion} · {entry.loaderType}{' '}
                                    {entry.loaderVersion} · {entry.modCount} 个模组
                                    {entry.sizeBytes !== undefined
                                      ? ` · ${formatBytes(entry.sizeBytes)}`
                                      : ''}
                                    {!entry.supported && entry.reason
                                      ? ` · 不支持：${entry.reason}`
                                      : ''}
                                  </div>
                                </div>
                              </li>
                            ))}
                          </ul>
                          <div className="flex justify-end">
                            <Button
                              size="sm"
                              type="button"
                              disabled={busy || selectedPaths.length === 0}
                              onClick={() => void handlePlanImport(root.id)}
                              className="h-8 rounded-full px-3.5 text-[13px]"
                            >
                              生成导入计划（{selectedPaths.length}）
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  ) : null}

                  {importPlan ? (
                    <div className="space-y-1.5 rounded-[11px] bg-background/55 px-3 py-2 text-[13px]">
                      <div className="font-medium">导入计划</div>
                      <ul className="space-y-1">
                        {importPlan.entries.map((entry) => (
                          <li
                            key={entry.relativePath}
                            className="flex items-center justify-between gap-3"
                          >
                            <span className="min-w-0 truncate">
                              {entry.name}
                              {!entry.supported && entry.reason
                                ? `（不支持：${entry.reason}）`
                                : ''}
                            </span>
                            <span className="shrink-0 text-secondary-warm tabular-nums">
                              {entry.fileCount} 个文件 · {formatBytes(entry.sizeBytes)}
                            </span>
                          </li>
                        ))}
                      </ul>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-secondary-warm tabular-nums">
                          合计 {formatBytes(importPlan.totalBytes)}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            variant="ghost"
                            size="sm"
                            type="button"
                            onClick={() =>
                              setImportPlans((current) => {
                                const next = { ...current }
                                delete next[root.id]
                                return next
                              })
                            }
                            className="h-8 rounded-full px-3 text-[13px]"
                          >
                            取消
                          </Button>
                          <Button
                            size="sm"
                            type="button"
                            disabled={busy}
                            onClick={() => handleCommitImport(root.id)}
                            className="h-8 rounded-full px-3.5 text-[13px]"
                          >
                            确认导入
                          </Button>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="text-[13px] text-secondary-warm">
            {roots.loading ? '读取游戏目录…' : '暂无已注册的游戏目录。'}
          </p>
        )}
      </section>
    </>
  )
}
