import { useState, type FormEvent } from 'react'
import {
  Check,
  Compass,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  Info,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Shield,
  Sun,
  Wrench,
  type IconNode
} from 'lucide'
import { PUBLIC_CONFIG } from '../../../shared/config'
import type {
  AuthlibInjectorStatus,
  DownloadStrategy,
  FixedLinkId,
  JavaScanResult,
  UpdateCheckResult
} from '../../../shared/dto'
import brandLogoUrl from '../assets/brand/logo.jpeg'
import wallpaperDarkUrl from '../assets/wallpapers/Florwyn-dark.jpg'
import wallpaperLightUrl from '../assets/wallpapers/Florwyn-light.jpg'
import { AppMorphIcon, StaticLucideIcon } from '../components/ui/AppIcon'
import { GlassSheet } from '../components/ui/GlassSheet'
import { SegmentedControl } from '../components/ui/SegmentedControl'
import { HOME_WIDGET_REGISTRY } from '../components/widgets/registry'
import { useLauncherData } from '../contexts/LauncherDataContext'
import {
  useUiPreferences,
  type SettingsSection,
  type ThemeMode
} from '../contexts/UiPreferencesContext'

interface NavSectionItem {
  id: SettingsSection
  label: string
  icon: IconNode
}

const SECTIONS: readonly NavSectionItem[] = [
  { id: 'appearance', label: '外观与界面', icon: Palette },
  { id: 'game-java', label: '游戏与 Java', icon: Cpu },
  { id: 'download-auth', label: '下载与认证', icon: Globe },
  { id: 'diagnostics-updates', label: '诊断与更新', icon: Wrench },
  { id: 'about', label: '关于仙建世界', icon: Info }
]

const THEME_OPTIONS = [
  { value: 'light', label: '暖色浅色' },
  { value: 'dark', label: '暖色深色' },
  { value: 'system', label: '跟随系统' }
] as const

const DOWNLOAD_STRATEGY_OPTIONS = [
  { value: 'auto', label: '自动' },
  { value: 'official', label: '官方源' },
  { value: 'mirror', label: 'BMCLAPI 镜像' }
] as const

const INJECTOR_STATE_LABELS: Record<AuthlibInjectorStatus['state'], string> = {
  'not-configured': '未配置',
  missing: '未下载',
  ready: '可用',
  error: '异常'
}

const UPDATE_STATUS_LABELS: Record<UpdateCheckResult['status'], string> = {
  disabled: '未启用更新服务',
  unavailable: '当前无法连接更新服务',
  'up-to-date': '已是最新版本',
  available: '发现可用新版本'
}

const COMMUNITY_LINKS: ReadonlyArray<{ id: FixedLinkId; label: string; description: string }> = [
  { id: 'website', label: '社团官网', description: '了解服务器玩法与活动信息' },
  { id: 'skinSite', label: '皮肤站', description: '注册账号、管理角色与上传皮肤披风' },
  { id: 'qqGroup', label: '社团 QQ 群', description: '加入玩家交流群获取帮助' },
  { id: 'feedback', label: '问题反馈', description: '提交客户端 Bug 或改进建议' }
]

export function SettingsPage(): React.JSX.Element {
  const {
    settingsSection,
    setSettingsSection,
    themeMode,
    resolvedTheme,
    setThemeMode,
    hiddenWidgets,
    toggleWidgetVisibility,
    resetWidgetVisibility,
    setOnboardingForceOpen,
    setActivePage
  } = useUiPreferences()

  const { appInfo, settings, injector, tasks, action, execute, refreshAll, showToast } =
    useLauncherData()

  const currentMin = settings.value?.memory.minMb ?? PUBLIC_CONFIG.game.defaultMinMemoryMb
  const currentMax = settings.value?.memory.maxMb ?? PUBLIC_CONFIG.game.defaultMaxMemoryMb
  const [minMbInput, setMinMbInput] = useState<string>(String(currentMin))
  const [maxMbInput, setMaxMbInput] = useState<string>(String(currentMax))
  const [syncedMemoryKey, setSyncedMemoryKey] = useState<string>(`${currentMin}-${currentMax}`)
  const [memoryError, setMemoryError] = useState<string | null>(null)

  const latestMemoryKey = `${currentMin}-${currentMax}`
  if (syncedMemoryKey !== latestMemoryKey) {
    setSyncedMemoryKey(latestMemoryKey)
    setMinMbInput(String(currentMin))
    setMaxMbInput(String(currentMax))
  }

  const [javaScan, setJavaScan] = useState<JavaScanResult | null>(null)
  const [manualJavaPath, setManualJavaPath] = useState<string>(settings.value?.java.path ?? '')
  const [syncedJavaPath, setSyncedJavaPath] = useState<string | undefined>(
    settings.value?.java.path
  )
  if (syncedJavaPath !== settings.value?.java.path) {
    setSyncedJavaPath(settings.value?.java.path)
    setManualJavaPath(settings.value?.java.path ?? '')
  }

  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null)

  const parsedMin = Number(minMbInput)
  const parsedMax = Number(maxMbInput)
  const memoryValid =
    Number.isInteger(parsedMin) &&
    Number.isInteger(parsedMax) &&
    parsedMin >= 256 &&
    parsedMax <= 65536 &&
    parsedMin <= parsedMax

  const handleSaveMemory = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!memoryValid) {
      setMemoryError('请输入 256 至 65536 之间的整数，且最小内存不能大于最大内存。')
      return
    }
    setMemoryError(null)
    await execute(
      '内存设置已保存',
      () => window.api.settings.update({ memory: { minMb: parsedMin, maxMb: parsedMax } }),
      () => settings.reload()
    )
  }

  const handleStrategyChange = (strategy: DownloadStrategy): void => {
    void execute(
      '下载源策略已更新',
      () => window.api.settings.update({ download: { strategy } }),
      () => settings.reload()
    )
  }

  const handleScanJava = async (): Promise<void> => {
    try {
      const result = await action.run(() => window.api.java.scan())
      setJavaScan(result)
      showToast('success', `Java 扫描完成，共发现 ${result.candidates.length} 个候选`)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleCheckUpdate = async (): Promise<void> => {
    try {
      const result = await action.run(() => window.api.updates.check())
      setUpdateResult(result)
      showToast(
        'info',
        result.status === 'available' && result.artifact
          ? `发现新版本 ${result.artifact.version}`
          : UPDATE_STATUS_LABELS[result.status]
      )
    } catch {
      // Error surfaced via toast
    }
  }

  const handleExportDiagnostics = async (): Promise<void> => {
    try {
      const result = await action.run(() => window.api.diagnostics.export())
      showToast('success', result ? `诊断信息已导出：${result.path}` : '已取消导出')
    } catch {
      // Error surfaced via toast
    }
  }

  const handleReopenOnboarding = (): void => {
    if (hiddenWidgets.includes('onboarding')) {
      toggleWidgetVisibility('onboarding')
    }
    setOnboardingForceOpen(true)
    setActivePage('home')
    showToast('info', '已在首页重新展开首启入服清单')
  }

  const removableWidgets = HOME_WIDGET_REGISTRY.filter((widget) => widget.removable)

  return (
    <GlassSheet
      variant="stage"
      className="grid h-full min-h-0 grid-cols-[210px_1fr] overflow-hidden"
    >
      {/* Left macOS Settings Sidebar */}
      <aside className="flex min-h-0 flex-col border-r divider-warm p-4">
        <h1 className="px-2.5 pb-3 text-[22px] font-semibold tracking-[-0.02em]">设置</h1>
        <nav aria-label="设置分组" className="flex-1 space-y-1 overflow-y-auto warm-scroll">
          {SECTIONS.map((section) => {
            const selected = settingsSection === section.id
            return (
              <button
                key={section.id}
                type="button"
                aria-current={selected ? 'page' : undefined}
                onClick={() => setSettingsSection(section.id)}
                className={`w-full flex items-center gap-2.5 rounded-[12px] px-3 py-2.5 text-left text-[14px] font-medium transition-[background-color,color] duration-150 cursor-pointer border ${
                  selected
                    ? 'border-[var(--xauat-pill-border)] bg-[var(--xauat-pill-bg)] text-base-content'
                    : 'border-transparent text-secondary-warm hover:text-base-content hover:bg-[var(--xauat-surface-tint)]'
                }`}
              >
                <StaticLucideIcon
                  icon={section.icon}
                  size={17}
                  className={selected ? 'text-primary' : undefined}
                />
                <span>{section.label}</span>
              </button>
            )
          })}
        </nav>
      </aside>

      {/* Right Single-column Settings Form Flow */}
      <div className="min-h-0 overflow-y-auto warm-scroll p-6">
        <div className="max-w-[660px] space-y-6">
          {/* Section 1: Appearance */}
          {settingsSection === 'appearance' ? (
            <>
              <section className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="text-[16px] font-semibold">主题外观</h2>
                    <p className="mt-0.5 text-[13px] text-secondary-warm">
                      切换暖色浅色、暖色深色或跟随系统外观，并联动默认壁纸。
                    </p>
                  </div>
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full surface-tint text-primary">
                    <AppMorphIcon icon={resolvedTheme === 'dark' ? Moon : Sun} size={18} />
                  </div>
                </div>

                <SegmentedControl<ThemeMode>
                  ariaLabel="主题外观选择"
                  options={THEME_OPTIONS}
                  value={themeMode}
                  onChange={setThemeMode}
                />
              </section>

              <section className="pt-5 border-t divider-warm space-y-3">
                <div>
                  <h2 className="text-[16px] font-semibold">壁纸预览</h2>
                  <p className="mt-0.5 text-[13px] text-secondary-warm">
                    当前使用开发阶段临时默认壁纸（Florwyn），正式版将提供社团自制壁纸与自定义壁纸功能。
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div
                    className={`overflow-hidden rounded-[16px] border-2 transition-[border-color] duration-150 ${
                      resolvedTheme === 'light'
                        ? 'border-primary'
                        : 'border-[var(--xauat-border-subtle)] opacity-75'
                    }`}
                  >
                    <img
                      src={wallpaperLightUrl}
                      alt="浅色默认壁纸"
                      className="h-24 w-full object-cover"
                    />
                    <div className="px-3 py-2 text-[13px] font-medium surface-tint">
                      暖色浅色壁纸（临时默认）
                    </div>
                  </div>
                  <div
                    className={`overflow-hidden rounded-[16px] border-2 transition-[border-color] duration-150 ${
                      resolvedTheme === 'dark'
                        ? 'border-primary'
                        : 'border-[var(--xauat-border-subtle)] opacity-75'
                    }`}
                  >
                    <img
                      src={wallpaperDarkUrl}
                      alt="深色默认壁纸"
                      className="h-24 w-full object-cover"
                    />
                    <div className="px-3 py-2 text-[13px] font-medium surface-tint">
                      暖色深色壁纸（临时默认）
                    </div>
                  </div>
                </div>
              </section>

              <section className="pt-5 border-t divider-warm space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-[16px] font-semibold">首页小组件</h2>
                    <p className="mt-0.5 text-[13px] text-secondary-warm">
                      控制首页右侧可选小组件的显示状态。
                    </p>
                  </div>
                  {hiddenWidgets.length > 0 ? (
                    <button
                      type="button"
                      onClick={resetWidgetVisibility}
                      className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline cursor-pointer"
                    >
                      <StaticLucideIcon icon={RotateCcw} size={13} />
                      <span>恢复默认</span>
                    </button>
                  ) : null}
                </div>

                <ul className="divide-y divider-warm">
                  {removableWidgets.map((widget) => {
                    const visible = !hiddenWidgets.includes(widget.id)
                    return (
                      <li
                        key={widget.id}
                        className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                      >
                        <div>
                          <div className="text-[14px] font-medium">{widget.title}</div>
                          <div className="text-[13px] text-secondary-warm">
                            {widget.description}
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          aria-label={`显示${widget.title}`}
                          checked={visible}
                          onChange={() => toggleWidgetVisibility(widget.id)}
                          className="toggle toggle-sm toggle-primary"
                        />
                      </li>
                    )
                  })}
                </ul>
              </section>

              <section className="pt-5 border-t divider-warm">
                <h2 className="text-[16px] font-semibold">无障碍与动效</h2>
                <p className="mt-1 text-[13px] text-secondary-warm">
                  客户端已自动响应操作系统的「减少动态效果」与「降低透明度」设置，在开启后自动切换为静态图标与不透明暖色底板。
                </p>
              </section>
            </>
          ) : null}

          {/* Section 2: Game & Java */}
          {settingsSection === 'game-java' ? (
            <>
              <section className="space-y-4">
                <div>
                  <h2 className="text-[16px] font-semibold">JVM 内存分配</h2>
                  <p className="mt-0.5 text-[13px] text-secondary-warm">
                    建议将最大内存设为 4096 MB 或更高以流畅运行整合包（范围 256 ~ 65536 MB）。
                  </p>
                </div>

                {settings.error ? (
                  <p role="alert" className="text-[13px] text-error">
                    {settings.error}
                  </p>
                ) : null}
                {memoryError ? (
                  <p role="alert" className="text-[13px] text-error">
                    {memoryError}
                  </p>
                ) : null}

                <form onSubmit={(event) => void handleSaveMemory(event)} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block space-y-1.5">
                      <div className="flex items-center justify-between text-[13px]">
                        <span className="font-medium text-secondary-warm">最小内存 (MB)</span>
                        <span className="tabular-nums font-medium">{minMbInput} MB</span>
                      </div>
                      <input
                        type="range"
                        min={256}
                        max={16384}
                        step={256}
                        value={Math.min(16384, Math.max(256, Number(minMbInput) || 256))}
                        onChange={(event) => setMinMbInput(event.target.value)}
                        className="range range-xs range-primary w-full"
                      />
                      <input
                        name="minMb"
                        type="number"
                        min={256}
                        max={65536}
                        value={minMbInput}
                        onChange={(event) => setMinMbInput(event.target.value)}
                        aria-label="最小内存 (MB)"
                        className="input input-bordered w-full h-9 rounded-[11px] bg-base-100/75 text-[14px] tabular-nums border-[var(--xauat-border-subtle)] focus:border-primary focus:outline-none"
                      />
                    </label>

                    <label className="block space-y-1.5">
                      <div className="flex items-center justify-between text-[13px]">
                        <span className="font-medium text-secondary-warm">最大内存 (MB)</span>
                        <span className="tabular-nums font-medium">{maxMbInput} MB</span>
                      </div>
                      <input
                        type="range"
                        min={512}
                        max={32768}
                        step={256}
                        value={Math.min(32768, Math.max(512, Number(maxMbInput) || 512))}
                        onChange={(event) => setMaxMbInput(event.target.value)}
                        className="range range-xs range-primary w-full"
                      />
                      <input
                        name="maxMb"
                        type="number"
                        min={256}
                        max={65536}
                        value={maxMbInput}
                        onChange={(event) => setMaxMbInput(event.target.value)}
                        aria-label="最大内存 (MB)"
                        className="input input-bordered w-full h-9 rounded-[11px] bg-base-100/75 text-[14px] tabular-nums border-[var(--xauat-border-subtle)] focus:border-primary focus:outline-none"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13px] text-secondary-warm">
                      {!memoryValid ? '请确保最小内存不超过最大内存（256–65536 MB）' : ''}
                    </span>
                    <button
                      type="submit"
                      disabled={action.pending || !memoryValid}
                      className="btn btn-primary btn-sm h-9 rounded-[11px] px-4 text-[13px] font-medium"
                    >
                      保存内存设置
                    </button>
                  </div>
                </form>
              </section>

              <section className="pt-5 border-t divider-warm space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-[16px] font-semibold">全局默认 Java 环境</h2>
                    <p className="mt-0.5 text-[13px] text-secondary-warm tabular-nums">
                      当前模式：{settings.value?.java.mode ?? 'auto'}
                      {settings.value?.java.path ? ` · ${settings.value.java.path}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={action.pending}
                      onClick={() => void handleScanJava()}
                      className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={RefreshCw} size={14} />
                      <span>扫描 Java</span>
                    </button>
                    <button
                      type="button"
                      disabled={action.pending}
                      onClick={() =>
                        void execute(
                          '已切换为自动选择 Java',
                          () => window.api.java.select({ mode: 'auto' }),
                          refreshAll
                        )
                      }
                      className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium"
                    >
                      自动选择
                    </button>
                    <button
                      type="button"
                      disabled={action.pending}
                      onClick={() =>
                        void execute(
                          '已创建受管 Java 安装任务',
                          () => window.api.java.install(),
                          () => tasks.reload()
                        )
                      }
                      className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={Download} size={14} />
                      <span>安装受管 Java</span>
                    </button>
                  </div>
                </div>

                {javaScan ? (
                  <div className="rounded-[14px] surface-tint p-3.5 space-y-2.5">
                    <p className="text-[13px] text-secondary-warm tabular-nums">
                      默认需要 Java {javaScan.requiredMajor}（{javaScan.systemArch}），已选择：
                      {javaScan.selected?.path ?? '无'}
                    </p>
                    <ul className="divide-y divider-warm">
                      {javaScan.candidates.map((candidate) => (
                        <li
                          key={candidate.path}
                          className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-[13px] font-medium truncate">{candidate.path}</div>
                            <div className="text-[13px] text-secondary-warm tabular-nums">
                              Java {candidate.version} · {candidate.source} ·{' '}
                              <span
                                className={candidate.compatible ? 'text-success' : 'text-warning'}
                              >
                                {candidate.compatible ? '兼容' : '不兼容'}
                              </span>
                            </div>
                          </div>
                          {candidate.compatible ? (
                            <button
                              type="button"
                              disabled={action.pending}
                              onClick={() =>
                                void execute(
                                  '已更新全局 Java',
                                  () =>
                                    window.api.java.select(
                                      candidate.managedRuntimeId
                                        ? {
                                            mode: 'managed',
                                            runtimeId: candidate.managedRuntimeId
                                          }
                                        : { mode: 'manual', path: candidate.path }
                                    ),
                                  refreshAll
                                )
                              }
                              className="btn btn-xs btn-ghost surface-tint rounded-[8px] h-7 px-2.5 text-[13px] gap-1 shrink-0"
                            >
                              <StaticLucideIcon icon={Check} size={13} />
                              <span>选用</span>
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <form
                  onSubmit={(event) => {
                    event.preventDefault()
                    void execute(
                      '已设置手动 Java 路径',
                      () => window.api.java.select({ mode: 'manual', path: manualJavaPath.trim() }),
                      refreshAll
                    )
                  }}
                  className="flex flex-wrap items-end gap-2.5"
                >
                  <label className="flex-1 min-w-[240px] space-y-1">
                    <span className="text-[13px] font-medium text-secondary-warm">
                      手动 Java 可执行文件路径
                    </span>
                    <input
                      value={manualJavaPath}
                      onChange={(event) => setManualJavaPath(event.target.value)}
                      placeholder="/Library/Java/.../bin/java"
                      className="input input-bordered w-full h-9 rounded-[11px] bg-base-100/75 text-[14px] border-[var(--xauat-border-subtle)] focus:border-primary focus:outline-none"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={action.pending || manualJavaPath.trim().length === 0}
                    className="btn btn-sm btn-ghost surface-tint h-9 rounded-[11px] px-4 text-[13px] font-medium"
                  >
                    使用该路径
                  </button>
                </form>
              </section>
            </>
          ) : null}

          {/* Section 3: Download & Authlib-Injector */}
          {settingsSection === 'download-auth' ? (
            <>
              <section className="space-y-3">
                <div>
                  <h2 className="text-[16px] font-semibold">下载源策略</h2>
                  <p className="mt-0.5 text-[13px] text-secondary-warm">
                    自动模式优先使用高速镜像并在失败时回退官方源，可按网络环境手动指定。
                  </p>
                </div>

                <SegmentedControl<DownloadStrategy>
                  ariaLabel="下载源策略"
                  options={DOWNLOAD_STRATEGY_OPTIONS}
                  value={settings.value?.download.strategy ?? 'auto'}
                  disabled={action.pending || !settings.value}
                  onChange={handleStrategyChange}
                />
              </section>

              <section className="pt-5 border-t divider-warm space-y-3.5">
                <div className="flex items-center gap-2">
                  <StaticLucideIcon icon={Shield} size={17} className="text-primary" />
                  <h2 className="text-[16px] font-semibold">authlib-injector 认证组件</h2>
                </div>

                {injector.error ? (
                  <p role="alert" className="text-[13px] text-error">
                    {injector.error}
                  </p>
                ) : null}

                {injector.value ? (
                  <div className="rounded-[14px] surface-tint p-4 space-y-2 text-[13px]">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                      <span>
                        状态：<strong>{INJECTOR_STATE_LABELS[injector.value.state]}</strong>
                      </span>
                      <span>·</span>
                      <span>固定版本：{injector.value.configuredVersion ?? '未配置'}</span>
                      {injector.value.installedVersion ? (
                        <>
                          <span>·</span>
                          <span>已安装：{injector.value.installedVersion}</span>
                        </>
                      ) : null}
                      {injector.value.source ? (
                        <>
                          <span>·</span>
                          <span>来源：{injector.value.source}</span>
                        </>
                      ) : null}
                    </div>

                    {injector.value.updateAvailable ? (
                      <p className="text-secondary-warm">
                        官方元数据报告新版本 {injector.value.updateAvailable.version}
                        ；客户端当前固定使用 {injector.value.configuredVersion ?? '受信任版本'}
                        ，不会自动切换。
                      </p>
                    ) : null}

                    {injector.value.metadataIssue ? (
                      <p role="alert" className="text-warning">
                        元数据完整性异常：{injector.value.metadataIssue.message} 已忽略该元数据。
                      </p>
                    ) : null}

                    {injector.value.error ? (
                      <p role="alert" className="text-error">
                        组件异常：{injector.value.error.message}
                      </p>
                    ) : null}
                  </div>
                ) : injector.loading ? (
                  <p className="text-[13px] text-secondary-warm">正在读取认证组件状态…</p>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={action.pending}
                    onClick={() => injector.reload()}
                    className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium gap-1.5"
                  >
                    <StaticLucideIcon icon={RefreshCw} size={14} />
                    <span>刷新状态</span>
                  </button>
                  <button
                    type="button"
                    disabled={action.pending}
                    onClick={() =>
                      void execute(
                        '官方元数据检查完成',
                        () => window.api.authlibInjector.checkMetadata(),
                        injector.reload
                      )
                    }
                    className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium"
                  >
                    检查官方元数据
                  </button>
                  <button
                    type="button"
                    disabled={action.pending}
                    onClick={() =>
                      void execute(
                        '认证组件已校验并就绪',
                        () => window.api.authlibInjector.repair(),
                        injector.reload
                      )
                    }
                    className="btn btn-primary btn-sm rounded-[10px] text-[13px] font-medium"
                  >
                    下载或修复组件
                  </button>
                </div>
              </section>
            </>
          ) : null}

          {/* Section 4: Diagnostics & Updates */}
          {settingsSection === 'diagnostics-updates' ? (
            <>
              <section className="space-y-3.5">
                <div>
                  <h2 className="text-[16px] font-semibold">客户端更新</h2>
                  <p className="mt-0.5 text-[13px] text-secondary-warm">
                    检查仙建世界客户端新版本，下载并校验官方安装包。
                  </p>
                </div>

                {updateResult ? (
                  <div className="rounded-[14px] surface-tint p-4 space-y-1.5 text-[13px]">
                    <div className="font-medium text-base-content">
                      {UPDATE_STATUS_LABELS[updateResult.status]}（当前版本{' '}
                      <span className="tabular-nums">{updateResult.currentVersion}</span>）
                    </div>
                    {updateResult.reason ? (
                      <p className="text-secondary-warm">{updateResult.reason}</p>
                    ) : null}
                    {updateResult.artifact ? (
                      <p className="text-secondary-warm tabular-nums">
                        新版本 {updateResult.artifact.version} · {updateResult.artifact.platform}/
                        {updateResult.artifact.arch}
                        {updateResult.artifact.notes ? ` · ${updateResult.artifact.notes}` : ''}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={action.pending}
                    onClick={() => void handleCheckUpdate()}
                    className="btn btn-primary btn-sm rounded-[10px] text-[13px] font-medium gap-1.5"
                  >
                    <StaticLucideIcon icon={RefreshCw} size={14} />
                    <span>检查更新</span>
                  </button>
                  {updateResult?.status === 'available' ? (
                    <>
                      <button
                        type="button"
                        disabled={action.pending}
                        onClick={() =>
                          void execute('更新安装包已下载', () => window.api.updates.download())
                        }
                        className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium gap-1.5"
                      >
                        <StaticLucideIcon icon={Download} size={14} />
                        <span>下载更新</span>
                      </button>
                      <button
                        type="button"
                        disabled={action.pending}
                        onClick={() =>
                          void execute('已打开更新文件', () => window.api.updates.openDownload())
                        }
                        className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium gap-1.5"
                      >
                        <StaticLucideIcon icon={FolderOpen} size={14} />
                        <span>打开更新文件</span>
                      </button>
                    </>
                  ) : null}
                </div>
              </section>

              <section className="pt-5 border-t divider-warm flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[16px] font-semibold">导出脱敏诊断包</h2>
                  <p className="mt-0.5 text-[13px] text-secondary-warm">
                    打包客户端运行日志与环境摘要用于排查问题，自动移除所有密码与访问令牌。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={action.pending}
                  onClick={() => void handleExportDiagnostics()}
                  className="btn btn-sm btn-ghost surface-tint h-9 rounded-[11px] px-4 text-[13px] font-medium gap-1.5 shrink-0"
                >
                  <StaticLucideIcon icon={Download} size={14} />
                  <span>导出诊断信息</span>
                </button>
              </section>

              <section className="pt-5 border-t divider-warm flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-[16px] font-semibold">新手入服引导</h2>
                  <p className="mt-0.5 text-[13px] text-secondary-warm">
                    在首页重新展开 4 步入服清单，随时复核 Java、皮肤站与整合包状态。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleReopenOnboarding}
                  className="btn btn-sm btn-ghost surface-tint h-9 rounded-[11px] px-4 text-[13px] font-medium gap-1.5 shrink-0"
                >
                  <StaticLucideIcon icon={Compass} size={14} />
                  <span>重开入服引导</span>
                </button>
              </section>
            </>
          ) : null}

          {/* Section 5: About */}
          {settingsSection === 'about' ? (
            <>
              <section className="flex items-center gap-4">
                <img
                  src={brandLogoUrl}
                  alt="仙建世界客户端 Logo"
                  className="h-16 w-16 rounded-[18px] object-cover shadow-md border border-[var(--xauat-border-subtle)]"
                  draggable={false}
                />
                <div className="min-w-0">
                  <h2 className="text-[18px] font-semibold tracking-tight">
                    仙建世界客户端（Xianjian Client）
                  </h2>
                  {appInfo.value ? (
                    <p className="mt-1 text-[13px] text-secondary-warm tabular-nums">
                      版本 {appInfo.value.version} · {appInfo.value.platform}-{appInfo.value.arch} ·
                      Electron {appInfo.value.electron}
                    </p>
                  ) : (
                    <p className="mt-1 text-[13px] text-secondary-warm">正在读取版本信息…</p>
                  )}
                </div>
              </section>

              {appInfo.value ? (
                <section className="pt-5 border-t divider-warm space-y-1.5 text-[13px] text-secondary-warm">
                  <div className="font-medium text-base-content">数据目录</div>
                  <div className="break-all select-text">{appInfo.value.dataRoot}</div>
                </section>
              ) : null}

              <section className="pt-5 border-t divider-warm space-y-3">
                <h2 className="text-[16px] font-semibold">社团链接</h2>
                <ul className="divide-y divider-warm">
                  {COMMUNITY_LINKS.map((link) => {
                    const configured = Boolean(PUBLIC_CONFIG.links[link.id])
                    return (
                      <li
                        key={link.id}
                        className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                      >
                        <div>
                          <div className="text-[14px] font-medium">{link.label}</div>
                          <div className="text-[13px] text-secondary-warm">{link.description}</div>
                        </div>
                        <button
                          type="button"
                          disabled={action.pending || !configured}
                          onClick={() =>
                            void execute(`已打开${link.label}`, () =>
                              window.api.app.openLink(link.id)
                            )
                          }
                          className="btn btn-sm btn-ghost surface-tint rounded-[10px] text-[13px] font-medium gap-1.5 shrink-0"
                        >
                          <span>{configured ? '打开' : '暂未配置'}</span>
                          {configured ? <StaticLucideIcon icon={ExternalLink} size={13} /> : null}
                        </button>
                      </li>
                    )
                  })}
                </ul>
              </section>

              <section className="pt-5 border-t divider-warm space-y-1.5">
                <h2 className="text-[16px] font-semibold">第三方组件与素材说明</h2>
                <p className="text-[13px] text-secondary-warm leading-relaxed">
                  本客户端基于 Electron、React、Vite、Tailwind CSS、daisyUI、Lucide、Morphicons、
                  skinview3d（MIT）与 @xmcl
                  核心组件构建。当前默认壁纸（Florwyn）为开发阶段临时占位素材，公开分发前将核实授权或替换为社团自有壁纸。
                </p>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </GlassSheet>
  )
}
