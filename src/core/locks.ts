import { randomUUID } from 'node:crypto'
import {
  link,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import { dirname } from 'node:path'
import { businessError } from '../shared/errors'

interface LockPayload {
  pid: number
  token: string
  createdAt: string
  purpose?: string
  gamePid?: number
  quarantined?: boolean
  quarantinePids?: number[]
  quarantineProcessGroup?: number
}

export interface FileLockOptions {
  staleAfterMs?: number
  isProcessAlive?: (pid: number) => boolean
  isProcessGroupAlive?: (group: number) => boolean
  purpose?: string
}

const EEXIST = 'EEXIST'
const ENOENT = 'ENOENT'

export class FileLock {
  private released = false

  constructor(
    readonly path: string,
    readonly token: string
  ) {}

  async recordGameProcess(gamePid: number): Promise<void> {
    if (this.released || !Number.isInteger(gamePid) || gamePid <= 0) return
    await this.updatePayload((payload) => ({ ...payload, gamePid }))
  }

  /**
   * Persists the unconfirmed-termination state into the lock itself so a
   * quarantine marker write failure cannot let the lock age out while an
   * orphaned installer tree is still alive.
   */
  async markTerminationUnconfirmed(pids: number[], processGroup?: number): Promise<void> {
    if (this.released) return
    await this.updatePayload((payload) => ({
      ...payload,
      quarantined: true,
      quarantinePids: pids.filter((pid) => Number.isInteger(pid) && pid > 0),
      ...(processGroup !== undefined && Number.isInteger(processGroup) && processGroup > 0
        ? { quarantineProcessGroup: processGroup }
        : {})
    }))
  }

  async release(): Promise<void> {
    if (this.released) return
    this.released = true
    await this.releaseOwnedLock()
  }

  private async updatePayload(change: (payload: LockPayload) => LockPayload): Promise<void> {
    let payload: LockPayload
    try {
      payload = JSON.parse(await readFile(this.path, 'utf8')) as LockPayload
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === ENOENT) return
      throw error
    }
    if (payload.token !== this.token) return
    const temporary = `${this.path}.${this.token}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(change(payload)), {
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

  private async releaseOwnedLock(): Promise<void> {
    try {
      const payload = JSON.parse(await readFile(this.path, 'utf8')) as Partial<LockPayload>
      if (payload.token === this.token) await unlink(this.path)
    } catch {
      // A missing or partially written lock is not owned by this instance.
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

function defaultIsProcessGroupAlive(group: number): boolean {
  if (process.platform === 'win32') return false
  if (!Number.isInteger(group) || group <= 0) return false
  try {
    process.kill(-group, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function processGroupAlive(group: number, isGroupAlive: (group: number) => boolean): boolean {
  return process.platform !== 'win32' && Number.isInteger(group) && group > 0
    ? isGroupAlive(group)
    : false
}

async function publishExclusive(lockPath: string, payload: LockPayload): Promise<boolean> {
  const temporary = `${lockPath}.${process.pid}-${randomUUID()}.tmp`
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(temporary, 'wx', 0o600)
    await handle.writeFile(JSON.stringify(payload), 'utf8')
    await handle.sync()
  } finally {
    await handle?.close().catch(() => undefined)
  }
  try {
    // link() publishes the complete payload atomically: readers never observe
    // the empty window that open('wx') followed by write would create.
    await link(temporary, lockPath)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === EEXIST) return false
    // Filesystems without hardlink support still need a fallback; open('wx')
    // is exclusive but exposes a short empty window that isStalePayload treats
    // as reclaimable, so a contender cannot be locked out by a crash here.
    let fallback: Awaited<ReturnType<typeof open>> | undefined
    try {
      fallback = await open(lockPath, 'wx', 0o600)
    } catch (fallbackError) {
      if ((fallbackError as NodeJS.ErrnoException).code === EEXIST) return false
      throw fallbackError
    }
    try {
      await fallback.writeFile(JSON.stringify(payload), 'utf8')
      await fallback.sync()
      return true
    } catch (writeError) {
      await unlink(lockPath).catch(() => undefined)
      throw writeError
    } finally {
      await fallback.close().catch(() => undefined)
    }
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

async function readPayload(lockPath: string): Promise<LockPayload | undefined> {
  try {
    return JSON.parse(await readFile(lockPath, 'utf8')) as LockPayload
  } catch {
    return undefined
  }
}

function isStalePayload(
  payload: LockPayload | undefined,
  staleAfterMs: number,
  isAlive: (pid: number) => boolean,
  isGroupAlive: (group: number) => boolean
): boolean {
  if (!payload || typeof payload !== 'object') return true
  // A game-launch lock outlives the launcher when the desktop restarts, so
  // the game process, not the launcher pid or lock age, decides liveness.
  if (typeof payload.gamePid === 'number' && payload.gamePid > 0) {
    return !isAlive(payload.gamePid)
  }
  if (payload.quarantined === true) {
    const pids = Array.isArray(payload.quarantinePids) ? payload.quarantinePids : []
    if (pids.some((pid) => Number.isInteger(pid) && pid > 0 && isAlive(pid))) return false
    if (process.platform === 'win32') {
      // Windows has no portable group probe; at least one recorded pid is
      // required to prove the orphan tree gone.
      return pids.length > 0
    }
    const group = payload.quarantineProcessGroup
    if (typeof group !== 'number' || !Number.isInteger(group) || group <= 0) {
      // A POSIX group that was never recorded cannot prove a same-group
      // descendant gone, even when every recorded pid is dead.
      return false
    }
    return !processGroupAlive(group, isGroupAlive)
  }
  const createdAt =
    typeof payload.createdAt === 'string' ? Date.parse(payload.createdAt) : Number.NaN
  const age = Date.now() - createdAt
  if (!Number.isFinite(age) || age > staleAfterMs) return true
  if (typeof payload.pid !== 'number' || !isAlive(payload.pid)) return true
  return false
}

function claimPathFor(lockPath: string): string {
  return `${lockPath}.reclaim`
}

function claimPayload(): LockPayload {
  return {
    pid: process.pid,
    token: randomUUID(),
    createdAt: new Date().toISOString(),
    purpose: 'lock-reclaim'
  }
}

async function releaseClaim(lockPath: string, claim: LockPayload): Promise<void> {
  try {
    const current = JSON.parse(await readFile(lockPath, 'utf8')) as Partial<LockPayload>
    if (current.token === claim.token) await unlink(lockPath)
  } catch {
    // The claim vanished or was replaced after a stale recovery.
  }
}

/**
 * Every acquirer holds the short-lived reclaim claim while inspecting and
 * publishing the target lock. This makes stale/corrupt cleanup atomic with
 * respect to other publishers: a fresh lock observed under a claim is live,
 * never a half-published file, and no contender can publish between the
 * stale read and the unlink.
 */
async function acquireClaim(
  claimPath: string,
  lockPath: string,
  isAlive: (pid: number) => boolean,
  isGroupAlive: (group: number) => boolean
): Promise<LockPayload> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const claim = claimPayload()
    if (await publishExclusive(claimPath, claim)) return claim
    const current = await readPayload(claimPath)
    if (!current) {
      let info
      try {
        info = await lstat(claimPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === ENOENT) {
          // The holder released between our publication attempt and reread.
          continue
        }
        throw error
      }
      if (info.isSymbolicLink()) {
        // A real claim is never a symlink; a dangling one only deadlocks.
        await unlink(claimPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== ENOENT) throw error
        })
        continue
      }
      // Claims are published atomically, so unparseable content is damaged,
      // not in progress. Only a short-aged damaged claim is reclaimable;
      // recent damage stays LOCKED rather than racing a live contender.
      if (Date.now() - info.mtimeMs <= 5_000) {
        throw businessError('LOCKED', { context: { lock: lockPath } })
      }
      await unlink(claimPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== ENOENT) throw error
      })
      continue
    }
    if (!isStalePayload(current, 5_000, isAlive, isGroupAlive)) {
      throw businessError('LOCKED', { context: { lock: lockPath } })
    }
    const reread = await readPayload(claimPath)
    if (reread?.token === current.token) {
      await unlink(claimPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== ENOENT) throw error
      })
    }
  }
  throw businessError('LOCKED', { context: { lock: lockPath } })
}

/**
 * Stale locks are only removed while holding a short-lived reclaim claim.
 * Every acquirer that observes an existing lock must respect that claim.
 */
export async function acquireFileLock(
  lockPath: string,
  options: FileLockOptions = {}
): Promise<FileLock> {
  const staleAfterMs = options.staleAfterMs ?? 15 * 60 * 1000
  const isAlive = options.isProcessAlive ?? defaultIsProcessAlive
  const isGroupAlive = options.isProcessGroupAlive ?? defaultIsProcessGroupAlive
  const token = randomUUID()
  const payload: LockPayload = {
    pid: process.pid,
    token,
    createdAt: new Date().toISOString(),
    purpose: options.purpose
  }
  await mkdir(dirname(lockPath), { recursive: true })
  const claimPath = claimPathFor(lockPath)

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const claim = await acquireClaim(claimPath, lockPath, isAlive, isGroupAlive)
    try {
      let exists = true
      try {
        await stat(lockPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === ENOENT) exists = false
        else throw error
      }
      const existing = exists ? await readPayload(lockPath) : undefined
      if (existing && !isStalePayload(existing, staleAfterMs, isAlive, isGroupAlive)) {
        throw businessError('LOCKED', { context: { lock: lockPath } })
      }
      if (exists) {
        // The target is stale or corrupt. While this claim is held no other
        // acquirer can publish a replacement, so deleting it cannot remove a
        // fresh lock.
        await unlink(lockPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== ENOENT) throw error
        })
      }
      if (await publishExclusive(lockPath, payload)) return new FileLock(lockPath, token)
    } finally {
      await releaseClaim(claimPath, claim)
    }
  }
  throw businessError('LOCKED', { context: { lock: lockPath } })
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
