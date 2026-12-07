import type { FixedLinkId } from './dto'

export interface PublicGameConfig {
  minecraftVersion: string
  fabricLoader: string
  requiredJavaMajor: number
  defaultMinMemoryMb: number
  defaultMaxMemoryMb: number
}

export interface FeaturedPackConfig {
  name: string
  version: string
  url: string | null
  sha256: string | null
  sizeBytes: number | null
}

export interface AuthlibInjectorConfig {
  version: string | null
  url: string | null
  sha256: string | null
}

export interface UpdateServiceConfig {
  baseUrl: string | null
  appId: string | null
  channel: string
}

export interface PublicConfig {
  app: {
    name: string
    appId: string
  }
  game: PublicGameConfig
  auth: {
    endpoint: string
    skinSiteUrl: string
  }
  servers: Array<{
    name: string
    ip: string
  }>
  featuredPack: FeaturedPackConfig
  authlibInjector: AuthlibInjectorConfig
  update: UpdateServiceConfig
  mirror: {
    baseUrl: string | null
  }
  links: Record<FixedLinkId, string | null>
}

export const PUBLIC_CONFIG: PublicConfig = {
  app: {
    name: 'Xianjian Client',
    appId: 'com.xauatmc.launcher'
  },
  game: {
    minecraftVersion: '26.2',
    fabricLoader: '0.19.5',
    requiredJavaMajor: 25,
    defaultMinMemoryMb: 1024,
    defaultMaxMemoryMb: 4096
  },
  auth: {
    endpoint: 'https://skin.xauatcraft.com/api/yggdrasil',
    skinSiteUrl: 'https://skin.xauatcraft.com'
  },
  servers: [
    { name: '仙建世界', ip: 'play.xauatcraft.com' },
    { name: '小游戏服', ip: 'minigame.xauatcraft.com' }
  ],
  featuredPack: {
    name: '仙建世界 8.1.0',
    version: '8.1.0',
    url: null,
    sha256: null,
    sizeBytes: null
  },
  authlibInjector: {
    version: null,
    url: null,
    sha256: null
  },
  update: {
    baseUrl: null,
    appId: null,
    channel: 'stable'
  },
  mirror: {
    baseUrl: 'https://bmclapi2.bangbang93.com'
  },
  links: {
    website: null,
    skinSite: 'https://skin.xauatcraft.com',
    qqGroup: null,
    feedback: null
  }
}

export const FIXED_LINK_IDS: FixedLinkId[] = ['website', 'skinSite', 'qqGroup', 'feedback']
