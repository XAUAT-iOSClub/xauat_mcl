import { describe, expect, it } from 'vitest'
import {
  ACCOUNTS_SCHEMA_VERSION,
  AccountStore,
  type AccountsEnvelope,
  type MicrosoftUnifiedAccount,
  type SecureJsonStore,
  type YggdrasilUnifiedAccount
} from '../src/core/auth/accounts'
import { BUILTIN_COMMUNITY_ISSUER_ID } from '../src/core/auth/issuers'
import type { MicrosoftAccountSession } from '../src/core/auth/microsoft'

const FIXED_NOW = '2026-01-01T00:00:00.000Z'
const fixedClock = (): Date => new Date(FIXED_NOW)

const STEVE = { id: '0123456789abcdef0123456789abcdef', name: 'Steve' }
const ALEX = { id: 'fedcba9876543210fedcba9876543210', name: 'Alex' }

class MemorySecureJsonStore implements SecureJsonStore {
  secure = true
  value: unknown
  readError?: Error
  writeError?: Error
  writeDelayMs = 0
  clearCount = 0
  readCount = 0
  writeAttempts = 0
  readonly writes: unknown[] = []

  async read(): Promise<unknown | undefined> {
    this.readCount += 1
    if (this.readError) throw this.readError
    return structuredClone(this.value)
  }

  async write(value: unknown): Promise<void> {
    this.writeAttempts += 1
    if (this.writeDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.writeDelayMs))
    }
    if (this.writeError) throw this.writeError
    const snapshot = structuredClone(value)
    this.writes.push(snapshot)
    this.value = structuredClone(snapshot)
  }

  async clear(): Promise<void> {
    this.clearCount += 1
    this.value = undefined
  }
}

function sessionFor(
  profile: { id: string; name: string },
  tokens: { accessToken: string; clientToken: string },
  savedAccounts?: unknown[]
): Record<string, unknown> {
  return {
    schemaVersion: 1,
    accessToken: tokens.accessToken,
    clientToken: tokens.clientToken,
    profiles: [{ ...profile }],
    selectedProfileId: profile.id,
    ...(savedAccounts ? { savedAccounts } : {})
  }
}

function microsoftSession(
  overrides: {
    uuid?: string
    name?: string
    accessToken?: string
    refreshToken?: string
    minecraftAccessToken?: string
  } = {}
): MicrosoftAccountSession {
  const uuid = overrides.uuid ?? ALEX.id
  const name = overrides.name ?? 'Alex'
  return {
    microsoft: {
      accessToken: overrides.accessToken ?? 'microsoft-access-token',
      refreshToken: overrides.refreshToken ?? 'microsoft-refresh-token',
      expiresAt: FIXED_NOW
    },
    minecraft: {
      accessToken: overrides.minecraftAccessToken ?? 'minecraft-access-token',
      expiresAt: FIXED_NOW,
      uuid,
      name
    },
    xuid: '2535400000000001',
    userHash: 'user-hash'
  }
}

function persistedEnvelope(store: MemorySecureJsonStore): AccountsEnvelope {
  const value = store.writes[store.writes.length - 1]
  return value as AccountsEnvelope
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject, but it resolved.')
}

describe('AccountStore legacy migration', () => {
  it('migrates the exact legacy AuthService session shape, preserving profile selection and deduplicating', async () => {
    const store = new MemorySecureJsonStore()
    const legacySession = sessionFor(
      STEVE,
      { accessToken: 'legacy-access-token-steve', clientToken: 'legacy-client-token-steve' },
      [
        sessionFor(ALEX, {
          accessToken: 'legacy-access-token-alex',
          clientToken: 'legacy-client-token-alex'
        }),
        sessionFor(STEVE, {
          accessToken: 'legacy-access-token-duplicate',
          clientToken: 'legacy-client-token-dup'
        })
      ]
    )
    store.value = legacySession
    const accounts = new AccountStore(store, { now: fixedClock })

    const loaded = await accounts.load()
    expect(loaded.readOnly).toBe(false)
    expect(loaded.warnings).toEqual([])
    expect(loaded.accounts).toHaveLength(2)
    expect(loaded.accounts[0]).toMatchObject({
      providerId: 'yggdrasil',
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      displayName: 'Steve',
      profiles: [{ id: STEVE.id, name: 'Steve' }],
      selectedProfileId: STEVE.id,
      valid: true,
      storage: 'secure',
      active: true
    })
    expect(loaded.accounts[1]).toMatchObject({
      providerId: 'yggdrasil',
      displayName: 'Alex',
      active: false
    })
    expect(loaded.activeId).toBe(loaded.accounts[0].key)

    const serialized = JSON.stringify(loaded)
    expect(serialized).not.toContain('legacy-access-token')
    expect(serialized).not.toContain('legacy-client-token')

    expect(store.writes).toHaveLength(1)
    const persisted = persistedEnvelope(store)
    expect(persisted.schemaVersion).toBe(ACCOUNTS_SCHEMA_VERSION)
    expect(persisted.activeId).toBe(loaded.accounts[0].key)
    expect(persisted.accounts).toHaveLength(2)
    expect(persisted.accounts[0]).toMatchObject({
      provider: 'yggdrasil',
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      name: 'Steve',
      remoteId: STEVE.id,
      session: {
        schemaVersion: 1,
        accessToken: 'legacy-access-token-steve',
        clientToken: 'legacy-client-token-steve',
        selectedProfileId: STEVE.id
      }
    })
    expect(persisted.accounts[1]).toMatchObject({
      name: 'Alex',
      session: { accessToken: 'legacy-access-token-alex' }
    })

    const counts = await accounts.countByIssuer()
    expect(counts.get(BUILTIN_COMMUNITY_ISSUER_ID)).toBe(2)

    const launch = await accounts.resolveLaunchProfile()
    expect(launch).toEqual({
      provider: 'yggdrasil',
      accessToken: 'legacy-access-token-steve',
      uuid: STEVE.id,
      name: 'Steve',
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      userType: 'mojang'
    })
  })

  it('keeps migrated accounts in memory and leaves the legacy blob untouched when the write fails', async () => {
    const store = new MemorySecureJsonStore()
    const legacySession = sessionFor(ALEX, {
      accessToken: 'legacy-access-token',
      clientToken: 'legacy-client-token'
    })
    store.value = legacySession
    store.writeError = new Error('synthetic secure storage failure')
    const accounts = new AccountStore(store, { now: fixedClock })

    const list = await accounts.list()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ displayName: 'Alex', storage: 'memory', active: true })
    expect(accounts.getWarnings()).toEqual([
      expect.objectContaining({ code: 'AUTH_STORAGE_UNAVAILABLE' })
    ])
    expect(accounts.getWarnings()[0].message).toContain('原凭据文件未清除')
    expect(store.value).toEqual(legacySession)
    expect(store.writes).toHaveLength(0)
    expect(store.clearCount).toBe(0)
    expect(await accounts.resolveLaunchProfile()).toMatchObject({
      accessToken: 'legacy-access-token'
    })
  })

  it('returns an empty list with a warning when secure storage cannot be read', async () => {
    const store = new MemorySecureJsonStore()
    store.readError = new Error('synthetic read failure')
    const accounts = new AccountStore(store, { now: fixedClock })

    expect(await accounts.list()).toEqual([])
    expect(accounts.getWarnings()).toEqual([
      expect.objectContaining({ code: 'AUTH_STORAGE_UNAVAILABLE' })
    ])
    expect(store.clearCount).toBe(0)
    expect(store.writes).toHaveLength(0)
  })

  it('does not read or write when the OS secure storage backend is unavailable', async () => {
    const store = new MemorySecureJsonStore()
    store.secure = false
    store.value = { anything: true }
    const accounts = new AccountStore(store, { now: fixedClock })

    expect(await accounts.list()).toEqual([])
    expect(store.readCount).toBe(0)
    expect(store.writes).toHaveLength(0)
    expect(accounts.storageMode()).toBe('memory')
    expect(accounts.getWarnings()[0].message).toContain('安全存储不可用')

    const summary = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'memory-token',
      clientToken: 'memory-client'
    })
    expect(summary).toMatchObject({ displayName: 'Steve', storage: 'memory' })
    expect(store.writes).toHaveLength(0)
  })

  it('treats unrecognized content as empty without clearing the blob', async () => {
    const store = new MemorySecureJsonStore()
    store.value = { unexpected: 'shape' }
    const accounts = new AccountStore(store, { now: fixedClock })

    expect(await accounts.list()).toEqual([])
    expect(accounts.getWarnings()[0]).toMatchObject({ code: 'AUTH_STORAGE_UNAVAILABLE' })
    expect(store.clearCount).toBe(0)
    expect(store.value).toEqual({ unexpected: 'shape' })
  })

  it('never overwrites a newer schema', async () => {
    const store = new MemorySecureJsonStore()
    const future = { schemaVersion: 2, accounts: [], activeId: 'future' }
    store.value = future
    const accounts = new AccountStore(store, { now: fixedClock })

    expect(await accounts.list()).toEqual([])
    expect(accounts.isReadOnly()).toBe(true)
    expect(accounts.getWarnings()[0].context?.reason).toBe('future-schema')
    expect(store.writes).toHaveLength(0)
    expect(await rejectionOf(accounts.upsertMicrosoft(microsoftSession()))).toMatchObject({
      code: 'AUTH_STORAGE_UNAVAILABLE'
    })
    expect(store.value).toEqual(future)
  })
})

describe('AccountStore account management', () => {
  it('upserts by provider + issuer + remote identity and never exposes tokens', async () => {
    const store = new MemorySecureJsonStore()
    const accounts = new AccountStore(store, { now: fixedClock })

    const first = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'first-access-token',
      clientToken: 'first-client-token',
      profiles: [STEVE]
    })
    const second = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve Updated',
      accessToken: 'second-access-token',
      clientToken: 'second-client-token',
      profiles: [STEVE],
      selectedProfileId: STEVE.id
    })
    expect(second.key).toBe(first.key)
    expect(second).toMatchObject({
      providerId: 'yggdrasil',
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      displayName: 'Steve Updated',
      storage: 'secure',
      active: true
    })

    const otherIssuer = await accounts.upsertYggdrasil({
      issuerId: 'custom-abcdef0123456789',
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'other-access-token',
      clientToken: 'other-client-token'
    })
    expect(otherIssuer.key).not.toBe(first.key)

    const microsoft = await accounts.upsertMicrosoft(microsoftSession())
    expect(microsoft).toMatchObject({
      providerId: 'microsoft',
      displayName: 'Alex',
      profiles: [{ id: ALEX.id, name: 'Alex' }],
      selectedProfileId: ALEX.id,
      active: true
    })

    const list = await accounts.list()
    expect(list).toHaveLength(3)
    expect(list.map((account) => account.active)).toEqual([false, false, true])
    const serialized = JSON.stringify(list)
    for (const secret of [
      'second-access-token',
      'second-client-token',
      'other-access-token',
      'microsoft-access-token',
      'microsoft-refresh-token',
      'minecraft-access-token'
    ]) {
      expect(serialized).not.toContain(secret)
    }
    expect(persistedEnvelope(store).accounts).toHaveLength(3)
  })

  it('switches the active account and clears it when the active account is removed', async () => {
    const accounts = new AccountStore(new MemorySecureJsonStore(), { now: fixedClock })
    const first = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'steve-token',
      clientToken: 'steve-client'
    })
    const second = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: ALEX.id,
      name: 'Alex',
      accessToken: 'alex-token',
      clientToken: 'alex-client'
    })

    expect(await accounts.active()).toMatchObject({ key: second.key })
    expect(await accounts.setActive(first.key)).toMatchObject({ key: first.key, active: true })
    expect(await accounts.active()).toMatchObject({ key: first.key })

    const removed = await accounts.remove(first.key)
    expect(removed).toMatchObject({ key: first.key, active: true })
    expect(await accounts.active()).toBeUndefined()
    const remaining = await accounts.list()
    expect(remaining).toEqual([expect.objectContaining({ key: second.key, active: false })])

    expect(await rejectionOf(accounts.setActive('missing'))).toMatchObject({
      code: 'AUTH_PROFILE_INVALID'
    })
    expect(await rejectionOf(accounts.remove('missing'))).toMatchObject({
      code: 'AUTH_PROFILE_INVALID'
    })
    expect(await rejectionOf(accounts.remove(first.key))).toMatchObject({
      code: 'AUTH_PROFILE_INVALID'
    })
    await accounts.remove(second.key)
    expect(await accounts.list()).toEqual([])
  })

  it('resolves launch profiles and account references without silently switching accounts', async () => {
    const accounts = new AccountStore(new MemorySecureJsonStore(), { now: fixedClock })
    const yggdrasil = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'yggdrasil-access-token',
      clientToken: 'yggdrasil-client-token',
      profiles: [STEVE, ALEX],
      selectedProfileId: ALEX.id
    })
    expect(await accounts.resolveLaunchProfile(yggdrasil.key)).toEqual({
      provider: 'yggdrasil',
      accessToken: 'yggdrasil-access-token',
      uuid: ALEX.id,
      name: 'Alex',
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      userType: 'mojang'
    })
    expect(await accounts.findByRef(yggdrasil.key)).toMatchObject({
      provider: 'yggdrasil',
      remoteId: STEVE.id
    })
    expect(
      await accounts.findByRef(`yggdrasil:${BUILTIN_COMMUNITY_ISSUER_ID}:${STEVE.id}`)
    ).toMatchObject({ provider: 'yggdrasil' })
    expect(await accounts.findByRef(STEVE.id)).toMatchObject({ provider: 'yggdrasil' })

    const microsoft = await accounts.upsertMicrosoft(microsoftSession())
    expect(await accounts.resolveLaunchProfile()).toEqual({
      provider: 'microsoft',
      accessToken: 'minecraft-access-token',
      uuid: ALEX.id,
      name: 'Alex',
      userType: 'msa',
      xuid: '2535400000000001'
    })
    expect(await accounts.findByRef(`microsoft:${ALEX.id}`)).toMatchObject({
      provider: 'microsoft',
      remoteId: ALEX.id
    })
    expect(await accounts.findByRef(microsoft.key)).toMatchObject({ provider: 'microsoft' })
    expect(await accounts.resolveLaunchProfile('missing-account')).toBeUndefined()
    expect(await accounts.findByRef('missing-account')).toBeUndefined()
  })

  it('refuses to resolve a Yggdrasil account with an ambiguous profile selection', async () => {
    const accounts = new AccountStore(new MemorySecureJsonStore(), { now: fixedClock })
    const summary = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'access',
      clientToken: 'client',
      profiles: [STEVE, ALEX]
    })
    expect(summary.selectedProfileId).toBeUndefined()
    expect(await accounts.resolveLaunchProfile(summary.key)).toBeUndefined()
  })

  it('updates stored sessions and rejects identity mismatches', async () => {
    const accounts = new AccountStore(new MemorySecureJsonStore(), { now: fixedClock })
    const yggdrasil = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'old-yggdrasil-token',
      clientToken: 'old-client-token',
      profiles: [STEVE, ALEX],
      selectedProfileId: ALEX.id
    })
    const updatedYggdrasil = await accounts.updateYggdrasilSession(yggdrasil.key, {
      schemaVersion: 1,
      accessToken: 'new-yggdrasil-token',
      clientToken: 'new-client-token',
      profiles: [STEVE, ALEX],
      selectedProfileId: STEVE.id
    })
    expect(updatedYggdrasil).toMatchObject({
      displayName: 'Steve',
      selectedProfileId: STEVE.id
    })
    expect(await accounts.resolveLaunchProfile(yggdrasil.key)).toMatchObject({
      accessToken: 'new-yggdrasil-token',
      uuid: STEVE.id
    })

    const microsoft = await accounts.upsertMicrosoft(microsoftSession())
    const updatedMicrosoft = await accounts.updateMinecraftSession(microsoft.key, {
      ...microsoftSession(),
      microsoft: {
        accessToken: 'refreshed-microsoft-token',
        refreshToken: 'refreshed-refresh-token',
        expiresAt: FIXED_NOW
      },
      minecraft: {
        accessToken: 'refreshed-minecraft-token',
        expiresAt: FIXED_NOW,
        uuid: ALEX.id,
        name: 'Alex'
      }
    })
    expect(updatedMicrosoft.key).toBe(microsoft.key)
    expect(await accounts.resolveLaunchProfile(microsoft.key)).toMatchObject({
      accessToken: 'refreshed-minecraft-token'
    })
    expect(
      await rejectionOf(
        accounts.updateMinecraftSession(microsoft.key, microsoftSession({ uuid: STEVE.id }))
      )
    ).toMatchObject({ code: 'INVALID_INPUT' })
    expect(
      await rejectionOf(accounts.updateMinecraftSession(yggdrasil.key, microsoftSession()))
    ).toMatchObject({ code: 'AUTH_PROFILE_INVALID' })
  })

  it('serializes concurrent writes so the last persisted envelope is complete', async () => {
    const store = new MemorySecureJsonStore()
    store.writeDelayMs = 2
    const accounts = new AccountStore(store, { now: fixedClock })

    await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        accounts.upsertYggdrasil({
          issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
          uuid: (index + 1).toString(16).padStart(32, '0'),
          name: `User${index + 1}`,
          accessToken: `access-token-${index + 1}`,
          clientToken: `client-token-${index + 1}`
        })
      )
    )

    const list = await accounts.list()
    expect(list).toHaveLength(6)
    expect(store.writes).toHaveLength(6)
    const persisted = persistedEnvelope(store)
    expect(persisted.accounts).toHaveLength(6)
    expect(persisted.activeId).toBe(list[list.length - 1].key)
    expect(persisted.accounts.every((account) => account.provider === 'yggdrasil')).toBe(true)
  })

  it('keeps in-memory changes and warns when a normal write fails', async () => {
    const store = new MemorySecureJsonStore()
    const accounts = new AccountStore(store, { now: fixedClock })
    await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'steve-token',
      clientToken: 'steve-client'
    })
    store.writeError = new Error('disk full')

    const summary = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: ALEX.id,
      name: 'Alex',
      accessToken: 'alex-token',
      clientToken: 'alex-client'
    })
    expect(summary).toMatchObject({ storage: 'memory' })
    expect(await accounts.list()).toHaveLength(2)
    expect(accounts.getWarnings()).toEqual([
      expect.objectContaining({ code: 'AUTH_STORAGE_UNAVAILABLE' })
    ])
    expect(store.writes).toHaveLength(1)
  })

  it('keeps copied account data isolated from later mutations', async () => {
    const accounts = new AccountStore(new MemorySecureJsonStore(), { now: fixedClock })
    const summary = await accounts.upsertMicrosoft(microsoftSession())
    const account = (await accounts.findByRef(summary.key)) as MicrosoftUnifiedAccount
    account.session.minecraft.accessToken = 'tampered-token'

    expect(await accounts.findByRef(summary.key)).toMatchObject({
      session: { minecraft: { accessToken: 'minecraft-access-token' } }
    })

    const yggdrasilSummary = await accounts.upsertYggdrasil({
      issuerId: BUILTIN_COMMUNITY_ISSUER_ID,
      uuid: STEVE.id,
      name: 'Steve',
      accessToken: 'steve-token',
      clientToken: 'steve-client'
    })
    const yggdrasil = (await accounts.findByRef(yggdrasilSummary.key)) as YggdrasilUnifiedAccount
    yggdrasil.session.profiles[0].name = 'Tampered'
    expect(
      ((await accounts.findByRef(yggdrasilSummary.key)) as YggdrasilUnifiedAccount).session
        .profiles[0].name
    ).toBe('Steve')
  })
})
