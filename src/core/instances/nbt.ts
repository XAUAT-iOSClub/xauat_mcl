import { readFile } from 'node:fs/promises'
import { gunzipSync } from 'node:zlib'
import { businessError, type BusinessError } from '../../shared/errors'

export type NbtTagType = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12

export interface NbtByte {
  readonly type: 'byte'
  readonly value: number
}

export interface NbtShort {
  readonly type: 'short'
  readonly value: number
}

export interface NbtInt {
  readonly type: 'int'
  readonly value: number
}

export interface NbtLong {
  readonly type: 'long'
  readonly value: bigint | number
}

export interface NbtFloat {
  readonly type: 'float'
  readonly value: number
}

export interface NbtDouble {
  readonly type: 'double'
  readonly value: number
}

export interface NbtByteArray {
  readonly type: 'byteArray'
  readonly value: number[]
}

export interface NbtString {
  readonly type: 'string'
  readonly value: string
}

export interface NbtList {
  readonly type: 'list'
  readonly elementType: NbtTagType
  readonly value: NbtValue[]
}

export interface NbtCompound {
  readonly type: 'compound'
  readonly value: Record<string, NbtValue>
}

export interface NbtIntArray {
  readonly type: 'intArray'
  readonly value: number[]
}

export interface NbtLongArray {
  readonly type: 'longArray'
  readonly value: Array<bigint | number>
}

export type NbtValue =
  | NbtByte
  | NbtShort
  | NbtInt
  | NbtLong
  | NbtFloat
  | NbtDouble
  | NbtByteArray
  | NbtString
  | NbtList
  | NbtCompound
  | NbtIntArray
  | NbtLongArray

export interface NbtRoot {
  name: string
  value: NbtValue
}

export interface NbtReadOptions {
  /** Decompressed input budget. Larger inputs are rejected before parsing. */
  maxBytes?: number
  maxDepth?: number
  maxStringBytes?: number
  allowTrailing?: boolean
}

export interface NbtWriteOptions {
  maxDepth?: number
  maxStringBytes?: number
}

export const DEFAULT_NBT_LIMITS = {
  maxBytes: 2 * 1024 * 1024,
  maxDepth: 64,
  maxStringBytes: 32 * 1024
} as const

const MAX_COMPRESSED_BYTES = 64 * 1024 * 1024
const TAG_TYPES: Record<NbtValue['type'], NbtTagType> = {
  byte: 1,
  short: 2,
  int: 3,
  long: 4,
  float: 5,
  double: 6,
  byteArray: 7,
  string: 8,
  list: 9,
  compound: 10,
  intArray: 11,
  longArray: 12
}

export function nbtTagTypeOf(value: NbtValue): NbtTagType {
  return TAG_TYPES[value.type]
}

function nbtInvalid(reason: string): BusinessError {
  return businessError('INSTANCE_INVALID', {
    message: 'NBT 数据格式无效或已损坏。',
    context: { reason }
  })
}

function nbtLimit(reason: string): BusinessError {
  return businessError('INSTANCE_INVALID', {
    message: 'NBT 数据超出安全读取上限。',
    context: { reason }
  })
}

class NbtReader {
  private offset = 0

  constructor(
    private readonly buffer: Buffer,
    private readonly maxDepth: number,
    private readonly maxStringBytes: number
  ) {}

  private remaining(): number {
    return this.buffer.length - this.offset
  }

  atEnd(): boolean {
    return this.remaining() === 0
  }

  private ensure(size: number): void {
    if (size < 0 || this.offset + size > this.buffer.length) throw nbtInvalid('truncated')
  }

  private u8(): number {
    this.ensure(1)
    const value = this.buffer[this.offset]
    this.offset += 1
    return value
  }

  private u16(): number {
    this.ensure(2)
    const value = this.buffer.readUInt16BE(this.offset)
    this.offset += 2
    return value
  }

  private i32(): number {
    this.ensure(4)
    const value = this.buffer.readInt32BE(this.offset)
    this.offset += 4
    return value
  }

  private i64(): bigint {
    this.ensure(8)
    const value = this.buffer.readBigInt64BE(this.offset)
    this.offset += 8
    return value
  }

  private readString(): string {
    const length = this.u16()
    if (length > this.maxStringBytes) throw nbtLimit('string-length')
    this.ensure(length)
    const raw = this.buffer.subarray(this.offset, this.offset + length)
    this.offset += length
    return decodeModifiedUtf8(raw)
  }

  readRoot(): NbtRoot {
    const tag = this.u8()
    if (tag === 0 || tag > 12) throw nbtInvalid('root-tag')
    const name = this.readString()
    const value = this.readPayload(tag as NbtTagType, 0)
    return { name, value }
  }

  private readPayload(type: NbtTagType, depth: number): NbtValue {
    if (depth > this.maxDepth) throw nbtLimit('depth')
    switch (type) {
      case 1:
        return { type: 'byte', value: signedByte(this.u8()) }
      case 2: {
        this.ensure(2)
        const value = this.buffer.readInt16BE(this.offset)
        this.offset += 2
        return { type: 'short', value }
      }
      case 3:
        return { type: 'int', value: this.i32() }
      case 4:
        return { type: 'long', value: this.i64() }
      case 5: {
        this.ensure(4)
        const value = this.buffer.readFloatBE(this.offset)
        this.offset += 4
        return { type: 'float', value }
      }
      case 6: {
        this.ensure(8)
        const value = this.buffer.readDoubleBE(this.offset)
        this.offset += 8
        return { type: 'double', value }
      }
      case 7: {
        const length = this.arrayLength(1)
        const value: number[] = []
        for (let index = 0; index < length; index += 1) value.push(signedByte(this.u8()))
        return { type: 'byteArray', value }
      }
      case 8:
        return { type: 'string', value: this.readString() }
      case 9: {
        const elementType = this.u8()
        if (elementType > 12) throw nbtInvalid('list-type')
        const length = this.i32()
        if (length < 0) throw nbtInvalid('list-length')
        if (elementType === 0 && length > 0) throw nbtInvalid('list-type')
        if (length > this.remaining()) throw nbtLimit('list-length')
        const value: NbtValue[] = []
        for (let index = 0; index < length; index += 1) {
          value.push(this.readPayload(elementType as NbtTagType, depth + 1))
        }
        return { type: 'list', elementType: elementType as NbtTagType, value }
      }
      case 10: {
        const value: Record<string, NbtValue> = {}
        for (;;) {
          const entryType = this.u8()
          if (entryType === 0) break
          if (entryType > 12) throw nbtInvalid('tag-type')
          const name = this.readString()
          if (Object.prototype.hasOwnProperty.call(value, name)) {
            throw nbtInvalid('duplicate-name')
          }
          value[name] = this.readPayload(entryType as NbtTagType, depth + 1)
        }
        return { type: 'compound', value }
      }
      case 11: {
        const length = this.arrayLength(4)
        const value: number[] = []
        for (let index = 0; index < length; index += 1) value.push(this.i32())
        return { type: 'intArray', value }
      }
      case 12: {
        const length = this.arrayLength(8)
        const value: bigint[] = []
        for (let index = 0; index < length; index += 1) value.push(this.i64())
        return { type: 'longArray', value }
      }
      default:
        throw nbtInvalid('tag-type')
    }
  }

  private arrayLength(elementBytes: number): number {
    const length = this.i32()
    if (length < 0) throw nbtInvalid('array-length')
    if (length > Math.floor(this.remaining() / elementBytes)) {
      throw nbtLimit('array-length')
    }
    return length
  }
}

function signedByte(value: number): number {
  return value > 127 ? value - 256 : value
}

class NbtWriter {
  private readonly chunks: Buffer[] = []

  constructor(
    private readonly maxDepth: number,
    private readonly maxStringBytes: number
  ) {}

  byte(value: number): void {
    this.chunks.push(Buffer.from([value & 0xff]))
  }

  short(value: number): void {
    const buffer = Buffer.alloc(2)
    buffer.writeInt16BE(value)
    this.chunks.push(buffer)
  }

  int(value: number): void {
    const buffer = Buffer.alloc(4)
    buffer.writeInt32BE(value)
    this.chunks.push(buffer)
  }

  string(value: string): void {
    const encoded = encodeModifiedUtf8(value)
    if (encoded.length > this.maxStringBytes || encoded.length > 0xffff) {
      throw nbtLimit('string-length')
    }
    this.short(encoded.length)
    this.chunks.push(encoded)
  }

  writePayload(value: NbtValue, depth: number): void {
    if (depth > this.maxDepth) throw nbtLimit('depth')
    switch (value.type) {
      case 'byte':
        this.byte(integerInRange(value.value, -128, 127, 'byte') & 0xff)
        return
      case 'short':
        this.short(integerInRange(value.value, -32768, 32767, 'short'))
        return
      case 'int':
        this.int(integerInRange(value.value, -2147483648, 2147483647, 'int'))
        return
      case 'long': {
        const big = toBigInt(value.value)
        if (big < -9223372036854775808n || big > 9223372036854775807n) {
          throw nbtInvalid('long-range')
        }
        const buffer = Buffer.alloc(8)
        buffer.writeBigInt64BE(big)
        this.chunks.push(buffer)
        return
      }
      case 'float': {
        const buffer = Buffer.alloc(4)
        buffer.writeFloatBE(value.value)
        this.chunks.push(buffer)
        return
      }
      case 'double': {
        const buffer = Buffer.alloc(8)
        buffer.writeDoubleBE(value.value)
        this.chunks.push(buffer)
        return
      }
      case 'byteArray': {
        const buffer = Buffer.alloc(value.value.length)
        value.value.forEach((entry, index) => {
          buffer.writeInt8(integerInRange(entry, -128, 127, 'byte-array'), index)
        })
        this.int(buffer.length)
        this.chunks.push(buffer)
        return
      }
      case 'string':
        this.string(value.value)
        return
      case 'list': {
        if (value.elementType < 0 || value.elementType > 12) {
          throw nbtInvalid('list-type')
        }
        if (value.value.length > 0 && value.elementType === 0) {
          throw nbtInvalid('list-type')
        }
        for (const entry of value.value) {
          if (nbtTagTypeOf(entry) !== value.elementType) throw nbtInvalid('list-element-type')
        }
        this.byte(value.elementType)
        this.int(value.value.length)
        for (const entry of value.value) this.writePayload(entry, depth + 1)
        return
      }
      case 'compound': {
        for (const [name, entry] of Object.entries(value.value)) {
          this.byte(nbtTagTypeOf(entry))
          this.string(name)
          this.writePayload(entry, depth + 1)
        }
        this.byte(0)
        return
      }
      case 'intArray': {
        this.int(value.value.length)
        const buffer = Buffer.alloc(value.value.length * 4)
        value.value.forEach((entry, index) => {
          buffer.writeInt32BE(
            integerInRange(entry, -2147483648, 2147483647, 'int-array'),
            index * 4
          )
        })
        this.chunks.push(buffer)
        return
      }
      case 'longArray': {
        this.int(value.value.length)
        const buffer = Buffer.alloc(value.value.length * 8)
        value.value.forEach((entry, index) => {
          const big = toBigInt(entry)
          if (big < -9223372036854775808n || big > 9223372036854775807n) {
            throw nbtInvalid('long-range')
          }
          buffer.writeBigInt64BE(big, index * 8)
        })
        this.chunks.push(buffer)
        return
      }
    }
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks)
  }
}

function integerInRange(value: number, min: number, max: number, label: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw nbtInvalid(`invalid-${label}`)
  }
  return value
}

function toBigInt(value: bigint | number): bigint {
  if (typeof value === 'bigint') return value
  if (!Number.isSafeInteger(value)) throw nbtInvalid('long-unsafe')
  return BigInt(value)
}

export function readNbt(buffer: Buffer, options: NbtReadOptions = {}): NbtRoot {
  const maxBytes = options.maxBytes ?? DEFAULT_NBT_LIMITS.maxBytes
  if (buffer.length > maxBytes) throw nbtLimit('byte-budget')
  const reader = new NbtReader(
    buffer,
    options.maxDepth ?? DEFAULT_NBT_LIMITS.maxDepth,
    options.maxStringBytes ?? DEFAULT_NBT_LIMITS.maxStringBytes
  )
  const root = reader.readRoot()
  if (!options.allowTrailing && !reader.atEnd()) throw nbtInvalid('trailing-bytes')
  return root
}

export function writeNbt(root: NbtRoot, options: NbtWriteOptions = {}): Buffer {
  const writer = new NbtWriter(
    options.maxDepth ?? DEFAULT_NBT_LIMITS.maxDepth,
    options.maxStringBytes ?? DEFAULT_NBT_LIMITS.maxStringBytes
  )
  writer.byte(nbtTagTypeOf(root.value))
  writer.string(root.name)
  writer.writePayload(root.value, 0)
  return writer.toBuffer()
}

export async function readNbtGzipFile(
  filePath: string,
  options: NbtReadOptions = {}
): Promise<NbtRoot> {
  let compressed: Buffer
  try {
    compressed = await readFile(filePath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw businessError('CONTENT_NOT_FOUND', {
        message: '找不到 NBT 数据文件。',
        context: { path: filePath.slice(-120) }
      })
    }
    throw businessError('IO_ERROR', {
      message: '无法读取 NBT 数据文件。',
      context: { reason: code ?? 'unknown' }
    })
  }
  if (compressed.length > MAX_COMPRESSED_BYTES) throw nbtLimit('compressed-budget')
  const maxBytes = options.maxBytes ?? DEFAULT_NBT_LIMITS.maxBytes
  let decompressed: Buffer
  try {
    decompressed = gunzipSync(compressed, { maxOutputLength: maxBytes })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ERR_BUFFER_TOO_LARGE') throw nbtLimit('byte-budget')
    throw nbtInvalid('gzip')
  }
  return readNbt(decompressed, { ...options, maxBytes })
}

export function getCompound(parent: NbtValue | undefined, key: string): NbtCompound | undefined {
  if (parent?.type !== 'compound') return undefined
  const child = parent.value[key]
  return child?.type === 'compound' ? child : undefined
}

export function getString(parent: NbtValue | undefined, key: string): string | undefined {
  if (parent?.type !== 'compound') return undefined
  const child = parent.value[key]
  return child?.type === 'string' ? child.value : undefined
}

export function getInt(parent: NbtValue | undefined, key: string): number | undefined {
  if (parent?.type !== 'compound') return undefined
  const child = parent.value[key]
  if (!child) return undefined
  if (child.type === 'byte' || child.type === 'short' || child.type === 'int') return child.value
  return undefined
}

export function getLong(parent: NbtValue | undefined, key: string): number | undefined {
  if (parent?.type !== 'compound') return undefined
  const child = parent.value[key]
  if (child?.type !== 'long') return undefined
  const value = typeof child.value === 'bigint' ? child.value : BigInt(child.value)
  const numeric = Number(value)
  return Number.isSafeInteger(numeric) ? numeric : undefined
}

function decodeModifiedUtf8(buffer: Buffer): string {
  let result = ''
  let index = 0
  while (index < buffer.length) {
    const first = buffer[index]
    if (first === 0) throw nbtInvalid('string-byte')
    if (first < 0x80) {
      result += String.fromCharCode(first)
      index += 1
      continue
    }
    if ((first & 0xe0) === 0xc0) {
      if (index + 1 >= buffer.length) throw nbtInvalid('string-truncated')
      const second = buffer[index + 1]
      if ((second & 0xc0) !== 0x80) throw nbtInvalid('string-byte')

      const code = ((first & 0x1f) << 6) | (second & 0x3f)
      if (code !== 0 && code < 0x80) throw nbtInvalid('string-overlong')
      result += String.fromCharCode(code)
      index += 2
      continue
    }
    if ((first & 0xf0) === 0xe0) {
      if (index + 2 >= buffer.length) throw nbtInvalid('string-truncated')
      const second = buffer[index + 1]
      const third = buffer[index + 2]
      if ((second & 0xc0) !== 0x80 || (third & 0xc0) !== 0x80) {
        throw nbtInvalid('string-byte')
      }

      const code = ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (third & 0x3f)
      if (code < 0x800) throw nbtInvalid('string-overlong')
      result += String.fromCharCode(code)
      index += 3
      continue
    }
    throw nbtInvalid('string-byte')
  }
  return result
}

function encodeModifiedUtf8(value: string): Buffer {
  const bytes: number[] = []
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code === 0) {
      bytes.push(0xc0, 0x80)
    } else if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }
  return Buffer.from(bytes)
}
