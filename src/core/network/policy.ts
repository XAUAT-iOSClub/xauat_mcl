import { isIP } from 'node:net'
import { businessError, errorFromUnknown, isBusinessError } from '../../shared/errors'

const MAX_URL_LENGTH = 2048
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_MAX_REDIRECTS = 5
const MAX_TIMEOUT_MS = 300_000
const MAX_REDIRECT_LIMIT = 10
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * Hostnames that some cloud vendors map to link-local metadata endpoints.
 * IP literals for the same endpoints are covered by the address checks below.
 */
const BLOCKED_HOSTNAMES = new Set([
  'metadata',
  'instance-data',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.internal',
  'metadata.azure.com'
])

export interface SafeUrlOptions {
  /**
   * Explicitly permits plain HTTP. This only relaxes the scheme requirement:
   * loopback, private, link-local and metadata targets stay rejected because
   * every accepted URL must still be a public remote address.
   */
  allowHttp?: boolean
}

function invalidUrl(reason: string, context: Record<string, string | number | boolean> = {}): never {
  throw businessError('INVALID_INPUT', {
    message: '该地址不允许访问：仅支持安全的公网 HTTP(S) 地址。',
    context: { reason, ...context }
  })
}

function normalizeHostname(raw: string): string {
  let hostname = raw.trim().toLowerCase()
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1)
  }
  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1)
  return hostname
}

function isBlockedIPv4(address: string): boolean {
  const parts = address.split('.')
  if (parts.length !== 4) return true
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN))
  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return true
  const [a, b, c] = octets as [number, number, number, number]
  // Unspecified, private, loopback, CGNAT, link-local (cloud metadata),
  // documentation, benchmark, multicast and reserved ranges.
  if (a === 0) return true
  if (a === 10) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  return false
}

function firstHextet(address: string): number | undefined {
  const head = address.split(':')[0]
  if (!head) return undefined
  if (!/^[0-9a-f]{1,4}$/i.test(head)) return undefined
  return Number.parseInt(head, 16)
}

function isBlockedIPv6(address: string): boolean {
  const value = address.toLowerCase()
  // ::/96 contains the unspecified, loopback and deprecated IPv4-compatible
  // ranges, and every IPv4-mapped form (::ffff:...) is rejected outright.
  if (value.startsWith('::')) return true
  const first = firstHextet(value)
  if (first === undefined) return true
  if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true // fec0::/10 site-local
  if ((first & 0xff00) === 0xff00) return true // ff00::/8 multicast
  return false
}

function isBlockedHostname(hostname: string): boolean {
  if (hostname.length === 0 || hostname.length > 253) return true
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true
  // Non-public suffix reserved for local networks; a public mirror never uses them.
  if (
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa')
  ) {
    return true
  }
  if (BLOCKED_HOSTNAMES.has(hostname)) return true
  const family = isIP(hostname)
  if (family === 4) return isBlockedIPv4(hostname)
  if (family === 6) return isBlockedIPv6(hostname)
  return false
}

/**
 * Validates a remote network address before any request is made. Only public
 * HTTPS targets are accepted by default; `allowHttp` relaxes the scheme for an
 * explicit local mirror but never the loopback/private/metadata host checks.
 */
export function assertSafeRemoteUrl(input: string | URL, options: SafeUrlOptions = {}): URL {
  const raw = typeof input === 'string' ? input.trim() : input.href
  if (raw.length === 0) invalidUrl('empty')
  if (raw.length > MAX_URL_LENGTH) invalidUrl('length', { maxLength: MAX_URL_LENGTH })
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    invalidUrl('parse')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') invalidUrl('protocol')
  if (url.protocol === 'http:' && options.allowHttp !== true) invalidUrl('https-required')
  if (url.username.length > 0 || url.password.length > 0) invalidUrl('credentials')
  const hostname = normalizeHostname(url.hostname)
  if (isBlockedHostname(hostname)) invalidUrl('private-host', { host: hostname })
  return url
}

export interface SafeFetchOptions {
  fetchImpl?: typeof fetch
  /** Whole-request timeout for headers and redirects, in milliseconds. */
  timeoutMs?: number
  /** Maximum number of redirects to follow (0..10, default 5). */
  maxRedirects?: number
  allowHttp?: boolean
  signal?: AbortSignal
  /** Rejects responses whose declared Content-Length exceeds this value. */
  maxBytes?: number
}

function normalizeTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS
  if (!Number.isInteger(value) || value < 1 || value > MAX_TIMEOUT_MS) {
    throw businessError('INVALID_INPUT', { context: { field: 'timeoutMs' } })
  }
  return value
}

function normalizeMaxRedirects(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_REDIRECTS
  if (!Number.isInteger(value) || value < 0 || value > MAX_REDIRECT_LIMIT) {
    throw businessError('INVALID_INPUT', { context: { field: 'maxRedirects' } })
  }
  return value
}

function normalizeMaxBytes(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isInteger(value) || value < 0) {
    throw businessError('INVALID_INPUT', { context: { field: 'maxBytes' } })
  }
  return value
}

function withoutBodyHeaders(headers: HeadersInit | undefined): Headers {
  const next = new Headers(headers)
  next.delete('content-length')
  next.delete('content-type')
  next.delete('content-encoding')
  next.delete('transfer-encoding')
  return next
}

function assertContentLength(response: Response, maxBytes: number | undefined): void {
  if (maxBytes === undefined) return
  const raw = response.headers.get('content-length')
  if (!raw) return
  const length = Number(raw)
  if (!Number.isFinite(length) || length <= maxBytes) return
  void response.body?.cancel().catch(() => undefined)
  throw businessError('IO_ERROR', {
    message: '响应内容超出允许的大小限制，已拒绝读取。',
    stage: 'download',
    context: { maxBytes, contentLength: length }
  })
}

/**
 * `fetch` wrapper that validates every hop (initial URL and redirect targets),
 * follows redirects manually (max 5 by default), forwards method/headers/body
 * only on 307/308, and aborts on a combined timeout/external signal.
 */
export async function safeFetch(
  input: string | URL,
  init: RequestInit = {},
  options: SafeFetchOptions = {}
): Promise<Response> {
  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const maxRedirects = normalizeMaxRedirects(options.maxRedirects)
  const maxBytes = normalizeMaxBytes(options.maxBytes)
  const fetchImpl = options.fetchImpl ?? fetch
  let current = assertSafeRemoteUrl(input, { allowHttp: options.allowHttp })

  const controller = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  timeout.unref?.()
  const signals = [options.signal, init.signal].filter(
    (signal): signal is AbortSignal => signal !== null && signal !== undefined
  )
  const forwardAbort = (): void => controller.abort()
  for (const signal of signals) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', forwardAbort, { once: true })
  }

  try {
    let method = (init.method ?? 'GET').toUpperCase()
    let body = init.body
    let headers = init.headers
    for (let redirects = 0; ; ) {
      const response = await fetchImpl(current, {
        ...init,
        method,
        body,
        headers,
        redirect: 'manual',
        signal: controller.signal
      })
      if (!REDIRECT_STATUSES.has(response.status)) {
        assertContentLength(response, maxBytes)
        return response
      }
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => undefined)
      if (redirects >= maxRedirects) {
        throw businessError('IO_ERROR', {
          message: '网络重定向次数过多，已停止请求。',
          stage: 'download',
          context: { maxRedirects }
        })
      }
      if (!location) {
        throw businessError('IO_ERROR', {
          message: '网络重定向响应缺少目标地址。',
          stage: 'download',
          context: { status: response.status }
        })
      }
      current = assertSafeRemoteUrl(new URL(location, current), { allowHttp: options.allowHttp })
      if (response.status === 301 || response.status === 302 || response.status === 303) {
        if (method !== 'GET' && method !== 'HEAD') {
          method = 'GET'
          body = undefined
          headers = withoutBodyHeaders(headers)
        }
      }
      redirects += 1
    }
  } catch (error) {
    if (signals.some((signal) => signal.aborted)) {
      throw businessError('DOWNLOAD_CANCELLED')
    }
    if (timedOut || controller.signal.aborted) {
      throw businessError('IO_ERROR', {
        message: '请求超时，请检查网络后重试。',
        stage: 'download',
        context: { timeoutMs }
      })
    }
    throw errorFromUnknown(error, 'IO_ERROR')
  } finally {
    clearTimeout(timeout)
    for (const signal of signals) signal.removeEventListener('abort', forwardAbort)
  }
}

/**
 * Streams a response body into a Buffer while enforcing a hard byte cap, so a
 * missing or lying Content-Length cannot exhaust memory.
 */
export async function readResponseLimited(response: Response, maxBytes: number): Promise<Buffer> {
  if (!Number.isInteger(maxBytes) || maxBytes < 0) {
    throw businessError('INVALID_INPUT', { context: { field: 'maxBytes' } })
  }
  const body = response.body
  if (!body) return Buffer.alloc(0)
  const reader = body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw businessError('IO_ERROR', {
          message: '响应内容超出允许的大小限制，已停止读取。',
          stage: 'download',
          context: { maxBytes }
        })
      }
      chunks.push(Buffer.from(value))
    }
  } catch (error) {
    if (isBusinessError(error)) throw error
    throw errorFromUnknown(error, 'IO_ERROR')
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // The stream may already be closed by cancel/abort; nothing to release.
    }
  }
  return Buffer.concat(chunks, total)
}
