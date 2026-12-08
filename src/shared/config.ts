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
  /** Official build number paired with `version`; used to judge metadata updates. */
  buildNumber: number | null
  url: string | null
  sha256: string | null
  /** Official metadata endpoint used to detect newer builds; activation stays fixed. */
  metadataUrl: string | null
  /** Extra HTTPS sources tried after the official URL; empty until a mirror is verified. */
  mirrorUrls: string[]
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
    // Fixed trusted build. Source: official metadata
    // https://authlib-injector.yushi.moe/artifact/latest.json (build 56), whose
    // published SHA-256 was verified against the downloaded artifact.
    version: '1.2.8',
    buildNumber: 56,
    url: 'https://authlib-injector.yushi.moe/artifact/56/authlib-injector-1.2.8.jar',
    sha256: '9c7f4343e6c82034958ffb48c14a2cb0c85928be7283103ce17da00c6d5a7b10',
    metadataUrl: 'https://authlib-injector.yushi.moe/artifact/latest.json',
    // BMCLAPI documents a mirror base at
    // https://bmclapi2.bangbang93.com/mirrors/authlib-injector/, whose
    // artifact/latest.json is the entry to verify before enabling it. This
    // environment could not reach that host (TLS handshake failure), so no
    // mirror is enabled yet. A mirror URL is only acceptable after its metadata
    // and artifact match the fixed official SHA-256 above.
    mirrorUrls: []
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
    website: 'https://www.xauatcraft.com/',
    skinSite: 'https://skin.xauatcraft.com',
    qqGroup: '853274331',
    feedback: null
  }
}

export const FIXED_LINK_IDS: FixedLinkId[] = ['website', 'skinSite', 'qqGroup', 'feedback']
