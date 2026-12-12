import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { launch as launchGameProcess, Version, type ResolvedVersion } from '@xmcl/core'
import type { GameRunSummary, InstanceRecord } from '../../shared/dto'
import { businessError, errorFromUnknown, isBusinessError } from '../../shared/errors'
import { hasControlChars, isAbsolutePath } from '../../shared/paths'
import { PUBLIC_CONFIG } from '../../shared/config'
import type { DataPaths } from '../data/paths'
import { instanceLockPath, instanceMinecraftPathForRoot } from '../data/paths'
import { redactText } from '../diagnostics/redact'
import { currentPlatform, toXmclPlatform } from '../game/vanilla'
import { probeJava, normalizeArch, type SpawnLike } from '../java/detect'
import { readExplicitJavaMajor } from '../java/metadata'
import { resolveRuntimeJavaMajor } from '../java/rules'
import { acquireFileLock, type FileLock } from '../locks'
import { InstanceStore } from '../instances/store'

export interface LaunchCredentials {
  accessToken: string
  clientToken: string
  profile: { id: string; name: string }
  userType?: 'mojang' | 'msa'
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
  store?: InstanceStore
  onUpdate?: (summary: GameRunSummary) => void
  spawnImpl?: SpawnLike
  probeJavaImpl?: typeof probeJava
  onError?: (error: unknown) => void
}

const MAX_OUTPUT_LINES = 80
const MAX_OUTPUT_LINE_LENGTH = 500
const MAX_PENDING_OUTPUT = 64 * 1024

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
  private readonly outputBuffers = new Map<string, { pending: string; discarding: boolean }>()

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

    const store = this.options.store ?? new InstanceStore(paths)
    const committed = await store.get(instance.id)
    const minecraftDir = instanceMinecraftPathForRoot(
      await store.rootPathFor(committed.rootId),
      instance.id
    )
    try {
      await access(minecraftDir)
    } catch {
      throw businessError('INSTANCE_INVALID', { message: '实例内容不完整，请重新安装。' })
    }

    const versionId = committed.loader.versionId
    const platform = toXmclPlatform(currentPlatform())
    let resolved: ResolvedVersion
    try {
      resolved = await Version.parse(paths.gameDir, versionId, platform)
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
    const requiredMajor = resolveRuntimeJavaMajor(
      committed.minecraftVersion,
      await readExplicitJavaMajor(paths.gameDir, versionId),
      committed.runtimeJavaMajor
    )
    if (requiredMajor === undefined) {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: '无法确定该实例所需的 Java 版本，请重新安装或手动指定运行环境。',
        context: { reason: 'java-version-unknown', versionId }
      })
    }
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

    await this.preflightFiles(paths.gameDir, resolved)
    const yggdrasilAgent = request.yggdrasilAgent
      ? {
          jar: request.yggdrasilAgent.jar,
          server: await this.preflightAgent(request.yggdrasilAgent)
        }
      : undefined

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
        version: resolved,
        platform,
        gameProfile: { id: request.credentials.profile.id, name: request.credentials.profile.name },
        accessToken: request.credentials.accessToken,
        // @xmcl/core types lag behind the launcher spec, which allows 'msa'.
        userType: (request.credentials.userType ?? 'mojang') as 'mojang' | 'legacy',
        launcherName: PUBLIC_CONFIG.app.name,
        minMemory: request.memory.minMb,
        maxMemory: request.memory.maxMb,
        ...(yggdrasilAgent ? { yggdrasilAgent } : {}),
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
    let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined
    const onStdout = (chunk: Buffer | string): void => {
      this.consumeOutput(summary, 'stdout', chunk.toString())
    }
    const onStderr = (chunk: Buffer | string): void => {
      this.consumeOutput(summary, 'stderr', chunk.toString())
    }
    const detach = (): void => {
      child.stdout?.removeListener('data', onStdout)
      child.stderr?.removeListener('data', onStderr)
      child.removeListener('error', onError)
      child.removeListener('exit', onExit)
      child.removeListener('close', onClose)
    }
    const finalize = (
      state: GameRunSummary['state'],
      error?: GameRunSummary['error'],
      code?: number | null,
      signal?: string | null
    ): void => {
      if (settled) return
      settled = true
      detach()
      summary.state = state
      summary.exitedAt = new Date().toISOString()
      if (code !== undefined && code !== null) summary.exitCode = code
      if (signal) summary.signal = signal
      if (error) summary.error = error
      this.flushOutput(summary)
      summary.lastOutput = [...(summary.lastOutput ?? [])]
      this.activeByInstance.delete(summary.instanceId)
      void this.safeRelease(lock)
      this.emit(summary)
    }
    const onError = (error: Error): void => {
      finalize('failed', businessError('LAUNCH_SPAWN_FAILED', { context: { reason: error.name } }))
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      // 'close' (not 'exit') is the terminal event: it fires after stdout and
      // stderr are drained, so the final lines are neither lost nor left in a
      // buffer that survives the run.
      exitInfo = { code, signal }
    }
    const onClose = (code: number | null, signal: NodeJS.Signals | null): void => {
      const finalCode = code ?? exitInfo?.code ?? null
      const finalSignal = signal ?? exitInfo?.signal ?? null
      if (finalCode === 0 && !finalSignal) {
        finalize('exited', undefined, finalCode, undefined)
      } else {
        finalize(
          'failed',
          businessError('GAME_CRASHED', {
            context: { exitCode: finalCode ?? -1, signal: finalSignal ?? 'none' }
          }),
          finalCode,
          finalSignal ?? undefined
        )
      }
    }

    child.stdout?.on('data', onStdout)
    child.stderr?.on('data', onStderr)
    child.once('error', onError)
    child.once('exit', onExit)
    child.once('close', onClose)
  }

  private consumeOutput(summary: GameRunSummary, stream: 'stdout' | 'stderr', chunk: string): void {
    const key = `${summary.runId}:${stream}`
    const state = this.outputBuffers.get(key) ?? { pending: '', discarding: false }
    let incoming = chunk
    if (state.discarding) {
      // The remainder of an over-long line is dropped until a newline; only
      // the already-redacted prefix was kept for display.
      const newline = incoming.indexOf('\n')
      if (newline === -1) {
        this.outputBuffers.set(key, state)
        return
      }
      incoming = incoming.slice(newline + 1)
      state.discarding = false
    }
    const parts = (state.pending + incoming).split(/\r?\n/)
    const pending = parts.pop() ?? ''
    state.pending = pending
    if (pending.length > MAX_PENDING_OUTPUT) {
      // Redact the complete line before truncating it for display; a cut JSON
      // value would otherwise dodge the quoted-value matcher.
      this.appendLines(summary, [...parts, pending])
      state.pending = ''
      state.discarding = true
    } else if (parts.length > 0) {
      this.appendLines(summary, parts)
    }
    this.outputBuffers.set(key, state)
  }

  private flushOutput(summary: GameRunSummary): void {
    for (const stream of ['stdout', 'stderr'] as const) {
      const key = `${summary.runId}:${stream}`
      const state = this.outputBuffers.get(key)
      this.outputBuffers.delete(key)
      if (state && !state.discarding && state.pending) {
        this.appendLines(summary, [state.pending])
      }
    }
  }

  private appendLines(summary: GameRunSummary, lines: readonly string[]): void {
    const rendered = lines
      .map((line) => redactText(line).slice(0, MAX_OUTPUT_LINE_LENGTH))
      .filter((line) => line.length > 0)
    if (rendered.length === 0) return
    const output = [...(summary.lastOutput ?? []), ...rendered]
    summary.lastOutput = output.slice(-MAX_OUTPUT_LINES)
  }

  private async preflightFiles(gameRoot: string, resolved: ResolvedVersion): Promise<void> {
    const clientJar = join(
      gameRoot,
      'versions',
      resolved.minecraftVersion,
      `${resolved.minecraftVersion}.jar`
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

  private async preflightAgent(agent: YggdrasilAgentOptions): Promise<string> {
    if (
      typeof agent.jar !== 'string' ||
      agent.jar.length === 0 ||
      hasControlChars(agent.jar) ||
      !isAbsolutePath(agent.jar) ||
      // The agent option is passed as -javaagent:<jar>=<server>; a separator
      // inside the jar path would shift the server value.
      agent.jar.includes('=')
    ) {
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
      if (typeof agent.server !== 'string' || hasControlChars(agent.server)) throw new Error()
      url = new URL(agent.server)
    } catch {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: '认证服务地址无效。',
        context: { reason: 'agent-endpoint' }
      })
    }
    if (url.protocol !== 'https:') {
      throw businessError('LAUNCH_PRECHECK_FAILED', {
        message: '认证服务地址必须使用 HTTPS。',
        context: { reason: 'agent-endpoint' }
      })
    }
    // Pass the parser-normalized form (whitespace trimmed, canonical escaping)
    // to the JVM; the raw user string must not reach the javaagent argument.
    return url.toString()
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
