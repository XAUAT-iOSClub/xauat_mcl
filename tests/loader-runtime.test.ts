import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter, getEventListeners } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { InstallFile, JavaCommand } from '@xmcl/installer'
import type { SpawnLike } from '../src/core/java/detect'
import { currentPlatform } from '../src/core/game/vanilla'
import {
  createLoaderRuntime,
  isLoaderTerminationQuarantineActive,
  LoaderRuntime,
  loaderTerminationQuarantinePath,
  persistLoaderTerminationQuarantine,
  readLoaderTerminationQuarantine
} from '../src/core/loaders/runtime'
import type { BusinessError } from '../src/shared/errors'

const tempRoots: string[] = []
const trackedPids: number[] = []

afterEach(async () => {
  for (const pid of trackedPids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  }
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function tempGameRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'xauat-loader-runtime-'))
  tempRoots.push(root)
  return root
}

interface CapturedSpawn {
  spawnImpl: SpawnLike
  child(): ChildProcess
  exited(): boolean
  closed(): boolean
}

function captureSpawn(options: { abortOnSpawn?: AbortController } = {}): CapturedSpawn {
  let captured: ChildProcess | undefined
  let exited = false
  let closed = false
  const spawnImpl = ((...args: Parameters<SpawnLike>) => {
    const child = spawn(...args)
    captured = child
    child.once('exit', () => {
      exited = true
    })
    child.once('close', () => {
      closed = true
    })
    options.abortOnSpawn?.abort()
    return child
  }) as SpawnLike
  return {
    spawnImpl,
    child: () => {
      if (!captured) throw new Error('child was not spawned')
      return captured
    },
    exited: () => exited,
    closed: () => closed
  }
}

function nodeCommand(script: string): JavaCommand {
  return { executable: process.execPath, args: ['-e', script] }
}

async function captureBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

function runtimeFor(
  gameRoot: string,
  spawnImpl: SpawnLike,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): LoaderRuntime {
  return createLoaderRuntime({
    gameRoot,
    minecraftVersion: '1.20.1',
    loaderVersion: '0.16.9',
    downloadRoot: join(gameRoot, 'downloads'),
    strategy: 'official',
    mirrorBase: null,
    platform: currentPlatform(),
    spawnImpl,
    ...(options.timeoutMs !== undefined ? { javaTimeoutMs: options.timeoutMs } : {}),
    ...(options.signal ? { signal: options.signal } : {})
  })
}

const LONG_RUNNING = 'setInterval(() => undefined, 1000)'

const SIGTERM_IGNORING_CHILD = `
process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
`

const GRANDCHILD_IGNORES_SIGTERM = `
const fs = require('node:fs')
fs.writeFileSync(process.env.XAUAT_PIDFILE, String(process.pid))
process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
`

const PARENT_EXITS_ON_SIGTERM = `
const { spawn } = require('node:child_process')
spawn(process.execPath, ['-e', process.env.XAUAT_GRANDCHILD], { stdio: 'inherit', env: process.env })
setInterval(() => {}, 1000)
`

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForPidFile(path: string): Promise<number> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const pid = Number((await readFile(path, 'utf8')).trim())
      if (Number.isInteger(pid) && pid > 0) return pid
    } catch {
      // not written yet
    }
    await sleep(25)
  }
  throw new Error('pid file was not written')
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', ''])
  await new Promise<void>((resolve, reject) => {
    child.once('close', () => resolve())
    child.once('error', reject)
  })
  if (child.pid === undefined) throw new Error('child has no pid')
  return child.pid
}

function windowsSpawn(
  taskkillExitCode: number,
  onTaskkill: () => void
): { spawnImpl: SpawnLike; child: () => ChildProcess } {
  let spawned: ChildProcess | undefined
  const spawnImpl = ((...args: Parameters<SpawnLike>) => {
    const [command] = args
    if (command === 'taskkill') {
      const killer = new EventEmitter() as unknown as ChildProcess
      setTimeout(() => {
        onTaskkill()
        killer.emit('exit', taskkillExitCode)
      }, 10)
      return killer
    }
    spawned = spawn(...args)
    return spawned
  }) as SpawnLike
  return {
    spawnImpl,
    child: () => {
      if (!spawned) throw new Error('java child was not spawned')
      return spawned
    }
  }
}

describe('LoaderRuntime.java termination confirmation', () => {
  it('keeps the group SIGKILL escalation when the direct child exits first', async () => {
    const gameRoot = await tempGameRoot()
    const controller = new AbortController()
    const runtime = createLoaderRuntime({
      gameRoot,
      minecraftVersion: '1.20.1',
      loaderVersion: '0.16.9',
      downloadRoot: join(gameRoot, 'downloads'),
      strategy: 'official',
      mirrorBase: null,
      platform: currentPlatform(),
      signal: controller.signal,
      javaTimeoutMs: 60_000
    })
    const pidFile = join(gameRoot, 'grandchild.pid')
    const pending = runtime.java({
      executable: process.execPath,
      args: ['-e', PARENT_EXITS_ON_SIGTERM],
      env: {
        ...process.env,
        XAUAT_PIDFILE: pidFile,
        XAUAT_GRANDCHILD: GRANDCHILD_IGNORES_SIGTERM
      }
    })
    const grandchildPid = await waitForPidFile(pidFile)
    trackedPids.push(grandchildPid)
    await sleep(100)

    const startedAt = Date.now()
    controller.abort()
    const error = await captureBusinessError(pending)

    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1900)
    expect(processAlive(grandchildPid)).toBe(false)
  })

  it('quarantines the game root when the process group cannot be confirmed dead', async () => {
    const gameRoot = await tempGameRoot()
    let spawned: ChildProcess | undefined
    const spawnImpl = ((...args: Parameters<SpawnLike>) => {
      spawned = spawn(...args)
      return spawned
    }) as SpawnLike
    const runtime = new LoaderRuntime({
      gameRoot,
      minecraftVersion: '1.20.1',
      loaderVersion: '0.16.9',
      downloadRoot: join(gameRoot, 'downloads'),
      strategy: 'official',
      mirrorBase: null,
      spawnImpl,
      javaTimeoutMs: 100,
      termination: {
        escalationMs: 20,
        confirmTimeoutMs: 250,
        confirmPollMs: 10,
        signalProcess: () => {
          throw new Error('kill denied')
        }
      }
    })

    const error = await captureBusinessError(
      runtime.java({
        executable: process.execPath,
        args: ['-e', SIGTERM_IGNORING_CHILD]
      })
    )

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({
      reason: 'termination-unconfirmed',
      platform: process.platform
    })
    const pid = spawned?.pid
    expect(pid).toBeTypeOf('number')
    trackedPids.push(pid as number)
    expect(processAlive(pid as number)).toBe(true)
    const markerPath = loaderTerminationQuarantinePath(gameRoot)
    expect(error.context?.marker).toBe(markerPath)
    expect(JSON.parse(await readFile(markerPath, 'utf8'))).toMatchObject({
      reason: 'termination-unconfirmed',
      pids: [pid]
    })
  })

  it('checks the taskkill result and falls back to a direct kill on Windows', async () => {
    const gameRoot = await tempGameRoot()
    const controller = new AbortController()
    const signals: Array<{ pid: number; signal: NodeJS.Signals }> = []
    const { spawnImpl, child } = windowsSpawn(1, () => undefined)
    const runtime = new LoaderRuntime({
      gameRoot,
      minecraftVersion: '1.20.1',
      loaderVersion: '0.16.9',
      downloadRoot: join(gameRoot, 'downloads'),
      strategy: 'official',
      mirrorBase: null,
      signal: controller.signal,
      spawnImpl,
      javaTimeoutMs: 60_000,
      termination: {
        platform: 'win32',
        escalationMs: 20,
        confirmTimeoutMs: 250,
        confirmPollMs: 10,
        signalProcess: (pid, signal) => {
          signals.push({ pid, signal })
          throw new Error('kill denied')
        }
      }
    })

    const pending = runtime.java({
      executable: process.execPath,
      args: ['-e', SIGTERM_IGNORING_CHILD]
    })
    await sleep(100)
    controller.abort()
    const error = await captureBusinessError(pending)

    expect(error.context).toMatchObject({
      reason: 'termination-unconfirmed',
      platform: 'win32'
    })
    const pid = child().pid as number
    trackedPids.push(pid)
    expect(processAlive(pid)).toBe(true)
    expect(signals).toEqual(
      expect.arrayContaining([
        { pid, signal: 'SIGTERM' },
        { pid, signal: 'SIGKILL' }
      ])
    )
  })

  it('accepts taskkill success plus child close as Windows confirmation', async () => {
    const gameRoot = await tempGameRoot()
    const controller = new AbortController()
    let spawned: ChildProcess | undefined
    const spawnImpl = ((...args: Parameters<SpawnLike>) => {
      const [command] = args
      if (command === 'taskkill') {
        const killer = new EventEmitter() as unknown as ChildProcess
        setTimeout(() => {
          spawned?.kill('SIGKILL')
          killer.emit('exit', 0)
        }, 10)
        return killer
      }
      spawned = spawn(...args)
      return spawned
    }) as SpawnLike
    const runtime = new LoaderRuntime({
      gameRoot,
      minecraftVersion: '1.20.1',
      loaderVersion: '0.16.9',
      downloadRoot: join(gameRoot, 'downloads'),
      strategy: 'official',
      mirrorBase: null,
      signal: controller.signal,
      spawnImpl,
      javaTimeoutMs: 60_000,
      termination: {
        platform: 'win32',
        escalationMs: 100,
        confirmTimeoutMs: 1000,
        confirmPollMs: 10,
        signalProcess: () => {
          throw new Error('kill denied')
        }
      }
    })

    const pending = runtime.java({
      executable: process.execPath,
      args: ['-e', SIGTERM_IGNORING_CHILD]
    })
    await sleep(50)
    controller.abort()
    const error = await captureBusinessError(pending)

    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    const pid = spawned?.pid as number
    trackedPids.push(pid)
    expect(processAlive(pid)).toBe(false)
  })

  it('accepts taskkill exit 128 when the target pid already exited', async () => {
    const gameRoot = await tempGameRoot()
    const controller = new AbortController()
    const { spawnImpl, child } = windowsSpawn(128, () => {
      child().kill('SIGKILL')
    })
    const runtime = new LoaderRuntime({
      gameRoot,
      minecraftVersion: '1.20.1',
      loaderVersion: '0.16.9',
      downloadRoot: join(gameRoot, 'downloads'),
      strategy: 'official',
      mirrorBase: null,
      signal: controller.signal,
      spawnImpl,
      javaTimeoutMs: 60_000,
      termination: {
        platform: 'win32',
        escalationMs: 100,
        confirmTimeoutMs: 1000,
        confirmPollMs: 10,
        signalProcess: () => {
          throw new Error('kill denied')
        }
      }
    })

    const pending = runtime.java({
      executable: process.execPath,
      args: ['-e', SIGTERM_IGNORING_CHILD]
    })
    await sleep(50)
    controller.abort()
    const error = await captureBusinessError(pending)

    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    const pid = child().pid as number
    trackedPids.push(pid)
    expect(processAlive(pid)).toBe(false)
  })
})

describe('termination quarantine markers', () => {
  it.runIf(process.platform !== 'win32')(
    'fails closed when a POSIX marker has no valid process group',
    async () => {
      const dead = await deadPid()
      const base = {
        schemaVersion: 1 as const,
        reason: 'termination-unconfirmed' as const,
        createdAt: new Date().toISOString(),
        platform: process.platform
      }
      expect(isLoaderTerminationQuarantineActive({ ...base, pids: [dead] })).toBe(true)
      expect(
        isLoaderTerminationQuarantineActive({ ...base, pids: [dead], processGroup: dead })
      ).toBe(false)
      expect(isLoaderTerminationQuarantineActive({ ...base, pids: [] })).toBe(true)
    }
  )

  it('treats corrupt markers and foreign platforms as active', async () => {
    const gameRoot = await tempGameRoot()
    await writeFile(loaderTerminationQuarantinePath(gameRoot), '{not json', 'utf8')
    const corrupt = await readLoaderTerminationQuarantine(gameRoot)
    expect(corrupt).toBeDefined()
    expect(isLoaderTerminationQuarantineActive(corrupt!)).toBe(true)

    const dead = await deadPid()
    expect(
      isLoaderTerminationQuarantineActive({
        schemaVersion: 1,
        reason: 'termination-unconfirmed',
        createdAt: new Date().toISOString(),
        platform: process.platform === 'win32' ? 'linux' : 'win32',
        pids: [dead],
        processGroup: dead
      })
    ).toBe(true)
  })

  it('round-trips the bound lock path and token', async () => {
    const gameRoot = await tempGameRoot()
    const record = {
      schemaVersion: 1 as const,
      reason: 'termination-unconfirmed' as const,
      createdAt: new Date().toISOString(),
      platform: process.platform,
      pids: [await deadPid()],
      ...(process.platform === 'win32' ? {} : { processGroup: await deadPid() }),
      lockPath: join(gameRoot, 'locks', 'fabric.lock'),
      lockToken: 'token-123'
    }
    await persistLoaderTerminationQuarantine(gameRoot, record)
    await expect(readLoaderTerminationQuarantine(gameRoot)).resolves.toMatchObject(record)
  })
})

describe('LoaderRuntime.download local reuse', () => {
  it('reuses a matching local library without fetching a missing sidecar', async () => {
    const gameRoot = await tempGameRoot()
    const filePath = join(gameRoot, 'libraries', 'com', 'example', 'lib', '1.0', 'lib-1.0.jar')
    await mkdir(dirname(filePath), { recursive: true })
    const bytes = Buffer.from(zipSync({ 'test.txt': strToU8('ok') }))
    await writeFile(filePath, bytes)
    const fetchImpl = vi.fn(async () => new Response('unexpected', { status: 500 }))
    const runtime = createLoaderRuntime({
      gameRoot,
      minecraftVersion: '1.20.1',
      loaderVersion: '0.16.9',
      downloadRoot: join(gameRoot, 'downloads'),
      strategy: 'official',
      mirrorBase: null,
      platform: currentPlatform(),
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    await runtime.download([
      {
        path: filePath,
        urls: ['https://fixtures.invalid/lib.jar'],
        size: bytes.length,
        validator: 'zip'
      } satisfies InstallFile
    ])

    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reuses a valid local artifact without size or hash and rejects a corrupted one', async () => {
    const gameRoot = await tempGameRoot()
    const filePath = join(
      gameRoot,
      'libraries',
      'net',
      'example',
      'merged',
      '1.0',
      'merged-1.0.jar'
    )
    await mkdir(dirname(filePath), { recursive: true })
    await writeFile(filePath, Buffer.from(zipSync({ 'test.txt': strToU8('ok') })))
    const fetchImpl = vi.fn(async () => new Response('unexpected', { status: 500 }))
    const runtime = createLoaderRuntime({
      gameRoot,
      minecraftVersion: '1.20.1',
      loaderVersion: '47.2.0',
      downloadRoot: join(gameRoot, 'downloads'),
      strategy: 'official',
      mirrorBase: null,
      platform: currentPlatform(),
      fetchImpl: fetchImpl as unknown as typeof fetch
    })

    await runtime.download([
      {
        path: filePath,
        urls: ['https://fixtures.invalid/merged-1.0.jar'],
        size: -1,
        validator: 'zip'
      } satisfies InstallFile
    ])
    expect(fetchImpl).not.toHaveBeenCalled()

    await writeFile(filePath, 'not-a-zip', 'utf8')
    const error = await captureBusinessError(
      runtime.download([
        {
          path: filePath,
          urls: [],
          size: -1,
          validator: 'zip'
        } satisfies InstallFile
      ])
    )
    expect(error.code).toBe('DOWNLOAD_FAILED')
  })
})

describe('LoaderRuntime.java cancellation', () => {
  it('waits for the process to exit before rejecting a cancellation', async () => {
    const gameRoot = await tempGameRoot()
    const controller = new AbortController()
    const spawned = captureSpawn()
    const runtime = runtimeFor(gameRoot, spawned.spawnImpl, { signal: controller.signal })

    const pending = runtime.java(nodeCommand(LONG_RUNNING))
    setTimeout(() => controller.abort(), 100)
    const error = await captureBusinessError(pending)

    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    expect(spawned.exited()).toBe(true)
    expect(spawned.child().exitCode !== null || spawned.child().signalCode !== null).toBe(true)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('waits for termination confirmation when the abort fires during spawn', async () => {
    const gameRoot = await tempGameRoot()
    const controller = new AbortController()
    const spawned = captureSpawn({ abortOnSpawn: controller })
    const runtime = runtimeFor(gameRoot, spawned.spawnImpl, { signal: controller.signal })

    const error = await captureBusinessError(runtime.java(nodeCommand(LONG_RUNNING)))

    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    expect(spawned.exited()).toBe(true)
    expect(spawned.closed()).toBe(true)
  })

  it('does not reject a timeout until the process exits', async () => {
    const gameRoot = await tempGameRoot()
    const spawned = captureSpawn()
    const runtime = runtimeFor(gameRoot, spawned.spawnImpl, { timeoutMs: 150 })

    const startedAt = Date.now()
    const error = await captureBusinessError(runtime.java(nodeCommand(LONG_RUNNING)))

    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    expect(error.context).toMatchObject({ reason: 'processor-timeout' })
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(140)
    expect(spawned.exited()).toBe(true)
  })

  it('resolves only after stdio is closed on success', async () => {
    const gameRoot = await tempGameRoot()
    const spawned = captureSpawn()
    const runtime = runtimeFor(gameRoot, spawned.spawnImpl)

    await runtime.java(nodeCommand("process.stdout.write('x'.repeat(200000)); process.exit(0)"))

    expect(spawned.exited()).toBe(true)
    expect(spawned.closed()).toBe(true)
  })
})
