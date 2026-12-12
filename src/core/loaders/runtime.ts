import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createNodeInstallRuntime } from '@xmcl/installer'
import type {
  InstallFile,
  InstallMaterializeOperation,
  InstallRuntime,
  JavaCommand
} from '@xmcl/installer'
import type { DownloadStrategy } from '../../shared/dto'
import { businessError, errorFromUnknown } from '../../shared/errors'
import { redactText } from '../diagnostics/redact'
import type {
  DownloadProgressUpdate,
  DownloadRequest,
  DownloadSourceId
} from '../download/downloader'
import { downloadFiles } from '../download/downloader'
import { mirrorUrlFor } from '../download/mirror'
import { hashFile } from '../fs/hash'
import { writeJsonAtomic } from '../fs/atomic'
import { isWithin } from '../fs/paths'
import type { SpawnLike } from '../java/detect'
import { fetchWithinDeadline, MetadataTimeoutError } from '../game/vanilla'
import type { LoaderInstallContext } from './types'

const STRONG_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{128})$/i
const SIDECAR_MAX_BYTES = 4096
const MAX_OUTPUT_CHARS = 16 * 1024
const DEFAULT_JAVA_TIMEOUT_MS = 10 * 60 * 1000
const TERMINATION_ESCALATION_MS = 2000
const TERMINATION_CONFIRM_TIMEOUT_MS = 30_000
const TERMINATION_CONFIRM_POLL_MS = 100

export const LOADER_TERMINATION_QUARANTINE_FILE = '.loader-install-quarantine.json'

export interface LoaderTerminationOptions {
  /** Grace period between the group SIGTERM and the group SIGKILL escalation. */
  escalationMs?: number
  /** How long to wait for process-group termination confirmation before quarantining. */
  confirmTimeoutMs?: number
  /** Poll interval used to probe whether the process group is gone. */
  confirmPollMs?: number
  /** Test seam; defaults to the host platform. */
  platform?: NodeJS.Platform
  /** Test seam for signaling; receives a negative pid for process groups. */
  signalProcess?: (pid: number, signal: NodeJS.Signals) => void
}

export interface LoaderTerminationQuarantine {
  schemaVersion: 1
  reason: 'termination-unconfirmed'
  createdAt: string
  platform: NodeJS.Platform
  pids: number[]
  processGroup?: number
  lockPath?: string
  lockToken?: string
  minecraftVersion?: string
  loaderVersion?: string
}

export interface LoaderRuntimeOptions {
  gameRoot: string
  minecraftVersion?: string
  loaderVersion?: string
  downloadRoot: string
  strategy: DownloadStrategy
  mirrorBase: string | null
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  javaTimeoutMs?: number
  downloadTimeoutMs?: number
  spawnImpl?: SpawnLike
  termination?: LoaderTerminationOptions
  onProgress?: (update: DownloadProgressUpdate) => void
  log?: (event: string, fields?: Record<string, unknown>) => void
}

function strongChecksum(
  file: InstallFile
): { algorithm: 'sha1' | 'sha256' | 'sha512'; value: string } | undefined {
  const checksum = file.checksum
  if (!checksum || !STRONG_HASH.test(checksum.value)) return undefined
  const algorithm = checksum.algorithm.toLowerCase()
  if (algorithm !== 'sha1' && algorithm !== 'sha256' && algorithm !== 'sha512') return undefined
  return { algorithm, value: checksum.value.toLowerCase() }
}

function httpsUrls(urls: readonly string[]): string[] {
  const result: string[] = []
  for (const candidate of urls) {
    try {
      const url = new URL(candidate)
      if (url.protocol === 'https:') result.push(url.toString())
    } catch {
      // Ignore malformed URLs; a request without a trusted HTTPS source is rejected.
    }
  }
  return [...new Set(result)]
}

async function fetchSidecarChecksum(
  fetchImpl: typeof fetch,
  url: string,
  signal: AbortSignal | undefined,
  timeoutMs: number
): Promise<{ algorithm: 'sha1' | 'sha256'; value: string } | undefined> {
  for (const [suffix, algorithm, pattern] of [
    ['.sha1', 'sha1', /^[0-9a-f]{40}/i],
    ['.sha256', 'sha256', /^[0-9a-f]{64}/i]
  ] as const) {
    if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    try {
      const response = await fetchWithinDeadline(
        fetchImpl,
        `${url}${suffix}`,
        timeoutMs,
        signal,
        SIDECAR_MAX_BYTES
      )
      if (!response.ok) continue
      const match = pattern.exec(response.text.trim())
      if (match) return { algorithm, value: match[0].toLowerCase() }
    } catch (error) {
      if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
      if (error instanceof MetadataTimeoutError) continue
    }
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const KNOWN_PLATFORMS = new Set<string>([
  'aix',
  'android',
  'cygwin',
  'darwin',
  'freebsd',
  'haiku',
  'linux',
  'netbsd',
  'openbsd',
  'sunos',
  'win32'
])

const INVALID_PLATFORM = 'invalid' as NodeJS.Platform

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid === 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function loaderTerminationQuarantinePath(gameRoot: string): string {
  return join(gameRoot, LOADER_TERMINATION_QUARANTINE_FILE)
}

export function isLoaderTerminationQuarantineActive(record: LoaderTerminationQuarantine): boolean {
  if (record.pids.length === 0) return true
  // The marker's platform is untrusted JSON. Recovery decisions follow the
  // current platform only; an unknown or foreign marker stays active so it
  // cannot unlock a directory written by a different platform.
  if (!KNOWN_PLATFORMS.has(record.platform) || record.platform !== process.platform) return true
  if (record.pids.some((pid) => processAlive(pid))) return true
  // The recorded pids only cover direct children. On POSIX a descendant that
  // inherited the detached leader's process group can survive the leader, so
  // keep the quarantine active while the group still exists. A marker without
  // a valid group cannot prove such a descendant gone, so it fails closed.
  // Windows has no portable group probe; it stays pids-only.
  if (process.platform === 'win32') return false
  const group = record.processGroup
  if (typeof group !== 'number' || !Number.isInteger(group) || group <= 0) return true
  return processAlive(-group)
}

export async function persistLoaderTerminationQuarantine(
  gameRoot: string,
  record: LoaderTerminationQuarantine
): Promise<string> {
  const path = loaderTerminationQuarantinePath(gameRoot)
  await writeJsonAtomic(path, record)
  return path
}

export async function readLoaderTerminationQuarantine(
  gameRoot: string
): Promise<LoaderTerminationQuarantine | undefined> {
  const path = loaderTerminationQuarantinePath(gameRoot)
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    parsed = undefined
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.pids)) {
    // A corrupt marker cannot prove the orphan is gone, so keep it active.
    return {
      schemaVersion: 1,
      reason: 'termination-unconfirmed',
      createdAt: '',
      platform: process.platform,
      pids: []
    }
  }
  const pids = parsed.pids.filter(
    (pid): pid is number => typeof pid === 'number' && Number.isInteger(pid) && pid > 0
  )
  return {
    schemaVersion: 1,
    reason: 'termination-unconfirmed',
    createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : '',
    platform:
      typeof parsed.platform === 'string' ? (parsed.platform as NodeJS.Platform) : INVALID_PLATFORM,
    pids,
    ...(typeof parsed.processGroup === 'number' &&
    Number.isInteger(parsed.processGroup) &&
    parsed.processGroup > 0
      ? { processGroup: parsed.processGroup }
      : {}),
    ...(typeof parsed.lockPath === 'string' && parsed.lockPath.length > 0
      ? { lockPath: parsed.lockPath }
      : {}),
    ...(typeof parsed.lockToken === 'string' && parsed.lockToken.length > 0
      ? { lockToken: parsed.lockToken }
      : {}),
    ...(typeof parsed.minecraftVersion === 'string'
      ? { minecraftVersion: parsed.minecraftVersion }
      : {}),
    ...(typeof parsed.loaderVersion === 'string' ? { loaderVersion: parsed.loaderVersion } : {})
  }
}

function sameQuarantineRecord(
  current: LoaderTerminationQuarantine,
  expected: LoaderTerminationQuarantine
): boolean {
  return (
    current.createdAt === expected.createdAt &&
    current.platform === expected.platform &&
    current.pids.join(',') === expected.pids.join(',') &&
    (current.processGroup ?? 0) === (expected.processGroup ?? 0) &&
    (current.lockPath ?? '') === (expected.lockPath ?? '') &&
    (current.lockToken ?? '') === (expected.lockToken ?? '')
  )
}

export async function clearLoaderTerminationQuarantine(
  gameRoot: string,
  expected?: LoaderTerminationQuarantine
): Promise<void> {
  if (!expected) {
    await rm(loaderTerminationQuarantinePath(gameRoot), { force: true })
    return
  }
  let current: LoaderTerminationQuarantine | undefined
  try {
    current = await readLoaderTerminationQuarantine(gameRoot)
  } catch {
    return
  }
  if (!current || !sameQuarantineRecord(current, expected)) return
  await rm(loaderTerminationQuarantinePath(gameRoot), { force: true })
}

export function createLoaderRuntime(context: LoaderInstallContext): LoaderRuntime {
  return new LoaderRuntime({
    gameRoot: context.gameRoot,
    minecraftVersion: context.minecraftVersion,
    loaderVersion: context.loaderVersion,
    downloadRoot: context.downloadRoot,
    strategy: context.strategy,
    mirrorBase: context.mirrorBase,
    ...(context.signal ? { signal: context.signal } : {}),
    ...(context.fetchImpl ? { fetchImpl: context.fetchImpl } : {}),
    ...(context.javaTimeoutMs !== undefined ? { javaTimeoutMs: context.javaTimeoutMs } : {}),
    ...(context.downloadTimeoutMs !== undefined
      ? { downloadTimeoutMs: context.downloadTimeoutMs }
      : {}),
    ...(context.spawnImpl ? { spawnImpl: context.spawnImpl } : {}),
    ...(context.onProgress ? { onProgress: context.onProgress } : {}),
    ...(context.log ? { log: context.log } : {})
  })
}

export class LoaderRuntime implements InstallRuntime {
  readonly sources = new Set<DownloadSourceId>()
  private readonly countedPaths = new Set<string>()
  private readonly node: InstallRuntime
  private fileCount = 0

  constructor(private readonly options: LoaderRuntimeOptions) {
    this.node = createNodeInstallRuntime({ signal: options.signal })
  }

  get stats(): { fileCount: number; sources: DownloadSourceId[] } {
    return { fileCount: this.fileCount, sources: [...this.sources] }
  }

  private assertInside(candidate: string, field: string): void {
    if (!isWithin(this.options.gameRoot, candidate)) {
      throw businessError('PACK_PATH_UNSAFE', {
        message: '加载器安装尝试写入游戏目录之外的路径。',
        context: { field, path: candidate }
      })
    }
  }

  private assertNotCancelled(): void {
    if (this.options.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
  }

  async stat(candidate: string): Promise<{ size: number; mtimeMs: number } | undefined> {
    this.assertInside(candidate, 'stat')
    return this.node.stat(candidate)
  }

  async checksum(candidate: string, algorithm: string): Promise<string> {
    this.assertInside(candidate, 'checksum')
    const normalized = algorithm.toLowerCase()
    if (normalized !== 'sha1' && normalized !== 'sha256' && normalized !== 'sha512') {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: '安装校验使用了不支持的哈希算法。',
        context: { algorithm }
      })
    }
    return hashFile(candidate, normalized)
  }

  private async existingInstallFileValid(
    file: InstallFile,
    checksum: ReturnType<typeof strongChecksum>
  ): Promise<boolean> {
    if (file.replace) return false
    const info = await this.stat(file.path)
    if (!info || !info.size) return false
    if (checksum) {
      try {
        return (await hashFile(file.path, checksum.algorithm)) === checksum.value
      } catch {
        return false
      }
    }
    if (typeof file.size === 'number' && file.size > 0) {
      if (info.size !== file.size) return false
      if (file.validator) {
        try {
          return await this.node.validate(file.path, file.validator)
        } catch {
          return false
        }
      }
      return false
    }
    // Locally produced artifacts (for example merged Forge repositories) come
    // without a hash or size. A structurally valid archive is the only signal
    // available; without it the file is re-downloaded and verified by sidecar.
    if (file.validator) {
      try {
        return await this.node.validate(file.path, file.validator)
      } catch {
        return false
      }
    }
    return false
  }

  async download(files: InstallFile[]): Promise<void> {
    if (files.length === 0) return
    this.assertNotCancelled()
    const requests: DownloadRequest[] = []
    for (const file of files) {
      this.assertInside(file.path, 'download')
      let checksum = strongChecksum(file)
      if (await this.existingInstallFileValid(file, checksum)) {
        this.sources.add('cache')
        if (!this.countedPaths.has(file.path)) {
          this.countedPaths.add(file.path)
          this.fileCount += 1
        }
        continue
      }
      const official = httpsUrls(file.urls)
      if (official.length === 0) {
        throw businessError('DOWNLOAD_FAILED', {
          message: '安装文件缺少可信 HTTPS 下载地址，已拒绝下载。',
          context: { file: file.path }
        })
      }
      if (!checksum) {
        for (const url of official) {
          checksum = (await fetchSidecarChecksum(
            this.options.fetchImpl ?? fetch,
            url,
            this.options.signal,
            this.options.downloadTimeoutMs ?? 30_000
          )) as typeof checksum
          if (checksum) break
        }
      }
      if (!checksum) {
        throw businessError('DOWNLOAD_FAILED', {
          message: '安装文件缺少可验证的强校验值，已拒绝下载。',
          context: { file: file.path }
        })
      }
      if (file.replace) {
        await rm(file.path, { recursive: true, force: true })
      }
      const mirrors = official
        .map((url) => mirrorUrlFor(url, this.options.mirrorBase))
        .filter((url): url is string => Boolean(url))
      requests.push({
        id: file.path,
        destination: file.path,
        sources: { official, mirror: mirrors },
        expected: {
          ...(typeof file.size === 'number' && file.size > 0 ? { size: file.size } : {}),
          [checksum.algorithm]: checksum.value
        },
        cache: {
          root: this.options.downloadRoot,
          key: `${checksum.algorithm}-${checksum.value}`
        }
      })
      if (!this.countedPaths.has(file.path)) {
        this.countedPaths.add(file.path)
        this.fileCount += 1
      }
    }
    const outcomes = await downloadFiles(requests, {
      strategy: this.options.strategy,
      ...(this.options.signal ? { signal: this.options.signal } : {}),
      ...(this.options.fetchImpl ? { fetchImpl: this.options.fetchImpl } : {}),
      ...(this.options.downloadTimeoutMs !== undefined
        ? { timeoutMs: this.options.downloadTimeoutMs }
        : {}),
      ...(this.options.onProgress ? { onProgress: this.options.onProgress } : {})
    })
    for (const outcome of outcomes) this.sources.add(outcome.source)
  }

  async java(command: JavaCommand): Promise<void> {
    this.assertNotCancelled()
    const cwd = command.cwd ?? this.options.gameRoot
    this.assertInside(cwd, 'java.cwd')
    if (typeof command.executable !== 'string' || command.executable.length === 0) {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: '加载器安装处理器缺少 Java 可执行文件。',
        context: { reason: 'processor-java' }
      })
    }
    const spawnImpl = this.options.spawnImpl ?? spawn
    const timeoutMs = this.options.javaTimeoutMs ?? DEFAULT_JAVA_TIMEOUT_MS
    const termination = this.options.termination
    const terminationPlatform = termination?.platform ?? process.platform
    const escalationMs = Math.max(0, termination?.escalationMs ?? TERMINATION_ESCALATION_MS)
    const confirmTimeoutMs = Math.max(
      1,
      termination?.confirmTimeoutMs ?? TERMINATION_CONFIRM_TIMEOUT_MS
    )
    const confirmPollMs = Math.max(10, termination?.confirmPollMs ?? TERMINATION_CONFIRM_POLL_MS)
    const signalProcess =
      termination?.signalProcess ??
      ((pid: number, signal: NodeJS.Signals): void => {
        process.kill(pid, signal)
      })
    let child: ChildProcess
    try {
      child = spawnImpl(command.executable, command.args, {
        cwd,
        env: command.env ? { ...process.env, ...command.env } : process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        ...(process.platform === 'win32' ? {} : { detached: true })
      } as SpawnOptions)
    } catch (error) {
      throw errorFromUnknown(error, 'LOADER_INSTALL_FAILED')
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false
      let terminationError: ReturnType<typeof businessError> | undefined
      let spawnError: ReturnType<typeof errorFromUnknown> | undefined
      let output = ''
      let javaTimer: NodeJS.Timeout | undefined
      let spawnErrorTimer: NodeJS.Timeout | undefined
      let confirmationTimer: NodeJS.Timeout | undefined
      let escalationTimer: NodeJS.Timeout | undefined
      let pollTimer: NodeJS.Timeout | undefined
      let childClosed = false
      let taskkillSucceeded = false
      let taskkillFallbackAttempted = false
      const append = (chunk: Buffer | string): void => {
        output = (output + chunk.toString()).slice(-MAX_OUTPUT_CHARS)
      }
      const cleanup = (): void => {
        if (javaTimer) clearTimeout(javaTimer)
        if (spawnErrorTimer) clearTimeout(spawnErrorTimer)
        if (confirmationTimer) clearTimeout(confirmationTimer)
        if (escalationTimer) clearTimeout(escalationTimer)
        if (pollTimer) clearTimeout(pollTimer)
        this.options.signal?.removeEventListener('abort', onAbort)
        child.removeListener('error', onError)
        child.removeListener('exit', onExit)
        child.removeListener('close', onClose)
        child.stdout?.removeListener('data', append)
        child.stderr?.removeListener('data', append)
      }
      const finish = (error?: unknown): void => {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve()
      }
      const sendSignal = (pid: number, sig: NodeJS.Signals): boolean => {
        try {
          signalProcess(pid, sig)
          return true
        } catch {
          // The process or group may already be gone.
          return false
        }
      }
      const terminationConfirmed = (): boolean => {
        const pid = child.pid
        if (!pid) return true
        if (terminationPlatform === 'win32') {
          // Windows has no portable process-group probe. A successful
          // taskkill /T /F plus the direct child closing is the strongest
          // confirmation available; a failed taskkill must quarantine.
          return taskkillSucceeded && childClosed
        }
        return childClosed && !processAlive(-pid) && !processAlive(pid)
      }
      const maybeFinishTermination = (): void => {
        if (settled || !terminationError) return
        if (terminationConfirmed()) finish(terminationError)
      }
      const escalate = (): void => {
        const pid = child.pid
        if (!pid || settled || terminationConfirmed()) return
        if (terminationPlatform === 'win32') {
          sendSignal(pid, 'SIGKILL')
        } else if (!sendSignal(-pid, 'SIGKILL')) {
          sendSignal(pid, 'SIGKILL')
        }
        maybeFinishTermination()
      }
      const startPolling = (): void => {
        const tick = (): void => {
          if (settled || !terminationError) return
          if (terminationConfirmed()) {
            finish(terminationError)
            return
          }
          pollTimer = setTimeout(tick, confirmPollMs)
          pollTimer.unref?.()
        }
        pollTimer = setTimeout(tick, confirmPollMs)
        pollTimer.unref?.()
      }
      const fallbackDirectKill = (): void => {
        if (taskkillFallbackAttempted) return
        taskkillFallbackAttempted = true
        const pid = child.pid
        if (pid) sendSignal(pid, 'SIGTERM')
      }
      const requestWindowsTreeKill = (pid: number): void => {
        let killer: ChildProcess
        try {
          killer = spawnImpl('taskkill', ['/pid', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore'
          })
        } catch {
          fallbackDirectKill()
          return
        }
        killer.once('error', fallbackDirectKill)
        killer.once('exit', (code) => {
          // taskkill reports 128 when the target pid has already exited. That
          // is a confirmed absence, not a failed tree kill; the caller still
          // requires the direct child to have closed.
          if (code === 0 || code === 128) taskkillSucceeded = true
          else fallbackDirectKill()
          maybeFinishTermination()
        })
      }
      const quarantineRecord = (): LoaderTerminationQuarantine => {
        const pid = child.pid
        const pids = typeof pid === 'number' && pid > 0 ? [pid] : []
        return {
          schemaVersion: 1,
          reason: 'termination-unconfirmed',
          createdAt: new Date().toISOString(),
          platform: terminationPlatform,
          pids,
          ...(typeof pid === 'number' && pid > 0 ? { processGroup: pid } : {}),
          ...(this.options.minecraftVersion
            ? { minecraftVersion: this.options.minecraftVersion }
            : {}),
          ...(this.options.loaderVersion ? { loaderVersion: this.options.loaderVersion } : {})
        }
      }
      const handleUnconfirmed = async (): Promise<void> => {
        if (settled) return
        // A final SIGKILL attempt covers configurations where the confirmation
        // deadline is shorter than the escalation grace period.
        escalate()
        const record = quarantineRecord()
        let marker: string | undefined
        try {
          marker = await persistLoaderTerminationQuarantine(this.options.gameRoot, record)
        } catch (error) {
          this.options.log?.('loader.runtime.quarantine-write-failed', {
            reason: error instanceof Error ? error.name : 'unknown'
          })
        }
        if (settled || terminationConfirmed()) {
          // Termination may have been confirmed while the marker was being
          // written; removing this exact marker avoids a false quarantine.
          if (marker) {
            await clearLoaderTerminationQuarantine(this.options.gameRoot, record).catch(() => {
              this.options.log?.('loader.runtime.quarantine-clear-failed', {
                reason: 'confirmed-late'
              })
            })
          }
          if (!settled) finish(terminationError)
          return
        }
        this.options.log?.('loader.runtime.termination-unconfirmed', {
          pids: record.pids,
          processGroup: record.processGroup ?? null,
          platform: terminationPlatform,
          marker: marker ?? null
        })
        finish(
          businessError('LOADER_INSTALL_FAILED', {
            message: '加载器安装处理器在终止后仍未确认退出，已隔离游戏目录并阻止安装重试。',
            context: {
              reason: 'termination-unconfirmed',
              pids: record.pids.join(','),
              processGroup: record.processGroup ?? 0,
              platform: terminationPlatform,
              marker: marker ?? ''
            }
          })
        )
      }
      const requestTermination = (error: ReturnType<typeof businessError>): void => {
        if (terminationError) return
        terminationError = error
        if (javaTimer) {
          clearTimeout(javaTimer)
          javaTimer = undefined
        }
        const pid = child.pid
        if (!pid) {
          finish(error)
          return
        }
        if (terminationPlatform === 'win32') {
          requestWindowsTreeKill(pid)
        } else if (!sendSignal(-pid, 'SIGTERM')) {
          sendSignal(pid, 'SIGTERM')
        }
        escalationTimer = setTimeout(escalate, escalationMs)
        escalationTimer.unref?.()
        confirmationTimer = setTimeout(() => {
          void handleUnconfirmed()
        }, confirmTimeoutMs)
        confirmationTimer.unref?.()
        startPolling()
        maybeFinishTermination()
      }
      const onAbort = (): void => {
        requestTermination(businessError('DOWNLOAD_CANCELLED'))
      }
      const onError = (error: Error): void => {
        spawnError = errorFromUnknown(error, 'LOADER_INSTALL_FAILED')
        if (!child.pid) {
          finish(spawnError)
        } else if (!terminationError) {
          spawnErrorTimer ??= setTimeout(() => finish(spawnError), 5000)
          spawnErrorTimer.unref?.()
        }
      }
      const onExit = (): void => {
        if (terminationError) maybeFinishTermination()
      }
      const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
        childClosed = true
        if (terminationError) {
          // The direct child is gone, but a descendant may still hold the
          // process group open; only finish once the whole group is confirmed.
          maybeFinishTermination()
          return
        }
        if (spawnError) {
          finish(spawnError)
          return
        }
        if (code === 0) {
          finish()
          return
        }
        finish(
          businessError('LOADER_INSTALL_FAILED', {
            message: '加载器安装处理器执行失败。',
            context: {
              reason: 'processor-exit',
              exitCode: code ?? -1,
              signal: signal ?? 'none',
              output: redactText(output).slice(-2000)
            }
          })
        )
      }
      child.stdout?.on('data', append)
      child.stderr?.on('data', append)
      child.once('error', onError)
      child.once('exit', onExit)
      child.once('close', onClose)
      javaTimer = setTimeout(() => {
        requestTermination(
          businessError('LOADER_INSTALL_FAILED', {
            message: '加载器安装处理器执行超时，已终止。',
            context: { reason: 'processor-timeout', timeoutMs }
          })
        )
      }, timeoutMs)
      javaTimer.unref?.()
      this.options.signal?.addEventListener('abort', onAbort, { once: true })
      if (this.options.signal?.aborted) onAbort()
    })
    this.assertNotCancelled()
  }

  async materialize(operations: InstallMaterializeOperation[]): Promise<{
    commit(): Promise<void>
    rollback(): Promise<void>
  }> {
    this.assertNotCancelled()
    for (const operation of operations) {
      this.assertInside(operation.path, `materialize.${operation.type}`)
      if (operation.type === 'copy' || operation.type === 'link') {
        this.assertInside(operation.source, `materialize.${operation.type}.source`)
      } else if (operation.type === 'extract') {
        this.assertInside(operation.archive, 'materialize.extract.archive')
      } else if (operation.type === 'merge-zip') {
        for (const archive of operation.archives) {
          this.assertInside(archive, 'materialize.merge-zip.archive')
        }
      } else if (operation.type === 'extract-archive') {
        this.assertInside(operation.archive, 'materialize.extract-archive.archive')
      }
    }
    const transaction = await this.node.materialize(operations)
    return {
      commit: async () => {
        if (this.options.signal?.aborted) {
          await transaction.rollback().catch(() => undefined)
          throw businessError('DOWNLOAD_CANCELLED')
        }
        await transaction.commit()
      },
      rollback: transaction.rollback
    }
  }

  async remove(paths: string[]): Promise<void> {
    for (const path of paths) this.assertInside(path, 'remove')
    await this.node.remove(paths)
  }

  async validate(path: string, validator: 'file' | 'zip' | 'json'): Promise<boolean> {
    this.assertInside(path, 'validate')
    return this.node.validate(path, validator)
  }

  async size(path: string): Promise<number | undefined> {
    try {
      const info = await stat(path)
      return info.isFile() ? info.size : undefined
    } catch {
      return undefined
    }
  }
}
