import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { launch as launchGameProcess, Version, type ResolvedVersion } from '@xmcl/core'
import type { GameRunSummary, InstanceRecord } from '../../shared/dto'
import { businessError, errorFromUnknown, isBusinessError } from '../../shared/errors'
import { PUBLIC_CONFIG } from '../../shared/config'
import type { DataPaths } from '../data/paths'
import { instanceLockPath, instanceMinecraftPath } from '../data/paths'
import { redactText } from '../diagnostics/redact'
import { probeJava, normalizeArch, type SpawnLike } from '../java/detect'
import { acquireFileLock, type FileLock } from '../locks'
import { InstanceStore } from '../instances/store'

export interface LaunchCredentials {
  accessToken: string
  clientToken: string
  profile: { id: string; name: string }
}

export interface YggdrasilAgentOptions {
  jar: string
  server: string
}

export interface LaunchGameRequest {
  instance: InstanceRecord
  java: {
    path: string
    major?: number
  }
  memory: {
    minMb: number
    maxMb: number
  }
  credentials: LaunchCredentials
  yggdrasilAgent?: YggdrasilAgentOptions
}

export interface GameServiceOptions {
  paths: DataPaths
  fallbackJavaMajor?: number
  onUpdate?: (summary: GameRunSummary) => void
  spawnImpl?: SpawnLike
  probeJavaImpl?: typeof probeJava
  onError?: (error: unknown) => void
}

const MAX_OUTPUT_LINES = 80
const MAX_OUTPUT_LINE_LENGTH = 500

function fabricVersionId(instance: InstanceRecord): string {
  return `fabric-loader-${instance.loader.version}-${instance.minecraftVersion}`
}

function cloneSummary(summary: GameRunSummary): GameRunSummary {
  return { ...summary, lastOutput: [...(summary.lastOutput ?? [])] }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export class GameService {
  private readonly runs = new Map<string, GameRunSummary>()
  private readonly activeByInstance = new Map<string, string>()
  private readonly listeners = new Set<(summary: GameRunSummary) => void>()

  constructor(private readonly options: GameServiceOptions) {}

  list(): GameRunSummary[] {
    return [...this.runs.values()]
      .map(cloneSummary)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  get(runId: string): GameRunSummary | undefined {
    const run = this.runs.get(runId)
    return run ? cloneSummary(run) : undefined
  }

  getActive(): GameRunSummary[] {
    return this.list().filter((run) => run.state === 'starting' || run.state === 'running')
  }

  subscribe(listener: (summary: GameRunSummary) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  async launch(request: LaunchGameRequest): Promise<GameRunSummary> {
    const { paths } = this.options
    const instance = request.instance
    if (this.activeByInstance.has(instance.id)) {
      throw businessError('INSTANCE_BUSY', { message: '该实例已在运行中。' })
    }
    if (
      !Number.isInteger(request.memory.minMb) ||
      !Number.isInteger(request.memory.maxMb) ||
      request.memory.minMb <= 0 ||
      request.memory.maxMb < request.memory.minMb
    ) {
      throw businessError('INVALID_INPUT', { context: { field: 'memory' } })
    }
    if (
      typeof request.credentials.accessToken !== 'string' ||
      request.credentials.accessToken.length === 0 ||
      typeof request.credentials.profile?.id !== 'string' ||
      typeof request.credentials.profile?.name !== 'string'
    ) {
      throw businessError('AUTH_SESSION_EXPIRED')
    }

    const store = new InstanceStore(paths)
    const committed = await store.get(instance.id)
    const minecraftDir = instanceMinecraftPath(paths, instance.id)
    try {
      await access(minecraftDir)
    } catch {
      throw businessError('INSTANCE_INVALID', { message: '实例内容不完整，请重新安装。' })
    }

    const versionId = fabricVersionId(committed)
    let resolved: ResolvedVersion
    try {
      resolved = await Version.parse(paths.gameDir, versionId)
    } catch {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: '游戏文件缺失或不完整，请重新安装该实例。',
        context: { reason: 'game-files', versionId }
      })
    }

    let javaInfo
    try {
      javaInfo = await (this.options.probeJavaImpl ?? probeJava)(request.java.path)
    } catch (error) {
      throw errorFromUnknown(error, 'JAVA_PROBE_FAILED')
    }
    const requiredMajor =
      resolved.javaVersion?.majorVersion ??
      this.options.fallbackJavaMajor ??
      PUBLIC_CONFIG.game.requiredJavaMajor
    if (javaInfo.major !== requiredMajor) {
      throw businessError('JAVA_INCOMPATIBLE', {
        message: `该实例需要 Java ${requiredMajor}，当前选择的 Java ${javaInfo.major} 不兼容。`,
        context: { requiredMajor, actualMajor: javaInfo.major, path: javaInfo.path }
      })
    }
    const systemArch = normalizeArch(process.arch)
    if (javaInfo.arch !== 'unknown' && javaInfo.arch !== systemArch) {
      throw businessError('JAVA_INCOMPATIBLE', {
        message: '所选 Java 的架构与当前系统不匹配。',
        context: { expectedArch: systemArch, actualArch: javaInfo.arch, path: javaInfo.path }
      })
    }

    await this.preflightFiles(paths.gameDir, committed, resolved)
    if (request.yggdrasilAgent) await this.preflightAgent(request.yggdrasilAgent)

    const lock = await acquireFileLock(instanceLockPath(paths, instance.id), {
      purpose: 'game-launch'
    })
    const summary: GameRunSummary = {
      runId: randomUUID(),
      instanceId: instance.id,
      state: 'starting',
      startedAt: new Date().toISOString(),
      lastOutput: []
    }
    this.runs.set(summary.runId, summary)
    this.activeByInstance.set(instance.id, summary.runId)
    this.emit(summary)

    let child: ChildProcess
    try {
      child = await launchGameProcess({
        gamePath: minecraftDir,
        resourcePath: paths.gameDir,
        javaPath: javaInfo.path,
        version: resolved.id,
        gameProfile: { id: request.credentials.profile.id, name: request.credentials.profile.name },
        accessToken: request.credentials.accessToken,
        userType: 'mojang',
        launcherName: PUBLIC_CONFIG.app.name,
        minMemory: request.memory.minMb,
        maxMemory: request.memory.maxMb,
        ...(request.yggdrasilAgent
          ? {
              yggdrasilAgent: {
                jar: request.yggdrasilAgent.jar,
                server: request.yggdrasilAgent.server
              }
            }
          : {}),
        spawn: (this.options.spawnImpl ?? spawn) as unknown as (
          command: string,
          args?: ReadonlyArray<string>,
          options?: import('node:child_process').SpawnOptions
        ) => ChildProcess,
        extraExecOption: { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      })
    } catch (error) {
      summary.state = 'failed'
      summary.exitedAt = new Date().toISOString()
      summary.error = this.mapLaunchError(error)
      this.activeByInstance.delete(instance.id)
      await this.safeRelease(lock)
      this.emit(summary)
      throw summary.error
    }

    summary.state = 'running'
    this.emit(summary)
    this.attachProcess(summary, child, lock)
    if (typeof child.pid === 'number') {
      try {
        await lock.recordGameProcess(child.pid)
      } catch (error) {
        // The game is already running; keep the run observable instead of
        // pretending the launch failed, but surface the lock degradation.
        this.options.onError?.(error)
      }
    }
    return cloneSummary(summary)
  }

  private attachProcess(summary: GameRunSummary, child: ChildProcess, lock: FileLock): void {
    let settled = false
    const finalize = (
      state: GameRunSummary['state'],
      error?: GameRunSummary['error'],
      code?: number | null,
      signal?: string | null
    ): void => {
      if (settled) return
      settled = true
      summary.state = state
      summary.exitedAt = new Date().toISOString()
      if (code !== undefined && code !== null) summary.exitCode = code
      if (signal) summary.signal = signal
      if (error) summary.error = error
      summary.lastOutput = [...(summary.lastOutput ?? [])]
      this.activeByInstance.delete(summary.instanceId)
      void this.safeRelease(lock)
      this.emit(summary)
    }

    child.stdout?.on('data', (chunk: Buffer | string) => {
      this.appendOutput(summary, chunk.toString())
    })
    child.stderr?.on('data', (chunk: Buffer | string) => {
      this.appendOutput(summary, chunk.toString())
    })
    child.once('error', (error: Error) => {
      finalize('failed', businessError('LAUNCH_SPAWN_FAILED', { context: { reason: error.name } }))
    })
    child.once('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (code === 0) {
        finalize('exited', undefined, code, signal ?? undefined)
      } else {
        finalize(
          'failed',
          businessError('GAME_CRASHED', {
            context: { exitCode: code ?? -1, signal: signal ?? 'none' }
          }),
          code,
          signal ?? undefined
        )
      }
    })
  }

  private appendOutput(summary: GameRunSummary, chunk: string): void {
    const lines = chunk
      .split(/\r?\n/)
      .map((line) => redactText(line).slice(0, MAX_OUTPUT_LINE_LENGTH))
      .filter((line) => line.length > 0)
    if (lines.length === 0) return
    const output = [...(summary.lastOutput ?? []), ...lines]
    summary.lastOutput = output.slice(-MAX_OUTPUT_LINES)
  }

  private async preflightFiles(
    gameRoot: string,
    instance: InstanceRecord,
    resolved: ResolvedVersion
  ): Promise<void> {
    const clientJar = join(
      gameRoot,
      'versions',
      instance.minecraftVersion,
      `${instance.minecraftVersion}.jar`
    )
    try {
      await access(clientJar)
    } catch {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: '客户端核心文件缺失，请重新安装该实例。',
        context: { reason: 'client-jar' }
      })
    }
    for (const library of resolved.libraries) {
      const path = library.download?.path
      if (!path) continue
      try {
        await access(join(gameRoot, 'libraries', path))
      } catch {
        throw businessError('LAUNCH_PRECHECK_FAILED', {
          message: '游戏运行库缺失，请重新安装该实例。',
          context: { reason: 'library', library: library.name }
        })
      }
    }
  }

  private async preflightAgent(agent: YggdrasilAgentOptions): Promise<void> {
    if (typeof agent.jar !== 'string' || agent.jar.length === 0) {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: '缺少可信 authlib-injector，无法连接社团服务器。',
        context: { reason: 'agent-missing' }
      })
    }
    let info
    try {
      info = await stat(agent.jar)
    } catch {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: 'authlib-injector 文件缺失，请检查配置。',
        context: { reason: 'agent-missing' }
      })
    }
    if (!info.isFile()) {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: 'authlib-injector 文件无效。',
        context: { reason: 'agent-invalid' }
      })
    }
    let url: URL
    try {
      url = new URL(agent.server)
    } catch {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: '认证服务地址无效。',
        context: { reason: 'agent-endpoint' }
      })
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: '认证服务地址协议不受支持。',
        context: { reason: 'agent-endpoint' }
      })
    }
  }

  private mapLaunchError(error: unknown): ReturnType<typeof businessError> {
    if (isBusinessError(error)) return error
    if (isRecord(error) && typeof error.error === 'string') {
      return businessError('LAUNCH_PRECHECK_FAILED', {
        message: '游戏文件检查未通过，请重新安装该实例。',
        context: { reason: error.error }
      })
    }
    return errorFromUnknown(error, 'LAUNCH_SPAWN_FAILED')
  }

  private async safeRelease(lock: FileLock): Promise<void> {
    try {
      await lock.release()
    } catch (error) {
      this.options.onError?.(error)
    }
  }

  private emit(summary: GameRunSummary): void {
    const snapshot = cloneSummary(summary)
    try {
      this.options.onUpdate?.(snapshot)
    } catch (error) {
      this.options.onError?.(error)
    }
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch (error) {
        this.options.onError?.(error)
      }
    }
  }
}
