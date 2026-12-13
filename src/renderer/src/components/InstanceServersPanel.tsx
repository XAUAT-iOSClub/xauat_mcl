import { useCallback, useState, type FormEvent } from 'react'
import { Edit3, Plus, Radio, Server, Trash2, X } from 'lucide'
import type { ServerPingResult } from '../../../shared/dto-capabilities'
import type { InstanceSummary } from '../../../shared/dto'
import { useLauncherData } from '../contexts/LauncherDataContext'
import { useIpcQuery } from '../features/useIpcQuery'
import { StaticLucideIcon } from './ui/AppIcon'
import { Button } from './ui/button'
import { ConfirmDialog } from './ui/confirm-dialog'
import { Input } from './ui/input'

const INPUT_CLASS = 'h-8 rounded-lg bg-background/75 text-[13px]'

interface InstanceServersPanelProps {
  instance: InstanceSummary
  disabled: boolean
}

export function InstanceServersPanel({
  instance,
  disabled
}: InstanceServersPanelProps): React.JSX.Element {
  const { action, execute } = useLauncherData()
  const loadServers = useCallback(
    () => window.api.instanceContent.listServers(instance.id),
    [instance.id]
  )
  const servers = useIpcQuery(loadServers)
  const [newName, setNewName] = useState('')
  const [newIp, setNewIp] = useState('')
  const [editing, setEditing] = useState<{ index: number; name: string; ip: string } | null>(null)
  const [removeTarget, setRemoveTarget] = useState<{
    index: number
    name: string
    ip: string
  } | null>(null)
  const [pings, setPings] = useState<Record<number, ServerPingResult>>({})
  const busy = disabled || action.pending

  const handleAdd = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const name = newName.trim()
    const ip = newIp.trim()
    if (!name || !ip) return
    void execute(
      '服务器已添加',
      () => window.api.instanceContent.addServer(instance.id, { name, ip }),
      (next) => {
        setNewName('')
        setNewIp('')
        servers.setValue(next)
      }
    )
  }

  const handleUpdate = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (!editing) return
    const { index } = editing
    const name = editing.name.trim()
    const ip = editing.ip.trim()
    if (!name || !ip) return
    void execute(
      '服务器条目已更新',
      () => window.api.instanceContent.updateServer(instance.id, index, { name, ip }),
      (next) => {
        setEditing(null)
        servers.setValue(next)
      }
    )
  }

  const handleRemove = (index: number): void => {
    setRemoveTarget(null)
    void execute(
      '服务器条目已移除',
      () => window.api.instanceContent.removeServer(instance.id, index),
      (next) => {
        servers.setValue(next)
        setPings({})
      }
    )
  }

  const handlePing = async (index: number): Promise<void> => {
    try {
      const result = await action.run(() =>
        window.api.instanceContent.pingServer(instance.id, index)
      )
      setPings((current) => ({ ...current, [index]: result }))
    } catch {
      // Error surfaced via toast
    }
  }

  return (
    <div className="space-y-4">
      <h3 className="text-[15px] font-semibold">服务器列表</h3>

      {servers.error ? (
        <p role="alert" className="text-[13px] text-destructive">
          {servers.error}
        </p>
      ) : null}

      {(servers.value ?? []).length === 0 ? (
        <p className="text-[13px] text-secondary-warm">
          {servers.loading ? '读取服务器列表…' : '暂无服务器条目。'}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {(servers.value ?? []).map((server) => {
            const ping = pings[server.index]
            return (
              <li
                key={`${server.index}:${server.ip}`}
                className="rounded-[11px] bg-background/55 px-3.5 py-2.5 text-[13px]"
              >
                {editing?.index === server.index ? (
                  <form onSubmit={handleUpdate} className="flex flex-wrap items-center gap-2">
                    <Input
                      value={editing.name}
                      onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                      aria-label="服务器名称"
                      className={`${INPUT_CLASS} w-40`}
                    />
                    <Input
                      value={editing.ip}
                      onChange={(event) => setEditing({ ...editing, ip: event.target.value })}
                      aria-label="服务器地址"
                      className={`${INPUT_CLASS} w-52`}
                    />
                    <Button
                      size="xs"
                      type="submit"
                      disabled={busy}
                      className="h-8 rounded-full px-3"
                    >
                      保存
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      type="button"
                      onClick={() => setEditing(null)}
                      className="h-8 rounded-full px-2"
                      aria-label="取消编辑"
                    >
                      <StaticLucideIcon icon={X} size={13} />
                    </Button>
                  </form>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      {server.iconDataUrl ? (
                        <img
                          src={server.iconDataUrl}
                          alt=""
                          className="h-8 w-8 shrink-0 rounded object-cover"
                        />
                      ) : (
                        <span className="surface-tint flex h-8 w-8 shrink-0 items-center justify-center rounded text-primary">
                          <StaticLucideIcon icon={Server} size={15} />
                        </span>
                      )}
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{server.name}</div>
                        <div className="flex flex-wrap items-center gap-x-2 text-secondary-warm tabular-nums">
                          <span className="truncate">{server.ip}</span>
                          {ping ? (
                            <span>
                              {ping.state === 'online'
                                ? `在线${ping.playersOnline !== undefined ? ` ${ping.playersOnline}/${ping.playersMax ?? '?'}` : ''}${ping.latencyMs !== undefined ? ` ${ping.latencyMs}ms` : ''}`
                                : ping.state === 'offline'
                                  ? `离线${ping.error?.message ? `（${ping.error.message}）` : ''}`
                                  : '状态未知'}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={busy}
                        onClick={() => void handlePing(server.index)}
                        className="surface-tint h-8 rounded-full px-3 gap-1"
                      >
                        <StaticLucideIcon icon={Radio} size={13} />
                        <span>Ping</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setEditing({ index: server.index, name: server.name, ip: server.ip })
                        }
                        aria-label={`编辑服务器 ${server.name}`}
                        className="h-8 rounded-full px-2"
                      >
                        <StaticLucideIcon icon={Edit3} size={13} />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setRemoveTarget({
                            index: server.index,
                            name: server.name,
                            ip: server.ip
                          })
                        }
                        aria-label={`移除服务器 ${server.name}`}
                        className="h-8 rounded-full px-2 text-destructive"
                      >
                        <StaticLucideIcon icon={Trash2} size={13} />
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <form onSubmit={handleAdd} className="flex flex-wrap items-center gap-2">
        <Input
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          placeholder="服务器名称"
          aria-label="新服务器名称"
          disabled={busy}
          className={`${INPUT_CLASS} w-40`}
        />
        <Input
          value={newIp}
          onChange={(event) => setNewIp(event.target.value)}
          placeholder="play.example.com:25565"
          aria-label="新服务器地址"
          disabled={busy}
          className={`${INPUT_CLASS} w-60`}
        />
        <Button
          variant="ghost"
          size="sm"
          type="submit"
          disabled={busy || newName.trim().length === 0 || newIp.trim().length === 0}
          className="surface-tint h-8 rounded-full px-3.5 gap-1"
        >
          <StaticLucideIcon icon={Plus} size={13} />
          <span>添加服务器</span>
        </Button>
      </form>
      <p className="text-[12px] text-secondary-warm">
        服务器条目写入 servers.dat，Ping 仅在本机发起受控状态查询，不会自动加入白名单。
      </p>

      <ConfirmDialog
        open={removeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null)
        }}
        tone="destructive"
        title={removeTarget ? `移除服务器「${removeTarget.name}」` : '移除服务器'}
        description={
          removeTarget
            ? `将从 servers.dat 中移除 ${removeTarget.ip}，之后可以随时重新添加。`
            : '将从 servers.dat 中移除该服务器条目。'
        }
        confirmLabel="确认移除"
        busy={busy}
        onConfirm={() => {
          if (removeTarget) handleRemove(removeTarget.index)
        }}
      />
    </div>
  )
}
