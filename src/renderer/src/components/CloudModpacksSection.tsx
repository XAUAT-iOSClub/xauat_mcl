import { CloudDownload, Download, LoaderCircle, Sparkles } from 'lucide'
import { formatTaskBytes } from './layout/taskLabels'
import { StaticLucideIcon } from './ui/AppIcon'

export interface CloudModpackEntry {
  id: string
  name: string
  version: string
  minecraftVersion: string
  loaderLabel: string
  summary: string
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
          <h2 className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-secondary-warm">
            <StaticLucideIcon icon={CloudDownload} size={13} className="text-primary" />
            <span>云整合包（{packs.length}）</span>
          </h2>
        </div>

        <ul aria-label="云整合包列表" className="space-y-1.5">
          {packs.map((pack) => (
            <li
              key={pack.id}
              className="flex items-center justify-between gap-2.5 rounded-[14px] border border-[var(--xauat-border-subtle)] surface-tint px-3 py-2.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="truncate text-[13px] font-medium text-base-content">
                    {pack.name}
                  </span>
                  {pack.installed ? (
                    <span className="shrink-0 rounded-full bg-success/15 px-1.5 py-0.5 text-[11px] font-semibold leading-none text-success">
                      已安装
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 truncate text-[12px] text-secondary-warm tabular-nums">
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
                className={`btn btn-xs h-8 min-h-0 shrink-0 rounded-[10px] px-2.5 text-[12px] font-medium gap-1 ${
                  pack.ready && !pack.downloading
                    ? 'btn-primary'
                    : 'btn-ghost surface-tint border border-[var(--xauat-border-subtle)]'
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

        <p className="px-1 text-[11px] leading-[1.45] text-secondary-warm">
          更多社团云整合包将在 S2 云目录服务就绪后自动同步。
        </p>
      </section>
    )
  }

  return (
    <section aria-label="云整合包" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-[16px] font-semibold text-base-content">云整合包</h2>
          <span className="rounded-full surface-tint px-2 py-0.5 text-[12px] font-semibold tabular-nums text-secondary-warm">
            {packs.length}
          </span>
        </div>
        <p className="text-[13px] text-secondary-warm">
          社团官方维护整合包，一键下载、校验并安装为独立实例
        </p>
      </div>

      <ul aria-label="云整合包列表" className="space-y-2.5">
        {packs.map((pack) => (
          <li
            key={pack.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-[16px] border border-[var(--xauat-border-subtle)] surface-tint px-4 py-3.5"
          >
            <div className="flex min-w-0 flex-1 items-start gap-3.5">
              <div className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-primary/14 text-primary">
                <StaticLucideIcon icon={Sparkles} size={19} />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-[15px] font-semibold text-base-content">
                    {pack.name}
                  </span>
                  <span className="rounded-full bg-primary/14 px-2 py-0.5 text-[11px] font-semibold leading-none text-primary">
                    社团推荐
                  </span>
                  {pack.installed ? (
                    <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-semibold leading-none text-success">
                      已安装
                    </span>
                  ) : null}
                </div>

                <div className="mt-1 text-[12px] text-secondary-warm tabular-nums">
                  v{pack.version} · MC {pack.minecraftVersion} · {pack.loaderLabel}
                  {typeof pack.sizeBytes === 'number' && pack.sizeBytes > 0
                    ? ` · ${formatTaskBytes(pack.sizeBytes)}`
                    : ''}
                </div>

                <p className="mt-1 text-[13px] leading-[1.45] text-secondary-warm">
                  {pack.summary}
                </p>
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
              className={`btn btn-sm h-9 min-h-0 shrink-0 rounded-[11px] px-4 text-[13px] font-medium gap-1.5 ${
                pack.ready && !pack.downloading
                  ? 'btn-primary'
                  : 'btn-ghost surface-tint border border-[var(--xauat-border-subtle)]'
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

      <p className="text-[12px] leading-[1.5] text-secondary-warm">
        更多社团云整合包与自动更新检测将在 S2 云目录服务就绪后自动同步。
      </p>
    </section>
  )
}
