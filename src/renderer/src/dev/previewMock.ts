import type {
  AccountSummary,
  AuthProviderStatus,
  CleanupPlan,
  CleanupResult,
  DeviceCodeChallenge,
  DiagnosticReport,
  EnvironmentInfo,
  InstallPlan,
  InstanceBackupSummary,
  InstanceCopyPreview,
  IssuerSummary,
  LoginPollResult,
  ModpackPreparation,
  ProviderCapabilities,
  RepairPlan,
  ResourceProjectDetail,
  ResourceSearchResult,
  ResourceUpdateCheck,
  ResourceVersionSummary,
  RestorePreview,
  RootImportPlan,
  RootMigrationPlan,
  RootScanResult,
  ScreenshotExportResult,
  ScreenshotInfo,
  ScreenshotPreview,
  ServerEntry,
  ServerPingResult,
  StorageUsage,
  WorldBackupEntry,
  WorldBackupResult,
  WorldInfo
} from '../../../shared/dto-capabilities'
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
  TaskSnapshot,
  TaskType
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
    schemaVersion: 2,
    download: {
      strategy: 'auto',
      concurrency: 4,
      bandwidthKiB: 0,
      timeoutMs: 30_000,
      retry: 2,
      proxy: { mode: 'none' }
    },
    storage: { autoCleanup: false, retentionDays: 30 },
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
      schemaVersion: 3,
      id: '11111111-2222-4333-8444-555555555555',
      name: '仙建世界 8.1.0',
      directory: '11111111-2222-4333-8444-555555555555',
      rootId: '00000000-0000-4000-8000-000000000001',
      revision: 1,
      minecraftVersion: '26.2',
      loader: { type: 'fabric', version: '0.19.5', versionId: 'fabric-loader-0.19.5-26.2' },
      java: { mode: 'auto' },
      runtimeJavaMajor: 25,
      source: { kind: 'featured', packVersion: '8.1.0', sha256: '0'.repeat(64) },
      installedAt: '2026-12-07T10:00:00.000Z',
      installTaskId: 'task-preview-1',
      modCount: 2,
      playable: true,
      rootState: 'ready'
    },
    {
      schemaVersion: 3,
      id: '22222222-3333-4444-8555-666666666666',
      name: '复古建筑服 1.12.2',
      directory: '22222222-3333-4444-8555-666666666666',
      rootId: '00000000-0000-4000-8000-000000000001',
      revision: 1,
      minecraftVersion: '1.12.2',
      loader: { type: 'liteloader', version: '1.12.2-SNAPSHOT', versionId: '1.12.2-LiteLoader' },
      java: { mode: 'auto' },
      runtimeJavaMajor: 8,
      source: { kind: 'manual' },
      installedAt: '2026-12-06T12:00:00.000Z',
      installTaskId: 'task-preview-2',
      modCount: 4,
      playable: true,
      rootState: 'ready'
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

  const mockTask = (type: TaskType, target: TaskSnapshot['target']): TaskSnapshot => ({
    id: '00000000-0000-4000-8000-0000000000aa',
    type,
    target,
    status: 'succeeded',
    stage: 'done',
    progress: { completedBytes: 0, completedFiles: 0, percent: 100 },
    revision: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  })

  const mockWorlds: WorldInfo[] = [
    {
      id: '仙建建筑存档',
      name: '仙建建筑存档',
      sizeBytes: 268_435_456,
      lastModifiedAt: '2026-12-07T09:00:00.000Z',
      gameVersion: '26.2'
    }
  ]

  const mockWorldBackups: WorldBackupEntry[] = [
    {
      fileName: '仙建建筑存档-20261207.tar.gz',
      sizeBytes: 134_217_728,
      createdAt: '2026-12-07T09:30:00.000Z'
    }
  ]

  const mockScreenshots: ScreenshotInfo[] = [
    {
      fileName: '2026-12-07_12.00.00.png',
      sizeBytes: 2_097_152,
      takenAt: '2026-12-07T12:00:00.000Z'
    }
  ]

  let mockServers: ServerEntry[] = [
    { index: 0, name: '仙建世界主服', ip: 'play.xauatcraft.com' }
  ]

  const mockBackups: InstanceBackupSummary[] = [
    {
      id: 'xauat-810-20261207-1030.tar.gz',
      fileName: 'xauat-810-20261207-1030.tar.gz',
      sizeBytes: 536_870_912,
      createdAt: '2026-12-07T10:30:00.000Z',
      includeSaves: true,
      includeScreenshots: false
    }
  ]

  const mockRootsSummary = [
    {
      id: '00000000-0000-4000-8000-000000000001',
      name: '默认游戏目录',
      path: '/Users/preview/Library/Application Support/xauatmcl/instances (预览模拟)',
      kind: 'default' as const,
      state: 'ready' as const,
      instanceCount: mockInstances.length,
      createdAt: '2026-12-01T00:00:00.000Z'
    }
  ]

  const mockProviders: ProviderCapabilities[] = [
    {
      provider: 'modrinth',
      label: 'Modrinth',
      available: true,
      kinds: ['mod', 'resourcepack', 'shaderpack', 'modpack'],
      search: true,
      filters: { gameVersions: true, loaders: true, categories: true }
    },
    {
      provider: 'curseforge',
      label: 'CurseForge',
      available: false,
      reason: {
        code: 'NOT_CONFIGURED',
        message: '预览模拟环境未配置 CurseForge API Key。',
        stage: 'download',
        retryable: false,
        nextActions: ['configure']
      },
      kinds: ['mod', 'resourcepack', 'shaderpack', 'modpack'],
      search: true,
      filters: { gameVersions: true, loaders: true, categories: true }
    }
  ]

  const mockProjects = [
    {
      provider: 'modrinth' as const,
      projectId: 'fabric-api',
      slug: 'fabric-api',
      name: 'Fabric API',
      description: 'Fabric 生态基础 API（预览模拟数据）。',
      author: 'FabricMC',
      downloads: 123456,
      categories: ['library'],
      kind: 'mod' as const,
      updatedAt: '2026-12-01T00:00:00.000Z'
    }
  ]

  const mockVersions: ResourceVersionSummary[] = [
    {
      provider: 'modrinth',
      projectId: 'fabric-api',
      versionId: 'fabric-api-0.136.1',
      name: 'Fabric API 0.136.1',
      versionNumber: '0.136.1+26.2',
      gameVersions: ['26.2'],
      loaders: ['fabric'],
      dependencies: [],
      files: [
        {
          fileId: 'fabric-api-0.136.1+26.2.jar',
          fileName: 'fabric-api-0.136.1+26.2.jar',
          sizeBytes: 2_000_000,
          hashes: { sha1: '0'.repeat(40) },
          url: 'https://example.invalid/fabric-api.jar',
          restricted: false
        }
      ]
    }
  ]

  const mockIssuers: IssuerSummary[] = [
    {
      id: '00000000-0000-4000-8000-0000000000b1',
      name: '仙建皮肤站',
      url: 'https://skin.xauatcraft.com/api/yggdrasil',
      builtin: true,
      accountCount: 1
    }
  ]

  let mockUnifiedAccounts: AccountSummary[] = [
    {
      key: '33333333-4444-4555-8666-777777777777',
      providerId: 'yggdrasil',
      issuerId: '00000000-0000-4000-8000-0000000000b1',
      displayName: 'XianjianBuilder',
      profiles: [{ id: '0123456789abcdef0123456789abcdef', name: 'XianjianBuilder' }],
      selectedProfileId: '0123456789abcdef0123456789abcdef',
      valid: true,
      storage: 'memory',
      active: true
    }
  ]

  const mockDiagnosticReport = (instanceId?: string): DiagnosticReport => ({
    ...(instanceId ? { instanceId } : {}),
    analyzedAt: new Date().toISOString(),
    findings: [],
    logSource: 'none',
    truncated: false,
    unknown: false,
    readBytes: 0,
    readLines: 0
  })

  const mockStorageUsage: StorageUsage = {
    categories: [
      { id: 'instances', label: '实例', bytes: 12_000_000_000, reclaimableBytes: 0 },
      { id: 'backups', label: '备份', bytes: 2_000_000_000, reclaimableBytes: 2_000_000_000 },
      { id: 'downloads', label: '下载缓存', bytes: 800_000_000, reclaimableBytes: 800_000_000 },
      { id: 'java', label: 'Java 运行时', bytes: 400_000_000, reclaimableBytes: 0 },
      { id: 'logs', label: '日志', bytes: 50_000_000, reclaimableBytes: 50_000_000 },
      { id: 'temp', label: '临时文件', bytes: 10_000_000, reclaimableBytes: 10_000_000 }
    ],
    totalBytes: 15_260_000_000,
    reclaimableBytes: 2_860_000_000,
    scannedAt: new Date().toISOString(),
    truncated: false
  }

  const mockEnvInfo: EnvironmentInfo = {
    integrations: { curseforge: 'missing', microsoft: 'missing' },
    envSource: 'none'
  }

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
          ...(patch.download
            ? {
                download: {
                  ...mockSettings.download,
                  ...patch.download,
                  proxy: { ...mockSettings.download.proxy, ...(patch.download.proxy ?? {}) }
                }
              }
            : {}),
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
    roots: {
      list: () => ok(mockRootsSummary),
      chooseAndRegister: () => ok(null),
      scanImport: (rootId): Promise<IpcResult<RootScanResult>> =>
        ok({ rootId, entries: [], truncated: false }),
      planImport: (rootId, relativePaths): Promise<IpcResult<RootImportPlan>> =>
        ok({
          planId: '00000000-0000-4000-8000-0000000000c1',
          rootId,
          entries: relativePaths.map((relativePath) => ({
            relativePath,
            name: relativePath,
            supported: true,
            fileCount: 1,
            sizeBytes: 1024,
            skipped: []
          })),
          totalBytes: relativePaths.length * 1024,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString()
        }),
      commitImport: () => ok(mockTask('instance-import', { instanceName: '导入实例（模拟）' })),
      planMigration: (rootId): Promise<IpcResult<RootMigrationPlan | null>> =>
        ok({
          planId: '00000000-0000-4000-8000-0000000000c2',
          rootId,
          targetPath: '/Volumes/PreviewSSD/xauatmcl (预览模拟)',
          requiredBytes: 15_000_000_000,
          availableBytes: 500_000_000_000,
          sufficient: true,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString()
        }),
      migrate: () => ok(mockTask('instance-migrate', { instanceName: '迁移存储位置' }))
    },
    instanceOperations: {
      rename: (instanceId, name) => {
        const instance = mockInstances.find((item) => item.id === instanceId)
        if (instance) instance.name = name
        return ok(instance ?? mockInstances[0])
      },
      updatePreferences: (instanceId, patch) => {
        const instance = mockInstances.find((item) => item.id === instanceId) ?? mockInstances[0]
        instance.preferences = {
          ...instance.preferences,
          ...(patch.memory !== undefined
            ? { memory: patch.memory ?? undefined }
            : {}),
          ...(patch.window !== undefined ? { window: patch.window ?? undefined } : {}),
          ...(patch.accountRef !== undefined
            ? { accountRef: patch.accountRef ?? undefined }
            : {})
        }
        return ok(instance)
      },
      copyPreview: (instanceId, input): Promise<IpcResult<InstanceCopyPreview>> =>
        ok({
          sourceId: instanceId,
          name: input.name ?? '实例副本',
          fileCount: 128,
          totalBytes: 8_000_000_000,
          includesSaves: input.includeSaves,
          includesScreenshots: input.includeScreenshots,
          excluded: []
        }),
      copy: (_instanceId, input) =>
        ok(mockTask('instance-copy', { instanceName: input.name ?? '实例副本' })),
      backup: () => ok(mockTask('instance-backup', { instanceName: mockInstances[0].name })),
      listBackups: () => ok(mockBackups),
      restorePreview: (_instanceId, backupId): Promise<IpcResult<RestorePreview>> =>
        ok({
          backupId,
          name: '仙建世界 8.1.0',
          minecraftVersion: '26.2',
          loaderType: 'fabric',
          loaderVersion: '0.19.5',
          fileCount: 128,
          totalBytes: 8_000_000_000,
          includeSaves: true,
          includeScreenshots: false
        }),
      restore: (_instanceId, _backupId, name) =>
        ok(mockTask('instance-restore', { instanceName: name ?? '恢复的实例' }))
    },
    instanceContent: {
      listWorlds: () => ok(mockWorlds),
      backupWorld: (): Promise<IpcResult<WorldBackupResult>> =>
        ok({
          fileName: '仙建建筑存档-20261207.tar.gz',
          sizeBytes: 134_217_728,
          sha256: '0'.repeat(64)
        }),
      listWorldBackups: () => ok(mockWorldBackups),
      restoreWorld: () => ok(undefined),
      deleteWorld: (_instanceId, worldId, createBackup) =>
        ok({
          worldId,
          ...(createBackup ? { backupFileName: '删除前自动备份-20261207.tar.gz' } : {})
        }),
      listScreenshots: () => ok(mockScreenshots),
      readScreenshot: (_instanceId, fileName): Promise<IpcResult<ScreenshotPreview>> =>
        ok({
          fileName,
          dataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
          sizeBytes: 68,
          width: 1,
          height: 1
        }),
      exportScreenshots: (_instanceId, fileNames): Promise<IpcResult<ScreenshotExportResult | null>> =>
        ok({ exported: fileNames, targetDirectory: '/tmp/xauatmcl-screenshots (预览模拟)' }),
      listServers: () => ok(mockServers),
      addServer: (_instanceId, input) => {
        mockServers = [...mockServers, { index: mockServers.length, name: input.name, ip: input.ip }]
        return ok(mockServers)
      },
      updateServer: (_instanceId, index, input) => {
        mockServers = mockServers.map((item) =>
          item.index === index ? { ...item, name: input.name, ip: input.ip } : item
        )
        return ok(mockServers)
      },
      removeServer: (_instanceId, index) => {
        mockServers = mockServers
          .filter((item) => item.index !== index)
          .map((item, order) => ({ ...item, index: order }))
        return ok(mockServers)
      },
      pingServer: (_instanceId, index): Promise<IpcResult<ServerPingResult>> =>
        ok({
          index,
          ip: mockServers[index]?.ip ?? 'unknown',
          state: 'unknown',
          error: {
            code: 'NOT_CONFIGURED',
            message: '预览模拟环境不发起真实服务器探测。',
            stage: 'general',
            retryable: false,
            nextActions: ['retry']
          }
        })
    },
    resources: {
      capabilities: () => ok(mockProviders),
      search: (query): Promise<IpcResult<ResourceSearchResult>> =>
        ok({
          provider: query.provider,
          kind: query.kind,
          total: mockProjects.length,
          offset: query.offset,
          limit: query.limit,
          items: mockProjects,
          fetchedAt: new Date().toISOString(),
          fromCache: false,
          offline: false
        }),
      getProject: (_provider, projectId, kind): Promise<IpcResult<ResourceProjectDetail>> =>
        ok({
          ...mockProjects[0],
          projectId,
          kind,
          body: '预览模拟的项目介绍。',
          versions: mockVersions
        }),
      listVersions: () => ok(mockVersions),
      planInstall: (request): Promise<IpcResult<InstallPlan>> =>
        ok({
          planId: '00000000-0000-4000-8000-0000000000d1',
          instanceId: request.instanceId,
          instanceRevision: 1,
          provider: request.provider,
          kind: request.kind,
          projectId: request.projectId,
          versionId: request.versionId,
          projectName: 'Fabric API',
          versionName: 'Fabric API 0.136.1',
          files: [
            {
              relativePath: 'mods',
              fileName: 'fabric-api-0.136.1+26.2.jar',
              expected: { size: 2_000_000, sha1: '0'.repeat(40) },
              restricted: false
            }
          ],
          totalBytes: 2_000_000,
          warnings: [],
          blocked: false,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString()
        }),
      commitInstall: () => ok(mockTask('resource-install', { instanceName: '安装资源（模拟）' })),
      checkUpdates: (instanceId): Promise<IpcResult<ResourceUpdateCheck>> =>
        ok({ instanceId, checkedAt: new Date().toISOString(), entries: [], skipped: 0 }),
      installModpack: () => ok(mockTask('modpack-import', { instanceName: '导入整合包（模拟）' })),
      prepareModpack: (input): Promise<IpcResult<ModpackPreparation>> =>
        ok({
          preparationId: '00000000-0000-4000-8000-0000000000d2',
          provider: input.provider,
          projectId: input.projectId,
          versionId: input.versionId,
          mode: 'modrinth-mrpack',
          name: '预览整合包',
          minecraftVersion: '26.2',
          loader: { type: 'fabric', version: '0.19.5' },
          files: 1,
          totalBytes: 2_000_000,
          missing: [],
          supplied: [],
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString()
        }),
      provideModpackFiles: () => ok(null)
    },
    accounts: {
      listProviders: (): Promise<IpcResult<AuthProviderStatus[]>> =>
        ok([
          { id: 'yggdrasil', label: '社区 / Yggdrasil 认证', available: true },
          {
            id: 'microsoft',
            label: 'Microsoft 账户',
            available: false,
            reason: {
              code: 'NOT_CONFIGURED',
              message: '预览模拟环境未配置 Microsoft Client ID。',
              stage: 'auth',
              retryable: false,
              nextActions: ['configure']
            }
          }
        ]),
      listIssuers: () => ok(mockIssuers),
      addIssuer: (url): Promise<IpcResult<IssuerSummary>> =>
        ok({
          id: '00000000-0000-4000-8000-0000000000b2',
          name: '自定义认证服务器',
          url,
          builtin: false,
          accountCount: 0
        }),
      removeIssuer: () => ok(mockIssuers),
      list: () => ok(mockUnifiedAccounts),
      select: (accountKey) => {
        mockUnifiedAccounts = mockUnifiedAccounts.map((account) => ({
          ...account,
          active: account.key === accountKey
        }))
        return ok(mockUnifiedAccounts)
      },
      remove: (accountKey) => {
        mockUnifiedAccounts = mockUnifiedAccounts
          .filter((account) => account.key !== accountKey)
          .map((account, order) => ({ ...account, active: account.active || order === 0 }))
        return ok(mockUnifiedAccounts)
      },
      beginDeviceLogin: (): Promise<IpcResult<DeviceCodeChallenge>> =>
        ok({
          operationId: '00000000-0000-4000-8000-0000000000e1',
          userCode: 'ABCD-EFGH',
          verificationUri: 'https://microsoft.com/devicelogin',
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          intervalMs: 5000,
          message: '请在浏览器中输入 ABCD-EFGH 完成登录。'
        }),
      pollDeviceLogin: (): Promise<IpcResult<LoginPollResult>> => ok({ status: 'pending' }),
      cancelLogin: () => ok(undefined)
    },
    diagnostics: {
      export: () => ok({ path: '/tmp/preview-diagnostics.txt' }),
      analyze: (instanceId) => ok(mockDiagnosticReport(instanceId)),
      planRepair: (instanceId): Promise<IpcResult<RepairPlan>> =>
        ok({
          planId: '00000000-0000-4000-8000-0000000000f1',
          instanceId,
          revision: 1,
          actions: [],
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString()
        }),
      applyRepair: () => ok(mockTask('diagnostics-repair', { instanceName: '修复实例文件' }))
    },
    storage: {
      usage: () => ok(mockStorageUsage),
      planCleanup: (): Promise<IpcResult<CleanupPlan>> =>
        ok({
          planId: '00000000-0000-4000-8000-0000000000f2',
          candidates: [],
          totalBytes: 0,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 600_000).toISOString()
        }),
      cleanup: (): Promise<IpcResult<CleanupResult>> =>
        ok({ removed: 0, skipped: 0, bytes: 0 })
    },
    network: {
      setProxy: (input) => {
        mockSettings = {
          ...mockSettings,
          download: {
            ...mockSettings.download,
            proxy:
              input.mode === 'none'
                ? { mode: 'none' }
                : {
                    mode: 'http',
                    host: input.host,
                    port: input.port
                  }
          }
        }
        return ok(mockSettings)
      }
    },
    environment: {
      getStatus: () => ok(mockEnvInfo)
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
