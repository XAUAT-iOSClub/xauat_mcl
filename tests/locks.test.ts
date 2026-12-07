import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acquireFileLock, withFileLock } from '../src/core/locks'
import type { BusinessError } from '../src/shared/errors'

interface LockPayload {
  pid: number
  token: string
  createdAt: string
  purpose?: string
  gamePid?: number
}

let tempDir: string
let lockPath: string

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'xauatmcl-locks-'))
  lockPath = join(tempDir, 'nested', 'install.lock')
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

async function writeLockFile(payload: Record<string, unknown>): Promise<void> {
  await mkdir(dirname(lockPath), { recursive: true })
  await writeFile(lockPath, JSON.stringify(payload), 'utf8')
}

async function readLockPayload(): Promise<LockPayload> {
  return JSON.parse(await readFile(lockPath, 'utf8')) as LockPayload
}

describe('acquireFileLock / FileLock.release', () => {
  it('acquires, blocks a second acquire with LOCKED, and releases', async () => {
    const lock = await acquireFileLock(lockPath, { purpose: 'install' })
    try {
      expect(lock.path).toBe(lockPath)
      expect(existsSync(lockPath)).toBe(true)

      const payload = await readLockPayload()
      expect(payload.pid).toBe(process.pid)
      expect(payload.purpose).toBe('install')
      expect(payload.token.length).toBeGreaterThan(0)

      const error = await captureAsyncBusinessError(acquireFileLock(lockPath))
      expect(error.code).toBe('LOCKED')
      expect(error.context).toMatchObject({ lock: lockPath })
      expect(existsSync(lockPath)).toBe(true)
    } finally {
      await lock.release()
    }
    expect(existsSync(lockPath)).toBe(false)

    const reacquired = await acquireFileLock(lockPath)
    await reacquired.release()
    expect(existsSync(lockPath)).toBe(false)
  })

  it('is idempotent on release and does not delete a lock owned by another token', async () => {
    const lock = await acquireFileLock(lockPath)
    await lock.release()
    await expect(lock.release()).resolves.toBeUndefined()
    expect(existsSync(lockPath)).toBe(false)

    const owned = await acquireFileLock(lockPath)
    await writeLockFile({
      pid: process.pid,
      token: 'someone-else',
      createdAt: new Date().toISOString()
    })
    await owned.release()
    expect(existsSync(lockPath)).toBe(true)
    expect((await readLockPayload()).token).toBe('someone-else')
  })
})

describe('stale lock reclamation', () => {
  it('reclaims a lock whose recorded process is dead', async () => {
    await writeLockFile({
      pid: 424242,
      token: 'stale-dead-pid',
      createdAt: new Date().toISOString()
    })

    const lock = await acquireFileLock(lockPath, { isProcessAlive: () => false })
    try {
      const payload = await readLockPayload()
      expect(payload.pid).toBe(process.pid)
      expect(payload.token).not.toBe('stale-dead-pid')
    } finally {
      await lock.release()
    }
  })

  it('reclaims a lock older than staleAfterMs even when the pid is alive', async () => {
    await writeLockFile({
      pid: process.pid,
      token: 'stale-old-timestamp',
      createdAt: new Date(Date.now() - 60_000).toISOString()
    })

    const lock = await acquireFileLock(lockPath, { staleAfterMs: 1_000 })
    try {
      const payload = await readLockPayload()
      expect(payload.pid).toBe(process.pid)
      expect(payload.token).not.toBe('stale-old-timestamp')
    } finally {
      await lock.release()
    }
  })

  it('reclaims a lock file with unparseable content', async () => {
    await mkdir(dirname(lockPath), { recursive: true })
    await writeFile(lockPath, 'not-json', 'utf8')

    const lock = await acquireFileLock(lockPath)
    try {
      const payload = await readLockPayload()
      expect(payload.pid).toBe(process.pid)
      expect(payload.token).not.toBe('not-json')
    } finally {
      await lock.release()
    }
  })

  it('reclaims an empty lock file instead of treating it as a live owner', async () => {
    await mkdir(dirname(lockPath), { recursive: true })
    await writeFile(lockPath, '', 'utf8')

    await expect(acquireFileLock(lockPath)).resolves.toMatchObject({ path: lockPath })
    const payload = await readLockPayload()
    expect(payload.pid).toBe(process.pid)
  })

  it('lets only one of several concurrent reclaimers replace a stale lock', async () => {
    await writeLockFile({
      pid: process.pid,
      token: 'aged-token',
      createdAt: new Date(Date.now() - 60_000).toISOString()
    })
    const attempts = await Promise.allSettled([
      acquireFileLock(lockPath, { staleAfterMs: 1_000 }),
      acquireFileLock(lockPath, { staleAfterMs: 1_000 }),
      acquireFileLock(lockPath, { staleAfterMs: 1_000 }),
      acquireFileLock(lockPath, { staleAfterMs: 1_000 })
    ])
    const acquired = attempts.filter(
      (attempt): attempt is PromiseFulfilledResult<Awaited<ReturnType<typeof acquireFileLock>>> =>
        attempt.status === 'fulfilled'
    )
    const rejected = attempts.filter(
      (attempt): attempt is PromiseRejectedResult => attempt.status === 'rejected'
    )
    expect(acquired).toHaveLength(1)
    expect(rejected).toHaveLength(3)
    for (const attempt of rejected) expect(attempt.reason).toMatchObject({ code: 'LOCKED' })

    const winner = acquired[0]!.value
    const payload = await readLockPayload()
    expect(payload.token).not.toBe('aged-token')
    await winner.release()
    await expect(acquireFileLock(lockPath)).resolves.toMatchObject({ path: lockPath })
  })

  it('keeps a quarantined lock while only its POSIX process group is alive', async () => {
    await writeLockFile({
      pid: process.pid,
      token: 'quarantined-group',
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      quarantined: true,
      quarantinePids: [424242],
      quarantineProcessGroup: 55555
    })

    const error = await captureAsyncBusinessError(
      acquireFileLock(lockPath, {
        staleAfterMs: 1_000,
        isProcessAlive: () => false,
        isProcessGroupAlive: (group) => group === 55555
      })
    )
    expect(error.code).toBe('LOCKED')
    expect((await readLockPayload()).token).toBe('quarantined-group')
  })

  it('fails closed for POSIX quarantine without a recorded process group', async () => {
    await writeLockFile({
      pid: process.pid,
      token: 'quarantined-no-group',
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      quarantined: true,
      quarantinePids: [424242]
    })

    const error = await captureAsyncBusinessError(
      acquireFileLock(lockPath, {
        staleAfterMs: 1_000,
        isProcessAlive: () => false,
        isProcessGroupAlive: () => false
      })
    )
    expect(error.code).toBe('LOCKED')
    expect((await readLockPayload()).token).toBe('quarantined-no-group')
  })

  it('reclaims a quarantined lock once pids and the process group are gone', async () => {
    await writeLockFile({
      pid: process.pid,
      token: 'quarantine-resolved',
      createdAt: new Date(Date.now() - 60_000).toISOString(),
      quarantined: true,
      quarantinePids: [424242],
      quarantineProcessGroup: 55555
    })

    const lock = await acquireFileLock(lockPath, {
      staleAfterMs: 1_000,
      isProcessAlive: () => false,
      isProcessGroupAlive: () => false
    })
    try {
      expect((await readLockPayload()).token).not.toBe('quarantine-resolved')
    } finally {
      await lock.release()
    }
  })

  it.runIf(process.platform !== 'win32')(
    'reclaims a dangling claim symlink instead of deadlocking',
    async () => {
      const claimPath = `${lockPath}.reclaim`
      await mkdir(dirname(lockPath), { recursive: true })
      await symlink(join(tempDir, 'missing-claim-target'), claimPath)

      const lock = await acquireFileLock(lockPath)
      await lock.release()
      expect(existsSync(lockPath)).toBe(false)
    }
  )

  it('reclaims an aged corrupt claim but protects a fresh one', async () => {
    const claimPath = `${lockPath}.reclaim`
    await mkdir(dirname(lockPath), { recursive: true })
    await writeFile(claimPath, '{broken', 'utf8')

    const fresh = await captureAsyncBusinessError(acquireFileLock(lockPath))
    expect(fresh.code).toBe('LOCKED')

    const old = new Date(Date.now() - 60_000)
    await utimes(claimPath, old, old)
    const lock = await acquireFileLock(lockPath)
    await lock.release()
    expect(existsSync(lockPath)).toBe(false)
  })

  it('does not let a fresh reclaim claim coexist with a new acquirer', async () => {
    const claimPath = `${lockPath}.reclaim`
    await mkdir(dirname(lockPath), { recursive: true })
    await writeFile(
      claimPath,
      JSON.stringify({
        pid: process.pid,
        token: 'live-claim',
        createdAt: new Date().toISOString()
      }),
      'utf8'
    )

    const error = await captureAsyncBusinessError(acquireFileLock(lockPath))
    expect(error.code).toBe('LOCKED')

    await rm(claimPath, { force: true })
    await expect(acquireFileLock(lockPath)).resolves.toMatchObject({ path: lockPath })
  })

  it('releases without throwing when the owned payload was corrupted or removed', async () => {
    const lock = await acquireFileLock(lockPath)
    await writeFile(lockPath, '{broken', 'utf8')
    await expect(lock.release()).resolves.toBeUndefined()
    await writeFile(lockPath, '', 'utf8')
    const second = await acquireFileLock(lockPath)
    await writeFile(lockPath, '', 'utf8')
    await expect(second.release()).resolves.toBeUndefined()
    await rm(lockPath, { force: true })
    await expect(second.release()).resolves.toBeUndefined()
  })

  it('keeps a fresh lock whose process is alive and fails with LOCKED', async () => {
    await writeLockFile({
      pid: process.pid,
      token: 'live-token',
      createdAt: new Date().toISOString()
    })

    const error = await captureAsyncBusinessError(
      acquireFileLock(lockPath, { staleAfterMs: 60_000, isProcessAlive: () => true })
    )
    expect(error.code).toBe('LOCKED')
    expect((await readLockPayload()).token).toBe('live-token')
  })
})

describe('game process identity', () => {
  it('records gamePid without changing the owner token or purpose', async () => {
    const lock = await acquireFileLock(lockPath, { purpose: 'game-launch' })
    try {
      await lock.recordGameProcess(777)
      const payload = await readLockPayload()
      expect(payload).toMatchObject({ pid: process.pid, purpose: 'game-launch', gamePid: 777 })
      expect(payload.token.length).toBeGreaterThan(0)
    } finally {
      await lock.release()
    }
    expect(existsSync(lockPath)).toBe(false)
  })

  it('ignores recordGameProcess after release instead of recreating the lock', async () => {
    const lock = await acquireFileLock(lockPath)
    await lock.release()
    await lock.recordGameProcess(777)
    expect(existsSync(lockPath)).toBe(false)
  })

  it('keeps a lock whose game process lives even if the launcher pid is dead and the lock is old', async () => {
    await writeLockFile({
      pid: 111_111,
      gamePid: 222_222,
      token: 'game-running',
      createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    })

    const error = await captureAsyncBusinessError(
      acquireFileLock(lockPath, {
        staleAfterMs: 1_000,
        isProcessAlive: (pid) => pid === 222_222
      })
    )
    expect(error.code).toBe('LOCKED')
    expect((await readLockPayload()).token).toBe('game-running')
  })

  it('reclaims a game lock once the game process is dead even if the launcher pid is alive', async () => {
    await writeLockFile({
      pid: process.pid,
      gamePid: 222_222,
      token: 'game-dead',
      createdAt: new Date().toISOString()
    })

    const lock = await acquireFileLock(lockPath, {
      staleAfterMs: 60_000,
      isProcessAlive: (pid) => pid !== 222_222
    })
    try {
      expect((await readLockPayload()).token).not.toBe('game-dead')
    } finally {
      await lock.release()
    }
  })
})

describe('withFileLock', () => {
  it('releases the lock after success and after a failure', async () => {
    await expect(
      withFileLock(lockPath, async () => {
        expect(existsSync(lockPath)).toBe(true)
        return 42
      })
    ).resolves.toBe(42)
    expect(existsSync(lockPath)).toBe(false)

    await expect(
      withFileLock(lockPath, async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    expect(existsSync(lockPath)).toBe(false)
  })
})
