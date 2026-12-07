import { useCallback, useEffect, useRef, useState } from 'react'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'

interface TourStep {
  /** 对应元素上的 data-tour 属性；缺省时为居中的欢迎卡片。 */
  target?: string
  title: string
  body: string
}

const TOUR_STEPS: readonly TourStep[] = [
  {
    title: '欢迎来到仙建世界',
    body: '只需几步，就能完成账号登录、整合包安装并进入服务器。接下来带你认识各个入口。'
  },
  {
    target: 'account',
    title: '登录你的社团账号',
    body: '点击这里使用皮肤站账号登录并选择游戏角色。支持添加多个账号，随时切换。'
  },
  {
    target: 'nav',
    title: '版本与整合包',
    body: '在「版本与整合包」导入社团 .mrpack 整合包或新建 MC 版本；Java、下载源等选项在「设置」中。'
  },
  {
    target: 'launch',
    title: '一键启动游戏',
    body: '准备就绪后点击这里启动。右键该按钮，或点击上方的小箭头，可以快速切换实例。'
  },
  {
    target: 'tab-settings',
    title: '随时重新查看引导',
    body: '想再看一遍？前往「设置 → 诊断与更新」，即可重新打开这份新手引导。'
  }
]

const SPOTLIGHT_PADDING = 8
const TOOLTIP_WIDTH = 328
const VIEWPORT_MARGIN = 16

interface TargetRect {
  top: number
  left: number
  width: number
  height: number
}

function measureTarget(target: string | undefined): TargetRect | null {
  if (!target) return null
  const element = document.querySelector<HTMLElement>(`[data-tour="${target}"]`)
  if (!element) return null
  const rect = element.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) return null
  return { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
}

function TourOverlay(): React.JSX.Element {
  const { finishTour } = useUiPreferences()
  const [index, setIndex] = useState(0)
  const [rect, setRect] = useState<TargetRect | null>(null)
  const primaryRef = useRef<HTMLButtonElement | null>(null)

  const step = TOUR_STEPS[index]
  const isFirst = index === 0
  const isLast = index === TOUR_STEPS.length - 1

  const measure = useCallback(() => setRect(measureTarget(step.target)), [step.target])

  useEffect(() => {
    const frame = window.requestAnimationFrame(measure)
    window.addEventListener('resize', measure)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', measure)
    }
  }, [measure])

  useEffect(() => {
    primaryRef.current?.focus()
  }, [index])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') finishTour()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [finishTour])

  const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth
  const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight

  const tooltipStyle: React.CSSProperties = { width: TOOLTIP_WIDTH }
  let caretLeft: number | null = null
  let caretOnTop = false

  if (rect) {
    const centerX = rect.left + rect.width / 2
    const left = Math.min(
      Math.max(centerX - TOOLTIP_WIDTH / 2, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, viewportWidth - TOOLTIP_WIDTH - VIEWPORT_MARGIN)
    )
    tooltipStyle.left = left
    caretLeft = Math.min(Math.max(centerX - left - 7, 20), TOOLTIP_WIDTH - 34)
    const spaceAbove = rect.top - SPOTLIGHT_PADDING
    if (spaceAbove > 220) {
      tooltipStyle.bottom = viewportHeight - rect.top + SPOTLIGHT_PADDING + 14
    } else {
      tooltipStyle.top = rect.top + rect.height + SPOTLIGHT_PADDING + 14
      caretOnTop = true
    }
  } else {
    tooltipStyle.left = Math.max(VIEWPORT_MARGIN, (viewportWidth - TOOLTIP_WIDTH) / 2)
    tooltipStyle.top = Math.max(VIEWPORT_MARGIN, viewportHeight / 2 - 110)
  }

  return (
    <div className="fixed inset-0 z-[80]" data-testid="guided-tour">
      {/* 拦截底层点击 */}
      <div className="absolute inset-0" aria-hidden="true" />

      {rect ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-[18px] border-2 border-[var(--color-primary)] transition-[top,left,width,height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{
            top: rect.top - SPOTLIGHT_PADDING,
            left: rect.left - SPOTLIGHT_PADDING,
            width: rect.width + SPOTLIGHT_PADDING * 2,
            height: rect.height + SPOTLIGHT_PADDING * 2,
            boxShadow: '0 0 0 9999px rgba(0, 0, 0, 0.52)'
          }}
        />
      ) : (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-black/52" />
      )}

      <div
        role="dialog"
        aria-modal="true"
        aria-label="新手引导"
        className="glass-popover absolute p-5 text-base-content"
        style={tooltipStyle}
      >
        {caretLeft !== null ? (
          <span
            aria-hidden="true"
            className={`absolute h-3.5 w-3.5 rotate-45 border bg-[var(--xauat-popover-bg)] border-[var(--xauat-border-subtle)] ${
              caretOnTop
                ? '-top-[8px] border-b-0 border-r-0'
                : '-bottom-[8px] border-l-0 border-t-0'
            }`}
            style={{ left: caretLeft }}
          />
        ) : null}

        <div className="text-[12px] font-semibold tabular-nums text-secondary-warm">
          {index + 1} / {TOUR_STEPS.length}
        </div>
        <h2 className="mt-1 text-[19px] font-semibold tracking-tight">{step.title}</h2>
        <p className="mt-1.5 text-[14px] leading-[1.5] text-secondary-warm">{step.body}</p>

        <div className="mt-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={finishTour}
            className="cursor-pointer text-[13px] font-semibold text-secondary-warm hover:text-base-content"
          >
            跳过
          </button>
          <div className="flex items-center gap-2">
            {!isFirst ? (
              <button
                type="button"
                onClick={() => setIndex((current) => Math.max(0, current - 1))}
                className="btn btn-sm btn-ghost surface-tint h-9 min-h-0 rounded-full px-4 text-[14px] font-medium"
              >
                上一步
              </button>
            ) : null}
            <button
              ref={primaryRef}
              type="button"
              onClick={() => {
                if (isLast) finishTour()
                else setIndex((current) => current + 1)
              }}
              className="btn btn-primary btn-sm h-9 min-h-0 rounded-full px-5 text-[14px] font-medium"
            >
              {isLast ? '完成' : isFirst ? '开始引导' : '下一步'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

export function GuidedTour(): React.JSX.Element | null {
  const { tourOpen } = useUiPreferences()
  return tourOpen ? <TourOverlay /> : null
}
