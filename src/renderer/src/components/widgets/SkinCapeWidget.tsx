import { useEffect, useRef, useState } from 'react'
import { ExternalLink, Flag, LogIn, Sparkles } from 'lucide'
import { IdleAnimation, SkinViewer, WalkingAnimation, WaveAnimation } from 'skinview3d'
import defaultAlexSkinUrl from '../../assets/skins/alex.png'
import defaultSteveSkinUrl from '../../assets/skins/steve.png'
import { useLauncherData } from '../../contexts/LauncherDataContext'
import { useUiPreferences } from '../../contexts/UiPreferencesContext'
import { StaticLucideIcon } from '../ui/AppIcon'
import { GlassSheet } from '../ui/GlassSheet'
import { SegmentedControl } from '../ui/SegmentedControl'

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
  const { openOverlay } = useUiPreferences()

  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const viewerRef = useRef<SkinViewer | null>(null)

  const [pose, setPose] = useState<PoseMode>('idle')
  const [showCape, setShowCape] = useState(true)
  const [webglFailed, setWebglFailed] = useState(false)

  const currentSession = session.value
  const isLoggedIn = Boolean(currentSession?.valid && currentSession.accountName)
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
      const width = Math.max(200, Math.floor(stage.clientWidth))
      const height = Math.max(240, Math.floor(stage.clientHeight))
      viewer = new SkinViewer({
        canvas,
        width,
        height
      })
      viewer.fov = 42
      viewer.zoom = 0.88
      viewer.controls.enableRotate = true
      viewer.controls.enableZoom = false
      viewer.controls.enablePan = false
      viewer.playerObject.rotation.y = 0.32
      viewerRef.current = viewer
    } catch {
      queueMicrotask(() => setWebglFailed(true))
      return
    }

    const resize = (): void => {
      if (!viewer || !stage) return
      const width = Math.max(200, Math.floor(stage.clientWidth))
      const height = Math.max(240, Math.floor(stage.clientHeight))
      viewer.setSize(width, height)
    }

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => resize())
      observer.observe(stage)
    }

    return () => {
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
    <GlassSheet
      variant="widget"
      className="flex h-full min-h-0 flex-col justify-between overflow-hidden p-5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[16px] font-semibold tracking-tight truncate">
            {selectedProfile ? selectedProfile.name : isLoggedIn ? '请选择角色' : '访客预览'}
          </h2>
          <p className="text-[13px] text-secondary-warm truncate">
            {selectedProfile
              ? loadingTextures
                ? '正在同步社团皮肤与披风…'
                : '拖拽 360° 旋转查看角色'
              : isLoggedIn
                ? `账号 ${currentSession?.accountName}`
                : '登录社团账号以展示你的角色'}
          </p>
        </div>

        <button
          type="button"
          title="前往皮肤站管理皮肤与披风"
          onClick={() => void execute('已打开皮肤站', () => window.api.app.openLink('skinSite'))}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[10px] px-2.5 text-[13px] font-medium text-secondary-warm hover:text-base-content surface-tint surface-tint-hover transition-[background-color,color] duration-150 cursor-pointer"
        >
          <span>皮肤站</span>
          <StaticLucideIcon icon={ExternalLink} size={13} />
        </button>
      </div>

      {/* 3D Character Stage */}
      <div
        ref={stageRef}
        className="relative my-2 flex flex-1 min-h-[220px] items-center justify-center overflow-hidden"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-3 left-1/2 h-10 w-44 -translate-x-1/2 rounded-full blur-xl"
          style={{
            background:
              'radial-gradient(ellipse at center, rgba(180,123,62,0.32) 0%, rgba(180,123,62,0) 72%)'
          }}
        />
        {webglFailed ? (
          <div className="flex flex-col items-center gap-2 text-center px-4">
            <div className="flex h-16 w-16 items-center justify-center rounded-[18px] surface-tint text-primary">
              <StaticLucideIcon icon={Sparkles} size={28} />
            </div>
            <p className="text-[13px] text-secondary-warm">
              当前环境不支持 3D 画布，已保留角色信息展示
            </p>
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            aria-label="3D 玩家皮肤与披风预览"
            className="h-full w-full cursor-grab active:cursor-grabbing"
          />
        )}
      </div>

      {/* Micro Controls & Login CTA */}
      <div className="space-y-3 pt-2 border-t divider-warm">
        <div className="flex items-center justify-between gap-2">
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
            title={capeDataUrl ? '切换披风显示' : '当前角色未佩戴披风'}
            onClick={() => setShowCape((value) => !value)}
            className={`inline-flex h-8 items-center gap-1.5 rounded-[10px] px-2.5 text-[13px] font-medium border transition-[background-color,color,border-color] duration-150 ${
              capeDataUrl
                ? showCape
                  ? 'border-[var(--xauat-pill-border)] bg-[var(--xauat-pill-bg)] text-base-content cursor-pointer'
                  : 'border-transparent surface-tint text-secondary-warm hover:text-base-content cursor-pointer'
                : 'border-transparent surface-tint text-secondary-warm opacity-50 cursor-not-allowed'
            }`}
          >
            <StaticLucideIcon icon={Flag} size={14} />
            <span>披风</span>
          </button>
        </div>

        {!isLoggedIn ? (
          <button
            type="button"
            onClick={() => openOverlay('account')}
            className="btn btn-primary w-full h-9 min-h-0 rounded-[12px] text-[14px] font-medium gap-2"
          >
            <StaticLucideIcon icon={LogIn} size={16} />
            <span>登录查看你的皮肤</span>
          </button>
        ) : null}
      </div>
    </GlassSheet>
  )
}
