import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CurseForgeAdapter } from '../src/core/resources/curseforge'
import { ModrinthAdapter } from '../src/core/resources/modrinth'
import {
  createResourceCatalog,
  ResourceCatalog,
  RESOURCE_CACHE_TTLS
} from '../src/core/resources/catalog'
import type { ProviderContext, ResourceCatalogOptions } from '../src/core/resources/provider'
import type { BusinessError } from '../src/shared/errors'
import type { ResourceSearchQuery } from '../src/shared/dto-capabilities'

const FIXED_NOW = new Date('2026-12-12T08:00:00.000Z')
const MODRINTH_USER_AGENT = 'xauatmcl/1.0.0 (https://xauatcraft.com)'

let cacheDir: string

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'xauatmcl-resources-'))
})

afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
})

function context(
  fetchImpl: typeof fetch,
  overrides: Partial<ProviderContext> = {}
): ProviderContext {
  return {
    fetchImpl,
    timeoutMs: 5_000,
    now: () => FIXED_NOW,
    ...overrides
  }
}

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

function callUrl(calls: ReadonlyArray<readonly unknown[]>, index = 0): URL {
  const call = calls[index]
  if (!call) throw new Error(`missing fetch call ${index}`)
  return new URL(String(call[0]))
}

function callInit(calls: ReadonlyArray<readonly unknown[]>, index = 0): RequestInit {
  return (calls[index]?.[1] as RequestInit | undefined) ?? {}
}

async function captureBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

function searchQuery(overrides: Partial<ResourceSearchQuery> = {}): ResourceSearchQuery {
  return {
    provider: 'modrinth',
    kind: 'mod',
    query: 'sodium',
    sort: 'relevance',
    offset: 0,
    limit: 20,
    ...overrides
  }
}

function modrinthSearchPayload(): Record<string, unknown> {
  return {
    hits: [
      {
        project_id: 'sodium-id',
        slug: 'sodium',
        title: 'Sodium',
        description: 'Modern rendering engine',
        author: 'jellysquid3',
        downloads: 123_456,
        follows: 99,
        icon_url: 'https://cdn.modrinth.com/data/sodium/icon.png',
        categories: ['optimization', 'fabric'],
        date_modified: '2026-11-01T10:00:00.000Z',
        project_type: 'mod'
      }
    ],
    offset: 0,
    limit: 20,
    total_hits: 1
  }
}

function modrinthVersion(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'ver-1',
    project_id: 'mod-id',
    name: 'Version 1',
    version_number: '1.0.0',
    game_versions: ['1.20.1'],
    loaders: ['fabric'],
    date_published: '2026-01-01T00:00:00.000Z',
    files: [
      {
        filename: 'cool-mod-1.0.0.jar',
        url: 'https://cdn.example/cool-mod.jar',
        size: 1_024,
        primary: true,
        hashes: { sha1: 'a'.repeat(40), sha512: 'b'.repeat(128) }
      }
    ],
    dependencies: [
      { project_id: 'dep-id', version_id: null, dependency_type: 'required' },
      {
        project_id: null,
        version_id: 'lib-ver',
        file_name: 'Optional Lib',
        dependency_type: 'optional'
      },
      { project_id: null, dependency_type: 'unknown-type' }
    ],
    ...overrides
  }
}

function sha1For(index: number): string {
  return index.toString(16).padStart(4, '0').repeat(10)
}

function curseForgeFile(
  index: number,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const fileDate = new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString()
  return {
    id: 1_000 + index,
    modId: 999,
    displayName: `File ${index}`,
    fileName: `mod-${index}.jar`,
    fileDate,
    fileSize: 2_048,
    downloadCount: 10,
    gameVersions: ['1.20.1', 'Fabric', 'Client'],
    releaseType: index % 3 === 0 ? 1 : index % 3 === 1 ? 2 : 3,
    hashes: [
      { algo: 2, value: 'd'.repeat(32) },
      { algo: 1, value: sha1For(index) }
    ],
    downloadUrl: index === 2 ? null : `https://edge.example/files/${index}.jar`,
    dependencies: [
      { modId: 77, fileId: 88, relationType: 3 },
      { modId: 78, relationType: 2 },
      { modId: 79, relationType: 5 },
      { modId: 80, relationType: 6 },
      { modId: 81, relationType: 1 },
      { modId: 82, relationType: 4 }
    ],
    ...overrides
  }
}

function catalogWith(
  fetchImpl: typeof fetch,
  overrides: Partial<ResourceCatalogOptions> = {}
): ResourceCatalog {
  return new ResourceCatalog({
    providers: [new ModrinthAdapter(), new CurseForgeAdapter()],
    fetchImpl,
    cacheDir,
    timeoutMs: 5_000,
    now: () => FIXED_NOW,
    ...overrides
  })
}

describe('ModrinthAdapter', () => {
  it('builds search requests with facets and the required User-Agent, then maps hits', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(modrinthSearchPayload()))
    const adapter = new ModrinthAdapter()
    const result = await adapter.search(
      searchQuery({
        gameVersion: '1.20.1',
        loader: 'fabric',
        category: 'optimization',
        sort: 'downloads'
      }),
      context(fetchImpl)
    )

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const url = callUrl(fetchImpl.mock.calls)
    expect(`${url.origin}${url.pathname}`).toBe('https://api.modrinth.com/v2/search')
    expect(url.searchParams.get('query')).toBe('sodium')
    expect(url.searchParams.get('limit')).toBe('20')
    expect(url.searchParams.get('offset')).toBe('0')
    expect(url.searchParams.get('index')).toBe('downloads')
    expect(JSON.parse(url.searchParams.get('facets') ?? '[]')).toEqual([
      ['project_type:mod'],
      ['categories:optimization'],
      ['versions:1.20.1'],
      ['categories:fabric']
    ])
    const headers = new Headers(callInit(fetchImpl.mock.calls).headers)
    expect(headers.get('user-agent')).toBe(MODRINTH_USER_AGENT)

    expect(result).toMatchObject({
      provider: 'modrinth',
      kind: 'mod',
      total: 1,
      offset: 0,
      limit: 20,
      fetchedAt: FIXED_NOW.toISOString(),
      fromCache: false,
      offline: false,
      items: [
        {
          provider: 'modrinth',
          projectId: 'sodium-id',
          slug: 'sodium',
          name: 'Sodium',
          description: 'Modern rendering engine',
          author: 'jellysquid3',
          downloads: 123_456,
          iconUrl: 'https://cdn.modrinth.com/data/sodium/icon.png',
          categories: ['optimization', 'fabric'],
          kind: 'mod',
          updatedAt: '2026-11-01T10:00:00.000Z'
        }
      ]
    })
  })

  it('validates query length, limit and offset before any network call', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(modrinthSearchPayload()))
    const adapter = new ModrinthAdapter()
    expect(
      await captureBusinessError(
        adapter.search(searchQuery({ query: 'x'.repeat(101) }), context(fetchImpl))
      )
    ).toMatchObject({ code: 'INVALID_INPUT' })
    expect(
      await captureBusinessError(adapter.search(searchQuery({ limit: 51 }), context(fetchImpl)))
    ).toMatchObject({ code: 'INVALID_INPUT' })
    expect(
      await captureBusinessError(
        adapter.search(searchQuery({ offset: 10_001 }), context(fetchImpl))
      )
    ).toMatchObject({ code: 'INVALID_INPUT' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('maps project details, filters non-HTTPS links and sorts versions newest first', async () => {
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/project/mod-id/version')) {
        return jsonResponse([
          modrinthVersion({
            id: 'ver-old',
            name: 'Older',
            date_published: '2026-01-01T00:00:00.000Z'
          }),
          modrinthVersion({
            id: 'ver-new',
            name: 'Newer',
            date_published: '2026-02-01T00:00:00.000Z'
          })
        ])
      }
      return jsonResponse({
        id: 'mod-id',
        slug: 'cool-mod',
        title: 'Cool Mod',
        description: 'Short description',
        body: '## Long **markdown** body',
        author: 'author',
        icon_url: 'http://insecure.example/icon.png',
        downloads: 42,
        categories: ['optimization'],
        project_type: 'mod',
        updated: '2026-03-01T00:00:00.000Z',
        license: { id: 'MIT', name: 'MIT License' },
        source_url: 'http://insecure.example/source'
      })
    })
    const adapter = new ModrinthAdapter()
    const detail = await adapter.getProject('mod-id', 'mod', context(fetchImpl))

    expect(detail).toMatchObject({
      provider: 'modrinth',
      projectId: 'mod-id',
      slug: 'cool-mod',
      name: 'Cool Mod',
      description: 'Short description',
      author: 'author',
      downloads: 42,
      categories: ['optimization'],
      kind: 'mod',
      updatedAt: '2026-03-01T00:00:00.000Z',
      body: '## Long **markdown** body',
      license: 'MIT License',
      sourceUrl: 'https://modrinth.com/mod/cool-mod'
    })
    expect(detail.iconUrl).toBeUndefined()
    expect(detail.versions.map((version) => version.versionId)).toEqual(['ver-new', 'ver-old'])
  })

  it('rejects a project whose provider type does not match the requested kind', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        id: 'pack-id',
        title: 'A Pack',
        description: '',
        project_type: 'modpack'
      })
    )
    const adapter = new ModrinthAdapter()
    const error = await captureBusinessError(
      adapter.getProject('pack-id', 'mod', context(fetchImpl))
    )
    expect(error).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
    expect(error.context).toMatchObject({ reason: 'kind-mismatch' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('maps version files, hashes is restricted and verifies project ownership', async () => {
    const version = modrinthVersion({
      id: 'ver-1',
      files: [
        {
          filename: 'secondary.jar',
          url: 'https://cdn.example/secondary.jar',
          size: 2_048,
          primary: false,
          hashes: { sha1: 'c'.repeat(40) }
        },
        {
          filename: 'primary.jar',
          url: 'https://cdn.example/primary.jar',
          size: 1_024,
          primary: true,
          hashes: { sha1: 'a'.repeat(40), sha512: 'b'.repeat(128) }
        },
        {
          filename: 'restricted.jar',
          url: null,
          size: 512,
          primary: false,
          hashes: {}
        }
      ]
    })
    const fetchImpl = vi.fn(async () => jsonResponse(version))
    const adapter = new ModrinthAdapter()
    const mapped = await adapter.getVersion('mod-id', 'ver-1', 'mod', context(fetchImpl))

    expect(mapped.versionId).toBe('ver-1')
    expect(mapped.versionNumber).toBe('1.0.0')
    expect(mapped.files[0]).toEqual({
      fileId: 'primary.jar',
      fileName: 'primary.jar',
      sizeBytes: 1_024,
      hashes: { sha1: 'a'.repeat(40), sha512: 'b'.repeat(128) },
      url: 'https://cdn.example/primary.jar',
      restricted: false
    })
    expect(mapped.files[1]).toMatchObject({
      fileName: 'secondary.jar',
      hashes: { sha1: 'c'.repeat(40) }
    })
    expect(mapped.files[1]?.hashes.sha512).toBeUndefined()
    expect(mapped.files[2]).toMatchObject({
      fileName: 'restricted.jar',
      hashes: {},
      restricted: true
    })
    expect(mapped.files[2]?.url).toBeUndefined()
    expect(mapped.dependencies).toEqual([
      { kind: 'required', projectId: 'dep-id' },
      { kind: 'optional', versionId: 'lib-ver', name: 'Optional Lib' }
    ])

    const mismatchFetch = vi.fn(async () =>
      jsonResponse(modrinthVersion({ id: 'ver-1', project_id: 'other-project' }))
    )
    const mismatch = await captureBusinessError(
      adapter.getVersion('mod-id', 'ver-1', 'mod', context(mismatchFetch))
    )
    expect(mismatch).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
  })

  it('maps HTTP 404 and 429 responses to localized business errors', async () => {
    const adapter = new ModrinthAdapter()
    const notFound = await captureBusinessError(
      adapter.search(searchQuery(), context(vi.fn(async () => new Response('', { status: 404 }))))
    )
    expect(notFound).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
    expect(notFound.context).toMatchObject({ status: 404 })

    const limited = await captureBusinessError(
      adapter.search(searchQuery(), context(vi.fn(async () => new Response('', { status: 429 }))))
    )
    expect(limited).toMatchObject({ code: 'RESOURCE_UNAVAILABLE' })
    expect(limited.message).toContain('频繁')
    expect(limited.context).toMatchObject({ status: 429 })
  })
})

describe('CurseForgeAdapter', () => {
  it('reports the missing API key without making requests', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}))
    const adapter = new CurseForgeAdapter()
    const ctx = context(fetchImpl)
    expect(adapter.available(ctx)).toBe(false)
    expect(adapter.caps(ctx)).toMatchObject({
      provider: 'curseforge',
      available: false,
      reason: {
        code: 'RESOURCE_UNAVAILABLE',
        context: { provider: 'curseforge', reason: 'missing-key' }
      },
      kinds: ['mod', 'resourcepack', 'shaderpack', 'modpack']
    })
    const error = await captureBusinessError(
      adapter.search(searchQuery({ provider: 'curseforge' }), ctx)
    )
    expect(error).toMatchObject({ code: 'RESOURCE_UNAVAILABLE' })
    expect(error.message).toContain('API Key')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('builds an authenticated search request and maps summaries to plain text', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        data: [
          {
            id: 12_345,
            classId: 6,
            slug: 'jei',
            name: 'Just Enough Items',
            summary: '<p>View <b>items</b> &amp; recipes</p>',
            downloadCount: 999,
            authors: [{ name: 'mezz' }],
            logo: { thumbnailUrl: 'https://media.example/logo.png' },
            categories: [{ id: 423, name: 'API and Library' }],
            dateModified: '2026-10-01T00:00:00.000Z',
            links: { websiteUrl: 'https://www.curseforge.com/minecraft/mc-mods/jei' }
          }
        ],
        pagination: { index: 10, pageSize: 20, resultCount: 1, totalCount: 321 }
      })
    )
    const adapter = new CurseForgeAdapter()
    const result = await adapter.search(
      searchQuery({
        provider: 'curseforge',
        query: 'jei',
        gameVersion: '1.20.1',
        loader: 'fabric',
        category: '423',
        sort: 'downloads',
        offset: 10
      }),
      context(fetchImpl, { apiKey: 'local-test-key' })
    )

    const url = callUrl(fetchImpl.mock.calls)
    expect(`${url.origin}${url.pathname}`).toBe('https://api.curseforge.com/v1/mods/search')
    expect(url.searchParams.get('gameId')).toBe('432')
    expect(url.searchParams.get('classId')).toBe('6')
    expect(url.searchParams.get('searchFilter')).toBe('jei')
    expect(url.searchParams.get('gameVersion')).toBe('1.20.1')
    expect(url.searchParams.get('modLoaderType')).toBe('4')
    expect(url.searchParams.get('categoryId')).toBe('423')
    expect(url.searchParams.get('index')).toBe('10')
    expect(url.searchParams.get('pageSize')).toBe('20')
    expect(url.searchParams.get('sortField')).toBe('6')
    expect(url.searchParams.get('sortOrder')).toBe('desc')
    expect(url.toString()).not.toContain('local-test-key')
    const headers = new Headers(callInit(fetchImpl.mock.calls).headers)
    expect(headers.get('x-api-key')).toBe('local-test-key')

    expect(result).toMatchObject({
      provider: 'curseforge',
      kind: 'mod',
      total: 321,
      offset: 10,
      limit: 20,
      items: [
        {
          provider: 'curseforge',
          projectId: '12345',
          slug: 'jei',
          name: 'Just Enough Items',
          description: 'View items & recipes',
          author: 'mezz',
          iconUrl: 'https://media.example/logo.png',
          downloads: 999,
          categories: ['API and Library'],
          kind: 'mod',
          updatedAt: '2026-10-01T00:00:00.000Z'
        }
      ]
    })
  })

  it('paginates file listings, splits loader tags and maps restricted files and dependencies', async () => {
    const files = Array.from({ length: 75 }, (_value, index) => curseForgeFile(index))
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      const index = Number(url.searchParams.get('index') ?? '0')
      const page = files.slice(index, index + 50)
      return jsonResponse({
        data: page,
        pagination: { index, pageSize: 50, resultCount: page.length, totalCount: files.length }
      })
    })
    const adapter = new CurseForgeAdapter()
    const versions = await adapter.listVersions(
      '999',
      'mod',
      { gameVersion: '1.20.1', loader: 'fabric' },
      context(fetchImpl, { apiKey: 'test-key' })
    )

    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const firstUrl = callUrl(fetchImpl.mock.calls, 0)
    expect(firstUrl.searchParams.get('gameVersion')).toBe('1.20.1')
    expect(firstUrl.searchParams.get('modLoaderType')).toBe('4')
    expect(firstUrl.searchParams.get('index')).toBe('0')
    expect(callUrl(fetchImpl.mock.calls, 1).searchParams.get('index')).toBe('50')
    expect(versions).toHaveLength(75)
    expect(versions[0]?.versionId).toBe('1074')
    expect(versions[0]?.publishedAt).toBe(files[74]?.fileDate)
    expect(versions[0]?.gameVersions).toEqual(['1.20.1'])
    expect(versions[0]?.loaders).toEqual(['fabric'])
    expect(versions[0]?.files[0]?.hashes).toEqual({ sha1: sha1For(74) })
    expect(versions[0]?.files[0]?.url).toBe('https://edge.example/files/74.jar')
    expect(versions[0]?.dependencies.map((dependency) => dependency.kind)).toEqual([
      'required',
      'optional',
      'incompatible',
      'embedded'
    ])

    const restricted = versions.find((version) => version.versionId === '1002')
    expect(restricted?.files[0]).toMatchObject({ fileName: 'mod-2.jar', restricted: true })
    expect(restricted?.files[0]?.url).toBeUndefined()
  })

  it('validates file ownership and maps a single version', async () => {
    const file = curseForgeFile(5)
    const fetchImpl = vi.fn(async () => jsonResponse({ data: file }))
    const adapter = new CurseForgeAdapter()
    const mapped = await adapter.getVersion(
      '999',
      '1005',
      'mod',
      context(fetchImpl, { apiKey: 'test-key' })
    )
    expect(callUrl(fetchImpl.mock.calls).pathname).toBe('/v1/mods/999/files/1005')
    expect(mapped).toMatchObject({
      provider: 'curseforge',
      projectId: '999',
      versionId: '1005',
      versionNumber: 'mod-5.jar',
      loaders: ['fabric'],
      gameVersions: ['1.20.1']
    })

    const mismatchFetch = vi.fn(async () => jsonResponse({ data: { ...file, modId: 1_000 } }))
    const mismatch = await captureBusinessError(
      adapter.getVersion('999', '1005', 'mod', context(mismatchFetch, { apiKey: 'test-key' }))
    )
    expect(mismatch).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
  })

  it('rejects projects whose classId does not match the requested kind', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        data: {
          id: 999,
          classId: 4471,
          name: 'A Modpack',
          slug: 'a-modpack',
          summary: 'Pack',
          description: 'Pack'
        }
      })
    )
    const adapter = new CurseForgeAdapter()
    const error = await captureBusinessError(
      adapter.getProject('999', 'mod', context(fetchImpl, { apiKey: 'test-key' }))
    )
    expect(error).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
    expect(error.context).toMatchObject({ reason: 'kind-mismatch' })
  })

  it('does not leak the API key in HTTP error messages', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 403 }))
    const adapter = new CurseForgeAdapter()
    const error = await captureBusinessError(
      adapter.search(
        searchQuery({ provider: 'curseforge' }),
        context(fetchImpl, { apiKey: 'secret-local-key' })
      )
    )
    expect(error).toMatchObject({ code: 'RESOURCE_UNAVAILABLE' })
    expect(error.context).toMatchObject({ status: 403 })
    expect(error.message).not.toContain('secret-local-key')
  })
})

describe('ResourceCatalog', () => {
  it('serves repeated searches from memory without another fetch', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(modrinthSearchPayload()))
    const catalog = catalogWith(fetchImpl)
    const first = await catalog.search(searchQuery())
    const second = await catalog.search(searchQuery())

    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(first).toMatchObject({ fromCache: false, offline: false })
    expect(second).toMatchObject({
      fromCache: true,
      offline: false,
      fetchedAt: first.fetchedAt,
      total: 1
    })
    expect(second.items).toEqual(first.items)
  })

  it('includes every filter in the cache key', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(modrinthSearchPayload()))
    const catalog = catalogWith(fetchImpl)
    await catalog.search(searchQuery())
    await catalog.search(searchQuery({ gameVersion: '1.21.1' }))
    await catalog.search(searchQuery({ offset: 20 }))
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('reads fresh entries from disk in a new catalog instance', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(modrinthSearchPayload()))
    const firstCatalog = catalogWith(fetchImpl)
    await firstCatalog.search(searchQuery())

    const providerDir = join(cacheDir, 'resource-cache', 'modrinth')
    const files = await readdir(providerDir)
    expect(files).toHaveLength(1)
    const stored = JSON.parse(await readFile(join(providerDir, files[0]!), 'utf8')) as {
      savedAt: number
      value: { total: number }
    }
    expect(typeof stored.savedAt).toBe('number')
    expect(stored.value.total).toBe(1)

    const offlineFetch = vi.fn(async () => {
      throw new Error('network unavailable')
    })
    const secondCatalog = catalogWith(offlineFetch)
    const cached = await secondCatalog.search(searchQuery())
    expect(offlineFetch).not.toHaveBeenCalled()
    expect(cached).toMatchObject({ fromCache: true, offline: false, total: 1 })
  })

  it('falls back to a stale disk entry when the network fails', async () => {
    let nowMs = FIXED_NOW.getTime()
    const now = (): Date => new Date(nowMs)
    const fetchImpl = vi.fn(async () => jsonResponse(modrinthSearchPayload()))
    await catalogWith(fetchImpl, { now }).search(searchQuery())

    nowMs += RESOURCE_CACHE_TTLS.search + 1
    const failingFetch = vi.fn(async () => {
      throw new Error('offline')
    })
    const stale = await catalogWith(failingFetch, { now }).search(searchQuery())
    expect(failingFetch).toHaveBeenCalledTimes(1)
    expect(stale).toMatchObject({
      fromCache: true,
      offline: true,
      total: 1,
      fetchedAt: FIXED_NOW.toISOString()
    })
  })

  it('throws a localized RESOURCE_UNAVAILABLE when the network fails without a cache entry', async () => {
    const failingFetch = vi.fn(async () => {
      throw new Error('offline')
    })
    const catalog = catalogWith(failingFetch)
    const error = await captureBusinessError(catalog.search(searchQuery()))
    expect(error).toMatchObject({ code: 'RESOURCE_UNAVAILABLE' })
    expect(error.context).toMatchObject({ provider: 'modrinth' })
    expect(error.message).toContain('Modrinth')
  })

  it('rejects unknown providers without touching the network', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}))
    const catalog = new ResourceCatalog({
      providers: [],
      fetchImpl,
      cacheDir,
      timeoutMs: 5_000,
      now: () => FIXED_NOW
    })
    const error = await captureBusinessError(catalog.search(searchQuery()))
    expect(error).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('exposes capabilities for every provider without network calls', () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}))
    const catalog = catalogWith(fetchImpl)
    const capabilities = catalog.capabilities()
    expect(capabilities).toHaveLength(2)
    expect(capabilities.find((entry) => entry.provider === 'modrinth')).toMatchObject({
      available: true
    })
    expect(capabilities.find((entry) => entry.provider === 'curseforge')).toMatchObject({
      available: false,
      reason: { context: { reason: 'missing-key' } }
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('blocks unavailable providers with the configuration reason', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}))
    const catalog = catalogWith(fetchImpl)
    const error = await captureBusinessError(
      catalog.search(searchQuery({ provider: 'curseforge' }))
    )
    expect(error).toMatchObject({ code: 'RESOURCE_UNAVAILABLE' })
    expect(error.message).toContain('API Key')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('propagates an already-aborted signal without fetching or caching', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchImpl = vi.fn(async () => jsonResponse(modrinthSearchPayload()))
    const catalog = catalogWith(fetchImpl, { signal: controller.signal })
    const error = (await captureRejection(catalog.search(searchQuery()))) as Error
    expect(error.name).toBe('AbortError')
    expect(fetchImpl).not.toHaveBeenCalled()
    await expect(readdir(join(cacheDir, 'resource-cache'))).rejects.toThrow()
  })

  it('propagates an abort while a request is in flight and stores nothing', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'))
          })
        })
    )
    const catalog = catalogWith(fetchImpl, { signal: controller.signal })
    const pending = catalog.search(searchQuery())
    for (let attempt = 0; attempt < 100 && fetchImpl.mock.calls.length === 0; attempt += 1) {
      await new Promise((resolveTick) => setTimeout(resolveTick, 5))
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    controller.abort()
    const error = (await captureRejection(pending)) as Error
    expect(error.name).toBe('AbortError')
    const entries = await readdir(join(cacheDir, 'resource-cache', 'modrinth')).catch(() => [])
    expect(entries).toEqual([])
  })

  it('exposes the factory returning the concrete catalog implementation', () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}))
    const catalog = createResourceCatalog({
      providers: [new ModrinthAdapter()],
      fetchImpl,
      cacheDir,
      timeoutMs: 5_000
    })
    expect(catalog).toBeInstanceOf(ResourceCatalog)
  })
})
