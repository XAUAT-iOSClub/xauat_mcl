import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { businessError } from '../../shared/errors'
import { listZipEntries, readZipEntryText } from '../fs/extract'

const LITEMOD_EXTENSION = '.litemod'
const METADATA_ENTRY = 'litemod.json'
const MAX_METADATA_BYTES = 1024 * 1024
const MAX_FILE_BYTES = 512 * 1024 * 1024
const MAX_NAME_LENGTH = 200

export interface LitemodMetadata {
  id: string
  name: string
  version?: string
  mcversion?: string
  author?: string
}

export interface ImportLitemodOptions {
  filePath: string
  minecraftVersion: string
  modsDir: string
}

export interface ImportLitemodResult {
  fileName: string
  metadata: LitemodMetadata
  modCount: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalText(value: unknown, field: string, maxLength = 200): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > maxLength) {
    throw businessError('PACK_INVALID', {
      message: `LiteLoader Mod 的 ${field} 字段无效。`,
      context: { field }
    })
  }
  return value
}

export function parseLitemodMetadata(raw: unknown): LitemodMetadata {
  if (!isRecord(raw)) {
    throw businessError('PACK_INVALID', { message: 'litemod.json 格式无效。' })
  }
  const name = raw.name
  if (typeof name !== 'string' || name.trim().length === 0 || name.length > MAX_NAME_LENGTH) {
    throw businessError('PACK_INVALID', {
      message: 'LiteLoader Mod 缺少有效的 name 字段。',
      context: { field: 'name' }
    })
  }
  const normalizedName = name.trim()
  const version = optionalText(raw.version, 'version')
  const mcversion = optionalText(raw.mcversion, 'mcversion')
  const author = optionalText(raw.author, 'author')
  return {
    // LiteLoader metadata has no separate id; the mod name is its identity.
    id: normalizedName,
    name: normalizedName,
    ...(version !== undefined && version.length > 0 ? { version } : {}),
    ...(mcversion !== undefined && mcversion.length > 0 ? { mcversion } : {}),
    ...(author !== undefined && author.length > 0 ? { author } : {})
  }
}

export async function readLitemodMetadata(filePath: string): Promise<LitemodMetadata> {
  if (extname(filePath).toLowerCase() !== LITEMOD_EXTENSION) {
    throw businessError('PACK_UNSUPPORTED', {
      message: '仅支持导入 .litemod 文件。',
      context: { reason: 'litemod-extension' }
    })
  }
  let info
  try {
    info = await stat(filePath)
  } catch {
    throw businessError('INVALID_INPUT', { context: { file: basename(filePath) } })
  }
  if (!info.isFile() || info.size <= 0 || info.size > MAX_FILE_BYTES) {
    throw businessError('PACK_INVALID', {
      message: 'LiteLoader Mod 文件无效或超出大小限制。',
      context: { file: basename(filePath) }
    })
  }
  const entries = await listZipEntries(filePath)
  if (!entries.some((entry) => entry.name === METADATA_ENTRY && !entry.isDirectory)) {
    throw businessError('PACK_INVALID', {
      message: 'LiteLoader Mod 缺少根目录 litemod.json。',
      context: { file: basename(filePath), metadata: METADATA_ENTRY }
    })
  }
  let content: string
  try {
    content = await readZipEntryText(filePath, METADATA_ENTRY, MAX_METADATA_BYTES)
  } catch {
    throw businessError('PACK_INVALID', {
      message: '无法读取 LiteLoader Mod 元数据。',
      context: { file: basename(filePath), metadata: METADATA_ENTRY }
    })
  }
  let raw: unknown
  try {
    raw = JSON.parse(content)
  } catch {
    throw businessError('PACK_INVALID', {
      message: 'litemod.json 格式无效。',
      context: { file: basename(filePath) }
    })
  }
  return parseLitemodMetadata(raw)
}

function hasControlCharacters(value: string): boolean {
  return [...value].some((character) => character.charCodeAt(0) < 0x20)
}

function safeFileName(filePath: string): string {
  const name = basename(filePath)
  if (
    name.length === 0 ||
    name.length > 200 ||
    name.startsWith('.') ||
    /[\\/:*?"<>|]/.test(name) ||
    hasControlCharacters(name) ||
    extname(name).toLowerCase() !== LITEMOD_EXTENSION
  ) {
    throw businessError('INVALID_INPUT', { context: { file: name } })
  }
  return name
}

async function countMods(modsDir: string): Promise<number> {
  let entries
  try {
    entries = await readdir(modsDir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw businessError('IO_ERROR', { context: { reason: 'mods-read' } })
  }
  return entries.filter(
    (entry) =>
      entry.isFile() &&
      (entry.name.toLowerCase().endsWith(LITEMOD_EXTENSION) ||
        entry.name.toLowerCase().endsWith('.jar'))
  ).length
}

export async function importLitemodFile(
  options: ImportLitemodOptions
): Promise<ImportLitemodResult> {
  const fileName = safeFileName(options.filePath)
  const metadata = await readLitemodMetadata(options.filePath)
  if (metadata.mcversion && metadata.mcversion !== options.minecraftVersion) {
    throw businessError('PACK_UNSUPPORTED', {
      message: `该 Mod 面向 Minecraft ${metadata.mcversion}，与实例 ${options.minecraftVersion} 不匹配。`,
      context: {
        reason: 'litemod-game-version',
        expected: options.minecraftVersion,
        actual: metadata.mcversion
      }
    })
  }
  await mkdir(options.modsDir, { recursive: true })
  let entries
  try {
    entries = await readdir(options.modsDir, { withFileTypes: true })
  } catch {
    throw businessError('IO_ERROR', { context: { reason: 'mods-read' } })
  }
  for (const entry of entries) {
    if (!entry.isFile() || entry.name === fileName) continue
    if (entry.name.toLowerCase().endsWith(LITEMOD_EXTENSION)) {
      const existing = await readLitemodMetadata(join(options.modsDir, entry.name)).catch(
        () => undefined
      )
      if (existing?.id === metadata.id) {
        throw businessError('PACK_DUPLICATE_MOD', {
          message: `实例中已存在同名 LiteLoader Mod：${metadata.id}。`,
          context: { modId: metadata.id, first: entry.name, second: fileName }
        })
      }
    }
  }
  const temporary = join(options.modsDir, `.${fileName}.${randomUUID()}.tmp`)
  const destination = join(options.modsDir, fileName)
  try {
    await copyFile(options.filePath, temporary)
    await rename(temporary, destination)
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw businessError('IO_ERROR', { context: { reason: 'litemod-copy' } })
  }
  return { fileName, metadata, modCount: await countMods(options.modsDir) }
}
