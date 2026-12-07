import { randomUUID } from 'node:crypto'
import type { PlayerProfile, SessionSummary } from '../../shared/dto'
import { businessError, type BusinessError } from '../../shared/errors'
import type { YggdrasilProfile, YggdrasilSessionPayload } from './yggdrasil'
import { YggdrasilClient, YggdrasilError } from './yggdrasil'

export interface StoredAuthSession {
  schemaVersion: 1
  accessToken: string
  clientToken: string
  profiles: YggdrasilProfile[]
  selectedProfileId?: string
}

export interface CredentialStore {
  readonly secure: boolean
  load(): Promise<StoredAuthSession | undefined>
  save(session: StoredAuthSession): Promise<void>
  clear(): Promise<void>
}

export interface AuthServiceOptions {
  endpoint: string
  store?: CredentialStore | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export interface LaunchCredentials {
  accessToken: string
  clientToken: string
  profile: YggdrasilProfile
  profiles: YggdrasilProfile[]
}

const USERNAME_MAX = 64
const PASSWORD_MAX = 256

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseStoredSession(value: unknown): StoredAuthSession | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1) return undefined
  if (typeof value.accessToken !== 'string' || value.accessToken.length === 0) return undefined
  if (typeof value.clientToken !== 'string' || value.clientToken.length === 0) return undefined
  if (!Array.isArray(value.profiles)) return undefined
  const profiles: YggdrasilProfile[] = []
  for (const item of value.profiles) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string')
      return undefined
    profiles.push({ id: item.id, name: item.name })
  }
  const selected = value.selectedProfileId
  if (selected !== undefined && typeof selected !== 'string') return undefined
  return {
    schemaVersion: 1,
    accessToken: value.accessToken,
    clientToken: value.clientToken,
    profiles,
    ...(selected ? { selectedProfileId: selected } : {})
  }
}

function toPlayerProfiles(profiles: YggdrasilProfile[]): PlayerProfile[] {
  return profiles.map((profile) => ({ id: profile.id, name: profile.name }))
}

export class AuthService {
  private readonly client: YggdrasilClient
  private readonly store: CredentialStore | null
  private session: StoredAuthSession | undefined
  private storeHealthy: boolean

  constructor(options: AuthServiceOptions) {
    this.client = new YggdrasilClient(
      options.endpoint,
      options.fetchImpl ?? fetch,
      options.timeoutMs ?? 20_000
    )
    this.store = options.store ?? null
    this.storeHealthy = Boolean(options.store?.secure)
  }

  getSummary(): SessionSummary {
    const session = this.session
    if (!session) {
      return { profiles: [], valid: false, persistence: 'none' }
    }
    const selected = session.selectedProfileId
      ? session.profiles.find((profile) => profile.id === session.selectedProfileId)
      : undefined
    return {
      ...(selected ? { accountId: selected.id, accountName: selected.name } : {}),
      profiles: toPlayerProfiles(session.profiles),
      ...(selected ? { selectedProfileId: selected.id } : {}),
      valid: true,
      persistence: this.persistence()
    }
  }

  async login(username: string, password: string): Promise<SessionSummary> {
    const normalizedUsername = typeof username === 'string' ? username.trim() : ''
    if (normalizedUsername.length === 0 || normalizedUsername.length > USERNAME_MAX) {
      throw businessError('AUTH_INVALID_CREDENTIALS', { message: '请输入有效的账号。' })
    }
    if (typeof password !== 'string' || password.length === 0 || password.length > PASSWORD_MAX) {
      throw businessError('AUTH_INVALID_CREDENTIALS', { message: '请输入有效的密码。' })
    }
    const clientToken = randomUUID()
    let payload: YggdrasilSessionPayload
    try {
      payload = await this.client.authenticate(normalizedUsername, password, clientToken)
    } catch (error) {
      throw this.mapError(error, 'login')
    }
    this.session = {
      schemaVersion: 1,
      accessToken: payload.accessToken,
      clientToken: payload.clientToken,
      profiles: payload.profiles
    }
    const selection = this.resolveInitialSelection(payload)
    if (selection) this.session.selectedProfileId = selection
    await this.persist()
    if (payload.profiles.length === 0) {
      throw businessError('AUTH_PROFILE_REQUIRED', {
        message: '该账号还没有游戏角色，请先在皮肤站创建角色。',
        context: { reason: 'no-profile' }
      })
    }
    if (!this.session.selectedProfileId) {
      throw businessError('AUTH_PROFILE_REQUIRED', {
        message: '该账号有多个角色，请选择一个角色后再继续。',
        context: { reason: 'select-profile', profileCount: payload.profiles.length }
      })
    }
    return this.getSummary()
  }

  async selectProfile(profileId: string): Promise<SessionSummary> {
    if (!this.session) throw businessError('AUTH_SESSION_EXPIRED')
    if (typeof profileId !== 'string' || !/^[0-9a-f-]{32,36}$/i.test(profileId)) {
      throw businessError('AUTH_PROFILE_INVALID')
    }
    const profile = this.session.profiles.find((item) => item.id === profileId.toLowerCase())
    if (!profile) throw businessError('AUTH_PROFILE_INVALID')
    this.session.selectedProfileId = profile.id
    await this.persist()
    return this.getSummary()
  }

  async restore(): Promise<SessionSummary> {
    if (this.session) {
      return this.refreshIfNeeded()
    }
    if (!this.store?.secure || !this.storeHealthy) {
      return this.getSummary()
    }
    let stored: StoredAuthSession | undefined
    try {
      stored = await this.store.load()
    } catch {
      this.markStoreUnavailable()
      return this.getSummary()
    }
    if (!stored) return this.getSummary()
    const parsed = parseStoredSession(stored)
    if (!parsed) {
      await this.clearStore()
      return this.getSummary()
    }
    this.session = parsed
    return this.refreshIfNeeded()
  }

  async logout(): Promise<SessionSummary> {
    const session = this.session
    this.session = undefined
    if (session) {
      try {
        await this.client.invalidate(session.accessToken, session.clientToken)
      } catch {
        // Local sign-out must not depend on the auth server being reachable.
      }
    }
    await this.clearStore()
    return this.getSummary()
  }

  async ensureLaunchCredentials(): Promise<LaunchCredentials> {
    if (!this.session)
      throw businessError('AUTH_SESSION_EXPIRED', { message: '请先登录社团账号。' })
    let valid: boolean
    try {
      valid = await this.client.validate(this.session.accessToken, this.session.clientToken)
    } catch (error) {
      throw this.mapError(error, 'session')
    }
    if (!valid) {
      await this.refreshSession()
    }
    const profile = this.requireSelectedProfile()
    return {
      accessToken: this.session!.accessToken,
      clientToken: this.session!.clientToken,
      profile,
      profiles: [...this.session!.profiles]
    }
  }

  private async refreshIfNeeded(): Promise<SessionSummary> {
    if (!this.session) return this.getSummary()
    let valid: boolean
    try {
      valid = await this.client.validate(this.session.accessToken, this.session.clientToken)
    } catch (error) {
      throw this.mapError(error, 'session')
    }
    if (!valid) {
      await this.refreshSession()
    }
    return this.getSummary()
  }

  private async refreshSession(): Promise<void> {
    const session = this.session
    if (!session) throw businessError('AUTH_SESSION_EXPIRED')
    const selected = session.selectedProfileId
      ? session.profiles.find((profile) => profile.id === session.selectedProfileId)
      : undefined
    let payload: YggdrasilSessionPayload
    try {
      payload = await this.client.refresh(session.accessToken, session.clientToken, selected)
    } catch (error) {
      const mapped = this.mapError(error, 'session')
      if (mapped.code === 'AUTH_SESSION_EXPIRED') {
        this.session = undefined
        await this.clearStore()
      }
      throw mapped
    }
    const profiles = payload.profiles.length > 0 ? payload.profiles : session.profiles
    const selection = this.resolveInitialSelection({
      ...payload,
      profiles,
      ...(payload.profiles.length > 0 ? {} : { selectedProfileId: session.selectedProfileId })
    })
    this.session = {
      schemaVersion: 1,
      accessToken: payload.accessToken,
      clientToken: payload.clientToken,
      profiles
    }
    if (selection) this.session.selectedProfileId = selection
    await this.persist()
  }

  private resolveInitialSelection(payload: YggdrasilSessionPayload): string | undefined {
    if (payload.selectedProfileId) {
      const selected = payload.profiles.find((profile) => profile.id === payload.selectedProfileId)
      if (selected) return selected.id
    }
    if (payload.profiles.length === 1) return payload.profiles[0].id
    return undefined
  }

  private requireSelectedProfile(): YggdrasilProfile {
    const session = this.session
    if (!session) throw businessError('AUTH_SESSION_EXPIRED')
    if (session.selectedProfileId) {
      const selected = session.profiles.find((profile) => profile.id === session.selectedProfileId)
      if (selected) return selected
    }
    if (session.profiles.length === 1) {
      const only = session.profiles[0]
      session.selectedProfileId = only.id
      return only
    }
    throw businessError('AUTH_PROFILE_REQUIRED', {
      message: '请先选择一个游戏角色。',
      context: { reason: 'select-profile' }
    })
  }

  private persistence(): SessionSummary['persistence'] {
    if (!this.session) return 'none'
    return this.store?.secure && this.storeHealthy ? 'secure' : 'memory'
  }

  private markStoreUnavailable(): void {
    this.storeHealthy = false
  }

  private async persist(): Promise<void> {
    const store = this.store
    const session = this.session
    if (!store?.secure || !this.storeHealthy || !session) return
    try {
      await store.save({ ...session, profiles: [...session.profiles] })
    } catch {
      this.markStoreUnavailable()
    }
  }

  private async clearStore(): Promise<void> {
    const store = this.store
    if (!store?.secure) return
    try {
      await store.clear()
    } catch {
      this.markStoreUnavailable()
    }
  }

  private mapError(error: unknown, phase: 'login' | 'session'): BusinessError {
    if (error instanceof YggdrasilError) {
      if (error.kind === 'network') {
        return businessError('AUTH_NETWORK', {
          context: { phase, timedOut: error.timedOut }
        })
      }
      if (error.kind === 'http') {
        if (error.status === 400 || error.status === 401 || error.status === 403) {
          return phase === 'login'
            ? businessError('AUTH_INVALID_CREDENTIALS')
            : businessError('AUTH_SESSION_EXPIRED')
        }
        return businessError('AUTH_SERVER_ERROR', { context: { phase, status: error.status ?? 0 } })
      }
      return businessError('AUTH_SERVER_ERROR', { context: { phase, reason: 'contract' } })
    }
    return businessError('AUTH_SERVER_ERROR', { context: { phase, reason: 'unknown' } })
  }
}
