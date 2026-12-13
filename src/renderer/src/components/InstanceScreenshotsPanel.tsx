import { useCallback, useState } from 'react'
import { Download, Image as ImageIcon, X } from 'lucide'
import type { ScreenshotPreview } from '../../../shared/dto-capabilities'
import type { InstanceSummary } from '../../../shared/dto'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { formatBytes, formatDateTime } from '../features/format'
import { useIpcQuery } from '../features/useIpcQuery'
import { StaticLucideIcon } from './ui/AppIcon'
import { Button } from './ui/button'
import { Checkbox } from './ui/checkbox'

interface InstanceScreenshotsPanelProps {
  instance: InstanceSummary
  disabled: boolean
}

export function InstanceScreenshotsPanel({
  instance,
  disabled
}: InstanceScreenshotsPanelProps): React.JSX.Element {
  const { action, execute, showToast } = useLauncherData()
  const loadScreenshots = useCallback(
    () => window.api.instanceContent.listScreenshots(instance.id),
    [instance.id]
  )
  const screenshots = useIpcQuery(loadScreenshots)
  const [selected, setSelected] = useState<string[]>([])
  const [preview, setPreview] = useState<ScreenshotPreview | null>(null)
  const busy = disabled || action.pending
  const list = screenshots.value ?? []
  const allSelected = list.length > 0 && selected.length === list.length

  const toggleSelected = (fileName: string): void => {
    setSelected((current) =>
      current.includes(fileName)
        ? current.filter((entry) => entry !== fileName)
        : [...current, fileName]
    )
  }

  const handlePreview = async (fileName: string): Promise<void> => {
    try {
      const next = await action.run(() =>
        window.api.instanceContent.readScreenshot(instance.id, fileName)
      )
      setPreview(next)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleExport = (): void => {
    if (selected.length === 0) return
    void execute(
      '截图导出完成',
      () => window.api.instanceContent.exportScreenshots(instance.id, selected),
      (result) => {
        if (!result) {
          showToast('info', '已取消导出')
          return
        }
        showToast(
          'info',
          `已导出 ${result.exported.length} 张截图${
            result.targetDirectory ? `到 ${result.targetDirectory}` : ''
          }`
        )
      }
    )
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[15px] font-semibold">截图（{list.length}）</h3>
        <div className="flex items-center gap-1.5">
          <label className="flex cursor-pointer items-center gap-1.5 text-[13px]">
            <Checkbox
              checked={allSelected}
              onCheckedChange={() =>
                setSelected(allSelected ? [] : list.map((shot) => shot.fileName))
              }
              disabled={busy || list.length === 0}
            />
            <span>全选</span>
          </label>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={busy || selected.length === 0}
            onClick={handleExport}
            className="surface-tint h-8 rounded-full px-3.5 text-[13px] gap-1"
          >
            <StaticLucideIcon icon={Download} size={13} />
            <span>导出选中（{selected.length}）</span>
          </Button>
        </div>
      </div>

      {screenshots.error ? (
        <p role="alert" className="text-[13px] text-destructive">
          {screenshots.error}
        </p>
      ) : null}

      {list.length === 0 ? (
        <p className="text-[13px] text-secondary-warm">
          {screenshots.loading ? '读取截图中…' : '暂无截图，游戏内按 F2 可截图。'}
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {list.map((shot) => (
            <li
              key={shot.fileName}
              className="flex items-center gap-2 rounded-[11px] bg-background/55 px-3 py-2 text-[13px]"
            >
              <Checkbox
                checked={selected.includes(shot.fileName)}
                onCheckedChange={() => toggleSelected(shot.fileName)}
                aria-label={`选择截图 ${shot.fileName}`}
                disabled={busy}
                className="shrink-0"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePreview(shot.fileName)}
                className="min-w-0 flex-1 cursor-pointer text-left"
              >
                <span className="flex items-center gap-1.5">
                  <StaticLucideIcon icon={ImageIcon} size={13} className="text-primary" />
                  <span className="truncate font-medium">{shot.fileName}</span>
                </span>
                <span className="flex items-center gap-x-2 text-[12px] text-secondary-warm tabular-nums">
                  <span>{formatDateTime(shot.takenAt)}</span>
                  <span>{formatBytes(shot.sizeBytes)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {preview ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/55 p-8">
          <div className="max-h-full max-w-[min(960px,100%)] overflow-auto rounded-[13px] bg-background p-3 text-foreground shadow-xl">
            <div className="flex items-center justify-between gap-3 pb-2">
              <span className="truncate text-[13px] font-semibold">{preview.fileName}</span>
              <button
                type="button"
                aria-label="关闭截图预览"
                onClick={() => setPreview(null)}
                className="surface-tint-hover flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-secondary-warm hover:text-foreground"
              >
                <StaticLucideIcon icon={X} size={15} />
              </button>
            </div>
            <img
              src={preview.dataUrl}
              alt={preview.fileName}
              className="max-h-[70vh] w-auto rounded-lg object-contain"
              style={{ imageRendering: 'auto' }}
            />
            <p className="pt-1.5 text-[12px] text-secondary-warm tabular-nums">
              {preview.width && preview.height ? `${preview.width}×${preview.height} ` : ''}
              {formatBytes(preview.sizeBytes)}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  )
}
