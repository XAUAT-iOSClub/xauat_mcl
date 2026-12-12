import { createServer, type Server, type Socket } from 'node:net'
import {
  appendFile,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  backupWorld,
  exportScreenshots,
  listScreenshots,
  listWorldBackups,
  listWorlds,
  parseWorldBackupManifest,
  restoreWorld,
  WORLD_BACKUP_FORMAT
} from '../src/core/instances/content'
import {
  DEFAULT_NBT_LIMITS,
  getString,
  readNbt,
  writeNbt,
  type NbtCompound,
  type NbtList,
  type NbtRoot,
  type NbtValue
} from '../src/core/instances/nbt'
import {
  addServer,
  listServers,
  pingServer,
  removeServer,
  updateServer
} from '../src/core/instances/servers'
import { manifestPathForArchive } from '../src/core/instances/backup'
import type { BusinessError } from '../src/shared/errors'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-instance-content-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writeAt(
  base: string,
  relativePath: string,
  content: string | Buffer
): Promise<string> {
  const filePath = join(base, ...relativePath.split('/'))
  await mkdir(join(base, ...relativePath.split('/').slice(0, -1)), { recursive: true })
  await writeFile(filePath, content)
  return filePath
}

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

function captureBusinessError(action: () => unknown): BusinessError {
  try {
    action()
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError to be thrown')
}

function stringTag(value: string): NbtValue {
  return { type: 'string', value }
}

function longTag(value: bigint): NbtValue {
  return { type: 'long', value }
}

function intTag(value: number): NbtValue {
  return { type: 'int', value }
}

function compoundTag(value: Record<string, NbtValue>): NbtCompound {
  return { type: 'compound', value }
}

const WORLD_NAME = '世界 A'
const LEVEL_PLAYED = Date.UTC(2025, 0, 2, 3, 4, 5)

async function writeLevelDat(worldDir: string, data: Record<string, NbtValue> = {}): Promise<void> {
  await mkdir(worldDir, { recursive: true })
  const rootTag: NbtRoot = {
    name: '',
    value: compoundTag({
      Data: compoundTag({
        LevelName: stringTag(WORLD_NAME),
        LastPlayed: longTag(BigInt(LEVEL_PLAYED)),
        GameType: intTag(1),
        Version: compoundTag({ Name: stringTag('1.20.1'), Id: intTag(0) }),
        ...data
      })
    })
  }
  await writeFile(join(worldDir, 'level.dat'), gzipSync(writeNbt(rootTag)))
}

async function touchTree(directory: string, date: Date): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const target = join(directory, entry.name)
    if (entry.isDirectory()) await touchTree(target, date)
    await utimes(target, date, date)
  }
  await utimes(directory, date, date)
}

function pngHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0)
  buffer.writeUInt32BE(13, 8)
  buffer.write('IHDR', 12, 'latin1')
  buffer.writeUInt32BE(width, 16)
  buffer.writeUInt32BE(height, 20)
  return buffer
}

function encodeVarInt(value: number): Buffer {
  let remaining = value >>> 0
  const bytes: number[] = []
  do {
    let byte = remaining & 0x7f
    remaining >>>= 7
    if (remaining !== 0) byte |= 0x80
    bytes.push(byte)
  } while (remaining !== 0)
  return Buffer.from(bytes)
}

function statusResponse(json: string): Buffer {
  const payload = Buffer.from(json, 'utf8')
  const body = Buffer.concat([encodeVarInt(0), encodeVarInt(payload.length), payload])
  return Buffer.concat([encodeVarInt(body.length), body])
}

interface TestPingServer {
  port: number
  close: () => Promise<void>
}

async function startPingServer(response: Buffer | undefined): Promise<TestPingServer> {
  const sockets = new Set<Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    if (response) {
      socket.once('data', () => {
        socket.end(response)
      })
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('test server has no port')
  return {
    port: address.port,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

describe('NBT codec', () => {
  it('round-trips every supported tag including bigint longs and modified UTF-8', () => {
    const rootTag: NbtRoot = {
      name: 'root',
      value: compoundTag({
        byte: { type: 'byte', value: -12 },
        short: { type: 'short', value: -32000 },
        int: { type: 'int', value: 2_000_000_000 },
        long: { type: 'long', value: 9007199254740993n },
        float: { type: 'float', value: 1.25 },
        double: { type: 'double', value: 3.5 },
        byteArray: { type: 'byteArray', value: [-128, -1, 0, 127] },
        string: stringTag('hello\u0000世界🌍'),
        list: {
          type: 'list',
          elementType: 10,
          value: [compoundTag({ x: intTag(1) }), compoundTag({ y: intTag(2) })]
        },
        emptyList: { type: 'list', elementType: 0, value: [] },
        nested: compoundTag({ child: stringTag('value') }),
        intArray: { type: 'intArray', value: [-2147483648, 2147483647] },
        longArray: { type: 'longArray', value: [1n, -2n] }
      })
    }
    const parsed = readNbt(writeNbt(rootTag))
    expect(parsed).toEqual(rootTag)
  })

  it('rejects trailing data, truncation, byte budgets, array lengths and depth', () => {
    const simple: NbtRoot = {
      name: '',
      value: compoundTag({ value: intTag(1) })
    }
    const buffer = writeNbt(simple)
    expect(() => readNbt(Buffer.concat([buffer, Buffer.from([0])]))).toThrow()
    expect(() => readNbt(buffer.subarray(0, buffer.length - 2))).toThrow()
    expect(() => readNbt(buffer, { maxBytes: 4 })).toThrow()

    const oversizedArray = Buffer.from([7, 0, 0, 0x7f, 0xff, 0xff, 0xff])
    const arrayError = captureBusinessError(() => readNbt(oversizedArray))
    expect(arrayError.code).toBe('INSTANCE_INVALID')

    let nested: NbtValue = stringTag('leaf')
    for (let index = 0; index < 10; index += 1) {
      nested = compoundTag({ child: nested })
    }
    const deepBuffer = writeNbt({ name: '', value: nested }, { maxDepth: 20 })
    const depthError = captureBusinessError(() => readNbt(deepBuffer, { maxDepth: 4 }))
    expect(depthError.code).toBe('INSTANCE_INVALID')
    expect(DEFAULT_NBT_LIMITS.maxDepth).toBe(64)
  })
})

describe('servers.dat', () => {
  function serversRoot(entries: NbtCompound[]): NbtRoot {
    return {
      name: '',
      value: compoundTag({
        servers: { type: 'list', elementType: 10, value: entries },
        unknownRoot: stringTag('keep-me')
      })
    }
  }

  function existingServer(): NbtCompound {
    return compoundTag({
      name: stringTag('Existing'),
      ip: stringTag('example.org:25566'),
      icon: stringTag('iVBORw0KGgo='),
      extraFlag: { type: 'byte', value: 1 }
    })
  }

  async function readServers(minecraftDir: string): Promise<NbtRoot> {
    return readNbt(await readFile(join(minecraftDir, 'servers.dat')))
  }

  function serversList(rootTag: NbtRoot): NbtList {
    if (rootTag.value.type !== 'compound') throw new Error('root is not a compound')
    const list = rootTag.value.value.servers
    if (!list || list.type !== 'list') throw new Error('servers list missing')
    return list
  }

  it('returns an empty list for missing, corrupt and trailing-garbage files', async () => {
    const mc = join(root, 'mc')
    await mkdir(mc, { recursive: true })
    await expect(listServers(mc)).resolves.toEqual([])

    await writeFile(join(mc, 'servers.dat'), Buffer.from('not-nbt'))
    await expect(listServers(mc)).resolves.toEqual([])

    const valid = writeNbt(serversRoot([existingServer()]))
    await writeFile(join(mc, 'servers.dat'), Buffer.concat([valid, Buffer.from([0])]))
    await expect(listServers(mc)).resolves.toEqual([])
  })

  it('lists entries and preserves unknown root and entry fields across edits', async () => {
    const mc = join(root, 'mc')
    await mkdir(mc, { recursive: true })
    await writeFile(join(mc, 'servers.dat'), writeNbt(serversRoot([existingServer()])))

    const listed = await listServers(mc)
    expect(listed).toEqual([
      {
        index: 0,
        name: 'Existing',
        ip: 'example.org:25566',
        iconDataUrl: 'data:image/png;base64,iVBORw0KGgo='
      }
    ])

    const updated = await updateServer(mc, 0, { name: 'Renamed', ip: 'mc.example.com' })
    expect(updated).toEqual([
      {
        index: 0,
        name: 'Renamed',
        ip: 'mc.example.com',
        iconDataUrl: 'data:image/png;base64,iVBORw0KGgo='
      }
    ])
    let raw = await readServers(mc)
    expect(rootValue(raw).unknownRoot).toEqual(stringTag('keep-me'))
    let list = serversList(raw)
    expect(list.value).toHaveLength(1)
    let entry = list.value[0] as NbtCompound
    expect(getString(entry, 'icon')).toBe('iVBORw0KGgo=')
    expect(entry.value.extraFlag).toEqual({ type: 'byte', value: 1 })

    const withNew = await addServer(mc, { name: 'New', ip: 'new.example.com:25565' })
    expect(withNew).toHaveLength(2)
    expect(withNew[1]).toMatchObject({ index: 1, name: 'New', ip: 'new.example.com:25565' })
    raw = await readServers(mc)
    expect(rootValue(raw).unknownRoot).toEqual(stringTag('keep-me'))
    list = serversList(raw)
    entry = list.value[0] as NbtCompound
    expect(getString(entry, 'icon')).toBe('iVBORw0KGgo=')

    const afterRemove = await removeServer(mc, 0)
    expect(afterRemove).toEqual([{ index: 0, name: 'New', ip: 'new.example.com:25565' }])
    raw = await readServers(mc)
    expect(rootValue(raw).unknownRoot).toEqual(stringTag('keep-me'))
    expect(serversList(raw).value).toHaveLength(1)

    await expect(removeServer(mc, 0)).resolves.toEqual([])
    expect(serversList(await readServers(mc)).value).toEqual([])
  })

  it('validates names, addresses and indexes', async () => {
    const mc = join(root, 'mc')
    await mkdir(mc, { recursive: true })
    const emptyName = await captureAsyncBusinessError(
      addServer(mc, { name: '   ', ip: 'example.com' })
    )
    expect(emptyName.code).toBe('INVALID_INPUT')
    const spacedAddress = await captureAsyncBusinessError(
      addServer(mc, { name: 'ok', ip: 'example.com server' })
    )
    expect(spacedAddress.code).toBe('INVALID_INPUT')
    await addServer(mc, { name: 'ok', ip: 'example.com' })
    const badIndex = await captureAsyncBusinessError(
      updateServer(mc, 5, { name: 'other', ip: 'other.example.com' })
    )
    expect(badIndex.code).toBe('INVALID_INPUT')
  })

  it('reports unreadable servers.dat as INSTANCE_INVALID', async () => {
    const mc = join(root, 'mc')
    await mkdir(join(mc, 'servers.dat'), { recursive: true })
    const error = await captureAsyncBusinessError(listServers(mc))
    expect(error.code).toBe('INSTANCE_INVALID')
  })

  function rootValue(rootTag: NbtRoot): Record<string, NbtValue> {
    if (rootTag.value.type !== 'compound') throw new Error('root is not a compound')
    return rootTag.value.value
  }
})

describe('server list ping', () => {
  it('parses a status response into the online result', async () => {
    const payload = {
      version: { name: '1.20.1', protocol: 763 },
      players: {
        online: 3,
        max: 20,
        sample: [{ name: 'Alice' }, { name: 'Bob' }]
      },
      description: { text: 'Hello ', extra: [{ text: 'World' }] },
      favicon: 'data:image/png;base64,AAAA'
    }
    const server = await startPingServer(statusResponse(JSON.stringify(payload)))
    try {
      const address = `127.0.0.1:${server.port}`
      const result = await pingServer(address, { timeoutMs: 2000, index: 7 })
      expect(result).toMatchObject({
        index: 7,
        ip: address,
        state: 'online',
        versionName: '1.20.1',
        protocolVersion: 763,
        playersOnline: 3,
        playersMax: 20,
        playerSample: ['Alice', 'Bob'],
        motd: 'Hello World',
        hasFavicon: true
      })
      expect(result.latencyMs).toBeTypeOf('number')
      expect(result.latencyMs ?? -1).toBeGreaterThanOrEqual(0)
      expect(result.error).toBeUndefined()
    } finally {
      await server.close()
    }
  })

  it('returns offline with a BusinessError when the query times out', async () => {
    const server = await startPingServer(undefined)
    try {
      const result = await pingServer(`127.0.0.1:${server.port}`, { timeoutMs: 200 })
      expect(result.state).toBe('offline')
      expect(result.hasFavicon).toBe(false)
      expect(result.error?.code).toBe('IO_ERROR')
      expect(result.error?.message).toContain('超时')
    } finally {
      await server.close()
    }
  })

  it('rejects malformed or unsupported addresses before connecting', async () => {
    for (const address of [
      'http://example.com',
      'example.com server',
      'a:b:c',
      '[::1]:25565',
      'example.com:0',
      'example.com:70000',
      ''
    ]) {
      const error = await captureAsyncBusinessError(pingServer(address, { timeoutMs: 100 }))
      expect(error.code).toBe('INVALID_INPUT')
    }
    const portError = await captureAsyncBusinessError(pingServer('example.com', { port: 0 }))
    expect(portError.code).toBe('INVALID_INPUT')
  })
})

describe('worlds', () => {
  it('lists readable and broken worlds, sorted by last played time', async () => {
    const mc = join(root, 'mc')
    const saves = join(mc, 'saves')
    const worldA = join(saves, WORLD_NAME)
    await writeLevelDat(worldA)
    await writeAt(worldA, 'region/r.0.0.mca', 'region-data')
    await writeAt(worldA, 'level.dat_old', 'old')
    await touchTree(worldA, new Date('2024-01-01T00:00:00.000Z'))

    const brokenWorld = join(saves, 'Broken World')
    await writeAt(brokenWorld, 'region/r.0.0.mca', 'broken-region')
    await touchTree(brokenWorld, new Date('2024-01-01T00:00:00.000Z'))

    await symlink(worldA, join(saves, 'Linked World'))

    const worlds = await listWorlds(mc)
    expect(worlds.map((world) => world.id)).toEqual([WORLD_NAME, 'Broken World'])
    expect(worlds[0]).toMatchObject({
      id: WORLD_NAME,
      name: WORLD_NAME,
      gameVersion: '1.20.1',
      gameType: 'creative',
      readable: true,
      lastModifiedAt: new Date(LEVEL_PLAYED).toISOString()
    })
    expect(worlds[0].corrupted).toBeUndefined()
    expect(worlds[0].sizeBytes).toBeGreaterThan(Buffer.byteLength('region-data'))
    expect(worlds[1]).toMatchObject({
      id: 'Broken World',
      name: 'Broken World',
      readable: false
    })
    expect(worlds[1].corrupted).toBe(true)
    expect(worlds[1].sizeBytes).toBeGreaterThan(0)
  })

  it('returns an empty list when saves is missing', async () => {
    await expect(listWorlds(join(root, 'empty-mc'))).resolves.toEqual([])
  })

  it('marks a level.dat without Data as unreadable', async () => {
    const mc = join(root, 'mc')
    const worldDir = join(mc, 'saves', 'No Data')
    await mkdir(worldDir, { recursive: true })
    await writeFile(
      join(worldDir, 'level.dat'),
      gzipSync(writeNbt({ name: '', value: compoundTag({}) }))
    )
    const worlds = await listWorlds(mc)
    expect(worlds).toHaveLength(1)
    expect(worlds[0]).toMatchObject({
      id: 'No Data',
      name: 'No Data',
      readable: false,
      corrupted: true
    })
  })
})

describe('world backups', () => {
  async function createWorld(mc: string): Promise<string> {
    const worldDir = join(mc, 'saves', WORLD_NAME)
    await writeLevelDat(worldDir)
    await writeAt(worldDir, 'region/r.0.0.mca', 'region-data')
    await writeAt(worldDir, 'playerdata/player.dat', 'player-data')
    await writeAt(worldDir, 'data/odd name.txt', 'odd-name')
    return worldDir
  }

  it('creates, lists and restores a world backup without overwriting', async () => {
    const mc = join(root, 'mc')
    const worldDir = await createWorld(mc)
    const backupRoot = join(root, 'world-backups')
    await mkdir(backupRoot, { recursive: true })

    const result = await backupWorld(mc, WORLD_NAME, backupRoot, {
      now: () => new Date('2026-03-04T05:06:07.000Z')
    })
    expect(result.fileName).toMatch(/^世界 A-\d{8}-\d{6}-[0-9a-f]{8}\.tar\.gz$/)
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(result.sizeBytes).toBeGreaterThan(0)

    const manifestPath = manifestPathForArchive(join(backupRoot, result.fileName))
    const manifest = parseWorldBackupManifest(JSON.parse(await readFile(manifestPath, 'utf8')))
    expect(manifest).toMatchObject({
      format: WORLD_BACKUP_FORMAT,
      schemaVersion: 1,
      folderName: WORLD_NAME,
      name: WORLD_NAME,
      gameVersion: '1.20.1',
      createdAt: '2026-03-04T05:06:07.000Z',
      archiveBytes: result.sizeBytes,
      archiveSha256: result.sha256
    })
    const paths = manifest.entries.map((entry) => entry.path)
    expect(paths).toEqual(
      expect.arrayContaining([
        'level.dat',
        'region/r.0.0.mca',
        'playerdata/player.dat',
        'data/odd name.txt'
      ])
    )
    expect(paths.some((path) => path.startsWith(`${WORLD_NAME}/`))).toBe(false)

    const listed = await listWorldBackups(backupRoot)
    expect(listed).toEqual([
      {
        fileName: result.fileName,
        sizeBytes: result.sizeBytes,
        createdAt: '2026-03-04T05:06:07.000Z'
      }
    ])
    await expect(listWorldBackups(join(root, 'missing-backups'))).resolves.toEqual([])

    const secondMc = join(root, 'mc-restored')
    await expect(restoreWorld(secondMc, backupRoot, result.fileName)).resolves.toBe(WORLD_NAME)
    expect(await readFile(join(secondMc, 'saves', WORLD_NAME, 'level.dat'))).toEqual(
      await readFile(join(worldDir, 'level.dat'))
    )
    expect(await readFile(join(secondMc, 'saves', WORLD_NAME, 'region', 'r.0.0.mca'), 'utf8')).toBe(
      'region-data'
    )
    expect(
      await readFile(join(secondMc, 'saves', WORLD_NAME, 'data', 'odd name.txt'), 'utf8')
    ).toBe('odd-name')

    const conflict = await captureAsyncBusinessError(
      restoreWorld(secondMc, backupRoot, result.fileName)
    )
    expect(conflict.code).toBe('CONTENT_CONFLICT')
  })

  it('rejects tampered archives and unsafe backup file names', async () => {
    const mc = join(root, 'mc')
    await createWorld(mc)
    const backupRoot = join(root, 'world-backups')
    await mkdir(backupRoot, { recursive: true })
    const result = await backupWorld(mc, WORLD_NAME, backupRoot)
    const archivePath = join(backupRoot, result.fileName)
    const tampered = join(backupRoot, 'tampered.tar.gz')
    await copyFile(archivePath, tampered)
    await copyFile(manifestPathForArchive(archivePath), manifestPathForArchive(tampered))
    await appendFile(tampered, Buffer.from('tampered'))
    const tamperedError = await captureAsyncBusinessError(
      restoreWorld(join(root, 'mc-tampered'), backupRoot, 'tampered.tar.gz')
    )
    expect(tamperedError.code).toBe('INSTANCE_INVALID')

    for (const name of ['../escape.tar.gz', 'nested/world.tar.gz', 'plain.txt']) {
      const error = await captureAsyncBusinessError(
        restoreWorld(join(root, 'mc-unsafe'), backupRoot, name)
      )
      expect(error.code).toBe('INVALID_INPUT')
    }
    const missing = await captureAsyncBusinessError(
      restoreWorld(join(root, 'mc-missing'), backupRoot, 'missing.tar.gz')
    )
    expect(missing.code).toBe('CONTENT_NOT_FOUND')
  })

  it('removes partial output when a world backup is cancelled', async () => {
    const mc = join(root, 'mc')
    await createWorld(mc)
    const backupRoot = join(root, 'world-backups-abort')
    await mkdir(backupRoot, { recursive: true })
    const controller = new AbortController()
    controller.abort()
    const error = await captureAsyncBusinessError(
      backupWorld(mc, WORLD_NAME, backupRoot, { signal: controller.signal })
    )
    expect(error.code).toBe('TASK_CANCELLED')
    expect(await readdir(backupRoot)).toEqual([])
  })

  it('rejects a backup for a missing world folder', async () => {
    const mc = join(root, 'mc')
    await mkdir(mc, { recursive: true })
    const backupRoot = join(root, 'world-backups')
    await mkdir(backupRoot, { recursive: true })
    const error = await captureAsyncBusinessError(backupWorld(mc, 'missing', backupRoot))
    expect(error.code).toBe('CONTENT_NOT_FOUND')
  })
})

describe('screenshots', () => {
  it('lists only safe PNG files and reads bounded IHDR dimensions', async () => {
    const mc = join(root, 'mc')
    const screenshots = join(mc, 'screenshots')
    await mkdir(screenshots, { recursive: true })
    const first = await writeAt(screenshots, 'shot-1.png', pngHeader(1920, 1080))
    await writeAt(screenshots, 'shot-2.png', pngHeader(800, 600))
    await writeAt(screenshots, 'bad.png', 'not-a-png')
    await writeAt(screenshots, 'notes.txt', 'ignore')
    await writeAt(screenshots, '.hidden.png', pngHeader(1, 1))
    await writeAt(screenshots, 'nested/shot.png', pngHeader(10, 10))
    await symlink(first, join(screenshots, 'linked.png'))
    await touchTree(screenshots, new Date('2024-02-03T04:05:06.000Z'))
    await utimes(join(screenshots, 'shot-2.png'), new Date('2025-02-03T04:05:06.000Z'), new Date())

    const listed = await listScreenshots(mc)
    expect(listed.map((entry) => entry.fileName)).toEqual(['shot-2.png', 'bad.png', 'shot-1.png'])
    const shot1 = listed.find((entry) => entry.fileName === 'shot-1.png')
    expect(shot1).toMatchObject({ width: 1920, height: 1080, sizeBytes: 33 })
    const bad = listed.find((entry) => entry.fileName === 'bad.png')
    expect(bad?.width).toBeUndefined()
    expect(listed.some((entry) => entry.fileName === 'linked.png')).toBe(false)
    expect(listed.some((entry) => entry.fileName === '.hidden.png')).toBe(false)
    expect(listed.some((entry) => entry.fileName === 'notes.txt')).toBe(false)
  })

  it('exports screenshots and refuses to overwrite existing files', async () => {
    const mc = join(root, 'mc')
    const screenshots = join(mc, 'screenshots')
    const target = join(root, 'exported')
    await mkdir(screenshots, { recursive: true })
    await mkdir(target, { recursive: true })
    const firstContent = pngHeader(1920, 1080)
    await writeAt(screenshots, 'shot-1.png', firstContent)
    await writeAt(screenshots, 'bad.png', 'not-a-png')

    const first = await exportScreenshots(mc, ['shot-1.png', 'bad.png'], target)
    expect(first).toEqual({
      exported: ['shot-1.png', 'bad.png'],
      skipped: [],
      targetDirectory: target
    })
    expect(await readFile(join(target, 'shot-1.png'))).toEqual(firstContent)

    const second = await exportScreenshots(mc, ['shot-1.png', 'bad.png'], target)
    expect(second).toEqual({
      exported: [],
      skipped: ['shot-1.png', 'bad.png'],
      targetDirectory: target
    })
  })

  it('rejects unsafe names, missing files, missing targets and oversized batches', async () => {
    const mc = join(root, 'mc')
    const screenshots = join(mc, 'screenshots')
    const target = join(root, 'exported')
    await mkdir(screenshots, { recursive: true })
    await mkdir(target, { recursive: true })
    await writeAt(screenshots, 'shot-1.png', pngHeader(10, 10))

    for (const names of [['../shot-1.png'], ['nested/shot.png'], ['shot-1.jpg']]) {
      const error = await captureAsyncBusinessError(exportScreenshots(mc, names, target))
      expect(error.code).toBe('INVALID_INPUT')
    }
    const missing = await captureAsyncBusinessError(exportScreenshots(mc, ['missing.png'], target))
    expect(missing.code).toBe('CONTENT_NOT_FOUND')
    const missingTarget = await captureAsyncBusinessError(
      exportScreenshots(mc, ['shot-1.png'], join(root, 'missing-target'))
    )
    expect(missingTarget.code).toBe('CONTENT_NOT_FOUND')
    await writeFile(join(root, 'target-file'), 'not-a-directory')
    const badTarget = await captureAsyncBusinessError(
      exportScreenshots(mc, ['shot-1.png'], join(root, 'target-file'))
    )
    expect(badTarget.code).toBe('INVALID_INPUT')
    const tooMany = await captureAsyncBusinessError(
      exportScreenshots(
        mc,
        Array.from({ length: 501 }, () => 'shot-1.png'),
        target
      )
    )
    expect(tooMany.code).toBe('INSTANCE_INVALID')
    await expect(lstat(join(target, 'shot-1.png'))).rejects.toThrow()
  })
})
