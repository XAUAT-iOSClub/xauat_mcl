import { useState } from 'react'
import { Check, Coffee, Download, RefreshCw } from 'lucide'
import type { InstanceSummary, JavaScanResult } from '../../../shared/dto'
import { useIpcAction } from '../features/useIpcAction'
import { StaticLucideIcon } from './ui/AppIcon'
import { Button } from './ui/button'
import { Input } from './ui/input'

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
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold flex items-center gap-2">
            <StaticLucideIcon icon={Coffee} size={16} className="text-primary" />
            <span>Java 运行时</span>
          </h2>
          <p className="mt-1 text-[13px] text-secondary-warm break-all tabular-nums">
            {MODE_LABELS[instance.java.mode]}
            {selection ? ` · ${selection}` : ''}
            {instance.runtimeJavaMajor ? ` · 需 Java ${instance.runtimeJavaMajor}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={disabled || action.pending}
            onClick={() => void scanJava()}
            className="surface-tint rounded-full text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={RefreshCw} size={14} />
            <span>扫描</span>
          </Button>

          <Button
            variant="ghost"
            size="sm"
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
            className={`rounded-full text-[13px] font-medium ${
              instance.java.mode === 'auto'
                ? 'bg-[var(--xauat-pill-bg)] text-primary'
                : 'surface-tint'
            }`}
          >
            自动
          </Button>

          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={disabled || action.pending}
            onClick={() =>
              void run(
                '已创建实例 Java 安装任务',
                () => action.run(() => window.api.instances.installJava(instance.id)),
                onTasksChanged
              )
            }
            className="surface-tint rounded-full text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={Download} size={14} />
            <span>安装受管 Java</span>
          </Button>
        </div>
      </div>

      {action.error ? (
        <p
          role="alert"
          className="rounded-[11px] bg-destructive/12 px-3.5 py-2 text-[13px] text-destructive"
        >
          {action.error}
        </p>
      ) : null}
      {message ? <p className="text-[13px] text-success">{message}</p> : null}

      {scan ? (
        <div className="space-y-2.5">
          <p className="text-[13px] text-secondary-warm tabular-nums">
            需 Java {scan.requiredMajor}（{scan.systemArch}）· 匹配：{scan.selected?.path ?? '无'}
          </p>
          {scan.candidates.length === 0 ? (
            <p className="text-[13px] text-secondary-warm">未发现可用 Java</p>
          ) : (
            <ul className="space-y-2">
              {scan.candidates.map((candidate) => (
                <li key={candidate.path} className="py-1 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-foreground truncate">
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
                      <Button
                        variant="ghost"
                        size="xs"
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
                        className="surface-tint rounded-full text-[13px] h-7 px-3"
                      >
                        选用
                      </Button>
                    ) : candidate.compatible ? (
                      <Button
                        variant="ghost"
                        size="xs"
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
                        className="surface-tint rounded-full text-[13px] h-7 px-3 gap-1"
                      >
                        <StaticLucideIcon icon={Check} size={13} />
                        <span>选用</span>
                      </Button>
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
          <span className="text-[13px] font-semibold text-secondary-warm">手动 Java 路径</span>
          <Input
            value={manualPath}
            onChange={(event) => setManualPath(event.target.value)}
            placeholder="/path/to/java"
            className="h-9 rounded-[11px] bg-background/75 text-[14px]"
          />
        </label>
        <Button
          variant="ghost"
          size="sm"
          type="submit"
          disabled={disabled || action.pending || manualPath.trim().length === 0}
          className="surface-tint h-9 rounded-full px-4 text-[13px] font-medium"
        >
          应用
        </Button>
      </form>
    </section>
  )
}
