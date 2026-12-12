import { createHash } from 'node:crypto'
import { PUBLIC_CONFIG } from '../../shared/config'
import type { IssuerSummary } from '../../shared/dto-capabilities'
import { businessError, type BusinessError } from '../../shared/errors'
import { hasControlChars } from '../../shared/paths'
import { quarantineFile, readJsonFile, writeJsonAtomic } from '../fs/atomic'

export const ISSUERS_SCHEMA_VERSION = 1
export const BUILTIN_COMMUNITY_ISSUER_ID = 'builtin-community'
export const BUILTIN_COMMUNITY_ISSUER_NAME = '仙建世界社团认证'
export const ISSUER_URL_MAX_LENGTH = 512
export const ISSUER_NAME_MAX_LENGTH = 60
export const DEFAULT_PROBE_TIMEOUT_MS = 10_000
export const PROBE_MAX_RESPONSE_BYTES = 256 * 1024

const CUSTOM_ISSUER_ID = /^custom-[0-9a-f]{16}$/
const MAX_PARSED_URL_INPUT = 2048
const MAX_SERVER_NAME = 128
const MAX_PUBLIC_KEY_LENGTH = 4096

/** Persisted issuer record. URLs are canonical: HTTPS, no trailing slash. */
export interface IssuerRecord {
  id: string
  name: string
  url: string
  builtin: boolean
  createdAt: string
}

/**
 * IssuerSummary plus the persisted creation timestamp. The DTO does not carry
 * createdAt, so list() returns this structural extension.
 */
export interface IssuerEntry extends IssuerSummary {
  createdAt: string
}

export type IssuerProbeResult =
  { reachable: true; serverName: string } | { reachable: false; reason: string }

export interface IssuerStoreOptions {
  fetchImpl?: typeof fetch
  timeoutMs?: number
  now?: () => Date
  /** Optional provider for account counts, typically AccountStore.countByIssuer. */
  accountCounts?: (issuerId: string) => number
}

export interface IssuersLoadResult {
  issuers: IssuerEntry[]
  readOnly: boolean
  warnings: BusinessError[]
}

export interface AddIssuerInput {
  url: string
  name?: string
}

interface IssuersFile {
  schemaVersion: 1
  issuers: IssuerRecord[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function issuerInvalid(message: string, context?: BusinessError['context']): BusinessError {
  return businessError('AUTH_ISSUER_INVALID', {
    ...(context ? { context } : {}),
    message
  })
}

function isPrivateIpv4(value: string): boolean {
  const parts = value.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return true
  }
  const [a, b] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && (b === 0 || b === 168)) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a >= 224) return true
  return false
}

function isPrivateIpv6(hostname: string): boolean {
  const halves = hostname.split('::')
  if (halves.length > 2) return true
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let groups: string[]
  if (halves.length === 1) {
    groups = left
  } else {
    const missing = 8 - left.length - right.length
    if (missing < 1) return true
    groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right]
  }
  if (groups.length !== 8) return true
  const values: number[] = []
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return true
    values.push(Number.parseInt(group, 16))
  }
  // Unspecified (::) and loopback (::1).
  if (values.slice(0, 7).every((part) => part === 0) && (values[7] === 0 || values[7] === 1)) {
    return true
  }
  const first = values[0]
  if ((first & 0xfe00) === 0xfc00) return true // Unique local fc00::/7.
  if ((first & 0xffc0) === 0xfe80) return true // Link-local fe80::/10.
  if ((first & 0xffc0) === 0xfec0) return true // Deprecated site-local fec0::/10.
  if ((first & 0xff00) === 0xff00) return true // Multicast.
  // IPv4-mapped addresses are rejected as a whole; a public IPv4 literal
  // can be supplied directly if a server genuinely needs one.
  if (values.slice(0, 5).every((part) => part === 0) && values[5] === 0xffff) return true
  return false
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'instance-data',
  'instance-data.ec2.internal',
  'metadata.aws.internal'
])

/**
 * Rejects loopback, private, link-local, carrier-grade NAT, metadata and
 * locally-resolvable hostnames. DNS answers are not resolved here; callers
 * that fetch remote content still need their transport-level IP checks.
 */
export function isPrivateHost(input: string): boolean {
  let hostname = input.trim().toLowerCase()
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1)
  const zone = hostname.indexOf('%')
  if (zone >= 0) hostname = hostname.slice(0, zone)
  if (hostname.length === 0) return true
  if (BLOCKED_HOSTNAMES.has(hostname)) return true
  if (
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.localdomain') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa')
  ) {
    return true
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return isPrivateIpv4(hostname)
  if (hostname.includes(':')) return isPrivateIpv6(hostname)
  // A single-label name can only resolve through local search domains.
  if (!hostname.includes('.')) return true
  return false
}

export interface NormalizedIssuerUrl {
  url: string
  hostname: string
}

/**
 * Canonicalizes an issuer root URL: HTTPS only, no credentials, query or
 * fragment, no trailing slash. Path prefixes are preserved.
 */
export function normalizeIssuerUrl(input: unknown): NormalizedIssuerUrl {
  if (typeof input !== 'string') throw issuerInvalid('请输入有效的认证服务器地址。')
  const trimmed = input.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_PARSED_URL_INPUT || hasControlChars(trimmed)) {
    throw issuerInvalid('请输入有效的认证服务器地址。')
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw issuerInvalid('请输入有效的认证服务器地址。')
  }
  if (parsed.protocol !== 'https:') {
    throw issuerInvalid('认证服务器必须使用 HTTPS 地址。')
  }
  if (parsed.username || parsed.password) {
    throw issuerInvalid('认证服务器地址不能包含用户名或密码。')
  }
  if (parsed.search || parsed.hash) {
    throw issuerInvalid('认证服务器地址不能包含查询参数或片段。')
  }
  let hostname = parsed.hostname.toLowerCase()
  if (!hostname.startsWith('[') && hostname.endsWith('.')) {
    parsed.hostname = hostname.slice(0, -1)
    hostname = parsed.hostname.toLowerCase()
  }
  if (isPrivateHost(hostname)) {
    throw issuerInvalid('认证服务器不能使用本地、私有或保留的网络地址。')
  }
  const pathname = parsed.pathname.replace(/\/+$/, '')
  const url = `${parsed.origin}${pathname}`
  if (url.length > ISSUER_URL_MAX_LENGTH) {
    throw issuerInvalid('认证服务器地址过长，请使用较短的根地址。')
  }
  return { url, hostname: hostname.replace(/^\[|\]$/g, '') }
}

export function validateIssuerName(input: unknown, fallback: string): string {
  if (input === undefined || input === null) return fallback
  if (typeof input !== 'string') {
    throw businessError('INVALID_INPUT', {
      message: '认证服务器名称无效。',
      context: { field: 'name' }
    })
  }
  const name = input.trim()
  if (name.length === 0 || name.length > ISSUER_NAME_MAX_LENGTH || hasControlChars(name)) {
    throw businessError('INVALID_INPUT', {
      message: `认证服务器名称需为 1～${ISSUER_NAME_MAX_LENGTH} 个字符，且不能包含控制字符。`,
      context: { field: 'name' }
    })
  }
  return name
}

function nowOf(options: IssuerStoreOptions): Date {
  const value = options.now ? options.now() : new Date()
  return Number.isNaN(value.getTime()) ? new Date() : value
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

export class IssuerStore {
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly now: () => Date
  private readonly accountCounts?: (issuerId: string) => number
  private readonly lastChecked = new Map<string, string>()
  private readonly warnings: BusinessError[] = []
  private state?: IssuerRecord[]
  private loading?: Promise<IssuerRecord[]>
  private readOnly = false
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly filePath: string,
    options: IssuerStoreOptions = {}
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch
    this.timeoutMs =
      typeof options.timeoutMs === 'number' && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_PROBE_TIMEOUT_MS
    this.now = () => nowOf(options)
    this.accountCounts = options.accountCounts
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.writeQueue.then(action, action)
    this.writeQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private async ensureLoaded(): Promise<IssuerRecord[]> {
    if (this.state) return this.state
    if (!this.loading) {
      this.loading = this.loadFromDisk().then((records) => {
        this.state = records
        return records
      })
    }
    return this.loading
  }

  async load(): Promise<IssuersLoadResult> {
    const records = await this.ensureLoaded()
    return {
      issuers: records.map((record) => this.summarize(record)),
      readOnly: this.readOnly,
      warnings: [...this.warnings]
    }
  }

  async list(): Promise<IssuerEntry[]> {
    const records = await this.ensureLoaded()
    return records.map((record) => this.summarize(record))
  }

  async get(id: string): Promise<IssuerEntry> {
    const records = await this.ensureLoaded()
    const record = records.find((entry) => entry.id === id)
    if (!record) throw issuerInvalid('找不到该认证服务器。')
    return this.summarize(record)
  }

  isReadOnly(): boolean {
    return this.readOnly
  }

  getWarnings(): BusinessError[] {
    return [...this.warnings]
  }

  private summarize(record: IssuerRecord): IssuerEntry {
    let accountCount = 0
    try {
      const value = this.accountCounts?.(record.id) ?? 0
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
        accountCount = Math.trunc(value)
      }
    } catch {
      accountCount = 0
    }
    const checkedAt = this.lastChecked.get(record.id)
    return {
      id: record.id,
      name: record.name,
      url: record.url,
      builtin: record.builtin,
      accountCount,
      createdAt: record.createdAt,
      ...(checkedAt ? { lastCheckedAt: checkedAt } : {})
    }
  }

  private buildBuiltin(createdAt: string): IssuerRecord {
    const normalized = normalizeIssuerUrl(PUBLIC_CONFIG.auth.endpoint)
    return {
      id: BUILTIN_COMMUNITY_ISSUER_ID,
      name: BUILTIN_COMMUNITY_ISSUER_NAME,
      url: normalized.url,
      builtin: true,
      createdAt
    }
  }

  private withBuiltin(records: IssuerRecord[]): { records: IssuerRecord[]; changed: boolean } {
    const expected = this.buildBuiltin(this.now().toISOString())
    const existingIndex = records.findIndex((record) => record.id === BUILTIN_COMMUNITY_ISSUER_ID)
    if (existingIndex < 0) {
      return { records: [expected, ...records], changed: true }
    }
    const existing = records[existingIndex]
    if (existing.url === expected.url && existing.name === expected.name && existing.builtin) {
      return { records, changed: false }
    }
    const next = [...records]
    next[existingIndex] = {
      ...existing,
      name: expected.name,
      url: expected.url,
      builtin: true
    }
    return { records: next, changed: true }
  }

  private parseIssuers(value: unknown): { records: IssuerRecord[]; changed: boolean } | undefined {
    if (!Array.isArray(value)) return undefined
    const records: IssuerRecord[] = []
    const ids = new Set<string>()
    const urls = new Set<string>()
    let changed = false
    for (const item of value) {
      if (!isRecord(item)) return undefined
      if (typeof item.id !== 'string') return undefined
      if (item.id !== BUILTIN_COMMUNITY_ISSUER_ID && !CUSTOM_ISSUER_ID.test(item.id)) {
        return undefined
      }
      if (ids.has(item.id)) return undefined
      if (
        typeof item.name !== 'string' ||
        item.name.length === 0 ||
        item.name.length > ISSUER_NAME_MAX_LENGTH ||
        hasControlChars(item.name)
      ) {
        return undefined
      }
      if (typeof item.url !== 'string') return undefined
      let normalized: NormalizedIssuerUrl
      try {
        normalized = normalizeIssuerUrl(item.url)
      } catch {
        return undefined
      }
      if (urls.has(normalized.url)) return undefined
      if (typeof item.builtin !== 'boolean') return undefined
      if (item.id === BUILTIN_COMMUNITY_ISSUER_ID && !item.builtin) return undefined
      if (item.id !== BUILTIN_COMMUNITY_ISSUER_ID && item.builtin) return undefined
      if (typeof item.createdAt !== 'string' || Number.isNaN(Date.parse(item.createdAt))) {
        return undefined
      }
      if (normalized.url !== item.url) changed = true
      ids.add(item.id)
      urls.add(normalized.url)
      records.push({
        id: item.id,
        name: item.name,
        url: normalized.url,
        builtin: item.builtin,
        createdAt: item.createdAt
      })
    }
    return { records, changed }
  }

  private pushWarning(warning: BusinessError): void {
    const duplicate = this.warnings.some(
      (entry) => entry.code === warning.code && entry.message === warning.message
    )
    if (!duplicate) this.warnings.push(warning)
  }

  private async writeRecords(records: IssuerRecord[]): Promise<void> {
    const file: IssuersFile = { schemaVersion: ISSUERS_SCHEMA_VERSION, issuers: records }
    await writeJsonAtomic(this.filePath, file)
  }

  private async loadFromDisk(): Promise<IssuerRecord[]> {
    const result = await readJsonFile(this.filePath)
    let records: IssuerRecord[] = []
    let needsWrite = false
    let canWrite = true
    if (!result.ok) {
      if (result.reason === 'missing') {
        needsWrite = true
      } else if (result.reason === 'corrupt') {
        const recoveryPath = await quarantineFile(this.filePath).catch(() => null)
        this.pushWarning(
          issuerInvalid('认证服务器列表已损坏，原文件已隔离并恢复默认列表。', {
            ...(recoveryPath ? { recoveryPath } : {}),
            reason: result.error.name
          })
        )
        needsWrite = true
      } else {
        throw businessError('IO_ERROR', {
          message: '读取认证服务器列表失败，请检查文件权限。',
          stage: 'auth',
          context: { reason: result.error.name }
        })
      }
    } else if (!isRecord(result.value) || typeof result.value.schemaVersion !== 'number') {
      const recoveryPath = await quarantineFile(this.filePath).catch(() => null)
      this.pushWarning(
        issuerInvalid('认证服务器列表格式无效，原文件已隔离并恢复默认列表。', {
          ...(recoveryPath ? { recoveryPath } : {}),
          reason: 'invalid-schema'
        })
      )
      needsWrite = true
    } else if (result.value.schemaVersion > ISSUERS_SCHEMA_VERSION) {
      // A newer launcher owns this file. Never downgrade or overwrite it.
      this.readOnly = true
      canWrite = false
      this.pushWarning(
        issuerInvalid(
          '认证服务器列表来自更新版本的启动器，本次会话使用默认列表且不会覆盖原文件。',
          {
            reason: 'future-schema',
            schemaVersion: result.value.schemaVersion
          }
        )
      )
    } else if (result.value.schemaVersion !== ISSUERS_SCHEMA_VERSION) {
      const recoveryPath = await quarantineFile(this.filePath).catch(() => null)
      this.pushWarning(
        issuerInvalid('认证服务器列表版本不受支持，原文件已隔离并恢复默认列表。', {
          ...(recoveryPath ? { recoveryPath } : {}),
          reason: 'unsupported-schema',
          schemaVersion: result.value.schemaVersion
        })
      )
      needsWrite = true
    } else {
      const parsed = this.parseIssuers(result.value.issuers)
      if (!parsed) {
        const recoveryPath = await quarantineFile(this.filePath).catch(() => null)
        this.pushWarning(
          issuerInvalid('认证服务器列表内容无效，原文件已隔离并恢复默认列表。', {
            ...(recoveryPath ? { recoveryPath } : {}),
            reason: 'invalid-records'
          })
        )
        needsWrite = true
      } else {
        records = parsed.records
        if (parsed.changed) needsWrite = true
      }
    }
    const ensured = this.withBuiltin(records)
    if (canWrite && (needsWrite || ensured.changed)) {
      try {
        await this.writeRecords(ensured.records)
      } catch {
        this.pushWarning(
          businessError('IO_ERROR', {
            message: '保存认证服务器列表失败，本次会话的更改可能不会保留。',
            stage: 'auth'
          })
        )
      }
    }
    return ensured.records
  }

  private assertWritable(): void {
    if (this.readOnly) {
      throw issuerInvalid('认证服务器列表由更新版本的启动器管理，无法在当前版本修改。')
    }
  }

  async add(input: AddIssuerInput): Promise<IssuerEntry> {
    return this.enqueue(async () => {
      const records = await this.ensureLoaded()
      this.assertWritable()
      if (!isRecord(input)) {
        throw issuerInvalid('请输入有效的认证服务器地址。')
      }
      const normalized = normalizeIssuerUrl(input.url)
      if (records.some((record) => record.url === normalized.url)) {
        throw issuerInvalid('该认证服务器已存在。', { reason: 'duplicate' })
      }
      const name = validateIssuerName(input.name, normalized.hostname)
      const id = `custom-${createHash('sha256').update(normalized.url).digest('hex').slice(0, 16)}`
      const record: IssuerRecord = {
        id,
        name,
        url: normalized.url,
        builtin: false,
        createdAt: this.now().toISOString()
      }
      const next = [...records, record]
      try {
        await this.writeRecords(next)
      } catch {
        throw businessError('IO_ERROR', {
          message: '保存认证服务器列表失败，请检查磁盘空间后重试。',
          stage: 'auth'
        })
      }
      this.state = next
      return this.summarize(record)
    })
  }

  /**
   * Removes a custom issuer. Accounts bound to it must be moved or removed
   * first; use AccountStore.countByIssuer() to check before calling.
   */
  async remove(id: string): Promise<IssuerEntry> {
    return this.enqueue(async () => {
      const records = await this.ensureLoaded()
      this.assertWritable()
      const record = records.find((entry) => entry.id === id)
      if (!record) throw issuerInvalid('找不到该认证服务器。')
      if (record.builtin) {
        throw issuerInvalid('默认社团认证服务器不能移除。', { reason: 'builtin' })
      }
      const next = records.filter((entry) => entry.id !== id)
      try {
        await this.writeRecords(next)
      } catch {
        throw businessError('IO_ERROR', {
          message: '保存认证服务器列表失败，请检查磁盘空间后重试。',
          stage: 'auth'
        })
      }
      this.state = next
      this.lastChecked.delete(id)
      return this.summarize(record)
    })
  }

  async probe(idOrUrl: string, signal?: AbortSignal): Promise<IssuerProbeResult> {
    return this.enqueue(async () => {
      const records = await this.ensureLoaded()
      const known = records.find((record) => record.id === idOrUrl)
      const url = known ? known.url : normalizeIssuerUrl(idOrUrl).url
      const outcome = await this.probeUrl(url, signal)
      if (known) this.lastChecked.set(known.id, outcome.checkedAt)
      return outcome.result
    })
  }

  async verify(url: string, signal?: AbortSignal): Promise<IssuerProbeResult> {
    return this.enqueue(async () => {
      const normalized = normalizeIssuerUrl(url)
      const records = await this.ensureLoaded()
      const known = records.find((record) => record.url === normalized.url)
      const outcome = await this.probeUrl(normalized.url, signal)
      if (known) this.lastChecked.set(known.id, outcome.checkedAt)
      return outcome.result
    })
  }

  private async probeUrl(
    url: string,
    signal?: AbortSignal
  ): Promise<{ result: IssuerProbeResult; checkedAt: string }> {
    const checkedAt = this.now().toISOString()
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
      let response: Response
      try {
        response = await this.fetchImpl(url, {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: controller.signal,
          redirect: 'error'
        })
      } catch {
        return {
          checkedAt,
          result: {
            reachable: false,
            reason: timedOut
              ? '连接认证服务器超时。'
              : cancelled
                ? '认证服务器探测已取消。'
                : '无法连接认证服务器。'
          }
        }
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        return {
          checkedAt,
          result: {
            reachable: false,
            reason: `认证服务器返回 HTTP ${response.status}，请确认地址可用。`
          }
        }
      }
      const declaredLength = Number(response.headers.get('content-length') ?? '')
      if (Number.isFinite(declaredLength) && declaredLength > PROBE_MAX_RESPONSE_BYTES) {
        await response.body?.cancel().catch(() => undefined)
        return {
          checkedAt,
          result: { reachable: false, reason: '认证服务器响应过大。' }
        }
      }
      let text: string | undefined
      try {
        text = await readBoundedText(response, PROBE_MAX_RESPONSE_BYTES)
      } catch {
        return {
          checkedAt,
          result: { reachable: false, reason: '读取认证服务器响应失败。' }
        }
      }
      if (text === undefined) {
        return {
          checkedAt,
          result: { reachable: false, reason: '认证服务器响应过大。' }
        }
      }
      if (text.trim().length === 0) {
        return {
          checkedAt,
          result: { reachable: false, reason: '认证服务器返回了空响应。' }
        }
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text) as unknown
      } catch {
        return {
          checkedAt,
          result: { reachable: false, reason: '认证服务器返回的内容不是有效 JSON。' }
        }
      }
      if (!isRecord(parsed) || !isRecord(parsed.meta)) {
        return {
          checkedAt,
          result: { reachable: false, reason: '认证服务器缺少 meta 元数据。' }
        }
      }
      const meta = parsed.meta
      if (typeof meta.serverName !== 'string' || meta.serverName.trim().length === 0) {
        return {
          checkedAt,
          result: { reachable: false, reason: '认证服务器缺少 meta.serverName 信息。' }
        }
      }
      const keys = [parsed.signaturePublickey, meta.signaturePublickey]
      for (const key of keys) {
        if (key !== undefined && (typeof key !== 'string' || key.length > MAX_PUBLIC_KEY_LENGTH)) {
          return {
            checkedAt,
            result: { reachable: false, reason: '认证服务器签名公钥格式无效。' }
          }
        }
      }
      return {
        checkedAt,
        result: {
          reachable: true,
          serverName: meta.serverName.trim().slice(0, MAX_SERVER_NAME)
        }
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }
}
