import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Plus, RefreshCw, Search } from 'lucide'
import {
  LOADER_LABELS,
  LOADER_TYPES,
  type CreateInstanceInput,
  type GameVersionInfo,
  type LoaderCatalog,
  type LoaderType
} from '../../../shared/dto'
import { useIpcAction } from '../features/useIpcAction'
import { errorMessage } from '../features/result'
import { StaticLucideIcon } from './ui/AppIcon'

interface InstanceCreateFormProps {
  disabled?: boolean
  autoLoad?: boolean
  onCreated: () => void
}

function InstanceCreateForm({
  disabled,
  autoLoad = false,
  onCreated
}: InstanceCreateFormProps): React.JSX.Element {
  const action = useIpcAction()
  const [games, setGames] = useState<GameVersionInfo[] | null>(null)
  const [gameSearch, setGameSearch] = useState('')
  const [onlyReleases, setOnlyReleases] = useState(true)
  const [minecraftVersion, setMinecraftVersion] = useState('')
  const [loader, setLoader] = useState<LoaderType>('fabric')
  const [catalog, setCatalog] = useState<LoaderCatalog | null>(null)
  const [loaderVersion, setLoaderVersion] = useState('')
  const [loaderError, setLoaderError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [javaMode, setJavaMode] = useState<CreateInstanceInput['java']['mode']>('auto')
  const [manualPath, setManualPath] = useState('')
  const [managedRuntimeId, setManagedRuntimeId] = useState('')
  const [status, setStatus] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const mounted = useRef(true)
  const selection = useRef({ minecraftVersion, loader })
  const submittingRef = useRef(false)
  const autoLoadedRef = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    selection.current = { minecraftVersion, loader }
  }, [minecraftVersion, loader])

  const normalizedQuery = gameSearch.trim().toLowerCase()
  const visibleGames = (games ?? []).filter((game) => {
    if (onlyReleases && game.type !== 'release') return false
    if (normalizedQuery.length > 0 && !game.id.toLowerCase().includes(normalizedQuery)) return false
    return true
  })

  const resetLoaderSelection = useCallback((): void => {
    setCatalog(null)
    setLoaderVersion('')
    setLoaderError(null)
  }, [])

  const toggleOnlyReleases = (checked: boolean): void => {
    setOnlyReleases(checked)
    if (!games) return
    const visible = games.filter((game) => !checked || game.type === 'release')
    if (visible.some((game) => game.id === minecraftVersion)) return
    setMinecraftVersion(visible[0]?.id ?? '')
    resetLoaderSelection()
  }

  const loadGames = useCallback(async (): Promise<void> => {
    try {
      const value = await action.run(() => window.api.instances.catalogGames())
      if (!mounted.current) return
      setGames(value)
      setStatus(`已加载 ${value.length} 个游戏版本`)
      if (!value.some((game) => game.id === selection.current.minecraftVersion)) {
        const first = value.find((game) => game.type === 'release') ?? value[0]
        setMinecraftVersion(first?.id ?? '')
        resetLoaderSelection()
      }
    } catch {
      if (mounted.current) setStatus('')
    }
  }, [action, resetLoaderSelection])

  useEffect(() => {
    if (!autoLoad || autoLoadedRef.current) return
    autoLoadedRef.current = true
    void loadGames()
  }, [autoLoad, loadGames])

  const loadLoaders = async (
    targetGame: string = minecraftVersion,
    targetLoader: LoaderType = loader
  ): Promise<void> => {
    if (targetGame.length === 0) {
      setStatus('请先选择游戏版本')
      return
    }
    setLoaderError(null)
    try {
      const value = await action.run(() =>
        window.api.instances.catalogLoaders(targetGame, targetLoader)
      )
      if (
        !mounted.current ||
        selection.current.minecraftVersion !== targetGame ||
        selection.current.loader !== targetLoader
      ) {
        return
      }
      setCatalog(value)
      const preferred = value.versions.find((version) => version.stable) ?? value.versions[0]
      setLoaderVersion(preferred?.version ?? '')
      setStatus(`已加载 ${LOADER_LABELS[targetLoader]} ${value.versions.length} 个版本`)
    } catch (failure) {
      if (
        !mounted.current ||
        selection.current.minecraftVersion !== targetGame ||
        selection.current.loader !== targetLoader
      ) {
        return
      }
      setCatalog(null)
      setLoaderVersion('')
      setLoaderError(errorMessage(failure))
      setStatus('')
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (disabled || action.pending || submittingRef.current) return
    if (minecraftVersion.length === 0 || loaderVersion.length === 0) {
      setStatus('请先选择游戏和加载器版本')
      return
    }
    let java: CreateInstanceInput['java'] = { mode: 'auto' }
    if (javaMode === 'manual') {
      if (manualPath.trim().length === 0) {
        setStatus('请输入 Java 可执行文件路径')
        return
      }
      java = { mode: 'manual', path: manualPath.trim() }
    } else if (javaMode === 'managed') {
      if (managedRuntimeId.trim().length === 0) {
        setStatus('请输入受管 Java 运行时 ID')
        return
      }
      java = { mode: 'managed', runtimeId: managedRuntimeId.trim() }
    }
    submittingRef.current = true
    setSubmitting(true)
    try {
      await action.run(() =>
        window.api.instances.create({
          ...(name.trim().length > 0 ? { name: name.trim() } : {}),
          minecraftVersion,
          loader,
          loaderVersion,
          java
        })
      )
      if (mounted.current) {
        setStatus('已创建实例安装任务')
        onCreated()
      }
    } catch {
      if (mounted.current) setStatus('')
    } finally {
      submittingRef.current = false
      if (mounted.current) setSubmitting(false)
    }
  }

  const fieldBaseClass =
    'w-full h-11 min-h-0 rounded-[11px] bg-base-100/80 text-[14px] text-base-content border-[var(--xauat-border-subtle)] focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none transition-[border-color,box-shadow,background-color] duration-150 disabled:opacity-55 disabled:cursor-not-allowed'

  const secondaryButtonClass =
    'btn btn-sm min-h-0 rounded-[11px] border border-[var(--xauat-border-subtle)] bg-base-100/80 hover:bg-base-100 hover:border-[var(--xauat-pill-border)] text-[14px] font-normal text-base-content shadow-none transition-[background-color,border-color,transform] duration-150 disabled:opacity-45'

  const showGameSearch = Boolean(games && games.length > 8)

  return (
    <div className="w-full space-y-7">
      {action.error ? (
        <p
          role="alert"
          className="rounded-[11px] border border-error/20 bg-error/10 px-4 py-3 text-[14px] leading-[1.43] text-error"
        >
          错误：{action.error}
        </p>
      ) : null}

      <form onSubmit={(event) => void submit(event)} className="space-y-7">
        {/* Step 1: Minecraft Version */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-[17px] font-semibold leading-[1.24] tracking-[-0.374px] text-base-content">
                选择 Minecraft 版本
              </h2>
              <p className="mt-1 text-[14px] leading-[1.43] text-secondary-warm">
                获取官方或镜像源版本清单，支持筛选正式版或快照版。
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {games ? (
                <label className="inline-flex items-center gap-2.5 text-[14px] text-base-content cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={onlyReleases}
                    disabled={action.pending || disabled}
                    onChange={(event) => toggleOnlyReleases(event.target.checked)}
                    className="toggle toggle-sm toggle-primary"
                  />
                  <span>仅正式版</span>
                </label>
              ) : null}
              <button
                type="button"
                disabled={action.pending || disabled}
                onClick={() => void loadGames()}
                className={`${secondaryButtonClass} h-9 px-3.5 gap-1.5`}
              >
                <StaticLucideIcon icon={RefreshCw} size={14} className="text-secondary-warm" />
                加载游戏版本
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
            {showGameSearch ? (
              <label className="block space-y-1.5">
                <span className="block text-[13px] font-semibold leading-[1.29] text-secondary-warm">
                  筛选版本号
                </span>
                <div className="relative">
                  <StaticLucideIcon
                    icon={Search}
                    size={15}
                    className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-secondary-warm"
                  />
                  <input
                    type="text"
                    value={gameSearch}
                    disabled={action.pending || disabled}
                    onChange={(event) => setGameSearch(event.target.value)}
                    placeholder="搜索版本号，如 1.21.5"
                    aria-label="搜索游戏版本"
                    className="input input-bordered w-full h-11 min-h-0 pl-10 pr-4 rounded-full bg-base-100/80 text-[14px] text-base-content border-[var(--xauat-border-subtle)] focus:border-primary focus:ring-2 focus:ring-primary/20 focus:outline-none transition-[border-color,box-shadow,background-color] duration-150 disabled:opacity-55 disabled:cursor-not-allowed"
                  />
                </div>
              </label>
            ) : null}

            <label className={`block space-y-1.5 ${showGameSearch ? '' : 'sm:col-span-2'}`}>
              <span className="block text-[13px] font-semibold leading-[1.29] text-secondary-warm">
                游戏版本
              </span>
              <select
                value={minecraftVersion}
                disabled={!games || action.pending || disabled}
                onChange={(event) => {
                  setMinecraftVersion(event.target.value)
                  resetLoaderSelection()
                }}
                className={`select select-bordered ${fieldBaseClass} tabular-nums`}
              >
                {visibleGames.length === 0 ? <option value="">暂无版本</option> : null}
                {visibleGames.map((game) => (
                  <option key={game.id} value={game.id}>
                    {game.id}（{game.type}）
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        {/* Step 2: Loader & Version */}
        <section className="pt-7 border-t divider-warm space-y-4">
          <div>
            <h2 className="text-[17px] font-semibold leading-[1.24] tracking-[-0.374px] text-base-content">
              选择加载器与版本
            </h2>
            <p className="mt-1 text-[14px] leading-[1.43] text-secondary-warm">
              支持 Fabric、Forge、NeoForge、Quilt 与 LiteLoader。
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-3 items-end">
            <label className="block space-y-1.5">
              <span className="block text-[13px] font-semibold leading-[1.29] text-secondary-warm">
                加载器
              </span>
              <select
                value={loader}
                disabled={action.pending || disabled}
                onChange={(event) => {
                  setLoader(event.target.value as LoaderType)
                  resetLoaderSelection()
                }}
                className={`select select-bordered ${fieldBaseClass}`}
              >
                {LOADER_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {LOADER_LABELS[type]}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              disabled={action.pending || disabled || minecraftVersion.length === 0}
              onClick={() => void loadLoaders()}
              className={`${secondaryButtonClass} h-11 px-4`}
            >
              查询加载器版本
            </button>
          </div>

          <label className="block space-y-1.5">
            <span className="block text-[13px] font-semibold leading-[1.29] text-secondary-warm">
              加载器版本
            </span>
            <select
              value={loaderVersion}
              disabled={!catalog || action.pending || disabled}
              onChange={(event) => setLoaderVersion(event.target.value)}
              className={`select select-bordered ${fieldBaseClass} tabular-nums`}
            >
              {!catalog || catalog.versions.length === 0 ? (
                <option value="">暂无版本</option>
              ) : null}
              {catalog?.versions.map((version) => (
                <option key={version.version} value={version.version}>
                  {version.version}
                  {version.stable === false ? '（测试）' : ''}
                </option>
              ))}
            </select>
          </label>
          {loaderError ? (
            <p className="text-[13px] leading-[1.43] text-error">{loaderError}</p>
          ) : null}
        </section>

        {/* Step 3: Name & Java Policy */}
        <section className="pt-7 border-t divider-warm space-y-4">
          <div>
            <h2 className="text-[17px] font-semibold leading-[1.24] tracking-[-0.374px] text-base-content">
              实例名称与 Java 策略
            </h2>
            <p className="mt-1 text-[14px] leading-[1.43] text-secondary-warm">
              名称留空时将按游戏版本与加载器自动命名；Java 默认自动匹配兼容版本。
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block space-y-1.5">
              <span className="block text-[13px] font-semibold leading-[1.29] text-secondary-warm">
                实例名称
              </span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                placeholder="可选，例如 仙建生存 1.21.5"
                disabled={action.pending || disabled}
                className={`input input-bordered ${fieldBaseClass}`}
              />
            </label>

            <label className="block space-y-1.5">
              <span className="block text-[13px] font-semibold leading-[1.29] text-secondary-warm">
                Java
              </span>
              <select
                value={javaMode}
                disabled={action.pending || disabled}
                onChange={(event) =>
                  setJavaMode(event.target.value as CreateInstanceInput['java']['mode'])
                }
                className={`select select-bordered ${fieldBaseClass}`}
              >
                <option value="auto">自动</option>
                <option value="manual">手动路径</option>
                <option value="managed">受管运行时</option>
              </select>
            </label>
          </div>

          {javaMode === 'manual' ? (
            <label className="block space-y-1.5">
              <span className="block text-[13px] font-semibold leading-[1.29] text-secondary-warm">
                Java 路径
              </span>
              <input
                value={manualPath}
                onChange={(event) => setManualPath(event.target.value)}
                placeholder="/path/to/java"
                disabled={action.pending || disabled}
                className={`input input-bordered ${fieldBaseClass}`}
              />
            </label>
          ) : null}

          {javaMode === 'managed' ? (
            <label className="block space-y-1.5">
              <span className="block text-[13px] font-semibold leading-[1.29] text-secondary-warm">
                运行时 ID
              </span>
              <input
                value={managedRuntimeId}
                onChange={(event) => setManagedRuntimeId(event.target.value)}
                placeholder="例如 temurin-17-arm64"
                disabled={action.pending || disabled}
                className={`input input-bordered ${fieldBaseClass}`}
              />
            </label>
          ) : null}
        </section>

        <div className="pt-6 border-t divider-warm flex flex-wrap items-center justify-between gap-4">
          <div className="text-[13px] text-secondary-warm min-h-[20px] tabular-nums">{status}</div>
          <button
            type="submit"
            disabled={
              submitting ||
              action.pending ||
              disabled ||
              minecraftVersion.length === 0 ||
              loaderVersion.length === 0
            }
            className="btn btn-primary h-11 min-h-0 rounded-full border-0 px-6 text-[14px] font-semibold gap-1.5 shadow-none"
          >
            <StaticLucideIcon icon={Plus} size={16} />
            <span>创建实例</span>
          </button>
        </div>
      </form>
    </div>
  )
}

export { InstanceCreateForm }
