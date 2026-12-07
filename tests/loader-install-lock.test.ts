import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDataPaths, loaderInstallLockPath, type DataPaths } from '../src/core/data/paths'
import { withLoaderInstallLock } from '../src/core/loaders/install'
import {
  loaderTerminationQuarantinePath,
  persistLoaderTerminationQuarantine,
  readLoaderTerminationQuarantine
} from '../src/core/loaders/runtime'
import { businessError } from '../src/shared/errors'

let root: string
let paths: DataPaths
const trackedGroups: number[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-loader-lock-'))
  paths = createDataPaths(root)
})

afterEach(async () => {
  for (const group of trackedGroups.splice(0)) {
    try {
      process.kill(-group, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  await rm(root, { recursive: true, force: true })
})

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise<void>((resolve) => child.once('close', () => resolve()))
  if (child.pid === undefined) throw new Error('child has no pid')
  return child.pid
}

function terminationUnconfirmed(
  options: { pids?: number[]; processGroup?: number } = {}
): ReturnType<typeof businessError> {
  const pids = options.pids ?? [process.pid]
  return businessError('LOADER_INSTALL_FAILED', {
    context: {
      reason: 'termination-unconfirmed',
      pids: pids.join(','),
      processGroup: options.processGroup ?? process.pid,
      platform: process.platform
    }
  })
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function waitUntil(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return
    await sleep(25)
  }
  throw new Error(`timed out waiting for ${label}`)
}

const GROUP_LEADER_SCRIPT = `
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const child = spawn(process.execPath, ['-e', process.env.XAUAT_GRANDCHILD], { stdio: 'ignore' })
fs.writeFileSync(process.env.XAUAT_PIDFILE, String(child.pid))
setTimeout(() => process.exit(0), 100)
`

const GROUP_DESCENDANT_SCRIPT = `
process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
`

async function spawnSameGroupDescendant(): Promise<{
  leaderPid: number
  descendantPid: number
}> {
  const pidFile = join(root, 'group-descendant.pid')
  const leader = spawn(process.execPath, ['-e', GROUP_LEADER_SCRIPT], {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      XAUAT_PIDFILE: pidFile,
      XAUAT_GRANDCHILD: GROUP_DESCENDANT_SCRIPT
    }
  })
  const leaderPid = leader.pid
  if (leaderPid === undefined) throw new Error('group leader has no pid')
  trackedGroups.push(leaderPid)
  await new Promise<void>((resolve, reject) => {
    leader.once('exit', () => resolve())
    leader.once('error', reject)
  })
  const descendantPid = Number((await readFile(pidFile, 'utf8')).trim())
  if (!Number.isInteger(descendantPid) || descendantPid <= 0) {
    throw new Error('descendant pid file was invalid')
  }
  await waitUntil(() => processAlive(-leaderPid), 'process group liveness')
  return { leaderPid, descendantPid }
}

describe('withLoaderInstallLock', () => {
  it('serializes one game/loader version and allows different versions', async () => {
    let releaseFirst: () => void = () => undefined
    let markStarted: () => void = () => undefined
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const held = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const first = withLoaderInstallLock(paths, 'fabric', '1.20.1', '0.16.9', async () => {
      markStarted()
      await held
      return 'first'
    })
    await started

    const lockPath = loaderInstallLockPath(paths, 'fabric', '1.20.1', '0.16.9')
    expect(existsSync(lockPath)).toBe(true)
    await expect(
      withLoaderInstallLock(paths, 'fabric', '1.20.1', '0.16.9', async () => 'second')
    ).rejects.toMatchObject({ code: 'LOCKED' })

    await expect(
      withLoaderInstallLock(paths, 'quilt', '1.20.1', '0.16.9', async () => 'quilt')
    ).resolves.toBe('quilt')
    await expect(
      withLoaderInstallLock(paths, 'fabric', '1.20.1', '0.15.0', async () => 'other')
    ).resolves.toBe('other')

    releaseFirst()
    await expect(first).resolves.toBe('first')
    expect(existsSync(lockPath)).toBe(false)
    await expect(
      withLoaderInstallLock(paths, 'fabric', '1.20.1', '0.16.9', async () => 'after')
    ).resolves.toBe('after')
  })

  it('keeps the lock and blocks retry when termination is unconfirmed', async () => {
    const lockPath = loaderInstallLockPath(paths, 'forge', '1.20.1', '47.2.0')

    await expect(
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
        throw terminationUnconfirmed()
      })
    ).rejects.toMatchObject({
      code: 'LOADER_INSTALL_FAILED',
      context: { reason: 'termination-quarantined', pids: String(process.pid) }
    })

    expect(existsSync(lockPath)).toBe(true)
    expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(true)

    let retried = false
    await expect(
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
        retried = true
        return 'retry'
      })
    ).rejects.toMatchObject({
      code: 'LOADER_INSTALL_FAILED',
      context: { reason: 'termination-quarantined' }
    })
    expect(retried).toBe(false)
  })

  it.runIf(process.platform !== 'win32')(
    'reports degraded isolation when the quarantine marker cannot be persisted',
    async () => {
      const lockPath = loaderInstallLockPath(paths, 'forge', '1.20.1', '47.2.0')
      await mkdir(paths.gameDir, { recursive: true })
      await chmod(paths.gameDir, 0o555)
      try {
        await expect(
          withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
            throw terminationUnconfirmed()
          })
        ).rejects.toMatchObject({
          code: 'LOADER_INSTALL_FAILED',
          context: {
            reason: 'termination-quarantine-unpersisted',
            lockState: 'ok',
            markerState: 'failed'
          }
        })
      } finally {
        await chmod(paths.gameDir, 0o755)
      }

      expect(existsSync(lockPath)).toBe(true)
      expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(false)
      const payload = JSON.parse(await readFile(lockPath, 'utf8')) as {
        quarantined?: boolean
        quarantinePids?: number[]
      }
      expect(payload.quarantined).toBe(true)
      expect(payload.quarantinePids).toContain(process.pid)
      let retried = false
      await expect(
        withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
          retried = true
          return 'retry'
        })
      ).rejects.toMatchObject({ code: 'LOCKED' })
      expect(retried).toBe(false)
    }
  )

  it('binds the kept lock when the runtime already persisted its marker', async () => {
    const lockPath = loaderInstallLockPath(paths, 'forge', '1.20.1', '47.2.0')
    const runtimeMarker = {
      schemaVersion: 1 as const,
      reason: 'termination-unconfirmed' as const,
      createdAt: new Date().toISOString(),
      platform: process.platform,
      pids: [process.pid],
      ...(process.platform === 'win32' ? {} : { processGroup: process.pid }),
      minecraftVersion: '1.20.1',
      loaderVersion: '47.2.0'
    }
    await expect(
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
        // Mirrors LoaderRuntime: the marker is durable before the rejection.
        await persistLoaderTerminationQuarantine(paths.gameDir, runtimeMarker)
        throw terminationUnconfirmed()
      })
    ).rejects.toMatchObject({
      code: 'LOADER_INSTALL_FAILED',
      context: { reason: 'termination-quarantined' }
    })

    expect(existsSync(lockPath)).toBe(true)
    const marker = await readLoaderTerminationQuarantine(paths.gameDir)
    expect(marker).toMatchObject({
      pids: [process.pid],
      lockPath,
      minecraftVersion: '1.20.1',
      loaderVersion: '47.2.0'
    })
    expect(marker?.lockToken?.length).toBeGreaterThan(0)

    const dead = await deadPid()
    await persistLoaderTerminationQuarantine(paths.gameDir, {
      ...marker!,
      pids: [dead],
      processGroup: dead
    })
    await expect(
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => 'recovered')
    ).resolves.toBe('recovered')
    expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(false)
    expect(existsSync(lockPath)).toBe(false)
  })

  it('does not pin an unrelated lock when another attempt left an active marker', async () => {
    const lockPath = loaderInstallLockPath(paths, 'forge', '1.20.1', '47.2.0')
    await persistLoaderTerminationQuarantine(paths.gameDir, {
      schemaVersion: 1,
      reason: 'termination-unconfirmed',
      createdAt: new Date().toISOString(),
      platform: process.platform,
      pids: [process.pid]
    })

    await expect(
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
        throw new Error('unrelated failure')
      })
    ).rejects.toMatchObject({
      code: 'LOADER_INSTALL_FAILED',
      context: { reason: 'termination-quarantined' }
    })
    expect(existsSync(lockPath)).toBe(false)
    expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(true)
  })

  it.runIf(process.platform !== 'win32')(
    'keeps the quarantine active while a same-group descendant survives the leader',
    async () => {
      const { leaderPid, descendantPid } = await spawnSameGroupDescendant()
      await waitUntil(() => !processAlive(leaderPid), 'leader exit')
      expect(processAlive(descendantPid)).toBe(true)
      expect(processAlive(-leaderPid)).toBe(true)

      const lockPath = loaderInstallLockPath(paths, 'forge', '1.20.1', '47.2.0')
      await expect(
        withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
          throw terminationUnconfirmed({ pids: [leaderPid], processGroup: leaderPid })
        })
      ).rejects.toMatchObject({
        code: 'LOADER_INSTALL_FAILED',
        context: { reason: 'termination-quarantined', pids: String(leaderPid) }
      })
      expect(existsSync(lockPath)).toBe(true)
      expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(true)

      let retried = false
      await expect(
        withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
          retried = true
          return 'retry'
        })
      ).rejects.toMatchObject({
        code: 'LOADER_INSTALL_FAILED',
        context: { reason: 'termination-quarantined' }
      })
      expect(retried).toBe(false)
      expect(existsSync(lockPath)).toBe(true)

      process.kill(-leaderPid, 'SIGKILL')
      await waitUntil(() => !processAlive(-leaderPid), 'process group termination')

      await expect(
        withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => 'recovered')
      ).resolves.toBe('recovered')
      expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(false)
      expect(existsSync(lockPath)).toBe(false)
    }
  )

  it.runIf(process.platform !== 'win32')(
    'fails closed for forged or invalid marker platforms',
    async () => {
      const lockPath = loaderInstallLockPath(paths, 'forge', '1.20.1', '47.2.0')
      await expect(
        withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
          throw terminationUnconfirmed()
        })
      ).rejects.toMatchObject({ context: { reason: 'termination-quarantined' } })
      expect(existsSync(lockPath)).toBe(true)

      for (const platform of ['win32', 'plan9'] as const) {
        await persistLoaderTerminationQuarantine(paths.gameDir, {
          schemaVersion: 1,
          reason: 'termination-unconfirmed',
          createdAt: new Date().toISOString(),
          platform: platform as NodeJS.Platform,
          pids: [await deadPid()]
        })
        let ran = false
        await expect(
          withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
            ran = true
            return 'ran'
          })
        ).rejects.toMatchObject({
          code: 'LOADER_INSTALL_FAILED',
          context: { reason: 'termination-quarantined' }
        })
        expect(ran).toBe(false)
        expect(existsSync(lockPath)).toBe(true)
        expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(true)
      }
    }
  )

  it('serializes quarantine recovery so a second recoverer cannot delete the fresh lock', async () => {
    const lockPath = loaderInstallLockPath(paths, 'forge', '1.20.1', '47.2.0')
    await expect(
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
        throw terminationUnconfirmed()
      })
    ).rejects.toMatchObject({ context: { reason: 'termination-quarantined' } })
    const dead = await deadPid()
    const quarantined = await readLoaderTerminationQuarantine(paths.gameDir)
    if (!quarantined) throw new Error('expected a quarantine marker')
    await persistLoaderTerminationQuarantine(paths.gameDir, {
      ...quarantined,
      createdAt: new Date().toISOString(),
      pids: [dead],
      processGroup: dead
    })

    let entered = 0
    let releaseAction: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      releaseAction = resolve
    })
    const run = (): Promise<string> =>
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
        entered += 1
        await held
        return 'installed'
      })

    const first = run()
    const second = run()
    const outcomes = Promise.allSettled([first, second])

    await waitUntil(() => entered >= 1, 'recovery action entry')
    await sleep(100)
    expect(entered).toBe(1)
    expect(existsSync(lockPath)).toBe(true)
    expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(false)

    releaseAction()
    const settled = await outcomes
    const fulfilled = settled.filter((result) => result.status === 'fulfilled')
    const rejected = settled.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    )
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toMatchObject({ code: 'LOCKED' })
    expect(existsSync(lockPath)).toBe(false)
  })

  it('clears the quarantine and kept lock once the recorded processes are gone', async () => {
    const lockPath = loaderInstallLockPath(paths, 'forge', '1.20.1', '47.2.0')
    await expect(
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => {
        throw terminationUnconfirmed()
      })
    ).rejects.toMatchObject({ context: { reason: 'termination-quarantined' } })
    expect(existsSync(lockPath)).toBe(true)

    const dead = await deadPid()
    const quarantined = await readLoaderTerminationQuarantine(paths.gameDir)
    if (!quarantined) throw new Error('expected a quarantine marker')
    await persistLoaderTerminationQuarantine(paths.gameDir, {
      ...quarantined,
      createdAt: new Date().toISOString(),
      pids: [dead],
      processGroup: dead
    })

    await expect(
      withLoaderInstallLock(paths, 'forge', '1.20.1', '47.2.0', async () => 'recovered')
    ).resolves.toBe('recovered')
    expect(existsSync(loaderTerminationQuarantinePath(paths.gameDir))).toBe(false)
    expect(existsSync(lockPath)).toBe(false)
  })
})
