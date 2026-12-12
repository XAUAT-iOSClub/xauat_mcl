import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  consumeBandwidth,
  configureDownloadBudget,
  getDownloadBudgetSnapshot,
  resetDownloadBudget,
  withDownloadSlot
} from '../src/core/network/budget'
import {
  assertSafeRemoteUrl,
  readResponseLimited,
  safeFetch
} from '../src/core/network/policy'

function thrown(action: () => void): unknown {
  try {
    action()
  } catch (error) {
    return error
  }
  throw new Error('expected action to throw')
}

async function waitUntil(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition was not reached in time')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function asFetch(
  impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return impl as typeof fetch
}

describe('assertSafeRemoteUrl', () => {
  it('accepts public HTTPS URLs including explicit ports', () => {
    expect(assertSafeRemoteUrl('https://cdn.modrinth.com/data/abc/versions/1/file.jar').host).toBe(
      'cdn.modrinth.com'
    )
    expect(assertSafeRemoteUrl('https://mirror.example.com:8443/files/a.jar').port).toBe('8443')
    expect(assertSafeRemoteUrl('https://8.8.8.8/artifact.bin').protocol).toBe('https:')
    expect(assertSafeRemoteUrl('https://[2606:4700:4700::1111]/x').protocol).toBe('https:')
  })

  it('rejects plain HTTP by default and allows it only when opted in', () => {
    expect(thrown(() => assertSafeRemoteUrl('http://mirror.example.com/a.bin'))).toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'https-required' }
    })
    expect(assertSafeRemoteUrl('http://mirror.example.com/a.bin', { allowHttp: true }).protocol).toBe(
      'http:'
    )
  })

  it('rejects credentials, non-HTTP schemes and oversized URLs', () => {
    expect(thrown(() => assertSafeRemoteUrl('https://user:pass@example.com/a'))).toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'credentials' }
    })
    expect(thrown(() => assertSafeRemoteUrl('ftp://example.com/a'))).toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'protocol' }
    })
    const longUrl = `https://example.com/${'a'.repeat(2100)}`
    expect(thrown(() => assertSafeRemoteUrl(longUrl))).toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'length' }
    })
  })

  it('rejects loopback, private, link-local, CGNAT and metadata targets', () => {
    const blocked = [
      'https://localhost/x',
      'https://sub.localhost/x',
      'https://127.0.0.1/x',
      'https://10.1.2.3/x',
      'https://172.20.0.1/x',
      'https://192.168.1.1/x',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.0.1/x',
      'https://0.0.0.0/x',
      'https://[::1]/x',
      'https://[fd12:3456::1]/x',
      'https://[fe80::1]/x',
      'https://[::ffff:127.0.0.1]/x',
      'https://metadata.google.internal/computeMetadata/v1/',
      'https://metadata.azure.internal/x',
      'https://printer.local/x'
    ]
    for (const candidate of blocked) {
      expect(thrown(() => assertSafeRemoteUrl(candidate))).toMatchObject({
        code: 'INVALID_INPUT',
        context: { reason: 'private-host' }
      })
    }
  })

  it('keeps host checks when HTTP is explicitly allowed for a mirror', () => {
    expect(
      thrown(() => assertSafeRemoteUrl('http://192.168.1.10:8080/a.bin', { allowHttp: true }))
    ).toMatchObject({ code: 'INVALID_INPUT', context: { reason: 'private-host' } })
  })
})

describe('safeFetch', () => {
  it('returns a direct public response', async () => {
    const fetchImpl = asFetch(async () => new Response('ok', { status: 200 }))
    const response = await safeFetch('https://cdn.example.com/a', {}, { fetchImpl })
    expect(await response.text()).toBe('ok')
  })

  it('follows redirects to public hosts', async () => {
    const calls: string[] = []
    const fetchImpl = asFetch(async (input) => {
      calls.push(String(input))
      if (calls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cdn2.example.com/final.bin' }
        })
      }
      return new Response('payload', { status: 200 })
    })
    const response = await safeFetch('https://cdn.example.com/start', {}, { fetchImpl })
    expect(await response.text()).toBe('payload')
    expect(calls).toEqual([
      'https://cdn.example.com/start',
      'https://cdn2.example.com/final.bin'
    ])
  })

  it('blocks a redirect that resolves to a private address', async () => {
    let calls = 0
    const fetchImpl = asFetch(async () => {
      calls += 1
      return new Response(null, {
        status: 302,
        headers: { location: 'https://127.0.0.1/secret' }
      })
    })
    await expect(
      safeFetch('https://cdn.example.com/start', {}, { fetchImpl })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', context: { reason: 'private-host' } })
    expect(calls).toBe(1)
  })

  it('stops after the configured redirect limit', async () => {
    const fetchImpl = asFetch(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: 'https://cdn.example.com/next' }
      })
    })
    await expect(
      safeFetch('https://cdn.example.com/start', {}, { fetchImpl, maxRedirects: 2 })
    ).rejects.toMatchObject({ code: 'IO_ERROR', context: { maxRedirects: 2 } })
  })

  it('drops the method and body when a 301 converts to GET', async () => {
    const calls: RequestInit[] = []
    const fetchImpl = asFetch(async (_input, init) => {
      calls.push(init ?? {})
      if (calls.length === 1) {
        return new Response(null, {
          status: 301,
          headers: { location: 'https://cdn.example.com/final' }
        })
      }
      return new Response('ok', { status: 200 })
    })
    await safeFetch(
      'https://cdn.example.com/start',
      {
        method: 'POST',
        body: 'payload',
        headers: { 'content-type': 'text/plain', 'content-length': '7' }
      },
      { fetchImpl }
    )
    expect(calls[0]?.method).toBe('POST')
    expect(calls[1]?.method).toBe('GET')
    expect(calls[1]?.body).toBeUndefined()
    expect(new Headers(calls[1]?.headers).get('content-length')).toBeNull()
  })

  it('preserves the method and body on 307', async () => {
    const calls: RequestInit[] = []
    const fetchImpl = asFetch(async (_input, init) => {
      calls.push(init ?? {})
      if (calls.length === 1) {
        return new Response(null, {
          status: 307,
          headers: { location: 'https://cdn.example.com/final' }
        })
      }
      return new Response('ok', { status: 200 })
    })
    await safeFetch(
      'https://cdn.example.com/start',
      { method: 'POST', body: 'payload' },
      { fetchImpl }
    )
    expect(calls[1]?.method).toBe('POST')
    expect(calls[1]?.body).toBe('payload')
  })

  it('aborts a stalled request with a timeout error', async () => {
    const fetchImpl = asFetch((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        const abort = (): void => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (signal?.aborted) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
    })
    await expect(
      safeFetch('https://cdn.example.com/slow', {}, { fetchImpl, timeoutMs: 25 })
    ).rejects.toMatchObject({
      code: 'IO_ERROR',
      message: '请求超时，请检查网络后重试。'
    })
  })

  it('maps an external abort to DOWNLOAD_CANCELLED', async () => {
    const fetchImpl = asFetch((_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal
        const abort = (): void => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        }
        if (signal?.aborted) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      })
    })
    const controller = new AbortController()
    const request = safeFetch(
      'https://cdn.example.com/slow',
      {},
      { fetchImpl, signal: controller.signal }
    )
    setTimeout(() => controller.abort(), 10)
    await expect(request).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELLED' })
  })

  it('rejects a declared Content-Length above maxBytes', async () => {
    const fetchImpl = asFetch(async () => {
      return new Response('tiny', {
        status: 200,
        headers: { 'content-length': '1048576' }
      })
    })
    await expect(
      safeFetch('https://cdn.example.com/big', {}, { fetchImpl, maxBytes: 1024 })
    ).rejects.toMatchObject({ code: 'IO_ERROR', context: { maxBytes: 1024 } })
  })
})

describe('readResponseLimited', () => {
  it('reads a response within the cap', async () => {
    const response = new Response(new Uint8Array([1, 2, 3, 4]))
    const buffer = await readResponseLimited(response, 4)
    expect([...buffer]).toEqual([1, 2, 3, 4])
  })

  it('rejects and stops reading when the body exceeds the cap', async () => {
    const response = new Response(new Uint8Array(8).fill(7))
    await expect(readResponseLimited(response, 4)).rejects.toMatchObject({
      code: 'IO_ERROR',
      context: { maxBytes: 4 }
    })
  })
})

describe('download budget', () => {
  afterEach(() => {
    resetDownloadBudget()
    vi.useRealTimers()
  })

  it('never exceeds the global concurrency and serves waiters FIFO', async () => {
    configureDownloadBudget({ concurrency: 2 })
    let active = 0
    let maxActive = 0
    let started = 0
    const releases: Array<() => void> = []
    const run = (index: number): Promise<number> =>
      withDownloadSlot(async () => {
        active += 1
        started += 1
        maxActive = Math.max(maxActive, active)
        await new Promise<void>((resolve) => releases.push(resolve))
        active -= 1
        return index
      })
    const jobs = [0, 1, 2, 3].map(run)
    await waitUntil(() => started === 2)
    expect(getDownloadBudgetSnapshot()).toMatchObject({ active: 2, queued: 2, concurrency: 2 })

    releases.shift()!()
    await waitUntil(() => started === 3)
    releases.shift()!()
    await waitUntil(() => started === 4)
    while (releases.length > 0) releases.shift()!()

    expect(await Promise.all(jobs)).toEqual([0, 1, 2, 3])
    expect(maxActive).toBe(2)
    expect(getDownloadBudgetSnapshot()).toMatchObject({ active: 0, queued: 0 })
  })

  it('removes an aborted waiter without leaking a slot', async () => {
    configureDownloadBudget({ concurrency: 1 })
    let releaseFirst!: () => void
    const first = withDownloadSlot(
      () =>
        new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
    )
    await waitUntil(() => getDownloadBudgetSnapshot().active === 1)

    const controller = new AbortController()
    const queued = withDownloadSlot(async () => 'never', controller.signal)
    await waitUntil(() => getDownloadBudgetSnapshot().queued === 1)
    controller.abort()
    await expect(queued).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELLED' })
    expect(getDownloadBudgetSnapshot().queued).toBe(0)

    releaseFirst()
    await first
    expect(getDownloadBudgetSnapshot()).toMatchObject({ active: 0, queued: 0 })
  })

  it('delays bandwidth consumption once the shared window is exceeded', async () => {
    vi.useFakeTimers()
    configureDownloadBudget({ bandwidthKiB: 1024 })
    await consumeBandwidth(512 * 1024)
    let finished = false
    const pending = consumeBandwidth(1024 * 1024).then(() => {
      finished = true
    })
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(100)
    expect(finished).toBe(false)
    await vi.advanceTimersByTimeAsync(600)
    await pending
    expect(finished).toBe(true)
  })

  it('resolves immediately when bandwidth is unlimited or bytes are empty', async () => {
    configureDownloadBudget({ bandwidthKiB: 0 })
    await expect(consumeBandwidth(64 * 1024)).resolves.toBeUndefined()
    await expect(consumeBandwidth(0)).resolves.toBeUndefined()
    await expect(consumeBandwidth(-5)).resolves.toBeUndefined()
  })

  it('aborts a bandwidth reservation through the signal', async () => {
    vi.useFakeTimers()
    configureDownloadBudget({ bandwidthKiB: 1024 })
    const controller = new AbortController()
    const pending = consumeBandwidth(8 * 1024 * 1024, controller.signal)
    await Promise.resolve()
    controller.abort()
    await expect(pending).rejects.toMatchObject({ code: 'DOWNLOAD_CANCELLED' })
  })

  it('reports the configured snapshot and validates ranges', () => {
    configureDownloadBudget({ concurrency: 3, bandwidthKiB: 128 })
    expect(getDownloadBudgetSnapshot()).toMatchObject({
      concurrency: 3,
      bandwidthKiB: 128,
      active: 0,
      queued: 0
    })
    expect(thrown(() => configureDownloadBudget({ concurrency: 0 }))).toMatchObject({
      code: 'INVALID_INPUT'
    })
    expect(thrown(() => configureDownloadBudget({ concurrency: 65 }))).toMatchObject({
      code: 'INVALID_INPUT'
    })
    expect(thrown(() => configureDownloadBudget({ bandwidthKiB: -1 }))).toMatchObject({
      code: 'INVALID_INPUT'
    })
    resetDownloadBudget()
    expect(getDownloadBudgetSnapshot()).toMatchObject({
      concurrency: Number.POSITIVE_INFINITY,
      bandwidthKiB: 0
    })
  })
})
