import { spawn } from 'node:child_process'
import { access, readdir, readFile, stat } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { JavaCandidate, JavaScanResult } from '../../shared/dto'
import { businessError } from '../../shared/errors'
import { isJavaExecutablePath, isSafeJavaPathInput, isSafeRelativePath } from '../../shared/paths'
import { isWithin } from '../fs/paths'

export interface JavaInfo {
  path: string
  version: string
  major: number
  arch: string
  vendor?: string
}

export interface ProcessOutput {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export type SpawnLike = typeof spawn

export function normalizeArch(raw: string): string {
  const value = raw.trim().toLowerCase()
  if (value === 'x86_64' || value === 'amd64' || value === 'x64') return 'x64'
  if (value === 'aarch64' || value === 'arm64') return 'arm64'
  if (value === 'x86' || value === 'i386' || value === 'i686') return 'x86'
  return value
}

export function parseJavaVersionString(raw: string): number | undefined {
  const match = /^(?:1\.)?(\d+)/.exec(raw.trim())
  if (!match) return undefined
  const first = Number(match[1])
  if (raw.trim().startsWith('1.') && match[1] === '1') {
    const second = /^1\.(\d+)/.exec(raw.trim())
    return second ? Number(second[1]) : first
  }
  return first
}

export interface ParsedJavaProbe {
  version: string
  major: number
  arch?: string
  vendor?: string
}

export function parseJavaProbeOutput(stdout: string, stderr: string): ParsedJavaProbe | undefined {
  const output = `${stdout}\n${stderr}`
  const versionMatch = /(?:openjdk|java) version "([^"]+)"/i.exec(output)
  const propertyVersion = /^\s*java\.version\s*=\s*(.+)$/m.exec(output)
  const versionText = versionMatch?.[1] ?? propertyVersion?.[1]?.trim()
  if (!versionText) return undefined
  const major = parseJavaVersionString(versionText)
  if (major === undefined) return undefined
  const archProperty = /^\s*os\.arch\s*=\s*(.+)$/m.exec(output)
  const vendorProperty = /^\s*java\.vendor\s*=\s*(.+)$/m.exec(output)
  const vendorMatch =
    /(Temurin|AdoptOpenJDK|OpenJDK|Zulu|Microsoft|GraalVM|Corretto|Dragonwell)/i.exec(output)
  return {
    version: versionText,
    major,
    ...(archProperty ? { arch: normalizeArch(archProperty[1]) } : {}),
    ...(vendorProperty
      ? { vendor: vendorProperty[1].trim() }
      : vendorMatch
        ? { vendor: vendorMatch[1] }
        : {})
  }
}

export function runJavaProcess(
  executable: string,
  args: string[],
  options: { spawnImpl?: SpawnLike; timeoutMs?: number } = {}
): Promise<ProcessOutput> {
  const spawnImpl = options.spawnImpl ?? spawn
  const timeoutMs = options.timeoutMs ?? 5000
  return new Promise((resolvePromise, reject) => {
    let child: ReturnType<SpawnLike>
    try {
      child = spawnImpl(executable, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false
      })
    } catch (error) {
      reject(businessError('JAVA_PROBE_FAILED', { context: { reason: (error as Error).name } }))
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    const finish = (code: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr, timedOut })
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 131_072) stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 131_072) stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(
        businessError('JAVA_PROBE_FAILED', {
          context: { reason: (error as NodeJS.ErrnoException).code ?? error.name }
        })
      )
    })
    child.on('close', (code) => finish(code))
  })
}

export async function probeJava(
  executable: string,
  options: { spawnImpl?: SpawnLike; timeoutMs?: number } = {}
): Promise<JavaInfo> {
  const result = await runJavaProcess(
    executable,
    ['-XshowSettings:properties', '-version'],
    options
  )
  if (result.timedOut) {
    throw businessError('JAVA_PROBE_FAILED', {
      message: 'Java 探测超时。',
      context: { path: executable }
    })
  }
  const parsed = parseJavaProbeOutput(result.stdout, result.stderr)
  if (!parsed) {
    throw businessError('JAVA_PROBE_FAILED', {
      context: { path: executable, exitCode: result.code ?? -1 }
    })
  }
  return {
    path: executable,
    version: parsed.version,
    major: parsed.major,
    arch: parsed.arch ?? 'unknown',
    ...(parsed.vendor ? { vendor: parsed.vendor } : {})
  }
}

async function canExecute(filePath: string): Promise<boolean> {
  try {
    await access(filePath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
    const info = await stat(filePath)
    return info.isFile()
  } catch {
    return false
  }
}

async function listDirectories(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(directory, entry.name))
  } catch {
    return []
  }
}

function executableName(): string {
  return process.platform === 'win32' ? 'java.exe' : 'java'
}

export async function resolveJavaExecutable(candidate: string): Promise<string | undefined> {
  if (!isSafeJavaPathInput(candidate)) return undefined
  const binary = executableName()
  if (isJavaExecutablePath(candidate) && (await canExecute(candidate))) return candidate
  const homeBinary = join(candidate, 'bin', binary)
  if (await canExecute(homeBinary)) return homeBinary
  return undefined
}

async function pathCandidates(pathValue: string | undefined): Promise<string[]> {
  if (!pathValue) return []
  const separator = process.platform === 'win32' ? ';' : ':'
  const result: string[] = []
  for (const directory of pathValue.split(separator)) {
    if (!directory) continue
    const binary = join(directory, executableName())
    if (await canExecute(binary)) result.push(binary)
  }
  return result
}

async function commonCandidates(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): Promise<string[]> {
  const directories: string[] = []
  if (platform === 'darwin') {
    const jvmRoots = [
      '/Library/Java/JavaVirtualMachines',
      join(homedir(), 'Library/Java/JavaVirtualMachines')
    ]
    for (const root of jvmRoots) {
      for (const jvm of await listDirectories(root)) {
        directories.push(join(jvm, 'Contents/Home'))
      }
    }
    for (const root of ['/opt/homebrew/opt', '/usr/local/opt']) {
      for (const entry of await listDirectories(root)) {
        if (entry.toLowerCase().includes('openjdk')) directories.push(entry)
      }
    }
  } else if (platform === 'linux') {
    for (const root of ['/usr/lib/jvm', '/usr/java', '/opt/java']) {
      for (const entry of await listDirectories(root)) directories.push(entry)
    }
  } else if (platform === 'win32') {
    const roots = [env['ProgramFiles'], env['ProgramW6432'], env['ProgramFiles(x86)']].filter(
      (value): value is string => Boolean(value)
    )
    for (const root of roots) {
      for (const group of ['Eclipse Adoptium', 'Java', 'Microsoft', 'Zulu']) {
        for (const entry of await listDirectories(join(root, group))) directories.push(entry)
      }
    }
    if (env['LOCALAPPDATA']) {
      for (const entry of await listDirectories(
        join(env['LOCALAPPDATA'], 'Programs', 'Eclipse Adoptium')
      )) {
        directories.push(entry)
      }
    }
  }
  const binaries: string[] = []
  for (const directory of directories) {
    const binary = join(directory, 'bin', executableName())
    if (await canExecute(binary)) binaries.push(binary)
  }
  return binaries
}

export interface ManagedRuntimeRecord {
  id: string
  binaryPath: string
  version: string
  major: number
  arch: string
}

export interface ScanJavaOptions {
  requiredMajor: number
  systemArch?: string
  manualPath?: string
  javaHome?: string | undefined
  pathEnv?: string | undefined
  managedRuntimesRoot?: string
  spawnImpl?: SpawnLike
  timeoutMs?: number
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
}

interface SourcedPath {
  path: string
  source: JavaCandidate['source']
  managedRuntimeId?: string
}

export async function scanJava(options: ScanJavaOptions): Promise<JavaScanResult> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const systemArch = normalizeArch(options.systemArch ?? process.arch)
  const collected: SourcedPath[] = []
  const seen = new Set<string>()
  const add = (entry: SourcedPath): void => {
    const key = platform === 'win32' ? entry.path.toLowerCase() : entry.path
    if (!seen.has(key)) {
      seen.add(key)
      collected.push(entry)
    }
  }

  if (options.manualPath) {
    if (!isSafeJavaPathInput(options.manualPath)) {
      throw businessError('INVALID_INPUT', { context: { field: 'java.path' } })
    }
    const executable = await resolveJavaExecutable(options.manualPath)
    if (executable) add({ path: executable, source: 'manual' })
  }

  const javaHome = options.javaHome ?? env['JAVA_HOME']
  if (javaHome && isSafeJavaPathInput(javaHome)) {
    const executable = await resolveJavaExecutable(javaHome)
    if (executable) add({ path: executable, source: 'java-home' })
  }

  for (const binary of await pathCandidates(options.pathEnv ?? env['PATH'])) {
    add({ path: binary, source: 'path' })
  }

  for (const binary of await commonCandidates(platform, env)) {
    add({ path: binary, source: 'common' })
  }

  if (options.managedRuntimesRoot) {
    const runtimesRoot = resolve(options.managedRuntimesRoot)
    for (const runtimeDir of await listDirectories(options.managedRuntimesRoot)) {
      const resolvedRuntimeDir = resolve(runtimeDir)
      if (resolvedRuntimeDir !== runtimesRoot && isWithin(runtimesRoot, resolvedRuntimeDir)) {
        const recordPath = join(runtimeDir, 'runtime.json')
        try {
          const record = JSON.parse(
            await readFile(recordPath, 'utf8')
          ) as Partial<ManagedRuntimeRecord>
          if (record.binaryPath && isSafeRelativePath(record.binaryPath)) {
            const binary = join(runtimeDir, record.binaryPath)
            if (isWithin(runtimeDir, binary) && (await canExecute(binary))) {
              add({
                path: binary,
                source: 'managed',
                managedRuntimeId: record.id ?? runtimeDir.split(/[\\/]/).pop()
              })
              continue
            }
          }
        } catch {
          // Fall through to probing the runtime directory.
        }
        const binary = join(runtimeDir, 'bin', executableName())
        if (await canExecute(binary)) {
          add({
            path: binary,
            source: 'managed',
            managedRuntimeId: runtimeDir.split(/[\\/]/).pop()
          })
        }
      }
    }
  }

  const candidates: JavaCandidate[] = []
  for (const entry of collected) {
    try {
      const info = await probeJava(entry.path, {
        spawnImpl: options.spawnImpl,
        timeoutMs: options.timeoutMs
      })
      const compatible = info.major === options.requiredMajor && info.arch === systemArch
      let issue: string | undefined
      if (!compatible) {
        if (info.major !== options.requiredMajor) {
          issue = `需要 Java ${options.requiredMajor}，当前为 ${info.major}。`
        } else if (info.arch !== systemArch) {
          issue = `Java 架构为 ${info.arch}，与系统 ${systemArch} 不一致。`
        }
      }
      candidates.push({
        path: info.path,
        version: info.version,
        major: info.major,
        arch: info.arch,
        ...(info.vendor ? { vendor: info.vendor } : {}),
        source: entry.source,
        ...(entry.managedRuntimeId ? { managedRuntimeId: entry.managedRuntimeId } : {}),
        compatible,
        ...(issue ? { issue } : {})
      })
    } catch {
      // Unreadable candidate paths are skipped; a missing Java is reported by the caller.
    }
  }

  const selected = candidates.find((candidate) => candidate.compatible)
  return {
    candidates,
    ...(selected ? { selected } : {}),
    requiredMajor: options.requiredMajor,
    systemArch
  }
}

export function findCompatibleJava(scan: JavaScanResult): JavaCandidate {
  if (scan.selected) return scan.selected
  if (scan.candidates.length === 0) throw businessError('JAVA_NOT_FOUND')
  throw businessError('JAVA_INCOMPATIBLE', {
    context: { requiredMajor: scan.requiredMajor, systemArch: scan.systemArch }
  })
}
