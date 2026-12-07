import { useState } from 'react'
import type { InstanceSummary, JavaScanResult } from '../../../shared/dto'
import { useIpcAction } from '../features/useIpcAction'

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
    <div>
      <p>
        运行环境：Java {MODE_LABELS[instance.java.mode]}
        {selection ? ` / ${selection}` : ''}
        {instance.runtimeJavaMajor ? ` / 需要主版本 ${instance.runtimeJavaMajor}` : ''}
      </p>
      {action.error ? <p role="alert">错误：{action.error}</p> : null}
      {message ? <p>{message}</p> : null}
      <button type="button" disabled={disabled || action.pending} onClick={() => void scanJava()}>
        扫描实例 Java
      </button>{' '}
      <button
        type="button"
        disabled={disabled || action.pending}
        onClick={() =>
          void run(
            '已切换实例为自动选择 Java',
            () => action.run(() => window.api.instances.selectJava(instance.id, { mode: 'auto' })),
            onChanged
          )
        }
      >
        自动选择
      </button>{' '}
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
      >
        安装匹配的受管 Java
      </button>
      {scan ? (
        <>
          <p>
            需要 Java {scan.requiredMajor}（{scan.systemArch}），已选择：
            {scan.selected?.path ?? '无'}
          </p>
          <ul>
            {scan.candidates.map((candidate) => (
              <li key={candidate.path}>
                {candidate.path} / {candidate.version} / {candidate.source} /{' '}
                {candidate.compatible ? '兼容' : '不兼容'}
                {candidate.managedRuntimeId ? (
                  <>
                    {' '}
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
                    >
                      使用该运行时
                    </button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </>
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
      >
        <label>
          手动 Java 路径{' '}
          <input value={manualPath} onChange={(event) => setManualPath(event.target.value)} />
        </label>
        <button
          type="submit"
          disabled={disabled || action.pending || manualPath.trim().length === 0}
        >
          使用该 Java
        </button>
      </form>
    </div>
  )
}
