import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  BUILTIN_COMMUNITY_ISSUER_ID,
  BUILTIN_COMMUNITY_ISSUER_NAME,
  IssuerStore,
  PROBE_MAX_RESPONSE_BYTES,
  normalizeIssuerUrl
} from '../src/core/auth/issuers'

type FetchLike = typeof fetch

interface CapturedCall {
  url: string
  init?: RequestInit
}

interface FetchStub {
  fetchImpl: FetchLike
  calls: CapturedCall[]
}

function urlOf(input: Parameters<FetchLike>[0]): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

function createFetchStub(
  handler: (url: string, init?: RequestInit) => Promise<Response>
): FetchStub {
  const calls: CapturedCall[] = []
  const fetchImpl = (async (
    input: Parameters<FetchLike>[0],
    init?: Parameters<FetchLike>[1]
  ): Promise<Response> => {
    const url = urlOf(input)
    calls.push({ url, init })
    return handler(url, init)
  }) as FetchLike
  return { fetchImpl, calls }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject, but it resolved.')
}

const FIXED_NOW = '2026-01-01T00:00:00.000Z'
const fixedClock = (): Date => new Date(FIXED_NOW)

describe('issuer URL normalization', () => {
  it('canonicalizes HTTPS roots while keeping path prefixes', () => {
    expect(normalizeIssuerUrl(' https://Example.COM/api/yggdrasil/ ')).toEqual({
      url: 'https://example.com/api/yggdrasil',
      hostname: 'example.com'
    })
    expect(normalizeIssuerUrl('https://example.com/')).toEqual({
      url: 'https://example.com',
      hostname: 'example.com'
    })
    expect(normalizeIssuerUrl('https://example.com:8443/auth/')).toEqual({
      url: 'https://example.com:8443/auth',
      hostname: 'example.com'
    })
  })

  it.each([
    'http://issuer.example.com',
    'https://localhost/',
    'https://localhost.localdomain/',
    'https://127.0.0.1/',
    'https://10.1.2.3/',
    'https://172.16.0.8/',
    'https://192.168.1.5/',
    'https://100.64.0.1/',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/',
    'https://[fd00::1]/',
    'https://[fe80::1]/',
    'https://user:secret@issuer.example.com',
    'https://issuer.example.com/?token=1',
    'https://issuer.example.com/#fragment',
    'https://intranet/',
    'not a url'
  ])('rejects unsafe or malformed input: %s', (input) => {
    expect(() => normalizeIssuerUrl(input)).toThrowError(
      expect.objectContaining({ code: 'AUTH_ISSUER_INVALID' })
    )
  })

  it('rejects URLs longer than 512 characters', () => {
    const long = `https://example.com/${'a'.repeat(520)}`
    expect(() => normalizeIssuerUrl(long)).toThrowError(
      expect.objectContaining({ code: 'AUTH_ISSUER_INVALID' })
    )
  })
})

describe('IssuerStore', () => {
  let directory: string
  let filePath: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'xauat-issuers-'))
    filePath = join(directory, 'issuers.json')
  })

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('seeds and persists the builtin community issuer on first load', async () => {
    const store = new IssuerStore(filePath, { now: fixedClock })
    const load = await store.load()

    expect(load.readOnly).toBe(false)
    expect(load.warnings).toEqual([])
    const issuers = await store.list()
    expect(issuers).toHaveLength(1)
    expect(issuers[0]).toMatchObject({
      id: BUILTIN_COMMUNITY_ISSUER_ID,
      name: BUILTIN_COMMUNITY_ISSUER_NAME,
      url: 'https://skin.xauatcraft.com/api/yggdrasil',
      builtin: true,
      accountCount: 0,
      createdAt: FIXED_NOW
    })
    expect(issuers[0].lastCheckedAt).toBeUndefined()

    const raw = JSON.parse(await readFile(filePath, 'utf8')) as {
      schemaVersion: number
      issuers: Array<{ id: string }>
    }
    expect(raw.schemaVersion).toBe(1)
    expect(raw.issuers.map((issuer) => issuer.id)).toEqual([BUILTIN_COMMUNITY_ISSUER_ID])
  })

  it('adds a custom issuer, rejects duplicates, and survives a restart', async () => {
    const store = new IssuerStore(filePath, { now: fixedClock })
    await store.load()

    const added = await store.add({
      url: 'https://issuer.example.com/api/yggdrasil/'
    })
    expect(added.id).toMatch(/^custom-[0-9a-f]{16}$/)
    expect(added.url).toBe('https://issuer.example.com/api/yggdrasil')
    expect(added.name).toBe('issuer.example.com')
    expect(added.builtin).toBe(false)
    expect(added.createdAt).toBe(FIXED_NOW)

    for (const duplicate of [
      'https://issuer.example.com/api/yggdrasil',
      'https://issuer.example.com/api/yggdrasil/'
    ]) {
      const error = await rejectionOf(store.add({ url: duplicate }))
      expect(error).toMatchObject({ code: 'AUTH_ISSUER_INVALID' })
    }

    const named = await store.add({
      url: 'https://named.example.com',
      name: '  我的皮肤站  '
    })
    expect(named.name).toBe('我的皮肤站')

    const restarted = new IssuerStore(filePath, { now: fixedClock })
    const issuers = await restarted.list()
    expect(issuers.map((issuer) => issuer.url)).toEqual([
      'https://skin.xauatcraft.com/api/yggdrasil',
      'https://issuer.example.com/api/yggdrasil',
      'https://named.example.com'
    ])
  })

  it('rejects invalid issuer names without persisting', async () => {
    const store = new IssuerStore(filePath, { now: fixedClock })
    await store.load()

    for (const name of ['', '   ', 'bad\nname', 'x'.repeat(61)]) {
      const error = await rejectionOf(store.add({ url: 'https://name.example.com', name }))
      expect(error).toMatchObject({ code: 'INVALID_INPUT' })
    }
    expect(await store.list()).toHaveLength(1)
  })

  it('quarantines a corrupt file and restores defaults', async () => {
    await writeFile(filePath, '{ this is not json', 'utf8')
    const store = new IssuerStore(filePath, { now: fixedClock })

    const load = await store.load()
    expect(load.warnings).toHaveLength(1)
    expect(load.warnings[0]).toMatchObject({ code: 'AUTH_ISSUER_INVALID' })
    expect(load.warnings[0].context?.reason).toBe('SyntaxError')

    const issuers = await store.list()
    expect(issuers.map((issuer) => issuer.id)).toEqual([BUILTIN_COMMUNITY_ISSUER_ID])
    const files = await readdir(directory)
    expect(files.some((name) => name.includes('.corrupted-'))).toBe(true)
    const raw = JSON.parse(await readFile(filePath, 'utf8')) as { schemaVersion: number }
    expect(raw.schemaVersion).toBe(1)
  })

  it('does not overwrite a file written by a newer launcher', async () => {
    const future = JSON.stringify({ schemaVersion: 2, issuers: [] }, null, 2)
    await writeFile(filePath, future, 'utf8')
    const store = new IssuerStore(filePath, { now: fixedClock })

    const load = await store.load()
    expect(load.readOnly).toBe(true)
    expect(load.warnings[0].context?.reason).toBe('future-schema')
    expect((await store.list()).map((issuer) => issuer.id)).toEqual([BUILTIN_COMMUNITY_ISSUER_ID])
    expect(await readFile(filePath, 'utf8')).toBe(future)
    expect(await rejectionOf(store.add({ url: 'https://issuer.example.com' }))).toMatchObject({
      code: 'AUTH_ISSUER_INVALID'
    })
  })

  it('probes issuer metadata with bounded JSON and never throws on network errors', async () => {
    const metadata = {
      meta: {
        serverName: 'Test Skin Server',
        implementationName: 'authlib-injector',
        implementationVersion: '1.2.8'
      },
      signaturePublickey: 'PUBLIC-KEY'
    }
    const stub = createFetchStub(async () => jsonResponse(metadata))
    const store = new IssuerStore(filePath, {
      fetchImpl: stub.fetchImpl,
      now: fixedClock,
      timeoutMs: 500
    })

    const result = await store.verify('https://issuer.example.com/api/yggdrasil/')
    expect(result).toEqual({
      reachable: true,
      serverName: 'Test Skin Server'
    })
    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0].url).toBe('https://issuer.example.com/api/yggdrasil')
    expect(stub.calls[0].init?.method).toBe('GET')
    expect(stub.calls[0].init?.redirect).toBe('error')
    expect((stub.calls[0].init?.headers as Record<string, string>).accept).toBe('application/json')

    const builtin = await store.probe(BUILTIN_COMMUNITY_ISSUER_ID)
    expect(builtin.reachable).toBe(true)
    expect((await store.list())[0].lastCheckedAt).toBe(FIXED_NOW)
  })

  it('reports unreachable, bad JSON, missing metadata, and oversized responses', async () => {
    const network = createFetchStub(async () => {
      throw new Error('synthetic network failure')
    })
    const offlineStore = new IssuerStore(filePath, {
      fetchImpl: network.fetchImpl,
      now: fixedClock
    })
    const offline = await offlineStore.verify('https://offline.example.com')
    expect(offline).toMatchObject({ reachable: false })
    expect(offline.reachable === false && offline.reason.includes('无法连接')).toBe(true)

    const badJson = createFetchStub(
      async () => new Response('<html>gateway</html>', { status: 200 })
    )
    const badJsonStore = new IssuerStore(filePath, {
      fetchImpl: badJson.fetchImpl,
      now: fixedClock
    })
    const invalid = await badJsonStore.verify('https://bad.example.com')
    expect(invalid.reachable).toBe(false)
    expect(invalid.reachable === false && invalid.reason.includes('JSON')).toBe(true)

    const noMeta = createFetchStub(async () => jsonResponse({ meta: {} }))
    const noMetaStore = new IssuerStore(filePath, {
      fetchImpl: noMeta.fetchImpl,
      now: fixedClock
    })
    expect(await noMetaStore.verify('https://nometa.example.com')).toMatchObject({
      reachable: false
    })

    const oversized = createFetchStub(
      async () =>
        new Response('x'.repeat(PROBE_MAX_RESPONSE_BYTES + 1024), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    )
    const oversizedStore = new IssuerStore(filePath, {
      fetchImpl: oversized.fetchImpl,
      now: fixedClock
    })
    const tooLarge = await oversizedStore.verify('https://large.example.com')
    expect(tooLarge.reachable).toBe(false)
    expect(tooLarge.reachable === false && tooLarge.reason.includes('过大')).toBe(true)
  })

  it('still throws AUTH_ISSUER_INVALID for malformed probe input', async () => {
    const store = new IssuerStore(filePath, { now: fixedClock })
    expect(await rejectionOf(store.verify('http://issuer.example.com'))).toMatchObject({
      code: 'AUTH_ISSUER_INVALID'
    })
    expect(await rejectionOf(store.probe('https://localhost/'))).toMatchObject({
      code: 'AUTH_ISSUER_INVALID'
    })
  })

  it('protects the builtin issuer and supports removing custom issuers', async () => {
    const store = new IssuerStore(filePath, { now: fixedClock })
    await store.load()
    const added = await store.add({ url: 'https://issuer.example.com' })

    expect(await rejectionOf(store.remove(BUILTIN_COMMUNITY_ISSUER_ID))).toMatchObject({
      code: 'AUTH_ISSUER_INVALID'
    })
    expect(await rejectionOf(store.remove('custom-0000000000000000'))).toMatchObject({
      code: 'AUTH_ISSUER_INVALID'
    })

    const removed = await store.remove(added.id)
    expect(removed.id).toBe(added.id)
    expect((await store.list()).map((issuer) => issuer.id)).toEqual([BUILTIN_COMMUNITY_ISSUER_ID])
  })

  it('exposes account counts through the injected provider', async () => {
    const store = new IssuerStore(filePath, {
      now: fixedClock,
      accountCounts: (issuerId) => (issuerId === BUILTIN_COMMUNITY_ISSUER_ID ? 3 : 0)
    })
    const issuers = await store.list()
    expect(issuers[0].accountCount).toBe(3)
  })
})
