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
import { Button } from '../ui/button'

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
          {selectedProfile && loadingTextures ? (
            <p className="text-[13px] text-secondary-warm truncate">同步皮肤中…</p>
          ) : !selectedProfile && isLoggedIn && currentSession?.accountName ? (
            <p className="text-[13px] text-secondary-warm truncate">{currentSession.accountName}</p>
          ) : null}
        </div>

        <button
          type="button"
          data-tip="皮肤站"
          onClick={() => void execute('已打开皮肤站', () => window.api.app.openLink('skinSite'))}
          className="tip inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-secondary-warm hover:text-foreground surface-tint surface-tint-hover transition-[background-color,color] duration-150 cursor-pointer"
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
        {webglFailed ? (
          <div className="flex flex-col items-center gap-2 text-center px-4">
            <StaticLucideIcon icon={Sparkles} size={24} className="text-secondary-warm" />
            <p className="text-[13px] text-secondary-warm">暂不支持 3D 预览</p>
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
      <div className="space-y-3 pt-2">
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
            data-tip={capeDataUrl ? '切换披风显示' : '未佩戴披风'}
            onClick={() => setShowCape((value) => !value)}
            className={`tip inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] font-medium transition-[background-color,color] duration-150 ${
              capeDataUrl
                ? showCape
                  ? 'bg-[var(--xauat-pill-bg)] text-primary cursor-pointer'
                  : 'surface-tint text-secondary-warm hover:text-foreground cursor-pointer'
                : 'surface-tint text-secondary-warm opacity-50 cursor-not-allowed'
            }`}
          >
            <StaticLucideIcon icon={Flag} size={14} />
            <span>披风</span>
          </button>
        </div>

        {!isLoggedIn ? (
          <Button
            type="button"
            onClick={() => openOverlay('account')}
            className="w-full h-9 rounded-full text-[14px] font-medium gap-2"
          >
            <StaticLucideIcon icon={LogIn} size={16} />
            <span>登录账号</span>
          </Button>
        ) : null}
      </div>
    </GlassSheet>
  )
}
