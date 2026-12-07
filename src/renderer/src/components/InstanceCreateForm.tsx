import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  LOADER_LABELS,
  LOADER_TYPES,
  type CreateInstanceInput,
  type GameVersionInfo,
  type LoaderCatalog,
  type LoaderType
} from '../../../shared/dto'
import { useIpcAction } from '../features/useIpcAction'

interface InstanceCreateFormProps {
  disabled?: boolean
  onCreated: () => void
}

function InstanceCreateForm({ disabled, onCreated }: InstanceCreateFormProps): React.JSX.Element {
  const action = useIpcAction()
  const [games, setGames] = useState<GameVersionInfo[] | null>(null)
  const [onlyReleases, setOnlyReleases] = useState(true)
  const [minecraftVersion, setMinecraftVersion] = useState('')
  const [loader, setLoader] = useState<LoaderType>('fabric')
  const [catalog, setCatalog] = useState<LoaderCatalog | null>(null)
  const [loaderVersion, setLoaderVersion] = useState('')
  const [name, setName] = useState('')
  const [javaMode, setJavaMode] = useState<CreateInstanceInput['java']['mode']>('auto')
  const [manualPath, setManualPath] = useState('')
  const [managedRuntimeId, setManagedRuntimeId] = useState('')
  const [status, setStatus] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const mounted = useRef(true)
  const selection = useRef({ minecraftVersion, loader })
  const submittingRef = useRef(false)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    selection.current = { minecraftVersion, loader }
  }, [minecraftVersion, loader])

  const visibleGames = (games ?? []).filter((game) => !onlyReleases || game.type === 'release')

  const resetLoaderSelection = (): void => {
    setCatalog(null)
    setLoaderVersion('')
  }

  const toggleOnlyReleases = (checked: boolean): void => {
    setOnlyReleases(checked)
    if (!games) return
    const visible = games.filter((game) => !checked || game.type === 'release')
    if (visible.some((game) => game.id === minecraftVersion)) return
    setMinecraftVersion(visible[0]?.id ?? '')
    resetLoaderSelection()
  }

  const loadGames = async (): Promise<void> => {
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
  }

  const loadLoaders = async (): Promise<void> => {
    if (minecraftVersion.length === 0) {
      setStatus('请先选择游戏版本')
      return
    }
    const requestedGame = minecraftVersion
    const requestedLoader = loader
    try {
      const value = await action.run(() =>
        window.api.instances.catalogLoaders(requestedGame, requestedLoader)
      )
      if (
        !mounted.current ||
        selection.current.minecraftVersion !== requestedGame ||
        selection.current.loader !== requestedLoader
      ) {
        return
      }
      setCatalog(value)
      const preferred = value.versions.find((version) => version.stable) ?? value.versions[0]
      setLoaderVersion(preferred?.version ?? '')
      setStatus(`已加载 ${LOADER_LABELS[requestedLoader]} ${value.versions.length} 个版本`)
    } catch {
      if (
        !mounted.current ||
        selection.current.minecraftVersion !== requestedGame ||
        selection.current.loader !== requestedLoader
      ) {
        return
      }
      setCatalog(null)
      setLoaderVersion('')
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

  return (
    <details>
      <summary>创建实例</summary>
      {action.error ? <p role="alert">错误：{action.error}</p> : null}
      {status ? <p>{status}</p> : null}
      <button type="button" disabled={action.pending || disabled} onClick={() => void loadGames()}>
        加载游戏版本
      </button>
      {games ? (
        <label>
          仅正式版{' '}
          <input
            type="checkbox"
            checked={onlyReleases}
            disabled={action.pending || disabled}
            onChange={(event) => toggleOnlyReleases(event.target.checked)}
          />
        </label>
      ) : null}
      <form onSubmit={(event) => void submit(event)}>
        <label>
          游戏版本{' '}
          <select
            value={minecraftVersion}
            disabled={!games || action.pending || disabled}
            onChange={(event) => {
              setMinecraftVersion(event.target.value)
              resetLoaderSelection()
            }}
          >
            {visibleGames.length === 0 ? <option value="">暂无版本</option> : null}
            {visibleGames.map((game) => (
              <option key={game.id} value={game.id}>
                {game.id}（{game.type}）
              </option>
            ))}
          </select>
        </label>
        <label>
          加载器{' '}
          <select
            value={loader}
            disabled={action.pending || disabled}
            onChange={(event) => {
              setLoader(event.target.value as LoaderType)
              resetLoaderSelection()
            }}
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
        >
          查询加载器版本
        </button>
        <label>
          加载器版本{' '}
          <select
            value={loaderVersion}
            disabled={!catalog || action.pending || disabled}
            onChange={(event) => setLoaderVersion(event.target.value)}
          >
            {!catalog || catalog.versions.length === 0 ? <option value="">暂无版本</option> : null}
            {catalog?.versions.map((version) => (
              <option key={version.version} value={version.version}>
                {version.version}
                {version.stable === false ? '（测试）' : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          实例名称{' '}
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={120}
            disabled={action.pending || disabled}
          />
        </label>
        <label>
          Java{' '}
          <select
            value={javaMode}
            disabled={action.pending || disabled}
            onChange={(event) =>
              setJavaMode(event.target.value as CreateInstanceInput['java']['mode'])
            }
          >
            <option value="auto">自动</option>
            <option value="manual">手动路径</option>
            <option value="managed">受管运行时</option>
          </select>
        </label>
        {javaMode === 'manual' ? (
          <label>
            Java 路径{' '}
            <input
              value={manualPath}
              onChange={(event) => setManualPath(event.target.value)}
              disabled={action.pending || disabled}
            />
          </label>
        ) : null}
        {javaMode === 'managed' ? (
          <label>
            运行时 ID{' '}
            <input
              value={managedRuntimeId}
              onChange={(event) => setManagedRuntimeId(event.target.value)}
              placeholder="例如 temurin-17-arm64"
              disabled={action.pending || disabled}
            />
          </label>
        ) : null}
        <button
          type="submit"
          disabled={
            submitting ||
            action.pending ||
            disabled ||
            minecraftVersion.length === 0 ||
            loaderVersion.length === 0
          }
        >
          创建实例
        </button>
      </form>
    </details>
  )
}

export { InstanceCreateForm }
