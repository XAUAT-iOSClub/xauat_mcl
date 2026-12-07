import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isSafePathSegment } from '../../shared/paths'

const MAX_VERSION_CHAIN = 8

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * @xmcl/core Version.parse initializes javaVersion to Java 8 whenever the raw
 * metadata omits it. Reading the raw inheritsFrom chain distinguishes explicit
 * metadata from that default so callers can fall back to recorded values.
 */
export async function readExplicitJavaMajor(
  gameRoot: string,
  versionId: string
): Promise<number | undefined> {
  let current: string | undefined = versionId
  const visited = new Set<string>()
  while (current !== undefined && visited.size < MAX_VERSION_CHAIN) {
    if (!isSafePathSegment(current) || visited.has(current)) return undefined
    visited.add(current)
    let json: unknown
    try {
      json = JSON.parse(
        await readFile(join(gameRoot, 'versions', current, `${current}.json`), 'utf8')
      )
    } catch {
      return undefined
    }
    if (!isRecord(json)) return undefined
    if (isRecord(json.javaVersion)) {
      const major = json.javaVersion.majorVersion
      if (typeof major === 'number' && Number.isInteger(major) && major > 0) return major
    }
    current = typeof json.inheritsFrom === 'string' ? json.inheritsFrom : undefined
  }
  return undefined
}
