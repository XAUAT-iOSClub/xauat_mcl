import { useEffect, useState, type FormEvent } from 'react'
import {
  LOADER_LABELS,
  type AuthlibInjectorStatus,
  type JavaScanResult,
  type SettingsPatch
} from '../../../shared/dto'
import type { IpcResult } from '../../../shared/ipc'
import { InstanceCreateForm } from './InstanceCreateForm'
import { InstanceJavaControls } from './InstanceJavaControls'
import { useGameRun } from '../features/useGameRun'
import { useIpcAction } from '../features/useIpcAction'
import {
  restoreSessionOnce,
  useAppInfo,
  useAuthlibInjector,
  useInstances,
  useOnboarding,
  useSession,
  useSettings
} from '../features/useLauncherQueries'
import { useTaskFeed } from '../features/useTaskFeed'

function errorText(error: string | null): React.JSX.Element | null {
  return error ? <p role="alert">错误：{error}</p> : null
}

const INJECTOR_STATE_LABELS: Record<AuthlibInjectorStatus['state'], string> = {
  'not-configured': '未配置',
  missing: '未下载',
  ready: '可用',
  error: '异常'
}

function BusinessConsole(): React.JSX.Element {
  const action = useIpcAction()
  const appInfo = useAppInfo()
  const settings = useSettings()
  const session = useSession()
  const instances = useInstances()
  const onboarding = useOnboarding()
  const injector = useAuthlibInjector()
  const tasks = useTaskFeed()
  const game = useGameRun()
  const reloadSession = session.reload
  const reloadOnboarding = onboarding.reload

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

  const [message, setMessage] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [javaScan, setJavaScan] = useState<JavaScanResult | null>(null)
  const [manualJavaPath, setManualJavaPath] = useState('')

  const refreshAll = (): void => {
    settings.reload()
    session.reload()
    instances.reload()
    onboarding.reload()
    injector.reload()
    tasks.reload()
    game.reload()
  }

  const execute = async (
    label: string,
    operation: () => Promise<IpcResult<unknown>>,
    after?: () => void
  ): Promise<unknown> => {
    try {
      const result = await action.run(operation)
      if (result === null) {
        setMessage('')
        return result
      }
      setMessage(label)
      after?.()
      return result
    } catch {
      setMessage('')
      return undefined
    }
  }

  const login = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const value = password
    setPassword('')
    await execute(
      '登录完成',
      () => window.api.auth.login({ username, password: value }),
      refreshAll
    )
  }

  const saveSettings = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const strategy = data.get('strategy')
    const minMb = Number(data.get('minMb'))
    const maxMb = Number(data.get('maxMb'))
    if (strategy !== 'auto' && strategy !== 'official' && strategy !== 'mirror') {
      setMessage('下载策略无效')
      return
    }
    if (
      !Number.isInteger(minMb) ||
      !Number.isInteger(maxMb) ||
      minMb < 256 ||
      maxMb > 65536 ||
      minMb > maxMb
    ) {
      setMessage('内存参数无效')
      return
    }
    const patch: SettingsPatch = { download: { strategy }, memory: { minMb, maxMb } }
    await execute('设置已保存', () => window.api.settings.update(patch), refreshAll)
  }

  const scanJava = async (): Promise<void> => {
    try {
      const scan = await action.run(() => window.api.java.scan())
      setJavaScan(scan)
      setMessage('Java 扫描完成')
    } catch {
      setMessage('')
    }
  }

  return (
    <main>
      <h1>仙建世界客户端 - 业务验证入口</h1>
      {action.error ? <p role="alert">错误：{action.error}</p> : null}
      {message ? <p>{message}</p> : null}

      <section>
        <h2>应用信息</h2>
        {errorText(appInfo.error)}
        {appInfo.value ? (
          <p>
            {appInfo.value.name} {appInfo.value.version} / {appInfo.value.platform}-
            {appInfo.value.arch} / Electron {appInfo.value.electron} / 数据目录：
            {appInfo.value.dataRoot}
          </p>
        ) : appInfo.loading ? (
          <p>加载中…</p>
        ) : null}
        <button
          type="button"
          disabled={action.pending}
          onClick={() => void execute('已打开外链', () => window.api.app.openLink('skinSite'))}
        >
          打开皮肤站
        </button>
      </section>

      <section>
        <h2>引导步骤</h2>
        {errorText(onboarding.error)}
        {onboarding.value ? (
          <ul>
            {onboarding.value.steps.map((step) => (
              <li key={step.id}>
                {step.label}：{step.status}
              </li>
            ))}
          </ul>
        ) : onboarding.loading ? (
          <p>加载中…</p>
        ) : null}
        <button
          type="button"
          disabled={action.pending}
          onClick={() =>
            void execute(
              '已确认注册步骤',
              () => window.api.onboarding.confirmManualStep('registration'),
              refreshAll
            )
          }
        >
          确认已完成皮肤站注册
        </button>
      </section>

      <section>
        <h2>账号与角色</h2>
        {errorText(session.error)}
        {session.value ? (
          <>
            <p>
              账号：{session.value.accountName ?? '未登录'} / 会话有效：
              {session.value.valid ? '是' : '否'} / 凭据保存：{session.value.persistence}
            </p>
            <ul>
              {session.value.profiles.map((profile) => (
                <li key={profile.id}>
                  {profile.name}
                  {session.value?.selectedProfileId === profile.id ? '（当前角色）' : ''}
                  <button
                    type="button"
                    disabled={action.pending}
                    onClick={() =>
                      void execute(
                        '已切换角色',
                        () => window.api.auth.selectProfile(profile.id),
                        refreshAll
                      )
                    }
                  >
                    选择
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : session.loading ? (
          <p>加载中…</p>
        ) : null}
        <form onSubmit={(event) => void login(event)}>
          <label>
            用户名{' '}
            <input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
            />
          </label>
          <label>
            密码{' '}
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </label>
          <button
            type="submit"
            disabled={action.pending || username.trim().length === 0 || password.length === 0}
          >
            登录
          </button>
        </form>
        <button
          type="button"
          disabled={action.pending}
          onClick={() => void execute('会话已恢复', () => window.api.auth.restore(), refreshAll)}
        >
          恢复会话
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={() => void execute('已退出登录', () => window.api.auth.logout(), refreshAll)}
        >
          退出登录
        </button>
      </section>

      <section>
        <h2>认证组件</h2>
        {errorText(injector.error)}
        {injector.value ? (
          <>
            <p>
              状态：{INJECTOR_STATE_LABELS[injector.value.state]} / 固定版本：
              {injector.value.configuredVersion ?? '未配置'}
              {injector.value.installedVersion
                ? ` / 已安装版本：${injector.value.installedVersion}`
                : ''}
              {injector.value.source ? ` / 来源：${injector.value.source}` : ''}
            </p>
            {injector.value.updateAvailable ? (
              <p>
                官方元数据报告新版本 {injector.value.updateAvailable.version}；当前仍固定使用
                {injector.value.configuredVersion ?? '已配置版本'}，不会自动切换。
              </p>
            ) : null}
            {injector.value.metadataIssue ? (
              <p role="alert">
                元数据完整性异常：{injector.value.metadataIssue.message} 已忽略该元数据。
              </p>
            ) : null}
            {injector.value.error ? (
              <p role="alert">组件状态：{injector.value.error.message}</p>
            ) : null}
          </>
        ) : injector.loading ? (
          <p>加载中…</p>
        ) : null}
        <button type="button" disabled={action.pending} onClick={() => injector.reload()}>
          刷新组件状态
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={() =>
            void execute(
              '元数据检查完成',
              () => window.api.authlibInjector.checkMetadata(),
              injector.reload
            )
          }
        >
          检查官方元数据
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={() =>
            void execute(
              '认证组件已校验',
              () => window.api.authlibInjector.repair(),
              injector.reload
            )
          }
        >
          下载或修复组件
        </button>
      </section>

      <section>
        <h2>设置</h2>
        {errorText(settings.error)}
        {settings.value ? (
          <form
            key={`${settings.value.download.strategy}-${settings.value.memory.minMb}-${settings.value.memory.maxMb}`}
            onSubmit={(event) => void saveSettings(event)}
          >
            <label>
              下载源{' '}
              <select name="strategy" defaultValue={settings.value.download.strategy}>
                <option value="auto">自动</option>
                <option value="official">官方</option>
                <option value="mirror">镜像</option>
              </select>
            </label>
            <label>
              最小内存 (MB){' '}
              <input
                name="minMb"
                type="number"
                min="256"
                max="65536"
                defaultValue={settings.value.memory.minMb}
              />
            </label>
            <label>
              最大内存 (MB){' '}
              <input
                name="maxMb"
                type="number"
                min="256"
                max="65536"
                defaultValue={settings.value.memory.maxMb}
              />
            </label>
            <button type="submit" disabled={action.pending}>
              保存设置
            </button>
            <p>Java 模式：{settings.value.java.mode}</p>
          </form>
        ) : settings.loading ? (
          <p>加载中…</p>
        ) : null}
      </section>

      <section>
        <h2>Java</h2>
        <button type="button" disabled={action.pending} onClick={() => void scanJava()}>
          扫描 Java
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={() =>
            void execute('已创建 Java 安装任务', () => window.api.java.install(), tasks.reload)
          }
        >
          安装受管 Java
        </button>
        {javaScan ? (
          <>
            <p>
              需要 Java {javaScan.requiredMajor}（{javaScan.systemArch}），已选择：
              {javaScan.selected?.path ?? '无'}
            </p>
            <ul>
              {javaScan.candidates.map((candidate) => (
                <li key={candidate.path}>
                  {candidate.path} / {candidate.version} / {candidate.source} /{' '}
                  {candidate.compatible ? '兼容' : '不兼容'}
                  {candidate.managedRuntimeId ? ` / 运行时 ${candidate.managedRuntimeId}` : ''}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        <button
          type="button"
          disabled={action.pending}
          onClick={() =>
            void execute(
              '已切换为自动选择 Java',
              () => window.api.java.select({ mode: 'auto' }),
              refreshAll
            )
          }
        >
          自动选择 Java
        </button>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void execute(
              '已选择手动 Java',
              () => window.api.java.select({ mode: 'manual', path: manualJavaPath }),
              refreshAll
            )
          }}
        >
          <label>
            手动 Java 路径{' '}
            <input
              value={manualJavaPath}
              onChange={(event) => setManualJavaPath(event.target.value)}
            />
          </label>
          <button type="submit" disabled={action.pending || manualJavaPath.trim().length === 0}>
            使用该 Java
          </button>
        </form>
      </section>

      <section>
        <h2>实例</h2>
        {errorText(instances.error)}
        <InstanceCreateForm
          disabled={action.pending}
          onCreated={() => {
            tasks.reload()
            instances.reload()
          }}
        />
        <button
          type="button"
          disabled={action.pending}
          onClick={() =>
            void execute(
              '本地整合包已导入',
              () => window.api.instances.importLocal(),
              () => {
                tasks.reload()
                instances.reload()
              }
            )
          }
        >
          导入本地整合包
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={() =>
            void execute(
              '已创建固定整合包安装任务',
              () => window.api.instances.installFeatured(),
              tasks.reload
            )
          }
        >
          安装固定整合包
        </button>
        {instances.value ? (
          <ul>
            {instances.value.map((instance) => (
              <li key={instance.id}>
                <p>
                  {instance.name} / {instance.minecraftVersion} /{' '}
                  {LOADER_LABELS[instance.loader.type]} {instance.loader.version} / Mod{' '}
                  {instance.modCount} /{' '}
                  {instance.playable ? '可启动' : (instance.issue?.message ?? '不可用')}
                </p>
                <button
                  type="button"
                  disabled={
                    action.pending ||
                    !instance.playable ||
                    game.run?.state === 'starting' ||
                    game.run?.state === 'running'
                  }
                  onClick={() =>
                    void execute(
                      '已请求启动游戏',
                      () => window.api.instances.launch(instance.id),
                      game.reload
                    )
                  }
                >
                  启动
                </button>
                <InstanceJavaControls
                  key={instance.id}
                  instance={instance}
                  disabled={action.pending}
                  onChanged={instances.reload}
                  onTasksChanged={tasks.reload}
                />
                {instance.loader.type === 'liteloader' ? (
                  <button
                    type="button"
                    disabled={action.pending || !instance.playable}
                    onClick={() =>
                      void execute(
                        'LiteLoader Mod 已导入',
                        () => window.api.instances.importLitemod(instance.id),
                        instances.reload
                      )
                    }
                  >
                    导入 .litemod
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : instances.loading ? (
          <p>加载中…</p>
        ) : null}
      </section>

      <section>
        <h2>任务</h2>
        {errorText(tasks.error)}
        {tasks.loading && !tasks.tasks ? <p>加载中…</p> : null}
        {tasks.tasks && tasks.tasks.length === 0 ? <p>暂无任务</p> : null}
        <ul>
          {tasks.tasks?.map((task) => (
            <li key={task.id}>
              {task.type} / {task.status} / {task.stage} / {task.progress.percent ?? 0}%
              {task.source ? ` / 来源 ${task.source}` : ''}
              {task.error ? ` / ${task.error.message}` : ''}
              {task.status === 'running' || task.status === 'queued' ? (
                <button
                  type="button"
                  disabled={action.pending}
                  onClick={() =>
                    void execute('已请求取消', () => window.api.tasks.cancel(task.id), tasks.reload)
                  }
                >
                  取消
                </button>
              ) : null}
              {task.status === 'failed' || task.status === 'cancelled' ? (
                <button
                  type="button"
                  disabled={action.pending}
                  onClick={() =>
                    void execute('已请求重试', () => window.api.tasks.retry(task.id), tasks.reload)
                  }
                >
                  重试
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2>游戏进程</h2>
        {errorText(game.error)}
        {game.run ? (
          <>
            <p>
              实例 {game.run.instanceId} / 状态 {game.run.state}
              {game.run.exitCode !== undefined ? ` / 退出码 ${game.run.exitCode}` : ''}
              {game.run.error ? ` / ${game.run.error.message}` : ''}
            </p>
            {game.run.lastOutput && game.run.lastOutput.length > 0 ? (
              <pre>{game.run.lastOutput.join('\n')}</pre>
            ) : null}
          </>
        ) : game.loading ? (
          <p>加载中…</p>
        ) : (
          <p>尚未运行游戏</p>
        )}
      </section>

      <section>
        <h2>诊断与更新</h2>
        <button
          type="button"
          disabled={action.pending}
          onClick={async () => {
            try {
              const result = await action.run(() => window.api.diagnostics.export())
              setMessage(result ? `诊断信息已导出：${result.path}` : '已取消导出')
            } catch {
              setMessage('')
            }
          }}
        >
          导出诊断信息
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={async () => {
            try {
              const result = await action.run(() => window.api.updates.check())
              setMessage(
                result.status === 'available' && result.artifact
                  ? `发现新版本 ${result.artifact.version}`
                  : `更新状态：${result.status}`
              )
            } catch {
              setMessage('')
            }
          }}
        >
          检查更新
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={() => void execute('已下载更新产物', () => window.api.updates.download())}
        >
          下载更新
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={() => void execute('已打开更新文件', () => window.api.updates.openDownload())}
        >
          打开更新文件
        </button>
      </section>
    </main>
  )
}

export default BusinessConsole
