import { useState } from 'react'
import { Check, Coffee, Download, RefreshCw } from 'lucide'
import type { InstanceSummary, JavaScanResult } from '../../../shared/dto'
import { useIpcAction } from '../features/useIpcAction'
import { StaticLucideIcon } from './ui/AppIcon'

interface InstanceJavaControlsProps {
  instance: InstanceSummary
  disabled: boolean
  onChanged: () => void
  onTasksChanged: () => void
}

const MODE_LABELS = {
  auto: '自动',
  manual: '手动',
  managed: '受管'
} as const

export function InstanceJavaControls({
  instance,
  disabled,
  onChanged,
  onTasksChanged
}: InstanceJavaControlsProps): React.JSX.Element {
  const action = useIpcAction()
  const [scan, setScan] = useState<JavaScanResult | null>(null)
  const [manualPath, setManualPath] = useState(instance.java.path ?? '')
  const [knownJavaPath, setKnownJavaPath] = useState(instance.java.path)
  const [message, setMessage] = useState('')

  if (knownJavaPath !== instance.java.path) {
    setKnownJavaPath(instance.java.path)
    setManualPath(instance.java.path ?? '')
  }

  const run = async (
    label: string,
    operation: () => Promise<unknown>,
    after?: () => void
  ): Promise<void> => {
    try {
      await operation()
      setMessage(label)
      after?.()
    } catch {
      setMessage('')
    }
  }

  const scanJava = (): Promise<void> =>
    run('实例 Java 扫描完成', async () => {
      const result = await action.run(() => window.api.instances.scanJava(instance.id))
      setScan(result)
      return result
    })

  const selection =
    instance.java.mode === 'manual'
      ? instance.java.path
      : instance.java.mode === 'managed'
        ? instance.java.runtimeId
        : '自动匹配'

  return (
    <section className="pt-5 border-t divider-warm space-y-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold flex items-center gap-2">
            <StaticLucideIcon icon={Coffee} size={16} className="text-primary" />
            <span>Java 运行时配置</span>
          </h2>
          <p className="mt-1 text-[13px] text-secondary-warm break-all tabular-nums">
            当前策略：{MODE_LABELS[instance.java.mode]}
            {selection ? ` · ${selection}` : ''}
            {instance.runtimeJavaMajor ? ` · 需要 Java ${instance.runtimeJavaMajor}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={disabled || action.pending}
            onClick={() => void scanJava()}
            className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={RefreshCw} size={14} />
            <span>扫描实例 Java</span>
          </button>

          <button
            type="button"
            disabled={disabled || action.pending}
            onClick={() =>
              void run(
                '已切换实例为自动选择 Java',
                () =>
                  action.run(() => window.api.instances.selectJava(instance.id, { mode: 'auto' })),
                onChanged
              )
            }
            className={`btn btn-sm btn-ghost rounded-[10px] text-[13px] font-medium ${
              instance.java.mode === 'auto'
                ? 'bg-[var(--xauat-pill-bg)] border border-[var(--xauat-pill-border)]'
                : 'surface-tint'
            }`}
          >
            自动选择
          </button>

          <button
            type="button"
            disabled={disabled || action.pending}
            onClick={() =>
              void run(
                '已创建实例 Java 安装任务',
                () => action.run(() => window.api.instances.installJava(instance.id)),
                onTasksChanged
              )
            }
            className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={Download} size={14} />
            <span>安装匹配的受管 Java</span>
          </button>
        </div>
      </div>

      {action.error ? (
        <p role="alert" className="rounded-[10px] bg-error/12 px-3 py-2 text-[13px] text-error">
          错误：{action.error}
        </p>
      ) : null}
      {message ? <p className="text-[13px] text-success">{message}</p> : null}

      {scan ? (
        <div className="rounded-[14px] surface-tint p-3.5 space-y-2.5">
          <p className="text-[13px] text-secondary-warm tabular-nums">
            需要 Java {scan.requiredMajor}（{scan.systemArch}），当前匹配：
            {scan.selected?.path ?? '无'}
          </p>
          {scan.candidates.length === 0 ? (
            <p className="text-[13px] text-secondary-warm">未扫描到可用 Java 候选。</p>
          ) : (
            <ul className="divide-y divider-warm">
              {scan.candidates.map((candidate) => (
                <li
                  key={candidate.path}
                  className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-base-content truncate">
                      {candidate.path}
                    </div>
                    <div className="text-[13px] text-secondary-warm tabular-nums">
                      Java {candidate.version} · {candidate.arch} · {candidate.source} ·{' '}
                      <span className={candidate.compatible ? 'text-success' : 'text-warning'}>
                        {candidate.compatible ? '兼容' : '不兼容'}
                      </span>
                    </div>
                  </div>
                  <div className="shrink-0 flex items-center gap-1.5">
                    {candidate.managedRuntimeId ? (
                      <button
                        type="button"
                        disabled={disabled || action.pending || !candidate.compatible}
                        onClick={() =>
                          void run(
                            '已切换实例为受管 Java',
                            () =>
                              action.run(() =>
                                window.api.instances.selectJava(instance.id, {
                                  mode: 'managed',
                                  runtimeId: candidate.managedRuntimeId ?? ''
                                })
                              ),
                            onChanged
                          )
                        }
                        className="btn btn-xs btn-ghost surface-tint rounded-[8px] text-[13px] h-7 px-2.5"
                      >
                        使用该运行时
                      </button>
                    ) : candidate.compatible ? (
                      <button
                        type="button"
                        disabled={disabled || action.pending}
                        onClick={() =>
                          void run(
                            '已切换实例为手动 Java',
                            () =>
                              action.run(() =>
                                window.api.instances.selectJava(instance.id, {
                                  mode: 'manual',
                                  path: candidate.path
                                })
                              ),
                            onChanged
                          )
                        }
                        className="btn btn-xs btn-ghost surface-tint rounded-[8px] text-[13px] h-7 px-2.5 gap-1"
                      >
                        <StaticLucideIcon icon={Check} size={13} />
                        <span>选用</span>
                      </button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          void run(
            '已切换实例为手动 Java',
            () =>
              action.run(() =>
                window.api.instances.selectJava(instance.id, {
                  mode: 'manual',
                  path: manualPath
                })
              ),
            onChanged
          )
        }}
        className="flex flex-wrap items-end gap-2.5"
      >
        <label className="flex-1 min-w-[220px] space-y-1">
          <span className="text-[13px] font-medium text-secondary-warm">手动 Java 路径</span>
          <input
            value={manualPath}
            onChange={(event) => setManualPath(event.target.value)}
            placeholder="输入 java 可执行文件完整路径"
            className="input input-bordered w-full h-9 rounded-[11px] bg-base-100/75 text-[14px] border-[var(--xauat-border-subtle)] focus:border-primary focus:outline-none"
          />
        </label>
        <button
          type="submit"
          disabled={disabled || action.pending || manualPath.trim().length === 0}
          className="btn btn-sm btn-ghost surface-tint h-9 rounded-[11px] px-4 text-[13px] font-medium"
        >
          使用该 Java
        </button>
      </form>
    </section>
  )
}
