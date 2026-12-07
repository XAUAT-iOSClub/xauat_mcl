import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { InstanceRecord, InstanceSummary, PackSource } from '../../shared/dto'
import { businessError } from '../../shared/errors'
import type { DataPaths } from '../data/paths'
import { instanceMinecraftPath, instancePath } from '../data/paths'

const INSTANCE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface DirectoryEntry {
  name: string
  isDirectory(): boolean
}

export function assertInstanceId(instanceId: string): void {
  if (typeof instanceId !== 'string' || !INSTANCE_ID.test(instanceId)) {
    throw businessError('INSTANCE_NOT_FOUND')
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validatePackSource(value: unknown): PackSource {
  if (
    !isRecord(value) ||
    typeof value.kind !== 'string' ||
    typeof value.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(value.sha256)
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
  }
  if (value.kind === 'local') {
    if (typeof value.fileName !== 'string' || value.fileName.length === 0) {
      throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
    }
    return { kind: 'local', fileName: value.fileName, sha256: value.sha256.toLowerCase() }
  }
  if (value.kind === 'featured') {
    if (typeof value.packVersion !== 'string' || value.packVersion.length === 0) {
      throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
    }
    return { kind: 'featured', packVersion: value.packVersion, sha256: value.sha256.toLowerCase() }
  }
  throw businessError('INSTANCE_INVALID', { message: '实例来源信息无效。' })
}

export function validateInstanceRecord(value: unknown): InstanceRecord {
  if (!isRecord(value)) throw businessError('INSTANCE_INVALID', { message: '实例元数据格式无效。' })
  if (value.schemaVersion !== 1)
    throw businessError('INSTANCE_INVALID', { message: '实例元数据版本不兼容。' })
  if (typeof value.id !== 'string' || !INSTANCE_ID.test(value.id)) {
    throw businessError('INSTANCE_INVALID', { message: '实例 ID 无效。' })
  }
  if (value.directory !== value.id) {
    throw businessError('INSTANCE_INVALID', { message: '实例目录与 ID 不一致。' })
  }
  if (typeof value.name !== 'string' || value.name.length === 0 || value.name.length > 120) {
    throw businessError('INSTANCE_INVALID', { message: '实例名称无效。' })
  }
  if (
    typeof value.minecraftVersion !== 'string' ||
    !/^[A-Za-z0-9._-]{1,40}$/.test(value.minecraftVersion)
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例游戏版本无效。' })
  }
  if (
    !isRecord(value.loader) ||
    value.loader.type !== 'fabric' ||
    typeof value.loader.version !== 'string'
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例加载器信息无效。' })
  }
  if (!isRecord(value.java) || !['auto', 'manual', 'managed'].includes(String(value.java.mode))) {
    throw businessError('INSTANCE_INVALID', { message: '实例 Java 设置无效。' })
  }
  if (typeof value.installedAt !== 'string' || Number.isNaN(Date.parse(value.installedAt))) {
    throw businessError('INSTANCE_INVALID', { message: '实例安装时间无效。' })
  }
  if (typeof value.installTaskId !== 'string' || value.installTaskId.length === 0) {
    throw businessError('INSTANCE_INVALID', { message: '实例安装任务无效。' })
  }
  if (
    typeof value.modCount !== 'number' ||
    !Number.isInteger(value.modCount) ||
    value.modCount < 0
  ) {
    throw businessError('INSTANCE_INVALID', { message: '实例 Mod 数量无效。' })
  }
  return {
    schemaVersion: 1,
    id: value.id,
    name: value.name,
    directory: value.id,
    minecraftVersion: value.minecraftVersion,
    loader: { type: 'fabric', version: value.loader.version },
    java: {
      mode: value.java.mode as 'auto' | 'manual' | 'managed',
      ...(typeof value.java.path === 'string' ? { path: value.java.path } : {}),
      ...(typeof value.java.runtimeId === 'string' ? { runtimeId: value.java.runtimeId } : {})
    },
    source: validatePackSource(value.source),
    installedAt: value.installedAt,
    installTaskId: value.installTaskId,
    modCount: value.modCount
  }
}

export class InstanceStore {
  constructor(private readonly paths: DataPaths) {}

  async list(): Promise<InstanceSummary[]> {
    let entries: DirectoryEntry[]
    try {
      entries = await readdir(this.paths.instancesDir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw businessError('IO_ERROR', {
        context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
      })
    }
    const instances: InstanceSummary[] = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!INSTANCE_ID.test(entry.name)) continue
      try {
        const record = await this.readRecord(entry.name)
        instances.push({
          ...record,
          playable: await this.isPlayable(record)
        })
      } catch {
        // Incomplete or corrupted instance directories are not listed as playable.
      }
    }
    instances.sort((a, b) => b.installedAt.localeCompare(a.installedAt))
    return instances
  }

  async get(instanceId: string): Promise<InstanceSummary> {
    assertInstanceId(instanceId)
    const record = await this.readRecord(instanceId)
    const playable = await this.isPlayable(record)
    return {
      ...record,
      playable,
      ...(playable ? {} : { issue: businessError('INSTANCE_INVALID') })
    }
  }

  async readRecord(instanceId: string): Promise<InstanceRecord> {
    assertInstanceId(instanceId)
    const recordPath = join(instancePath(this.paths, instanceId), 'instance.json')
    let raw: string
    try {
      raw = await readFile(recordPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        throw businessError('INSTANCE_NOT_FOUND')
      throw businessError('IO_ERROR', {
        context: { reason: (error as NodeJS.ErrnoException).code ?? 'unknown' }
      })
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw businessError('INSTANCE_INVALID')
    }
    const record = validateInstanceRecord(parsed)
    if (record.id !== instanceId) throw businessError('INSTANCE_INVALID')
    return record
  }

  async isPlayable(record: InstanceRecord): Promise<boolean> {
    const instanceDir = instancePath(this.paths, record.id)
    try {
      // instance.json is the commit marker: installs rename a fully staged
      // directory into place, so a marker without a content directory means
      // the instance was damaged after commit and must not be launched.
      const [marker, content] = await Promise.all([
        stat(join(instanceDir, 'instance.json')),
        stat(instanceMinecraftPath(this.paths, record.id))
      ])
      return marker.isFile() && content.isDirectory()
    } catch {
      return false
    }
  }
}
