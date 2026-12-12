import { useRef } from 'react'
import { Button } from './ui/button'

export type InstanceDetailTab =
  | 'overview'
  | 'mods'
  | 'resourcepacks'
  | 'shaderpacks'
  | 'online'
  | 'worlds'
  | 'screenshots'
  | 'servers'
  | 'manage'

const TABS: Array<{ id: InstanceDetailTab; label: string }> = [
  { id: 'overview', label: '概览' },
  { id: 'mods', label: '模组' },
  { id: 'resourcepacks', label: '材质包' },
  { id: 'shaderpacks', label: '光影' },
  { id: 'online', label: '在线资源' },
  { id: 'worlds', label: '存档' },
  { id: 'screenshots', label: '截图' },
  { id: 'servers', label: '服务器' },
  { id: 'manage', label: '管理' }
]

export function InstanceDetailTabs({
  value,
  onChange,
  modsCount
}: {
  value: InstanceDetailTab
  onChange: (tab: InstanceDetailTab) => void
  modsCount: number
}): React.JSX.Element {
  const refs = useRef(new Map<InstanceDetailTab, HTMLButtonElement>())
  const index = TABS.findIndex((tab) => tab.id === value)

  const handleKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: number): void => {
    let next: number
    if (event.key === 'ArrowRight') next = (current + 1) % TABS.length
    else if (event.key === 'ArrowLeft') next = (current - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = TABS.length - 1
    else return
    event.preventDefault()
    const target = TABS[next]
    if (!target) return
    onChange(target.id)
    refs.current.get(target.id)?.focus()
  }

  return (
    <div
      role="tablist"
      aria-label="实例详情"
      className="flex flex-wrap items-center gap-1 border-b divider-warm pb-2"
    >
      {TABS.map((tab, tabIndex) => {
        const selected = tab.id === value
        return (
          <Button
            key={tab.id}
            ref={(node) => {
              if (node) refs.current.set(tab.id, node)
              else refs.current.delete(tab.id)
            }}
            variant="ghost"
            size="sm"
            type="button"
            role="tab"
            id={`instance-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`instance-tabpanel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, tabIndex)}
            className={`h-8 rounded-full px-4 text-[13px] font-medium ${
              selected
                ? 'bg-[var(--xauat-pill-bg)] text-primary'
                : 'text-secondary-warm hover:text-foreground'
            }`}
          >
            <span>{tab.label}</span>
            {tab.id === 'mods' ? (
              <span aria-hidden="true" className="ml-1 text-[12px] tabular-nums opacity-70">
                {modsCount}
              </span>
            ) : null}
          </Button>
        )
      })}
      <span className="sr-only" aria-live="polite">
        {TABS[index]?.label ?? ''}
      </span>
    </div>
  )
}
