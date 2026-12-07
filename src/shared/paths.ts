import { isAbsolute } from 'node:path'

const WINDOWS_RESERVED_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'clock$',
  ...Array.from({ length: 9 }, (_, index) => `com${index + 1}`),
  ...Array.from({ length: 9 }, (_, index) => `lpt${index + 1}`)
])

const WINDOWS_ILLEGAL_CHARS = /[<>:"/\\|?*]/

export function isAbsolutePath(value: string): boolean {
  return isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value)
}

/** Rejects SMB/UNC namespaces such as `\\\\server\\share` or `//server/share`. */
export function isUncPath(value: string): boolean {
  return /^[\\/]{2}/.test(value.trim())
}

export function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * A single path component that is portable across Windows, macOS and Linux.
 * Slashes, drive separators, device names and trailing dots/spaces could make
 * a value escape its intended directory or address a device.
 */
export function isSafePathSegment(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false
  if (hasControlChars(value)) return false
  if (value === '.' || value === '..') return false
  if (WINDOWS_ILLEGAL_CHARS.test(value)) return false
  if (/[. ]$/.test(value)) return false
  const stem = value.split('.')[0]?.toLowerCase() ?? ''
  if (WINDOWS_RESERVED_NAMES.has(stem)) return false
  return true
}

/** A relative path whose every component is a safe single segment. */
export function isSafeRelativePath(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false
  if (hasControlChars(value)) return false
  if (isAbsolutePath(value) || isUncPath(value)) return false
  const segments = value.split(/[\\/]/)
  return segments.length > 0 && segments.every((segment) => isSafePathSegment(segment))
}

/**
 * Checks a user-supplied Java location before filesystem resolution. The value
 * may be an executable or a JDK/JRE home directory; the resolved target is
 * validated separately as an executable.
 */
export function isSafeJavaPathInput(value: string): boolean {
  if (typeof value !== 'string') return false
  const candidate = value.trim()
  if (candidate.length === 0 || hasControlChars(candidate)) return false
  if (isUncPath(candidate) || !isAbsolutePath(candidate)) return false
  return true
}

export function isJavaExecutablePath(value: string): boolean {
  if (typeof value !== 'string') return false
  const candidate = value.trim()
  if (
    candidate.length === 0 ||
    hasControlChars(candidate) ||
    isUncPath(candidate) ||
    !isAbsolutePath(candidate)
  ) {
    return false
  }
  const base = candidate.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  return base === 'java' || base === 'java.exe' || base === 'javaw' || base === 'javaw.exe'
}
