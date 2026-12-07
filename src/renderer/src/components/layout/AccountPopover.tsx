import { useState, type FormEvent } from 'react'
import { Check, ExternalLink, Eye, EyeOff, LogOut, RefreshCw, ShieldCheck, UserRound } from 'lucide'
import { PUBLIC_CONFIG } from '../../../../shared/config'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { AppMorphIcon, StaticLucideIcon } from '../ui/AppIcon'

const PERSISTENCE_LABELS: Record<'secure' | 'memory' | 'none', string> = {
  secure: '系统安全存储',
  memory: '仅本次会话',
  none: '未保存'
}

export function AccountPopover(): React.JSX.Element | null {
  const { activeOverlay, closeOverlay } = useUiPreferences()
  const { session, action, execute, refreshAll } = useLauncherData()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)

  if (activeOverlay !== 'account') return null

  const currentSession = session.value
  const isLoggedIn = Boolean(currentSession?.valid && currentSession.accountName)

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
      closeOverlay()
    }
  }

  return (
    <div
      role="dialog"
      aria-label="账号与角色管理"
      className="glass-popover fixed bottom-[88px] left-6 z-40 w-[348px] max-w-[calc(100vw-48px)] p-5 text-base-content"
    >
      <div className="flex items-start justify-between gap-3 pb-3.5 border-b divider-warm">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold tracking-tight truncate">
            {isLoggedIn ? currentSession?.accountName : '登录仙建世界账号'}
          </h2>
          <p className="mt-0.5 text-[13px] text-secondary-warm">
            {isLoggedIn
              ? `凭据保存：${PERSISTENCE_LABELS[currentSession?.persistence ?? 'none']}`
              : `使用社团皮肤站（${new URL(PUBLIC_CONFIG.auth.skinSiteUrl).host}）账号登录`}
          </p>
        </div>
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full surface-tint text-primary">
          <StaticLucideIcon icon={isLoggedIn ? ShieldCheck : UserRound} size={18} />
        </div>
      </div>

      {session.error ? (
        <p role="alert" className="mt-3 text-[13px] text-error">
          {session.error}
        </p>
      ) : null}

      {isLoggedIn && currentSession ? (
        <div className="mt-4 space-y-4">
          <div>
            <div className="text-[13px] font-medium text-secondary-warm mb-2">选择游戏角色</div>
            {currentSession.profiles.length === 0 ? (
              <p className="text-[13px] text-warning">
                当前账号下还没有角色，请先前往皮肤站创建角色。
              </p>
            ) : (
              <ul className="space-y-1.5 max-h-[180px] overflow-y-auto warm-scroll pr-1">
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
                        className={`w-full flex items-center justify-between gap-2 rounded-[12px] px-3 py-2 text-left text-[14px] transition-[background-color,border-color] duration-150 cursor-pointer border ${
                          selected
                            ? 'border-[var(--xauat-pill-border)] bg-[var(--xauat-pill-bg)] font-medium text-base-content'
                            : 'border-transparent surface-tint surface-tint-hover text-base-content'
                        }`}
                      >
                        <span className="truncate">{profile.name}</span>
                        {selected ? (
                          <StaticLucideIcon
                            icon={Check}
                            size={16}
                            className="shrink-0 text-primary"
                          />
                        ) : (
                          <span className="text-[13px] text-secondary-warm">切换</span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          <div className="pt-3 border-t divider-warm flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={action.pending}
                onClick={() =>
                  void execute('会话已刷新', () => window.api.auth.restore(), refreshAll)
                }
                className="btn btn-sm btn-ghost rounded-[10px] text-[13px] font-medium gap-1.5 px-2.5"
              >
                <StaticLucideIcon icon={RefreshCw} size={14} />
                <span>刷新会话</span>
              </button>
              <button
                type="button"
                disabled={action.pending}
                onClick={() =>
                  void execute('已打开皮肤站', () => window.api.app.openLink('skinSite'))
                }
                className="btn btn-sm btn-ghost rounded-[10px] text-[13px] font-medium gap-1.5 px-2.5"
              >
                <StaticLucideIcon icon={ExternalLink} size={14} />
                <span>皮肤站</span>
              </button>
            </div>
            <button
              type="button"
              disabled={action.pending}
              onClick={() =>
                void execute(
                  '已退出登录',
                  () => window.api.auth.logout(),
                  () => {
                    refreshAll()
                    closeOverlay()
                  }
                )
              }
              className="btn btn-sm btn-ghost rounded-[10px] text-[13px] font-medium text-error hover:bg-error/10 gap-1.5 px-2.5"
            >
              <StaticLucideIcon icon={LogOut} size={14} />
              <span>退出</span>
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={(event) => void handleLogin(event)} className="mt-4 space-y-3">
          {currentSession?.accountName && !currentSession.valid ? (
            <div className="rounded-[12px] bg-warning/12 px-3 py-2 text-[13px] text-base-content flex items-center justify-between gap-2">
              <span>上次会话已过期，可尝试恢复或重新登录。</span>
              <button
                type="button"
                disabled={action.pending}
                onClick={() =>
                  void execute('会话已恢复', () => window.api.auth.restore(), refreshAll)
                }
                className="text-primary font-medium shrink-0 hover:underline cursor-pointer"
              >
                恢复
              </button>
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="text-[13px] font-medium text-secondary-warm">邮箱或用户名</span>
            <input
              type="text"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="username"
              placeholder="输入皮肤站邮箱或用户名"
              disabled={action.pending}
              className="input input-bordered w-full h-10 rounded-[12px] bg-base-100/80 text-[14px] border-[var(--xauat-border-subtle)] focus:border-primary focus:outline-none"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[13px] font-medium text-secondary-warm">密码</span>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                placeholder="输入账号密码"
                disabled={action.pending}
                className="input input-bordered w-full h-10 pr-10 rounded-[12px] bg-base-100/80 text-[14px] border-[var(--xauat-border-subtle)] focus:border-primary focus:outline-none"
              />
              <button
                type="button"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                onClick={() => setShowPassword((value) => !value)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-secondary-warm hover:text-base-content cursor-pointer"
              >
                <AppMorphIcon icon={showPassword ? EyeOff : Eye} size={16} />
              </button>
            </div>
          </label>

          <button
            type="submit"
            disabled={action.pending || username.trim().length === 0 || password.length === 0}
            className="btn btn-primary w-full h-10 min-h-0 rounded-[12px] text-[14px] font-medium"
          >
            {action.pending ? '登录中…' : '登录'}
          </button>

          <div className="pt-2 border-t divider-warm flex items-center justify-between text-[13px]">
            <span className="text-secondary-warm">还没有社团账号？</span>
            <button
              type="button"
              disabled={action.pending}
              onClick={() =>
                void execute('已打开皮肤站注册页', () => window.api.app.openLink('skinSite'))
              }
              className="inline-flex items-center gap-1 font-medium text-primary hover:underline cursor-pointer"
            >
              <span>前往皮肤站注册</span>
              <StaticLucideIcon icon={ExternalLink} size={13} />
            </button>
          </div>
        </form>
      )}
    </div>
  )
}
