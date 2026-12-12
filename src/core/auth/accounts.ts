import { createHash } from 'node:crypto'
import type { AccountSummary, AuthProviderId } from '../../shared/dto-capabilities'
import { businessError, type BusinessError } from '../../shared/errors'
import { hasControlChars } from '../../shared/paths'
import type { YggdrasilProfile } from './yggdrasil'
import type { StoredAccountSession } from './service'
import { BUILTIN_COMMUNITY_ISSUER_ID } from './issuers'
import { parseMicrosoftAccountSession, type MicrosoftAccountSession } from './microsoft'

export const ACCOUNTS_SCHEMA_VERSION = 1

const MAX_TOKEN_LENGTH = 16_384
const MAX_ACCOUNT_NAME = 64
const ISSUER_ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/
const DASHED_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const UUID_PATTERN = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i
const UNNAMED_ACCOUNT = '未命名账号'

/**
 * Minimal blob store implemented by the main process on top of safeStorage.
 * `secure` is false when the OS keychain backend is unavailable; the store
 * still keeps values in memory for the current session.
 */
export interface SecureJsonStore {
  readonly secure: boolean
  read(): Promise<unknown | undefined>
  write(value: unknown): Promise<void>
  clear(): Promise<void>
}

export interface YggdrasilAccountSession {
  schemaVersion: 1
  accessToken: string
  clientToken: string
  profiles: YggdrasilProfile[]
  selectedProfileId?: string
}

interface UnifiedAccountCommon {
  id: string
  name: string
  remoteId: string
  createdAt: string
  updatedAt: string
  skins?: unknown
}

export interface YggdrasilUnifiedAccount extends UnifiedAccountCommon {
  provider: 'yggdrasil'
  issuerId: string
  session: YggdrasilAccountSession
}

export interface MicrosoftUnifiedAccount extends UnifiedAccountCommon {
  provider: 'microsoft'
  session: MicrosoftAccountSession
}

export type UnifiedAccount = YggdrasilUnifiedAccount | MicrosoftUnifiedAccount

export interface AccountsEnvelope {
  schemaVersion: 1
  activeId?: string
  accounts: UnifiedAccount[]
}

export interface YggdrasilAccountInput {
  issuerId: string
  name?: string
  uuid: string
  accessToken: string
  clientToken: string
  profiles?: YggdrasilProfile[]
  selectedProfileId?: string
  skins?: unknown
}

export interface LaunchProfile {
  provider: AuthProviderId
  accessToken: string
  uuid: string
  name: string
  issuerId?: string
  userType: 'mojang' | 'msa'
  xuid?: string
}

export interface AccountsLoadResult {
  accounts: AccountSummary[]
  activeId?: string
  readOnly: boolean
  warnings: BusinessError[]
}

export interface AccountStoreOptions {
  now?: () => Date
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nowOf(options: AccountStoreOptions): Date {
  const value = options.now ? options.now() : new Date()
  return Number.isNaN(value.getTime()) ? new Date() : value
}

function uuidKey(value: string): string {
  return value.replace(/-/g, '').toLowerCase()
}

function normalizeUuid(value: unknown): string | undefined {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) return undefined
  return value.toLowerCase()
}

function isValidName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_ACCOUNT_NAME &&
    !hasControlChars(value)
  )
}

function validIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function validToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TOKEN_LENGTH &&
    !hasControlChars(value)
  )
}

function parseProfileList(value: unknown): YggdrasilProfile[] | undefined {
  if (!Array.isArray(value)) return undefined
  const profiles: YggdrasilProfile[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) return undefined
    const id = normalizeUuid(item.id)
    if (!id || !isValidName(item.name)) return undefined
    if (seen.has(id)) continue
    seen.add(id)
    profiles.push({ id, name: item.name })
  }
  return profiles
}

function parseYggdrasilSession(value: unknown): YggdrasilAccountSession | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1) return undefined
  if (!validToken(value.accessToken) || !validToken(value.clientToken)) return undefined
  const profiles = parseProfileList(value.profiles)
  if (!profiles) return undefined
  let selectedProfileId: string | undefined
  if (value.selectedProfileId !== undefined) {
    const selected = normalizeUuid(value.selectedProfileId)
    if (selected && profiles.some((profile) => profile.id === selected)) {
      selectedProfileId = selected
    }
  }
  return {
    schemaVersion: 1,
    accessToken: value.accessToken,
    clientToken: value.clientToken,
    profiles,
    ...(selectedProfileId ? { selectedProfileId } : {})
  }
}

function hashUuid(seed: string): string {
  const hex = createHash('sha256').update(seed).digest('hex').slice(0, 32).split('')
  hex[12] = '5'
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(
    16,
    20
  )}-${value.slice(20, 32)}`
}

/** Stable local account id derived from provider + issuer + remote identity. */
function accountIdFor(
  provider: AuthProviderId,
  issuerId: string | undefined,
  remoteId: string
): string {
  return hashUuid(`${provider}|${issuerId ?? ''}|${uuidKey(remoteId)}`)
}

function compositeKey(
  provider: AuthProviderId,
  issuerId: string | undefined,
  remoteId: string
): string {
  return `${provider}|${issuerId ?? ''}|${uuidKey(remoteId)}`
}

function accountCompositeKey(account: UnifiedAccount): string {
  return compositeKey(
    account.provider,
    account.provider === 'yggdrasil' ? account.issuerId : undefined,
    account.remoteId
  )
}

function cloneAccount(account: UnifiedAccount): UnifiedAccount {
  if (account.provider === 'microsoft') {
    return {
      ...account,
      session: {
        microsoft: { ...account.session.microsoft },
        minecraft: { ...account.session.minecraft },
        ...(account.session.xuid ? { xuid: account.session.xuid } : {}),
        ...(account.session.userHash ? { userHash: account.session.userHash } : {})
      }
    }
  }
  return {
    ...account,
    session: {
      schemaVersion: 1,
      accessToken: account.session.accessToken,
      clientToken: account.session.clientToken,
      profiles: account.session.profiles.map((profile) => ({ ...profile })),
      ...(account.session.selectedProfileId
        ? { selectedProfileId: account.session.selectedProfileId }
        : {})
    }
  }
}

function cloneEnvelope(envelope: AccountsEnvelope): AccountsEnvelope {
  return {
    schemaVersion: 1,
    ...(envelope.activeId ? { activeId: envelope.activeId } : {}),
    accounts: envelope.accounts.map((account) => cloneAccount(account))
  }
}

function emptyEnvelope(): AccountsEnvelope {
  return { schemaVersion: 1, accounts: [] }
}

function parseAccount(value: unknown): UnifiedAccount | undefined {
  if (!isRecord(value) || !isValidName(value.name)) return undefined
  if (typeof value.id !== 'string' || !DASHED_UUID_PATTERN.test(value.id)) return undefined
  if (!validIsoDate(value.createdAt) || !validIsoDate(value.updatedAt)) return undefined
  const id = value.id.toLowerCase()
  if (value.provider === 'yggdrasil') {
    if (typeof value.issuerId !== 'string' || !ISSUER_ID_PATTERN.test(value.issuerId)) {
      return undefined
    }
    const session = parseYggdrasilSession(value.session)
    if (!session) return undefined
    const remoteId =
      normalizeUuid(value.remoteId) ?? session.selectedProfileId ?? session.profiles[0]?.id
    if (!remoteId) return undefined
    return {
      id,
      provider: 'yggdrasil',
      issuerId: value.issuerId,
      name: value.name,
      remoteId,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      ...(value.skins !== undefined ? { skins: value.skins } : {}),
      session
    }
  }
  if (value.provider === 'microsoft') {
    const session = parseMicrosoftAccountSession(value.session)
    if (!session) return undefined
    if (
      value.remoteId !== undefined &&
      (typeof value.remoteId !== 'string' ||
        uuidKey(value.remoteId) !== uuidKey(session.minecraft.uuid))
    ) {
      return undefined
    }
    return {
      id,
      provider: 'microsoft',
      name: value.name,
      remoteId: session.minecraft.uuid,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      ...(value.skins !== undefined ? { skins: value.skins } : {}),
      session
    }
  }
  return undefined
}

function parseEnvelope(
  value: unknown
): { envelope: AccountsEnvelope; invalid: number } | undefined {
  if (!isRecord(value) || value.schemaVersion !== ACCOUNTS_SCHEMA_VERSION) return undefined
  if (!Array.isArray(value.accounts)) return undefined
  const accounts: UnifiedAccount[] = []
  const ids = new Set<string>()
  const composites = new Set<string>()
  let invalid = 0
  for (const item of value.accounts) {
    const account = parseAccount(item)
    if (!account) {
      invalid += 1
      continue
    }
    const composite = accountCompositeKey(account)
    if (ids.has(account.id) || composites.has(composite)) {
      invalid += 1
      continue
    }
    ids.add(account.id)
    composites.add(composite)
    accounts.push(account)
  }
  let activeId: string | undefined
  if (value.activeId !== undefined) {
    if (typeof value.activeId === 'string' && ids.has(value.activeId)) {
      activeId = value.activeId
    } else {
      invalid += 1
    }
  }
  return {
    envelope: {
      schemaVersion: 1,
      ...(activeId ? { activeId } : {}),
      accounts
    },
    invalid
  }
}

function parseStoredAccountSession(value: unknown): StoredAccountSession | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1) return undefined
  if (!validToken(value.accessToken) || !validToken(value.clientToken)) return undefined
  const profiles = parseProfileList(value.profiles)
  if (!profiles) return undefined
  let selectedProfileId: string | undefined
  if (value.selectedProfileId !== undefined) {
    const selected = normalizeUuid(value.selectedProfileId)
    if (selected && profiles.some((profile) => profile.id === selected)) {
      selectedProfileId = selected
    }
  }
  return {
    schemaVersion: 1,
    accessToken: value.accessToken,
    clientToken: value.clientToken,
    profiles,
    ...(selectedProfileId ? { selectedProfileId } : {})
  }
}

/**
 * Exact legacy shape written by AuthService:
 * { schemaVersion: 1, accessToken, clientToken, profiles, selectedProfileId?,
 *   savedAccounts?: [same shape without savedAccounts] }
 */
function parseLegacySession(
  value: unknown
): { active: StoredAccountSession; saved: StoredAccountSession[] } | undefined {
  if (!isRecord(value) || value.schemaVersion !== 1) return undefined
  if (Array.isArray(value.accounts)) return undefined
  const active = parseStoredAccountSession(value)
  if (!active) return undefined
  if (value.savedAccounts === undefined) return { active, saved: [] }
  if (!Array.isArray(value.savedAccounts)) return undefined
  const saved: StoredAccountSession[] = []
  for (const item of value.savedAccounts) {
    const parsed = parseStoredAccountSession(item)
    if (!parsed) return undefined
    saved.push(parsed)
  }
  return { active, saved }
}

function legacyFallbackRemoteId(clientToken: string): string {
  return hashUuid(`legacy-client-token|${clientToken}`)
}

export class AccountStore {
  private readonly store: SecureJsonStore
  private readonly now: () => Date
  private state?: AccountsEnvelope
  private loading?: Promise<AccountsEnvelope>
  private readOnly = false
  private healthy: boolean
  private readonly warnings: BusinessError[] = []
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(store: SecureJsonStore, options: AccountStoreOptions = {}) {
    this.store = store
    this.now = () => nowOf(options)
    this.healthy = store.secure
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(action, action)
    this.writeQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async ensureLoaded(): Promise<AccountsEnvelope> {
    if (this.state) return this.state
    if (!this.loading) {
      this.loading = this.loadFromStore().then((envelope) => {
        this.state = envelope
        return envelope
      })
    }
    return this.loading
  }

  private nowIso(): string {
    return this.now().toISOString()
  }

  private pushWarning(warning: BusinessError): void {
    const duplicate = this.warnings.some(
      (entry) => entry.code === warning.code && entry.message === warning.message
    )
    if (!duplicate) this.warnings.push(warning)
  }

  private warning(message: string, context?: BusinessError['context']): BusinessError {
    return businessError('AUTH_STORAGE_UNAVAILABLE', {
      message,
      ...(context ? { context } : {})
    })
  }

  private assertWritable(): void {
    if (this.readOnly) {
      throw businessError('AUTH_STORAGE_UNAVAILABLE', {
        message: '账号数据由更新版本的启动器管理，无法在当前版本修改。'
      })
    }
  }

  private async commit(next: AccountsEnvelope): Promise<void> {
    this.state = next
    if (!this.store.secure) {
      this.healthy = false
      this.pushWarning(this.warning('系统安全存储不可用，账号变更仅在本次会话内有效。'))
      return
    }
    try {
      await this.store.write(cloneEnvelope(next))
      this.healthy = true
    } catch {
      this.healthy = false
      this.pushWarning(this.warning('写入账号安全存储失败，账号变更仅在本次会话内有效。'))
    }
  }

  private async loadFromStore(): Promise<AccountsEnvelope> {
    if (!this.store.secure) {
      this.healthy = false
      this.pushWarning(this.warning('系统安全存储不可用，账号仅在本次会话内有效。'))
      return emptyEnvelope()
    }
    let raw: unknown
    try {
      raw = await this.store.read()
    } catch {
      this.healthy = false
      this.pushWarning(this.warning('读取账号安全存储失败，本次会话使用空账号列表。'))
      return emptyEnvelope()
    }
    if (raw === undefined || raw === null) return emptyEnvelope()
    if (isRecord(raw) && typeof raw.schemaVersion === 'number') {
      if (raw.schemaVersion > ACCOUNTS_SCHEMA_VERSION) {
        this.readOnly = true
        this.pushWarning(
          this.warning('账号数据来自更新版本的启动器，本次会话使用空账号列表且不会覆盖原文件。', {
            reason: 'future-schema',
            schemaVersion: raw.schemaVersion
          })
        )
        return emptyEnvelope()
      }
      if (raw.schemaVersion === ACCOUNTS_SCHEMA_VERSION && !Array.isArray(raw.accounts)) {
        const legacy = parseLegacySession(raw)
        if (legacy) {
          const migrated = this.buildMigration(legacy)
          try {
            await this.store.write(cloneEnvelope(migrated))
            this.healthy = true
          } catch {
            this.healthy = false
            this.pushWarning(
              this.warning(
                '账号数据迁移未能写入安全存储，本次会话继续使用内存中的账号，原凭据文件未清除。'
              )
            )
          }
          return migrated
        }
      }
    }
    const parsed = parseEnvelope(raw)
    if (!parsed) {
      this.pushWarning(this.warning('账号存储内容无法识别，本次会话使用空账号列表。'))
      return emptyEnvelope()
    }
    if (parsed.invalid > 0) {
      this.pushWarning(
        this.warning('部分账号记录无效，已在本次会话中忽略。', {
          invalid: parsed.invalid
        })
      )
    }
    return parsed.envelope
  }

  private buildMigration(legacy: {
    active: StoredAccountSession
    saved: StoredAccountSession[]
  }): AccountsEnvelope {
    const createdAt = this.nowIso()
    const accounts: UnifiedAccount[] = []
    const seen = new Set<string>()
    for (const session of [legacy.active, ...legacy.saved]) {
      const selected = session.selectedProfileId
        ? session.profiles.find((profile) => profile.id === session.selectedProfileId)
        : undefined
      const profile = selected ?? session.profiles[0]
      const remoteId = profile?.id ?? legacyFallbackRemoteId(session.clientToken)
      const key = compositeKey('yggdrasil', BUILTIN_COMMUNITY_ISSUER_ID, remoteId)
      if (seen.has(key)) continue
      seen.add(key)
      accounts.push({
        id: accountIdFor('yggdrasil', BUILTIN_COMMUNITY_ISSUER_ID, remoteId),
        provider: 'yggdrasil',
        issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
        name: profile?.name ?? UNNAMED_ACCOUNT,
        remoteId,
        createdAt,
        updatedAt: createdAt,
        session: {
          schemaVersion: 1,
          accessToken: session.accessToken,
          clientToken: session.clientToken,
          profiles: session.profiles.map((item) => ({ ...item })),
          ...(session.selectedProfileId ? { selectedProfileId: session.selectedProfileId } : {})
        }
      })
    }
    return {
      schemaVersion: 1,
      ...(accounts[0] ? { activeId: accounts[0].id } : {}),
      accounts
    }
  }

  private summarize(account: UnifiedAccount, activeId: string | undefined): AccountSummary {
    const profiles =
      account.provider === 'yggdrasil'
        ? account.session.profiles.map((profile) => ({ id: profile.id, name: profile.name }))
        : [{ id: account.session.minecraft.uuid, name: account.session.minecraft.name }]
    const selectedProfileId =
      account.provider === 'yggdrasil'
        ? account.session.selectedProfileId
        : account.session.minecraft.uuid
    return {
      key: account.id,
      providerId: account.provider,
      ...(account.provider === 'yggdrasil' ? { issuerId: account.issuerId } : {}),
      displayName: account.name,
      profiles,
      ...(selectedProfileId ? { selectedProfileId } : {}),
      valid: true,
      storage: this.storageMode(),
      active: account.id === activeId
    }
  }

  storageMode(): 'secure' | 'memory' {
    return this.store.secure && this.healthy ? 'secure' : 'memory'
  }

  isReadOnly(): boolean {
    return this.readOnly
  }

  getWarnings(): BusinessError[] {
    return [...this.warnings]
  }

  async load(): Promise<AccountsLoadResult> {
    return this.enqueue(async () => {
      const state = await this.ensureLoaded()
      return {
        accounts: state.accounts.map((account) => this.summarize(account, state.activeId)),
        ...(state.activeId ? { activeId: state.activeId } : {}),
        readOnly: this.readOnly,
        warnings: [...this.warnings]
      }
    })
  }

  async list(): Promise<AccountSummary[]> {
    return this.enqueue(async () => {
      const state = await this.ensureLoaded()
      return state.accounts.map((account) => this.summarize(account, state.activeId))
    })
  }

  async active(): Promise<AccountSummary | undefined> {
    return this.enqueue(async () => {
      const state = await this.ensureLoaded()
      const account = state.activeId
        ? state.accounts.find((entry) => entry.id === state.activeId)
        : undefined
      return account ? this.summarize(account, state.activeId) : undefined
    })
  }

  async clearActive(): Promise<void> {
    return this.enqueue(async () => {
      this.assertWritable()
      const state = await this.ensureLoaded()
      if (!state.activeId) return
      await this.commit({ schemaVersion: 1, accounts: state.accounts })
    })
  }

  async setActive(accountId: string): Promise<AccountSummary> {
    return this.enqueue(async () => {
      this.assertWritable()
      const state = await this.ensureLoaded()
      const account =
        typeof accountId === 'string'
          ? state.accounts.find((entry) => entry.id === accountId)
          : undefined
      if (!account) {
        throw businessError('AUTH_PROFILE_INVALID', {
          message: '找不到该账号，请刷新账号列表后重试。'
        })
      }
      const next: AccountsEnvelope = { ...cloneEnvelope(state), activeId: account.id }
      await this.commit(next)
      return this.summarize(account, next.activeId)
    })
  }

  async upsertYggdrasil(input: YggdrasilAccountInput): Promise<AccountSummary> {
    return this.enqueue(async () => {
      this.assertWritable()
      const state = await this.ensureLoaded()
      const now = this.nowIso()
      if (!isRecord(input)) {
        throw businessError('INVALID_INPUT', { message: 'Yggdrasil 账号信息无效。' })
      }
      const issuerId = input.issuerId
      if (typeof issuerId !== 'string' || !ISSUER_ID_PATTERN.test(issuerId)) {
        throw businessError('INVALID_INPUT', {
          message: '认证服务器标识无效。',
          context: { field: 'issuerId' }
        })
      }
      const remoteId = normalizeUuid(input.uuid)
      if (!remoteId) {
        throw businessError('INVALID_INPUT', {
          message: '账号 UUID 无效。',
          context: { field: 'uuid' }
        })
      }
      if (!validToken(input.accessToken) || !validToken(input.clientToken)) {
        throw businessError('INVALID_INPUT', {
          message: 'Yggdrasil 会话令牌无效。',
          context: { field: 'tokens' }
        })
      }
      const profiles =
        input.profiles === undefined
          ? [{ id: remoteId, name: isValidName(input.name) ? input.name.trim() : remoteId }]
          : parseProfileList(input.profiles)
      if (!profiles) {
        throw businessError('INVALID_INPUT', {
          message: '角色列表无效。',
          context: { field: 'profiles' }
        })
      }
      let selectedProfileId: string | undefined
      if (input.selectedProfileId !== undefined) {
        const selected = normalizeUuid(input.selectedProfileId)
        if (!selected || !profiles.some((profile) => profile.id === selected)) {
          throw businessError('INVALID_INPUT', {
            message: '所选角色不在角色列表中。',
            context: { field: 'selectedProfileId' }
          })
        }
        selectedProfileId = selected
      } else if (profiles.length === 1) {
        selectedProfileId = profiles[0].id
      }
      const selected = selectedProfileId
        ? profiles.find((profile) => profile.id === selectedProfileId)
        : undefined
      const fallbackName = selected?.name ?? profiles[0]?.name ?? UNNAMED_ACCOUNT
      const name = isValidName(input.name) ? input.name.trim() : fallbackName
      if (!isValidName(name)) {
        throw businessError('INVALID_INPUT', {
          message: '账号名称无效。',
          context: { field: 'name' }
        })
      }
      const existing = state.accounts.find(
        (account) =>
          account.provider === 'yggdrasil' &&
          account.issuerId === issuerId &&
          uuidKey(account.remoteId) === uuidKey(remoteId)
      )
      const account: YggdrasilUnifiedAccount = {
        id: existing?.id ?? accountIdFor('yggdrasil', issuerId, remoteId),
        provider: 'yggdrasil',
        issuerId,
        name,
        remoteId,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(input.skins !== undefined
          ? { skins: input.skins }
          : existing?.skins !== undefined
            ? { skins: existing.skins }
            : {}),
        session: {
          schemaVersion: 1,
          accessToken: input.accessToken,
          clientToken: input.clientToken,
          profiles: profiles.map((profile) => ({ ...profile })),
          ...(selectedProfileId ? { selectedProfileId } : {})
        }
      }
      const accounts = existing
        ? state.accounts.map((entry) => (entry.id === existing.id ? account : entry))
        : [...state.accounts, account]
      const next: AccountsEnvelope = {
        schemaVersion: 1,
        activeId: account.id,
        accounts
      }
      await this.commit(next)
      return this.summarize(account, next.activeId)
    })
  }

  async upsertMicrosoft(session: MicrosoftAccountSession): Promise<AccountSummary> {
    return this.enqueue(async () => {
      this.assertWritable()
      const state = await this.ensureLoaded()
      const parsed = parseMicrosoftAccountSession(session)
      if (!parsed) {
        throw businessError('INVALID_INPUT', { message: 'Microsoft 账号会话无效。' })
      }
      const remoteId = parsed.minecraft.uuid
      const now = this.nowIso()
      const existing = state.accounts.find(
        (account) =>
          account.provider === 'microsoft' && uuidKey(account.remoteId) === uuidKey(remoteId)
      )
      const account: MicrosoftUnifiedAccount = {
        id: existing?.id ?? accountIdFor('microsoft', undefined, remoteId),
        provider: 'microsoft',
        name: parsed.minecraft.name,
        remoteId,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...(existing?.skins !== undefined ? { skins: existing.skins } : {}),
        session: {
          microsoft: { ...parsed.microsoft },
          minecraft: { ...parsed.minecraft },
          ...(parsed.xuid ? { xuid: parsed.xuid } : {}),
          ...(parsed.userHash ? { userHash: parsed.userHash } : {})
        }
      }
      const accounts = existing
        ? state.accounts.map((entry) => (entry.id === existing.id ? account : entry))
        : [...state.accounts, account]
      const next: AccountsEnvelope = {
        schemaVersion: 1,
        activeId: account.id,
        accounts
      }
      await this.commit(next)
      return this.summarize(account, next.activeId)
    })
  }

  async remove(accountId: string): Promise<AccountSummary> {
    return this.enqueue(async () => {
      this.assertWritable()
      const state = await this.ensureLoaded()
      const account =
        typeof accountId === 'string'
          ? state.accounts.find((entry) => entry.id === accountId)
          : undefined
      if (!account) {
        throw businessError('AUTH_PROFILE_INVALID', { message: '找不到该账号。' })
      }
      const summary = this.summarize(account, state.activeId)
      const accounts = state.accounts.filter((entry) => entry.id !== account.id)
      const next: AccountsEnvelope = {
        schemaVersion: 1,
        ...(state.activeId && state.activeId !== account.id ? { activeId: state.activeId } : {}),
        accounts
      }
      await this.commit(next)
      return summary
    })
  }

  /**
   * Resolves an instance accountRef. Unknown refs deliberately return
   * undefined so launch can ask the user instead of silently switching.
   */
  async findByRef(accountRef: string): Promise<UnifiedAccount | undefined> {
    return this.enqueue(async () => {
      const state = await this.ensureLoaded()
      const account = this.findByRefIn(state, accountRef)
      return account ? cloneAccount(account) : undefined
    })
  }

  private findByRefIn(state: AccountsEnvelope, accountRef: unknown): UnifiedAccount | undefined {
    if (typeof accountRef !== 'string') return undefined
    const ref = accountRef.trim()
    if (ref.length === 0 || ref.length > 200 || hasControlChars(ref)) return undefined
    const byId = state.accounts.find((account) => account.id === ref)
    if (byId) return byId
    const parts = ref.split(':')
    if (parts.length >= 2) {
      const provider = parts[0]
      if (provider === 'microsoft') {
        const remote = uuidKey(parts.slice(1).join(':'))
        return state.accounts.find(
          (account) => account.provider === 'microsoft' && uuidKey(account.remoteId) === remote
        )
      }
      if (provider === 'yggdrasil') {
        if (parts.length >= 3) {
          const issuerId = parts[1]
          const remote = uuidKey(parts.slice(2).join(':'))
          return state.accounts.find(
            (account) =>
              account.provider === 'yggdrasil' &&
              account.issuerId === issuerId &&
              uuidKey(account.remoteId) === remote
          )
        }
        const remote = uuidKey(parts.slice(1).join(':'))
        const matches = state.accounts.filter(
          (account) => account.provider === 'yggdrasil' && uuidKey(account.remoteId) === remote
        )
        if (matches.length === 1) return matches[0]
        return matches.find((account) => account.id === state.activeId)
      }
    }
    if (UUID_PATTERN.test(ref)) {
      const remote = uuidKey(ref)
      const matches = state.accounts.filter(
        (account) => account.id === ref || uuidKey(account.remoteId) === remote
      )
      if (matches.length === 1) return matches[0]
      return matches.find((account) => account.id === state.activeId)
    }
    return undefined
  }

  async resolveLaunchProfile(accountRef?: string): Promise<LaunchProfile | undefined> {
    return this.enqueue(async () => {
      const state = await this.ensureLoaded()
      const account =
        accountRef !== undefined && accountRef !== null
          ? this.findByRefIn(state, accountRef)
          : state.activeId
            ? state.accounts.find((entry) => entry.id === state.activeId)
            : undefined
      if (!account) return undefined
      if (account.provider === 'microsoft') {
        return {
          provider: 'microsoft',
          accessToken: account.session.minecraft.accessToken,
          uuid: account.session.minecraft.uuid,
          name: account.session.minecraft.name,
          userType: 'msa',
          ...(account.session.xuid ? { xuid: account.session.xuid } : {})
        }
      }
      const selected = account.session.selectedProfileId
        ? account.session.profiles.find(
            (profile) => profile.id === account.session.selectedProfileId
          )
        : account.session.profiles.length === 1
          ? account.session.profiles[0]
          : undefined
      if (!selected) return undefined
      return {
        provider: 'yggdrasil',
        accessToken: account.session.accessToken,
        uuid: selected.id,
        name: selected.name,
        issuerId: account.issuerId,
        userType: 'mojang'
      }
    })
  }

  async updateMinecraftSession(
    accountId: string,
    session: MicrosoftAccountSession
  ): Promise<AccountSummary> {
    return this.enqueue(async () => {
      this.assertWritable()
      const state = await this.ensureLoaded()
      const account = state.accounts.find((entry) => entry.id === accountId)
      if (!account || account.provider !== 'microsoft') {
        throw businessError('AUTH_PROFILE_INVALID', {
          message: '找不到该 Microsoft 账号，请刷新账号列表后重试。'
        })
      }
      const parsed = parseMicrosoftAccountSession(session)
      if (!parsed) {
        throw businessError('INVALID_INPUT', { message: 'Microsoft 账号会话无效。' })
      }
      if (uuidKey(parsed.minecraft.uuid) !== uuidKey(account.remoteId)) {
        throw businessError('INVALID_INPUT', {
          message: '刷新后的会话与账号身份不一致，已拒绝保存。'
        })
      }
      const updated: MicrosoftUnifiedAccount = {
        ...account,
        name: parsed.minecraft.name,
        remoteId: parsed.minecraft.uuid,
        updatedAt: this.nowIso(),
        session: {
          microsoft: { ...parsed.microsoft },
          minecraft: { ...parsed.minecraft },
          ...(parsed.xuid ? { xuid: parsed.xuid } : {}),
          ...(parsed.userHash ? { userHash: parsed.userHash } : {})
        }
      }
      const accounts = state.accounts.map((entry) => (entry.id === account.id ? updated : entry))
      const next: AccountsEnvelope = {
        schemaVersion: 1,
        ...(state.activeId ? { activeId: state.activeId } : {}),
        accounts
      }
      await this.commit(next)
      return this.summarize(updated, next.activeId)
    })
  }

  async updateYggdrasilSession(
    accountId: string,
    session: YggdrasilAccountSession
  ): Promise<AccountSummary> {
    return this.enqueue(async () => {
      this.assertWritable()
      const state = await this.ensureLoaded()
      const account = state.accounts.find((entry) => entry.id === accountId)
      if (!account || account.provider !== 'yggdrasil') {
        throw businessError('AUTH_PROFILE_INVALID', {
          message: '找不到该 Yggdrasil 账号，请刷新账号列表后重试。'
        })
      }
      const parsed = parseYggdrasilSession(session)
      if (!parsed) {
        throw businessError('INVALID_INPUT', { message: 'Yggdrasil 账号会话无效。' })
      }
      const selected = parsed.selectedProfileId
        ? parsed.profiles.find((profile) => profile.id === parsed.selectedProfileId)
        : undefined
      const updated: YggdrasilUnifiedAccount = {
        ...account,
        ...(selected ? { name: selected.name } : {}),
        updatedAt: this.nowIso(),
        session: parsed
      }
      const accounts = state.accounts.map((entry) => (entry.id === account.id ? updated : entry))
      const next: AccountsEnvelope = {
        schemaVersion: 1,
        ...(state.activeId ? { activeId: state.activeId } : {}),
        accounts
      }
      await this.commit(next)
      return this.summarize(updated, next.activeId)
    })
  }

  async countByIssuer(): Promise<Map<string, number>> {
    return this.enqueue(async () => {
      const state = await this.ensureLoaded()
      const counts = new Map<string, number>()
      for (const account of state.accounts) {
        if (account.provider !== 'yggdrasil') continue
        counts.set(account.issuerId, (counts.get(account.issuerId) ?? 0) + 1)
      }
      return counts
    })
  }
}
