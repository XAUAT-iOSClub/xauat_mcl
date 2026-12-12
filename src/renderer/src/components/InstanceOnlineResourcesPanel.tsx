import { useCallback, useMemo, useState, type FormEvent } from 'react'
import { Boxes, Download, Package, RefreshCw, Search, ShieldAlert } from 'lucide'
import type {
  InstallPlan,
  ModpackPreparation,
  ResourceKind,
  ResourceProjectDetail,
  ResourceProviderId,
  ResourceSearchResult,
  ResourceSort,
  ResourceUpdateCheck,
  ResourceVersionSummary
} from '../../../shared/dto-capabilities'
import type { InstanceSummary } from '../../../shared/dto'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { formatBytes, formatDateTime } from '../features/format'
import { useIpcQuery } from '../features/useIpcQuery'
import { StaticLucideIcon } from './ui/AppIcon'
import { Button } from './ui/button'
import { Input } from './ui/input'

const INPUT_CLASS = 'h-9 rounded-[11px] bg-background/75 text-[13px]'

const KIND_OPTIONS: Array<{ value: ResourceKind; label: string }> = [
  { value: 'mod', label: '模组' },
  { value: 'resourcepack', label: '材质包' },
  { value: 'shaderpack', label: '光影' },
  { value: 'modpack', label: '整合包' }
]

const SORT_OPTIONS: Array<{ value: ResourceSort; label: string }> = [
  { value: 'relevance', label: '相关度' },
  { value: 'downloads', label: '下载量' },
  { value: 'updated', label: '最近更新' },
  { value: 'newest', label: '最新发布' }
]

const LOADER_LABELS: Record<string, string> = {
  fabric: 'Fabric',
  forge: 'Forge',
  neoforge: 'NeoForge',
  quilt: 'Quilt',
  liteloader: 'LiteLoader'
}

const PAGE_SIZE = 20

interface InstanceOnlineResourcesPanelProps {
  instance: InstanceSummary
  disabled: boolean
  onChanged: () => void
  onTasksChanged: () => void
}

export function InstanceOnlineResourcesPanel({
  instance,
  disabled,
  onChanged,
  onTasksChanged
}: InstanceOnlineResourcesPanelProps): React.JSX.Element {
  const { action, execute, showToast } = useLauncherData()
  const loadCapabilities = useCallback(() => window.api.resources.capabilities(), [])
  const capabilities = useIpcQuery(loadCapabilities)

  const [provider, setProvider] = useState<ResourceProviderId>('modrinth')
  const [kind, setKind] = useState<ResourceKind>('mod')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<ResourceSort>('relevance')
  const [results, setResults] = useState<ResourceSearchResult | null>(null)
  const [detail, setDetail] = useState<ResourceProjectDetail | null>(null)
  const [plan, setPlan] = useState<InstallPlan | null>(null)
  const [preparation, setPreparation] = useState<ModpackPreparation | null>(null)
  const [updates, setUpdates] = useState<ResourceUpdateCheck | null>(null)
  const [searching, setSearching] = useState(false)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const busy = disabled || action.pending

  const providers = capabilities.value ?? []
  const activeProvider = providers.find((entry) => entry.provider === provider)
  const available = activeProvider?.available ?? true
  const gameVersion = instance.minecraftVersion
  const loader = kind === 'mod' ? instance.loader.type : undefined

  const providerLabel = useMemo(() => {
    const found = providers.find((entry) => entry.provider === provider)
    return found?.label ?? provider
  }, [providers, provider])

  const runSearch = async (offset: number): Promise<void> => {
    setSearching(true)
    setDetail(null)
    setPlan(null)
    setPreparation(null)
    try {
      const result = await action.run(() =>
        window.api.resources.search({
          provider,
          kind,
          query: query.trim(),
          ...(kind !== 'modpack' ? { gameVersion } : {}),
          ...(loader ? { loader } : {}),
          sort,
          offset,
          limit: PAGE_SIZE
        })
      )
      setResults((current) =>
        offset > 0 && current ? { ...result, items: [...current.items, ...result.items] } : result
      )
    } catch {
      // Error surfaced via toast
    } finally {
      setSearching(false)
    }
  }

  const handleSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void runSearch(0)
  }

  const handleOpenProject = async (projectId: string): Promise<void> => {
    setLoadingDetail(true)
    setPlan(null)
    setPreparation(null)
    try {
      const project = await action.run(() =>
        window.api.resources.getProject(provider, projectId, kind)
      )
      setDetail(project)
    } catch {
      // Error surfaced via toast
    } finally {
      setLoadingDetail(false)
    }
  }

  const handlePlan = async (version: ResourceVersionSummary): Promise<void> => {
    try {
      const next = await action.run(() =>
        window.api.resources.planInstall({
          instanceId: instance.id,
          provider,
          kind,
          projectId: version.projectId,
          versionId: version.versionId
        })
      )
      setPlan(next)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleCommit = (): void => {
    if (!plan || plan.blocked) return
    void execute(
      '资源安装任务已创建',
      () => window.api.resources.commitInstall({ planId: plan.planId }),
      () => {
        setPlan(null)
        onTasksChanged()
        onChanged()
      }
    )
  }

  const handlePrepareModpack = async (version: ResourceVersionSummary): Promise<void> => {
    try {
      const prepared = await action.run(() =>
        window.api.resources.prepareModpack({
          provider,
          projectId: version.projectId,
          versionId: version.versionId
        })
      )
      setPreparation(prepared)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleProvideFiles = async (): Promise<void> => {
    if (!preparation) return
    try {
      const next = await action.run(() =>
        window.api.resources.provideModpackFiles(preparation.preparationId)
      )
      if (next) setPreparation(next)
      else showToast('info', '已取消提供文件')
    } catch {
      // Error surfaced via toast
    }
  }

  const handleInstallModpack = (): void => {
    if (!preparation) return
    void execute(
      '整合包安装任务已创建',
      () =>
        window.api.resources.installModpack({
          provider: preparation.provider,
          projectId: preparation.projectId,
          versionId: preparation.versionId,
          preparationId: preparation.preparationId
        }),
      () => {
        setPreparation(null)
        onTasksChanged()
        onChanged()
      }
    )
  }

  const handleCheckUpdates = async (): Promise<void> => {
    try {
      const next = await action.run(() => window.api.resources.checkUpdates(instance.id))
      setUpdates(next)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleUpdateEntry = async (
    entry: ResourceUpdateCheck['entries'][number]
  ): Promise<void> => {
    try {
      const next = await action.run(() =>
        window.api.resources.planInstall({
          instanceId: instance.id,
          provider: entry.provider,
          kind: 'mod',
          projectId: entry.projectId,
          versionId: entry.latestVersionId
        })
      )
      setPlan(next)
      setDetail(null)
      setResults(null)
    } catch {
      // Error surfaced via toast
    }
  }

  return (
    <div className="space-y-5">
      {/* 提供方与筛选 */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-[13px] text-secondary-warm" htmlFor="resource-provider">
          提供方
        </label>
        <select
          id="resource-provider"
          value={provider}
          onChange={(event) => {
            setProvider(event.target.value as ResourceProviderId)
            setResults(null)
            setDetail(null)
            setPlan(null)
            setPreparation(null)
          }}
          disabled={busy}
          className={`${INPUT_CLASS} w-36 px-3 cursor-pointer`}
        >
          {providers.map((entry) => (
            <option key={entry.provider} value={entry.provider} disabled={!entry.available}>
              {entry.label}
              {entry.available ? '' : '（不可用）'}
            </option>
          ))}
          {providers.length === 0 ? <option value="modrinth">Modrinth</option> : null}
        </select>

        <select
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as ResourceKind)
            setResults(null)
            setDetail(null)
            setPlan(null)
            setPreparation(null)
          }}
          aria-label="资源类型"
          disabled={busy}
          className={`${INPUT_CLASS} w-28 px-3 cursor-pointer`}
        >
          {KIND_OPTIONS.map((option) => (
            <option
              key={option.value}
              value={option.value}
              disabled={activeProvider ? !activeProvider.kinds.includes(option.value) : false}
            >
              {option.label}
            </option>
          ))}
        </select>

        <select
          value={sort}
          onChange={(event) => setSort(event.target.value as ResourceSort)}
          aria-label="排序方式"
          disabled={busy}
          className={`${INPUT_CLASS} w-28 px-3 cursor-pointer`}
        >
          {SORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {!available && activeProvider?.reason ? (
        <p role="alert" className="flex items-center gap-1.5 text-[13px] text-warning">
          <StaticLucideIcon icon={ShieldAlert} size={14} />
          <span>
            {activeProvider.label} 当前不可用：{activeProvider.reason.message}
          </span>
        </p>
      ) : null}

      <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <StaticLucideIcon
            icon={Search}
            size={15}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-secondary-warm"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={`搜索${KIND_OPTIONS.find((option) => option.value === kind)?.label ?? '资源'}…`}
            aria-label="搜索在线资源"
            disabled={busy}
            className={`${INPUT_CLASS} w-full pl-9`}
          />
        </div>
        <Button
          size="sm"
          type="submit"
          disabled={busy || searching || !available}
          className="h-9 rounded-full px-4 text-[13px] font-medium"
        >
          {searching ? '搜索中…' : '搜索'}
        </Button>
        <span className="text-[12px] text-secondary-warm tabular-nums">
          {kind === 'modpack'
            ? '整合包将安装为新实例'
            : `筛选 MC ${gameVersion}${loader ? ` · ${LOADER_LABELS[loader] ?? loader}` : ''}`}
        </span>
      </form>

      {/* 搜索结果 */}
      {results ? (
        <section className="space-y-2">
          <div className="flex items-center justify-between text-[13px] text-secondary-warm tabular-nums">
            <span>
              {providerLabel} · 共 {results.total} 个结果
              {results.offline ? ' · 离线缓存' : ''}
              {results.fromCache ? ' · 缓存' : ''}
            </span>
            <span>{formatDateTime(results.fetchedAt)}</span>
          </div>
          {results.items.length === 0 ? (
            <p className="text-[13px] text-secondary-warm">没有匹配的资源。</p>
          ) : (
            <ul className="space-y-1">
              {results.items.map((project) => (
                <li key={`${project.provider}:${project.projectId}`}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleOpenProject(project.projectId)}
                    className={`flex w-full items-center gap-2.5 rounded-[11px] px-3 py-2 text-left text-[13px] transition-[background-color] duration-150 ${
                      detail?.projectId === project.projectId
                        ? 'bg-[var(--xauat-pill-bg)]'
                        : 'surface-tint-hover'
                    }`}
                  >
                    {project.iconUrl ? (
                      <img
                        src={project.iconUrl}
                        alt=""
                        className="h-8 w-8 shrink-0 rounded object-cover"
                      />
                    ) : (
                      <span className="surface-tint flex h-8 w-8 shrink-0 items-center justify-center rounded text-primary">
                        <StaticLucideIcon icon={Package} size={15} />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{project.name}</span>
                      <span className="block truncate text-secondary-warm">
                        {project.description}
                      </span>
                      <span className="block text-[12px] text-secondary-warm tabular-nums">
                        {project.author ? `${project.author} · ` : ''}
                        {project.downloads !== undefined
                          ? `${project.downloads.toLocaleString('zh-CN')} 次下载 · `
                          : ''}
                        {project.categories.slice(0, 3).join(' / ')}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {results.items.length < results.total ? (
            <div className="flex justify-center">
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={busy || searching}
                onClick={() => void runSearch(results.offset + results.limit)}
                className="surface-tint h-8 rounded-full px-4 text-[13px]"
              >
                加载更多
              </Button>
            </div>
          ) : null}
        </section>
      ) : null}

      {/* 项目详情与版本 */}
      {loadingDetail ? (
        <p className="text-[13px] text-secondary-warm">读取项目详情…</p>
      ) : detail ? (
        <section className="space-y-2.5 rounded-[13px] bg-background/45 px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-[15px] font-semibold">{detail.name}</h3>
              <p className="text-[13px] text-secondary-warm">{detail.description}</p>
              {detail.license ? (
                <p className="text-[12px] text-secondary-warm">许可：{detail.license}</p>
              ) : null}
            </div>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              onClick={() => {
                setDetail(null)
                setPlan(null)
                setPreparation(null)
              }}
              className="surface-tint h-7 rounded-full px-3 text-[13px]"
            >
              关闭
            </Button>
          </div>

          {detail.versions.length === 0 ? (
            <p className="text-[13px] text-secondary-warm">该资源没有可用版本。</p>
          ) : (
            <ul className="space-y-1">
              {detail.versions.slice(0, 12).map((version) => (
                <li
                  key={version.versionId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] bg-background/60 px-3 py-1.5 text-[13px]"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      {version.name || version.versionNumber}
                      {version.files.some((file) => file.restricted) ? (
                        <span className="ml-1.5 rounded-full bg-warning/15 px-1.5 py-0.5 text-[11px] text-warning">
                          受限分发
                        </span>
                      ) : null}
                    </span>
                    <span className="block text-[12px] text-secondary-warm tabular-nums">
                      {version.gameVersions.slice(0, 3).join(' / ') || '版本未标注'}
                      {version.loaders.length > 0 ? ` · ${version.loaders.join(' / ')}` : ''}
                      {version.files[0] ? ` · ${formatBytes(version.files[0].sizeBytes)}` : ''}
                    </span>
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      kind === 'modpack'
                        ? void handlePrepareModpack(version)
                        : void handlePlan(version)
                    }
                    className="surface-tint h-8 rounded-full px-3 text-[13px] font-medium"
                  >
                    {kind === 'modpack' ? '准备安装' : '生成安装计划'}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      {/* 安装计划 */}
      {plan ? (
        <section className="space-y-2 rounded-[13px] bg-background/55 px-4 py-3 text-[13px]">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[14px] font-semibold">
              安装计划：{plan.projectName} {plan.versionName}
            </h3>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              onClick={() => setPlan(null)}
              className="surface-tint h-7 rounded-full px-3 text-[13px]"
            >
              取消
            </Button>
          </div>
          <p className="text-secondary-warm tabular-nums">
            {plan.files.length} 个文件 · {formatBytes(plan.totalBytes)} · 实例 revision{' '}
            {plan.instanceRevision} · {formatDateTime(plan.createdAt)}
          </p>
          {plan.warnings.length > 0 ? (
            <ul className="space-y-1">
              {plan.warnings.map((warning, index) => (
                <li key={`${warning.kind}:${index}`} className="text-warning">
                  {warning.message}
                </li>
              ))}
            </ul>
          ) : null}
          {plan.files.some((file) => file.restricted) ? (
            <p className="text-warning">
              该版本包含禁止第三方下载的文件，需手动获取，暂不能自动安装。
            </p>
          ) : null}
          <div className="flex justify-end">
            <Button
              size="sm"
              type="button"
              disabled={busy || plan.blocked}
              onClick={handleCommit}
              className="h-8 rounded-full px-4 text-[13px] font-medium gap-1.5"
            >
              <StaticLucideIcon icon={Download} size={13} />
              <span>{plan.blocked ? '计划被阻断' : '开始安装'}</span>
            </Button>
          </div>
        </section>
      ) : null}

      {/* 整合包准备 */}
      {preparation ? (
        <section className="space-y-2 rounded-[13px] bg-background/55 px-4 py-3 text-[13px]">
          <h3 className="text-[14px] font-semibold">整合包准备：{preparation.name}</h3>
          <p className="text-secondary-warm tabular-nums">
            {preparation.mode === 'modrinth-mrpack' ? 'Modrinth mrpack' : 'CurseForge manifest'} ·
            MC {preparation.minecraftVersion} ·{' '}
            {LOADER_LABELS[preparation.loader.type] ?? preparation.loader.type}{' '}
            {preparation.loader.version} · {preparation.files} 个文件 ·{' '}
            {formatBytes(preparation.totalBytes)}
          </p>
          {preparation.missing.length > 0 ? (
            <div className="space-y-1.5 rounded-[11px] bg-warning/12 px-3 py-2">
              <p className="text-warning">
                有 {preparation.missing.length} 个受限文件需要手动提供（按 SHA-1 匹配）：
              </p>
              <ul className="max-h-32 space-y-0.5 overflow-y-auto warm-scroll font-mono text-[12px] text-secondary-warm">
                {preparation.missing.map((file) => (
                  <li key={file.fileId} className="truncate">
                    {file.fileName ?? file.fileId}
                    {file.sizeBytes ? ` · ${formatBytes(file.sizeBytes)}` : ''}
                  </li>
                ))}
              </ul>
              <p className="text-[12px] text-secondary-warm">
                已提供：{preparation.supplied.length} / {preparation.missing.length}
              </p>
            </div>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => setPreparation(null)}
              className="h-8 rounded-full px-3 text-[13px]"
            >
              取消
            </Button>
            {preparation.missing.length > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={busy}
                onClick={() => void handleProvideFiles()}
                className="surface-tint h-8 rounded-full px-3.5 text-[13px] gap-1.5"
              >
                <StaticLucideIcon icon={Boxes} size={13} />
                <span>选择缺失文件</span>
              </Button>
            ) : null}
            <Button
              size="sm"
              type="button"
              disabled={busy || preparation.missing.length > 0}
              onClick={handleInstallModpack}
              className="h-8 rounded-full px-4 text-[13px] font-medium"
            >
              安装为新实例
            </Button>
          </div>
        </section>
      ) : null}

      {/* 已安装资源更新 */}
      <section className="space-y-2 border-t divider-warm pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[14px] font-semibold">已安装资源更新</h3>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            disabled={busy}
            onClick={() => void handleCheckUpdates()}
            className="surface-tint h-8 rounded-full px-3.5 text-[13px] gap-1.5"
          >
            <StaticLucideIcon icon={RefreshCw} size={13} />
            <span>检查更新</span>
          </Button>
        </div>
        {updates ? (
          <div className="space-y-1.5 text-[13px]">
            <p className="text-secondary-warm tabular-nums">
              {formatDateTime(updates.checkedAt)} · 跳过未知来源 {updates.skipped} 个
            </p>
            {updates.entries.length === 0 ? (
              <p className="text-secondary-warm">已安装资源均为最新版本。</p>
            ) : (
              <ul className="space-y-1">
                {updates.entries.map((entry) => (
                  <li
                    key={entry.relativePath}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] bg-background/55 px-3 py-2"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{entry.fileName}</span>
                      <span className="block text-[12px] text-secondary-warm tabular-nums">
                        {entry.provider} · 新版本 {entry.latestVersionNumber}
                        {entry.modifiedLocally ? ' · 本地已修改' : ''}
                        {entry.compatible ? '' : ' · 与当前实例不兼容'}
                      </span>
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={busy || !entry.compatible || entry.modifiedLocally}
                      onClick={() => void handleUpdateEntry(entry)}
                      className="surface-tint h-8 rounded-full px-3.5 text-[13px]"
                    >
                      预览更新
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        <p className="text-[12px] text-secondary-warm">
          仅更新带可信来源与哈希的资源；本地已修改或未知来源不会自动认领。
        </p>
      </section>
    </div>
  )
}
