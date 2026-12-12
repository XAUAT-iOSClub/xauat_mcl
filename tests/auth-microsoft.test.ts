import { describe, expect, it } from 'vitest'
import {
  MICROSOFT_DEVICE_CODE_ENDPOINT,
  MICROSOFT_DEVICE_CODE_GRANT,
  MICROSOFT_DEVICE_CODE_SCOPE,
  MINECRAFT_ENTITLEMENTS_ENDPOINT,
  MINECRAFT_PROFILE_ENDPOINT,
  MINECRAFT_LOGIN_ENDPOINT,
  MICROSOFT_TOKEN_ENDPOINT,
  MicrosoftAuthProvider,
  XBOX_RELYING_PARTY,
  XBOX_USER_AUTH_ENDPOINT,
  XBOX_XSTS_RELYING_PARTY,
  XSTS_AUTHORIZE_ENDPOINT,
  accountSummaryFromMicrosoftSession,
  parseMicrosoftAccountSession,
  type MicrosoftAccountSession
} from '../src/core/auth/microsoft'

type FetchLike = typeof fetch

interface CapturedCall {
  url: string
  init?: RequestInit
}

interface FetchStub {
  fetchImpl: FetchLike
  calls: CapturedCall[]
}

interface Step {
  url: string
  respond: () => Response
}

const CLIENT_ID = '11111111-2222-3333-4444-555555555555'
const FIXED_NOW = '2026-01-01T00:00:00.000Z'
const PROFILE_UUID = '0123456789abcdef0123456789abcdef'

function urlOf(input: Parameters<FetchLike>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

function createFetchSequence(steps: Step[]): FetchStub {
  let index = 0
  const calls: CapturedCall[] = []
  const fetchImpl = (async (
    input: Parameters<FetchLike>[0],
    init?: Parameters<FetchLike>[1]
  ): Promise<Response> => {
    const url = urlOf(input)
    const step = steps[index]
    if (!step) throw new Error(`Unexpected request to ${url}`)
    index += 1
    if (step.url !== url) {
      throw new Error(`Expected ${step.url}, received ${url}`)
    }
    calls.push({ url, init })
    return step.respond()
  }) as FetchLike
  return { fetchImpl, calls }
}

function json(payload: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

function bodyText(call: CapturedCall): string {
  return typeof call.init?.body === 'string' ? call.init.body : ''
}

function formBody(call: CapturedCall): URLSearchParams {
  return new URLSearchParams(bodyText(call))
}

function jsonBody(call: CapturedCall): Record<string, unknown> {
  return JSON.parse(bodyText(call)) as Record<string, unknown>
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject, but it resolved.')
}

const DEVICE_CODE_RESPONSE = {
  device_code: 'device-secret-code',
  user_code: 'ABCD-EFGH',
  verification_uri: 'https://microsoft.com/devicelogin',
  expires_in: 900,
  interval: 5,
  message: '请在浏览器中输入 ABCD-EFGH 完成登录。'
}

const TOKEN_RESPONSE = {
  token_type: 'Bearer',
  scope: 'XboxLive.signin offline_access',
  expires_in: 3600,
  access_token: 'microsoft-access-token',
  refresh_token: 'microsoft-refresh-token'
}

const XBOX_RESPONSE = {
  IssueInstant: '2026-01-01T00:00:00.000Z',
  Token: 'xbox-live-token',
  DisplayClaims: { xui: [{ uhs: 'user-hash', xid: '2535400000000001' }] }
}

const XSTS_RESPONSE = {
  IssueInstant: '2026-01-01T00:00:00.000Z',
  Token: 'xsts-token',
  DisplayClaims: { xui: [{ uhs: 'user-hash', xid: '2535400000000001' }] }
}

const MINECRAFT_LOGIN_RESPONSE = {
  username: 'Tester',
  access_token: 'minecraft-access-token',
  expires_in: 86_400,
  token_type: 'Bearer'
}

const ENTITLEMENTS_RESPONSE = {
  items: [
    { name: 'product_minecraft', signature: 'signature' },
    { name: 'game_minecraft', signature: 'signature' }
  ]
}

const PROFILE_RESPONSE = {
  id: PROFILE_UUID,
  name: 'Tester',
  skins: [],
  capes: []
}

function deviceStep(): Step {
  return {
    url: MICROSOFT_DEVICE_CODE_ENDPOINT,
    respond: () => json(DEVICE_CODE_RESPONSE)
  }
}

function tokenStep(payload: unknown = TOKEN_RESPONSE, status = 200): Step {
  return { url: MICROSOFT_TOKEN_ENDPOINT, respond: () => json(payload, status) }
}

function fullChainSteps(): Step[] {
  return [
    {
      url: XBOX_USER_AUTH_ENDPOINT,
      respond: () => json(XBOX_RESPONSE)
    },
    {
      url: XSTS_AUTHORIZE_ENDPOINT,
      respond: () => json(XSTS_RESPONSE)
    },
    {
      url: MINECRAFT_LOGIN_ENDPOINT,
      respond: () => json(MINECRAFT_LOGIN_RESPONSE)
    },
    {
      url: MINECRAFT_ENTITLEMENTS_ENDPOINT,
      respond: () => json(ENTITLEMENTS_RESPONSE)
    },
    {
      url: MINECRAFT_PROFILE_ENDPOINT,
      respond: () => json(PROFILE_RESPONSE)
    }
  ]
}

function providerOptions(stub: FetchStub): {
  fetchImpl: FetchLike
  clientId: string
  now: () => Date
} {
  return {
    fetchImpl: stub.fetchImpl,
    clientId: CLIENT_ID,
    now: (): Date => new Date(FIXED_NOW)
  }
}

describe('MicrosoftAuthProvider device code flow', () => {
  it('completes the Xbox/XSTS/Minecraft chain without leaking tokens into DTOs', async () => {
    const stub = createFetchSequence([
      deviceStep(),
      tokenStep({ error: 'authorization_pending' }, 400),
      tokenStep(),
      ...fullChainSteps()
    ])
    const provider = new MicrosoftAuthProvider(providerOptions(stub))

    const challenge = await provider.beginDeviceCode()
    expect(challenge).toMatchObject({
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://microsoft.com/devicelogin',
      expiresAt: '2026-01-01T00:15:00.000Z',
      intervalMs: 5000
    })
    expect(challenge.operationId).toMatch(/^[0-9a-f-]{36}$/)
    expect(JSON.stringify(challenge)).not.toContain('device-secret-code')

    expect(await provider.pollDeviceCode(challenge.operationId)).toEqual({
      status: 'pending'
    })
    const completed = await provider.pollDeviceCode(challenge.operationId)
    expect(completed.status).toBe('completed')
    const account = completed.status === 'completed' ? completed.account : undefined
    expect(account).toMatchObject({
      key: `microsoft:${PROFILE_UUID}`,
      providerId: 'microsoft',
      displayName: 'Tester',
      profiles: [{ id: PROFILE_UUID, name: 'Tester' }],
      selectedProfileId: PROFILE_UUID,
      valid: true,
      storage: 'memory',
      active: true
    })

    const serialized = JSON.stringify(completed)
    for (const secret of [
      'device-secret-code',
      'microsoft-access-token',
      'microsoft-refresh-token',
      'xbox-live-token',
      'xsts-token',
      'minecraft-access-token'
    ]) {
      expect(serialized).not.toContain(secret)
    }

    expect(stub.calls).toHaveLength(8)
    const deviceForm = formBody(stub.calls[0])
    expect(deviceForm.get('client_id')).toBe(CLIENT_ID)
    expect(deviceForm.get('scope')).toBe(MICROSOFT_DEVICE_CODE_SCOPE)
    expect(stub.calls[0].init?.method).toBe('POST')

    const pollForm = formBody(stub.calls[1])
    expect(pollForm.get('client_id')).toBe(CLIENT_ID)
    expect(pollForm.get('grant_type')).toBe(MICROSOFT_DEVICE_CODE_GRANT)
    expect(pollForm.get('device_code')).toBe('device-secret-code')

    const xboxBody = jsonBody(stub.calls[3])
    const xboxProperties = xboxBody.Properties as Record<string, unknown>
    expect(xboxProperties.RpsTicket).toBe('d=microsoft-access-token')
    expect(xboxBody.RelyingParty).toBe(XBOX_RELYING_PARTY)
    expect(stub.calls[3].init?.headers).toMatchObject({ 'x-xbl-contract-version': '1' })

    const xstsBody = jsonBody(stub.calls[4])
    const xstsProperties = xstsBody.Properties as Record<string, unknown>
    expect(xstsProperties.UserTokens).toEqual(['xbox-live-token'])
    expect(xstsBody.RelyingParty).toBe(XBOX_XSTS_RELYING_PARTY)

    expect(jsonBody(stub.calls[5])).toEqual({
      identityToken: 'XBL3.0 x=user-hash;xsts-token'
    })

    const entitlementHeaders = stub.calls[6].init?.headers as Record<string, string>
    expect(entitlementHeaders.authorization).toBe('Bearer minecraft-access-token')
    const profileHeaders = stub.calls[7].init?.headers as Record<string, string>
    expect(profileHeaders.authorization).toBe('Bearer minecraft-access-token')

    const session = provider.takeSession(challenge.operationId)
    expect(session).toEqual({
      microsoft: {
        accessToken: 'microsoft-access-token',
        refreshToken: 'microsoft-refresh-token',
        expiresAt: '2026-01-01T01:00:00.000Z'
      },
      minecraft: {
        accessToken: 'minecraft-access-token',
        expiresAt: '2026-01-02T00:00:00.000Z',
        uuid: PROFILE_UUID,
        name: 'Tester'
      },
      xuid: '2535400000000001',
      userHash: 'user-hash'
    })
    expect(provider.takeSession(challenge.operationId)).toBeUndefined()
    expect(await provider.pollDeviceCode(challenge.operationId)).toMatchObject({
      status: 'completed'
    })
    expect(stub.calls).toHaveLength(8)
  })

  it('reports a missing Minecraft entitlement as an actionable error', async () => {
    const stub = createFetchSequence([
      deviceStep(),
      tokenStep(),
      ...fullChainSteps().slice(0, 3),
      {
        url: MINECRAFT_ENTITLEMENTS_ENDPOINT,
        respond: () => json({ items: [{ name: 'legacy_game', signature: 'x' }] })
      }
    ])
    const provider = new MicrosoftAuthProvider(providerOptions(stub))
    const { operationId } = await provider.beginDeviceCode()

    const error = await rejectionOf(provider.pollDeviceCode(operationId))
    expect(error).toMatchObject({ code: 'AUTH_ENTITLEMENT_REQUIRED', retryable: false })
    expect((error as { message: string }).message).toContain('游戏权益')
    expect(provider.takeSession(operationId)).toBeUndefined()
  })

  it('maps Xbox XErr 2148916233 to a Chinese account-creation hint', async () => {
    const stub = createFetchSequence([
      deviceStep(),
      tokenStep(),
      fullChainSteps()[0],
      {
        url: XSTS_AUTHORIZE_ENDPOINT,
        respond: () =>
          json({ Identity: '0', XErr: 2148916233 }, 401, {
            'x-err': '2148916233'
          })
      }
    ])
    const provider = new MicrosoftAuthProvider(providerOptions(stub))
    const { operationId } = await provider.beginDeviceCode()

    const error = await rejectionOf(provider.pollDeviceCode(operationId))
    expect(error).toMatchObject({
      code: 'AUTH_DEVICE_FLOW',
      retryable: false,
      context: expect.objectContaining({ xerr: 2148916233 })
    })
    expect((error as { message: string }).message).toContain('Xbox 档案')
  })

  it('handles user cancellation and clock-based device code expiry', async () => {
    const deniedStub = createFetchSequence([
      deviceStep(),
      tokenStep({ error: 'access_denied' }, 400)
    ])
    const deniedProvider = new MicrosoftAuthProvider(providerOptions(deniedStub))
    const denied = await deniedProvider.beginDeviceCode()
    expect(await deniedProvider.pollDeviceCode(denied.operationId)).toMatchObject({
      status: 'cancelled',
      error: expect.objectContaining({ code: 'AUTH_DEVICE_FLOW' })
    })

    let current = new Date(FIXED_NOW)
    const expiredStub = createFetchSequence([deviceStep()])
    const expiredProvider = new MicrosoftAuthProvider({
      ...providerOptions(expiredStub),
      now: () => current
    })
    const expiring = await expiredProvider.beginDeviceCode()
    current = new Date(current.getTime() + 16 * 60 * 1000)
    expect(await expiredProvider.pollDeviceCode(expiring.operationId)).toMatchObject({
      status: 'expired'
    })
    expect(expiredStub.calls).toHaveLength(1)
  })

  it('treats slow_down as pending and honours the requested interval', async () => {
    const stub = createFetchSequence([
      deviceStep(),
      tokenStep({ error: 'slow_down', interval: 10 }, 400),
      tokenStep({ error: 'authorization_pending' }, 400)
    ])
    const provider = new MicrosoftAuthProvider(providerOptions(stub))
    const { operationId } = await provider.beginDeviceCode()

    expect(await provider.pollDeviceCode(operationId)).toEqual({ status: 'pending' })
    expect(await provider.pollDeviceCode(operationId)).toEqual({ status: 'pending' })
    expect(stub.calls).toHaveLength(3)
  })

  it('refreshes a stored session and reruns the Minecraft chain', async () => {
    const initial: MicrosoftAccountSession = {
      microsoft: {
        accessToken: 'old-microsoft-token',
        refreshToken: 'old-refresh-token',
        expiresAt: '2026-01-01T00:30:00.000Z'
      },
      minecraft: {
        accessToken: 'old-minecraft-token',
        expiresAt: '2026-01-01T12:00:00.000Z',
        uuid: PROFILE_UUID,
        name: 'Tester'
      },
      xuid: '2535400000000001',
      userHash: 'user-hash'
    }
    const stub = createFetchSequence([
      tokenStep({
        token_type: 'Bearer',
        expires_in: 3600,
        access_token: 'new-microsoft-token',
        refresh_token: 'new-refresh-token'
      }),
      ...fullChainSteps()
    ])
    const provider = new MicrosoftAuthProvider(providerOptions(stub))

    const refreshed = await provider.refresh(initial)
    expect(refreshed.microsoft).toEqual({
      accessToken: 'new-microsoft-token',
      refreshToken: 'new-refresh-token',
      expiresAt: '2026-01-01T01:00:00.000Z'
    })
    expect(refreshed.minecraft).toEqual({
      accessToken: 'minecraft-access-token',
      expiresAt: '2026-01-02T00:00:00.000Z',
      uuid: PROFILE_UUID,
      name: 'Tester'
    })
    expect(refreshed.xuid).toBe('2535400000000001')

    const form = formBody(stub.calls[0])
    expect(form.get('grant_type')).toBe('refresh_token')
    expect(form.get('refresh_token')).toBe('old-refresh-token')
    expect(form.get('scope')).toBe(MICROSOFT_DEVICE_CODE_SCOPE)
    expect(jsonBody(stub.calls[1]).Properties).toMatchObject({
      RpsTicket: 'd=new-microsoft-token'
    })
  })

  it('requires a fresh login when the refresh token is rejected', async () => {
    const initial: MicrosoftAccountSession = {
      microsoft: {
        accessToken: 'old-microsoft-token',
        refreshToken: 'old-refresh-token',
        expiresAt: '2026-01-01T00:30:00.000Z'
      },
      minecraft: {
        accessToken: 'old-minecraft-token',
        expiresAt: '2026-01-01T12:00:00.000Z',
        uuid: PROFILE_UUID,
        name: 'Tester'
      }
    }
    const stub = createFetchSequence([
      tokenStep({ error: 'invalid_grant', error_description: 'expired' }, 400)
    ])
    const provider = new MicrosoftAuthProvider(providerOptions(stub))

    const error = await rejectionOf(provider.refresh(initial))
    expect(error).toMatchObject({
      code: 'AUTH_DEVICE_FLOW',
      retryable: false,
      context: expect.objectContaining({ reason: 'invalid_grant' }),
      nextActions: ['login']
    })
  })
})

describe('MicrosoftAuthProvider configuration', () => {
  it('is unavailable without a real client ID and never calls fetch', async () => {
    const stub = createFetchSequence([])
    for (const clientId of [undefined, '', 'YOUR_CLIENT_ID', 'replace-with-client-id']) {
      const provider = new MicrosoftAuthProvider({ fetchImpl: stub.fetchImpl, clientId })
      expect(provider.available).toBe(false)
      expect(provider.getStatus()).toMatchObject({
        id: 'microsoft',
        available: false,
        reason: expect.objectContaining({ code: 'AUTH_PROVIDER_UNAVAILABLE' })
      })
      expect(await rejectionOf(provider.beginDeviceCode())).toMatchObject({
        code: 'AUTH_PROVIDER_UNAVAILABLE'
      })
      expect(await rejectionOf(provider.refresh({} as MicrosoftAccountSession))).toMatchObject({
        code: 'AUTH_PROVIDER_UNAVAILABLE'
      })
    }
    expect(stub.calls).toHaveLength(0)
  })

  it('validates the public session shape without exposing it to renderers', () => {
    expect(
      parseMicrosoftAccountSession({
        microsoft: {
          accessToken: 'ms',
          refreshToken: 'refresh',
          expiresAt: FIXED_NOW
        },
        minecraft: {
          accessToken: 'mc',
          expiresAt: FIXED_NOW,
          uuid: PROFILE_UUID.toUpperCase(),
          name: 'Tester'
        }
      })
    ).toMatchObject({ minecraft: { uuid: PROFILE_UUID } })

    expect(parseMicrosoftAccountSession({ minecraft: {} })).toBeUndefined()
    expect(
      parseMicrosoftAccountSession({
        microsoft: { accessToken: '', refreshToken: 'x', expiresAt: FIXED_NOW },
        minecraft: {
          accessToken: 'mc',
          expiresAt: FIXED_NOW,
          uuid: PROFILE_UUID,
          name: 'Tester'
        }
      })
    ).toBeUndefined()
  })

  it('builds a provisional summary with a stable default key', () => {
    const session: MicrosoftAccountSession = {
      microsoft: { accessToken: 'ms', refreshToken: 'r', expiresAt: FIXED_NOW },
      minecraft: {
        accessToken: 'mc',
        expiresAt: FIXED_NOW,
        uuid: PROFILE_UUID,
        name: 'Tester'
      }
    }
    expect(accountSummaryFromMicrosoftSession(session, { storage: 'secure' })).toMatchObject({
      key: `microsoft:${PROFILE_UUID}`,
      providerId: 'microsoft',
      storage: 'secure',
      active: true
    })
    const summary = JSON.stringify(accountSummaryFromMicrosoftSession(session))
    expect(summary).not.toContain('"ms"')
    expect(summary).not.toContain('"mc"')
  })
})
