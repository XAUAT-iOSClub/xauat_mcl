// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../../src/renderer/src/App'
import { CloudModpacksSection } from '../../src/renderer/src/components/CloudModpacksSection'
import type {
  InstalledModInfo,
  InstanceSummary,
  ResourcePackInfo,
  SessionSummary,
  Settings,
  ShaderPackInfo,
  TaskSnapshot
} from '../../src/shared/dto'
import { businessError } from '../../src/shared/errors'

function ok<T>(value: T): Promise<{ ok: true; value: T }> {
  return Promise.resolve({ ok: true, value })
}

const INSTANCE: InstanceSummary = {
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
  installTaskId: 'task-1',
  modCount: 21,
  playable: true,
  rootState: 'ready'
}

const MODS: InstalledModInfo[] = [
  {
    fileName: 'fabric-api.jar',
    enabled: true,
    name: 'Fabric API',
    modId: 'fabric-api',
    version: '0.136.1',
    loaderKind: 'fabric'
  }
]

const RESOURCE_PACKS: ResourcePackInfo[] = [
  {
    fileName: 'xauat-build.zip',
    name: '仙建建筑材质',
    packFormat: 63
  }
]

const SHADER_PACKS: ShaderPackInfo[] = [
  { fileName: 'MakeUp-UltraFast-9.3.zip', name: 'MakeUp-UltraFast-9.3' }
]

const WORLD = {
  id: 'world-1',
  name: '主世界',
  sizeBytes: 12_000_000,
  lastModifiedAt: '2026-12-07T09:00:00.000Z',
  gameVersion: '26.2'
}

const WORLD_BACKUP = {
  fileName: '主世界-20261207.tar.gz',
  sizeBytes: 8_000_000,
  createdAt: '2026-12-07T09:30:00.000Z'
}

const SCREENSHOT = {
  fileName: '2026-12-07_10.00.00.png',
  sizeBytes: 2048,
  takenAt: '2026-12-07T10:00:00.000Z'
}

const SERVER = { index: 0, name: '仙建生存服', ip: 'play.xauat.example:25565' }

const SERVER_PING = {
  index: 0,
  ip: SERVER.ip,
  state: 'online',
  playersOnline: 5,
  playersMax: 20,
  latencyMs: 42
}

const STORAGE_USAGE = {
  categories: [
    { id: 'instances', label: '实例', bytes: 1_000_000, reclaimableBytes: 0 },
    { id: 'downloads', label: '下载缓存', bytes: 500_000, reclaimableBytes: 500_000 }
  ],
  totalBytes: 1_500_000,
  reclaimableBytes: 500_000,
  scannedAt: '2026-12-07T10:00:00.000Z',
  truncated: false
}

const ROOTS = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    name: '默认游戏目录',
    path: '/tmp/xauat-instances',
    kind: 'default',
    state: 'ready',
    instanceCount: 1,
    createdAt: '2026-12-01T00:00:00.000Z'
  }
]

const CLEANUP_PLAN = {
  planId: '00000000-0000-4000-8000-0000000000f2',
  candidates: [
    {
      id: 'candidate-1',
      category: 'downloads',
      relativePath: 'downloads/old.zip',
      sizeBytes: 500_000,
      reason: '超过保留期'
    }
  ],
  totalBytes: 500_000,
  createdAt: '2026-12-07T10:00:00.000Z',
  expiresAt: '2026-12-07T10:10:00.000Z'
}

const PROVIDER_STATUSES = [
  { id: 'microsoft', label: 'Microsoft 正版', available: true },
  { id: 'yggdrasil', label: 'Yggdrasil 外置登录', available: true }
]

const ISSUERS = [
  {
    id: 'issuer-1',
    name: '仙建世界皮肤站',
    url: 'https://skin.xauat.example/api/yggdrasil',
    builtin: true,
    accountCount: 1
  }
]

const ACCOUNTS = [
  {
    key: 'b'.repeat(32),
    providerId: 'yggdrasil',
    issuerId: 'issuer-1',
    displayName: 'XianjianBuilder',
    profiles: [{ id: '0123456789abcdef0123456789abcdef', name: 'XianjianBuilder' }],
    selectedProfileId: '0123456789abcdef0123456789abcdef',
    valid: true,
    storage: 'secure',
    active: true
  }
]

const CAPABILITIES = [
  {
    provider: 'modrinth',
    label: 'Modrinth',
    available: true,
    kinds: ['mod', 'resourcepack', 'shaderpack', 'modpack'],
    search: true,
    filters: { gameVersions: true, loaders: true, categories: true }
  }
]

type MockApi = Record<string, Record<string, ReturnType<typeof vi.fn>>>

function apiOf(): MockApi {
  return (window as unknown as { api: MockApi }).api
}

const SETTINGS: Settings = {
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
  lastInstanceId: INSTANCE.id,
  manualSteps: { registrationConfirmed: false }
}

const LOGGED_IN_SESSION: SessionSummary = {
  accountId: 'acc-1',
  accountName: 'builder@xauatcraft.com',
  profiles: [
    { id: '0123456789abcdef0123456789abcdef', name: 'XianjianBuilder' },
    { id: 'fedcba9876543210fedcba9876543210', name: 'AltBuilder' }
  ],
  selectedProfileId: '0123456789abcdef0123456789abcdef',
  valid: true,
  persistence: 'secure'
}

function setupMockApi(session: SessionSummary = LOGGED_IN_SESSION): {
  launch: ReturnType<typeof vi.fn>
  login: ReturnType<typeof vi.fn>
  updateSettings: ReturnType<typeof vi.fn>
} {
  const launch = vi.fn(() =>
    ok({
      runId: 'run-1',
      instanceId: INSTANCE.id,
      state: 'starting',
      startedAt: '2026-12-07T10:00:00.000Z'
    })
  )
  const login = vi.fn(() => ok(LOGGED_IN_SESSION))
  const updateSettings = vi.fn((patch: Partial<Settings>) => ok({ ...SETTINGS, ...patch }))

  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      app: {
        getInfo: vi.fn(() =>
          ok({
            name: 'Xianjian Client',
            version: '1.0.0',
            appId: 'com.xauatmc.launcher',
            platform: 'darwin',
            arch: 'arm64',
            electron: '44.7.2',
            node: '24.14.1',
            packaged: false,
            dataRoot: '/tmp/xauat-data'
          })
        ),
        openLink: vi.fn(() => ok(undefined))
      },
      settings: {
        get: vi.fn(() => ok(SETTINGS)),
        update: updateSettings
      },
      java: {
        scan: vi.fn(() => ok({ candidates: [], requiredMajor: 25, systemArch: 'arm64' })),
        select: vi.fn(() => ok(SETTINGS)),
        install: vi.fn(() => ok({ id: 'task-java' }))
      },
      auth: {
        getSession: vi.fn(() => ok(session)),
        getProfileTextures: vi.fn(() =>
          ok({
            profileId: session.selectedProfileId ?? '0123456789abcdef0123456789abcdef',
            model: 'classic',
            fetchedAt: '2026-12-07T10:00:00.000Z',
            fromCache: true
          })
        ),
        login,
        selectProfile: vi.fn(() => ok(session)),
        restore: vi.fn(() => ok(session)),
        logout: vi.fn(() => ok({ profiles: [], valid: false, persistence: 'none' }))
      },
      authlibInjector: {
        getStatus: vi.fn(() => ok({ state: 'ready', configuredVersion: '1.2.8' })),
        checkMetadata: vi.fn(() => ok({ state: 'ready', configuredVersion: '1.2.8' })),
        repair: vi.fn(() => ok({ state: 'ready', configuredVersion: '1.2.8' }))
      },
      instances: {
        list: vi.fn(() => ok([INSTANCE])),
        get: vi.fn(() => ok(INSTANCE)),
        catalogGames: vi.fn(() => ok([{ id: '26.2', type: 'release' }])),
        catalogLoaders: vi.fn(() =>
          ok({ game: { id: '26.2', type: 'release' }, loader: 'fabric', versions: [] })
        ),
        create: vi.fn(() => ok({ id: 'task-create' })),
        importLocal: vi.fn(() => ok(null)),
        listMods: vi.fn(() => ok(MODS)),
        setModEnabled: vi.fn(() => ok(INSTANCE)),
        deleteMod: vi.fn(() => ok(INSTANCE)),
        importMods: vi.fn(() => ok({ imported: [], skipped: [] })),
        listResourcePacks: vi.fn(() => ok(RESOURCE_PACKS)),
        importResourcePacks: vi.fn(() => ok({ imported: [], skipped: [] })),
        deleteResourcePack: vi.fn(() => ok(undefined)),
        listShaderPacks: vi.fn(() => ok(SHADER_PACKS)),
        importShaderPacks: vi.fn(() => ok({ imported: [], skipped: [], warnings: [] })),
        deleteShaderPack: vi.fn(() => ok(undefined)),
        openContentFolder: vi.fn(() => ok(undefined)),
        revealContentFile: vi.fn(() => ok(undefined)),
        installFeatured: vi.fn(() => ok({ id: 'task-feat' })),
        launch,
        scanJava: vi.fn(() => ok({ candidates: [], requiredMajor: 25, systemArch: 'arm64' })),
        selectJava: vi.fn(() => ok(INSTANCE)),
        installJava: vi.fn(() => ok({ id: 'task-ijava' }))
      },
      tasks: {
        list: vi.fn(() => ok([])),
        get: vi.fn(() => ok(null)),
        cancel: vi.fn(() => ok(null)),
        retry: vi.fn(() => ok(null)),
        remove: vi.fn(() => ok(undefined)),
        subscribe: vi.fn(() => () => undefined)
      },
      game: {
        getRun: vi.fn(() => ok(null)),
        subscribe: vi.fn(() => () => undefined)
      },
      onboarding: {
        getStatus: vi.fn(() =>
          ok({
            steps: [
              { id: 'java', label: '准备兼容 Java 环境', status: 'complete' },
              {
                id: 'registration',
                label: '在社团皮肤站注册账号',
                status: 'manual-confirm',
                action: 'open-skin-site'
              },
              { id: 'login', label: '登录仙建世界账号', status: 'complete' },
              { id: 'instance', label: '安装仙建世界整合包', status: 'complete' }
            ],
            completed: 3,
            total: 4
          })
        ),
        confirmManualStep: vi.fn(() => ok({ steps: [], completed: 4, total: 4 }))
      },
      diagnostics: {
        export: vi.fn(() => ok({ path: '/tmp/diag.txt' })),
        analyze: vi.fn(() =>
          ok({
            instanceId: INSTANCE.id,
            instanceRevision: 1,
            analyzedAt: '2026-12-07T10:00:00.000Z',
            findings: [],
            logSource: 'launcher',
            truncated: false,
            unknown: false,
            readBytes: 0,
            readLines: 0
          })
        ),
        planRepair: vi.fn(() =>
          ok({
            planId: '00000000-0000-4000-8000-0000000000f1',
            instanceId: INSTANCE.id,
            revision: 1,
            actions: [],
            createdAt: '2026-12-07T10:00:00.000Z',
            expiresAt: '2026-12-07T10:10:00.000Z'
          })
        ),
        applyRepair: vi.fn(() => ok({ id: 'task-repair' }))
      },
      updates: {
        check: vi.fn(() => ok({ status: 'disabled', currentVersion: '1.0.0' })),
        download: vi.fn(() => ok({ version: '1.0.0', path: '/tmp/app.dmg' })),
        openDownload: vi.fn(() => ok(undefined))
      },
      accounts: {
        listProviders: vi.fn(() => ok(PROVIDER_STATUSES)),
        listIssuers: vi.fn(() => ok(ISSUERS)),
        addIssuer: vi.fn(() => ok(ISSUERS[0])),
        removeIssuer: vi.fn(() => ok([])),
        list: vi.fn(() => ok(ACCOUNTS)),
        select: vi.fn(() => ok(ACCOUNTS)),
        remove: vi.fn(() => ok([])),
        beginDeviceLogin: vi.fn(() =>
          ok({
            operationId: '00000000-0000-4000-8000-0000000000aa',
            userCode: 'ABCD-EFGH',
            verificationUri: 'https://microsoft.com/link',
            expiresAt: '2026-12-07T10:10:00.000Z',
            intervalMs: 1000
          })
        ),
        pollDeviceLogin: vi.fn(() => ok({ status: 'pending' })),
        cancelLogin: vi.fn(() => ok(undefined))
      },
      instanceOperations: {
        rename: vi.fn(() => ok(INSTANCE)),
        updatePreferences: vi.fn(() => ok(INSTANCE)),
        copyPreview: vi.fn(),
        copy: vi.fn(),
        backup: vi.fn(),
        listBackups: vi.fn(() => ok([])),
        restorePreview: vi.fn(),
        restore: vi.fn()
      },
      instanceContent: {
        listWorlds: vi.fn(() => ok([WORLD])),
        backupWorld: vi.fn(() =>
          ok({ fileName: WORLD_BACKUP.fileName, sizeBytes: WORLD_BACKUP.sizeBytes, sha256: 'a'.repeat(64) })
        ),
        listWorldBackups: vi.fn(() => ok([WORLD_BACKUP])),
        restoreWorld: vi.fn(() => ok(undefined)),
        deleteWorld: vi.fn((_instanceId: string, worldId: string) => ok({ worldId })),
        listScreenshots: vi.fn(() => ok([SCREENSHOT])),
        readScreenshot: vi.fn(() =>
          ok({
            fileName: SCREENSHOT.fileName,
            dataUrl:
              'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            sizeBytes: SCREENSHOT.sizeBytes,
            width: 1,
            height: 1
          })
        ),
        exportScreenshots: vi.fn(() => ok(null)),
        listServers: vi.fn(() => ok([SERVER])),
        addServer: vi.fn(() => ok([SERVER])),
        updateServer: vi.fn(() => ok([SERVER])),
        removeServer: vi.fn(() => ok([])),
        pingServer: vi.fn(() => ok(SERVER_PING))
      },
      resources: {
        capabilities: vi.fn(() => ok(CAPABILITIES)),
        search: vi.fn(),
        getProject: vi.fn(),
        listVersions: vi.fn(),
        planInstall: vi.fn(),
        commitInstall: vi.fn(),
        checkUpdates: vi.fn(),
        installModpack: vi.fn(),
        prepareModpack: vi.fn(),
        provideModpackFiles: vi.fn()
      },
      roots: {
        list: vi.fn(() => ok(ROOTS)),
        chooseAndRegister: vi.fn(() => ok(null)),
        scanImport: vi.fn(() => ok({ rootId: ROOTS[0].id, entries: [], truncated: false })),
        planImport: vi.fn(),
        commitImport: vi.fn(),
        planMigration: vi.fn(() => ok(null)),
        migrate: vi.fn()
      },
      storage: {
        usage: vi.fn(() => ok(STORAGE_USAGE)),
        planCleanup: vi.fn(() => ok(CLEANUP_PLAN)),
        cleanup: vi.fn(() => ok({ removed: 1, skipped: 0, bytes: 500_000 }))
      },
      network: {
        setProxy: vi.fn(() => ok(SETTINGS))
      },
      environment: {
        getStatus: vi.fn(() => ok({ integrations: {}, envSource: 'none' }))
      }
    }
  })

  return { launch, login, updateSettings }
}

beforeEach(() => {
  window.localStorage.clear()
  window.localStorage.setItem('xauat.ui.tourSeen', '1')
})

afterEach(() => {
  cleanup()
})

describe('Launcher UI Shell & Pages', () => {
  it('navigates across Home, Instances, and Settings via Dock tabs', async () => {
    setupMockApi()
    const view = render(createElement(App))

    await waitFor(() => expect(view.getByText('XianjianBuilder')).toBeTruthy())
    expect(view.getByRole('tab', { name: '首页' }).getAttribute('aria-selected')).toBe('true')

    fireEvent.click(view.getByRole('tab', { name: '版本与整合包' }))
    await waitFor(() => expect(view.getByRole('heading', { name: '版本与整合包' })).toBeTruthy())
    expect(view.getByRole('tab', { name: '版本与整合包' }).getAttribute('aria-selected')).toBe(
      'true'
    )

    fireEvent.click(view.getByRole('tab', { name: '设置' }))
    await waitFor(() => expect(view.getByRole('heading', { name: '设置' })).toBeTruthy())
    expect(view.getByRole('tab', { name: '设置' }).getAttribute('aria-selected')).toBe('true')
  })

  it('launches active instance from right Dock orb when logged in', async () => {
    const { launch } = setupMockApi()
    const view = render(createElement(App))

    const launchButton = await waitFor(() =>
      view.getByRole('button', { name: '启动 仙建世界 8.1.0' })
    )
    fireEvent.click(launchButton)

    await waitFor(() => expect(launch).toHaveBeenCalledWith(INSTANCE.id))
  })

  it('opens account popover when clicking launch orb while logged out', async () => {
    const { launch } = setupMockApi({ profiles: [], valid: false, persistence: 'none' })
    const view = render(createElement(App))

    const launchButton = await waitFor(() =>
      view.getByRole('button', { name: '启动 仙建世界 8.1.0' })
    )
    fireEvent.click(launchButton)

    await waitFor(() => expect(view.getByRole('dialog', { name: '账号与角色管理' })).toBeTruthy())
    expect(launch).not.toHaveBeenCalled()
  })

  it('switches themes and validates memory bounds in Settings', async () => {
    const { updateSettings } = setupMockApi()
    const view = render(createElement(App))

    fireEvent.click(view.getByRole('tab', { name: '设置' }))
    await waitFor(() => expect(view.getByText('主题外观')).toBeTruthy())

    fireEvent.click(view.getByRole('radio', { name: '暖色深色' }))
    expect(document.documentElement.dataset.theme).toBe('xauat-warm-dark')

    fireEvent.click(view.getByRole('button', { name: '游戏与 Java' }))
    const minInput = (await waitFor(() => view.getByLabelText('最小内存 (MB)'))) as HTMLInputElement
    const maxInput = view.getByLabelText('最大内存 (MB)') as HTMLInputElement

    fireEvent.change(minInput, { target: { value: '8192' } })
    fireEvent.change(maxInput, { target: { value: '2048' } })

    const saveButton = view.getByRole('button', { name: '保存内存设置' }) as HTMLButtonElement
    expect(saveButton.disabled).toBe(true)
    expect(updateSettings).not.toHaveBeenCalled()

    fireEvent.change(minInput, { target: { value: '2048' } })
    fireEvent.change(maxInput, { target: { value: '4096' } })
    expect(saveButton.disabled).toBe(false)
    fireEvent.click(saveButton)

    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith({ memory: { minMb: 2048, maxMb: 4096 } })
    )
  })

  it('shows the guided tour on first launch, walks through steps and can be skipped', async () => {
    setupMockApi()
    window.localStorage.removeItem('xauat.ui.tourSeen')
    const view = render(createElement(App))

    await waitFor(() => expect(view.getByRole('dialog', { name: '新手引导' })).toBeTruthy())
    expect(view.getByText('欢迎来到仙建世界')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: '开始引导' }))
    expect(view.getByText('登录你的社团账号')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: '上一步' }))
    expect(view.getByText('欢迎来到仙建世界')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: '跳过' }))
    expect(view.queryByRole('dialog', { name: '新手引导' })).toBeNull()
    expect(window.localStorage.getItem('xauat.ui.tourSeen')).toBe('1')
  })

  it('reopens the guided tour from Settings', async () => {
    setupMockApi()
    const view = render(createElement(App))
    expect(view.queryByRole('dialog', { name: '新手引导' })).toBeNull()

    fireEvent.click(view.getByRole('tab', { name: '设置' }))
    fireEvent.click(view.getByRole('button', { name: '诊断与更新' }))
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '重新打开引导' })))

    await waitFor(() => expect(view.getByRole('dialog', { name: '新手引导' })).toBeTruthy())
    expect(view.getByRole('tab', { name: '首页' }).getAttribute('aria-selected')).toBe('true')
  })

  it('lists saved accounts and switches between them from the account popover', async () => {
    const switchAccount = vi.fn()
    setupMockApi({
      ...LOGGED_IN_SESSION,
      savedAccounts: [{ key: 'a'.repeat(32), name: 'AlexAlt', profileCount: 1 }]
    })
    const api = (window as unknown as { api: { auth: Record<string, unknown> } }).api
    api.auth.switchAccount = switchAccount.mockImplementation(() => ok(LOGGED_IN_SESSION))
    const view = render(createElement(App))

    fireEvent.click(
      await waitFor(() => view.getByRole('button', { name: /当前角色：XianjianBuilder/ }))
    )
    const dialog = await waitFor(() => view.getByRole('dialog', { name: '账号与角色管理' }))
    expect(dialog.textContent).toContain('AlexAlt')
    expect(view.getByRole('button', { name: '添加其他账号' })).toBeTruthy()

    fireEvent.click(view.getByText('AlexAlt'))
    await waitFor(() => expect(switchAccount).toHaveBeenCalledWith('a'.repeat(32)))
  })

  it('omits removed HomePage widgets and Dock indicator dots', async () => {
    setupMockApi()
    const view = render(createElement(App))

    await waitFor(() => expect(view.getByText('XianjianBuilder')).toBeTruthy())
    expect(view.queryByText('当前实例')).toBeNull()
    expect(view.queryByText('社团服务器')).toBeNull()
    expect(view.container.querySelector('[data-dock-indicator]')).toBeNull()
  })

  it('allows deleting finished tasks from TaskCenterPopover', async () => {
    setupMockApi()
    const failedTask: TaskSnapshot = {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      type: 'create-instance',
      target: { instanceName: 'Fabric 26.3' },
      status: 'failed',
      stage: 'downloading',
      progress: { completedBytes: 0, completedFiles: 0, percent: 35 },
      source: 'mirror',
      error: businessError('TASK_INTERRUPTED'),
      revision: 2,
      createdAt: '2026-12-07T10:00:00.000Z',
      updatedAt: '2026-12-07T10:01:00.000Z'
    }
    const remove = vi.fn(() => ok(undefined))
    const api = (window as unknown as { api: { tasks: Record<string, unknown> } }).api
    api.tasks.list = vi.fn(() => ok([failedTask]))
    api.tasks.remove = remove

    const view = render(createElement(App))
    const taskPill = await waitFor(() => view.getByRole('button', { name: /任务失败（1）/ }))
    fireEvent.click(taskPill)

    const dialog = await waitFor(() => view.getByRole('dialog', { name: '后台任务队列' }))
    expect(dialog.textContent).toContain('Fabric 26.3')

    fireEvent.click(view.getByRole('button', { name: '删除任务' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith(failedTask.id))
  })

  it('unifies InstancesPage with header actions, cloud modpack list, and separate CreateInstancePage', async () => {
    setupMockApi()
    const importLocal = vi.fn(() => ok(null))
    const api = (window as unknown as { api: { instances: Record<string, unknown> } }).api
    api.instances.importLocal = importLocal

    const view = render(createElement(App))
    fireEvent.click(view.getByRole('tab', { name: '版本与整合包' }))
    await waitFor(() => expect(view.getByRole('heading', { name: '版本与整合包' })).toBeTruthy())

    // Old 3-tab segmented control should be gone
    expect(view.queryByRole('radiogroup', { name: '版本与整合包视图切换' })).toBeNull()

    // Direct header actions + both lists on main page
    expect(view.getByRole('list', { name: '已安装实例列表' })).toBeTruthy()
    expect(view.getByRole('list', { name: '云整合包列表' })).toBeTruthy()

    // Direct .mrpack import action
    fireEvent.click(view.getByRole('button', { name: '导入 .mrpack' }))
    await waitFor(() => expect(importLocal).toHaveBeenCalledTimes(1))

    // Navigate to dedicated CreateInstancePage and return
    fireEvent.click(view.getByRole('button', { name: '新建 MC 版本' }))
    await waitFor(() => expect(view.getByRole('heading', { name: '新建 MC 版本' })).toBeTruthy())
    expect(view.getByText('选择 Minecraft 版本')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: '返回版本与整合包' }))
    await waitFor(() => expect(view.getByRole('heading', { name: '版本与整合包' })).toBeTruthy())
  })

  it('manages mods, resource packs and shader packs from instance detail tabs', async () => {
    setupMockApi()
    const api = (
      window as unknown as {
        api: { instances: Record<string, ReturnType<typeof vi.fn>> }
      }
    ).api

    const view = render(createElement(App))
    fireEvent.click(view.getByRole('tab', { name: '版本与整合包' }))

    const modsTab = await waitFor(() => view.getByRole('tab', { name: '模组' }))
    fireEvent.click(modsTab)
    await waitFor(() => expect(view.getByText('Fabric API')).toBeTruthy())
    expect(view.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe('instance-tab-mods')

    fireEvent.click(view.getByRole('switch', { name: '禁用 Fabric API' }))
    await waitFor(() =>
      expect(api.instances.setModEnabled).toHaveBeenCalledWith(INSTANCE.id, 'fabric-api.jar', false)
    )

    fireEvent.click(view.getByRole('button', { name: '删除 Fabric API' }))
    fireEvent.click(view.getByRole('button', { name: '确认删除' }))
    await waitFor(() =>
      expect(api.instances.deleteMod).toHaveBeenCalledWith(INSTANCE.id, 'fabric-api.jar')
    )

    const importButton = view.getByRole('button', { name: '导入模组' }) as HTMLButtonElement
    await waitFor(() => expect(importButton.disabled).toBe(false))
    fireEvent.click(importButton)
    await waitFor(() => expect(api.instances.importMods).toHaveBeenCalledWith(INSTANCE.id))

    fireEvent.click(view.getByRole('tab', { name: '材质包' }))
    await waitFor(() => expect(view.getByRole('list', { name: '已安装材质包列表' })).toBeTruthy())

    fireEvent.click(view.getByRole('tab', { name: '光影' }))
    await waitFor(() => expect(view.getByRole('list', { name: '已安装光影包列表' })).toBeTruthy())
    expect(view.getByText('MakeUp-UltraFast-9.3')).toBeTruthy()

    api.instances.importShaderPacks.mockResolvedValueOnce(
      ok({
        imported: ['photon_v1.3b.zip'],
        skipped: [],
        warnings: [{ fileName: 'photon_v1.3b.zip', reason: 'compute-shader-unsupported' }]
      })
    )
    fireEvent.click(view.getByRole('button', { name: '导入光影包' }))
    await waitFor(() => expect(api.instances.importShaderPacks).toHaveBeenCalledWith(INSTANCE.id))
    await waitFor(() => expect(view.getByText(/含计算着色器/)).toBeTruthy())
  })

  it('shows cloud modpack list directly on empty InstancesPage', async () => {
    setupMockApi()
    const api = (window as unknown as { api: { instances: Record<string, unknown> } }).api
    api.instances.list = vi.fn(() => ok([]))

    const view = render(createElement(App))
    fireEvent.click(view.getByRole('tab', { name: '版本与整合包' }))

    await waitFor(() => expect(view.getByText('尚未安装游戏实例')).toBeTruthy())
    const cloudList = view.getByRole('list', { name: '云整合包列表' })
    expect(cloudList.textContent).toContain('仙建世界 8.1.0')
    expect(
      view.getByRole('button', { name: '仙建世界 8.1.0 暂未发布' }).hasAttribute('disabled')
    ).toBe(true)
  })

  it('opens community website link and copies QQ group number in About settings', async () => {
    setupMockApi()
    const api = (window as unknown as { api: { app: { openLink: ReturnType<typeof vi.fn> } } }).api
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    })

    const view = render(createElement(App))
    fireEvent.click(view.getByRole('tab', { name: '设置' }))
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '关于仙建世界' })))

    const websiteRow = (await waitFor(() => view.getByText('社团官网'))).closest('li')
    expect(websiteRow).toBeTruthy()
    const websiteButton = websiteRow!.querySelector('button')!
    expect(websiteButton.disabled).toBe(false)
    expect(websiteButton.textContent).toContain('打开')
    fireEvent.click(websiteButton)
    await waitFor(() => expect(api.app.openLink).toHaveBeenCalledWith('website'))

    const qqRow = view.getByText('社团 QQ 群').closest('li')
    expect(qqRow).toBeTruthy()
    expect(qqRow!.textContent).toContain('853274331')
    const qqButton = qqRow!.querySelector('button')!
    expect(qqButton.disabled).toBe(false)
    expect(qqButton.textContent).toContain('复制')
    fireEvent.click(qqButton)
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('853274331'))
    expect(api.app.openLink).not.toHaveBeenCalledWith('qqGroup')

    const feedbackRow = view.getByText('问题反馈').closest('li')
    expect(feedbackRow!.querySelector('button')!.disabled).toBe(true)
  })

  it('manages worlds, screenshots and servers from new instance detail tabs', async () => {
    setupMockApi()
    const api = apiOf()
    const view = render(createElement(App))
    fireEvent.click(view.getByRole('tab', { name: '版本与整合包' }))

    fireEvent.click(await waitFor(() => view.getByRole('tab', { name: '存档' })))
    await waitFor(() => expect(view.getByText('主世界')).toBeTruthy())
    expect(view.getByText(WORLD_BACKUP.fileName)).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: '备份' }))
    await waitFor(() =>
      expect(api.instanceContent.backupWorld).toHaveBeenCalledWith(INSTANCE.id, WORLD.id)
    )

    fireEvent.click(view.getByRole('tab', { name: '截图' }))
    await waitFor(() => expect(view.getByText(SCREENSHOT.fileName)).toBeTruthy())
    fireEvent.click(view.getByText(SCREENSHOT.fileName).closest('button')!)
    await waitFor(() =>
      expect(api.instanceContent.readScreenshot).toHaveBeenCalledWith(
        INSTANCE.id,
        SCREENSHOT.fileName
      )
    )
    await waitFor(() => expect(view.getByAltText(SCREENSHOT.fileName)).toBeTruthy())

    fireEvent.click(view.getByRole('tab', { name: '服务器' }))
    await waitFor(() => expect(view.getByText('仙建生存服')).toBeTruthy())
    fireEvent.click(view.getByRole('button', { name: 'Ping' }))
    await waitFor(() =>
      expect(api.instanceContent.pingServer).toHaveBeenCalledWith(INSTANCE.id, SERVER.index)
    )
    await waitFor(() => expect(view.getByText(/在线 5\/20 42ms/)).toBeTruthy())

    fireEvent.click(view.getByRole('tab', { name: '管理' }))
    await waitFor(() => expect(view.getByText('诊断与修复')).toBeTruthy())
    fireEvent.click(view.getByRole('button', { name: '分析日志' }))
    await waitFor(() =>
      expect(api.diagnostics.analyze).toHaveBeenCalledWith(INSTANCE.id)
    )
  })

  it('configures download limits, proxy and storage cleanup from Settings', async () => {
    const { updateSettings } = setupMockApi()
    const api = apiOf()
    const view = render(createElement(App))

    fireEvent.click(view.getByRole('tab', { name: '设置' }))
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '下载与认证' })))
    await waitFor(() => expect(view.getByText('下载限额与重试')).toBeTruthy())

    const concurrency = (await waitFor(() =>
      view.getByLabelText('并发下载数')
    )) as HTMLInputElement
    fireEvent.change(concurrency, { target: { value: '8' } })
    fireEvent.click(view.getByRole('button', { name: '保存下载限额' }))
    await waitFor(() =>
      expect(updateSettings).toHaveBeenCalledWith({
        download: { concurrency: 8, bandwidthKiB: 0, timeoutMs: 30_000, retry: 2 }
      })
    )

    fireEvent.click(view.getByRole('button', { name: 'HTTP 代理' }))
    fireEvent.change(await waitFor(() => view.getByLabelText('代理地址')), {
      target: { value: 'proxy.example.com' }
    })
    fireEvent.change(view.getByLabelText('代理端口'), { target: { value: '3128' } })
    fireEvent.click(view.getByRole('button', { name: '保存代理设置' }))
    await waitFor(() =>
      expect(api.network.setProxy).toHaveBeenCalledWith({
        mode: 'http',
        host: 'proxy.example.com',
        port: 3128
      })
    )

    fireEvent.click(view.getByRole('button', { name: '存储与目录' }))
    await waitFor(() => expect(view.getByText('存储占用')).toBeTruthy())
    await waitFor(() => expect(view.getByText('下载缓存')).toBeTruthy())
    expect(view.getByText('/tmp/xauat-instances')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: '生成清理计划' }))
    await waitFor(() => expect(view.getByText('downloads/old.zip')).toBeTruthy())
    fireEvent.click(view.getByRole('button', { name: '确认清理' }))
    await waitFor(() =>
      expect(api.storage.cleanup).toHaveBeenCalledWith(CLEANUP_PLAN.planId)
    )
  })

  it('opens the accounts manager overlay with providers, issuers and unified accounts', async () => {
    setupMockApi()
    const view = render(createElement(App))

    fireEvent.click(
      await waitFor(() => view.getByRole('button', { name: /当前角色：XianjianBuilder/ }))
    )
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '账号管理' })))

    await waitFor(() =>
      expect(view.getByRole('dialog', { name: '账号与认证服务器管理' })).toBeTruthy()
    )
    await waitFor(() => expect(view.getAllByText(/Microsoft 正版/).length).toBeGreaterThan(0))
    expect(view.getAllByText(/Yggdrasil 外置登录/).length).toBeGreaterThan(0)
    await waitFor(() => expect(view.getByText('仙建世界皮肤站')).toBeTruthy())
    expect(view.getByLabelText('认证服务器地址')).toBeTruthy()
  })

  it('requests account data once instead of looping while idle', async () => {
    setupMockApi()
    // 真实 IPC 每次都返回新对象；返回同一引用会掩盖重复请求。
    const fresh = <T>(value: T): Promise<{ ok: true; value: T }> =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ ok: true, value: structuredClone(value) }), 0)
      )
    const listProviders = vi.fn(() => fresh(PROVIDER_STATUSES))
    const listIssuers = vi.fn(() => fresh(ISSUERS))
    const list = vi.fn(() => fresh(ACCOUNTS))
    Object.assign(window.api.accounts, { listProviders, listIssuers, list })

    const view = render(createElement(App))
    await waitFor(() => expect(view.getByText('XianjianBuilder')).toBeTruthy())
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))

    expect(listProviders).toHaveBeenCalledTimes(1)
    expect(listIssuers).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(1)
  })
})

describe('CloudModpacksSection', () => {
  it('triggers download for ready cloud packs and reflects downloading or unpublished states', () => {
    const onDownload = vi.fn()
    const readyPack = {
      id: 'featured:8.1.0',
      name: '仙建世界 8.1.0',
      version: '8.1.0',
      minecraftVersion: '26.2',
      loaderLabel: 'Fabric 0.19.5',
      summary: '官方预配置整合包',
      sizeBytes: 118 * 1024 * 1024,
      ready: true,
      installed: false,
      downloading: false
    }
    const downloadingPack = {
      ...readyPack,
      id: 'featured:8.2.0',
      name: '仙建世界 8.2.0',
      version: '8.2.0',
      downloading: true
    }
    const unpublishedPack = {
      ...readyPack,
      id: 'featured:8.3.0',
      name: '仙建世界 8.3.0',
      version: '8.3.0',
      ready: false
    }

    const view = render(
      createElement(CloudModpacksSection, {
        variant: 'full',
        packs: [readyPack, downloadingPack, unpublishedPack],
        onDownload
      })
    )

    const downloadBtn = view.getByRole('button', { name: '下载并安装 仙建世界 8.1.0' })
    expect(downloadBtn.hasAttribute('disabled')).toBe(false)
    fireEvent.click(downloadBtn)
    expect(onDownload).toHaveBeenCalledWith(readyPack)

    expect(
      view.getByRole('button', { name: '仙建世界 8.2.0 正在下载' }).hasAttribute('disabled')
    ).toBe(true)
    expect(
      view.getByRole('button', { name: '仙建世界 8.3.0 暂未发布' }).hasAttribute('disabled')
    ).toBe(true)
  })
})
