import { useState, type FormEvent } from 'react'
import {
  Check,
  ExternalLink,
  Eye,
  EyeOff,
  LogOut,
  Plus,
  RefreshCw,
  Server,
  UserRound,
  X
} from 'lucide'
import { PUBLIC_CONFIG } from '../../../../shared/config'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { AppMorphIcon, StaticLucideIcon } from '../ui/AppIcon'
import { Button } from '../ui/button'
import { ConfirmDialog } from '../ui/confirm-dialog'
import { Input } from '../ui/input'

const PERSISTENCE_LABELS: Record<'secure' | 'memory' | 'none', string> = {
  secure: '系统安全存储',
  memory: '仅本次会话',
  none: '未保存'
}

const INPUT_CLASS = 'w-full h-11 px-5 text-[14px] bg-background/80'

interface AccountAvatarProps {
  name: string
  src?: string | null
  size: number
}

function AccountAvatar({ name, src, size }: AccountAvatarProps): React.JSX.Element {
  if (src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        style={{ width: size, height: size, imageRendering: 'pixelated' }}
        className="shrink-0 rounded-full object-cover"
      />
    )
  }
  return (
    <span
      aria-hidden="true"
      style={{ width: size, height: size, fontSize: size * 0.4 }}
      className="flex shrink-0 items-center justify-center rounded-full bg-primary/18 font-semibold text-primary"
    >
      {name ? (
        name.slice(0, 1).toUpperCase()
      ) : (
        <StaticLucideIcon icon={UserRound} size={size * 0.46} />
      )}
    </span>
  )
}

export interface AccountPopoverProps {
  avatarDataUrl?: string | null
}

export function AccountPopover({ avatarDataUrl }: AccountPopoverProps): React.JSX.Element | null {
  const { activeOverlay, closeOverlay, openOverlay } = useUiPreferences()
  const { session, action, execute, refreshAll } = useLauncherData()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [adding, setAdding] = useState(false)
  const [removeAccountTarget, setRemoveAccountTarget] = useState<{
    key: string
    name: string
  } | null>(null)

  if (activeOverlay !== 'account') return null

  const currentSession = session.value
  const isLoggedIn = Boolean(currentSession?.valid && currentSession.accountName)
  const savedAccounts = currentSession?.savedAccounts ?? []
  const activeName = currentSession?.accountName ?? ''

  const handleLogin = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (username.trim().length === 0 || password.length === 0 || action.pending) return
    const rawPassword = password
    setPassword('')
    const result = await execute(
      '登录完成',
      () => window.api.auth.login({ username: username.trim(), password: rawPassword }),
      refreshAll
    )
    if (result && result.selectedProfileId) {
      setUsername('')
      setAdding(false)
      closeOverlay()
      return
    }
    // 多角色账号需继续选择角色：账号已登录，刷新后即可在列表中选择。
    refreshAll()
  }

  const loginForm = (
    <form onSubmit={(event) => void handleLogin(event)} className="space-y-3">
      {currentSession?.accountName && !currentSession.valid ? (
        <div className="flex items-center justify-between gap-2 rounded-[11px] bg-warning/12 px-3.5 py-2 text-[13px] text-foreground">
          <span>会话已过期</span>
          <button
            type="button"
            disabled={action.pending}
            onClick={() => void execute('会话已恢复', () => window.api.auth.restore(), refreshAll)}
            className="shrink-0 cursor-pointer font-semibold text-primary hover:underline"
          >
            恢复
          </button>
        </div>
      ) : null}

      <Input
        type="text"
        value={username}
        onChange={(event) => setUsername(event.target.value)}
        autoComplete="username"
        aria-label="邮箱或用户名"
        placeholder="皮肤站邮箱或用户名"
        disabled={action.pending}
        className={INPUT_CLASS}
      />

      <div className="relative">
        <Input
          type={showPassword ? 'text' : 'password'}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          aria-label="密码"
          placeholder="账号密码"
          disabled={action.pending}
          className={`${INPUT_CLASS} pr-12`}
        />
        <button
          type="button"
          aria-label={showPassword ? '隐藏密码' : '显示密码'}
          onClick={() => setShowPassword((value) => !value)}
          className="absolute right-4 top-1/2 -translate-y-1/2 cursor-pointer p-1 text-secondary-warm hover:text-foreground"
        >
          <AppMorphIcon icon={showPassword ? EyeOff : Eye} size={16} />
        </button>
      </div>

      <Button
        type="submit"
        disabled={action.pending || username.trim().length === 0 || password.length === 0}
        className="h-11 w-full rounded-full text-[15px] font-medium"
      >
        {action.pending ? '登录中…' : adding ? '添加并切换' : '登录'}
      </Button>

      <div className="flex justify-end text-[13px]">
        <button
          type="button"
          disabled={action.pending}
          onClick={() =>
            void execute('已打开皮肤站注册页', () => window.api.app.openLink('skinSite'))
          }
          className="inline-flex cursor-pointer items-center gap-1 font-semibold text-primary hover:underline"
        >
          <span>注册账号</span>
          <StaticLucideIcon icon={ExternalLink} size={13} />
        </button>
      </div>
    </form>
  )

  return (
    <div
      role="dialog"
      aria-label="账号与角色管理"
      className="glass-popover warm-scroll xauat-card-enter fixed top-[72px] left-[268px] z-40 max-h-[calc(100vh-96px)] w-[392px] max-w-[calc(100vw-288px)] overflow-y-auto p-3 text-foreground"
    >
      {session.error ? (
        <p role="alert" className="px-3 pb-2 pt-1 text-[13px] text-destructive">
          {session.error}
        </p>
      ) : null}

      {isLoggedIn && currentSession ? (
        <>
          {/* 当前账号 */}
          <div className="flex items-center gap-3.5 px-3 pb-2 pt-1.5">
            <AccountAvatar name={activeName} src={avatarDataUrl} size={46} />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[16px] font-semibold tracking-tight">{activeName}</h2>
              <p className="mt-0.5 truncate text-[13px] text-secondary-warm">
                {PERSISTENCE_LABELS[currentSession.persistence]}
              </p>
            </div>
          </div>

          {/* 游戏角色 */}
          <div className="mt-3 px-1">
            <div className="px-2 pb-1.5 text-[13px] font-semibold text-secondary-warm">
              游戏角色
            </div>
            {currentSession.profiles.length === 0 ? (
              <p className="px-2 py-1 text-[13px] text-warning">暂无角色，请前往皮肤站创建</p>
            ) : (
              <ul className="warm-scroll max-h-[144px] space-y-0.5 overflow-y-auto">
                {currentSession.profiles.map((profile) => {
                  const selected = currentSession.selectedProfileId === profile.id
                  return (
                    <li key={profile.id}>
                      <button
                        type="button"
                        disabled={action.pending}
                        onClick={() =>
                          void execute(
                            `已切换角色：${profile.name}`,
                            () => window.api.auth.selectProfile(profile.id),
                            () => {
                              refreshAll()
                              closeOverlay()
                            }
                          )
                        }
                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-[11px] px-3 py-2 text-left text-[14px] transition-[background-color] duration-150 ${
                          selected
                            ? 'bg-[var(--xauat-pill-bg)] font-semibold'
                            : 'surface-tint-hover'
                        }`}
                      >
                        <span className="truncate">{profile.name}</span>
                        {selected ? (
                          <StaticLucideIcon
                            icon={Check}
                            size={16}
                            className="shrink-0 text-primary"
                          />
                        ) : null}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* 其他账号 */}
          <div className="mt-4 px-1">
            <div className="px-2 pb-1.5 text-[13px] font-semibold text-secondary-warm">
              其他账号
            </div>
            <ul className="space-y-0.5">
              {savedAccounts.map((account) => (
                <li key={account.key} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={action.pending}
                    onClick={() =>
                      void execute(
                        `已切换账号：${account.name}`,
                        () => window.api.auth.switchAccount(account.key),
                        () => {
                          refreshAll()
                          closeOverlay()
                        }
                      )
                    }
                    className="surface-tint-hover flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-[11px] px-3 py-2 text-left transition-[background-color] duration-150"
                  >
                    <AccountAvatar name={account.name} size={32} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-semibold">
                        {account.name}
                      </span>
                      <span className="block text-[13px] text-secondary-warm tabular-nums">
                        {account.profileCount} 个角色
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`移除账号 ${account.name}`}
                    data-tip="移除该账号"
                    disabled={action.pending}
                    onClick={() => setRemoveAccountTarget({ key: account.key, name: account.name })}
                    className="tip tip-left surface-tint-hover flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-secondary-warm hover:text-destructive"
                  >
                    <StaticLucideIcon icon={X} size={14} />
                  </button>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  aria-expanded={adding}
                  onClick={() => setAdding((value) => !value)}
                  className="surface-tint-hover flex w-full cursor-pointer items-center gap-3 rounded-[11px] px-3 py-2 text-left transition-[background-color] duration-150"
                >
                  <span className="surface-tint flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-primary">
                    <StaticLucideIcon icon={Plus} size={16} />
                  </span>
                  <span className="text-[14px] font-semibold">添加其他账号</span>
                </button>
              </li>
            </ul>
          </div>

          {adding ? <div className="mt-3 px-3 pb-1">{loginForm}</div> : null}

          {/* 底部操作 */}
          <div className="mt-4 flex items-center justify-between gap-2 px-1 pt-1">
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={action.pending}
                onClick={() => openOverlay('accounts-manager')}
                className="gap-1.5 rounded-full px-3 text-[13px] font-medium"
              >
                <StaticLucideIcon icon={Server} size={14} />
                <span>账号管理</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={action.pending}
                onClick={() =>
                  void execute('会话已刷新', () => window.api.auth.restore(), refreshAll)
                }
                className="gap-1.5 rounded-full px-3 text-[13px] font-medium"
              >
                <StaticLucideIcon icon={RefreshCw} size={14} />
                <span>刷新</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={action.pending}
                onClick={() =>
                  void execute('已打开皮肤站', () => window.api.app.openLink('skinSite'))
                }
                className="gap-1.5 rounded-full px-3 text-[13px] font-medium"
              >
                <StaticLucideIcon icon={ExternalLink} size={14} />
                <span>皮肤站</span>
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              disabled={action.pending}
              onClick={() =>
                void execute(
                  '已退出当前账号',
                  () => window.api.auth.logout(),
                  () => {
                    refreshAll()
                    closeOverlay()
                  }
                )
              }
              className="gap-1.5 rounded-full px-3 text-[13px] font-medium text-destructive hover:bg-destructive/10"
            >
              <StaticLucideIcon icon={LogOut} size={14} />
              <span>退出</span>
            </Button>
          </div>
        </>
      ) : (
        <div className="px-3 pb-2 pt-2">
          <div className="mb-4 flex items-center gap-3.5">
            <AccountAvatar name="" size={46} />
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold tracking-tight">登录账号</h2>
              <p className="mt-0.5 text-[13px] text-secondary-warm">
                {new URL(PUBLIC_CONFIG.auth.skinSiteUrl).host}
              </p>
            </div>
          </div>
          {loginForm}
          <button
            type="button"
            disabled={action.pending}
            onClick={() => openOverlay('accounts-manager')}
            className="mt-3 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-[11px] py-1.5 text-[13px] font-medium text-secondary-warm hover:text-foreground"
          >
            <StaticLucideIcon icon={Server} size={14} />
            <span>账号与认证服务器管理</span>
          </button>
        </div>
      )}

      <ConfirmDialog
        open={removeAccountTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveAccountTarget(null)
        }}
        tone="destructive"
        title={removeAccountTarget ? `移除账号「${removeAccountTarget.name}」` : '移除账号'}
        description="将从本机移除该账号的本地登录记录与凭据，不影响游戏存档，之后可随时重新登录。"
        confirmLabel="确认移除"
        busy={action.pending}
        onConfirm={() => {
          if (!removeAccountTarget) return
          const target = removeAccountTarget
          setRemoveAccountTarget(null)
          void execute(
            `已移除账号：${target.name}`,
            () => window.api.auth.removeAccount(target.key),
            refreshAll
          )
        }}
      />
    </div>
  )
}
