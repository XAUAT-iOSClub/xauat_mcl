import { resolve, sep } from 'node:path'
import { businessError } from '../../shared/errors'

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
const WINDOWS_INVALID_CHARS = /[:*?"<>|]/

export function normalizePackPath(input: string): string {
  if (typeof input !== 'string' || input.length === 0 || input.length > 1024) {
    throw businessError('PACK_PATH_UNSAFE', { context: { path: String(input).slice(0, 80) } })
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(input)) {
    throw businessError('PACK_PATH_UNSAFE', { context: { path: input.slice(0, 80) } })
  }
  const raw = input.replace(/\\/g, '/')
  if (
    raw.startsWith('/') ||
    /^[a-zA-Z]:/.test(raw) ||
    raw.startsWith('//') ||
    raw.startsWith('~')
  ) {
    throw businessError('PACK_PATH_UNSAFE', { context: { path: input } })
  }
  const segments = raw.split('/').filter((segment) => segment.length > 0 && segment !== '.')
  if (segments.length === 0) {
    throw businessError('PACK_PATH_UNSAFE', { context: { path: input } })
  }
  for (const segment of segments) {
    if (segment === '..') {
      throw businessError('PACK_PATH_UNSAFE', { context: { path: input } })
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw businessError('PACK_PATH_UNSAFE', { context: { path: input } })
    }
    if (WINDOWS_INVALID_CHARS.test(segment)) {
      throw businessError('PACK_PATH_UNSAFE', { context: { path: input } })
    }
    if (WINDOWS_RESERVED.test(segment)) {
      throw businessError('PACK_PATH_UNSAFE', { context: { path: input } })
    }
  }
  return segments.join('/')
}

export function resolveInside(root: string, relativePath: string): string {
  const normalized = normalizePackPath(relativePath)
  const rootResolved = resolve(root)
  const target = resolve(rootResolved, ...normalized.split('/'))
  if (target !== rootResolved && !target.startsWith(rootResolved + sep)) {
    throw businessError('PACK_PATH_UNSAFE', { context: { path: relativePath } })
  }
  return target
}

export function findCaseInsensitiveCollisions(paths: readonly string[]): string[] {
  const seen = new Map<string, string>()
  const collisions: string[] = []
  for (const path of paths) {
    const key = path.toLowerCase()
    const previous = seen.get(key)
    if (previous && previous !== path) {
      collisions.push(`${previous} <> ${path}`)
    } else {
      seen.set(key, path)
    }
  }
  return collisions
}

export function isWithin(root: string, candidate: string): boolean {
  const rootResolved = resolve(root)
  const target = resolve(candidate)
  return target === rootResolved || target.startsWith(rootResolved + sep)
}
