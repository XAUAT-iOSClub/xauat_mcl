export type YggdrasilErrorKind = 'http' | 'network' | 'contract'

export class YggdrasilError extends Error {
  constructor(
    readonly kind: YggdrasilErrorKind,
    message: string,
    readonly status?: number,
    readonly timedOut = false
  ) {
    super(message)
    this.name = 'YggdrasilError'
  }
}

export interface YggdrasilProfile {
  id: string
  name: string
}

export interface YggdrasilSessionPayload {
  accessToken: string
  clientToken: string
  profiles: YggdrasilProfile[]
  selectedProfileId?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseProfile(value: unknown): YggdrasilProfile | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.id !== 'string' || !/^[0-9a-f-]{32,36}$/i.test(value.id)) return undefined
  if (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > 64)
    return undefined
  return { id: value.id.toLowerCase(), name: value.name }
}

function parseProfiles(value: unknown): YggdrasilProfile[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value)) return undefined
  const profiles: YggdrasilProfile[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const profile = parseProfile(item)
    if (!profile) return undefined
    if (seen.has(profile.id)) continue
    seen.add(profile.id)
    profiles.push(profile)
  }
  return profiles
}

function parseSessionPayload(value: unknown, fallbackClientToken: string): YggdrasilSessionPayload {
  if (!isRecord(value)) throw new YggdrasilError('contract', '认证服务响应格式无效。')
  if (
    typeof value.accessToken !== 'string' ||
    value.accessToken.length === 0 ||
    value.accessToken.length > 4096
  ) {
    throw new YggdrasilError('contract', '认证服务响应缺少访问令牌。')
  }
  const clientToken =
    typeof value.clientToken === 'string' &&
    value.clientToken.length > 0 &&
    value.clientToken.length <= 4096
      ? value.clientToken
      : fallbackClientToken
  const profiles = parseProfiles(value.availableProfiles)
  if (!profiles) throw new YggdrasilError('contract', '认证服务返回的角色列表无效。')
  const selected = parseProfile(value.selectedProfile)
  return {
    accessToken: value.accessToken,
    clientToken,
    profiles,
    ...(selected ? { selectedProfileId: selected.id } : {})
  }
}

interface RequestOptions {
  allowEmpty?: boolean
  signal?: AbortSignal
}

export class YggdrasilClient {
  constructor(
    private readonly endpoint: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 20_000
  ) {}

  async authenticate(
    username: string,
    password: string,
    clientToken: string
  ): Promise<YggdrasilSessionPayload> {
    const payload = await this.request('/authserver/authenticate', {
      username,
      password,
      clientToken,
      agent: { name: 'Minecraft', version: 1 },
      requestUser: true
    })
    return parseSessionPayload(payload, clientToken)
  }

  async refresh(
    accessToken: string,
    clientToken: string,
    selectedProfile?: YggdrasilProfile
  ): Promise<YggdrasilSessionPayload> {
    const payload = await this.request('/authserver/refresh', {
      accessToken,
      clientToken,
      requestUser: true,
      ...(selectedProfile ? { selectedProfile } : {})
    })
    const parsed = parseSessionPayload(payload, clientToken)
    return {
      ...parsed,
      ...(selectedProfile && !parsed.selectedProfileId
        ? { selectedProfileId: selectedProfile.id }
        : {})
    }
  }

  async validate(accessToken: string, clientToken: string): Promise<boolean> {
    try {
      await this.request('/authserver/validate', { accessToken, clientToken }, { allowEmpty: true })
      return true
    } catch (error) {
      if (
        error instanceof YggdrasilError &&
        error.kind === 'http' &&
        (error.status === 400 || error.status === 401 || error.status === 403)
      ) {
        return false
      }
      throw error
    }
  }

  async invalidate(accessToken: string, clientToken: string): Promise<void> {
    await this.request('/authserver/invalidate', { accessToken, clientToken }, { allowEmpty: true })
  }

  private async request(
    path: string,
    body: unknown,
    options: RequestOptions = {}
  ): Promise<unknown> {
    const base = this.endpoint.replace(/\/+$/, '')
    const url = `${base}${path}`
    const controller = new AbortController()
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.timeoutMs)
    const onAbort = (): void => controller.abort()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      let response: Response
      try {
        response = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
          redirect: 'follow'
        })
      } catch {
        throw new YggdrasilError(
          'network',
          timedOut ? '认证请求超时。' : '无法连接认证服务。',
          undefined,
          timedOut
        )
      }
      if (response.status === 204) {
        if (options.allowEmpty) return undefined
        throw new YggdrasilError('contract', '认证服务响应为空。', 204)
      }
      if (!response.ok) {
        throw new YggdrasilError('http', '认证服务返回错误。', response.status)
      }
      let text: string
      try {
        text = await response.text()
      } catch {
        throw new YggdrasilError('network', '读取认证响应失败。', undefined, timedOut)
      }
      if (options.allowEmpty && text.trim().length === 0) return undefined
      try {
        return JSON.parse(text) as unknown
      } catch {
        throw new YggdrasilError('contract', '认证服务响应不是合法 JSON。', response.status)
      }
    } finally {
      clearTimeout(timeout)
      options.signal?.removeEventListener('abort', onAbort)
    }
  }
}
