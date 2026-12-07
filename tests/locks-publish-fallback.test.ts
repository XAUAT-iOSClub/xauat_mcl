import { existsSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const linkState = vi.hoisted(() => ({ failing: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      if (linkState.failing) {
        const error = new Error('hardlink unsupported') as NodeJS.ErrnoException
        error.code = 'ENOSYS'
        throw error
      }
      return actual.link(...args)
    }
  }
})

const { acquireFileLock } = await import('../src/core/locks')

const roots: string[] = []

afterEach(async () => {
  linkState.failing = false
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('lock publication without hardlink support', () => {
  it('falls back to an exclusive file and leaves no temporary files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'xauatmcl-lock-fallback-'))
    roots.push(root)
    const lockPath = join(root, 'install.lock')
    linkState.failing = true

    const lock = await acquireFileLock(lockPath, { purpose: 'fallback' })
    try {
      const payload = JSON.parse(await readFile(lockPath, 'utf8')) as {
        token: string
        purpose?: string
      }
      expect(payload.token).toBe(lock.token)
      expect(payload.purpose).toBe('fallback')
    } finally {
      await lock.release()
    }
    expect(existsSync(lockPath)).toBe(false)
    expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })
})
