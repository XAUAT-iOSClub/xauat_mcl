import { randomUUID } from 'node:crypto'
import { readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import type { RootSummary } from '../../shared/dto'
import type { RootRegistration } from '../../shared/dto-capabilities'
import { businessError } from '../../shared/errors'
import { hasControlChars, isUncPath } from '../../shared/paths'
import type { DataPaths } from '../data/paths'
import { rootInstancesDir } from '../data/paths'
import { quarantineFile, readJsonFile, writeJsonAtomic } from '../fs/atomic'

export const DEFAULT_ROOT_ID = '00000000-0000-4000-8000-000000000001'
const ROOTS_SCHEMA_VERSION = 1
const ROOT_NAME_MAX = 60
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface RootsFile {
  schemaVersion: 1
  roots: RootRegistration[]
}

interface RootStoreState {
  roots: RootRegistration[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeComparable(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isSameOrInside(child: string, parent: string): boolean {
  const normalizedChild = normalizeComparable(child)
  const normalizedParent = normalizeComparable(parent)
  if (normalizedChild === normalizedParent) return true
  return normalizedChild.startsWith(normalizedParent.endsWith(sep) ? normalizedParent : `${normalizedParent}${sep}`)
}

function isDangerousRoot(path: string, dataRoot: string): boolean {
  const normalized = normalizeComparable(path)
  const forbidden = new Set<string>()
  forbidden.add(normalizeComparable(homedir()))
  if (process.platform === 'win32') {
    const drive = normalized.slice(0, 2)
    if (/^[a-z]:$/.test(drive)) forbidden.add(drive)
  } else {
    forbidden.add('/')
    for (const entry of ['/etc', '/usr', '/bin', '/sbin', '/boot', '/proc', '/sys', '/dev']) {
      forbidden.add(normalizeComparable(entry))
    }
    if (process.platform === 'darwin') {
      for (const entry of ['/System', '/Library', '/Applications', '/private/etc']) {
        forbidden.add(normalizeComparable(entry))
      }
    }
  }
  if (forbidden.has(normalized)) return true
  // Registering a root inside the launcher's private data directory would
  // mix launcher state with game content and expose tasks/logs as instances.
  const dataRootComparable = normalizeComparable(dataRoot)
  if (normalized !== dataRootComparable && isSameOrInside(normalized, dataRootComparable)) {
    return true
  }
  return false
}

export function validateRootName(value: unknown): string {
  if (typeof value !== 'string') throw businessError('INVALID_INPUT', { context: { field: 'name' } })
  const name = value.trim()
  if (name.length === 0 || name.length > ROOT_NAME_MAX || hasControlChars(name)) {
    throw businessError('INVALID_INPUT', { context: { field: 'name' } })
  }
  return name
}

export function validateRootPathInput(value: unknown): string {
  if (typeof value !== 'string') throw businessError('ROOT_INVALID')
  const candidate = value.trim()
  if (
    candidate.length === 0 ||
    candidate.length > 4096 ||
    hasControlChars(candidate) ||
    isUncPath(candidate) ||
    !isAbsolute(candidate)
  ) {
    throw businessError('ROOT_INVALID')
  }
  return resolve(candidate)
}

function parseRoot(value: unknown): RootRegistration | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.id !== 'string' || !UUID_PATTERN.test(value.id)) return undefined
  if (typeof value.path !== 'string' || value.path.length === 0) return undefined
  if (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > ROOT_NAME_MAX)
    return undefined
  if (value.kind !== 'default' && value.kind !== 'user') return undefined
  if (typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt)))
    return undefined
  if (hasControlChars(value.path) || !isAbsolute(value.path)) return undefined
  return {
    id: value.id,
    path: value.path,
    name: value.name,
    kind: value.kind,
    createdAt: value.createdAt
  }
}

export class RootStore {
  private state?: RootStoreState
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(private readonly paths: DataPaths) {}

  async init(): Promise<void> {
    await this.load()
  }

  private async load(): Promise<RootStoreState> {
    if (this.state) return this.state
    const result = await readJsonFile(this.paths.rootsFile)
    let roots: RootRegistration[] = []
    if (result.ok) {
      const parsed = this.parseFile(result.value)
      if (parsed) {
        roots = parsed.roots
      } else {
        await quarantineFile(this.paths.rootsFile).catch(() => undefined)
      }
    } else if (result.reason === 'corrupt') {
      await quarantineFile(this.paths.rootsFile).catch(() => undefined)
    } else if (result.reason === 'read-error') {
      throw businessError('IO_ERROR', {
        message: '读取游戏目录注册表失败，请检查文件权限。',
        context: { reason: result.error.name }
      })
    }
    const defaultRoot: RootRegistration = {
      id: DEFAULT_ROOT_ID,
      path: this.paths.root,
      name: '默认目录',
      kind: 'default',
      createdAt: new Date().toISOString()
    }
    const existingDefault = roots.find((root) => root.id === DEFAULT_ROOT_ID)
    if (!existingDefault) {
      roots = [defaultRoot, ...roots]
    } else if (existingDefault.path !== this.paths.root || existingDefault.kind !== 'default') {
      roots = [defaultRoot, ...roots.filter((root) => root.id !== DEFAULT_ROOT_ID)]
    }
    const unique: RootRegistration[] = []
    for (const root of roots) {
      if (unique.some((entry) => entry.id === root.id) || unique.some((entry) => isSameOrInside(entry.path, root.path) || isSameOrInside(root.path, entry.path))) {
        continue
      }
      unique.push(root)
    }
    this.state = { roots: unique }
    if (!result.ok || !result.value || JSON.stringify(result.value) !== JSON.stringify({ schemaVersion: ROOTS_SCHEMA_VERSION, roots: unique })) {
      await this.persist().catch(() => undefined)
    }
    return this.state
  }

  private parseFile(value: unknown): RootsFile | undefined {
    if (!isRecord(value) || value.schemaVersion !== ROOTS_SCHEMA_VERSION) return undefined
    if (!Array.isArray(value.roots)) return undefined
    const roots: RootRegistration[] = []
    for (const item of value.roots) {
      const root = parseRoot(item)
      if (!root) return undefined
      roots.push(root)
    }
    return { schemaVersion: ROOTS_SCHEMA_VERSION, roots }
  }

  private async persist(): Promise<void> {
    const state = await this.load()
    await writeJsonAtomic(this.paths.rootsFile, {
      schemaVersion: ROOTS_SCHEMA_VERSION,
      roots: state.roots
    } satisfies RootsFile)
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const previous = this.writeQueue
    const next = previous.catch(() => undefined).then(action)
    this.writeQueue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  async list(): Promise<RootSummary[]> {
    const state = await this.load()
    const summaries: RootSummary[] = []
    for (const root of state.roots) {
      summaries.push(await this.summarize(root))
    }
    return summaries
  }

  async get(rootId: string): Promise<RootSummary> {
    const state = await this.load()
    const root = state.roots.find((entry) => entry.id === rootId)
    if (!root) throw businessError('ROOT_NOT_FOUND')
    return this.summarize(root)
  }

  private async summarize(root: RootRegistration): Promise<RootSummary> {
    const ready = await this.isReady(root.path)
    let instanceCount = 0
    if (ready) {
      try {
        const entries = await readdir(rootInstancesDir(root.path), { withFileTypes: true })
        instanceCount = entries.filter(
          (entry) => entry.isDirectory() && UUID_PATTERN.test(entry.name)
        ).length
      } catch {
        instanceCount = 0
      }
    }
    return {
      id: root.id,
      name: root.name,
      path: root.path,
      kind: root.kind,
      state: ready ? 'ready' : 'offline',
      instanceCount,
      createdAt: root.createdAt
    }
  }

  private async isReady(path: string): Promise<boolean> {
    try {
      const info = await stat(path)
      return info.isDirectory()
    } catch {
      return false
    }
  }

  /** Path of a root; offline roots are reported instead of silently falling back. */
  async requirePath(rootId: string): Promise<string> {
    const summary = await this.get(rootId)
    if (summary.state !== 'ready') throw businessError('ROOT_OFFLINE', { context: { rootId } })
    return summary.path
  }

  async pathOf(rootId: string): Promise<string> {
    const state = await this.load()
    const root = state.roots.find((entry) => entry.id === rootId)
    if (!root) throw businessError('ROOT_NOT_FOUND')
    return root.path
  }

  async defaultRoot(): Promise<RootSummary> {
    return this.get(DEFAULT_ROOT_ID)
  }

  async register(pathInput: string, nameInput?: string): Promise<RootSummary> {
    const candidate = validateRootPathInput(pathInput)
    let resolved: string
    try {
      resolved = await realpath(candidate)
      const info = await stat(resolved)
      if (!info.isDirectory()) throw new Error('not-directory')
    } catch {
      throw businessError('ROOT_INVALID', {
        message: '请选择一个存在且可访问的文件夹。'
      })
    }
    if (isDangerousRoot(resolved, this.paths.root)) {
      throw businessError('ROOT_INVALID', {
        message: '不能将系统目录或启动器数据目录登记为游戏目录。'
      })
    }
    return this.enqueue(async () => {
      const state = await this.load()
      if (
        state.roots.some(
          (root) =>
            root.path === resolved ||
            isSameOrInside(resolved, root.path) ||
            isSameOrInside(root.path, resolved)
        )
      ) {
        throw businessError('ROOT_OVERLAP')
      }
      const name =
        nameInput === undefined
          ? (resolved.split(/[\\/]/).filter(Boolean).pop() ?? '游戏目录')
          : validateRootName(nameInput)
      const root: RootRegistration = {
        id: randomUUID(),
        path: resolved,
        name: name.slice(0, ROOT_NAME_MAX),
        kind: 'user',
        createdAt: new Date().toISOString()
      }
      state.roots.push(root)
      await this.persist()
      return this.summarize(root)
    })
  }

  /**
   * Switches a registered root to a verified target path. Used only after a
   * migration copy has been fully written and checked; the old directory stays
   * on disk as a read-only recovery source.
   */
  async updatePath(rootId: string, pathInput: string): Promise<RootSummary> {
    const candidate = validateRootPathInput(pathInput)
    let resolved: string
    try {
      resolved = await realpath(candidate)
      const info = await stat(resolved)
      if (!info.isDirectory()) throw new Error('not-directory')
    } catch {
      throw businessError('ROOT_INVALID', { message: '迁移目标目录不可用。' })
    }
    if (isDangerousRoot(resolved, this.paths.root) && rootId !== DEFAULT_ROOT_ID) {
      throw businessError('ROOT_INVALID')
    }
    return this.enqueue(async () => {
      const state = await this.load()
      const root = state.roots.find((entry) => entry.id === rootId)
      if (!root) throw businessError('ROOT_NOT_FOUND')
      for (const other of state.roots) {
        if (other.id === rootId) continue
        if (
          other.path === resolved ||
          isSameOrInside(resolved, other.path) ||
          isSameOrInside(other.path, resolved)
        ) {
          throw businessError('ROOT_OVERLAP')
        }
      }
      root.path = resolved
      await this.persist()
      return this.summarize(root)
    })
  }

  async rootedInstanceDir(rootId: string, instanceId: string): Promise<string> {
    const path = await this.requirePath(rootId)
    return join(rootInstancesDir(path), instanceId)
  }
}
