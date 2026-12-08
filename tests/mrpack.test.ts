import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  findPathConflicts,
  inspectOverrides,
  MRPACK_DEFAULT_LIMITS,
  parseMrpackIndex,
  readMrpackIndex,
  selectClientFiles,
  verifyModIds,
  type MrpackIndex,
  type OverrideInspection
} from '../src/core/pack/mrpack'
import type { BusinessError, ErrorCode } from '../src/shared/errors'

let tempDir: string
let archivePath: string

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'xauatmcl-mrpack-'))
  archivePath = join(tempDir, 'pack.mrpack')
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

function captureBusinessError(action: () => unknown): BusinessError {
  try {
    action()
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError to be thrown')
}

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

function expectCode(action: () => unknown, code: ErrorCode): BusinessError {
  const error = captureBusinessError(action)
  expect(error.code).toBe(code)
  return error
}

function baseIndex(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    formatVersion: 1,
    game: 'minecraft',
    versionId: '1.20.1',
    name: 'XAUAT Test Pack',
    files: [],
    dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.16.9' },
    ...overrides
  }
}

function fileEntry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    path: 'mods/example.jar',
    hashes: { sha1: 'a'.repeat(40), sha512: 'b'.repeat(128) },
    fileSize: 2048,
    downloads: ['https://example.com/mods/example.jar'],
    ...overrides
  }
}

function indexWithFiles(paths: string[]): Record<string, unknown> {
  return baseIndex({ files: paths.map((path) => fileEntry({ path })) })
}

async function writeArchive(entries: Zippable): Promise<string> {
  await writeFile(archivePath, Buffer.from(zipSync(entries)))
  return archivePath
}

function jarWithMetadata(metadata: unknown): Buffer {
  return Buffer.from(zipSync({ 'fabric.mod.json': strToU8(JSON.stringify(metadata)) }))
}

function jarWithQuiltMetadata(metadata: unknown): Buffer {
  return Buffer.from(zipSync({ 'quilt.mod.json': strToU8(JSON.stringify(metadata)) }))
}

describe('parseMrpackIndex', () => {
  it('parses a valid index and applies defaults', () => {
    const parsed = parseMrpackIndex(baseIndex({ summary: 'A test pack', files: [fileEntry()] }))
    expect(parsed).toMatchObject({
      formatVersion: 1,
      game: 'minecraft',
      versionId: '1.20.1',
      name: 'XAUAT Test Pack',
      summary: 'A test pack'
    })
    expect(parsed.dependencies).toEqual({ minecraft: '1.20.1', 'fabric-loader': '0.16.9' })
    expect(parsed.loader).toEqual({ type: 'fabric', version: '0.16.9' })
    expect(parsed.files).toHaveLength(1)
    expect(parsed.files[0]).toEqual({
      path: 'mods/example.jar',
      hashes: { sha1: 'a'.repeat(40), sha512: 'b'.repeat(128) },
      env: { client: 'required', server: 'required' },
      downloads: ['https://example.com/mods/example.jar'],
      fileSize: 2048
    })
  })

  it('normalizes download URLs and lowercases hashes', () => {
    const parsed = parseMrpackIndex(
      baseIndex({
        files: [
          fileEntry({
            hashes: { sha1: 'A'.repeat(40), sha512: 'B'.repeat(128) },
            downloads: ['HTTP://Example.COM/x']
          })
        ]
      })
    )
    expect(parsed.files[0].hashes).toEqual({ sha1: 'a'.repeat(40), sha512: 'b'.repeat(128) })
    expect(parsed.files[0].downloads).toEqual(['http://example.com/x'])
  })

  it('truncates long summaries and ignores non-string summaries', () => {
    expect(parseMrpackIndex(baseIndex({ summary: 'x'.repeat(600) })).summary).toHaveLength(500)
    expect(parseMrpackIndex(baseIndex({ summary: 42 })).summary).toBeUndefined()
  })

  it('rejects non-object indexes and unsupported format versions', () => {
    for (const raw of [null, undefined, 'index', 42, []]) {
      expectCode(() => parseMrpackIndex(raw), 'PACK_INVALID')
    }
    expectCode(() => parseMrpackIndex(baseIndex({ formatVersion: 2 })), 'PACK_UNSUPPORTED')
    expectCode(() => parseMrpackIndex(baseIndex({ formatVersion: '1' })), 'PACK_UNSUPPORTED')
    expectCode(() => parseMrpackIndex(baseIndex({ formatVersion: undefined })), 'PACK_UNSUPPORTED')
  })

  it('rejects non-minecraft games', () => {
    expectCode(() => parseMrpackIndex(baseIndex({ game: 'forge' })), 'PACK_UNSUPPORTED')
    expectCode(() => parseMrpackIndex(baseIndex({ game: undefined })), 'PACK_UNSUPPORTED')
  })

  it('normalizes standard loader dependencies and rejects unknown or conflicting ones', () => {
    const loaders = [
      ['fabric-loader', 'fabric'],
      ['quilt-loader', 'quilt'],
      ['forge', 'forge'],
      ['neoforge', 'neoforge']
    ] as const
    for (const [field, type] of loaders) {
      const parsed = parseMrpackIndex(
        baseIndex({ dependencies: { minecraft: '1.20.1', [field]: '1.2.3' } })
      )
      expect(parsed.dependencies).toEqual({ minecraft: '1.20.1', [field]: '1.2.3' })
      expect(parsed.loader).toEqual({ type, version: '1.2.3' })
    }

    const missingDependencies = expectCode(
      () => parseMrpackIndex(baseIndex({ dependencies: undefined })),
      'PACK_UNSUPPORTED'
    )
    expect(missingDependencies.context).toMatchObject({ reason: 'missing-dependencies' })
    const missingLoader = expectCode(
      () => parseMrpackIndex(baseIndex({ dependencies: { minecraft: '1.20.1' } })),
      'PACK_UNSUPPORTED'
    )
    expect(missingLoader.context).toMatchObject({ reason: 'missing-loader' })
    const missingMinecraft = expectCode(
      () =>
        parseMrpackIndex(baseIndex({ dependencies: { 'fabric-loader': '0.16.9', minecraft: '' } })),
      'PACK_UNSUPPORTED'
    )
    expect(missingMinecraft.context).toMatchObject({ reason: 'missing-minecraft' })

    expectCode(
      () =>
        parseMrpackIndex(baseIndex({ dependencies: { minecraft: '1.20.1', 'fabric-loader': '' } })),
      'PACK_INVALID'
    )
    expectCode(
      () =>
        parseMrpackIndex(
          baseIndex({ dependencies: { minecraft: '-bad', 'fabric-loader': '0.16.9' } })
        ),
      'PACK_INVALID'
    )
    const conflicting = expectCode(
      () =>
        parseMrpackIndex(
          baseIndex({
            dependencies: {
              minecraft: '1.20.1',
              'fabric-loader': '0.16.9',
              'quilt-loader': '0.20.0'
            }
          })
        ),
      'PACK_UNSUPPORTED'
    )
    expect(conflicting.context).toMatchObject({
      reason: 'conflicting-loaders',
      loaders: 'fabric-loader,quilt-loader'
    })

    for (const dependency of ['iris', 'liteloader', 'quilt']) {
      const error = expectCode(
        () =>
          parseMrpackIndex(
            baseIndex({
              dependencies: {
                minecraft: '1.20.1',
                'fabric-loader': '0.16.9',
                [dependency]: '1.0.0'
              }
            })
          ),
        'PACK_UNSUPPORTED'
      )
      expect(error.context).toEqual({ dependency })
    }
  })

  it('validates the files array and enforces the file count limit', () => {
    expectCode(() => parseMrpackIndex(baseIndex({ files: undefined })), 'PACK_INVALID')
    expectCode(() => parseMrpackIndex(baseIndex({ files: {} })), 'PACK_INVALID')
    expectCode(() => parseMrpackIndex(baseIndex({ files: [null] })), 'PACK_INVALID')
    expectCode(
      () => parseMrpackIndex(baseIndex({ files: Array.from({ length: 10_001 }, () => ({})) })),
      'PACK_LIMIT_EXCEEDED'
    )
    const maxFiles = Array.from({ length: 10_000 }, (_value, index) =>
      fileEntry({ path: `mods/f${index}.jar` })
    )
    expect(parseMrpackIndex(baseIndex({ files: maxFiles })).files).toHaveLength(10_000)
  })

  it('rejects unsafe file paths in the index', () => {
    const unsafePaths = [
      '../evil.jar',
      'mods/../../evil.jar',
      '/etc/passwd',
      'C:\\Windows\\evil.dll',
      '\\\\server\\share\\evil.dll',
      '~/.ssh/id_rsa',
      'mods/CON.jar',
      'mods/nul',
      'mods/com1.txt',
      'mods/bad?.jar',
      'mods/star*.jar',
      'mods/pipe|.jar',
      'mods/trailing.',
      'mods/trailing ',
      'mods/control\u0001.jar'
    ]
    for (const path of unsafePaths) {
      expectCode(() => parseMrpackIndex(indexWithFiles([path])), 'PACK_PATH_UNSAFE')
    }
  })

  it('normalizes redundant separators, dot segments, and backslashes', () => {
    const parsed = parseMrpackIndex(
      indexWithFiles(['mods//sub/./pack.jar', 'mods\\legacy\\entry.jar'])
    )
    expect(parsed.files.map((file) => file.path)).toEqual([
      'mods/sub/pack.jar',
      'mods/legacy/entry.jar'
    ])
  })

  it('rejects personal data and launcher-managed paths', () => {
    const forbidden = [
      'saves/world/level.dat',
      'screenshots/2024.png',
      'logs/latest.log',
      'crash-reports/crash-1.txt',
      'servers.dat',
      'usercache.json',
      'launcher_profiles.json',
      'launcher_accounts.json',
      'launcher_profiles_microsoft_store.json',
      'SAVES/World/data.dat',
      'Servers.dat'
    ]
    for (const path of forbidden) {
      expectCode(() => parseMrpackIndex(indexWithFiles([path])), 'PACK_PATH_UNSAFE')
    }
    const allowed = parseMrpackIndex(
      indexWithFiles([
        'config/servers.dat',
        'config/usercache.json',
        'logs_config/data.txt',
        'config/saves/example.dat'
      ])
    )
    expect(allowed.files).toHaveLength(4)
  })

  it('rejects duplicate and case-colliding paths', () => {
    expectCode(
      () => parseMrpackIndex(baseIndex({ files: [fileEntry(), fileEntry()] })),
      'PACK_INVALID'
    )
    expectCode(
      () =>
        parseMrpackIndex(
          baseIndex({
            files: [fileEntry({ path: 'mods/A.jar' }), fileEntry({ path: 'mods/a.jar' })]
          })
        ),
      'PACK_INVALID'
    )
    expectCode(
      () =>
        parseMrpackIndex(
          baseIndex({
            files: [fileEntry({ path: 'mods/a.jar' }), fileEntry({ path: 'mods/a.jar' })]
          })
        ),
      'PACK_INVALID'
    )
    expectCode(
      () =>
        parseMrpackIndex(
          baseIndex({
            files: [fileEntry({ path: 'mods/sub/a.jar' }), fileEntry({ path: 'mods/Sub/a.jar' })]
          })
        ),
      'PACK_INVALID'
    )
  })

  it('validates hashes and file sizes', () => {
    expectCode(
      () => parseMrpackIndex(baseIndex({ files: [fileEntry({ hashes: undefined })] })),
      'PACK_INVALID'
    )
    expectCode(
      () => parseMrpackIndex(baseIndex({ files: [fileEntry({ hashes: {} })] })),
      'PACK_INVALID'
    )
    expectCode(
      () =>
        parseMrpackIndex(
          baseIndex({
            files: [fileEntry({ hashes: { sha1: 'z'.repeat(40), sha512: 'b'.repeat(128) } })]
          })
        ),
      'PACK_INVALID'
    )
    expectCode(
      () =>
        parseMrpackIndex(
          baseIndex({
            files: [fileEntry({ hashes: { sha1: 'a'.repeat(40), sha512: 'b'.repeat(127) } })]
          })
        ),
      'PACK_INVALID'
    )
    for (const fileSize of [-1, 1.5, Number.NaN, '10', 1024 ** 3 + 1]) {
      expectCode(
        () => parseMrpackIndex(baseIndex({ files: [fileEntry({ fileSize })] })),
        'PACK_INVALID'
      )
    }
    const boundary = parseMrpackIndex(
      baseIndex({
        files: [
          fileEntry({ path: 'mods/zero.jar', fileSize: 0 }),
          fileEntry({ path: 'mods/max.jar', fileSize: 1024 ** 3 })
        ]
      })
    )
    expect(boundary.files.map((file) => file.fileSize)).toEqual([0, 1024 ** 3])
  })

  it('validates env and downloads', () => {
    expectCode(
      () => parseMrpackIndex(baseIndex({ files: [fileEntry({ env: { client: 'sometimes' } })] })),
      'PACK_INVALID'
    )
    expectCode(
      () => parseMrpackIndex(baseIndex({ files: [fileEntry({ env: { server: 7 } })] })),
      'PACK_INVALID'
    )
    const defaults = parseMrpackIndex(baseIndex({ files: [fileEntry({ env: 'inherit' })] }))
    expect(defaults.files[0].env).toEqual({ client: 'required', server: 'required' })
    const mixed = parseMrpackIndex(
      baseIndex({ files: [fileEntry({ env: { client: 'optional', server: 'unsupported' } })] })
    )
    expect(mixed.files[0].env).toEqual({ client: 'optional', server: 'unsupported' })

    const invalidDownloads = [
      [],
      Array.from({ length: 9 }, (_value, index) => `https://example.com/${index}.jar`),
      [42],
      ['ftp://example.com/x.jar'],
      ['not a url'],
      ['data:text/plain,hello']
    ]
    for (const downloads of invalidDownloads) {
      expectCode(
        () => parseMrpackIndex(baseIndex({ files: [fileEntry({ downloads })] })),
        'PACK_INVALID'
      )
    }
    const validDownloads = parseMrpackIndex(
      baseIndex({
        files: [fileEntry({ downloads: ['https://a.example/x.jar', 'http://b.example/y.jar'] })]
      })
    )
    expect(validDownloads.files[0].downloads).toEqual([
      'https://a.example/x.jar',
      'http://b.example/y.jar'
    ])
  })

  it('requires name and versionId', () => {
    expectCode(() => parseMrpackIndex(baseIndex({ name: undefined })), 'PACK_INVALID')
    expectCode(() => parseMrpackIndex(baseIndex({ name: '' })), 'PACK_INVALID')
    expectCode(() => parseMrpackIndex(baseIndex({ name: 'n'.repeat(121) })), 'PACK_INVALID')
    expectCode(() => parseMrpackIndex(baseIndex({ versionId: undefined })), 'PACK_INVALID')
    expectCode(() => parseMrpackIndex(baseIndex({ versionId: 'v'.repeat(201) })), 'PACK_INVALID')
  })
})

describe('selectClientFiles', () => {
  function mixedIndex(): MrpackIndex {
    return parseMrpackIndex(
      baseIndex({
        files: [
          fileEntry({ path: 'mods/required.jar' }),
          fileEntry({
            path: 'mods/optional.jar',
            hashes: { sha1: 'c'.repeat(40), sha512: 'd'.repeat(128) },
            env: { client: 'optional', server: 'optional' }
          }),
          fileEntry({
            path: 'mods/server-only.jar',
            env: { client: 'unsupported', server: 'required' }
          })
        ]
      })
    )
  }

  it('installs required files and excludes optional and server-only files by default', () => {
    const selection = selectClientFiles(mixedIndex())
    expect(selection.install.map((file) => file.path)).toEqual(['mods/required.jar'])
    expect(selection.excluded).toEqual([
      { path: 'mods/optional.jar', reason: 'optional' },
      { path: 'mods/server-only.jar', reason: 'server-only' }
    ])
  })

  it('includes optional files on request while keeping server-only files out', () => {
    const selection = selectClientFiles(mixedIndex(), { includeOptional: true })
    expect(selection.install.map((file) => file.path)).toEqual([
      'mods/required.jar',
      'mods/optional.jar'
    ])
    expect(selection.excluded).toEqual([{ path: 'mods/server-only.jar', reason: 'server-only' }])
  })

  it('installs only one copy when the same mod file is listed under different names', () => {
    const index = parseMrpackIndex(
      baseIndex({
        files: [fileEntry({ path: 'mods/sodium.jar' }), fileEntry({ path: 'mods/[钠] sodium.jar' })]
      })
    )
    expect(selectClientFiles(index).install.map((file) => file.path)).toEqual(['mods/sodium.jar'])
  })
})

describe('readMrpackIndex', () => {
  it('reads and parses modrinth.index.json from a real archive', async () => {
    await writeArchive({
      'modrinth.index.json': strToU8(JSON.stringify(baseIndex({ files: [fileEntry()] }))),
      'overrides/config/a.txt': strToU8('a')
    })
    const parsed = await readMrpackIndex(archivePath)
    expect(parsed.name).toBe('XAUAT Test Pack')
    expect(parsed.files).toHaveLength(1)
  })

  it('rejects archives without an index entry', async () => {
    await writeArchive({ 'readme.txt': strToU8('hello') })
    const error = await captureAsyncBusinessError(readMrpackIndex(archivePath))
    expect(error.code).toBe('PACK_INVALID')
  })

  it('rejects an empty archive', async () => {
    await writeArchive({})
    const error = await captureAsyncBusinessError(readMrpackIndex(archivePath))
    expect(error.code).toBe('PACK_INVALID')
  })

  it('rejects malformed JSON', async () => {
    await writeArchive({ 'modrinth.index.json': strToU8('{not json') })
    const error = await captureAsyncBusinessError(readMrpackIndex(archivePath))
    expect(error.code).toBe('PACK_INVALID')
  })

  it('rejects oversized index entries before parsing', async () => {
    await writeArchive({
      'modrinth.index.json': new Uint8Array(16 * 1024 * 1024 + 1),
      'overrides/a.txt': strToU8('a')
    })
    const error = await captureAsyncBusinessError(readMrpackIndex(archivePath))
    expect(error.code).toBe('PACK_LIMIT_EXCEEDED')
  })

  it('rejects files that are not zip archives', async () => {
    await writeFile(archivePath, 'not a zip archive', 'utf8')
    const error = await captureAsyncBusinessError(readMrpackIndex(archivePath))
    expect(error.code).toBe('PACK_INVALID')
  })
})

describe('inspectOverrides', () => {
  it('collects override and client-override entries and skips other files and directories', async () => {
    await writeArchive({
      'modrinth.index.json': strToU8(JSON.stringify(baseIndex())),
      'overrides/config/a.txt': strToU8('aaa'),
      'overrides/config/b.txt': strToU8('bb'),
      'client-overrides/config/a.txt': strToU8('cccc'),
      'client-overrides/empty/': new Uint8Array(0),
      'readme.txt': strToU8('ignored'),
      'other/file.txt': strToU8('ignored')
    })
    const inspection = await inspectOverrides(archivePath)
    expect(inspection.entries).toEqual([
      { path: 'config/a.txt', size: 3, layer: 'overrides' },
      { path: 'config/b.txt', size: 2, layer: 'overrides' },
      { path: 'config/a.txt', size: 4, layer: 'client-overrides' }
    ])
    expect(inspection.totalBytes).toBe(9)
  })

  it('rejects symlink entries inside override layers', async () => {
    for (const prefix of ['overrides', 'client-overrides']) {
      await writeArchive({
        [`${prefix}/evil-link`]: [strToU8('/etc/passwd'), { os: 3, attrs: 0o120777 << 16 }]
      })
      const error = await captureAsyncBusinessError(inspectOverrides(archivePath))
      expect(error.code).toBe('PACK_PATH_UNSAFE')
    }
  })

  it('ignores symlinks outside override layers', async () => {
    await writeArchive({
      'doc/evil-link': [strToU8('/etc/passwd'), { os: 3, attrs: 0o120777 << 16 }]
    })
    const inspection = await inspectOverrides(archivePath)
    expect(inspection.entries).toEqual([])
  })

  it('rejects duplicate paths within one layer, case-insensitively', async () => {
    await writeArchive({
      'overrides/Config/A.txt': strToU8('one'),
      'overrides/config/a.txt': strToU8('two')
    })
    const error = await captureAsyncBusinessError(inspectOverrides(archivePath))
    expect(error.code).toBe('PACK_PATH_UNSAFE')

    await writeArchive({
      'client-overrides/Config/A.txt': strToU8('one'),
      'client-overrides/config/a.txt': strToU8('two')
    })
    const clientError = await captureAsyncBusinessError(inspectOverrides(archivePath))
    expect(clientError.code).toBe('PACK_PATH_UNSAFE')
  })

  it('allows the same path in both layers so client-overrides can win', async () => {
    await writeArchive({
      'overrides/config/shared.txt': strToU8('server'),
      'client-overrides/config/shared.txt': strToU8('client')
    })
    const inspection = await inspectOverrides(archivePath)
    expect(inspection.entries).toEqual([
      { path: 'config/shared.txt', size: 6, layer: 'overrides' },
      { path: 'config/shared.txt', size: 6, layer: 'client-overrides' }
    ])
  })

  it('rejects case-variant paths that collide across layers', async () => {
    await writeArchive({
      'overrides/Config/A.txt': strToU8('one'),
      'client-overrides/config/a.txt': strToU8('two')
    })
    const error = await captureAsyncBusinessError(inspectOverrides(archivePath))
    expect(error.code).toBe('PACK_PATH_UNSAFE')
    expect(error.context).toMatchObject({ path: 'config/a.txt', first: 'Config/A.txt' })
  })

  it('rejects traversal entries as unsafe archives', async () => {
    // yauzl refuses to expose entry names containing "..", so the archive is
    // rejected before normalizePackPath runs; the zip error is mapped to a safe code.
    await writeArchive({ 'overrides/../evil.txt': strToU8('x') })
    const error = await captureAsyncBusinessError(inspectOverrides(archivePath))
    expect(error.code).toBe('PACK_PATH_UNSAFE')
  })

  it('rejects absolute and reserved paths inside overrides', async () => {
    const unsafeEntries = [
      'overrides//etc/passwd',
      'overrides/CON.txt',
      'client-overrides/C:\\Windows\\evil.dll',
      'overrides/saves/world/level.dat',
      'overrides/servers.dat',
      'client-overrides/screenshots/shot.png'
    ]
    for (const entry of unsafeEntries) {
      await writeArchive({ [entry]: strToU8('x') })
      const error = await captureAsyncBusinessError(inspectOverrides(archivePath))
      expect(error.code).toBe('PACK_PATH_UNSAFE')
    }
  })

  it('enforces the override entry limit', async () => {
    const entries: Zippable = {}
    for (let index = 0; index < 20_001; index += 1) {
      entries[`overrides/p/${index}.txt`] = new Uint8Array(0)
    }
    await writeArchive(entries)
    const error = await captureAsyncBusinessError(inspectOverrides(archivePath))
    expect(error.code).toBe('PACK_LIMIT_EXCEEDED')
  })
})

describe('findPathConflicts', () => {
  it('reports override paths that collide with index files case-insensitively', () => {
    const index = parseMrpackIndex(
      baseIndex({
        files: [fileEntry({ path: 'config/shared.txt' }), fileEntry({ path: 'mods/a.jar' })]
      })
    )
    const inspection: OverrideInspection = {
      entries: [
        { path: 'config/SHARED.txt', size: 1, layer: 'client-overrides' },
        { path: 'config/unique.txt', size: 1, layer: 'overrides' }
      ],
      totalBytes: 2
    }
    expect(findPathConflicts(index, inspection)).toEqual(['config/SHARED.txt'])
    expect(findPathConflicts(index, { entries: [], totalBytes: 0 })).toEqual([])
  })
})

describe('verifyModIds', () => {
  it('reads fabric.mod.json metadata and returns id to path mappings', async () => {
    const alphaPath = join(tempDir, 'alpha.jar')
    const betaPath = join(tempDir, 'beta.jar')
    const noMetadataPath = join(tempDir, 'plain.jar')
    const nestedMetadataPath = join(tempDir, 'nested.jar')
    await writeFile(alphaPath, jarWithMetadata({ id: 'alpha', version: '1.0.0' }))
    await writeFile(betaPath, jarWithMetadata({ id: 'beta' }))
    await writeFile(
      noMetadataPath,
      Buffer.from(zipSync({ 'META-INF/MANIFEST.MF': strToU8('Manifest-Version: 1.0') }))
    )
    await writeFile(
      nestedMetadataPath,
      Buffer.from(zipSync({ 'sub/fabric.mod.json': strToU8(JSON.stringify({ id: 'nested' })) }))
    )

    const ids = await verifyModIds(
      [alphaPath, betaPath, noMetadataPath, nestedMetadataPath].map((absolutePath) => ({
        path: absolutePath.slice(tempDir.length + 1),
        absolutePath
      }))
    )
    expect([...ids.keys()].sort()).toEqual(['alpha', 'beta'])
    expect(ids.get('alpha')).toBe('alpha.jar')
    expect(await verifyModIds([])).toEqual(new Map())
  })

  it('reads quilt.mod.json metadata alongside Fabric metadata', async () => {
    const quiltPath = join(tempDir, 'quilt.jar')
    const fabricPath = join(tempDir, 'fabric.jar')
    await writeFile(
      quiltPath,
      jarWithQuiltMetadata({
        schema_version: 1,
        quilt_loader: { id: 'quilt-mod', version: '1.0.0' }
      })
    )
    await writeFile(fabricPath, jarWithMetadata({ id: 'fabric-mod' }))

    const ids = await verifyModIds([
      { path: 'quilt.jar', absolutePath: quiltPath },
      { path: 'fabric.jar', absolutePath: fabricPath }
    ])
    expect([...ids.keys()].sort()).toEqual(['fabric-mod', 'quilt-mod'])
  })

  it('rejects duplicate Fabric mod IDs', async () => {
    const firstPath = join(tempDir, 'first.jar')
    const secondPath = join(tempDir, 'second.jar')
    await writeFile(firstPath, jarWithMetadata({ id: 'duplicated' }))
    await writeFile(secondPath, jarWithMetadata({ id: 'duplicated' }))
    const error = await captureAsyncBusinessError(
      verifyModIds([
        { path: 'first.jar', absolutePath: firstPath },
        { path: 'second.jar', absolutePath: secondPath }
      ])
    )
    expect(error.code).toBe('PACK_DUPLICATE_MOD')
    expect(error.context).toMatchObject({
      modId: 'duplicated',
      first: 'first.jar',
      second: 'second.jar'
    })
  })

  it('rejects duplicate IDs across Fabric and Quilt metadata', async () => {
    const fabricPath = join(tempDir, 'fabric.jar')
    const quiltPath = join(tempDir, 'quilt.jar')
    await writeFile(fabricPath, jarWithMetadata({ id: 'duplicated' }))
    await writeFile(
      quiltPath,
      jarWithQuiltMetadata({ quilt_loader: { id: 'duplicated', version: '1.0.0' } })
    )
    const error = await captureAsyncBusinessError(
      verifyModIds([
        { path: 'fabric.jar', absolutePath: fabricPath },
        { path: 'quilt.jar', absolutePath: quiltPath }
      ])
    )
    expect(error.code).toBe('PACK_DUPLICATE_MOD')
    expect(error.context).toMatchObject({ modId: 'duplicated', first: 'fabric.jar' })
  })

  it('rejects unreadable jars and malformed loader metadata', async () => {
    const plainPath = join(tempDir, 'plain.jar')
    await writeFile(plainPath, 'plain text, not a zip', 'utf8')
    const unreadable = await captureAsyncBusinessError(
      verifyModIds([{ path: 'plain.jar', absolutePath: plainPath }])
    )
    expect(unreadable.code).toBe('PACK_INVALID')

    const malformedPath = join(tempDir, 'malformed.jar')
    await writeFile(
      malformedPath,
      Buffer.from(zipSync({ 'fabric.mod.json': strToU8('{not json') }))
    )
    const malformed = await captureAsyncBusinessError(
      verifyModIds([{ path: 'malformed.jar', absolutePath: malformedPath }])
    )
    expect(malformed.code).toBe('PACK_INVALID')

    const malformedQuiltPath = join(tempDir, 'malformed-quilt.jar')
    await writeFile(
      malformedQuiltPath,
      Buffer.from(zipSync({ 'quilt.mod.json': strToU8('{not json') }))
    )
    const malformedQuilt = await captureAsyncBusinessError(
      verifyModIds([{ path: 'malformed-quilt.jar', absolutePath: malformedQuiltPath }])
    )
    expect(malformedQuilt.code).toBe('PACK_INVALID')

    const noIdPath = join(tempDir, 'no-id.jar')
    await writeFile(noIdPath, jarWithMetadata({ name: 'missing id' }))
    const noId = await captureAsyncBusinessError(
      verifyModIds([{ path: 'no-id.jar', absolutePath: noIdPath }])
    )
    expect(noId.code).toBe('PACK_INVALID')
    expect(noId.context).toMatchObject({ metadata: 'fabric.mod.json' })
  })

  it('reads modern Forge and NeoForge TOML metadata', async () => {
    const forgePath = join(tempDir, 'forge.jar')
    const neoPath = join(tempDir, 'neo.jar')
    await writeFile(
      forgePath,
      Buffer.from(
        zipSync({
          'META-INF/mods.toml': strToU8(
            'modLoader="javafml"\n[[mods]]\nmodId="forge_mod"\nversion="1.0"\n'
          )
        })
      )
    )
    await writeFile(
      neoPath,
      Buffer.from(
        zipSync({
          'META-INF/neoforge.mods.toml': strToU8(
            '# comment\n[[mods]]\nmodId = \'neo_mod\'\n[[mods]]\nmodId="neo_extra"\n'
          )
        })
      )
    )
    const ids = await verifyModIds([
      { path: 'forge.jar', absolutePath: forgePath },
      { path: 'neo.jar', absolutePath: neoPath }
    ])
    expect([...ids.keys()].sort()).toEqual(['forge_mod', 'neo_extra', 'neo_mod'])
    expect(ids.get('forge_mod')).toBe('forge.jar')
    expect(ids.get('neo_mod')).toBe('neo.jar')
  })

  it('ignores TOML dependency sections and quoted comment markers', async () => {
    const alphaPath = join(tempDir, 'alpha.jar')
    const betaPath = join(tempDir, 'beta.jar')
    await writeFile(
      alphaPath,
      Buffer.from(
        zipSync({
          'META-INF/mods.toml': strToU8(
            [
              'modLoader="javafml"',
              '# alpha package',
              '[[mods]]',
              'modId="alpha" # trailing comment',
              'version="1.0#build"',
              'description="hash # stays inside the string"',
              '',
              '[[dependencies.alpha]]',
              'modId="forge"',
              'versionRange="[47,)"',
              '',
              '[[dependencies.minecraft]]',
              'modId="minecraft"',
              ''
            ].join('\n')
          )
        })
      )
    )
    await writeFile(
      betaPath,
      Buffer.from(
        zipSync({
          'META-INF/neoforge.mods.toml': strToU8(
            [
              '[[mods]]',
              "modId = 'beta'",
              '[[dependencies.beta]]',
              'modId="alpha"',
              'type="required"',
              ''
            ].join('\n')
          )
        })
      )
    )

    const ids = await verifyModIds([
      { path: 'alpha.jar', absolutePath: alphaPath },
      { path: 'beta.jar', absolutePath: betaPath }
    ])
    expect([...ids.keys()].sort()).toEqual(['alpha', 'beta'])
    expect(ids.get('alpha')).toBe('alpha.jar')
    expect(ids.get('beta')).toBe('beta.jar')
  })

  it('ignores TOML section text inside multi-line strings', async () => {
    const path = join(tempDir, 'multiline-toml.jar')
    await writeFile(
      path,
      Buffer.from(
        zipSync({
          'META-INF/mods.toml': strToU8(
            [
              'modLoader="javafml"',
              '[[mods]]',
              "description = '''",
              '[Features]',
              'modId="fake_literal"',
              "'''",
              'modId="real_literal"',
              '[[mods]]',
              'description = """',
              '[Features]',
              'modId="fake_basic"',
              '"""',
              "modId='real_basic'",
              ''
            ].join('\n')
          )
        })
      )
    )
    const ids = await verifyModIds([{ path: 'multiline-toml.jar', absolutePath: path }])
    expect([...ids.keys()].sort()).toEqual(['real_basic', 'real_literal'])
  })

  it('reads legacy mcmod.info arrays and modList objects', async () => {
    const legacyPath = join(tempDir, 'legacy.jar')
    const listPath = join(tempDir, 'list.jar')
    await writeFile(
      legacyPath,
      Buffer.from(
        zipSync({
          'mcmod.info': strToU8(JSON.stringify([{ modid: 'legacy_one' }, { modid: 'legacy_two' }]))
        })
      )
    )
    await writeFile(
      listPath,
      Buffer.from(
        zipSync({
          'mcmod.info': strToU8(JSON.stringify({ modList: [{ modid: 'list_mod' }] }))
        })
      )
    )
    const ids = await verifyModIds([
      { path: 'legacy.jar', absolutePath: legacyPath },
      { path: 'list.jar', absolutePath: listPath }
    ])
    expect([...ids.keys()].sort()).toEqual(['legacy_one', 'legacy_two', 'list_mod'])
  })

  it('detects LiteLoader names and rejects duplicate IDs across loaders', async () => {
    const litemodPath = join(tempDir, 'example.litemod')
    const fabricPath = join(tempDir, 'fabric.jar')
    await writeFile(
      litemodPath,
      Buffer.from(zipSync({ 'litemod.json': strToU8(JSON.stringify({ name: 'shared' })) }))
    )
    await writeFile(fabricPath, jarWithMetadata({ id: 'shared' }))
    const error = await captureAsyncBusinessError(
      verifyModIds([
        { path: 'example.litemod', absolutePath: litemodPath },
        { path: 'fabric.jar', absolutePath: fabricPath }
      ])
    )
    expect(error.code).toBe('PACK_DUPLICATE_MOD')
    expect(error.context).toMatchObject({ modId: 'shared', first: 'example.litemod' })
  })

  it('rejects known metadata files without a mod ID', async () => {
    const cases: Array<[string, Zippable]> = [
      ['empty-modstoml.jar', { 'META-INF/mods.toml': strToU8('modLoader="javafml"\n') }],
      ['empty-mcmod.jar', { 'mcmod.info': strToU8(JSON.stringify([{ name: 'no id' }])) }],
      ['empty-litemod.json', { 'litemod.json': strToU8(JSON.stringify({ version: '1' })) }]
    ]
    for (const [file, entries] of cases) {
      const path = join(tempDir, file)
      await writeFile(path, Buffer.from(zipSync(entries)))
      const error = await captureAsyncBusinessError(
        verifyModIds([{ path: file, absolutePath: path }])
      )
      expect(error.code).toBe('PACK_INVALID')
    }
  })
})

describe('MRPACK_DEFAULT_LIMITS', () => {
  it('matches the shared zip extraction limits', () => {
    expect(MRPACK_DEFAULT_LIMITS).toEqual({
      maxEntries: 20_000,
      maxFileBytes: 512 * 1024 * 1024,
      maxTotalBytes: 4 * 1024 * 1024 * 1024
    })
  })
})
