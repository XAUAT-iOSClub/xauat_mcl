import type {
  AppInfo,
  AuthlibInjectorStatus,
  InstalledModInfo,
  InstanceSummary,
  OnboardingStatus,
  ResourcePackInfo,
  SessionSummary,
  Settings,
  ShaderPackInfo,
  TaskSnapshot
} from '../../../shared/dto'
import type { IpcResult, LauncherApi } from '../../../shared/ipc'

function ok<T>(value: T): Promise<IpcResult<T>> {
  return Promise.resolve({ ok: true, value })
}

/**
 * DEV-only browser preview mock. Only installed when `import.meta.env.DEV` is true
 * and Electron preload did not expose `window.api`. Never used in production builds
 * and never substitutes for real Electron IPC verification.
 */
export function installDevPreviewMockIfNeeded(): boolean {
  if (!import.meta.env.DEV) return false
  if (typeof window === 'undefined' || window.api !== undefined) return false

  const mockAppInfo: AppInfo = {
    name: 'Xianjian Client',
    version: '1.0.0',
    appId: 'com.xauatmc.launcher',
    platform: 'darwin',
    arch: 'arm64',
    electron: '44.7.2',
    node: '24.14.1',
    packaged: false,
    dataRoot: '~/Library/Application Support/xauatmcl (预览模拟)'
  }

  let mockSettings: Settings = {
    schemaVersion: 1,
    download: { strategy: 'auto' },
    java: { mode: 'auto' },
    memory: { minMb: 1024, maxMb: 4096 },
    lastInstanceId: '11111111-2222-4333-8444-555555555555',
    manualSteps: { registrationConfirmed: true }
  }

  let mockSession: SessionSummary = {
    accountId: 'preview-user',
    accountName: 'preview@xauatcraft.com',
    profiles: [
      { id: '0123456789abcdef0123456789abcdef', name: 'XianjianBuilder' },
      { id: 'fedcba9876543210fedcba9876543210', name: 'ArchitectAlt' }
    ],
    selectedProfileId: '0123456789abcdef0123456789abcdef',
    valid: true,
    persistence: 'memory'
  }

  let mockSavedSessions: SessionSummary[] = [
    {
      accountId: 'preview-user-2',
      accountName: 'AlexTheBuilder',
      profiles: [{ id: '11112222333344445555666677778888', name: 'AlexTheBuilder' }],
      selectedProfileId: '11112222333344445555666677778888',
      valid: true,
      persistence: 'memory'
    }
  ]

  const mockAccountKey = (item: SessionSummary): string => item.profiles[0]?.id ?? 'token-00000000'

  const withSavedAccounts = (): SessionSummary => ({
    ...mockSession,
    ...(mockSavedSessions.length > 0
      ? {
          savedAccounts: mockSavedSessions.map((item) => ({
            key: mockAccountKey(item),
            name: item.accountName ?? item.profiles[0]?.name ?? '未命名账号',
            profileCount: item.profiles.length
          }))
        }
      : {})
  })

  const mockInstances: InstanceSummary[] = [
    {
      schemaVersion: 2,
      id: '11111111-2222-4333-8444-555555555555',
      name: '仙建世界 8.1.0',
      directory: '11111111-2222-4333-8444-555555555555',
      minecraftVersion: '26.2',
      loader: { type: 'fabric', version: '0.19.5', versionId: 'fabric-loader-0.19.5-26.2' },
      java: { mode: 'auto' },
      runtimeJavaMajor: 25,
      source: { kind: 'featured', packVersion: '8.1.0', sha256: '0'.repeat(64) },
      installedAt: '2026-12-07T10:00:00.000Z',
      installTaskId: 'task-preview-1',
      modCount: 2,
      playable: true
    },
    {
      schemaVersion: 2,
      id: '22222222-3333-4444-8555-666666666666',
      name: '复古建筑服 1.12.2',
      directory: '22222222-3333-4444-8555-666666666666',
      minecraftVersion: '1.12.2',
      loader: { type: 'liteloader', version: '1.12.2-SNAPSHOT', versionId: '1.12.2-LiteLoader' },
      java: { mode: 'auto' },
      runtimeJavaMajor: 8,
      source: { kind: 'manual' },
      installedAt: '2026-12-06T12:00:00.000Z',
      installTaskId: 'task-preview-2',
      modCount: 4,
      playable: true
    }
  ]

  const mockMods: InstalledModInfo[] = [
    {
      fileName: 'fabric-api-0.136.1+26.2.jar',
      enabled: true,
      name: 'Fabric API',
      modId: 'fabric-api',
      version: '0.136.1+26.2',
      description: 'Fabric 生态基础 API（预览模拟数据）。',
      loaderKind: 'fabric'
    },
    {
      fileName: 'create-6.0.4.jar',
      enabled: true,
      name: 'Create',
      modId: 'create',
      version: '6.0.4',
      description: '机械动力：旋转、齿轮与自动化（预览模拟数据）。',
      loaderKind: 'fabric'
    },
    {
      fileName: 'worldedit-7.3.0.jar.disabled',
      enabled: false,
      name: 'WorldEdit',
      modId: 'worldedit',
      version: '7.3.0',
      description: '建筑编辑工具（预览模拟数据）。',
      loaderKind: 'fabric'
    }
  ]

  const mockResourcePacks: ResourcePackInfo[] = [
    {
      fileName: 'xauat-build-2.1.zip',
      name: '仙建建筑材质 2.1',
      description: '社团建筑服专用材质包（预览模拟数据）。',
      packFormat: 63
    }
  ]

  const mockShaderPacks: ShaderPackInfo[] = [
    { fileName: 'MakeUp-UltraFast-9.3.zip', name: 'MakeUp-UltraFast-9.3' }
  ]

  const mockOnboarding = (): OnboardingStatus => ({
    steps: [
      { id: 'java', label: '准备兼容 Java 环境', status: 'complete' },
      {
        id: 'registration',
        label: '在社团皮肤站注册账号',
        status: mockSettings.manualSteps.registrationConfirmed ? 'complete' : 'manual-confirm',
        action: 'open-skin-site'
      },
      {
        id: 'login',
        label: '登录仙建世界账号',
        status: mockSession.valid ? 'complete' : 'pending',
        action: 'login'
      },
      { id: 'instance', label: '安装仙建世界整合包', status: 'complete' }
    ],
    completed:
      2 + (mockSettings.manualSteps.registrationConfirmed ? 1 : 0) + (mockSession.valid ? 1 : 0),
    total: 4
  })

  const mockInjector: AuthlibInjectorStatus = {
    state: 'ready',
    configuredVersion: '1.2.8',
    installedVersion: '1.2.8',
    source: 'cache'
  }

  const mockTasks: TaskSnapshot[] = []

  const api: LauncherApi = {
    app: {
      getInfo: () => ok(mockAppInfo),
      openLink: () => ok(undefined)
    },
    settings: {
      get: () => ok(mockSettings),
      update: (patch) => {
        mockSettings = {
          ...mockSettings,
          ...(patch.download ? { download: { ...mockSettings.download, ...patch.download } } : {}),
          ...(patch.java ? { java: { ...mockSettings.java, ...patch.java } } : {}),
          ...(patch.memory ? { memory: { ...mockSettings.memory, ...patch.memory } } : {}),
          ...(patch.lastInstanceId !== undefined
            ? { lastInstanceId: patch.lastInstanceId ?? undefined }
            : {}),
          ...(patch.manualSteps
            ? { manualSteps: { ...mockSettings.manualSteps, ...patch.manualSteps } }
            : {})
        }
        return ok(mockSettings)
      }
    },
    java: {
      scan: () =>
        ok({
          candidates: [
            {
              path: '/Library/Java/JavaVirtualMachines/temurin-25.jdk/Contents/Home/bin/java',
              version: '25.0.1',
              major: 25,
              arch: 'arm64',
              source: 'managed',
              managedRuntimeId: 'temurin-25-arm64',
              compatible: true
            }
          ],
          requiredMajor: 25,
          systemArch: 'arm64'
        }),
      select: (selection) => {
        mockSettings = { ...mockSettings, java: selection }
        return ok(mockSettings)
      },
      install: () =>
        ok({
          id: '00000000-0000-4000-8000-000000000001',
          type: 'java-install',
          target: { instanceName: '受管 Java 25', runtimeId: 'temurin-25-arm64' },
          status: 'succeeded',
          stage: 'done',
          progress: {
            completedBytes: 100,
            totalBytes: 100,
            completedFiles: 1,
            totalFiles: 1,
            percent: 100
          },
          revision: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        })
    },
    auth: {
      getSession: () => ok(withSavedAccounts()),
      getProfileTextures: (profileId) =>
        ok({
          profileId,
          model: 'classic',
          fetchedAt: new Date().toISOString(),
          fromCache: true
        }),
      login: ({ username }) => {
        if (mockSession.valid && mockSession.accountName) {
          mockSavedSessions = [mockSession, ...mockSavedSessions]
        }
        mockSession = {
          accountId: 'preview-user',
          accountName: username,
          profiles: [{ id: '0123456789abcdef0123456789abcdef', name: 'XianjianBuilder' }],
          selectedProfileId: '0123456789abcdef0123456789abcdef',
          valid: true,
          persistence: 'memory'
        }
        return ok(withSavedAccounts())
      },
      selectProfile: (profileId) => {
        mockSession = { ...mockSession, selectedProfileId: profileId }
        return ok(withSavedAccounts())
      },
      restore: () => ok(withSavedAccounts()),
      logout: () => {
        const next = mockSavedSessions[0]
        mockSavedSessions = mockSavedSessions.slice(1)
        mockSession = next ?? { profiles: [], valid: false, persistence: 'none' }
        return ok(withSavedAccounts())
      },
      switchAccount: (accountKey) => {
        const target = mockSavedSessions.find((item) => mockAccountKey(item) === accountKey)
        if (target) {
          mockSavedSessions = [
            mockSession,
            ...mockSavedSessions.filter((item) => mockAccountKey(item) !== accountKey)
          ]
          mockSession = target
        }
        return ok(withSavedAccounts())
      },
      removeAccount: (accountKey) => {
        mockSavedSessions = mockSavedSessions.filter((item) => mockAccountKey(item) !== accountKey)
        return ok(withSavedAccounts())
      }
    },
    authlibInjector: {
      getStatus: () => ok(mockInjector),
      checkMetadata: () => ok(mockInjector),
      repair: () => ok(mockInjector)
    },
    instances: {
      list: () => ok(mockInstances),
      delete: () => ok(undefined),
      get: (id) => ok(mockInstances.find((item) => item.id === id) ?? mockInstances[0]),
      catalogGames: () =>
        ok([
          { id: '26.2', type: 'release' },
          { id: '1.21.5', type: 'release' },
          { id: '1.20.1', type: 'release' },
          { id: '25w14a', type: 'snapshot' }
        ]),
      catalogLoaders: (minecraftVersion, loader) =>
        ok({
          game: { id: minecraftVersion, type: 'release' },
          loader,
          versions: [
            { version: '0.19.5', stable: true },
            { version: '0.19.4', stable: true }
          ]
        }),
      create: () =>
        ok({
          id: '00000000-0000-4000-8000-000000000002',
          type: 'create-instance',
          target: { instanceName: '新建实例（模拟）' },
          status: 'succeeded',
          stage: 'done',
          progress: { completedBytes: 0, completedFiles: 0, percent: 100 },
          revision: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }),
      importLocal: () => ok(null),
      listMods: () => ok(mockMods),
      setModEnabled: (instanceId, fileName, enabled) => {
        const target = mockMods.find((item) => item.fileName === fileName)
        if (target) {
          target.enabled = enabled
          target.fileName = enabled
            ? target.fileName.replace(/\.disabled$/i, '')
            : `${target.fileName}.disabled`
        }
        const instance = mockInstances.find((item) => item.id === instanceId) ?? mockInstances[0]
        instance.modCount = mockMods.filter((item) => item.enabled).length
        return ok(instance)
      },
      deleteMod: (instanceId, fileName) => {
        const index = mockMods.findIndex((item) => item.fileName === fileName)
        if (index >= 0) mockMods.splice(index, 1)
        const instance = mockInstances.find((item) => item.id === instanceId) ?? mockInstances[0]
        instance.modCount = mockMods.filter((item) => item.enabled).length
        return ok(instance)
      },
      importMods: () => {
        if (!mockMods.some((item) => item.fileName === 'jei-preview.jar')) {
          mockMods.push({
            fileName: 'jei-preview.jar',
            enabled: true,
            name: 'JEI 物品管理器',
            modId: 'jei',
            version: '预览',
            description: '预览模拟导入的模组文件。',
            loaderKind: 'fabric'
          })
        }
        const instance = mockInstances[0]
        instance.modCount = mockMods.filter((item) => item.enabled).length
        return ok({ imported: ['jei-preview.jar'], skipped: [] })
      },
      listResourcePacks: () => ok(mockResourcePacks),
      importResourcePacks: () => {
        const fileName = 'xauat-ui-preview.zip'
        if (!mockResourcePacks.some((item) => item.fileName === fileName)) {
          mockResourcePacks.push({
            fileName,
            name: '仙建界面材质（预览）',
            description: '预览模拟导入的材质包。',
            packFormat: 63
          })
        }
        return ok({ imported: [fileName], skipped: [] })
      },
      deleteResourcePack: (_instanceId, fileName) => {
        const index = mockResourcePacks.findIndex((item) => item.fileName === fileName)
        if (index >= 0) mockResourcePacks.splice(index, 1)
        return ok(undefined)
      },
      listShaderPacks: () => ok(mockShaderPacks),
      importShaderPacks: () => {
        const fileName = 'BSL-v8.4.zip'
        if (!mockShaderPacks.some((item) => item.fileName === fileName)) {
          mockShaderPacks.push({ fileName, name: 'BSL-v8.4' })
        }
        return ok({ imported: [fileName], skipped: [], warnings: [] })
      },
      deleteShaderPack: (_instanceId, fileName) => {
        const index = mockShaderPacks.findIndex((item) => item.fileName === fileName)
        if (index >= 0) mockShaderPacks.splice(index, 1)
        return ok(undefined)
      },
      openContentFolder: () => ok(undefined),
      revealContentFile: () => ok(undefined),
      installFeatured: () =>
        ok({
          id: '00000000-0000-4000-8000-000000000003',
          type: 'install-featured',
          target: { instanceName: '仙建世界 8.1.0' },
          status: 'succeeded',
          stage: 'done',
          progress: { completedBytes: 0, completedFiles: 0, percent: 100 },
          revision: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }),
      launch: (instanceId) =>
        ok({
          runId: 'run-preview-1',
          instanceId,
          state: 'running',
          startedAt: new Date().toISOString(),
          lastOutput: ['[Preview Mock] 模拟启动日志（非真实游戏进程）']
        }),
      scanJava: () =>
        ok({
          candidates: [
            {
              path: '/Library/Java/JavaVirtualMachines/temurin-25.jdk/Contents/Home/bin/java',
              version: '25.0.1',
              major: 25,
              arch: 'arm64',
              source: 'managed',
              managedRuntimeId: 'temurin-25-arm64',
              compatible: true
            }
          ],
          requiredMajor: 25,
          systemArch: 'arm64'
        }),
      selectJava: (instanceId) =>
        ok(mockInstances.find((item) => item.id === instanceId) ?? mockInstances[0]),
      installJava: () =>
        ok({
          id: '00000000-0000-4000-8000-000000000004',
          type: 'java-install',
          target: { instanceName: '实例 Java' },
          status: 'succeeded',
          stage: 'done',
          progress: { completedBytes: 0, completedFiles: 0, percent: 100 },
          revision: 1,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        })
    },
    tasks: {
      list: () => ok(mockTasks),
      get: () => ok(mockTasks[0]),
      cancel: () => ok(mockTasks[0]),
      retry: () => ok(mockTasks[0]),
      remove: (taskId) => {
        const index = mockTasks.findIndex((item) => item.id === taskId)
        if (index >= 0) mockTasks.splice(index, 1)
        return ok(undefined)
      },
      subscribe: () => () => undefined
    },
    game: {
      getRun: () => ok(null),
      subscribe: () => () => undefined
    },
    onboarding: {
      getStatus: () => ok(mockOnboarding()),
      confirmManualStep: () => {
        mockSettings = { ...mockSettings, manualSteps: { registrationConfirmed: true } }
        return ok(mockOnboarding())
      }
    },
    diagnostics: {
      export: () => ok({ path: '/tmp/preview-diagnostics.txt' })
    },
    updates: {
      check: () => ok({ status: 'disabled', currentVersion: '1.0.0', reason: '预览模拟环境' }),
      download: () => ok({ version: '1.0.0', path: '/tmp/preview-update.dmg' }),
      openDownload: () => ok(undefined)
    }
  }

  Object.defineProperty(window, 'api', {
    configurable: true,
    value: api
  })
  return true
}
