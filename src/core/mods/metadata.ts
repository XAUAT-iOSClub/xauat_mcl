import type { InstalledModLoaderKind } from '../../shared/dto'
import { MAX_ICON_BYTES, cleanText, contentFileStem, imageDataUrl } from '../fs/content'
import {
  listZipEntries,
  readZipEntryBuffer,
  readZipEntryText,
  type ZipEntryInfo
} from '../fs/extract'
import { normalizePackPath } from '../fs/paths'
import { readTomlModIds, readTomlModMetadata } from '../pack/toml'

export interface ModFileMetadata {
  name: string
  modId?: string
  version?: string
  description?: string
  loaderKind: InstalledModLoaderKind
  iconEntry?: string
}

const MAX_METADATA_BYTES = 4 * 1024 * 1024
const ICON_ENTRY_PATTERN = /\.(png|jpe?g|gif)$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function shortText(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
  if (cleaned.length === 0) return undefined
  return cleaned.slice(0, maxLength)
}

function pickIconEntry(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (!isRecord(value)) return undefined
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )
  if (entries.length === 0) return undefined
  entries.sort((left, right) => Number(right[0]) - Number(left[0]))
  return entries[0]?.[1]
}

function normalizeIconEntry(
  entry: string | undefined,
  entryNames: ReadonlySet<string>
): string | undefined {
  if (!entry) return undefined
  try {
    const normalized = normalizePackPath(entry.replace(/^\/+/, ''))
    if (!entryNames.has(normalized)) return undefined
    if (!ICON_ENTRY_PATTERN.test(normalized)) return undefined
    return normalized
  } catch {
    return undefined
  }
}

async function readJsonEntry(
  archivePath: string,
  entryName: string,
  entryNames: ReadonlySet<string>
): Promise<unknown> {
  if (!entryNames.has(entryName)) return undefined
  try {
    const content = await readZipEntryText(archivePath, entryName, MAX_METADATA_BYTES)
    return JSON.parse(content)
  } catch {
    return undefined
  }
}

async function readTextEntry(
  archivePath: string,
  entryName: string,
  entryNames: ReadonlySet<string>
): Promise<string | undefined> {
  if (!entryNames.has(entryName)) return undefined
  try {
    return await readZipEntryText(archivePath, entryName, MAX_METADATA_BYTES)
  } catch {
    return undefined
  }
}

async function readManifestVersion(
  archivePath: string,
  entryNames: ReadonlySet<string>
): Promise<string | undefined> {
  const content = await readTextEntry(archivePath, 'META-INF/MANIFEST.MF', entryNames)
  if (!content) return undefined
  let capturing = false
  let value = ''
  for (const line of content.split(/\r?\n/)) {
    if (capturing) {
      if (line.startsWith(' ')) {
        value += line.slice(1)
        continue
      }
      break
    }
    if (line.length === 0) continue
    const match = /^Implementation-Version:\s*(.*)$/i.exec(line)
    if (match) {
      capturing = true
      value = match[1] ?? ''
    }
  }
  return shortText(value, 80)
}

function base(
  name: string,
  loaderKind: InstalledModLoaderKind,
  fields: {
    modId?: string | undefined
    version?: string | undefined
    description?: string | undefined
    iconEntry?: string | undefined
  },
  entryNames: ReadonlySet<string>
): ModFileMetadata {
  const iconEntry = normalizeIconEntry(fields.iconEntry, entryNames)
  return {
    name,
    loaderKind,
    ...(fields.modId ? { modId: fields.modId } : {}),
    ...(fields.version ? { version: fields.version } : {}),
    ...(fields.description ? { description: fields.description } : {}),
    ...(iconEntry ? { iconEntry } : {})
  }
}

async function parseFabric(
  archivePath: string,
  entryNames: ReadonlySet<string>,
  fallbackName: string
): Promise<ModFileMetadata | undefined> {
  if (!entryNames.has('fabric.mod.json')) return undefined
  const raw = await readJsonEntry(archivePath, 'fabric.mod.json', entryNames)
  if (!isRecord(raw)) return base(fallbackName, 'fabric', {}, entryNames)
  const modId = shortText(raw.id, 120)
  return base(
    shortText(raw.name, 160) ?? modId ?? fallbackName,
    'fabric',
    {
      modId,
      version: shortText(raw.version, 80),
      description: cleanText(raw.description),
      iconEntry: pickIconEntry(raw.icon)
    },
    entryNames
  )
}

async function parseQuilt(
  archivePath: string,
  entryNames: ReadonlySet<string>,
  fallbackName: string
): Promise<ModFileMetadata | undefined> {
  if (!entryNames.has('quilt.mod.json')) return undefined
  const raw = await readJsonEntry(archivePath, 'quilt.mod.json', entryNames)
  if (!isRecord(raw) || !isRecord(raw.quilt_loader)) {
    return base(fallbackName, 'quilt', {}, entryNames)
  }
  const loader = raw.quilt_loader
  const metadata = isRecord(loader.metadata) ? loader.metadata : {}
  const modId = shortText(loader.id, 120)
  return base(
    shortText(metadata.name, 160) ?? modId ?? fallbackName,
    'quilt',
    {
      modId,
      version: shortText(loader.version, 80) ?? shortText(metadata.version, 80),
      description: cleanText(metadata.description),
      iconEntry: pickIconEntry(metadata.icon)
    },
    entryNames
  )
}

async function parseToml(
  archivePath: string,
  entryNames: ReadonlySet<string>,
  fallbackName: string,
  entryName: 'META-INF/mods.toml' | 'META-INF/neoforge.mods.toml',
  loaderKind: InstalledModLoaderKind
): Promise<ModFileMetadata | undefined> {
  if (!entryNames.has(entryName)) return undefined
  const content = await readTextEntry(archivePath, entryName, entryNames)
  if (!content) return base(fallbackName, loaderKind, {}, entryNames)
  const parsed = readTomlModMetadata(content)
  const entry = parsed.entries[0]
  const modId = entry?.modId ?? readTomlModIds(content)[0]
  let version = entry?.version
  if (version?.includes('${file.jarVersion}')) {
    version = (await readManifestVersion(archivePath, entryNames)) ?? undefined
  }
  return base(
    entry?.displayName ?? modId ?? fallbackName,
    loaderKind,
    {
      modId,
      version,
      description: cleanText(entry?.description),
      iconEntry: entry?.logoFile ?? parsed.logoFile
    },
    entryNames
  )
}

async function parseLegacyForge(
  archivePath: string,
  entryNames: ReadonlySet<string>,
  fallbackName: string
): Promise<ModFileMetadata | undefined> {
  if (!entryNames.has('mcmod.info')) return undefined
  const raw = await readJsonEntry(archivePath, 'mcmod.info', entryNames)
  const entries = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.modList)
      ? raw.modList
      : []
  const first = entries[0]
  if (!isRecord(first)) return base(fallbackName, 'forge', {}, entryNames)
  const modId = shortText(first.modid, 120)
  return base(
    shortText(first.name, 160) ?? modId ?? fallbackName,
    'forge',
    {
      modId,
      version: shortText(first.version, 80),
      description: cleanText(first.description),
      iconEntry: shortText(first.logoFile, 300)
    },
    entryNames
  )
}

async function parseLitemod(
  archivePath: string,
  entryNames: ReadonlySet<string>,
  fallbackName: string
): Promise<ModFileMetadata | undefined> {
  if (!entryNames.has('litemod.json')) return undefined
  const raw = await readJsonEntry(archivePath, 'litemod.json', entryNames)
  if (!isRecord(raw)) return base(fallbackName, 'liteloader', {}, entryNames)
  const name = shortText(raw.name, 160)
  return base(
    name ?? fallbackName,
    'liteloader',
    {
      // LiteLoader metadata has no separate id; the name is its identity.
      modId: name,
      version: shortText(raw.version, 80),
      description: cleanText(raw.description)
    },
    entryNames
  )
}

/**
 * Reads loader metadata from a jar/litemod. Never throws: unreadable archives
 * and malformed metadata fall back to the file name so the list stays usable.
 */
export async function readModFileMetadata(
  archivePath: string,
  fallbackName = contentFileStem(archivePath)
): Promise<ModFileMetadata> {
  try {
    let entries: ZipEntryInfo[]
    try {
      entries = await listZipEntries(archivePath)
    } catch {
      return {
        name: fallbackName,
        loaderKind: archivePath.toLowerCase().endsWith('.litemod') ? 'liteloader' : 'unknown'
      }
    }
    const entryNames = new Set(
      entries.filter((entry) => !entry.isDirectory).map((entry) => entry.name)
    )
    const parsers: Array<() => Promise<ModFileMetadata | undefined>> = [
      () => parseFabric(archivePath, entryNames, fallbackName),
      () => parseQuilt(archivePath, entryNames, fallbackName),
      () =>
        parseToml(archivePath, entryNames, fallbackName, 'META-INF/neoforge.mods.toml', 'neoforge'),
      () => parseToml(archivePath, entryNames, fallbackName, 'META-INF/mods.toml', 'forge'),
      () => parseLegacyForge(archivePath, entryNames, fallbackName),
      () => parseLitemod(archivePath, entryNames, fallbackName)
    ]
    for (const parse of parsers) {
      const metadata = await parse()
      if (metadata) return metadata
    }
    return {
      name: fallbackName,
      loaderKind: archivePath.toLowerCase().endsWith('.litemod') ? 'liteloader' : 'unknown'
    }
  } catch {
    return {
      name: fallbackName,
      loaderKind: archivePath.toLowerCase().endsWith('.litemod') ? 'liteloader' : 'unknown'
    }
  }
}

export async function readModIconDataUrl(
  archivePath: string,
  entry: string | undefined
): Promise<string | undefined> {
  if (!entry) return undefined
  try {
    const buffer = await readZipEntryBuffer(archivePath, entry, MAX_ICON_BYTES)
    return imageDataUrl(buffer)
  } catch {
    return undefined
  }
}
