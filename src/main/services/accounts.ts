import { join } from 'node:path'
import type {
  AccountSummary,
  AuthProviderStatus,
  DeviceCodeChallenge,
  IssuerSummary,
  LoginPollResult
} from '../../shared/dto-capabilities'
import { businessError } from '../../shared/errors'
import {
  AccountStore,
  type MicrosoftUnifiedAccount,
  type SecureJsonStore,
  type UnifiedAccount,
  type YggdrasilAccountSession
} from '../../core/auth/accounts'
import { BUILTIN_COMMUNITY_ISSUER_ID, IssuerStore } from '../../core/auth/issuers'
import {
  MicrosoftAuthProvider,
  type MicrosoftAccountSession
} from '../../core/auth/microsoft'
import type { CredentialStore, StoredAuthSession } from '../../core/auth/service'
import { YggdrasilClient, YggdrasilError } from '../../core/auth/yggdrasil'

export interface LaunchIdentity {
  accessToken: string
  clientToken: string
  profile: { id: string; name: string }
  profiles: Array<{ id: string; name: string }>
  userType: 'mojang' | 'msa'
  /** Issuer endpoint for authlib-injector; absent for Microsoft accounts. */
  yggdrasilServer?: string
}

export interface AccountServiceOptions {
  dataRoot: string
  store: SecureJsonStore
  legacyCredentials?: CredentialStore | null
  microsoftClientId?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  log?: (event: string, fields?: Record<string, unknown>) => void
}

const REFRESH_MARGIN_MS = 60_000

function mapYggdrasilError(error: unknown): never {
  if (error instanceof YggdrasilError) {
    if (error.kind === 'network' || error.timedOut) {
      throw businessError('AUTH_NETWORK', { retryable: true })
    }
    throw businessError('AUTH_SERVER_ERROR', {
      context: error.status ? { status: error.status } : undefined
    })
  }
  throw error
}

/**
 * Owns the unified account envelope, issuer registry and Microsoft device flow.
 * Tokens stay in the main process: DTOs only expose summaries.
 */
export class AccountService {
  private readonly accounts: AccountStore
  private readonly issuers: IssuerStore
  private readonly microsoft: MicrosoftAuthProvider
  private readonly legacyCredentials?: CredentialStore | null
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly log?: AccountServiceOptions['log']
  private issuerCounts = new Map<string, number>()

  constructor(options: AccountServiceOptions) {
    this.accounts = new AccountStore(options.store)
    this.microsoft = new MicrosoftAuthProvider({
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      clientId: options.microsoftClientId ?? null,
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {})
    })
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs = options.timeoutMs ?? 20_000
    this.legacyCredentials = options.legacyCredentials
    this.log = options.log
    this.issuers = new IssuerStore(join(options.dataRoot, 'issuers.json'), {
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      accountCounts: (issuerId) => this.issuerCounts.get(issuerId) ?? 0
    })
  }

  async initialize(): Promise<void> {
    const result = await this.accounts.load()
    for (const warning of result.warnings) {
      this.log?.('accounts.warning', { code: warning.code })
    }
    if (result.accounts.length === 0) {
      await this.importLegacySessions()
    }
  }

  /** Persists the session the legacy community login just made active. */
  async syncLegacyActiveSession(): Promise<void> {
    if (!this.legacyCredentials) return
    let legacy: StoredAuthSession | undefined
    try {
      legacy = await this.legacyCredentials.load()
    } catch {
      return
    }
    if (!legacy) return
    await this.upsertLegacySession(legacy)
  }

  async clearActive(): Promise<void> {
    await this.accounts.clearActive()
  }

  private async importLegacySessions(): Promise<void> {
    if (!this.legacyCredentials) return
    let legacy: StoredAuthSession | undefined
    try {
      legacy = await this.legacyCredentials.load()
    } catch {
      return
    }
    if (!legacy) return
    for (const session of legacy.savedAccounts ?? []) {
      await this.upsertLegacySession(session)
    }
    await this.upsertLegacySession(legacy)
  }

  private async upsertLegacySession(session: StoredAuthSession): Promise<void> {
    const remoteId = session.selectedProfileId ?? session.profiles[0]?.id
    if (!remoteId || typeof session.accessToken !== 'string') return
    try {
      await this.accounts.upsertYggdrasil({
        issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
        uuid: remoteId,
        accessToken: session.accessToken,
        clientToken: session.clientToken,
        profiles: session.profiles,
        ...(session.selectedProfileId ? { selectedProfileId: session.selectedProfileId } : {})
      })
    } catch {
      // Legacy rows that no longer validate must not block startup.
    }
  }

  listProviders(): AuthProviderStatus[] {
    return [
      {
        id: 'yggdrasil',
        label: '社区 / Yggdrasil 认证',
        available: true
      },
      this.microsoft.getStatus()
    ]
  }

  async listIssuers(): Promise<IssuerSummary[]> {
    this.issuerCounts = await this.accounts.countByIssuer()
    return this.issuers.list()
  }

  async addIssuer(url: string): Promise<IssuerSummary> {
    return this.issuers.add({ url })
  }

  async removeIssuer(issuerId: string): Promise<IssuerSummary[]> {
    const counts = await this.accounts.countByIssuer()
    if ((counts.get(issuerId) ?? 0) > 0) {
      throw businessError('AUTH_ISSUER_INVALID', {
        message: '该认证服务器下仍有关联账号，请先移除账号。'
      })
    }
    await this.issuers.remove(issuerId)
    this.issuerCounts = await this.accounts.countByIssuer()
    return this.issuers.list()
  }

  async listAccounts(): Promise<AccountSummary[]> {
    return this.accounts.list()
  }

  async selectAccount(accountKey: string): Promise<AccountSummary[]> {
    await this.accounts.setActive(accountKey)
    return this.accounts.list()
  }

  async removeAccount(accountKey: string): Promise<AccountSummary[]> {
    await this.accounts.remove(accountKey)
    return this.accounts.list()
  }

  async beginDeviceLogin(): Promise<DeviceCodeChallenge> {
    const status = this.microsoft.getStatus()
    if (!status.available) {
      throw (
        status.reason ??
        businessError('AUTH_PROVIDER_UNAVAILABLE', { message: 'Microsoft 登录尚未配置。' })
      )
    }
    return this.microsoft.beginDeviceCode()
  }

  async pollDeviceLogin(operationId: string): Promise<LoginPollResult> {
    const result = await this.microsoft.pollDeviceCode(operationId)
    if (result.status !== 'completed') return result
    const session = this.microsoft.takeSession(operationId)
    if (!session) {
      throw businessError('AUTH_OPERATION_NOT_FOUND')
    }
    const summary = await this.accounts.upsertMicrosoft(session)
    await this.accounts.setActive(summary.key)
    const accounts = await this.accounts.list()
    const account = accounts.find((entry) => entry.key === summary.key)
    this.log?.('accounts.microsoft-linked', { accountId: summary.key })
    return account ? { status: 'completed', account } : result
  }

  cancelLogin(operationId: string): void {
    this.microsoft.cancel(operationId)
  }

  /**
   * Resolves the identity used for the next launch. Returns undefined when no
   * unified account is active so the legacy community session keeps working.
   */
  async resolveLaunchIdentity(accountRef?: string): Promise<LaunchIdentity | undefined> {
    let account: UnifiedAccount | undefined
    if (accountRef !== undefined) {
      account = await this.accounts.findByRef(accountRef)
      if (!account) {
        throw businessError('AUTH_PROFILE_INVALID', {
          message: '实例指定的账号不可用，请在实例设置中重新选择账号。'
        })
      }
    } else {
      const active = await this.accounts.active()
      if (!active) return undefined
      account = await this.accounts.findByRef(active.key)
    }
    if (!account) return undefined
    if (account.provider === 'microsoft') {
      return this.microsoftIdentity(account)
    }
    return this.yggdrasilIdentity(account)
  }

  private async microsoftIdentity(account: MicrosoftUnifiedAccount): Promise<LaunchIdentity> {
    let session: MicrosoftAccountSession = account.session
    const minecraftExpiry = Date.parse(session.minecraft.expiresAt)
    const needsRefresh =
      !Number.isFinite(minecraftExpiry) || minecraftExpiry - Date.now() <= REFRESH_MARGIN_MS
    if (needsRefresh) {
      const refreshed = await this.microsoft.refresh(session)
      await this.accounts.updateMinecraftSession(account.id, refreshed)
      session = refreshed
    }
    return {
      accessToken: session.minecraft.accessToken,
      clientToken: `msa-${session.minecraft.uuid}`,
      profile: { id: session.minecraft.uuid, name: session.minecraft.name },
      profiles: [{ id: session.minecraft.uuid, name: session.minecraft.name }],
      userType: 'msa'
    }
  }

  private async yggdrasilIdentity(account: UnifiedAccount): Promise<LaunchIdentity> {
    if (account.provider !== 'yggdrasil') {
      throw businessError('AUTH_PROFILE_INVALID')
    }
    const issuer = await this.issuers.get(account.issuerId)
    const session = account.session
    const selected = session.selectedProfileId
      ? session.profiles.find((profile) => profile.id === session.selectedProfileId)
      : session.profiles.length === 1
        ? session.profiles[0]
        : undefined
    if (!selected) {
      throw businessError('AUTH_PROFILE_REQUIRED')
    }
    const client = new YggdrasilClient(issuer.url, this.fetchImpl, this.timeoutMs)
    let accessToken = session.accessToken
    let clientToken = session.clientToken
    let profiles = session.profiles
    let valid: boolean
    try {
      valid = await client.validate(accessToken, clientToken)
    } catch (error) {
      mapYggdrasilError(error)
    }
    if (!valid) {
      try {
        const payload = await client.refresh(accessToken, clientToken, selected)
        accessToken = payload.accessToken
        clientToken = payload.clientToken
        profiles = payload.profiles.length > 0 ? payload.profiles : session.profiles
        const selectedProfileId = payload.selectedProfileId ?? selected.id
        const nextSession: YggdrasilAccountSession = {
          schemaVersion: 1,
          accessToken,
          clientToken,
          profiles,
          ...(profiles.some((profile) => profile.id === selectedProfileId)
            ? { selectedProfileId }
            : {})
        }
        await this.accounts.updateYggdrasilSession(account.id, nextSession)
        const refreshed = profiles.find((profile) => profile.id === selectedProfileId)
        if (refreshed) {
          return {
            accessToken,
            clientToken,
            profile: { id: refreshed.id, name: refreshed.name },
            profiles,
            userType: 'mojang',
            yggdrasilServer: issuer.url
          }
        }
      } catch (error) {
        if (error instanceof YggdrasilError) mapYggdrasilError(error)
        throw error
      }
    }
    return {
      accessToken,
      clientToken,
      profile: { id: selected.id, name: selected.name },
      profiles,
      userType: 'mojang',
      yggdrasilServer: issuer.url
    }
  }

  dispose(): void {
    this.microsoft.dispose()
  }
}
