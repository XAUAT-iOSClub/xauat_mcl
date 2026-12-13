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
export type LightWallpaper = 'florwyn' | 'xauat'
export type ResolvedTheme = 'light' | 'dark'
export type ActivePage = 'home' | 'instances' | 'settings'
export type InstancesView = 'list' | 'create'
export type SettingsSection =
  'appearance' | 'game-java' | 'download-auth' | 'storage' | 'diagnostics-updates' | 'about'
export type GlobalOverlay =
  'none' | 'account' | 'accounts-manager' | 'quick-switch' | 'tasks' | 'game-run'

const THEME_STORAGE_KEY = 'xauat.ui.themeMode'
const LIGHT_WALLPAPER_STORAGE_KEY = 'xauat.ui.lightWallpaper'
const TOUR_SEEN_STORAGE_KEY = 'xauat.ui.tourSeen'

function readStoredThemeMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return 'light'
}

function readStoredLightWallpaper(): LightWallpaper {
  try {
    if (window.localStorage.getItem(LIGHT_WALLPAPER_STORAGE_KEY) === 'xauat') return 'xauat'
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return 'florwyn'
}

function readTourSeen(): boolean {
  try {
    return window.localStorage.getItem(TOUR_SEEN_STORAGE_KEY) === '1'
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return false
}

function getSystemDarkPreference(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export interface UiPreferencesContextValue {
  themeMode: ThemeMode
  resolvedTheme: ResolvedTheme
  lightWallpaper: LightWallpaper
  setLightWallpaper: (wallpaper: LightWallpaper) => void
  setThemeMode: (mode: ThemeMode) => void
  activePage: ActivePage
  setActivePage: (page: ActivePage) => void
  instancesView: InstancesView
  setInstancesView: (view: InstancesView) => void
  navigateToInstances: (view?: InstancesView) => void
  settingsSection: SettingsSection
  setSettingsSection: (section: SettingsSection) => void
  navigateToSettings: (section?: SettingsSection) => void
  tourOpen: boolean
  startTour: () => void
  finishTour: () => void
  activeOverlay: GlobalOverlay
  openOverlay: (overlay: GlobalOverlay) => void
  closeOverlay: () => void
  toggleOverlay: (overlay: Exclude<GlobalOverlay, 'none'>) => void
}

const UiPreferencesContext = createContext<UiPreferencesContextValue | null>(null)

export function UiPreferencesProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [themeMode, setThemeModeState] = useState<ThemeMode>(readStoredThemeMode)
  const [lightWallpaper, setLightWallpaperState] =
    useState<LightWallpaper>(readStoredLightWallpaper)
  const [systemDark, setSystemDark] = useState<boolean>(getSystemDarkPreference)
  const [activePage, setActivePageState] = useState<ActivePage>('home')
  const [instancesView, setInstancesView] = useState<InstancesView>('list')
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance')
  const [tourOpen, setTourOpen] = useState<boolean>(() => !readTourSeen())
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
    const root = document.documentElement
    root.dataset.theme = resolvedTheme === 'dark' ? 'xauat-warm-dark' : 'xauat-warm-light'
    root.classList.toggle('dark', resolvedTheme === 'dark')
  }, [resolvedTheme])

  const setThemeMode = useCallback((mode: ThemeMode) => {
    setThemeModeState(mode)
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, mode)
    } catch {
      // Ignore storage write errors
    }
  }, [])

  const setLightWallpaper = useCallback((wallpaper: LightWallpaper) => {
    setLightWallpaperState(wallpaper)
    try {
      window.localStorage.setItem(LIGHT_WALLPAPER_STORAGE_KEY, wallpaper)
    } catch {
      // Ignore storage write errors
    }
  }, [])

  const setActivePage = useCallback((page: ActivePage) => {
    if (page === 'instances') {
      setInstancesView('list')
    }
    setActivePageState(page)
    setActiveOverlay((current) => (current === 'game-run' ? current : 'none'))
  }, [])

  const navigateToInstances = useCallback((view: InstancesView = 'list') => {
    setInstancesView(view)
    setActivePageState('instances')
    setActiveOverlay('none')
  }, [])

  const navigateToSettings = useCallback((section: SettingsSection = 'appearance') => {
    setSettingsSection(section)
    setActivePageState('settings')
    setActiveOverlay('none')
  }, [])

  const startTour = useCallback(() => {
    setActiveOverlay('none')
    setActivePageState('home')
    setTourOpen(true)
  }, [])

  const finishTour = useCallback(() => {
    setTourOpen(false)
    try {
      window.localStorage.setItem(TOUR_SEEN_STORAGE_KEY, '1')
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
        if (event.defaultPrevented || document.querySelector('[data-slot="modal-content"]')) {
          return
        }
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
      lightWallpaper,
      setLightWallpaper,
      setThemeMode,
      activePage,
      setActivePage,
      instancesView,
      setInstancesView,
      navigateToInstances,
      settingsSection,
      setSettingsSection,
      navigateToSettings,
      tourOpen,
      startTour,
      finishTour,
      activeOverlay,
      openOverlay,
      closeOverlay,
      toggleOverlay
    }),
    [
      themeMode,
      resolvedTheme,
      lightWallpaper,
      setLightWallpaper,
      setThemeMode,
      activePage,
      setActivePage,
      instancesView,
      navigateToInstances,
      settingsSection,
      navigateToSettings,
      tourOpen,
      startTour,
      finishTour,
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
