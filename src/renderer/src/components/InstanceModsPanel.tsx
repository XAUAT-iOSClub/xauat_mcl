import { useMemo, useState } from 'react'
import { FolderOpen, FolderUp, Layers, RefreshCw, Search, Trash2 } from 'lucide'
import type { InstalledModInfo, InstalledModLoaderKind, InstanceSummary } from '../../../shared/dto'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { describeContentImport, useInstanceMods } from '../features/useInstanceContent'
import { StaticLucideIcon } from './ui/AppIcon'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Switch } from './ui/switch'

const LOADER_KIND_LABELS: Record<InstalledModLoaderKind, string> = {
  fabric: 'Fabric',
  quilt: 'Quilt',
  forge: 'Forge',
  neoforge: 'NeoForge',
  liteloader: 'LiteLoader',
  unknown: '未知'
}

const ACTION_BUTTON = 'surface-tint h-9 rounded-full px-3.5 text-[13px] font-medium gap-1.5'

export function InstanceModsPanel({
  instance,
  running,
  onChanged
}: {
  instance: InstanceSummary
  running: boolean
  onChanged: () => void
}): React.JSX.Element {
  const { action, execute, showToast } = useLauncherData()
  const mods = useInstanceMods(instance.id)
  const [query, setQuery] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const items = useMemo(() => mods.value ?? [], [mods.value])
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return items
    return items.filter(
      (mod) =>
        mod.name.toLowerCase().includes(keyword) ||
        mod.fileName.toLowerCase().includes(keyword) ||
        (mod.modId?.toLowerCase().includes(keyword) ?? false)
    )
  }, [items, query])

  const mutationsDisabled = running || action.pending

  const handleImport = (): void => {
    void (async () => {
      const result = await execute('', () => window.api.instances.importMods(instance.id))
      if (!result) return
      mods.reload()
      onChanged()
      const summary = describeContentImport(result, '模组')
      showToast(summary.kind, summary.text)
    })()
  }

  const handleToggle = (mod: InstalledModInfo, nextEnabled: boolean): void => {
    void execute(
      nextEnabled ? `已启用 ${mod.name}` : `已禁用 ${mod.name}`,
      () => window.api.instances.setModEnabled(instance.id, mod.fileName, nextEnabled),
      () => {
        mods.reload()
        onChanged()
      }
    )
  }

  const handleDelete = (mod: InstalledModInfo): void => {
    setConfirmDelete(null)
    void execute(
      `已删除 ${mod.name}`,
      () => window.api.instances.deleteMod(instance.id, mod.fileName),
      () => {
        mods.reload()
        onChanged()
      }
    )
  }

  const handleReveal = (mod: InstalledModInfo): void => {
    void execute('', () =>
      window.api.instances.revealContentFile(instance.id, 'mods', mod.fileName)
    )
  }

  return (
    <section aria-label="模组管理" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[16px] font-semibold">模组</h2>
          <span className="text-[12px] tabular-nums text-secondary-warm">{items.length}</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={mutationsDisabled}
            onClick={handleImport}
            className={ACTION_BUTTON}
          >
            <StaticLucideIcon icon={FolderUp} size={14} />
            <span>导入模组</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => mods.reload()}
            disabled={mods.loading}
            className={ACTION_BUTTON}
          >
            <StaticLucideIcon icon={RefreshCw} size={14} />
            <span>刷新</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={action.pending}
            onClick={() =>
              void execute('', () => window.api.instances.openContentFolder(instance.id, 'mods'))
            }
            className={ACTION_BUTTON}
          >
            <StaticLucideIcon icon={FolderOpen} size={14} />
            <span>打开文件夹</span>
          </Button>
        </div>
      </div>

      {running ? (
        <p
          role="status"
          className="rounded-[9px] bg-warning/15 px-3 py-2 text-[12px] text-secondary-warm"
        >
          游戏运行中，暂时无法导入、启用或删除模组；可以刷新或打开文件夹。
        </p>
      ) : null}

      {items.length > 6 ? (
        <div className="relative">
          <StaticLucideIcon
            icon={Search}
            size={14}
            className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-secondary-warm"
          />
          <Input
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="筛选模组"
            aria-label="筛选模组"
            className="pl-9"
          />
        </div>
      ) : null}

      {mods.error ? (
        <p role="alert" className="text-[13px] text-destructive">
          {mods.error}
        </p>
      ) : null}

      {mods.loading && items.length === 0 ? (
        <p className="text-[13px] text-secondary-warm">正在读取模组…</p>
      ) : filtered.length === 0 ? (
        <p className="rounded-[11px] border border-dashed border-[var(--xauat-border-subtle)] px-4 py-6 text-center text-[13px] text-secondary-warm">
          {items.length === 0 ? '尚未安装模组，点击「导入模组」添加。' : '没有匹配的模组。'}
        </p>
      ) : (
        <ul aria-label="已安装模组列表" className="space-y-1.5">
          {filtered.map((mod) => (
            <li
              key={mod.fileName}
              className="flex items-center gap-3 rounded-[11px] bg-[var(--xauat-surface-tint)] px-3 py-2.5"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[9px] bg-muted">
                {mod.iconDataUrl ? (
                  <img src={mod.iconDataUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <StaticLucideIcon icon={Layers} size={16} className="text-secondary-warm" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span
                    className={`truncate text-[13px] font-semibold ${
                      mod.enabled ? '' : 'text-secondary-warm line-through'
                    }`}
                  >
                    {mod.name}
                  </span>
                  <span className="shrink-0 rounded-full bg-background/70 px-2 py-0.5 text-[11px] text-secondary-warm">
                    {LOADER_KIND_LABELS[mod.loaderKind]}
                  </span>
                  {mod.version ? (
                    <span className="shrink-0 text-[11px] tabular-nums text-secondary-warm">
                      {mod.version}
                    </span>
                  ) : null}
                </span>
                <span className="mt-0.5 block truncate text-[12px] text-secondary-warm">
                  {mod.description || mod.fileName}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {confirmDelete === mod.fileName ? (
                  <>
                    <Button
                      variant="destructive"
                      size="sm"
                      type="button"
                      disabled={action.pending}
                      onClick={() => handleDelete(mod)}
                      className="h-8 rounded-full px-3 text-[12px] font-medium"
                    >
                      确认删除
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      onClick={() => setConfirmDelete(null)}
                      className="surface-tint h-8 rounded-full px-3 text-[12px] font-medium"
                    >
                      取消
                    </Button>
                  </>
                ) : (
                  <>
                    <Switch
                      checked={mod.enabled}
                      disabled={mutationsDisabled}
                      onCheckedChange={(next) => handleToggle(mod, next === true)}
                      aria-label={`${mod.enabled ? '禁用' : '启用'} ${mod.name}`}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      disabled={action.pending}
                      onClick={() => handleReveal(mod)}
                      aria-label={`显示 ${mod.fileName}`}
                      title="在文件夹中显示"
                      className="h-8 w-8 rounded-full"
                    >
                      <StaticLucideIcon icon={FolderOpen} size={14} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      disabled={mutationsDisabled}
                      onClick={() => setConfirmDelete(mod.fileName)}
                      aria-label={`删除 ${mod.name}`}
                      title="删除模组"
                      className="h-8 w-8 rounded-full text-secondary-warm hover:text-destructive"
                    >
                      <StaticLucideIcon icon={Trash2} size={14} />
                    </Button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
