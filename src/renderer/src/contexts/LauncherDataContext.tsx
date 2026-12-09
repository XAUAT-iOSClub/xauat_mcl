import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import type {
  AppInfo,
  AuthlibInjectorStatus,
  InstanceSummary,
  OnboardingStatus,
  SessionSummary,
  Settings
} from '../../../shared/dto'
import type { IpcResult } from '../../../shared/ipc'
import type { ToastMessage } from '../components/ui/ToastBanner'
import { useGameRun, type GameRunFeed } from '../features/useGameRun'
import { useIpcAction, type IpcActionState } from '../features/useIpcAction'
import type { IpcQuery } from '../features/useIpcQuery'
import {
  restoreSessionOnce,
  useAppInfo,
  useAuthlibInjector,
  useInstances,
  useOnboarding,
  useSession,
  useSettings
} from '../features/useLauncherQueries'
import { useTaskFeed, type TaskFeed } from '../features/useTaskFeed'

export interface LauncherDataContextValue {
  action: IpcActionState
  appInfo: IpcQuery<AppInfo>
  settings: IpcQuery<Settings>
  session: IpcQuery<SessionSummary>
  instances: IpcQuery<InstanceSummary[]>
  onboarding: IpcQuery<OnboardingStatus>
  injector: IpcQuery<AuthlibInjectorStatus>
  tasks: TaskFeed
  game: GameRunFeed
  activeInstance: InstanceSummary | null
  selectActiveInstance: (instanceId: string) => Promise<void>
  refreshAll: () => void
  execute: <T>(
    label: string,
    operation: () => Promise<IpcResult<T>>,
    after?: (value: T) => void
  ) => Promise<T | undefined>
  toast: ToastMessage | null
  showToast: (kind: ToastMessage['kind'], text: string) => void
  dismissToast: () => void
  isPreviewMock: boolean
}

const LauncherDataContext = createContext<LauncherDataContextValue | null>(null)

export function LauncherDataProvider({
  children,
  isPreviewMock = false
}: {
  children: ReactNode
  isPreviewMock?: boolean
}): React.JSX.Element {
  const action = useIpcAction()
  const appInfo = useAppInfo()
  const settings = useSettings()
  const session = useSession()
  const instances = useInstances()
  const onboarding = useOnboarding()
  const injector = useAuthlibInjector()
  const tasks = useTaskFeed()
  const game = useGameRun()

  const [toast, setToast] = useState<ToastMessage | null>(null)
  const toastSeq = useRef(0)
  const succeededTaskIds = useRef(new Set<string>())
  const initializedTasks = useRef(false)

  const showToast = useCallback((kind: ToastMessage['kind'], text: string) => {
    toastSeq.current += 1
    setToast({ id: toastSeq.current, kind, text })
  }, [])

  const dismissToast = useCallback(() => setToast(null), [])

  useEffect(() => {
    if (!toast) return
    const delay = toast.kind === 'error' || toast.kind === 'warning' ? 6000 : 3800
    const timer = window.setTimeout(() => {
      setToast((current) => (current?.id === toast.id ? null : current))
    }, delay)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (action.error) {
      showToast('error', action.error)
    }
  }, [action.error, showToast])

  const reloadSession = session.reload
  const reloadOnboarding = onboarding.reload
  const reloadInstances = instances.reload
  const reloadSettings = settings.reload
  const reloadInjector = injector.reload
  const reloadTasks = tasks.reload
  const reloadGame = game.reload

  useEffect(() => {
    let active = true
    void (async () => {
      const result = await restoreSessionOnce().catch(() => null)
      if (!active || !result?.ok) return
      reloadSession()
      reloadOnboarding()
    })()
    return () => {
      active = false
    }
  }, [reloadSession, reloadOnboarding])

  useEffect(() => {
    if (!tasks.tasks) return
    if (!initializedTasks.current) {
      initializedTasks.current = true
      for (const task of tasks.tasks) {
        if (task.status === 'succeeded') succeededTaskIds.current.add(task.id)
      }
      return
    }
    let newlySucceeded = false
    for (const task of tasks.tasks) {
      if (task.status === 'succeeded' && !succeededTaskIds.current.has(task.id)) {
        succeededTaskIds.current.add(task.id)
        newlySucceeded = true
      }
    }
    if (newlySucceeded) {
      reloadInstances()
      reloadOnboarding()
      reloadSettings()
    }
  }, [tasks.tasks, reloadInstances, reloadOnboarding, reloadSettings])

  const refreshAll = useCallback(() => {
    reloadSettings()
    reloadSession()
    reloadInstances()
    reloadOnboarding()
    reloadInjector()
    reloadTasks()
    reloadGame()
  }, [
    reloadSettings,
    reloadSession,
    reloadInstances,
    reloadOnboarding,
    reloadInjector,
    reloadTasks,
    reloadGame
  ])

  const execute = useCallback(
    async <T,>(
      label: string,
      operation: () => Promise<IpcResult<T>>,
      after?: (value: T) => void
    ): Promise<T | undefined> => {
      try {
        const result = await action.run(operation)
        if (result === null) return result
        if (label) showToast('success', label)
        after?.(result)
        return result
      } catch {
        return undefined
      }
    },
    [action, showToast]
  )

  const activeInstance = useMemo<InstanceSummary | null>(() => {
    const list = instances.value ?? []
    if (list.length === 0) return null
    const preferredId = settings.value?.lastInstanceId
    if (preferredId) {
      const matched = list.find((item) => item.id === preferredId)
      if (matched) return matched
    }
    return list.find((item) => item.playable) ?? list[0]
  }, [instances.value, settings.value?.lastInstanceId])

  const selectActiveInstance = useCallback(
    async (instanceId: string) => {
      await execute(
        '已切换默认启动实例',
        () => window.api.settings.update({ lastInstanceId: instanceId }),
        () => reloadSettings()
      )
    },
    [execute, reloadSettings]
  )

  const value: LauncherDataContextValue = {
    action,
    appInfo,
    settings,
    session,
    instances,
    onboarding,
    injector,
    tasks,
    game,
    activeInstance,
    selectActiveInstance,
    refreshAll,
    execute,
    toast,
    showToast,
    dismissToast,
    isPreviewMock
  }

  return <LauncherDataContext.Provider value={value}>{children}</LauncherDataContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useLauncherData(): LauncherDataContextValue {
  const context = useContext(LauncherDataContext)
  if (!context) {
    throw new Error('useLauncherData must be used within LauncherDataProvider')
  }
  return context
}
