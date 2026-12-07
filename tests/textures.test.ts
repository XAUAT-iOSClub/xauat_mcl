import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchProfileTextures,
  isAllowedTextureUrl,
  isValidPngBuffer,
  MAX_TEXTURE_BYTES
} from '../src/core/auth/textures'

const MINIMAL_PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
])

const PROFILE_ID = '01234567-89ab-4cde-8f01-23456789abcd'
const ENDPOINT = 'https://skin.xauatcraft.com/api/yggdrasil'
const ORIGIN = 'https://skin.xauatcraft.com'

function encodeTexturesProperty(payload: unknown): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64')
}

function makeResponse(
  body: BodyInit,
  init: { status?: number; headers?: Record<string, string>; url?: string } = {}
): Response {
  const response = new Response(body, {
    status: init.status ?? 200,
    headers: init.headers
  })
  if (init.url) {
    Object.defineProperty(response, 'url', { value: init.url })
  }
  return response
}

let tempDir = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'xauat-textures-'))
})

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
})

describe('profile textures core', () => {
  it('validates allowed texture URLs strictly', () => {
    expect(isAllowedTextureUrl('https://skin.xauatcraft.com/textures/abc.png', ORIGIN)).toBe(true)
    expect(isAllowedTextureUrl('https://cdn.skin.xauatcraft.com/textures/abc.png', ORIGIN)).toBe(
      true
    )
    expect(isAllowedTextureUrl('http://skin.xauatcraft.com/textures/abc.png', ORIGIN)).toBe(false)
    expect(isAllowedTextureUrl('https://evil.example/textures/abc.png', ORIGIN)).toBe(false)
    expect(isAllowedTextureUrl('https://127.0.0.1/textures/abc.png', ORIGIN)).toBe(false)
    expect(isAllowedTextureUrl('https://localhost/textures/abc.png', ORIGIN)).toBe(false)
    expect(isAllowedTextureUrl('file:///etc/passwd', ORIGIN)).toBe(false)
  })

  it('validates PNG magic header', () => {
    expect(isValidPngBuffer(MINIMAL_PNG)).toBe(true)
    expect(isValidPngBuffer(Uint8Array.from([0x00, 0x01, 0x02, 0x03]))).toBe(false)
  })

  it('fetches, parses, caches, and falls back to disk cache when offline', async () => {
    let clock = Date.parse('2026-12-07T10:00:00.000Z')
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/sessionserver/session/minecraft/profile/')) {
        return makeResponse(
          JSON.stringify({
            id: PROFILE_ID.replace(/-/g, ''),
            properties: [
              {
                name: 'textures',
                value: encodeTexturesProperty({
                  textures: {
                    SKIN: {
                      url: 'https://skin.xauatcraft.com/textures/skin-1.png',
                      metadata: { model: 'slim' }
                    },
                    CAPE: {
                      url: 'https://skin.xauatcraft.com/textures/cape-1.png'
                    }
                  }
                })
              }
            ]
          }),
          { headers: { 'content-type': 'application/json' }, url }
        )
      }
      return makeResponse(MINIMAL_PNG, {
        headers: { 'content-type': 'image/png' },
        url
      })
    })

    const first = await fetchProfileTextures({
      endpoint: ENDPOINT,
      allowedOrigin: ORIGIN,
      profileId: PROFILE_ID,
      skinsDir: tempDir,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => clock
    })

    expect(first.fromCache).toBe(false)
    expect(first.model).toBe('slim')
    expect(first.skinDataUrl?.startsWith('data:image/png;base64,')).toBe(true)
    expect(first.capeDataUrl?.startsWith('data:image/png;base64,')).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // Within TTL -> returns cache without network call
    clock += 60_000
    const second = await fetchProfileTextures({
      endpoint: ENDPOINT,
      allowedOrigin: ORIGIN,
      profileId: PROFILE_ID,
      skinsDir: tempDir,
      fetchImpl: fetchMock as unknown as typeof fetch,
      now: () => clock
    })
    expect(second.fromCache).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // Past TTL + network failure -> falls back to stale disk cache
    clock += 60 * 60 * 1000
    const offlineFetch = vi.fn(async () => {
      throw new Error('network down')
    })
    const fallback = await fetchProfileTextures({
      endpoint: ENDPOINT,
      allowedOrigin: ORIGIN,
      profileId: PROFILE_ID,
      skinsDir: tempDir,
      fetchImpl: offlineFetch as unknown as typeof fetch,
      now: () => clock
    })
    expect(fallback.fromCache).toBe(true)
    expect(fallback.skinDataUrl).toBe(first.skinDataUrl)
  })

  it('rejects untrusted texture hosts', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      return makeResponse(
        JSON.stringify({
          id: PROFILE_ID.replace(/-/g, ''),
          properties: [
            {
              name: 'textures',
              value: encodeTexturesProperty({
                textures: {
                  SKIN: { url: 'https://untrusted.example/skin.png' }
                }
              })
            }
          ]
        }),
        { headers: { 'content-type': 'application/json' }, url }
      )
    })

    await expect(
      fetchProfileTextures({
        endpoint: ENDPOINT,
        allowedOrigin: ORIGIN,
        profileId: PROFILE_ID,
        skinsDir: tempDir,
        fetchImpl: fetchMock as unknown as typeof fetch
      })
    ).rejects.toMatchObject({ code: 'DOWNLOAD_HASH_MISMATCH' })
  })

  it('rejects oversized texture payloads and invalid PNG magic bytes', async () => {
    const oversized = new Uint8Array(MAX_TEXTURE_BYTES + 16)
    oversized.set(MINIMAL_PNG, 0)

    const oversizedFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/profile/')) {
        return makeResponse(
          JSON.stringify({
            properties: [
              {
                name: 'textures',
                value: encodeTexturesProperty({
                  textures: { SKIN: { url: 'https://skin.xauatcraft.com/textures/big.png' } }
                })
              }
            ]
          }),
          { headers: { 'content-type': 'application/json' }, url }
        )
      }
      return makeResponse(oversized, { headers: { 'content-type': 'image/png' }, url })
    })

    await expect(
      fetchProfileTextures({
        endpoint: ENDPOINT,
        allowedOrigin: ORIGIN,
        profileId: PROFILE_ID,
        skinsDir: tempDir,
        fetchImpl: oversizedFetch as unknown as typeof fetch
      })
    ).rejects.toMatchObject({ code: 'DOWNLOAD_HASH_MISMATCH' })

    const notPngFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('/profile/')) {
        return makeResponse(
          JSON.stringify({
            properties: [
              {
                name: 'textures',
                value: encodeTexturesProperty({
                  textures: { SKIN: { url: 'https://skin.xauatcraft.com/textures/fake.png' } }
                })
              }
            ]
          }),
          { headers: { 'content-type': 'application/json' }, url }
        )
      }
      return makeResponse('not-a-png', { headers: { 'content-type': 'image/png' }, url })
    })

    await expect(
      fetchProfileTextures({
        endpoint: ENDPOINT,
        allowedOrigin: ORIGIN,
        profileId: PROFILE_ID,
        skinsDir: tempDir,
        fetchImpl: notPngFetch as unknown as typeof fetch
      })
    ).rejects.toMatchObject({ code: 'DOWNLOAD_HASH_MISMATCH' })
  })
})
