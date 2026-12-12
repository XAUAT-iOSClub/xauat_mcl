import { useState } from 'react'
import { FolderOpen, FolderUp, Layers, RefreshCw, Trash2 } from 'lucide'
import type { InstanceSummary, ResourcePackInfo } from '../../../shared/dto'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { describeContentImport, useInstanceResourcePacks } from '../features/useInstanceContent'
import { StaticLucideIcon } from './ui/AppIcon'
import { Button } from './ui/button'

const ACTION_BUTTON = 'surface-tint h-9 rounded-full px-3.5 text-[13px] font-medium gap-1.5'

export function InstanceResourcePacksPanel({
  instance,
  running,
  onChanged
}: {
  instance: InstanceSummary
  running: boolean
  onChanged: () => void
}): React.JSX.Element {
  const { action, execute, showToast } = useLauncherData()
  const packs = useInstanceResourcePacks(instance.id)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const items = packs.value ?? []
  const mutationsDisabled = running || action.pending

  const handleImport = (): void => {
    void (async () => {
      const result = await execute('', () => window.api.instances.importResourcePacks(instance.id))
      if (!result) return
      packs.reload()
      onChanged()
      const summary = describeContentImport(result, '材质包')
      showToast(summary.kind, summary.text)
    })()
  }

  const handleDelete = (pack: ResourcePackInfo): void => {
    setConfirmDelete(null)
    void execute(
      `已删除 ${pack.name}`,
      () => window.api.instances.deleteResourcePack(instance.id, pack.fileName),
      () => packs.reload()
    )
  }

  return (
    <section aria-label="材质包管理" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[16px] font-semibold">材质包</h2>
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
            <span>导入材质包</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => packs.reload()}
            disabled={packs.loading}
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
              void execute('', () =>
                window.api.instances.openContentFolder(instance.id, 'resourcepacks')
              )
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
          游戏运行中，暂时无法导入或删除材质包；可以刷新或打开文件夹。
        </p>
      ) : null}

      {packs.error ? (
        <p role="alert" className="text-[13px] text-destructive">
          {packs.error}
        </p>
      ) : null}

      {packs.loading && items.length === 0 ? (
        <p className="text-[13px] text-secondary-warm">正在读取材质包…</p>
      ) : items.length === 0 ? (
        <p className="rounded-[11px] border border-dashed border-[var(--xauat-border-subtle)] px-4 py-6 text-center text-[13px] text-secondary-warm">
          尚未安装材质包，点击「导入材质包」添加。
        </p>
      ) : (
        <ul aria-label="已安装材质包列表" className="space-y-1.5">
          {items.map((pack) => (
            <li
              key={pack.fileName}
              className="flex items-center gap-3 rounded-[11px] bg-[var(--xauat-surface-tint)] px-3 py-2.5"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[9px] bg-muted">
                {pack.iconDataUrl ? (
                  <img src={pack.iconDataUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <StaticLucideIcon icon={Layers} size={16} className="text-secondary-warm" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="truncate text-[13px] font-semibold">{pack.name}</span>
                  {pack.packFormat !== undefined ? (
                    <span className="shrink-0 rounded-full bg-background/70 px-2 py-0.5 text-[11px] tabular-nums text-secondary-warm">
                      格式 {pack.packFormat}
                    </span>
                  ) : null}
                </span>
                <span className="mt-0.5 block truncate text-[12px] text-secondary-warm">
                  {pack.description || pack.fileName}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {confirmDelete === pack.fileName ? (
                  <>
                    <Button
                      variant="destructive"
                      size="sm"
                      type="button"
                      disabled={action.pending}
                      onClick={() => handleDelete(pack)}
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
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      disabled={action.pending}
                      onClick={() =>
                        void execute('', () =>
                          window.api.instances.revealContentFile(
                            instance.id,
                            'resourcepacks',
                            pack.fileName
                          )
                        )
                      }
                      aria-label={`显示 ${pack.fileName}`}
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
                      onClick={() => setConfirmDelete(pack.fileName)}
                      aria-label={`删除 ${pack.name}`}
                      title="删除材质包"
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
