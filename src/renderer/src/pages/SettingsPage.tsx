import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Check,
  Compass,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  Globe,
  HardDrive,
  Info,
  Moon,
  Palette,
  RefreshCw,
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
import wallpaperXauatUrl from '../assets/wallpapers/xauat.png'
import wallpaperLightUrl from '../assets/wallpapers/Florwyn-light.jpg'
import { AppMorphIcon, StaticLucideIcon } from '../components/ui/AppIcon'
import { GlassSheet } from '../components/ui/GlassSheet'
import { SegmentedControl } from '../components/ui/SegmentedControl'
import { DownloadNetworkSettings } from '../components/settings/DownloadNetworkSettings'
import { StorageSettings } from '../components/settings/StorageSettings'
import { useLauncherData } from '../contexts/LauncherDataContext'
import {
  useUiPreferences,
  type SettingsSection,
  type ThemeMode
} from '../contexts/UiPreferencesContext'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Slider } from '../components/ui/slider'

interface NavSectionItem {
  id: SettingsSection
  label: string
  icon: IconNode
}

const SECTIONS: readonly NavSectionItem[] = [
  { id: 'appearance', label: '外观与界面', icon: Palette },
  { id: 'game-java', label: '游戏与 Java', icon: Cpu },
  { id: 'download-auth', label: '下载与认证', icon: Globe },
  { id: 'storage', label: '存储与目录', icon: HardDrive },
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

const JAVA_MODE_LABELS = {
  auto: '自动',
  manual: '手动',
  managed: '受管'
} as const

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

const COMMUNITY_LINKS: ReadonlyArray<{ id: FixedLinkId; label: string }> = [
  { id: 'website', label: '社团官网' },
  { id: 'skinSite', label: '皮肤站' },
  { id: 'qqGroup', label: '社团 QQ 群' },
  { id: 'feedback', label: '问题反馈' }
]

const isHttpUrl = (value: string): boolean => /^https?:\/\//i.test(value)

export function SettingsPage(): React.JSX.Element {
  const {
    settingsSection,
    setSettingsSection,
    themeMode,
    resolvedTheme,
    setThemeMode,
    lightWallpaper,
    setLightWallpaper,
    startTour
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
  const [copiedLinkId, setCopiedLinkId] = useState<FixedLinkId | null>(null)
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const handleCopyLink = async (
    linkId: FixedLinkId,
    label: string,
    value: string
  ): Promise<void> => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard unavailable')
      }
      await navigator.clipboard.writeText(value)
      setCopiedLinkId(linkId)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedLinkId((current) => (current === linkId ? null : current))
      }, 2000)
      showToast('success', `已复制${label}：${value}`)
    } catch {
      showToast('error', `无法复制${label}，请手动复制`)
    }
  }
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
                className={`w-full flex items-center gap-2.5 rounded-[11px] px-3 py-2.5 text-left text-[14px] font-medium transition-[background-color,color] duration-150 cursor-pointer ${
                  selected
                    ? 'bg-[var(--xauat-pill-bg)] text-foreground'
                    : 'text-secondary-warm hover:text-foreground hover:bg-[var(--xauat-surface-tint)]'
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
      <div className="min-h-0 overflow-y-auto warm-scroll px-7 py-6">
        <div className="max-w-[640px] space-y-8">
          {/* Section 1: Appearance */}
          {settingsSection === 'appearance' ? (
            <>
              <section className="space-y-3">
                <div className="flex items-center gap-2">
                  <AppMorphIcon
                    icon={resolvedTheme === 'dark' ? Moon : Sun}
                    size={16}
                    className="text-primary"
                  />
                  <h2 className="text-[16px] font-semibold">主题外观</h2>
                </div>

                <SegmentedControl<ThemeMode>
                  ariaLabel="主题外观选择"
                  options={THEME_OPTIONS}
                  value={themeMode}
                  onChange={setThemeMode}
                />
              </section>

              <section className="space-y-3">
                <h2 className="text-[16px] font-semibold">亮色主题壁纸</h2>
                <p className="text-[13px] text-secondary-warm">
                  在亮色主题下生效，深色主题继续使用默认壁纸。
                </p>
                <div role="group" aria-label="亮色主题壁纸" className="grid grid-cols-2 gap-4">
                  {[
                    { value: 'florwyn', label: 'Florwyn（默认）', src: wallpaperLightUrl },
                    { value: 'xauat', label: '仙建世界', src: wallpaperXauatUrl }
                  ].map((wallpaper) => (
                    <button
                      key={wallpaper.value}
                      type="button"
                      aria-pressed={lightWallpaper === wallpaper.value}
                      onClick={() => setLightWallpaper(wallpaper.value as 'florwyn' | 'xauat')}
                      className="cursor-pointer space-y-1.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-4"
                    >
                      <img
                        src={wallpaper.src}
                        alt=""
                        className={`h-24 w-full rounded-lg object-cover ${
                          lightWallpaper === wallpaper.value
                            ? 'outline-2 outline-primary outline-offset-2'
                            : 'opacity-70'
                        }`}
                      />
                      <span className="block text-[13px] font-medium text-secondary-warm">
                        {wallpaper.label}
                      </span>
                    </button>
                  ))}
                </div>
                <figure className="max-w-[calc(50%-0.5rem)] space-y-1.5">
                  <img
                    src={wallpaperDarkUrl}
                    alt="深色默认壁纸"
                    className="h-24 w-full rounded-lg object-cover"
                  />
                  <figcaption className="text-[13px] text-secondary-warm">
                    深色主题默认壁纸
                  </figcaption>
                </figure>
              </section>
            </>
          ) : null}

          {/* Section 2: Game & Java */}
          {settingsSection === 'game-java' ? (
            <>
              <section className="space-y-4">
                <h2 className="text-[16px] font-semibold">JVM 内存分配</h2>

                {settings.error ? (
                  <p role="alert" className="text-[13px] text-destructive">
                    {settings.error}
                  </p>
                ) : null}
                {memoryError ? (
                  <p role="alert" className="text-[13px] text-destructive">
                    {memoryError}
                  </p>
                ) : null}

                <form onSubmit={(event) => void handleSaveMemory(event)} className="space-y-4">
                  <div className="space-y-6">
                    {[
                      {
                        name: 'minMb',
                        label: '最小内存',
                        value: minMbInput,
                        setValue: setMinMbInput
                      },
                      {
                        name: 'maxMb',
                        label: '最大内存',
                        value: maxMbInput,
                        setValue: setMaxMbInput
                      }
                    ].map(({ name, label, value, setValue }) => (
                      <div key={name} className="space-y-3">
                        <div className="flex items-center justify-between gap-3 text-[13px]">
                          <label
                            htmlFor={`${name}-slider`}
                            className="font-medium text-secondary-warm"
                          >
                            {label}
                          </label>
                          <div className="flex items-center gap-2">
                            <Input
                              name={name}
                              type="number"
                              min={256}
                              max={65536}
                              value={value}
                              onChange={(event) => setValue(event.target.value)}
                              aria-label={`${label} (MB)`}
                              className="h-8 w-24 rounded-lg bg-background/75 tabular-nums"
                            />
                            <span>MB</span>
                          </div>
                        </div>
                        <div>
                          <Slider
                            id={`${name}-slider`}
                            min={256}
                            max={65536}
                            step={256}
                            value={[Math.min(65536, Math.max(256, Number(value) || 256))]}
                            onValueChange={([next]) => setValue(String(next ?? 256))}
                            ariaLabel={`${label}滑块`}
                            className="w-full"
                          />
                          <div
                            aria-hidden="true"
                            className="relative mx-2.5 mt-2 h-9 text-xs text-secondary-warm"
                          >
                            {[256, 16384, 32768, 49152, 65536].map((mark) => (
                              <span
                                key={mark}
                                className="absolute flex -translate-x-1/2 flex-col items-center gap-1 whitespace-nowrap"
                                style={{ left: `${((mark - 256) / (65536 - 256)) * 100}%` }}
                              >
                                <span>|</span>
                                <span>{mark === 256 ? '256 MB' : `${mark / 1024} GB`}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13px] text-secondary-warm">
                      {!memoryValid ? '最小内存需不大于最大内存（256–65536 MB）' : ''}
                    </span>
                    <Button
                      size="sm"
                      type="submit"
                      disabled={action.pending || !memoryValid}
                      className="h-9 rounded-full px-5 text-[13px] font-medium"
                    >
                      保存内存设置
                    </Button>
                  </div>
                </form>
              </section>

              <section className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h2 className="text-[16px] font-semibold">全局 Java</h2>
                    <p className="mt-0.5 text-[13px] text-secondary-warm tabular-nums">
                      {JAVA_MODE_LABELS[settings.value?.java.mode ?? 'auto']}
                      {settings.value?.java.path ? ` · ${settings.value.java.path}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={action.pending}
                      onClick={() => void handleScanJava()}
                      className="surface-tint rounded-full text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={RefreshCw} size={14} />
                      <span>扫描</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={action.pending}
                      onClick={() =>
                        void execute(
                          '已切换为自动选择 Java',
                          () => window.api.java.select({ mode: 'auto' }),
                          refreshAll
                        )
                      }
                      className="surface-tint rounded-full text-[13px] font-medium"
                    >
                      自动选择
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={action.pending}
                      onClick={() =>
                        void execute(
                          '已创建受管 Java 安装任务',
                          () => window.api.java.install(),
                          () => tasks.reload()
                        )
                      }
                      className="surface-tint rounded-full text-[13px] font-medium gap-1.5"
                    >
                      <StaticLucideIcon icon={Download} size={14} />
                      <span>安装受管 Java</span>
                    </Button>
                  </div>
                </div>

                {javaScan ? (
                  <div className="space-y-2.5">
                    <p className="text-[13px] text-secondary-warm tabular-nums">
                      需 Java {javaScan.requiredMajor}（{javaScan.systemArch}）· 已选：
                      {javaScan.selected?.path ?? '无'}
                    </p>
                    <ul className="space-y-2">
                      {javaScan.candidates.map((candidate) => (
                        <li
                          key={candidate.path}
                          className="py-1 flex items-center justify-between gap-3"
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
                            <Button
                              variant="ghost"
                              size="xs"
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
                              className="surface-tint rounded-full h-7 px-3 text-[13px] gap-1 shrink-0"
                            >
                              <StaticLucideIcon icon={Check} size={13} />
                              <span>选用</span>
                            </Button>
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
                      手动 Java 路径
                    </span>
                    <Input
                      value={manualJavaPath}
                      onChange={(event) => setManualJavaPath(event.target.value)}
                      placeholder="/Library/Java/.../bin/java"
                      className="h-9 rounded-[11px] bg-background/75 text-[14px]"
                    />
                  </label>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="submit"
                    disabled={action.pending || manualJavaPath.trim().length === 0}
                    className="surface-tint h-9 rounded-full px-4 text-[13px] font-medium"
                  >
                    应用
                  </Button>
                </form>
              </section>
            </>
          ) : null}

          {/* Section 3: Download & Authlib-Injector */}
          {settingsSection === 'download-auth' ? (
            <>
              <section className="space-y-3">
                <h2 className="text-[16px] font-semibold">下载源策略</h2>

                <SegmentedControl<DownloadStrategy>
                  ariaLabel="下载源策略"
                  options={DOWNLOAD_STRATEGY_OPTIONS}
                  value={settings.value?.download.strategy ?? 'auto'}
                  disabled={action.pending || !settings.value}
                  onChange={handleStrategyChange}
                />
              </section>

              <DownloadNetworkSettings />

              <section className="space-y-3.5">
                <div className="flex items-center gap-2">
                  <StaticLucideIcon icon={Shield} size={16} className="text-primary" />
                  <h2 className="text-[16px] font-semibold">authlib-injector</h2>
                </div>

                {injector.error ? (
                  <p role="alert" className="text-[13px] text-destructive">
                    {injector.error}
                  </p>
                ) : null}

                {injector.value ? (
                  <div className="space-y-1.5 text-[13px]">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-secondary-warm tabular-nums">
                      <span className="font-semibold text-foreground">
                        {INJECTOR_STATE_LABELS[injector.value.state]}
                      </span>
                      <span>·</span>
                      <span>v{injector.value.configuredVersion ?? '未配置'}</span>
                      {injector.value.installedVersion ? (
                        <>
                          <span>·</span>
                          <span>已安装 {injector.value.installedVersion}</span>
                        </>
                      ) : null}
                      {injector.value.source ? (
                        <>
                          <span>·</span>
                          <span>{injector.value.source}</span>
                        </>
                      ) : null}
                    </div>

                    {injector.value.updateAvailable ? (
                      <p className="text-secondary-warm tabular-nums">
                        上游新版本 {injector.value.updateAvailable.version}（当前固定{' '}
                        {injector.value.configuredVersion ?? '受信任版本'}）
                      </p>
                    ) : null}

                    {injector.value.metadataIssue ? (
                      <p role="alert" className="text-warning">
                        元数据异常：{injector.value.metadataIssue.message}
                      </p>
                    ) : null}

                    {injector.value.error ? (
                      <p role="alert" className="text-destructive">
                        {injector.value.error.message}
                      </p>
                    ) : null}
                  </div>
                ) : injector.loading ? (
                  <p className="text-[13px] text-secondary-warm">读取中…</p>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    type="button"
                    disabled={action.pending}
                    onClick={() =>
                      void execute(
                        '认证组件已校验并就绪',
                        () => window.api.authlibInjector.repair(),
                        injector.reload
                      )
                    }
                    className="h-9 rounded-full px-4 text-[13px] font-medium"
                  >
                    下载或修复组件
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    disabled={action.pending}
                    onClick={() =>
                      void execute(
                        '官方元数据检查完成',
                        () => window.api.authlibInjector.checkMetadata(),
                        injector.reload
                      )
                    }
                    className="surface-tint h-9 rounded-full px-3.5 text-[13px] font-medium"
                  >
                    检查元数据
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    disabled={action.pending}
                    onClick={() => injector.reload()}
                    className="surface-tint h-9 rounded-full px-3.5 text-[13px] font-medium gap-1.5"
                  >
                    <StaticLucideIcon icon={RefreshCw} size={14} />
                    <span>刷新</span>
                  </Button>
                </div>
              </section>
            </>
          ) : null}

          {/* Section 4: Storage & Roots */}
          {settingsSection === 'storage' ? <StorageSettings /> : null}

          {/* Section 5: Diagnostics & Updates */}
          {settingsSection === 'diagnostics-updates' ? (
            <>
              <section className="space-y-3.5">
                <h2 className="text-[16px] font-semibold">客户端更新</h2>

                {updateResult ? (
                  <div className="space-y-1 text-[13px]">
                    <div className="font-semibold text-foreground tabular-nums">
                      {UPDATE_STATUS_LABELS[updateResult.status]} · v{updateResult.currentVersion}
                    </div>
                    {updateResult.reason ? (
                      <p className="text-secondary-warm">{updateResult.reason}</p>
                    ) : null}
                    {updateResult.artifact ? (
                      <p className="text-secondary-warm tabular-nums">
                        v{updateResult.artifact.version} · {updateResult.artifact.platform}/
                        {updateResult.artifact.arch}
                        {updateResult.artifact.notes ? ` · ${updateResult.artifact.notes}` : ''}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    type="button"
                    disabled={action.pending}
                    onClick={() => void handleCheckUpdate()}
                    className="h-9 rounded-full px-4 text-[13px] font-medium gap-1.5"
                  >
                    <StaticLucideIcon icon={RefreshCw} size={14} />
                    <span>检查更新</span>
                  </Button>
                  {updateResult?.status === 'available' ? (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={action.pending}
                        onClick={() =>
                          void execute('更新安装包已下载', () => window.api.updates.download())
                        }
                        className="surface-tint h-9 rounded-full px-4 text-[13px] font-medium gap-1.5"
                      >
                        <StaticLucideIcon icon={Download} size={14} />
                        <span>下载更新</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={action.pending}
                        onClick={() =>
                          void execute('已打开更新文件', () => window.api.updates.openDownload())
                        }
                        className="surface-tint h-9 rounded-full px-4 text-[13px] font-medium gap-1.5"
                      >
                        <StaticLucideIcon icon={FolderOpen} size={14} />
                        <span>打开更新文件</span>
                      </Button>
                    </>
                  ) : null}
                </div>
              </section>

              <section className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[16px] font-semibold">脱敏诊断包</h2>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  disabled={action.pending}
                  onClick={() => void handleExportDiagnostics()}
                  className="surface-tint h-9 rounded-full px-4 text-[13px] font-medium gap-1.5 shrink-0"
                >
                  <StaticLucideIcon icon={Download} size={14} />
                  <span>导出诊断信息</span>
                </Button>
              </section>

              <section className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[16px] font-semibold">新手引导</h2>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={startTour}
                  className="surface-tint h-9 rounded-full px-4 text-[13px] font-medium gap-1.5 shrink-0"
                >
                  <StaticLucideIcon icon={Compass} size={14} />
                  <span>重新打开引导</span>
                </Button>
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
                  className="h-14 w-14 rounded-[11px] object-cover"
                  draggable={false}
                />
                <div className="min-w-0">
                  <h2 className="text-[18px] font-semibold tracking-tight">仙建世界客户端</h2>
                  {appInfo.value ? (
                    <p className="mt-0.5 text-[13px] text-secondary-warm tabular-nums">
                      v{appInfo.value.version} · {appInfo.value.platform}-{appInfo.value.arch} ·
                      Electron {appInfo.value.electron}
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[13px] text-secondary-warm">读取中…</p>
                  )}
                </div>
              </section>

              {appInfo.value ? (
                <section className="space-y-1 text-[13px] text-secondary-warm">
                  <div className="font-semibold text-foreground">数据目录</div>
                  <div className="break-all select-text">{appInfo.value.dataRoot}</div>
                </section>
              ) : null}

              <section className="space-y-3">
                <h2 className="text-[16px] font-semibold">社团链接</h2>
                <ul className="space-y-2">
                  {COMMUNITY_LINKS.map((link) => {
                    const value = PUBLIC_CONFIG.links[link.id]
                    const configured = Boolean(value)
                    const isUrl = value ? isHttpUrl(value) : false
                    const copied = copiedLinkId === link.id
                    return (
                      <li key={link.id} className="flex items-center justify-between gap-3 py-1">
                        <div className="flex items-baseline gap-2 min-w-0">
                          <span className="text-[14px] font-medium">{link.label}</span>
                          {value && !isUrl ? (
                            <span className="text-[13px] text-secondary-warm tabular-nums select-text">
                              {value}
                            </span>
                          ) : null}
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          disabled={(isUrl && action.pending) || !configured}
                          onClick={() => {
                            if (!value) return
                            if (isUrl) {
                              void execute(`已打开${link.label}`, () =>
                                window.api.app.openLink(link.id)
                              )
                              return
                            }
                            void handleCopyLink(link.id, link.label, value)
                          }}
                          className="surface-tint h-8 rounded-full px-3.5 text-[13px] font-medium gap-1.5 shrink-0"
                        >
                          <span>
                            {!configured ? '暂未配置' : isUrl ? '打开' : copied ? '已复制' : '复制'}
                          </span>
                          {configured ? (
                            <StaticLucideIcon
                              icon={isUrl ? ExternalLink : copied ? Check : Copy}
                              size={13}
                            />
                          ) : null}
                        </Button>
                      </li>
                    )
                  })}
                </ul>
              </section>
            </>
          ) : null}
        </div>
      </div>
    </GlassSheet>
  )
}
