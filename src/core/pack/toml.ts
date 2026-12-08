type TomlMultiline = '"""' | "'''" | undefined

function findMultilineClose(line: string, delimiter: string, start: number): number {
  for (let index = start; index <= line.length - delimiter.length; index += 1) {
    if (delimiter === '"""' && line[index] === '\\') {
      index += 1
      continue
    }
    if (line.startsWith(delimiter, index)) return index
  }
  return -1
}

/**
 * Strips a TOML comment while respecting single-line strings and carries any
 * open multi-line string across lines, so section-looking text inside a
 * `'''...'''` description cannot be mistaken for real structure.
 */
function stripTomlLine(line: string, open: TomlMultiline): { text: string; open: TomlMultiline } {
  let index = 0
  const delimiter = open
  if (delimiter) {
    const close = findMultilineClose(line, delimiter, 0)
    if (close === -1) return { text: '', open: delimiter }
    index = close + delimiter.length
  }
  let quote: '"' | "'" | undefined
  let text = ''
  for (; index < line.length; index += 1) {
    const char = line[index]
    if (quote) {
      text += char
      if (quote === '"' && char === '\\' && index + 1 < line.length) {
        index += 1
        text += line[index]
      } else if (char === quote) {
        quote = undefined
      }
      continue
    }
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      const multiline = line.startsWith('"""', index) ? '"""' : "'''"
      const close = findMultilineClose(line, multiline, index + 3)
      if (close === -1) return { text, open: multiline }
      text += line.slice(index, close + multiline.length)
      index = close + multiline.length - 1
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      text += char
      continue
    }
    if (char === '#') break
    text += char
  }
  return { text, open: undefined }
}

function unescapeTomlString(value: string): string {
  return value
    .replace(/\\"/g, '"')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t')
    .replace(/\\\\/g, '\\')
}

function readTomlStringValue(line: string): string | undefined {
  const match = /^([A-Za-z0-9_.-]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)')\s*$/.exec(line)
  if (!match) return undefined
  const raw = match[2] ?? match[3] ?? ''
  return unescapeTomlString(raw)
}

export function readTomlModIds(content: string): string[] {
  const ids: string[] = []
  let inModsSection = false
  let multiline: TomlMultiline
  for (const rawLine of content.split(/\r?\n/)) {
    const stripped = stripTomlLine(rawLine, multiline)
    multiline = stripped.open
    const line = stripped.text.trim()
    if (line.length === 0) continue
    const section = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line)
    if (section) {
      inModsSection = /^\[\[/.test(line) && section[1]?.trim() === 'mods'
      continue
    }
    if (!inModsSection) continue
    const key = /^modId\s*=/.test(line)
    if (!key) continue
    const value = readTomlStringValue(line)
    if (value && value.length > 0) ids.push(value)
  }
  return [...new Set(ids)]
}

export interface TomlModEntry {
  modId?: string
  displayName?: string
  version?: string
  description?: string
  logoFile?: string
}

export interface TomlModMetadata {
  entries: TomlModEntry[]
  logoFile?: string
}

const MODS_KEYS = new Set(['modId', 'displayName', 'version', 'description', 'logoFile'])

/** Reads the first-level `[[mods]]` entries plus the document-level logoFile. */
export function readTomlModMetadata(content: string): TomlModMetadata {
  const entries: TomlModEntry[] = []
  let current: TomlModEntry | undefined
  let inModsSection = false
  let rootLogoFile: string | undefined
  let multiline: TomlMultiline
  for (const rawLine of content.split(/\r?\n/)) {
    const stripped = stripTomlLine(rawLine, multiline)
    multiline = stripped.open
    const line = stripped.text.trim()
    if (line.length === 0) continue
    const section = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line)
    if (section) {
      inModsSection = /^\[\[/.test(line) && section[1]?.trim() === 'mods'
      if (inModsSection) {
        current = {}
        entries.push(current)
      }
      continue
    }
    const keyMatch = /^([A-Za-z0-9_.-]+)\s*=/.exec(line)
    const key = keyMatch?.[1]
    if (!key) continue
    const value = readTomlStringValue(line)
    if (value === undefined) continue
    if (inModsSection && current) {
      if (!MODS_KEYS.has(key)) continue
      if (key === 'modId') current.modId = value
      else if (key === 'displayName') current.displayName = value
      else if (key === 'version') current.version = value
      else if (key === 'description') current.description = value
      else if (key === 'logoFile') current.logoFile = value
    } else if (key === 'logoFile' && rootLogoFile === undefined) {
      rootLogoFile = value
    }
  }
  return {
    entries,
    ...(rootLogoFile !== undefined ? { logoFile: rootLogoFile } : {})
  }
}
