import { randomUUID } from 'node:crypto'
import type {
  AccountSummary,
  AuthProviderStatus,
  DeviceCodeChallenge,
  LoginPollResult
} from '../../shared/dto-capabilities'
import {
  businessError,
  isBusinessError,
  type BusinessError,
  type NextAction
} from '../../shared/errors'
import { hasControlChars } from '../../shared/paths'
import { redactText } from '../diagnostics/redact'

export const MICROSOFT_DEVICE_CODE_ENDPOINT =
  'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode'
export const MICROSOFT_TOKEN_ENDPOINT =
  'https://login.microsoftonline.com/consumers/oauth2/v2.0/token'
export const XBOX_USER_AUTH_ENDPOINT = 'https://user.auth.xboxlive.com/user/authenticate'
export const XSTS_AUTHORIZE_ENDPOINT = 'https://xsts.auth.xboxlive.com/xsts/authorize'
export const MINECRAFT_LOGIN_ENDPOINT =
  'https://api.minecraftservices.com/authentication/login_with_xbox'
export const MINECRAFT_ENTITLEMENTS_ENDPOINT =
  'https://api.minecraftservices.com/entitlements/mcstore'
export const MINECRAFT_PROFILE_ENDPOINT = 'https://api.minecraftservices.com/minecraft/profile'

export const MICROSOFT_DEVICE_CODE_SCOPE = 'XboxLive.signin offline_access'
export const MICROSOFT_DEVICE_CODE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'
export const XBOX_RELYING_PARTY = 'http://auth.xboxlive.com'
export const XBOX_XSTS_RELYING_PARTY = 'rp://api.minecraftservices.com/'

const MAX_RESPONSE_BYTES = 256 * 1024
const MAX_OAUTH_TOKEN_LENGTH = 16_384
const MAX_REFRESH_TOKEN_LENGTH = 16_384
const MAX_XBOX_TOKEN_LENGTH = 16_384
const MAX_OPERATIONS = 32
const DEFAULT_DEVICE_CODE_INTERVAL_SECONDS = 5
const MAX_DEVICE_CODE_INTERVAL_MS = 60_000

const UUID_PATTERN = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i

export interface MicrosoftSessionTokens {
  accessToken: string
  refreshToken: string
  expiresAt: string
}

export interface MinecraftSessionTokens {
  accessToken: string
  expiresAt: string
  uuid: string
  name: string
}

/** Internal Microsoft session. Tokens never leave main/core through DTOs. */
export interface MicrosoftAccountSession {
  microsoft: MicrosoftSessionTokens
  minecraft: MinecraftSessionTokens
  xuid?: string
  userHash?: string
}

export interface MicrosoftAuthProviderOptions {
  fetchImpl?: typeof fetch
  clientId?: string | null
  timeoutMs?: number
  now?: () => Date
  /** Storage label used for the provisional account summary in poll results. */
  storage?: 'secure' | 'memory'
}

export interface MicrosoftAccountSummaryOptions {
  storage?: 'secure' | 'memory'
  active?: boolean
  key?: string
}

interface DeviceCodeOperation {
  operationId: string
  deviceCode?: string
  intervalMs: number
  expiresAtMs: number
  terminal?: LoginPollResult
}

interface XboxAuthorization {
  token: string
  userHash: string
  xuid?: string
}

interface OAuthTokenSet {
  accessToken: string
  refreshToken: string
  expiresAt: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nowOf(options: MicrosoftAuthProviderOptions): Date {
  const value = options.now ? options.now() : new Date()
  return Number.isNaN(value.getTime()) ? new Date() : value
}

function providerUnavailable(message: string): BusinessError {
  return businessError('AUTH_PROVIDER_UNAVAILABLE', {
    message,
    retryable: false,
    nextActions: ['configure']
  })
}

function deviceFlowError(
  message: string,
  context?: BusinessError['context'],
  options: { retryable?: boolean; nextActions?: NextAction[] } = {}
): BusinessError {
  return businessError('AUTH_DEVICE_FLOW', {
    message,
    ...(context ? { context } : {}),
    ...(options.retryable !== undefined ? { retryable: options.retryable } : {}),
    ...(options.nextActions ? { nextActions: options.nextActions } : {})
  })
}

function normalizedClientId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 200 || hasControlChars(trimmed)) return undefined
  if (/replace[-_ ]?with|your[-_ ]?client|placeholder|changeme|example/i.test(trimmed)) {
    return undefined
  }
  return trimmed
}

function safeReason(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 200 || hasControlChars(trimmed)) return undefined
  return redactText(trimmed)
}

function requiredString(value: unknown, _field: string, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength) return undefined
  return trimmed
}

function positiveInteger(value: unknown, min: number, max: number): number | undefined {
  const parsed =
    typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return undefined
  return parsed
}

function validIsoDate(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function parseXerr(value: unknown): number | string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (/^\d{1,12}$/.test(trimmed)) return Number(trimmed)
  return safeReason(trimmed)
}

function parseDisplayClaims(value: unknown): { userHash: string; xuid?: string } | undefined {
  if (!isRecord(value) || !isRecord(value.DisplayClaims)) return undefined
  const xui = value.DisplayClaims.xui
  if (!Array.isArray(xui) || xui.length === 0) return undefined
  const first = xui.find((item) => isRecord(item))
  if (!isRecord(first)) return undefined
  const userHash = requiredString(first.uhs, 'uhs', 128)
  if (!userHash) return undefined
  const xuid = requiredString(first.xid, 'xuid', 128)
  return { userHash, ...(xuid ? { xuid } : {}) }
}

async function readBoundedText(response: Response, limit: number): Promise<string | undefined> {
  const stream = response.body
  if (!stream) {
    const text = await response.text()
    return Buffer.byteLength(text, 'utf8') > limit ? undefined : text
  }
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let received = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > limit) {
        await reader.cancel().catch(() => undefined)
        return undefined
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    return text
  } finally {
    reader.releaseLock()
  }
}

/**
 * Builds the renderer-facing account summary from an internal Microsoft
 * session. `key` and `storage` are provisional; AccountStore.upsertMicrosoft
 * returns the stable persisted summary.
 */
export function accountSummaryFromMicrosoftSession(
  session: MicrosoftAccountSession,
  options: MicrosoftAccountSummaryOptions = {}
): AccountSummary {
  const uuid = session.minecraft.uuid
  return {
    key: options.key ?? `microsoft:${uuid}`,
    providerId: 'microsoft',
    displayName: session.minecraft.name,
    profiles: [{ id: uuid, name: session.minecraft.name }],
    selectedProfileId: uuid,
    valid: true,
    storage: options.storage ?? 'memory',
    active: options.active ?? true
  }
}

export function parseMicrosoftAccountSession(value: unknown): MicrosoftAccountSession | undefined {
  if (!isRecord(value) || !isRecord(value.microsoft) || !isRecord(value.minecraft)) {
    return undefined
  }
  const microsoft = value.microsoft
  const minecraft = value.minecraft
  const microsoftAccessToken = requiredString(
    microsoft.accessToken,
    'microsoft.accessToken',
    MAX_OAUTH_TOKEN_LENGTH
  )
  const refreshToken = requiredString(
    microsoft.refreshToken,
    'microsoft.refreshToken',
    MAX_REFRESH_TOKEN_LENGTH
  )
  const minecraftAccessToken = requiredString(
    minecraft.accessToken,
    'minecraft.accessToken',
    MAX_OAUTH_TOKEN_LENGTH
  )
  if (!microsoftAccessToken || !refreshToken || !minecraftAccessToken) return undefined
  if (!validIsoDate(microsoft.expiresAt) || !validIsoDate(minecraft.expiresAt)) return undefined
  if (
    typeof minecraft.uuid !== 'string' ||
    !UUID_PATTERN.test(minecraft.uuid) ||
    typeof minecraft.name !== 'string' ||
    minecraft.name.length === 0 ||
    minecraft.name.length > 64 ||
    hasControlChars(minecraft.name)
  ) {
    return undefined
  }
  const xuid = value.xuid === undefined ? undefined : requiredString(value.xuid, 'xuid', 128)
  if (value.xuid !== undefined && !xuid) return undefined
  const userHash =
    value.userHash === undefined ? undefined : requiredString(value.userHash, 'userHash', 128)
  if (value.userHash !== undefined && !userHash) return undefined
  return {
    microsoft: {
      accessToken: microsoftAccessToken,
      refreshToken,
      expiresAt: microsoft.expiresAt
    },
    minecraft: {
      accessToken: minecraftAccessToken,
      expiresAt: minecraft.expiresAt,
      uuid: minecraft.uuid.toLowerCase(),
      name: minecraft.name
    },
    ...(xuid ? { xuid } : {}),
    ...(userHash ? { userHash } : {})
  }
}

export class MicrosoftAuthProvider {
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly now: () => Date
  private readonly storage: 'secure' | 'memory'
  private readonly configuredClientId?: string
  private readonly unavailableReason?: BusinessError
  private readonly operations = new Map<string, DeviceCodeOperation>()
  private readonly completedSessions = new Map<string, MicrosoftAccountSession>()

  constructor(options: MicrosoftAuthProviderOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs =
      typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 15_000
    this.now = () => nowOf(options)
    this.storage = options.storage ?? 'memory'
    const clientId = normalizedClientId(options.clientId)
    if (clientId) {
      this.configuredClientId = clientId
    } else {
      this.unavailableReason = providerUnavailable(
        '尚未配置 Microsoft 登录的 client ID，无法使用 Microsoft 账号登录。'
      )
    }
  }

  get available(): boolean {
    return this.configuredClientId !== undefined
  }

  getStatus(): AuthProviderStatus {
    return {
      id: 'microsoft',
      label: 'Microsoft 账号',
      available: this.available,
      ...(this.unavailableReason ? { reason: this.unavailableReason } : {})
    }
  }

  private assertAvailable(): string {
    if (!this.configuredClientId) {
      throw (
        this.unavailableReason ??
        providerUnavailable('尚未配置 Microsoft 登录的 client ID，无法使用 Microsoft 账号登录。')
      )
    }
    return this.configuredClientId
  }

  private nowMs(): number {
    return this.now().getTime()
  }

  private pruneOperations(): void {
    while (this.operations.size >= MAX_OPERATIONS) {
      const oldest = this.operations.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.operations.delete(oldest)
      this.completedSessions.delete(oldest)
    }
  }

  private finish(operation: DeviceCodeOperation, result: LoginPollResult): LoginPollResult {
    operation.terminal = result
    operation.deviceCode = undefined
    return result
  }

  private async fetchPayload(
    url: string,
    init: RequestInit,
    action: string,
    signal?: AbortSignal
  ): Promise<{ response: Response; payload?: Record<string, unknown> }> {
    const controller = new AbortController()
    let timedOut = false
    let cancelled = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.timeoutMs)
    const onAbort = (): void => {
      cancelled = true
      controller.abort()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const response = await this.fetchImpl(url, { ...init, signal: controller.signal })
      let text: string | undefined
      try {
        text = await readBoundedText(response, MAX_RESPONSE_BYTES)
      } catch (error) {
        if (isBusinessError(error)) throw error
        throw deviceFlowError(
          timedOut
            ? '连接 Microsoft 登录服务超时，请稍后重试。'
            : cancelled
              ? 'Microsoft 登录请求已取消。'
              : '读取 Microsoft 登录服务响应失败，请稍后重试。',
          { timedOut, cancelled },
          { retryable: !cancelled, ...(cancelled ? { nextActions: ['login'] } : {}) }
        )
      }
      if (text === undefined) {
        throw deviceFlowError(`${action}失败：Microsoft 登录服务响应过大。`, undefined, {
          retryable: true
        })
      }
      if (text.trim().length === 0) return { response }
      let payload: unknown
      try {
        payload = JSON.parse(text) as unknown
      } catch {
        throw deviceFlowError(`${action}失败：Microsoft 登录服务返回的内容不是有效 JSON。`, {
          reason: 'contract'
        })
      }
      if (!isRecord(payload)) {
        throw deviceFlowError(`${action}失败：Microsoft 登录服务返回了无效响应。`, {
          reason: 'contract'
        })
      }
      return { response, payload }
    } catch (error) {
      if (isBusinessError(error)) throw error
      throw deviceFlowError(
        timedOut
          ? '连接 Microsoft 登录服务超时，请稍后重试。'
          : cancelled
            ? 'Microsoft 登录请求已取消。'
            : '无法连接 Microsoft 登录服务，请检查网络后重试。',
        { timedOut, cancelled },
        { retryable: !cancelled, ...(cancelled ? { nextActions: ['login'] } : {}) }
      )
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  private requirePayload(
    payload: Record<string, unknown> | undefined,
    action: string
  ): Record<string, unknown> {
    if (!payload) {
      throw deviceFlowError(`${action}失败：Microsoft 登录服务返回了空响应。`, {
        reason: 'contract'
      })
    }
    return payload
  }

  private tokenForm(): URLSearchParams {
    return new URLSearchParams()
  }

  async beginDeviceCode(signal?: AbortSignal): Promise<DeviceCodeChallenge> {
    const clientId = this.assertAvailable()
    const form = this.tokenForm()
    form.set('client_id', clientId)
    form.set('scope', MICROSOFT_DEVICE_CODE_SCOPE)
    const { response, payload } = await this.fetchPayload(
      MICROSOFT_DEVICE_CODE_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json'
        },
        body: form.toString()
      },
      '获取 Microsoft 设备码',
      signal
    )
    if (!response.ok) {
      const reason = safeReason(
        isRecord(payload) && typeof payload.error === 'string' ? payload.error : undefined
      )
      throw deviceFlowError('获取 Microsoft 设备码失败，请稍后重试。', {
        status: response.status,
        ...(reason ? { reason } : {})
      })
    }
    const body = this.requirePayload(payload, '获取 Microsoft 设备码')
    const deviceCode = requiredString(body.device_code, 'device_code', MAX_OAUTH_TOKEN_LENGTH)
    const userCode = requiredString(body.user_code, 'user_code', 128)
    const expiresIn = positiveInteger(body.expires_in, 1, 604_800)
    if (!deviceCode || !userCode || !expiresIn || hasControlChars(userCode)) {
      throw deviceFlowError('获取 Microsoft 设备码失败：响应缺少必要字段。', {
        reason: 'contract'
      })
    }
    const verificationUri = this.parseVerificationUri(body.verification_uri)
    const intervalSeconds =
      positiveInteger(body.interval, 1, 300) ?? DEFAULT_DEVICE_CODE_INTERVAL_SECONDS
    const expiry = new Date(this.nowMs() + expiresIn * 1000)
    const providedMessage =
      typeof body.message === 'string' &&
      body.message.length > 0 &&
      body.message.length <= 512 &&
      !hasControlChars(body.message)
        ? body.message
        : undefined
    const operationId = randomUUID()
    this.pruneOperations()
    this.operations.set(operationId, {
      operationId,
      deviceCode,
      intervalMs: intervalSeconds * 1000,
      expiresAtMs: expiry.getTime()
    })
    return {
      operationId,
      userCode,
      verificationUri,
      expiresAt: expiry.toISOString(),
      intervalMs: intervalSeconds * 1000,
      message:
        providedMessage ??
        `请在浏览器中打开 ${verificationUri}，输入代码 ${userCode} 完成 Microsoft 登录。`
    }
  }

  private parseVerificationUri(value: unknown): string {
    if (typeof value !== 'string' || value.length === 0 || value.length > 512) {
      throw deviceFlowError('获取 Microsoft 设备码失败：验证地址无效。', { reason: 'contract' })
    }
    let parsed: URL
    try {
      parsed = new URL(value.trim())
    } catch {
      throw deviceFlowError('获取 Microsoft 设备码失败：验证地址无效。', { reason: 'contract' })
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw deviceFlowError('获取 Microsoft 设备码失败：验证地址无效。', { reason: 'contract' })
    }
    return parsed.toString()
  }

  async pollDeviceCode(operationId: string, signal?: AbortSignal): Promise<LoginPollResult> {
    const clientId = this.assertAvailable()
    const operation = typeof operationId === 'string' ? this.operations.get(operationId) : undefined
    if (!operation) throw businessError('AUTH_OPERATION_NOT_FOUND')
    if (operation.terminal) return { ...operation.terminal }
    if (this.nowMs() >= operation.expiresAtMs) {
      return this.finish(operation, {
        status: 'expired',
        error: deviceFlowError('Microsoft 设备码已过期，请重新获取设备码。', {
          reason: 'expired_token'
        })
      })
    }
    const deviceCode = operation.deviceCode
    if (!deviceCode) throw businessError('AUTH_OPERATION_NOT_FOUND')
    const form = this.tokenForm()
    form.set('client_id', clientId)
    form.set('grant_type', MICROSOFT_DEVICE_CODE_GRANT)
    form.set('device_code', deviceCode)
    const { response, payload } = await this.fetchPayload(
      MICROSOFT_TOKEN_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json'
        },
        body: form.toString()
      },
      '轮询 Microsoft 设备码',
      signal
    )
    if (!response.ok) {
      const reason =
        payload && typeof payload.error === 'string' ? safeReason(payload.error) : undefined
      if (reason === 'authorization_pending') return { status: 'pending' }
      if (reason === 'slow_down') {
        const requested = positiveInteger(payload?.interval, 1, 300)
        const increase = requested ? requested * 1000 : 5000
        operation.intervalMs = Math.min(
          MAX_DEVICE_CODE_INTERVAL_MS,
          Math.max(operation.intervalMs + 5000, increase)
        )
        return { status: 'pending' }
      }
      if (reason === 'expired_token') {
        return this.finish(operation, {
          status: 'expired',
          error: deviceFlowError('Microsoft 设备码已过期，请重新获取设备码。', {
            reason: 'expired_token'
          })
        })
      }
      if (reason === 'access_denied') {
        return this.finish(operation, {
          status: 'cancelled',
          error: deviceFlowError('Microsoft 登录已被取消或未获授权，请重试。', {
            reason: 'access_denied'
          })
        })
      }
      if (reason) {
        return this.finish(operation, {
          status: 'failed',
          error: deviceFlowError('Microsoft 登录未完成，请重新获取设备码后重试。', {
            reason,
            status: response.status
          })
        })
      }
      throw deviceFlowError('Microsoft 登录服务暂时不可用，请稍后重试。', {
        status: response.status
      })
    }
    const body = this.requirePayload(payload, '轮询 Microsoft 设备码')
    const accessToken = requiredString(body.access_token, 'access_token', MAX_OAUTH_TOKEN_LENGTH)
    const refreshToken = requiredString(
      body.refresh_token,
      'refresh_token',
      MAX_REFRESH_TOKEN_LENGTH
    )
    const expiresIn = positiveInteger(body.expires_in, 1, 604_800)
    if (!accessToken || !refreshToken || !expiresIn) {
      throw deviceFlowError('Microsoft 登录失败：令牌响应缺少必要字段。', {
        reason: 'contract'
      })
    }
    const tokens: OAuthTokenSet = {
      accessToken,
      refreshToken,
      expiresAt: new Date(this.nowMs() + expiresIn * 1000).toISOString()
    }
    let session: MicrosoftAccountSession
    try {
      session = await this.completeMicrosoftLogin(tokens, signal)
    } catch (error) {
      // A consumed device code cannot be polled again; force a fresh login.
      this.operations.delete(operation.operationId)
      this.completedSessions.delete(operation.operationId)
      throw error
    }
    this.completedSessions.set(operation.operationId, session)
    return this.finish(operation, {
      status: 'completed',
      account: accountSummaryFromMicrosoftSession(session, { storage: this.storage })
    })
  }

  /**
   * Hands the freshly created Microsoft session to the main process once so it
   * can be written to the account store. The renderer never receives this.
   */
  takeSession(operationId: string): MicrosoftAccountSession | undefined {
    const session = this.completedSessions.get(operationId)
    if (!session) return undefined
    this.completedSessions.delete(operationId)
    return {
      microsoft: { ...session.microsoft },
      minecraft: { ...session.minecraft },
      ...(session.xuid ? { xuid: session.xuid } : {}),
      ...(session.userHash ? { userHash: session.userHash } : {})
    }
  }

  cancel(operationId: string): boolean {
    this.completedSessions.delete(operationId)
    return this.operations.delete(operationId)
  }

  dispose(): void {
    this.operations.clear()
    this.completedSessions.clear()
  }

  async refresh(
    session: MicrosoftAccountSession,
    signal?: AbortSignal
  ): Promise<MicrosoftAccountSession> {
    const clientId = this.assertAvailable()
    const parsed = parseMicrosoftAccountSession(session)
    if (!parsed) {
      throw deviceFlowError('Microsoft 会话数据无效，请重新登录。', { reason: 'invalid-session' })
    }
    const form = this.tokenForm()
    form.set('client_id', clientId)
    form.set('grant_type', 'refresh_token')
    form.set('refresh_token', parsed.microsoft.refreshToken)
    form.set('scope', MICROSOFT_DEVICE_CODE_SCOPE)
    const { response, payload } = await this.fetchPayload(
      MICROSOFT_TOKEN_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json'
        },
        body: form.toString()
      },
      '刷新 Microsoft 登录',
      signal
    )
    if (!response.ok) {
      const reason =
        payload && typeof payload.error === 'string' ? safeReason(payload.error) : undefined
      if (reason === 'invalid_grant' || reason === 'interaction_required') {
        throw deviceFlowError(
          'Microsoft 登录已失效，请重新登录。',
          { reason },
          {
            retryable: false,
            nextActions: ['login']
          }
        )
      }
      throw deviceFlowError('刷新 Microsoft 登录失败，请重新登录。', {
        status: response.status,
        ...(reason ? { reason } : {})
      })
    }
    const body = this.requirePayload(payload, '刷新 Microsoft 登录')
    const accessToken = requiredString(body.access_token, 'access_token', MAX_OAUTH_TOKEN_LENGTH)
    const expiresIn = positiveInteger(body.expires_in, 1, 604_800)
    if (!accessToken || !expiresIn) {
      throw deviceFlowError('刷新 Microsoft 登录失败：令牌响应缺少必要字段。', {
        reason: 'contract'
      })
    }
    const refreshToken =
      requiredString(body.refresh_token, 'refresh_token', MAX_REFRESH_TOKEN_LENGTH) ??
      parsed.microsoft.refreshToken
    const tokens: OAuthTokenSet = {
      accessToken,
      refreshToken,
      expiresAt: new Date(this.nowMs() + expiresIn * 1000).toISOString()
    }
    const refreshed = await this.completeMicrosoftLogin(tokens, signal)
    return {
      ...refreshed,
      ...(refreshed.xuid || parsed.xuid ? { xuid: refreshed.xuid ?? parsed.xuid } : {}),
      ...(refreshed.userHash || parsed.userHash
        ? { userHash: refreshed.userHash ?? parsed.userHash }
        : {})
    }
  }

  private async completeMicrosoftLogin(
    tokens: OAuthTokenSet,
    signal?: AbortSignal
  ): Promise<MicrosoftAccountSession> {
    const xbox = await this.authenticateXbox(tokens.accessToken, signal)
    const xsts = await this.authorizeXsts(xbox.token, signal)
    const minecraftToken = await this.loginMinecraft(xsts.token, xsts.userHash, signal)
    await this.requireEntitlements(minecraftToken.accessToken, signal)
    const profile = await this.fetchProfile(minecraftToken.accessToken, signal)
    return {
      microsoft: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt
      },
      minecraft: {
        accessToken: minecraftToken.accessToken,
        expiresAt: minecraftToken.expiresAt,
        uuid: profile.uuid,
        name: profile.name
      },
      ...((xsts.xuid ?? xbox.xuid) ? { xuid: xsts.xuid ?? xbox.xuid } : {}),
      userHash: xsts.userHash
    }
  }

  private async authenticateXbox(
    microsoftAccessToken: string,
    signal?: AbortSignal
  ): Promise<XboxAuthorization> {
    const { response, payload } = await this.fetchPayload(
      XBOX_USER_AUTH_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-xbl-contract-version': '1'
        },
        body: JSON.stringify({
          Properties: {
            AuthMethod: 'RPS',
            SiteName: 'user.auth.xboxlive.com',
            RpsTicket: `d=${microsoftAccessToken}`
          },
          RelyingParty: XBOX_RELYING_PARTY,
          TokenType: 'JWT'
        })
      },
      '登录 Xbox Live',
      signal
    )
    if (!response.ok) throw this.xboxFailure(response, payload, '登录 Xbox Live 失败')
    const body = this.requirePayload(payload, '登录 Xbox Live')
    const token = requiredString(body.Token, 'Token', MAX_XBOX_TOKEN_LENGTH)
    const claims = parseDisplayClaims(body)
    if (!token || !claims) {
      throw deviceFlowError('登录 Xbox Live 失败：响应格式无效。', { reason: 'contract' })
    }
    return {
      token,
      userHash: claims.userHash,
      ...(claims.xuid ? { xuid: claims.xuid } : {})
    }
  }

  private async authorizeXsts(xboxToken: string, signal?: AbortSignal): Promise<XboxAuthorization> {
    const { response, payload } = await this.fetchPayload(
      XSTS_AUTHORIZE_ENDPOINT,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-xbl-contract-version': '1'
        },
        body: JSON.stringify({
          Properties: {
            SandboxId: 'RETAIL',
            UserTokens: [xboxToken]
          },
          RelyingParty: XBOX_XSTS_RELYING_PARTY,
          TokenType: 'JWT'
        })
      },
      '获取 Xbox 授权令牌',
      signal
    )
    if (!response.ok) throw this.xboxFailure(response, payload, '获取 Xbox 授权令牌失败')
    const body = this.requirePayload(payload, '获取 Xbox 授权令牌')
    const token = requiredString(body.Token, 'Token', MAX_XBOX_TOKEN_LENGTH)
    const claims = parseDisplayClaims(body)
    if (!token || !claims) {
      throw deviceFlowError('获取 Xbox 授权令牌失败：响应格式无效。', { reason: 'contract' })
    }
    return {
      token,
      userHash: claims.userHash,
      ...(claims.xuid ? { xuid: claims.xuid } : {})
    }
  }

  private xboxFailure(
    response: Response,
    payload: Record<string, unknown> | undefined,
    action: string
  ): BusinessError {
    const xerr =
      parseXerr(response.headers.get('x-err')) ??
      parseXerr(payload?.XErr) ??
      parseXerr(payload?.xerr)
    let message = `${action}：Xbox Live 返回错误，请稍后重试。`
    let retryable = true
    let nextActions: NextAction[] = ['retry']
    if (xerr === 2148916233) {
      message = '该 Microsoft 账号尚未创建 Xbox 档案，请先在 Xbox 官网登录一次后重试。'
      retryable = false
      nextActions = ['retry']
    } else if (xerr === 2148916235) {
      message = '该 Microsoft 账号所在地区不支持 Xbox Live，无法登录 Minecraft。'
      retryable = false
      nextActions = []
    } else if (xerr === 2148916238) {
      message = '该 Microsoft 账号是受家庭组管理的儿童账号，需要由家庭组织者调整设置后重试。'
      retryable = false
      nextActions = []
    } else if (xerr === 2148916227) {
      message = '该 Xbox 账号已被封禁，无法登录 Minecraft。'
      retryable = false
      nextActions = []
    }
    return deviceFlowError(
      message,
      { status: response.status, ...(xerr !== undefined ? { xerr } : {}) },
      { retryable, nextActions }
    )
  }

  private async loginMinecraft(
    xstsToken: string,
    userHash: string,
    signal?: AbortSignal
  ): Promise<{ accessToken: string; expiresAt: string }> {
    const { response, payload } = await this.fetchPayload(
      MINECRAFT_LOGIN_ENDPOINT,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ identityToken: `XBL3.0 x=${userHash};${xstsToken}` })
      },
      '登录 Minecraft 服务',
      signal
    )
    if (!response.ok) {
      const reason = safeReason(payload?.errorMessage)
      throw deviceFlowError('登录 Minecraft 服务失败，请稍后重试。', {
        status: response.status,
        ...(reason ? { reason } : {})
      })
    }
    const body = this.requirePayload(payload, '登录 Minecraft 服务')
    const accessToken = requiredString(body.access_token, 'access_token', MAX_OAUTH_TOKEN_LENGTH)
    const expiresIn = positiveInteger(body.expires_in, 1, 604_800)
    if (!accessToken || !expiresIn) {
      throw deviceFlowError('登录 Minecraft 服务失败：响应缺少必要字段。', {
        reason: 'contract'
      })
    }
    return {
      accessToken,
      expiresAt: new Date(this.nowMs() + expiresIn * 1000).toISOString()
    }
  }

  private entitlementError(): BusinessError {
    return businessError('AUTH_ENTITLEMENT_REQUIRED', {
      message: '该 Microsoft 账号没有可用的 Minecraft 游戏权益，无法登录。',
      retryable: false,
      nextActions: ['login']
    })
  }

  private async requireEntitlements(
    minecraftAccessToken: string,
    signal?: AbortSignal
  ): Promise<void> {
    const { response, payload } = await this.fetchPayload(
      MINECRAFT_ENTITLEMENTS_ENDPOINT,
      {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${minecraftAccessToken}`
        }
      },
      '检查 Minecraft 游戏权益',
      signal
    )
    if (response.status === 401 || response.status === 403) throw this.entitlementError()
    if (!response.ok) {
      throw deviceFlowError('检查 Minecraft 游戏权益失败，请稍后重试。', {
        status: response.status
      })
    }
    const body = this.requirePayload(payload, '检查 Minecraft 游戏权益')
    if (!Array.isArray(body.items)) {
      throw deviceFlowError('检查 Minecraft 游戏权益失败：响应格式无效。', {
        reason: 'contract'
      })
    }
    const names = body.items
      .filter((item): item is Record<string, unknown> => isRecord(item))
      .map((item) => (typeof item.name === 'string' ? item.name : undefined))
      .filter((name): name is string => name !== undefined)
    if (!names.includes('product_minecraft') && !names.includes('game_minecraft')) {
      throw this.entitlementError()
    }
  }

  private async fetchProfile(
    minecraftAccessToken: string,
    signal?: AbortSignal
  ): Promise<{ uuid: string; name: string }> {
    const { response, payload } = await this.fetchPayload(
      MINECRAFT_PROFILE_ENDPOINT,
      {
        method: 'GET',
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${minecraftAccessToken}`
        }
      },
      '读取 Minecraft 角色',
      signal
    )
    if (response.status === 401 || response.status === 403) throw this.entitlementError()
    if (response.status === 404) {
      throw deviceFlowError(
        '该 Microsoft 账号尚未创建 Minecraft 角色，请先在官方启动器中创建角色后重试。',
        { reason: 'no-profile' },
        { retryable: false, nextActions: ['login'] }
      )
    }
    if (!response.ok) {
      throw deviceFlowError('读取 Minecraft 角色失败，请稍后重试。', {
        status: response.status
      })
    }
    const body = this.requirePayload(payload, '读取 Minecraft 角色')
    if (
      typeof body.id !== 'string' ||
      !UUID_PATTERN.test(body.id) ||
      typeof body.name !== 'string' ||
      body.name.trim().length === 0 ||
      body.name.length > 64 ||
      hasControlChars(body.name)
    ) {
      throw deviceFlowError('读取 Minecraft 角色失败：响应格式无效。', { reason: 'contract' })
    }
    return { uuid: body.id.toLowerCase(), name: body.name.trim() }
  }
}
