import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, KeyRound, Plus, RefreshCw, Server, Trash2, X } from 'lucide'
import type {
  AccountSummary,
  AuthProviderStatus,
  DeviceCodeChallenge,
  IssuerSummary
} from '../../../shared/dto-capabilities'
import type { IpcResult } from '../../../shared/ipc'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { useUiPreferences } from '../contexts/UiPreferencesContext'
import { useIpcQuery, type IpcQuery } from '../features/useIpcQuery'
import { StaticLucideIcon } from './ui/AppIcon'
import { Button } from './ui/button'
import { ConfirmDialog } from './ui/confirm-dialog'
import { Input } from './ui/input'

const INPUT_CLASS = 'w-full h-10 px-4 text-[13px] bg-background/80'

// useIpcQuery 以 loader 引用作为 effect 依赖，必须保持稳定，否则会无限重复请求。
const loadProviders = (): Promise<IpcResult<AuthProviderStatus[]>> =>
  window.api.accounts.listProviders()
const loadIssuers = (): Promise<IpcResult<IssuerSummary[]>> => window.api.accounts.listIssuers()
const loadAccounts = (): Promise<IpcResult<AccountSummary[]>> => window.api.accounts.list()

function useProviders(): IpcQuery<AuthProviderStatus[]> {
  return useIpcQuery(loadProviders)
}

function useIssuers(): IpcQuery<IssuerSummary[]> {
  return useIpcQuery(loadIssuers)
}

function useAccounts(): IpcQuery<AccountSummary[]> {
  return useIpcQuery(loadAccounts)
}

const PROVIDER_LABELS: Record<string, string> = {
  microsoft: 'Microsoft 正版',
  yggdrasil: 'Yggdrasil 外置登录'
}

export function AccountsManagerPopover(): React.JSX.Element | null {
  const { activeOverlay, closeOverlay } = useUiPreferences()
  const { action, execute, refreshAll, showToast } = useLauncherData()
  const providers = useProviders()
  const issuers = useIssuers()
  const accounts = useAccounts()

  const [challenge, setChallenge] = useState<DeviceCodeChallenge | null>(null)
  const [polling, setPolling] = useState(false)
  const [pollError, setPollError] = useState<string | null>(null)
  const [issuerUrl, setIssuerUrl] = useState('')
  const [copiedCode, setCopiedCode] = useState(false)
  const [removeAccountTarget, setRemoveAccountTarget] = useState<{
    key: string
    displayName: string
  } | null>(null)
  const [removeIssuerTarget, setRemoveIssuerTarget] = useState<{
    id: string
    name: string
    url: string
  } | null>(null)
  const pollBusy = useRef(false)

  const active = activeOverlay === 'accounts-manager'

  useEffect(() => {
    if (!challenge || !polling || !active) return
    const reloadAccounts = accounts.reload
    const timer = window.setInterval(
      () => {
        if (pollBusy.current) return
        pollBusy.current = true
        void (async () => {
          try {
            const result = await window.api.accounts.pollDeviceLogin(challenge.operationId)
            if (!result.ok) {
              setPollError(result.error.message)
              setPolling(false)
              return
            }
            const value = result.value
            if (value.status === 'completed') {
              setPolling(false)
              setChallenge(null)
              reloadAccounts()
              refreshAll()
              showToast('success', 'Microsoft 账号登录成功')
            } else if (value.status === 'failed' || value.status === 'expired') {
              setPolling(false)
              setPollError(value.error?.message ?? '设备码登录未完成，请重新尝试')
            } else if (value.status === 'cancelled') {
              setPolling(false)
              setChallenge(null)
            }
          } catch {
            setPolling(false)
          } finally {
            pollBusy.current = false
          }
        })()
      },
      Math.max(1000, challenge.intervalMs)
    )
    return () => window.clearInterval(timer)
  }, [challenge, polling, active, accounts.reload, refreshAll, showToast])

  useEffect(() => {
    if (active || !challenge) return
    const operationId = challenge.operationId
    void window.api.accounts.cancelLogin(operationId).catch(() => undefined)
    const timer = window.setTimeout(() => {
      setChallenge(null)
      setPolling(false)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [active, challenge])

  if (!active) return null

  const microsoft = providers.value?.find((provider) => provider.id === 'microsoft')

  const handleCopyCode = async (value: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedCode(true)
      window.setTimeout(() => setCopiedCode(false), 2000)
    } catch {
      showToast('error', '无法复制，请手动选择文本')
    }
  }

  const handleBeginDeviceLogin = async (): Promise<void> => {
    setPollError(null)
    try {
      const created = await action.run(() => window.api.accounts.beginDeviceLogin())
      setChallenge(created)
      setPolling(true)
    } catch {
      // Error surfaced via toast
    }
  }

  const handleCancelDeviceLogin = async (): Promise<void> => {
    if (!challenge) return
    const operationId = challenge.operationId
    setPolling(false)
    setChallenge(null)
    setPollError(null)
    await window.api.accounts.cancelLogin(operationId).catch(() => undefined)
  }

  const handleAddIssuer = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const url = issuerUrl.trim()
    if (!url) return
    const result = await execute(
      '认证服务器已添加',
      () => window.api.accounts.addIssuer(url),
      () => {
        setIssuerUrl('')
        issuers.reload()
      }
    )
    if (result) setIssuerUrl('')
  }

  return (
    <div
      role="dialog"
      aria-label="账号与认证服务器管理"
      className="glass-popover warm-scroll fixed top-1/2 left-1/2 z-40 max-h-[calc(100vh-88px)] w-[460px] max-w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-3.5 text-foreground"
    >
      <div className="flex items-center justify-between px-2 pb-2">
        <h2 className="text-[16px] font-semibold tracking-tight">账号与认证服务器</h2>
        <button
          type="button"
          aria-label="关闭账号管理"
          onClick={closeOverlay}
          className="surface-tint-hover flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-secondary-warm hover:text-foreground"
        >
          <StaticLucideIcon icon={X} size={15} />
        </button>
      </div>

      {/* 提供方状态 */}
      <section className="px-1 pb-2" aria-label="登录方式">
        <div className="flex flex-wrap gap-1.5">
          {(providers.value ?? []).map((provider) => (
            <span
              key={provider.id}
              className={`rounded-full px-3 py-1 text-[13px] tabular-nums ${
                provider.available
                  ? 'bg-success/12 text-foreground'
                  : 'bg-background/60 text-secondary-warm'
              }`}
            >
              {provider.label || PROVIDER_LABELS[provider.id] || provider.id}
              {provider.available ? '' : '（不可用）'}
            </span>
          ))}
        </div>
        {providers.value?.length === 0 && !providers.loading ? (
          <p className="px-1 pt-1 text-[13px] text-secondary-warm">暂无可用登录方式</p>
        ) : null}
      </section>

      {/* Microsoft 设备码登录 */}
      <section className="mt-1 border-t divider-warm px-1 pt-3">
        <div className="flex items-center gap-2 px-1 pb-2">
          <StaticLucideIcon icon={KeyRound} size={15} className="text-primary" />
          <h3 className="text-[14px] font-semibold">Microsoft 设备码登录</h3>
        </div>

        {microsoft && !microsoft.available ? (
          <p className="px-1 text-[13px] text-secondary-warm">
            {microsoft.reason?.message ?? '尚未配置 Microsoft 客户端 ID，正版登录暂不可用。'}
          </p>
        ) : challenge ? (
          <div className="space-y-2 rounded-[11px] bg-background/60 px-3.5 py-3">
            <p className="text-[13px] text-secondary-warm">
              在浏览器打开以下地址，输入设备码完成登录（{challenge.message}）。
            </p>
            <div className="flex items-center gap-2">
              <code className="select-text rounded-lg bg-background/85 px-3 py-1.5 text-[18px] font-semibold tracking-[0.15em] tabular-nums">
                {challenge.userCode}
              </code>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => void handleCopyCode(challenge.userCode)}
                className="surface-tint h-7 rounded-full px-2.5 text-[13px] gap-1"
              >
                <StaticLucideIcon icon={copiedCode ? Check : Copy} size={13} />
                <span>{copiedCode ? '已复制' : '复制'}</span>
              </Button>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyCode(challenge.verificationUri)}
              className="block max-w-full cursor-pointer truncate text-left text-[13px] font-medium text-primary hover:underline"
            >
              {challenge.verificationUri}
            </button>
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[13px] text-secondary-warm tabular-nums">
                {polling ? '等待授权…' : '已停止等待'}
              </span>
              <Button
                variant="ghost"
                size="xs"
                type="button"
                onClick={() => void handleCancelDeviceLogin()}
                className="surface-tint h-7 rounded-full px-3 text-[13px]"
              >
                取消登录
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <Button
              size="sm"
              type="button"
              disabled={action.pending}
              onClick={() => void handleBeginDeviceLogin()}
              className="h-9 rounded-full px-4 text-[13px] font-medium"
            >
              开始设备码登录
            </Button>
            {pollError ? (
              <p role="alert" className="text-[13px] text-destructive">
                {pollError}
              </p>
            ) : null}
          </div>
        )}
      </section>

      {/* 统一账号列表 */}
      <section className="mt-3 border-t divider-warm px-1 pt-3">
        <div className="flex items-center justify-between px-1 pb-2">
          <h3 className="text-[14px] font-semibold">已保存账号</h3>
          <Button
            variant="ghost"
            size="xs"
            type="button"
            disabled={action.pending}
            onClick={() => accounts.reload()}
            className="surface-tint h-7 rounded-full px-2.5 text-[13px] gap-1"
          >
            <StaticLucideIcon icon={RefreshCw} size={13} />
            <span>刷新</span>
          </Button>
        </div>
        {(accounts.value ?? []).length === 0 ? (
          <p className="px-1 pb-1 text-[13px] text-secondary-warm">
            暂无统一账号记录，使用上方设备码登录或皮肤站登录。
          </p>
        ) : (
          <ul className="space-y-0.5">
            {(accounts.value ?? []).map((account) => (
              <li key={account.key} className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={action.pending}
                  onClick={() =>
                    void execute(
                      `已切换账号：${account.displayName}`,
                      () => window.api.accounts.select(account.key),
                      (next) => {
                        accounts.setValue(next)
                        refreshAll()
                      }
                    )
                  }
                  className="surface-tint-hover flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-[11px] px-3 py-2 text-left"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-semibold">
                      {account.displayName}
                      {account.active ? (
                        <span className="ml-1.5 text-[12px] font-semibold text-primary">当前</span>
                      ) : null}
                    </span>
                    <span className="block text-[13px] text-secondary-warm tabular-nums">
                      {PROVIDER_LABELS[account.providerId] ?? account.providerId}{' '}
                      {account.profiles.length} 个角色
                      {account.valid ? '' : '（已失效）'}
                    </span>
                  </span>
                  {account.active ? (
                    <StaticLucideIcon icon={Check} size={15} className="shrink-0 text-primary" />
                  ) : null}
                </button>
                <button
                  type="button"
                  aria-label={`移除账号 ${account.displayName}`}
                  data-tip="移除账号记录"
                  disabled={action.pending}
                  onClick={() =>
                    setRemoveAccountTarget({
                      key: account.key,
                      displayName: account.displayName
                    })
                  }
                  className="tip tip-left surface-tint-hover flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-secondary-warm hover:text-destructive"
                >
                  <StaticLucideIcon icon={Trash2} size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 认证服务器 */}
      <section className="mt-3 border-t divider-warm px-1 pt-3">
        <div className="flex items-center gap-2 px-1 pb-2">
          <StaticLucideIcon icon={Server} size={15} className="text-primary" />
          <h3 className="text-[14px] font-semibold">Yggdrasil 认证服务器</h3>
        </div>
        <ul className="space-y-0.5">
          {(issuers.value ?? []).map((issuer) => (
            <li key={issuer.id} className="flex items-center gap-1">
              <div className="min-w-0 flex-1 rounded-[11px] px-3 py-2">
                <div className="flex items-center gap-1.5">
                  <span className="truncate text-[14px] font-semibold">{issuer.name}</span>
                  {issuer.builtin ? (
                    <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary">
                      社团默认
                    </span>
                  ) : null}
                </div>
                <div className="truncate text-[13px] text-secondary-warm tabular-nums">
                  {issuer.url}（{issuer.accountCount} 个账号）
                </div>
              </div>
              {issuer.builtin ? null : (
                <button
                  type="button"
                  aria-label={`移除认证服务器 ${issuer.name}`}
                  data-tip="移除认证服务器（账号记录保留在本地）"
                  disabled={action.pending}
                  onClick={() =>
                    setRemoveIssuerTarget({
                      id: issuer.id,
                      name: issuer.name,
                      url: issuer.url
                    })
                  }
                  className="tip tip-left surface-tint-hover flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-secondary-warm hover:text-destructive"
                >
                  <StaticLucideIcon icon={Trash2} size={14} />
                </button>
              )}
            </li>
          ))}
        </ul>
        <form onSubmit={(event) => void handleAddIssuer(event)} className="mt-2 flex gap-2 px-1">
          <Input
            type="url"
            value={issuerUrl}
            onChange={(event) => setIssuerUrl(event.target.value)}
            aria-label="认证服务器地址"
            placeholder="https://auth.example.com/api/yggdrasil"
            disabled={action.pending}
            className={`${INPUT_CLASS} flex-1`}
          />
          <Button
            variant="ghost"
            size="sm"
            type="submit"
            disabled={action.pending || issuerUrl.trim().length === 0}
            className="surface-tint h-10 shrink-0 rounded-full px-3.5 text-[13px] font-medium gap-1.5"
          >
            <StaticLucideIcon icon={Plus} size={14} />
            <span>添加</span>
          </Button>
        </form>
        <p className="px-1 pt-1.5 text-[12px] text-secondary-warm">
          仅支持 HTTPS 认证服务器；添加后会校验其元数据与签名地址。
        </p>
      </section>

      <ConfirmDialog
        open={removeAccountTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveAccountTarget(null)
        }}
        tone="destructive"
        title={removeAccountTarget ? `移除账号「${removeAccountTarget.displayName}」` : '移除账号'}
        description="将从本机移除该账号的登录记录与凭据，不影响游戏存档，之后可随时重新登录。"
        confirmLabel="确认移除"
        busy={action.pending}
        onConfirm={() => {
          if (!removeAccountTarget) return
          const target = removeAccountTarget
          setRemoveAccountTarget(null)
          void execute(
            `已移除账号：${target.displayName}`,
            () => window.api.accounts.remove(target.key),
            (next) => {
              accounts.setValue(next)
              refreshAll()
            }
          )
        }}
      />

      <ConfirmDialog
        open={removeIssuerTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveIssuerTarget(null)
        }}
        tone="destructive"
        title={
          removeIssuerTarget ? `移除认证服务器「${removeIssuerTarget.name}」` : '移除认证服务器'
        }
        description={
          removeIssuerTarget
            ? `将移除外置认证服务器 ${removeIssuerTarget.url}，已有本地账号记录会保留。`
            : '将移除该外置认证服务器，已有本地账号记录会保留。'
        }
        confirmLabel="确认移除"
        busy={action.pending}
        onConfirm={() => {
          if (!removeIssuerTarget) return
          const target = removeIssuerTarget
          setRemoveIssuerTarget(null)
          void execute(
            `已移除认证服务器：${target.name}`,
            () => window.api.accounts.removeIssuer(target.id),
            () => {
              issuers.reload()
              accounts.reload()
            }
          )
        }}
      />
    </div>
  )
}
