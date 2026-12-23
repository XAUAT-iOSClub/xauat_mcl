import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Flag, Sparkles } from 'lucide'
import { IdleAnimation, SkinViewer, WalkingAnimation, WaveAnimation } from 'skinview3d'
import defaultAlexSkinUrl from '../../assets/skins/alex.png'
import defaultSteveSkinUrl from '../../assets/skins/steve.png'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { StaticLucideIcon } from '../ui/AppIcon'
import { SegmentedControl } from '../ui/SegmentedControl'

// 高刷屏隔帧渲染：60Hz→60、120Hz→60、144Hz→72 fps。
const MIN_FRAME_MS = 12.5

type PoseMode = 'idle' | 'walk' | 'wave'

const POSE_OPTIONS = [
  { value: 'idle', label: '站立' },
  { value: 'walk', label: '行走' },
  { value: 'wave', label: '挥手' }
] as const

export interface SkinCapeWidgetProps {
  skinDataUrl?: string | null
  capeDataUrl?: string | null
  model?: 'classic' | 'slim'
  loadingTextures?: boolean
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function SkinCapeWidget({
  skinDataUrl,
  capeDataUrl,
  model = 'classic',
  loadingTextures = false
}: SkinCapeWidgetProps): React.JSX.Element {
  const { session, execute } = useLauncherData()

  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const viewerRef = useRef<SkinViewer | null>(null)

  const [pose, setPose] = useState<PoseMode>('idle')
  const [showCape, setShowCape] = useState(true)
  const [webglFailed, setWebglFailed] = useState(false)

  const currentSession = session.value
  const selectedProfile = currentSession?.profiles.find(
    (profile) => profile.id === currentSession.selectedProfileId
  )

  const effectiveSkin = skinDataUrl || (model === 'slim' ? defaultAlexSkinUrl : defaultSteveSkinUrl)
  const effectiveCape = showCape && capeDataUrl ? capeDataUrl : null

  useEffect(() => {
    const canvas = canvasRef.current
    const stage = stageRef.current
    if (!canvas || !stage) return

    let viewer: SkinViewer | null = null
    try {
      const width = Math.max(160, Math.floor(stage.clientWidth))
      const height = Math.max(200, Math.floor(stage.clientHeight))
      viewer = new SkinViewer({
        canvas,
        width,
        height
      })
      viewer.fov = 40
      viewer.zoom = 0.78
      viewer.controls.enableRotate = true
      viewer.controls.enableZoom = false
      viewer.controls.enablePan = false
      viewer.playerObject.rotation.y = -0.24
      // 停用内置的逐帧循环，改由下方限帧循环驱动。
      viewer.renderPaused = true
      viewerRef.current = viewer
    } catch {
      queueMicrotask(() => setWebglFailed(true))
      return
    }

    const resize = (): void => {
      if (!viewer || !stage) return
      const width = Math.max(160, Math.floor(stage.clientWidth))
      const height = Math.max(200, Math.floor(stage.clientHeight))
      viewer.setSize(width, height)
    }

    let frame = 0
    let last = performance.now()
    const tick = (now: number): void => {
      frame = window.requestAnimationFrame(tick)
      const elapsed = now - last
      if (!viewer || elapsed < MIN_FRAME_MS) return
      last = now
      viewer.animation?.update(viewer.playerObject, Math.min(elapsed, 100) / 1000)
      viewer.controls.update()
      viewer.render()
    }
    frame = window.requestAnimationFrame(tick)

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => resize())
      observer.observe(stage)
    }

    return () => {
      window.cancelAnimationFrame(frame)
      observer?.disconnect()
      viewer?.dispose()
      viewerRef.current = null
    }
  }, [])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    const skinModel = model === 'slim' ? 'slim' : 'default'
    void viewer.loadSkin(effectiveSkin, { model: skinModel }).catch(() => {
      void viewer.loadSkin(defaultSteveSkinUrl, { model: 'default' }).catch(() => undefined)
    })
  }, [effectiveSkin, model])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    if (effectiveCape) {
      void viewer.loadCape(effectiveCape).catch(() => {
        viewer.resetCape()
      })
    } else {
      viewer.resetCape()
    }
  }, [effectiveCape])

  useEffect(() => {
    const viewer = viewerRef.current
    if (!viewer) return
    const animation =
      pose === 'walk'
        ? new WalkingAnimation()
        : pose === 'wave'
          ? new WaveAnimation('right')
          : new IdleAnimation()
    animation.speed = pose === 'walk' ? 0.85 : 0.75
    animation.paused = prefersReducedMotion()
    viewer.animation = animation
  }, [pose])

  return (
    <div className="relative flex h-full min-h-0 flex-col items-center justify-end">
      {/* 开放式 3D 角色立绘，直接融入壁纸场景 */}
      <div
        ref={stageRef}
        className="relative flex h-[clamp(220px,46vh,340px)] w-full items-center justify-center overflow-visible"
      >
        {webglFailed ? (
          <div className="glass-widget flex flex-col items-center gap-2 px-5 py-4 text-center">
            <StaticLucideIcon icon={Sparkles} size={22} className="text-secondary-warm" />
            <p className="text-[13px] text-secondary-warm">暂不支持 3D 预览</p>
          </div>
        ) : (
          <>
            <div
              aria-hidden="true"
              className="character-ground-shadow pointer-events-none absolute bottom-3 left-1/2 h-6 w-24 -translate-x-1/2 rounded-full blur-[2px]"
            />
            <canvas
              ref={canvasRef}
              aria-label="3D 玩家皮肤与披风预览"
              className="relative z-10 h-full w-full cursor-grab active:cursor-grabbing"
            />
          </>
        )}

        {selectedProfile && loadingTextures ? (
          <span className="glass-dock pointer-events-none absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-full px-3 py-1 text-[12px] text-secondary-warm whitespace-nowrap">
            同步皮肤中…
          </span>
        ) : null}
      </div>

      {/* 底部轻盈悬浮姿势与皮肤工具胶囊 */}
      <div className="glass-dock relative z-20 mt-1 flex items-center gap-1.5 rounded-full p-1.5">
        <SegmentedControl
          size="sm"
          ariaLabel="角色预览动作"
          options={POSE_OPTIONS}
          value={pose}
          onChange={setPose}
        />

        <button
          type="button"
          disabled={!capeDataUrl}
          aria-label={capeDataUrl ? (showCape ? '隐藏披风' : '显示披风') : '未佩戴披风'}
          data-tip={capeDataUrl ? (showCape ? '隐藏披风' : '显示披风') : '未佩戴披风'}
          onClick={() => setShowCape((value) => !value)}
          className={`tip flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-[background-color,color] duration-150 ${
            capeDataUrl
              ? showCape
                ? 'bg-[var(--xauat-pill-bg)] text-primary cursor-pointer'
                : 'surface-tint text-secondary-warm hover:text-foreground cursor-pointer'
              : 'surface-tint text-secondary-warm opacity-45 cursor-not-allowed'
          }`}
        >
          <StaticLucideIcon icon={Flag} size={14} />
        </button>

        <button
          type="button"
          aria-label="打开皮肤站"
          data-tip="打开皮肤站"
          onClick={() => void execute('已打开皮肤站', () => window.api.app.openLink('skinSite'))}
          className="tip flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-secondary-warm surface-tint surface-tint-hover hover:text-foreground transition-[background-color,color] duration-150 cursor-pointer"
        >
          <StaticLucideIcon icon={ExternalLink} size={14} />
        </button>
      </div>
    </div>
  )
}
