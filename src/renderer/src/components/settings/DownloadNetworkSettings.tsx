import { useState, type FormEvent } from 'react'
import { Network, Trash2 } from 'lucide'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { StaticLucideIcon } from '../ui/AppIcon'
import { Button } from '../ui/button'
import { Input } from '../ui/input'

const INPUT_CLASS = 'h-9 rounded-[11px] bg-background/75 text-[13px]'

const LIMIT_FIELDS = [
  { key: 'concurrency', label: '并发下载数', hint: '1–16', min: 1, max: 16 },
  {
    key: 'bandwidthKiB',
    label: '全局限速（KiB/s）',
    hint: '0 表示不限速',
    min: 0,
    max: 10_000_000
  },
  { key: 'timeoutMs', label: '单请求超时（毫秒）', hint: '1000–600000', min: 1000, max: 600_000 },
  { key: 'retry', label: '失败重试次数', hint: '0–10', min: 0, max: 10 }
] as const

type LimitKey = (typeof LIMIT_FIELDS)[number]['key']

export function DownloadNetworkSettings(): React.JSX.Element {
  const { settings, action, execute } = useLauncherData()
  const download = settings.value?.download

  const [limits, setLimits] = useState<Record<LimitKey, string>>({
    concurrency: '',
    bandwidthKiB: '',
    timeoutMs: '',
    retry: ''
  })
  const [syncedLimitKey, setSyncedLimitKey] = useState<string | null>(null)
  const nextLimitKey = download
    ? `${download.concurrency}-${download.bandwidthKiB}-${download.timeoutMs}-${download.retry}`
    : null
  if (download && nextLimitKey !== syncedLimitKey) {
    setSyncedLimitKey(nextLimitKey)
    setLimits({
      concurrency: String(download.concurrency),
      bandwidthKiB: String(download.bandwidthKiB),
      timeoutMs: String(download.timeoutMs),
      retry: String(download.retry)
    })
  }

  const parsedLimits = {
    concurrency: Number(limits.concurrency),
    bandwidthKiB: Number(limits.bandwidthKiB),
    timeoutMs: Number(limits.timeoutMs),
    retry: Number(limits.retry)
  }
  const limitsValid = LIMIT_FIELDS.every(({ key, min, max }) => {
    const value = parsedLimits[key]
    return Number.isInteger(value) && value >= min && value <= max
  })

  const proxy = download?.proxy
  const [proxyMode, setProxyMode] = useState<'none' | 'http'>('none')
  const [proxyHost, setProxyHost] = useState('')
  const [proxyPort, setProxyPort] = useState('')
  const [proxyUsername, setProxyUsername] = useState('')
  const [proxyPassword, setProxyPassword] = useState('')
  const [syncedProxyKey, setSyncedProxyKey] = useState<string | null>(null)
  const nextProxyKey = proxy ? `${proxy.mode}-${proxy.host ?? ''}-${proxy.port ?? ''}` : null
  if (proxy && nextProxyKey !== syncedProxyKey) {
    setSyncedProxyKey(nextProxyKey)
    setProxyMode(proxy.mode)
    setProxyHost(proxy.host ?? '')
    setProxyPort(proxy.port ? String(proxy.port) : '')
  }

  const parsedPort = Number(proxyPort)
  const credentialsPartial = proxyUsername.trim().length > 0 !== proxyPassword.length > 0
  const proxyValid =
    proxyMode === 'none' ||
    (proxyHost.trim().length > 0 &&
      Number.isInteger(parsedPort) &&
      parsedPort >= 1 &&
      parsedPort <= 65535 &&
      !credentialsPartial)

  const handleSaveLimits = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!limitsValid) return
    void execute(
      '下载限额已保存',
      () => window.api.settings.update({ download: parsedLimits }),
      () => settings.reload()
    )
  }

  const handleSaveProxy = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!proxyValid) return
    if (proxyMode === 'none') {
      void execute(
        '代理已关闭',
        () => window.api.network.setProxy({ mode: 'none' }),
        () => settings.reload()
      )
      return
    }
    const useCredentials = proxyUsername.trim().length > 0 && proxyPassword.length > 0
    void execute(
      '代理设置已保存',
      () =>
        window.api.network.setProxy({
          mode: 'http',
          host: proxyHost.trim(),
          port: parsedPort,
          ...(useCredentials ? { username: proxyUsername.trim(), password: proxyPassword } : {})
        }),
      () => {
        setProxyUsername('')
        setProxyPassword('')
        settings.reload()
      }
    )
  }

  return (
    <>
      <section className="space-y-4">
        <div>
          <h2 className="text-[16px] font-semibold">下载限额与重试</h2>
          <p className="mt-0.5 text-[13px] text-secondary-warm">
            对所有下载任务生效，包括实例安装、资源下载与更新。
          </p>
        </div>

        <form onSubmit={handleSaveLimits} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {LIMIT_FIELDS.map(({ key, label, hint, min, max }) => (
              <label key={key} className="space-y-1">
                <span className="text-[13px] font-medium text-secondary-warm">{label}</span>
                <Input
                  type="number"
                  min={min}
                  max={max}
                  value={limits[key]}
                  onChange={(event) =>
                    setLimits((current) => ({ ...current, [key]: event.target.value }))
                  }
                  aria-label={label}
                  className={`${INPUT_CLASS} w-full tabular-nums`}
                />
                <span className="block text-[12px] text-secondary-warm">{hint}</span>
              </label>
            ))}
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px] text-secondary-warm">
              {limitsValid ? '' : '请输入范围内的整数。'}
            </span>
            <Button
              size="sm"
              type="submit"
              disabled={action.pending || !limitsValid || !download}
              className="h-9 rounded-full px-5 text-[13px] font-medium"
            >
              保存下载限额
            </Button>
          </div>
        </form>
      </section>

      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <StaticLucideIcon icon={Network} size={16} className="text-primary" />
          <h2 className="text-[16px] font-semibold">下载代理</h2>
        </div>

        {proxy ? (
          <p className="text-[13px] text-secondary-warm tabular-nums">
            当前：
            {proxy.mode === 'http'
              ? `HTTP ${proxy.host ?? ''}:${proxy.port ?? ''}${
                  proxy.proxyRef ? ' · 已配置认证凭据（主进程安全存储）' : ''
                }`
              : '未启用'}
          </p>
        ) : (
          <p className="text-[13px] text-secondary-warm">读取设置中…</p>
        )}

        <form onSubmit={handleSaveProxy} className="space-y-3">
          <div role="group" aria-label="代理模式" className="flex items-center gap-2">
            {(['none', 'http'] as const).map((mode) => (
              <Button
                key={mode}
                variant="ghost"
                size="sm"
                type="button"
                aria-pressed={proxyMode === mode}
                onClick={() => setProxyMode(mode)}
                className={`h-8 rounded-full px-4 text-[13px] font-medium ${
                  proxyMode === mode
                    ? 'bg-[var(--xauat-pill-bg)] text-primary'
                    : 'text-secondary-warm'
                }`}
              >
                {mode === 'none' ? '不使用代理' : 'HTTP 代理'}
              </Button>
            ))}
            {proxyMode === 'http' ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={action.pending}
                onClick={() =>
                  void execute(
                    '代理已关闭',
                    () => window.api.network.setProxy({ mode: 'none' }),
                    () => settings.reload()
                  )
                }
                className="h-8 rounded-full px-3 text-[13px] gap-1 text-destructive"
              >
                <StaticLucideIcon icon={Trash2} size={13} />
                <span>禁用代理</span>
              </Button>
            ) : null}
          </div>

          {proxyMode === 'http' ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="space-y-1 sm:col-span-2">
                <span className="text-[13px] font-medium text-secondary-warm">代理地址</span>
                <Input
                  value={proxyHost}
                  onChange={(event) => setProxyHost(event.target.value)}
                  placeholder="proxy.example.com"
                  aria-label="代理地址"
                  className={`${INPUT_CLASS} w-full`}
                />
              </label>
              <label className="space-y-1">
                <span className="text-[13px] font-medium text-secondary-warm">端口</span>
                <Input
                  type="number"
                  min={1}
                  max={65535}
                  value={proxyPort}
                  onChange={(event) => setProxyPort(event.target.value)}
                  aria-label="代理端口"
                  className={`${INPUT_CLASS} w-full tabular-nums`}
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[13px] font-medium text-secondary-warm">用户名</span>
                  <Input
                    value={proxyUsername}
                    onChange={(event) => setProxyUsername(event.target.value)}
                    autoComplete="off"
                    aria-label="代理用户名"
                    className={`${INPUT_CLASS} w-full`}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[13px] font-medium text-secondary-warm">密码</span>
                  <Input
                    type="password"
                    value={proxyPassword}
                    onChange={(event) => setProxyPassword(event.target.value)}
                    autoComplete="new-password"
                    aria-label="代理密码"
                    className={`${INPUT_CLASS} w-full`}
                  />
                </label>
              </div>
            </div>
          ) : null}

          <p className="text-[12px] text-secondary-warm">
            代理凭据由主进程安全存储，不写入设置文件、日志、任务或诊断包；留空用户名与密码则保存为无认证代理。
          </p>
          {credentialsPartial ? (
            <p role="alert" className="text-[13px] text-warning">
              用户名与密码需同时填写或同时留空。
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              type="submit"
              disabled={action.pending || !proxyValid}
              className="h-9 rounded-full px-5 text-[13px] font-medium"
            >
              {proxyMode === 'none' ? '关闭代理' : '保存代理设置'}
            </Button>
          </div>
        </form>
      </section>
    </>
  )
}
