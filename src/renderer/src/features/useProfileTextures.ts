import { useEffect, useState } from 'react'
import type { ProfileTextures, SessionSummary } from '../../../shared/dto'

export interface ProfileTexturesState {
  textures: ProfileTextures | null
  avatarDataUrl: string | null
  loading: boolean
}

interface LoadedTexturesRecord {
  profileId: string
  textures: ProfileTextures | null
  avatarDataUrl: string | null
}

function cropSkinHeadDataUrl(skinDataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined' || typeof Image === 'undefined') {
      resolve(null)
      return
    }
    const image = new Image()
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 64
        canvas.height = 64
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          resolve(null)
          return
        }
        ctx.imageSmoothingEnabled = false
        const scale = Math.max(1, Math.floor(image.width / 64))
        ctx.drawImage(image, 8 * scale, 8 * scale, 8 * scale, 8 * scale, 0, 0, 64, 64)
        ctx.drawImage(image, 40 * scale, 8 * scale, 8 * scale, 8 * scale, 0, 0, 64, 64)
        resolve(canvas.toDataURL('image/png'))
      } catch {
        resolve(null)
      }
    }
    image.onerror = () => resolve(null)
    image.src = skinDataUrl
  })
}

export function useProfileTextures(session: SessionSummary | null): ProfileTexturesState {
  const [loaded, setLoaded] = useState<LoadedTexturesRecord | null>(null)

  const valid = Boolean(session?.valid)
  const profileId = valid ? session?.selectedProfileId : undefined
  const hasApi = typeof window.api?.auth?.getProfileTextures === 'function'

  useEffect(() => {
    if (!profileId || !hasApi) return

    let active = true

    void (async () => {
      try {
        const result = await window.api.auth.getProfileTextures(profileId)
        if (!active) return
        if (!result.ok) {
          setLoaded({ profileId, textures: null, avatarDataUrl: null })
          return
        }
        const head = result.value.skinDataUrl
          ? await cropSkinHeadDataUrl(result.value.skinDataUrl)
          : null
        if (!active) return
        setLoaded({ profileId, textures: result.value, avatarDataUrl: head })
      } catch {
        if (active) {
          setLoaded({ profileId, textures: null, avatarDataUrl: null })
        }
      }
    })()

    return () => {
      active = false
    }
  }, [profileId, hasApi])

  if (!profileId || !hasApi) {
    return { textures: null, avatarDataUrl: null, loading: false }
  }
  if (loaded?.profileId !== profileId) {
    return { textures: null, avatarDataUrl: null, loading: true }
  }
  return {
    textures: loaded.textures,
    avatarDataUrl: loaded.avatarDataUrl,
    loading: false
  }
}
