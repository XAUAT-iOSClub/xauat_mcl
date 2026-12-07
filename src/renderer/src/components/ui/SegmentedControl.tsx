import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { IconNode } from 'lucide'
import { StaticLucideIcon } from './AppIcon'

export interface SegmentedOption<T extends string> {
  value: T
  label: string
  icon?: IconNode
  disabled?: boolean
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  size?: 'sm' | 'md'
  ariaLabel: string
  className?: string
  disabled?: boolean
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = 'md',
  ariaLabel,
  className = '',
  disabled = false
}: SegmentedControlProps<T>): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<Map<T, HTMLButtonElement>>(new Map())
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null)

  const measure = useCallback(() => {
    const activeButton = itemRefs.current.get(value)
    if (!activeButton) {
      setIndicator(null)
      return
    }
    setIndicator({
      left: activeButton.offsetLeft,
      width: activeButton.offsetWidth
    })
  }, [value])

  useLayoutEffect(() => {
    measure()
  }, [measure, options])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure())
    observer.observe(container)
    for (const button of itemRefs.current.values()) {
      observer.observe(button)
    }
    return () => observer.disconnect()
  }, [measure, options])

  const heightClass = size === 'sm' ? 'h-8 px-3.5 text-[13px]' : 'h-9 px-4 text-[14px]'

  return (
    <div
      ref={containerRef}
      role="radiogroup"
      aria-label={ariaLabel}
      className={`relative inline-flex items-center rounded-full border p-1 ${className}`}
      style={{
        backgroundColor: 'var(--xauat-segmented-track)',
        borderColor: 'var(--xauat-segmented-track-border)'
      }}
    >
      {indicator && indicator.width > 0 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-full border transition-[transform,width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            width: `${indicator.width}px`,
            transform: `translateX(${indicator.left}px)`,
            backgroundColor: 'var(--xauat-segmented-thumb)',
            borderColor: 'var(--xauat-segmented-thumb-border)',
            boxShadow: 'var(--xauat-segmented-thumb-shadow)'
          }}
        />
      ) : null}
      {options.map((option) => {
        const selected = option.value === value
        const itemDisabled = disabled || option.disabled
        return (
          <button
            key={option.value}
            ref={(node) => {
              if (node) itemRefs.current.set(option.value, node)
              else itemRefs.current.delete(option.value)
            }}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={itemDisabled}
            onClick={() => {
              if (!itemDisabled && option.value !== value) onChange(option.value)
            }}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-[color,opacity] duration-150 ${heightClass} ${
              selected ? 'text-base-content' : 'text-secondary-warm/80 hover:text-base-content'
            } ${itemDisabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'}`}
          >
            {option.icon ? (
              <StaticLucideIcon
                icon={option.icon}
                size={size === 'sm' ? 14 : 16}
                className={selected ? 'text-primary' : undefined}
              />
            ) : null}
            <span>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}
