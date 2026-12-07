import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'

export type ThemeMode = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'
export type ActivePage = 'home' | 'instances' | 'settings'
export type InstancesTab = 'installed' | 'create' | 'modpacks'
export type SettingsSection =
  'appearance' | 'game-java' | 'download-auth' | 'diagnostics-updates' | 'about'
export type GlobalOverlay = 'none' | 'account' | 'quick-switch' | 'tasks' | 'game-run'

const THEME_STORAGE_KEY = 'xauat.ui.themeMode'
const HIDDEN_WIDGETS_STORAGE_KEY = 'xauat.ui.hiddenWidgets'

function readStoredThemeMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return 'light'
}

function readHiddenWidgets(): string[] {
  try {
    const raw = window.localStorage.getItem(HIDDEN_WIDGETS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === 'string')
    }
  } catch {
    // Ignore malformed storage values
  }
  return []
}

function getSystemDarkPreference(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export interface UiPreferencesContextValue {
  themeMode: ThemeMode
  resolvedTheme: ResolvedTheme
  setThemeMode: (mode: ThemeMode) => void
  activePage: ActivePage
  setActivePage: (page: ActivePage) => void
  instancesTab: InstancesTab
  setInstancesTab: (tab: InstancesTab) => void
  navigateToInstances: (tab?: InstancesTab) => void
  settingsSection: SettingsSection
  setSettingsSection: (section: SettingsSection) => void
  navigateToSettings: (section?: SettingsSection) => void
  hiddenWidgets: string[]
  toggleWidgetVisibility: (widgetId: string) => void
  resetWidgetVisibility: () => void
  onboardingForceOpen: boolean
  setOnboardingForceOpen: (open: boolean) => void
  activeOverlay: GlobalOverlay
  openOverlay: (overlay: GlobalOverlay) => void
  closeOverlay: () => void
  toggleOverlay: (overlay: Exclude<GlobalOverlay, 'none'>) => void
}

const UiPreferencesContext = createContext<UiPreferencesContextValue | null>(null)

export function UiPreferencesProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [themeMode, setThemeModeState] = useState<ThemeMode>(readStoredThemeMode)
  const [systemDark, setSystemDark] = useState<boolean>(getSystemDarkPreference)
  const [activePage, setActivePageState] = useState<ActivePage>('home')
  const [instancesTab, setInstancesTab] = useState<InstancesTab>('installed')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance')
  const [hiddenWidgets, setHiddenWidgets] = useState<string[]>(readHiddenWidgets)
  const [onboardingForceOpen, setOnboardingForceOpen] = useState(false)
  const [activeOverlay, setActiveOverlay] = useState<GlobalOverlay>('none')

  const resolvedTheme: ResolvedTheme =
    themeMode === 'system' ? (systemDark ? 'dark' : 'light') : themeMode

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (event: MediaQueryListEvent): void => setSystemDark(event.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme =
      resolvedTheme === 'dark' ? 'xauat-warm-dark' : 'xauat-warm-light'
  }, [resolvedTheme])

  const setThemeMode = useCallback((mode: ThemeMode) => {
    setThemeModeState(mode)
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode)
    } catch {
      // Ignore storage write errors
    }
  }, [])

  const setActivePage = useCallback((page: ActivePage) => {
    setActivePageState(page)
    setActiveOverlay((current) => (current === 'game-run' ? current : 'none'))
  }, [])

  const navigateToInstances = useCallback((tab: InstancesTab = 'installed') => {
    setInstancesTab(tab)
    setActivePageState('instances')
    setActiveOverlay('none')
  }, [])

  const navigateToSettings = useCallback((section: SettingsSection = 'appearance') => {
    setSettingsSection(section)
    setActivePageState('settings')
    setActiveOverlay('none')
  }, [])

  const toggleWidgetVisibility = useCallback((widgetId: string) => {
    setHiddenWidgets((current) => {
      const next = current.includes(widgetId)
        ? current.filter((id) => id !== widgetId)
        : [...current, widgetId]
      try {
        window.localStorage.setItem(HIDDEN_WIDGETS_STORAGE_KEY, JSON.stringify(next))
      } catch {
        // Ignore storage write errors
      }
      return next
    })
  }, [])

  const resetWidgetVisibility = useCallback(() => {
    setHiddenWidgets([])
    try {
      window.localStorage.removeItem(HIDDEN_WIDGETS_STORAGE_KEY)
    } catch {
      // Ignore storage write errors
    }
  }, [])

  const openOverlay = useCallback((overlay: GlobalOverlay) => setActiveOverlay(overlay), [])
  const closeOverlay = useCallback(() => setActiveOverlay('none'), [])
  const toggleOverlay = useCallback((overlay: Exclude<GlobalOverlay, 'none'>) => {
    setActiveOverlay((current) => (current === overlay ? 'none' : overlay))
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setActiveOverlay('none')
        return
      }
      if (event.metaKey || event.ctrlKey) {
        if (event.key === '1') {
          event.preventDefault()
          setActivePage('home')
        } else if (event.key === '2') {
          event.preventDefault()
          setActivePage('instances')
        } else if (event.key === '3') {
          event.preventDefault()
          setActivePage('settings')
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [setActivePage])

  const value = useMemo<UiPreferencesContextValue>(
    () => ({
      themeMode,
      resolvedTheme,
      setThemeMode,
      activePage,
      setActivePage,
      instancesTab,
      setInstancesTab,
      navigateToInstances,
      settingsSection,
      setSettingsSection,
      navigateToSettings,
      hiddenWidgets,
      toggleWidgetVisibility,
      resetWidgetVisibility,
      onboardingForceOpen,
      setOnboardingForceOpen,
      activeOverlay,
      openOverlay,
      closeOverlay,
      toggleOverlay
    }),
    [
      themeMode,
      resolvedTheme,
      setThemeMode,
      activePage,
      setActivePage,
      instancesTab,
      navigateToInstances,
      settingsSection,
      navigateToSettings,
      hiddenWidgets,
      toggleWidgetVisibility,
      resetWidgetVisibility,
      onboardingForceOpen,
      activeOverlay,
      openOverlay,
      closeOverlay,
      toggleOverlay
    ]
  )

  return <UiPreferencesContext.Provider value={value}>{children}</UiPreferencesContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useUiPreferences(): UiPreferencesContextValue {
  const context = useContext(UiPreferencesContext)
  if (!context) {
    throw new Error('useUiPreferences must be used within UiPreferencesProvider')
  }
  return context
}
