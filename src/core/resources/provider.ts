import type {
  InstallPlanRequest,
  ProviderCapabilities,
  ResourceKind,
  ResourceProjectDetail,
  ResourceProviderId,
  ResourceSearchQuery,
  ResourceSearchResult,
  ResourceVersionSummary
} from '../../shared/dto-capabilities'

export interface ProviderContext {
  fetchImpl: typeof fetch
  timeoutMs: number
  signal?: AbortSignal
  now: () => Date
  /** CurseForge needs this header; Modrinth never sees it. */
  apiKey?: string
}

export interface VersionFilter {
  gameVersion?: string
  loader?: string
}

/**
 * A provider adapter performs network calls only. Caching, availability and
 * offline fallback live in ResourceCatalog so every provider behaves alike.
 */
export interface ResourceProviderAdapter {
  readonly id: ResourceProviderId
  readonly label: string
  /** Whether the provider can serve requests with the supplied context. */
  available(context: ProviderContext): boolean
  caps(context: ProviderContext): ProviderCapabilities
  search(query: ResourceSearchQuery, context: ProviderContext): Promise<ResourceSearchResult>
  getProject(
    projectId: string,
    kind: ResourceKind,
    context: ProviderContext
  ): Promise<ResourceProjectDetail>
  listVersions(
    projectId: string,
    kind: ResourceKind,
    filter: VersionFilter,
    context: ProviderContext
  ): Promise<ResourceVersionSummary[]>
  getVersion(
    projectId: string,
    versionId: string,
    kind: ResourceKind,
    context: ProviderContext
  ): Promise<ResourceVersionSummary>
}

export interface ResourceCatalogOptions {
  providers: ResourceProviderAdapter[]
  fetchImpl: typeof fetch
  cacheDir: string
  timeoutMs: number
  curseforgeApiKey?: string
  signal?: AbortSignal
  now?: () => Date
  log?: (event: string, fields?: Record<string, string | number | boolean>) => void
}

export interface ResourceCatalogApi {
  capabilities(): ProviderCapabilities[]
  search(query: ResourceSearchQuery): Promise<ResourceSearchResult>
  getProject(
    provider: ResourceProviderId,
    projectId: string,
    kind: ResourceKind
  ): Promise<ResourceProjectDetail>
  listVersions(
    provider: ResourceProviderId,
    projectId: string,
    kind: ResourceKind,
    gameVersion?: string,
    loader?: string
  ): Promise<ResourceVersionSummary[]>
  getVersion(
    provider: ResourceProviderId,
    projectId: string,
    versionId: string,
    kind: ResourceKind
  ): Promise<ResourceVersionSummary>
}

export const PLANNED_PLAN_TTL_MS = 15 * 60 * 1000
export const MAX_DEPENDENCY_DEPTH = 8
export const MAX_DEPENDENCY_NODES = 64

export type { InstallPlanRequest }
