import { useCallback, useState } from 'react'
import { AlertTriangle, Archive, RotateCcw, Trash2 } from 'lucide'
import type { InstanceSummary } from '../../../shared/dto'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { formatBytes, formatDateTime } from '../features/format'
import { useIpcQuery } from '../features/useIpcQuery'
import { StaticLucideIcon } from './ui/AppIcon'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'
import { ConfirmDialog } from './ui/confirm-dialog'

interface InstanceWorldsPanelProps {
  instance: InstanceSummary
  running: boolean
  disabled: boolean
}

export function InstanceWorldsPanel({
  instance,
  running,
  disabled
}: InstanceWorldsPanelProps): React.JSX.Element {
  const { action, execute, showToast } = useLauncherData()
  const loadWorlds = useCallback(
    () => window.api.instanceContent.listWorlds(instance.id),
    [instance.id]
  )
  const loadBackups = useCallback(
    () => window.api.instanceContent.listWorldBackups(instance.id),
    [instance.id]
  )
  const worlds = useIpcQuery(loadWorlds)
  const backups = useIpcQuery(loadBackups)
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string } | null>(null)
  const [backupBeforeDelete, setBackupBeforeDelete] = useState(true)
  const [restoreFile, setRestoreFile] = useState('')
  const busy = disabled || action.pending || running

  const handleBackup = (worldId: string): void => {
    void execute(
      '存档备份已创建',
      () => window.api.instanceContent.backupWorld(instance.id, worldId),
      (result) => {
        showToast(
          'info',
          `备份 ${result.fileName}（${formatBytes(result.sizeBytes)}）SHA-256 ${result.sha256.slice(0, 12)}…`
        )
        backups.reload()
      }
    )
  }

  const handleRestore = (): void => {
    if (!restoreFile) return
    void execute(
      '存档已恢复',
      () => window.api.instanceContent.restoreWorld(instance.id, restoreFile),
      () => {
        setRestoreFile('')
        worlds.reload()
      }
    )
  }

  const handleDelete = (worldId: string): void => {
    const backup = backupBeforeDelete
    setDeleteTarget(null)
    void execute(
      backup ? '存档已删除（删除前已备份）' : '存档已删除',
      () => window.api.instanceContent.deleteWorld(instance.id, worldId, backup),
      (result) => {
        worlds.reload()
        backups.reload()
        if (result.backupFileName) {
          showToast('info', `删除前备份已保存：${result.backupFileName}`)
        }
      }
    )
  }

  return (
    <div className="space-y-6">
      {running ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-[11px] bg-warning/15 px-4 py-2.5 text-[13px]"
        >
          <StaticLucideIcon icon={AlertTriangle} size={15} className="text-warning" />
          <span>实例正在运行，存档操作暂不可用。</span>
        </div>
      ) : null}

      <section className="space-y-2.5">
        <h3 className="text-[15px] font-semibold">存档列表</h3>
        {worlds.error ? (
          <p role="alert" className="text-[13px] text-destructive">
            {worlds.error}
          </p>
        ) : null}
        {(worlds.value ?? []).length === 0 ? (
          <p className="text-[13px] text-secondary-warm">
            {worlds.loading ? '读取存档中…' : '暂无存档'}
          </p>
        ) : (
          <ul className="space-y-1.5">
            {(worlds.value ?? []).map((world) => (
              <li
                key={world.id}
                className="rounded-[11px] bg-background/55 px-3.5 py-2.5 text-[13px]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-semibold">{world.name}</span>
                      {world.corrupted ? (
                        <span className="rounded-full bg-warning/15 px-2 py-0.5 text-[12px] text-warning">
                          存档元数据损坏
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 text-[13px] text-secondary-warm tabular-nums">
                      <span>{formatBytes(world.sizeBytes)}</span>
                      <span>{formatDateTime(world.lastModifiedAt)}</span>
                      {world.gameVersion ? <span>{world.gameVersion}</span> : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={busy}
                      onClick={() => handleBackup(world.id)}
                      className="surface-tint h-8 rounded-full px-3 text-[13px] gap-1"
                    >
                      <StaticLucideIcon icon={Archive} size={13} />
                      <span>备份</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDeleteTarget({ id: world.id, name: world.name })
                        setBackupBeforeDelete(true)
                      }}
                      className="surface-tint h-8 rounded-full px-3 text-[13px] gap-1 text-destructive"
                    >
                      <StaticLucideIcon icon={Trash2} size={13} />
                      <span>删除</span>
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[15px] font-semibold">存档备份</h3>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            disabled={busy}
            onClick={() => backups.reload()}
            className="surface-tint h-7 rounded-full px-3 text-[13px]"
          >
            刷新
          </Button>
        </div>
        {(backups.value ?? []).length === 0 ? (
          <p className="text-[13px] text-secondary-warm">暂无存档备份。</p>
        ) : (
          <div className="space-y-2">
            <ul className="space-y-1">
              {(backups.value ?? []).map((backup) => (
                <li
                  key={backup.fileName}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] bg-background/55 px-3.5 py-2 text-[13px]"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{backup.fileName}</span>
                    <span className="flex items-center gap-x-2.5 text-secondary-warm tabular-nums">
                      <span>{formatDateTime(backup.createdAt)}</span>
                      <span>{formatBytes(backup.sizeBytes)}</span>
                    </span>
                  </span>
                  <Button
                    variant={restoreFile === backup.fileName ? 'default' : 'ghost'}
                    size="sm"
                    type="button"
                    disabled={busy}
                    onClick={() => setRestoreFile(backup.fileName)}
                    aria-pressed={restoreFile === backup.fileName}
                    className={`h-8 rounded-full px-3.5 text-[13px] ${
                      restoreFile === backup.fileName ? '' : 'surface-tint'
                    }`}
                  >
                    选择恢复
                  </Button>
                </li>
              ))}
            </ul>
            {restoreFile ? (
              <div className="flex flex-wrap items-center justify-end gap-2 text-[13px]">
                <span className="text-secondary-warm">
                  恢复将解压到 saves，同名世界存在时会被拒绝。
                </span>
                <Button
                  size="sm"
                  type="button"
                  disabled={busy}
                  onClick={handleRestore}
                  className="h-8 rounded-full px-3.5 text-[13px] gap-1"
                >
                  <StaticLucideIcon icon={RotateCcw} size={13} />
                  <span>恢复该备份</span>
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </section>

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
        tone="destructive"
        title={deleteTarget ? `删除存档「${deleteTarget.name}」` : '删除存档'}
        description="将从实例 saves 目录移除该世界存档。建议保留删除前自动备份以便日后恢复。"
        confirmLabel="确认删除"
        busy={busy}
        onConfirm={() => {
          if (deleteTarget) handleDelete(deleteTarget.id)
        }}
      >
        <label className="flex items-center gap-2 rounded-[11px] bg-background/60 px-3 py-2.5 text-[13px] cursor-pointer">
          <Checkbox
            checked={backupBeforeDelete}
            onCheckedChange={(checked) => setBackupBeforeDelete(checked === true)}
          />
          <span>删除前自动创建备份</span>
        </label>
      </ConfirmDialog>
    </div>
  )
}
