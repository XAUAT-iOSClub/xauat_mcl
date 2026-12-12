import { useCallback, useMemo, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  Check,
  Copy,
  HardDriveDownload,
  RefreshCw,
  Stethoscope,
  Trash2,
  Wrench
} from 'lucide'
import type {
  AccountSummary,
  DiagnosticReport,
  InstanceCopyPreview,
  InstancePreferencesPatch,
  RepairPlan,
  RestorePreview
} from '../../../shared/dto-capabilities'
import type { InstanceSummary } from '../../../shared/dto'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { formatBytes, formatDateTime } from '../features/format'
import { useIpcQuery } from '../features/useIpcQuery'
import { StaticLucideIcon } from './ui/AppIcon'

const INPUT_CLASS =
  'input input-bordered h-9 rounded-[11px] bg-base-100/75 text-[13px] border-[var(--xauat-border-subtle)] focus:border-primary focus:outline-none'

const CATEGORY_LABELS: Record<string, string> = {
  java: 'Java',
  memory: '内存',
  graphics: '图形',
  mods: '模组',
  integrity: '文件完整性',
  auth: '账号认证',
  network: '网络',
  storage: '存储',
  unknown: '未知'
}

const CONFIDENCE_LABELS: Record<string, string> = {
  low: '低',
  medium: '中',
  high: '高'
}

interface InstanceManagePanelProps {
  instance: InstanceSummary
  running: boolean
  disabled: boolean
  onChanged: () => void
  onTasksChanged: () => void
}

export function InstanceManagePanel({
  instance,
  running,
  disabled,
  onChanged,
  onTasksChanged
}: InstanceManagePanelProps): React.JSX.Element {
  const { action, execute } = useLauncherData()
  const busy = disabled || action.pending || running

  /* Rename */
  const [nameInput, setNameInput] = useState(instance.name)

  /* Preferences */
  const preferences = instance.preferences
  const [useCustomMemory, setUseCustomMemory] = useState(Boolean(preferences?.memory))
  const [memoryMin, setMemoryMin] = useState(String(preferences?.memory?.minMb ?? 2048))
  const [memoryMax, setMemoryMax] = useState(String(preferences?.memory?.maxMb ?? 4096))
  const [useCustomWindow, setUseCustomWindow] = useState(Boolean(preferences?.window))
  const [windowWidth, setWindowWidth] = useState(String(preferences?.window?.width ?? 1280))
  const [windowHeight, setWindowHeight] = useState(String(preferences?.window?.height ?? 720))
  const [windowFullscreen, setWindowFullscreen] = useState(
    Boolean(preferences?.window?.fullscreen)
  )
  const [accountRef, setAccountRef] = useState<string>(preferences?.accountRef ?? '')

  const loadAccounts = useCallback(() => window.api.accounts.list(), [])
  const accounts = useIpcQuery<AccountSummary[]>(loadAccounts)

  /* Copy */
  const [copyName, setCopyName] = useState(`${instance.name} 副本`)
  const [copySaves, setCopySaves] = useState(true)
  const [copyScreenshots, setCopyScreenshots] = useState(false)
  const [copyPreview, setCopyPreview] = useState<InstanceCopyPreview | null>(null)

  /* Backup / restore */
  const [backupSaves, setBackupSaves] = useState(true)
  const [backupScreenshots, setBackupScreenshots] = useState(false)
  const loadBackups = useCallback(
    () => window.api.instanceOperations.listBackups(instance.id),
    [instance.id]
  )
  const backups = useIpcQuery(loadBackups)
  const [restoreTarget, setRestoreTarget] = useState<string | null>(null)
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null)
  const [restoreName, setRestoreName] = useState('')

  /* Diagnostics */
  const [report, setReport] = useState<DiagnosticReport | null>(null)
  const [repairPlan, setRepairPlan] = useState<RepairPlan | null>(null)
  const [confirmRepair, setConfirmRepair] = useState(false)

  const memoryValid = useMemo(() => {
    if (!useCustomMemory) return true
    const min = Number(memoryMin)
    const max = Number(memoryMax)
    return (
      Number.isInteger(min) &&
      Number.isInteger(max) &&
      min >= 256 &&
      max <= 65536 &&
      min <= max
    )
  }, [useCustomMemory, memoryMin, memoryMax])

  const windowValid = useMemo(() => {
    if (!useCustomWindow) return true
    const width = Number(windowWidth)
    const height = Number(windowHeight)
    return (
      Number.isInteger(width) &&
      Number.isInteger(height) &&
      width >= 320 &&
      width <= 7680 &&
      height >= 240 &&
      height <= 4320
    )
  }, [useCustomWindow, windowWidth, windowHeight])

  const handleRename = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const name = nameInput.trim()
    if (!name || name === instance.name) return
    void execute(
      '实例已重命名',
      () => window.api.instanceOperations.rename(instance.id, name),
      onChanged
    )
  }

  const handleSavePreferences = (): void => {
    if (!memoryValid || !windowValid) return
    const patch: InstancePreferencesPatch = {
      memory: useCustomMemory
        ? { minMb: Number(memoryMin), maxMb: Number(memoryMax) }
        : null,
      window: useCustomWindow
        ? {
            width: Number(windowWidth),
            height: Number(windowHeight),
            fullscreen: windowFullscreen
          }
        : null,
      accountRef: accountRef ? accountRef : null
    }
    void execute(
      '实例偏好已保存',
      () => window.api.instanceOperations.updatePreferences(instance.id, patch),
      onChanged
    )
  }

  const handleCopyPreview = async (): Promise<void> => {
    try {
      const preview = await action.run(() =>
        window.api.instanceOperations.copyPreview(instance.id, {
          name: copyName.trim() || undefined,
          includeSaves: copySaves,
          includeScreenshots: copyScreenshots
        })
      )
      setCopyPreview(preview)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleCopy = (): void => {
    void execute(
      '复制实例任务已创建',
      () =>
        window.api.instanceOperations.copy(instance.id, {
          name: copyName.trim() || undefined,
          includeSaves: copySaves,
          includeScreenshots: copyScreenshots
        }),
      () => {
        setCopyPreview(null)
        onTasksChanged()
        onChanged()
      }
    )
  }

  const handleBackup = (): void => {
    void execute(
      '备份任务已创建',
      () =>
        window.api.instanceOperations.backup(instance.id, {
          includeSaves: backupSaves,
          includeScreenshots: backupScreenshots
        }),
      () => {
        onTasksChanged()
        backups.reload()
      }
    )
  }

  const handleRestorePreview = async (backupId: string): Promise<void> => {
    setRestoreTarget(backupId)
    try {
      const preview = await action.run(() =>
        window.api.instanceOperations.restorePreview(instance.id, backupId)
      )
      setRestorePreview(preview)
      setRestoreName('')
    } catch {
      setRestoreTarget(null)
    }
  }

  const handleRestore = (): void => {
    if (!restoreTarget) return
    void execute(
      '恢复实例任务已创建',
      () =>
        window.api.instanceOperations.restore(
          instance.id,
          restoreTarget,
          restoreName.trim() || undefined
        ),
      () => {
        setRestoreTarget(null)
        setRestorePreview(null)
        onTasksChanged()
        onChanged()
      }
    )
  }

  const handleAnalyze = async (): Promise<void> => {
    try {
      const next = await action.run(() => window.api.diagnostics.analyze(instance.id))
      setReport(next)
      setRepairPlan(null)
      setConfirmRepair(false)
    } catch {
      // Error surfaced via toast
    }
  }

  const handlePlanRepair = async (): Promise<void> => {
    try {
      const plan = await action.run(() => window.api.diagnostics.planRepair(instance.id))
      setRepairPlan(plan)
      setConfirmRepair(false)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleApplyRepair = (): void => {
    if (!repairPlan) return
    setConfirmRepair(false)
    void execute(
      '修复任务已创建',
      () => window.api.diagnostics.applyRepair(repairPlan.planId),
      () => {
        onTasksChanged()
        onChanged()
      }
    )
  }

  return (
    <div className="space-y-7">
      {running ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-[11px] bg-warning/15 px-4 py-2.5 text-[13px]"
        >
          <StaticLucideIcon icon={AlertTriangle} size={15} className="text-warning" />
          <span>实例正在运行，管理操作已暂时禁用。</span>
        </div>
      ) : null}

      {/* 重命名 */}
      <section className="space-y-2.5">
        <h3 className="text-[15px] font-semibold">实例名称</h3>
        <form onSubmit={handleRename} className="flex flex-wrap items-center gap-2">
          <input
            value={nameInput}
            onChange={(event) => setNameInput(event.target.value)}
            aria-label="实例名称"
            disabled={busy}
            className={`${INPUT_CLASS} w-[280px]`}
          />
          <button
            type="submit"
            disabled={busy || nameInput.trim().length === 0 || nameInput.trim() === instance.name}
            className="btn btn-sm btn-ghost surface-tint h-9 rounded-full px-4 text-[13px] font-medium"
          >
            保存名称
          </button>
        </form>
        <p className="text-[12px] text-secondary-warm">
          仅修改显示名称，不会移动实例目录或改变实例 ID。
        </p>
      </section>

      {/* 实例偏好 */}
      <section className="space-y-3">
        <h3 className="text-[15px] font-semibold">实例偏好</h3>

        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={useCustomMemory}
            onChange={(event) => setUseCustomMemory(event.target.checked)}
            disabled={busy}
            className="checkbox checkbox-sm"
          />
          <span>为该实例单独设置内存</span>
        </label>
        {useCustomMemory ? (
          <div className="flex flex-wrap items-center gap-2 pl-6 text-[13px]">
            <input
              type="number"
              min={256}
              max={65536}
              value={memoryMin}
              onChange={(event) => setMemoryMin(event.target.value)}
              aria-label="实例最小内存 (MB)"
              disabled={busy}
              className={`${INPUT_CLASS} w-28 tabular-nums`}
            />
            <span className="text-secondary-warm">至</span>
            <input
              type="number"
              min={256}
              max={65536}
              value={memoryMax}
              onChange={(event) => setMemoryMax(event.target.value)}
              aria-label="实例最大内存 (MB)"
              disabled={busy}
              className={`${INPUT_CLASS} w-28 tabular-nums`}
            />
            <span className="text-secondary-warm">MB</span>
            {!memoryValid ? (
              <span className="text-error">请输入 256–65536，且最小不超过最大</span>
            ) : null}
          </div>
        ) : null}

        <label className="flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={useCustomWindow}
            onChange={(event) => setUseCustomWindow(event.target.checked)}
            disabled={busy}
            className="checkbox checkbox-sm"
          />
          <span>为该实例单独设置窗口尺寸</span>
        </label>
        {useCustomWindow ? (
          <div className="flex flex-wrap items-center gap-2 pl-6 text-[13px]">
            <input
              type="number"
              min={320}
              max={7680}
              value={windowWidth}
              onChange={(event) => setWindowWidth(event.target.value)}
              aria-label="窗口宽度"
              disabled={busy}
              className={`${INPUT_CLASS} w-24 tabular-nums`}
            />
            <span className="text-secondary-warm">×</span>
            <input
              type="number"
              min={240}
              max={4320}
              value={windowHeight}
              onChange={(event) => setWindowHeight(event.target.value)}
              aria-label="窗口高度"
              disabled={busy}
              className={`${INPUT_CLASS} w-24 tabular-nums`}
            />
            <label className="ml-1 flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={windowFullscreen}
                onChange={(event) => setWindowFullscreen(event.target.checked)}
                disabled={busy}
                className="checkbox checkbox-sm"
              />
              <span>全屏</span>
            </label>
            {!windowValid ? (
              <span className="text-error">宽 320–7680，高 240–4320</span>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <label htmlFor="instance-account-ref" className="text-secondary-warm">
            启动账号
          </label>
          <select
            id="instance-account-ref"
            value={accountRef}
            onChange={(event) => setAccountRef(event.target.value)}
            disabled={busy}
            className={`${INPUT_CLASS} w-[280px]`}
          >
            <option value="">跟随全局当前账号</option>
            {(accounts.value ?? []).map((account) => (
              <option key={account.key} value={account.key}>
                {account.displayName}（
                {account.providerId === 'microsoft' ? 'Microsoft' : 'Yggdrasil'}）
              </option>
            ))}
          </select>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={busy || !memoryValid || !windowValid}
            onClick={handleSavePreferences}
            className="btn btn-primary btn-sm h-9 rounded-full px-4 text-[13px] font-medium"
          >
            保存实例偏好
          </button>
        </div>
      </section>

      {/* 复制实例 */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-2">
          <StaticLucideIcon icon={Copy} size={15} className="text-primary" />
          <h3 className="text-[15px] font-semibold">复制实例</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
          <input
            value={copyName}
            onChange={(event) => setCopyName(event.target.value)}
            aria-label="副本名称"
            disabled={busy}
            className={`${INPUT_CLASS} w-[240px]`}
          />
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={copySaves}
              onChange={(event) => setCopySaves(event.target.checked)}
              disabled={busy}
              className="checkbox checkbox-sm"
            />
            <span>包含存档</span>
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={copyScreenshots}
              onChange={(event) => setCopyScreenshots(event.target.checked)}
              disabled={busy}
              className="checkbox checkbox-sm"
            />
            <span>包含截图</span>
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleCopyPreview()}
            className="btn btn-sm btn-ghost surface-tint h-9 rounded-full px-4 text-[13px] font-medium"
          >
            预览
          </button>
        </div>
        {copyPreview ? (
          <div className="space-y-1.5 rounded-[11px] bg-base-100/60 px-3.5 py-2.5 text-[13px]">
            <p className="tabular-nums">
              副本「{copyPreview.name}」· {copyPreview.fileCount} 个文件 ·{' '}
              {formatBytes(copyPreview.totalBytes)}
            </p>
            {copyPreview.excluded.length > 0 ? (
              <p className="text-secondary-warm">
                将排除：{copyPreview.excluded.join('、')}
              </p>
            ) : null}
            <div className="flex justify-end">
              <button
                type="button"
                disabled={busy}
                onClick={handleCopy}
                className="btn btn-primary btn-sm h-8 min-h-0 rounded-full px-3.5 text-[13px] font-medium"
              >
                创建副本
              </button>
            </div>
          </div>
        ) : null}
      </section>

      {/* 备份与恢复 */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-2">
          <StaticLucideIcon icon={HardDriveDownload} size={15} className="text-primary" />
          <h3 className="text-[15px] font-semibold">实例备份</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={backupSaves}
              onChange={(event) => setBackupSaves(event.target.checked)}
              disabled={busy}
              className="checkbox checkbox-sm"
            />
            <span>包含存档</span>
          </label>
          <label className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={backupScreenshots}
              onChange={(event) => setBackupScreenshots(event.target.checked)}
              disabled={busy}
              className="checkbox checkbox-sm"
            />
            <span>包含截图</span>
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={handleBackup}
            className="btn btn-primary btn-sm h-9 rounded-full px-4 text-[13px] font-medium"
          >
            创建备份
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => backups.reload()}
            className="btn btn-sm btn-ghost surface-tint h-9 rounded-full px-3 text-[13px] gap-1.5"
          >
            <StaticLucideIcon icon={RefreshCw} size={13} />
            <span>刷新</span>
          </button>
        </div>
        <p className="text-[12px] text-secondary-warm">
          备份排除账号凭据与日志；恢复会创建为新实例，原实例保持不变。
        </p>
        {backups.error ? (
          <p role="alert" className="text-[13px] text-error">
            {backups.error}
          </p>
        ) : null}
        {(backups.value ?? []).length === 0 ? (
          <p className="text-[13px] text-secondary-warm">
            {backups.loading ? '读取备份中…' : '暂无备份'}
          </p>
        ) : (
          <ul className="space-y-1">
            {(backups.value ?? []).map((backup) => (
              <li
                key={backup.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] bg-base-100/55 px-3.5 py-2 text-[13px]"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{backup.fileName}</span>
                  <span className="block text-secondary-warm tabular-nums">
                    {formatDateTime(backup.createdAt)} · {formatBytes(backup.sizeBytes)}
                    {backup.includeSaves ? ' · 含存档' : ''}
                    {backup.includeScreenshots ? ' · 含截图' : ''}
                  </span>
                </span>
                <span className="flex items-center gap-1.5">
                  {restoreTarget === backup.id && restorePreview ? (
                    <>
                      <input
                        value={restoreName}
                        onChange={(event) => setRestoreName(event.target.value)}
                        placeholder={`默认：${restorePreview.name}`}
                        aria-label="恢复后的实例名称"
                        disabled={busy}
                        className={`${INPUT_CLASS} w-44`}
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={handleRestore}
                        className="btn btn-primary btn-xs h-8 min-h-0 rounded-full px-3 text-[13px]"
                      >
                        确认恢复
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRestoreTarget(null)
                          setRestorePreview(null)
                        }}
                        className="btn btn-ghost btn-xs h-8 min-h-0 rounded-full px-2 text-[13px]"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRestorePreview(backup.id)}
                      className="btn btn-sm btn-ghost surface-tint h-8 min-h-0 rounded-full px-3.5 text-[13px] font-medium"
                    >
                      恢复为新实例
                    </button>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        {restoreTarget && restorePreview ? (
          <p className="text-[13px] text-secondary-warm tabular-nums">
            将恢复：MC {restorePreview.minecraftVersion} · {restorePreview.loaderType}{' '}
            {restorePreview.loaderVersion} · {restorePreview.fileCount} 个文件 ·{' '}
            {formatBytes(restorePreview.totalBytes)}
          </p>
        ) : null}
      </section>

      {/* 诊断与修复 */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-2">
          <StaticLucideIcon icon={Stethoscope} size={15} className="text-primary" />
          <h3 className="text-[15px] font-semibold">诊断与修复</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={disabled || action.pending}
            onClick={() => void handleAnalyze()}
            className="btn btn-sm btn-ghost surface-tint h-9 rounded-full px-4 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={Stethoscope} size={14} />
            <span>分析日志</span>
          </button>
          <button
            type="button"
            disabled={disabled || action.pending}
            onClick={() => void handlePlanRepair()}
            className="btn btn-sm btn-ghost surface-tint h-9 rounded-full px-4 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={Wrench} size={14} />
            <span>生成修复计划</span>
          </button>
        </div>

        {report ? (
          <div className="space-y-2 rounded-[11px] bg-base-100/55 px-3.5 py-3 text-[13px]">
            <p className="text-secondary-warm tabular-nums">
              来源 {report.logSource} · 读取 {report.readLines} 行（
              {formatBytes(report.readBytes)}）· {formatDateTime(report.analyzedAt)}
              {report.truncated ? ' · 日志已截断' : ''}
            </p>
            {report.findings.length === 0 ? (
              <p className="text-secondary-warm">
                {report.unknown ? '未发现已知问题，日志内容有限。' : '未发现已知问题。'}
              </p>
            ) : (
              <ul className="space-y-2">
                {report.findings.map((finding) => (
                  <li key={`${finding.ruleId}:${finding.title}`} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">{finding.title}</span>
                      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[12px] text-primary">
                        {CATEGORY_LABELS[finding.category] ?? finding.category}
                      </span>
                      <span className="text-[12px] text-secondary-warm tabular-nums">
                        置信度 {CONFIDENCE_LABELS[finding.confidence] ?? finding.confidence}
                      </span>
                    </div>
                    <p className="text-secondary-warm">{finding.description}</p>
                    {finding.evidence.length > 0 ? (
                      <ul className="space-y-0.5">
                        {finding.evidence.slice(0, 5).map((evidence) => (
                          <li
                            key={`${finding.ruleId}:${evidence.line}`}
                            className="truncate rounded bg-base-100/75 px-2 py-0.5 font-mono text-[12px] text-secondary-warm"
                          >
                            L{evidence.line}: {evidence.text}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {finding.actions.length > 0 ? (
                      <p className="text-[12px] text-secondary-warm">
                        建议：{finding.actions.map((actionRef) => actionRef.label).join('、')}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {repairPlan ? (
          <div className="space-y-2 rounded-[11px] bg-base-100/55 px-3.5 py-3 text-[13px]">
            <p className="font-semibold">
              修复计划（实例 revision {repairPlan.revision}）
            </p>
            {repairPlan.actions.length === 0 ? (
              <p className="text-secondary-warm">当前无需修复的动作。</p>
            ) : (
              <ul className="space-y-1">
                {repairPlan.actions.map((repairAction) => (
                  <li key={repairAction.actionId} className="flex items-start justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block font-medium">{repairAction.description}</span>
                      {repairAction.files.length > 0 ? (
                        <span className="block truncate text-[12px] text-secondary-warm">
                          {repairAction.files.join('、')}
                        </span>
                      ) : null}
                    </span>
                    {repairAction.requiresBackup ? (
                      <span className="shrink-0 text-[12px] text-warning">执行前备份</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center justify-end gap-2">
              {confirmRepair ? (
                <>
                  <span className="text-[13px] text-secondary-warm">
                    修复会改写实例文件，确认执行？
                  </span>
                  <button
                    type="button"
                    disabled={disabled || action.pending}
                    onClick={handleApplyRepair}
                    className="btn btn-error btn-sm h-8 min-h-0 rounded-full px-3.5 text-[13px] font-medium"
                  >
                    确认修复
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRepair(false)}
                    className="btn btn-ghost btn-sm h-8 min-h-0 rounded-full px-3 text-[13px]"
                  >
                    取消
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={disabled || action.pending || repairPlan.actions.length === 0}
                  onClick={() => setConfirmRepair(true)}
                  className="btn btn-primary btn-sm h-8 min-h-0 rounded-full px-3.5 text-[13px] font-medium gap-1.5"
                >
                  <StaticLucideIcon icon={Check} size={13} />
                  <span>执行修复</span>
                </button>
              )}
            </div>
          </div>
        ) : null}
      </section>

      <p className="flex items-center gap-1.5 text-[12px] text-secondary-warm">
        <StaticLucideIcon icon={Trash2} size={12} />
        <span>删除实例请在页头操作；删除不可恢复，请先创建备份。</span>
      </p>
    </div>
  )
}
