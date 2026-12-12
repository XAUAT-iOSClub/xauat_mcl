import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { createConnection, type Socket } from 'node:net'
import { dirname, join } from 'node:path'
import type { ServerEntry, ServerInput, ServerPingResult } from '../../shared/dto-capabilities'
import { businessError } from '../../shared/errors'
import { hasControlChars } from '../../shared/paths'
import { isEnoent } from '../fs/content'
import {
  getString,
  readNbt,
  writeNbt,
  type NbtCompound,
  type NbtList,
  type NbtRoot,
  type NbtValue
} from './nbt'

const MAX_NAME_LENGTH = 64
const MAX_ADDRESS_LENGTH = 255
const DEFAULT_PORT = 25565
const MAX_PING_RESPONSE_BYTES = 1024 * 1024
const MAX_MOTD_LENGTH = 512
const MAX_SAMPLE_NAMES = 12

export interface ServerPingOptions {
  timeoutMs?: number
  port?: number
  /** Renderer row index echoed back by the DTO; the probe itself is index-free. */
  index?: number
  signal?: AbortSignal
}

export interface ServerPingDetail extends ServerPingResult {
  protocolVersion?: number
  motd?: string
  playerSample?: string[]
  hasFavicon: boolean
}

interface ServersDocument {
  root?: NbtRoot
  entries: NbtCompound[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidInput(field: string): never {
  throw businessError('INVALID_INPUT', { context: { field } })
}

function validateServerInput(input: ServerInput): ServerInput {
  if (!input || typeof input !== 'object') invalidInput('server')
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (name.length === 0 || name.length > MAX_NAME_LENGTH || hasControlChars(name)) {
    invalidInput('name')
  }
  const ip = typeof input.ip === 'string' ? input.ip.trim() : ''
  // Spaces would change how the address is parsed by the game and the probe.

  if (ip.length === 0 || ip.length > MAX_ADDRESS_LENGTH || hasControlChars(ip) || /\s/.test(ip)) {
    invalidInput('ip')
  }
  return { name, ip }
}

function assertServerIndex(index: number, length: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= length) invalidInput('index')
}

function stringTag(value: string): NbtValue {
  return { type: 'string', value }
}

async function readServersDocument(minecraftDir: string): Promise<ServersDocument> {
  const filePath = join(minecraftDir, 'servers.dat')
  let buffer: Buffer
  try {
    buffer = await readFile(filePath)
  } catch (error) {
    if (isEnoent(error)) return { entries: [] }
    throw businessError('INSTANCE_INVALID', {
      message: '无法读取服务器列表文件。',
      context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
    })
  }
  if (buffer.length === 0) return { entries: [] }
  let root: NbtRoot
  try {
    root = readNbt(buffer)
  } catch {
    // Corrupted servers.dat is treated as an empty list so the rest of the
    // instance content UI stays usable; writes then rebuild the file.
    return { entries: [] }
  }
  if (root.value.type !== 'compound') return { entries: [] }
  const servers = root.value.value.servers
  if (!servers || servers.type !== 'list') return { entries: [] }
  if (servers.elementType !== 10 && !(servers.elementType === 0 && servers.value.length === 0)) {
    return { entries: [] }
  }
  const entries: NbtCompound[] = []
  for (const item of servers.value) {
    if (item.type !== 'compound') return { entries: [] }
    entries.push(item)
  }
  return { root, entries }
}

function toServerEntries(entries: readonly NbtCompound[]): ServerEntry[] {
  return entries.map((entry, index) => {
    const name = getString(entry, 'name') ?? `服务器 ${index + 1}`
    const ip = getString(entry, 'ip') ?? ''
    const icon = getString(entry, 'icon')
    return {
      index,
      name,
      ip,
      ...(icon && icon.length > 0
        ? {
            iconDataUrl: icon.startsWith('data:') ? icon : `data:image/png;base64,${icon}`
          }
        : {})
    }
  })
}

async function writeServersDatAtomic(filePath: string, buffer: Buffer): Promise<void> {
  const directory = dirname(filePath)
  await mkdir(directory, { recursive: true })
  const temporary = join(directory, `.servers.${process.pid}.${randomUUID()}.tmp`)
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(temporary, 'wx', 0o600)
    await handle.writeFile(buffer)
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temporary, filePath)
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined)
    await rm(temporary, { force: true }).catch(() => undefined)
    throw businessError('IO_ERROR', {
      message: '保存服务器列表失败，请检查磁盘空间和文件权限。',
      context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
    })
  }
}

async function writeServers(
  minecraftDir: string,
  entries: readonly NbtCompound[],
  base?: NbtRoot
): Promise<void> {
  const servers: NbtList = { type: 'list', elementType: 10, value: [...entries] }
  const value = base?.value.type === 'compound' ? { ...base.value.value, servers } : { servers }
  const root: NbtRoot = {
    name: base?.name ?? '',
    value: { type: 'compound', value }
  }
  await writeServersDatAtomic(join(minecraftDir, 'servers.dat'), writeNbt(root))
}

export async function listServers(minecraftDir: string): Promise<ServerEntry[]> {
  const document = await readServersDocument(minecraftDir)
  return toServerEntries(document.entries)
}

export async function addServer(minecraftDir: string, input: ServerInput): Promise<ServerEntry[]> {
  const normalized = validateServerInput(input)
  const document = await readServersDocument(minecraftDir)
  const entry: NbtCompound = {
    type: 'compound',
    value: {
      name: stringTag(normalized.name),
      ip: stringTag(normalized.ip)
    }
  }
  const entries = [...document.entries, entry]
  await writeServers(minecraftDir, entries, document.root)
  return toServerEntries(entries)
}

export async function updateServer(
  minecraftDir: string,
  index: number,
  input: ServerInput
): Promise<ServerEntry[]> {
  const normalized = validateServerInput(input)
  const document = await readServersDocument(minecraftDir)
  assertServerIndex(index, document.entries.length)
  const entries = [...document.entries]
  const existing = entries[index]
  entries[index] = {
    type: 'compound',
    value: {
      ...existing.value,
      name: stringTag(normalized.name),
      ip: stringTag(normalized.ip)
    }
  }
  await writeServers(minecraftDir, entries, document.root)
  return toServerEntries(entries)
}

export async function removeServer(minecraftDir: string, index: number): Promise<ServerEntry[]> {
  const document = await readServersDocument(minecraftDir)
  assertServerIndex(index, document.entries.length)
  const entries = document.entries.filter((_entry, position) => position !== index)
  await writeServers(minecraftDir, entries, document.root)
  return toServerEntries(entries)
}

function isValidHost(host: string): boolean {
  if (host.length === 0 || host.length > MAX_ADDRESS_LENGTH) return false
  if (host.startsWith('.')) return false
  return /^[A-Za-z0-9._-]+$/.test(host)
}

function parsePingAddress(address: string, portOption?: number): { host: string; port: number } {
  if (typeof address !== 'string') invalidInput('address')
  const input = address.trim()
  if (
    input.length === 0 ||
    input.length > MAX_ADDRESS_LENGTH ||
    hasControlChars(input) ||
    /[\s/\\]/.test(input) ||
    input.includes('://') ||
    input.startsWith('[')
  ) {
    invalidInput('address')
  }
  let host = input
  let port = portOption
  const colon = input.lastIndexOf(':')
  if (colon !== -1) {
    if (input.indexOf(':') !== colon) invalidInput('address')
    const portText = input.slice(colon + 1)
    if (!/^\d{1,5}$/.test(portText)) invalidInput('address')
    const parsed = Number(portText)
    if (parsed < 1 || parsed > 65535) invalidInput('address')
    if (port === undefined) port = parsed
    host = input.slice(0, colon)
  }
  if (port === undefined) port = DEFAULT_PORT
  if (!Number.isInteger(port) || port < 1 || port > 65535) invalidInput('port')
  if (!isValidHost(host)) invalidInput('address')
  return { host, port }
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

function buildStatusRequest(host: string, port: number): Buffer {
  const hostBytes = Buffer.from(host, 'utf8')
  const handshake = Buffer.concat([
    Buffer.from([0x00]),
    encodeVarInt(-1),
    encodeVarInt(hostBytes.length),
    hostBytes,
    Buffer.from([(port >>> 8) & 0xff, port & 0xff]),
    encodeVarInt(1)
  ])
  return Buffer.concat([encodeVarInt(handshake.length), handshake, Buffer.from([0x01, 0x00])])
}

interface VarIntRead {
  value: number
  size: number
}

function readVarInt(buffer: Buffer, offset: number): VarIntRead | undefined {
  let result = 0
  let shift = 0
  for (let index = 0; index < 5; index += 1) {
    if (offset + index >= buffer.length) return undefined
    const byte = buffer[offset + index]
    result |= (byte & 0x7f) << shift
    if ((byte & 0x80) === 0) return { value: result >>> 0, size: index + 1 }
    shift += 7
  }
  throw new Error('状态响应中的 VarInt 过长。')
}

type DecodedStatus =
  { kind: 'incomplete' } | { kind: 'error'; reason: string } | { kind: 'ok'; json: string }

function decodeStatusResponse(buffer: Buffer): DecodedStatus {
  const lengthInfo = readVarInt(buffer, 0)
  if (!lengthInfo) return { kind: 'incomplete' }
  const packetLength = lengthInfo.value
  if (packetLength === 0 || packetLength > MAX_PING_RESPONSE_BYTES) {
    return { kind: 'error', reason: '服务器状态响应大小无效。' }
  }
  const total = lengthInfo.size + packetLength
  if (buffer.length < total) return { kind: 'incomplete' }
  const body = buffer.subarray(lengthInfo.size, total)
  const packetId = readVarInt(body, 0)
  if (!packetId || packetId.value !== 0) {
    return { kind: 'error', reason: '服务器状态响应格式无效。' }
  }
  const stringLength = readVarInt(body, packetId.size)
  if (!stringLength || stringLength.value > MAX_PING_RESPONSE_BYTES) {
    return { kind: 'error', reason: '服务器状态响应大小无效。' }
  }
  const start = packetId.size + stringLength.size
  if (body.length < start + stringLength.value) {
    return { kind: 'error', reason: '服务器状态响应不完整。' }
  }
  return {
    kind: 'ok',
    json: body.subarray(start, start + stringLength.value).toString('utf8')
  }
}

function flattenChatText(value: unknown, depth = 0): string {
  if (depth > 8) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value.map((item) => flattenChatText(item, depth + 1)).join('')
  }
  if (!isRecord(value)) return ''
  let text = typeof value.text === 'string' ? value.text : ''
  if (Array.isArray(value.extra)) {
    text += value.extra.map((item) => flattenChatText(item, depth + 1)).join('')
  }
  if (text.length === 0 && typeof value.translate === 'string') text = value.translate
  return text
}

interface OnlinePayload {
  versionName?: string
  protocolVersion?: number
  playersOnline?: number
  playersMax?: number
  playerSample?: string[]
  motd?: string
  hasFavicon: boolean
}

function parseStatusPayload(json: string): OnlinePayload {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    throw new Error('服务器状态响应不是有效 JSON。')
  }
  if (!isRecord(parsed)) throw new Error('服务器状态响应格式无效。')
  const payload: OnlinePayload = { hasFavicon: false }
  if (isRecord(parsed.version)) {
    if (typeof parsed.version.name === 'string' && parsed.version.name.length <= 64) {
      payload.versionName = parsed.version.name
    }
    if (
      typeof parsed.version.protocol === 'number' &&
      Number.isInteger(parsed.version.protocol) &&
      parsed.version.protocol >= 0
    ) {
      payload.protocolVersion = parsed.version.protocol
    }
  }
  if (isRecord(parsed.players)) {
    if (
      typeof parsed.players.online === 'number' &&
      Number.isSafeInteger(parsed.players.online) &&
      parsed.players.online >= 0
    ) {
      payload.playersOnline = parsed.players.online
    }
    if (
      typeof parsed.players.max === 'number' &&
      Number.isSafeInteger(parsed.players.max) &&
      parsed.players.max >= 0
    ) {
      payload.playersMax = parsed.players.max
    }
    if (Array.isArray(parsed.players.sample)) {
      const names = parsed.players.sample
        .filter((item): item is Record<string, unknown> => isRecord(item))
        .map((item) => (typeof item.name === 'string' ? item.name.slice(0, 64) : ''))
        .filter((name) => name.length > 0)
        .slice(0, MAX_SAMPLE_NAMES)
      if (names.length > 0) payload.playerSample = names
    }
  }
  const motd = flattenChatText(parsed.description).replace(/\s+/g, ' ').trim()
  if (motd.length > 0) payload.motd = motd.slice(0, MAX_MOTD_LENGTH)
  payload.hasFavicon =
    typeof parsed.favicon === 'string' && parsed.favicon.startsWith('data:image/png;base64,')
  return payload
}

function networkReason(error: Error): string {
  const code = (error as NodeJS.ErrnoException).code
  switch (code) {
    case 'ECONNREFUSED':
      return '连接被拒绝。'
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return '无法解析服务器地址。'
    case 'ETIMEDOUT':
      return '连接超时。'
    case 'ECONNRESET':
      return '连接被重置。'
    default:
      return error.message.length > 0 ? error.message.slice(0, 120) : '网络错误。'
  }
}

function offlineResult(
  base: { index: number; ip: string },
  message: string,
  cancelled = false
): ServerPingDetail {
  return {
    ...base,
    state: 'offline',
    hasFavicon: false,
    error: cancelled
      ? businessError('TASK_CANCELLED', {
          message: `已取消服务器状态查询：${message}`,
          nextActions: []
        })
      : businessError('IO_ERROR', {
          message: `无法查询服务器状态：${message}`,
          retryable: true,
          nextActions: ['retry']
        })
  }
}

export async function pingServer(
  address: string,
  options: ServerPingOptions = {}
): Promise<ServerPingDetail> {
  const { host, port } = parsePingAddress(address, options.port)
  const timeoutMs = options.timeoutMs ?? 5000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
    invalidInput('timeoutMs')
  }
  const index = options.index ?? 0
  if (!Number.isInteger(index) || index < 0) invalidInput('index')
  // Game servers, including LAN worlds, are user-chosen. The probe is still a
  // single bounded TCP exchange: fixed timeout, 1 MiB response cap, no redirects.
  const base = { index, ip: address.trim() }
  if (options.signal?.aborted) return offlineResult(base, '操作已取消。', true)
  return new Promise<ServerPingDetail>((resolve) => {
    let settled = false
    let received: Buffer = Buffer.alloc(0)
    let sentAt = 0
    let socket: Socket | undefined
    const timer = setTimeout(() => fail('连接超时。'), timeoutMs)
    const onAbort = (): void => fail('操作已取消。', true)
    const cleanup = (): void => {
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      socket?.destroy()
    }
    const fail = (reason: string, cancelled = false): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(offlineResult(base, reason, cancelled))
    }
    const succeed = (payload: OnlinePayload): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve({
        ...base,
        state: 'online',
        ...payload,
        latencyMs: sentAt > 0 ? Math.max(0, Date.now() - sentAt) : 0
      })
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      socket = createConnection({ host, port })
    } catch (error) {
      fail(networkReason(error as Error))
      return
    }
    socket.setNoDelay(true)
    socket.on('connect', () => {
      try {
        sentAt = Date.now()
        socket?.write(buildStatusRequest(host, port))
      } catch {
        fail('无法发送服务器状态查询。')
      }
    })
    socket.on('data', (chunk: Buffer) => {
      if (settled) return
      received = Buffer.concat([received, chunk])
      if (received.length > MAX_PING_RESPONSE_BYTES + 1024) {
        fail('服务器响应超过大小上限。')
        return
      }
      try {
        const decoded = decodeStatusResponse(received)
        if (decoded.kind === 'incomplete') return
        if (decoded.kind === 'error') {
          fail(decoded.reason)
          return
        }
        succeed(parseStatusPayload(decoded.json))
      } catch (error) {
        fail(networkReason(error as Error))
      }
    })
    socket.on('error', (error) => fail(networkReason(error)))
    socket.on('close', () => {
      if (!settled) fail('连接已关闭。')
    })
  })
}
