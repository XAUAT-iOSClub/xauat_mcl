import { CloudDownload, Download, LoaderCircle } from 'lucide'
import { formatTaskBytes } from './layout/taskLabels'
import { StaticLucideIcon } from './ui/AppIcon'

export interface CloudModpackEntry {
  id: string
  name: string
  version: string
  minecraftVersion: string
  loaderLabel: string
  summary?: string
  sizeBytes: number | null
  ready: boolean
  installed: boolean
  downloading: boolean
}

export interface CloudModpacksSectionProps {
  variant: 'full' | 'compact'
  packs: readonly CloudModpackEntry[]
  disabled?: boolean
  onDownload: (pack: CloudModpackEntry) => void
}

export function CloudModpacksSection({
  variant,
  packs,
  disabled = false,
  onDownload
}: CloudModpacksSectionProps): React.JSX.Element {
  if (variant === 'compact') {
    return (
      <section aria-label="云整合包" className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-1">
          <h2 className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-secondary-warm tabular-nums">
            <StaticLucideIcon icon={CloudDownload} size={14} className="text-primary" />
            <span>云整合包（{packs.length}）</span>
          </h2>
        </div>

        <ul aria-label="云整合包列表" className="divide-y divider-warm">
          {packs.map((pack) => (
            <li key={pack.id} className="flex items-center justify-between gap-2.5 px-1 py-2.5">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate text-[14px] font-semibold text-base-content">
                    {pack.name}
                  </span>
                  {pack.installed ? (
                    <span className="shrink-0 text-[13px] font-semibold text-success">已安装</span>
                  ) : null}
                </div>
                <div className="mt-0.5 truncate text-[13px] text-secondary-warm tabular-nums">
                  MC {pack.minecraftVersion} · {pack.loaderLabel}
                </div>
              </div>

              <button
                type="button"
                disabled={disabled || pack.downloading || !pack.ready}
                aria-label={
                  pack.downloading
                    ? `${pack.name} 正在下载`
                    : pack.ready
                      ? `下载 ${pack.name}`
                      : `${pack.name} 暂未发布`
                }
                onClick={() => onDownload(pack)}
                className={`btn btn-xs h-8 min-h-0 shrink-0 rounded-full px-3 text-[13px] font-medium gap-1 ${
                  pack.ready && !pack.downloading ? 'btn-primary' : 'btn-ghost surface-tint'
                }`}
              >
                {pack.downloading ? (
                  <>
                    <StaticLucideIcon icon={LoaderCircle} size={12} className="animate-spin" />
                    <span>下载中</span>
                  </>
                ) : pack.ready ? (
                  <>
                    <StaticLucideIcon icon={Download} size={12} />
                    <span>下载</span>
                  </>
                ) : (
                  <span>暂未发布</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      </section>
    )
  }

  return (
    <section aria-label="云整合包" className="space-y-3">
      <h2 className="text-[16px] font-semibold text-base-content tabular-nums">
        云整合包（{packs.length}）
      </h2>

      <ul aria-label="云整合包列表" className="divide-y divider-warm">
        {packs.map((pack) => (
          <li
            key={pack.id}
            className="flex flex-wrap items-center justify-between gap-4 py-4 first:pt-1"
          >
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                <span className="truncate text-[16px] font-semibold text-base-content">
                  {pack.name}
                </span>
                {pack.installed ? (
                  <span className="text-[13px] font-semibold text-success">已安装</span>
                ) : null}
              </div>

              <div className="mt-1 text-[13px] text-secondary-warm tabular-nums">
                v{pack.version} · MC {pack.minecraftVersion} · {pack.loaderLabel}
                {typeof pack.sizeBytes === 'number' && pack.sizeBytes > 0
                  ? ` · ${formatTaskBytes(pack.sizeBytes)}`
                  : ''}
              </div>
            </div>

            <button
              type="button"
              disabled={disabled || pack.downloading || !pack.ready}
              aria-label={
                pack.downloading
                  ? `${pack.name} 正在下载`
                  : pack.ready
                    ? `下载并安装 ${pack.name}`
                    : `${pack.name} 暂未发布`
              }
              onClick={() => onDownload(pack)}
              className={`btn btn-sm h-9 min-h-0 shrink-0 rounded-full px-4 text-[13px] font-medium gap-1.5 ${
                pack.ready && !pack.downloading ? 'btn-primary' : 'btn-ghost surface-tint'
              }`}
            >
              {pack.downloading ? (
                <>
                  <StaticLucideIcon icon={LoaderCircle} size={14} className="animate-spin" />
                  <span>下载中</span>
                </>
              ) : pack.ready ? (
                <>
                  <StaticLucideIcon icon={Download} size={14} />
                  <span>下载并安装</span>
                </>
              ) : (
                <span>暂未发布</span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
