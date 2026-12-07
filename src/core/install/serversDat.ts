import { gzipSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'
import { open, rename, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { mkdir } from 'node:fs/promises'

const TAG_END = 0
const TAG_STRING = 8
const TAG_LIST = 9
const TAG_COMPOUND = 10

class NbtWriter {
  private readonly chunks: Buffer[] = []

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
    const payload = Buffer.from(value, 'utf8')
    this.short(payload.length)
    this.chunks.push(payload)
  }

  namedString(name: string, value: string): void {
    this.byte(TAG_STRING)
    this.string(name)
    this.string(value)
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks)
  }
}

export interface ServerEntry {
  name: string
  ip: string
}

export function encodeServersDat(servers: readonly ServerEntry[]): Buffer {
  const writer = new NbtWriter()
  writer.byte(TAG_COMPOUND)
  writer.string('')
  writer.byte(TAG_LIST)
  writer.string('servers')
  writer.byte(TAG_COMPOUND)
  writer.int(servers.length)
  for (const server of servers) {
    writer.namedString('name', server.name)
    writer.namedString('ip', server.ip)
    writer.byte(TAG_END)
  }
  writer.byte(TAG_END)
  return gzipSync(writer.toBuffer())
}

export interface SeedServersResult {
  created: boolean
  path: string
}

export async function seedServersDat(
  minecraftDir: string,
  servers: readonly ServerEntry[]
): Promise<SeedServersResult> {
  const target = join(minecraftDir, 'servers.dat')
  try {
    await stat(target)
    return { created: false, path: target }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await mkdir(dirname(target), { recursive: true })
  const temporary = join(dirname(target), `.servers.${randomUUID()}.tmp`)
  const handle = await open(temporary, 'w', 0o600)
  try {
    await handle.writeFile(encodeServersDat(servers))
    await handle.sync()
  } finally {
    await handle.close()
  }
  try {
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return { created: false, path: target }
    }
    throw error
  }
  return { created: true, path: target }
}
