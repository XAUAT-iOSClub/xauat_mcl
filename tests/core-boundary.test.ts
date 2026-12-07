import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const CORE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'core')
const FORBIDDEN_PACKAGES = new Set(['electron', 'react'])

/**
 * Matches static imports, re-exports, CommonJS require and dynamic import.
 */
const IMPORT_SPECIFIER_PATTERN =
  /(?:from\s+|require\s*\(\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g

function listTypeScriptFiles(directory: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...listTypeScriptFiles(fullPath))
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath)
    }
  }
  return files
}

function forbiddenSpecifiers(source: string): string[] {
  const found: string[] = []
  for (const match of source.matchAll(IMPORT_SPECIFIER_PATTERN)) {
    const specifier = match[1]
    const packageName = specifier.split('/')[0]
    if (FORBIDDEN_PACKAGES.has(packageName)) found.push(specifier)
  }
  return found
}

describe('src/core module boundary', () => {
  it('scans a non-empty set of TypeScript sources', () => {
    expect(existsSync(CORE_ROOT)).toBe(true)
    expect(listTypeScriptFiles(CORE_ROOT).length).toBeGreaterThan(0)
  })

  it('detects electron and react imports in synthetic sources', () => {
    expect(forbiddenSpecifiers("import { app } from 'electron'")).toEqual(['electron'])
    expect(forbiddenSpecifiers("import type { IpcMain } from 'electron/main'")).toEqual([
      'electron/main'
    ])
    expect(forbiddenSpecifiers("const ipc = require('electron/ipcMain')")).toEqual([
      'electron/ipcMain'
    ])
    expect(forbiddenSpecifiers("const mod = await import('electron')")).toEqual(['electron'])
    expect(forbiddenSpecifiers("import React from 'react'")).toEqual(['react'])
    expect(forbiddenSpecifiers("export { jsx } from 'react/jsx-runtime'")).toEqual([
      'react/jsx-runtime'
    ])
    expect(forbiddenSpecifiers("import { readFile } from 'node:fs/promises'")).toEqual([])
    expect(forbiddenSpecifiers("import { local } from './local'")).toEqual([])
  })

  it('does not import electron or react anywhere under src/core', () => {
    const violations: string[] = []
    for (const file of listTypeScriptFiles(CORE_ROOT)) {
      const specifiers = forbiddenSpecifiers(readFileSync(file, 'utf8'))
      if (specifiers.length > 0) {
        const relativePath = relative(process.cwd(), file)
        violations.push(`${relativePath} -> ${[...new Set(specifiers)].join(', ')}`)
      }
    }

    expect(
      violations,
      `src/core must not import electron or react:\n${violations.join('\n')}`
    ).toEqual([])
  })
})
