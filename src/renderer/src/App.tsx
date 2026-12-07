import { AppShell } from './components/layout/AppShell'
import { LauncherDataProvider, useLauncherData } from './contexts/LauncherDataContext'
import { UiPreferencesProvider, useUiPreferences } from './contexts/UiPreferencesContext'
import { useProfileTextures } from './features/useProfileTextures'
import { CreateInstancePage } from './pages/CreateInstancePage'
import { HomePage } from './pages/HomePage'
import { InstancesPage } from './pages/InstancesPage'
import { SettingsPage } from './pages/SettingsPage'

function LauncherWorkspace(): React.JSX.Element {
  const { activePage, instancesView } = useUiPreferences()
  const { session } = useLauncherData()
  const { textures, avatarDataUrl, loading } = useProfileTextures(session.value)

  return (
    <AppShell avatarDataUrl={avatarDataUrl}>
      {activePage === 'home' ? (
        <HomePage
          skinDataUrl={textures?.skinDataUrl}
          capeDataUrl={textures?.capeDataUrl}
          skinModel={textures?.model ?? 'classic'}
          loadingTextures={loading}
        />
      ) : null}
      {activePage === 'instances' ? (
        instancesView === 'create' ? (
          <CreateInstancePage />
        ) : (
          <InstancesPage />
        )
      ) : null}
      {activePage === 'settings' ? <SettingsPage /> : null}
    </AppShell>
  )
}

export interface AppProps {
  isPreviewMock?: boolean
}

function App({ isPreviewMock = false }: AppProps): React.JSX.Element {
  return (
    <UiPreferencesProvider>
      <LauncherDataProvider isPreviewMock={isPreviewMock}>
        <LauncherWorkspace />
      </LauncherDataProvider>
    </UiPreferencesProvider>
  )
}

export default App
