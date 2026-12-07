import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { businessError } from '../shared/errors'

interface LockPayload {
  pid: number
  token: string
  createdAt: string
  purpose?: string
  gamePid?: number
}

export interface FileLockOptions {
  staleAfterMs?: number
  isProcessAlive?: (pid: number) => boolean
  purpose?: string
}

export class FileLock {
  private released = false

  constructor(
    readonly path: string,
    private readonly token: string
  ) {}

  async recordGameProcess(gamePid: number): Promise<void> {
    if (this.released || !Number.isInteger(gamePid) || gamePid <= 0) return
    let payload: LockPayload
    try {
      payload = JSON.parse(await readFile(this.path, 'utf8')) as LockPayload
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    if (payload.token !== this.token) return
    const temporary = `${this.path}.${this.token}.tmp`
    try {
      await writeFile(temporary, JSON.stringify({ ...payload, gamePid }), {
        encoding: 'utf8',
        mode: 0o600
      })
      await rename(temporary, this.path)
    } catch (error) {
      await unlink(temporary).catch(() => undefined)
      throw error
    }
    // A release racing this write may already have unlinked the previous lock.
    if (this.released) await this.releaseOwnedLock()
  }

  async release(): Promise<void> {
    if (this.released) return
    this.released = true
    await this.releaseOwnedLock()
  }

  private async releaseOwnedLock(): Promise<void> {
    try {
      const raw = await readFile(this.path, 'utf8')
      const payload = JSON.parse(raw) as Partial<LockPayload>
      if (payload.token === this.token) {
        await unlink(this.path)
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}

function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export async function acquireFileLock(
  lockPath: string,
  options: FileLockOptions = {}
): Promise<FileLock> {
  const staleAfterMs = options.staleAfterMs ?? 15 * 60 * 1000
  const isAlive = options.isProcessAlive ?? defaultIsProcessAlive
  const token = randomUUID()
  const payload: LockPayload = {
    pid: process.pid,
    token,
    createdAt: new Date().toISOString(),
    purpose: options.purpose
  }
  await mkdir(dirname(lockPath), { recursive: true })

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify(payload), 'utf8')
      } finally {
        await handle.close()
      }
      return new FileLock(lockPath, token)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const stale = await isStale(lockPath, staleAfterMs, isAlive)
      if (!stale) {
        throw businessError('LOCKED', { context: { lock: lockPath } })
      }
      await unlink(lockPath).catch(() => undefined)
    }
  }
  throw businessError('LOCKED', { context: { lock: lockPath } })
}

async function isStale(
  lockPath: string,
  staleAfterMs: number,
  isAlive: (pid: number) => boolean
): Promise<boolean> {
  let raw: string
  try {
    raw = await readFile(lockPath, 'utf8')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
  try {
    const payload = JSON.parse(raw) as Partial<LockPayload>
    // A game-launch lock outlives the launcher when the desktop restarts, so
    // the game process, not the launcher pid or lock age, decides liveness.
    if (typeof payload.gamePid === 'number' && payload.gamePid > 0) {
      return !isAlive(payload.gamePid)
    }
    const createdAt =
      typeof payload.createdAt === 'string' ? Date.parse(payload.createdAt) : Number.NaN
    const age = Date.now() - createdAt
    if (!Number.isFinite(age) || age > staleAfterMs) return true
    if (typeof payload.pid !== 'number' || !isAlive(payload.pid)) return true
    return false
  } catch {
    return true
  }
}

export async function withFileLock<T>(
  lockPath: string,
  action: () => Promise<T>,
  options: FileLockOptions = {}
): Promise<T> {
  const lock = await acquireFileLock(lockPath, options)
  try {
    return await action()
  } finally {
    await lock.release()
  }
}
