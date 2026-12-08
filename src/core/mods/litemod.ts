import { stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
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
