import {
  appendFile,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertInstanceCopyLimits,
  copyInstance,
  previewInstanceCopy
} from '../src/core/instances/operations'
import {
  INSTANCE_BACKUP_FORMAT,
  createInstanceBackup,
  listInstanceBackups,
  manifestPathForArchive,
  parseBackupManifestBase,
  previewInstanceRestore,
  restoreInstanceBackup
} from '../src/core/instances/backup'
import { DEFAULT_ROOT_ID } from '../src/core/instances/roots'
import type { InstanceRecord } from '../src/shared/dto'
import type { BusinessError } from '../src/shared/errors'

let root: string

const SOURCE_ID = '0f0f0f0f-1111-4222-8333-444444444444'
const ROOT_B = '00000000-0000-4000-8000-000000000002'
const RESTORED_ID = '2f2f2f2f-1111-4222-8333-444444444444'

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-instance-ops-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function writeAt(base: string, relativePath: string, content: string): Promise<string> {
  const filePath = join(base, ...relativePath.split('/'))
  await mkdir(join(base, ...relativePath.split('/').slice(0, -1)), { recursive: true })
  await writeFile(filePath, content, 'utf8')
  return filePath
}

function sourceRecord(overrides: Partial<InstanceRecord> = {}): InstanceRecord {
  return {
    schemaVersion: 3,
    id: SOURCE_ID,
    name: '源实例',
    directory: SOURCE_ID,
    rootId: DEFAULT_ROOT_ID,
    minecraftVersion: '1.20.1',
    loader: {
      type: 'fabric',
      version: '0.16.9',
      versionId: 'fabric-loader-0.16.9-1.20.1'
    },
    java: { mode: 'auto' },
    preferences: {
      memory: { minMb: 1024, maxMb: 4096 },
      window: { width: 1280, height: 720 }
    },
    revision: 4,
    runtimeJavaMajor: 17,
    source: { kind: 'manual' },
    installedAt: '2025-01-02T03:04:05.000Z',
    installTaskId: 'install-source',
    modCount: 1,
    ...overrides
  }
}

async function seedInstance(instanceDir: string, record?: InstanceRecord): Promise<void> {
  await mkdir(instanceDir, { recursive: true })
  await writeFile(
    join(instanceDir, 'instance.json'),
    JSON.stringify(record ?? sourceRecord()),
    'utf8'
  )
  await writeAt(instanceDir, 'mods/example.jar', 'mod-bytes')
  await writeAt(instanceDir, 'config/options.txt', 'options')
  await writeAt(instanceDir, 'saves/world/level.dat', 'level-data')
  await writeAt(instanceDir, 'screenshots/shot.png', 'png-data')
  await writeAt(instanceDir, 'resource-lock.json', '{"locks":[]}')
  await writeAt(instanceDir, 'logs/latest.log', 'log-bytes-to-exclude')
  await writeAt(instanceDir, 'crash-reports/crash.txt', 'crash')
  await writeAt(instanceDir, 'backups/old-backup.tar.gz', 'old-backup')
  await writeAt(instanceDir, 'sessions.json', '{}')
  await writeAt(instanceDir, 'usercache.json', '[]')
  await writeAt(instanceDir, 'session.lock', 'lock')
  await writeAt(instanceDir, 'mods/.DS_Store', 'ds')
  const script = await writeAt(instanceDir, 'bin/run.sh', '#!/bin/sh\necho ok\n')
  if (process.platform !== 'win32') await chmod(script, 0o755)
}

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

function captureBusinessError(action: () => unknown): BusinessError {
  try {
    action()
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError to be thrown')
}

describe('previewInstanceCopy', () => {
  it('reports source and copy totals plus saves/screenshots categories', async () => {
    const instanceDir = join(root, 'instances', 'source')
    await mkdir(instanceDir, { recursive: true })
    await writeFile(join(instanceDir, 'instance.json'), '{}')
    await writeAt(instanceDir, 'mods/a.jar', '0123456789')
    await writeAt(instanceDir, 'config/options.txt', '12345')
    await writeAt(instanceDir, 'logs/latest.log', 'x'.repeat(100))
    await writeAt(instanceDir, 'backups/old.zip', 'x'.repeat(20))
    await writeAt(instanceDir, 'sessions.json', '1')
    await writeAt(instanceDir, 'usercache.json', '2')
    await writeAt(instanceDir, 'session.lock', '3')
    await writeAt(instanceDir, '.DS_Store', '4')
    await writeAt(instanceDir, 'saves/world/level.dat', 'x'.repeat(20))
    await writeAt(instanceDir, 'screenshots/shot.png', 'x'.repeat(30))
    await writeAt(instanceDir, 'resource-lock.json', '1234567')

    const withoutContent = await previewInstanceCopy({
      instanceDir,
      includeSaves: false,
      includeScreenshots: false
    })
    expect(withoutContent.sourceFileCount).toBe(12)
    expect(withoutContent.sourceBytes).toBe(198)
    expect(withoutContent.copyFileCount).toBe(3)
    expect(withoutContent.copyBytes).toBe(22)
    expect(withoutContent.saves).toEqual({ fileCount: 1, totalBytes: 20 })
    expect(withoutContent.screenshots).toEqual({ fileCount: 1, totalBytes: 30 })
    expect(withoutContent.excluded).toEqual(
      expect.arrayContaining([
        'instance.json',
        'logs/',
        'backups/',
        'sessions.json',
        'usercache.json',
        '*.lock',
        '.DS_Store',
        'saves/',
        'screenshots/'
      ])
    )

    const withContent = await previewInstanceCopy({
      instanceDir,
      includeSaves: true,
      includeScreenshots: true
    })
    expect(withContent.copyFileCount).toBe(5)
    expect(withContent.copyBytes).toBe(72)
    expect(withContent.excluded).not.toContain('saves/')
    expect(withContent.excluded).not.toContain('screenshots/')
  })

  it('skips symlinks and keeps them out of the copy', async () => {
    const instanceDir = join(root, 'instances', 'source')
    await mkdir(instanceDir, { recursive: true })
    await writeAt(instanceDir, 'mods/a.jar', 'mod')
    await symlink(join(instanceDir, 'mods', 'a.jar'), join(instanceDir, 'linked.jar'))

    const preview = await previewInstanceCopy({
      instanceDir,
      includeSaves: true,
      includeScreenshots: true
    })
    expect(preview.copyFileCount).toBe(1)
    expect(preview.excluded).toContain('symlink')
  })
})

describe('copyInstance', () => {
  it('copies the filtered tree and writes a new instance record last', async () => {
    const sourceDir = join(root, 'instances', SOURCE_ID)
    const targetDir = join(root, 'targets', 'copy')
    const record = sourceRecord()
    await seedInstance(sourceDir, record)
    const progress: number[] = []
    const copied = await copyInstance({
      sourceDir,
      targetDir,
      record,
      rootId: ROOT_B,
      name: '副本实例',
      includeSaves: true,
      includeScreenshots: true,
      now: () => new Date('2026-05-06T07:08:09.000Z'),
      onProgress: (value) => progress.push(value.percent ?? -1)
    })

    expect(copied.id).toMatch(/^[0-9a-f-]{36}$/i)
    expect(copied.id).not.toBe(SOURCE_ID)
    expect(copied).toMatchObject({
      name: '副本实例',
      directory: copied.id,
      rootId: ROOT_B,
      revision: 1,
      minecraftVersion: '1.20.1',
      installedAt: '2026-05-06T07:08:09.000Z',
      installTaskId: `copy-${copied.id}`,
      modCount: 1
    })
    expect(copied.loader).toEqual(record.loader)
    expect(copied.java).toEqual(record.java)
    expect(copied.source).toEqual(record.source)
    expect(copied.preferences).toEqual(record.preferences)

    const written = JSON.parse(await readFile(join(targetDir, 'instance.json'), 'utf8'))
    expect(written).toEqual(copied)
    expect(await readFile(join(targetDir, 'resource-lock.json'), 'utf8')).toBe('{"locks":[]}')
    expect(await readFile(join(targetDir, 'saves', 'world', 'level.dat'), 'utf8')).toBe(
      'level-data'
    )
    expect(await readFile(join(targetDir, 'screenshots', 'shot.png'), 'utf8')).toBe('png-data')
    await expect(lstat(join(targetDir, 'logs'))).rejects.toThrow()
    await expect(lstat(join(targetDir, 'crash-reports'))).rejects.toThrow()
    await expect(lstat(join(targetDir, 'backups'))).rejects.toThrow()
    await expect(lstat(join(targetDir, 'sessions.json'))).rejects.toThrow()
    if (process.platform !== 'win32') {
      const info = await lstat(join(targetDir, 'bin', 'run.sh'))
      expect(info.mode & 0o777).toBe(0o755)
    }
    expect(progress.at(-1)).toBe(100)
    expect(progress.length).toBeGreaterThan(1)
  })

  it('refuses an existing target without touching it', async () => {
    const sourceDir = join(root, 'instances', SOURCE_ID)
    const targetDir = join(root, 'targets', 'blocked')
    await seedInstance(sourceDir)
    await mkdir(targetDir, { recursive: true })
    await writeFile(join(targetDir, 'marker.txt'), 'keep', 'utf8')

    const error = await captureAsyncBusinessError(
      copyInstance({
        sourceDir,
        targetDir,
        record: sourceRecord(),
        rootId: ROOT_B,
        name: '副本',
        includeSaves: false,
        includeScreenshots: false
      })
    )
    expect(error.code).toBe('CONTENT_CONFLICT')
    expect(await readFile(join(targetDir, 'marker.txt'), 'utf8')).toBe('keep')
  })

  it('removes a partial target when the copy is aborted', async () => {
    const sourceDir = join(root, 'instances', SOURCE_ID)
    const targetDir = join(root, 'targets', 'aborted')
    await seedInstance(sourceDir)
    const controller = new AbortController()
    const error = await captureAsyncBusinessError(
      copyInstance({
        sourceDir,
        targetDir,
        record: sourceRecord(),
        rootId: ROOT_B,
        name: '副本',
        includeSaves: true,
        includeScreenshots: true,
        signal: controller.signal,
        onProgress: (value) => {
          if (value.completedFiles > 0) controller.abort()
        }
      })
    )
    expect(error.code).toBe('TASK_CANCELLED')
    await expect(lstat(targetDir)).rejects.toThrow()
  })

  it('enforces the file and byte caps before copying', () => {
    expect(() => assertInstanceCopyLimits({ fileCount: 50_001, totalBytes: 0 })).toThrow()
    expect(() =>
      assertInstanceCopyLimits({ fileCount: 1, totalBytes: 20 * 1024 * 1024 * 1024 + 1 })
    ).toThrow()
    expect(() =>
      assertInstanceCopyLimits({ fileCount: 50_000, totalBytes: 20 * 1024 * 1024 * 1024 })
    ).not.toThrow()
  })

  it('rejects case-insensitive duplicate paths on case-sensitive filesystems', async () => {
    const instanceDir = join(root, 'instances', 'case')
    await mkdir(join(instanceDir, 'mods'), { recursive: true })
    await writeFile(join(instanceDir, 'probe.txt'), 'x', 'utf8')
    let caseSensitive = false
    try {
      await lstat(join(instanceDir, 'PROBE.TXT'))
    } catch {
      caseSensitive = true
    }
    // APFS/HFS+ are case-insensitive by default, so this assertion only runs
    // where both names can actually coexist.
    if (caseSensitive) {
      await writeFile(join(instanceDir, 'mods', 'A.jar'), 'a', 'utf8')
      await writeFile(join(instanceDir, 'mods', 'a.jar'), 'b', 'utf8')
      const error = await captureAsyncBusinessError(
        previewInstanceCopy({
          instanceDir,
          includeSaves: false,
          includeScreenshots: false
        })
      )
      expect(error.code).toBe('INSTANCE_INVALID')
    }
  })
})

describe('instance backups', () => {
  it('creates, lists, previews and restores a backup as a new instance', async () => {
    const sourceDir = join(root, 'instances', SOURCE_ID)
    const backupDir = join(root, 'backups')
    await seedInstance(sourceDir)
    await mkdir(backupDir, { recursive: true })

    const summary = await createInstanceBackup({
      instanceDir: sourceDir,
      record: sourceRecord(),
      backupDir,
      includeSaves: true,
      includeScreenshots: false,
      taskId: 'task-backup-1',
      now: () => new Date('2026-06-07T08:09:10.000Z')
    })
    expect(summary.fileName).toMatch(/^源实例-\d{8}-\d{6}-[0-9a-f]{8}\.tar\.gz$/)
    expect(summary.id).toBe(summary.fileName)
    expect(summary.sizeBytes).toBeGreaterThan(0)
    expect(summary.createdAt).toBe('2026-06-07T08:09:10.000Z')
    expect(summary.includeSaves).toBe(true)
    expect(summary.includeScreenshots).toBe(false)

    const archivePath = join(backupDir, summary.fileName)
    const manifest = JSON.parse(await readFile(manifestPathForArchive(archivePath), 'utf8')) as {
      format: string
      schemaVersion: number
      sourceInstanceId: string
      name: string
      minecraftVersion: string
      loader: { type: string; version: string; versionId: string }
      modCount: number
      includes: { saves: boolean; screenshots: boolean }
      archiveSha256: string
      archiveBytes: number
      entries: Array<{ path: string; sizeBytes: number; sha256: string }>
    }
    expect(manifest).toMatchObject({
      format: INSTANCE_BACKUP_FORMAT,
      schemaVersion: 1,
      sourceInstanceId: SOURCE_ID,
      name: '源实例',
      minecraftVersion: '1.20.1',
      loader: sourceRecord().loader,
      modCount: 1,
      includes: { saves: true, screenshots: false },
      archiveBytes: summary.sizeBytes
    })
    expect(manifest.archiveSha256).toMatch(/^[0-9a-f]{64}$/)
    const paths = manifest.entries.map((entry) => entry.path)
    expect(paths).toContain('mods/example.jar')
    expect(paths).toContain('saves/world/level.dat')
    expect(paths).toContain('resource-lock.json')
    expect(paths).not.toContain('instance.json')
    expect(paths.some((path) => path.startsWith('logs/'))).toBe(false)
    expect(paths.some((path) => path.startsWith('backups/'))).toBe(false)
    expect(paths.some((path) => path.startsWith('screenshots/'))).toBe(false)

    const listed = await listInstanceBackups(backupDir)
    expect(listed).toEqual([summary])

    const preview = await previewInstanceRestore(archivePath)
    expect(preview).toMatchObject({
      backupId: summary.fileName,
      backupFileName: summary.fileName,
      sourceInstanceId: SOURCE_ID,
      name: '源实例',
      minecraftVersion: '1.20.1',
      loaderType: 'fabric',
      loaderVersion: '0.16.9',
      fileCount: manifest.entries.length,
      totalBytes: manifest.entries.reduce((sum, entry) => sum + entry.sizeBytes, 0),
      includeSaves: true,
      includeScreenshots: false
    })

    const restoredRecord = sourceRecord({
      id: RESTORED_ID,
      name: '恢复实例',
      directory: RESTORED_ID,
      rootId: ROOT_B,
      revision: 1,
      source: { kind: 'manual' },
      installedAt: '2026-07-08T09:10:11.000Z',
      installTaskId: 'restore-task-1'
    })
    const targetDir = join(root, 'instances', RESTORED_ID)
    const restored = await restoreInstanceBackup({
      archivePath,
      targetDir,
      record: restoredRecord
    })
    expect(restored).toEqual(restoredRecord)
    expect(JSON.parse(await readFile(join(targetDir, 'instance.json'), 'utf8'))).toEqual(
      restoredRecord
    )
    expect(await readFile(join(targetDir, 'mods', 'example.jar'), 'utf8')).toBe('mod-bytes')
    expect(await readFile(join(targetDir, 'saves', 'world', 'level.dat'), 'utf8')).toBe(
      'level-data'
    )
    await expect(lstat(join(targetDir, 'logs'))).rejects.toThrow()
    await expect(lstat(join(targetDir, 'screenshots'))).rejects.toThrow()

    const conflict = await captureAsyncBusinessError(
      restoreInstanceBackup({ archivePath, targetDir, record: restoredRecord })
    )
    expect(conflict.code).toBe('CONTENT_CONFLICT')
  })

  it('rejects an archive whose bytes no longer match the manifest', async () => {
    const sourceDir = join(root, 'instances', SOURCE_ID)
    const backupDir = join(root, 'backups')
    await seedInstance(sourceDir)
    await mkdir(backupDir, { recursive: true })
    const summary = await createInstanceBackup({
      instanceDir: sourceDir,
      record: sourceRecord(),
      backupDir,
      includeSaves: false,
      includeScreenshots: false
    })
    const archivePath = join(backupDir, summary.fileName)
    const tampered = join(backupDir, 'tampered.tar.gz')
    await copyFile(archivePath, tampered)
    await copyFile(manifestPathForArchive(archivePath), manifestPathForArchive(tampered))
    await appendFile(tampered, Buffer.from('tampered'))

    const error = await captureAsyncBusinessError(previewInstanceRestore(tampered))
    expect(error.code).toBe('INSTANCE_INVALID')
  })

  it('skips corrupt sidecar manifests when listing', async () => {
    const sourceDir = join(root, 'instances', SOURCE_ID)
    const backupDir = join(root, 'backups')
    await seedInstance(sourceDir)
    await mkdir(backupDir, { recursive: true })
    const summary = await createInstanceBackup({
      instanceDir: sourceDir,
      record: sourceRecord(),
      backupDir,
      includeSaves: false,
      includeScreenshots: false
    })
    const orphan = join(backupDir, 'orphan.tar.gz')
    await copyFile(join(backupDir, summary.fileName), orphan)
    await writeFile(manifestPathForArchive(orphan), '{broken', 'utf8')

    const listed = await listInstanceBackups(backupDir)
    expect(listed.map((entry) => entry.fileName)).toEqual([summary.fileName])
  })

  it('removes partial backup files when cancelled', async () => {
    const sourceDir = join(root, 'instances', SOURCE_ID)
    const backupDir = join(root, 'backups-abort')
    await seedInstance(sourceDir)
    await mkdir(backupDir, { recursive: true })
    const controller = new AbortController()
    controller.abort()
    const error = await captureAsyncBusinessError(
      createInstanceBackup({
        instanceDir: sourceDir,
        record: sourceRecord(),
        backupDir,
        includeSaves: true,
        includeScreenshots: true,
        signal: controller.signal
      })
    )
    expect(error.code).toBe('TASK_CANCELLED')
    expect(await readdir(backupDir)).toEqual([])
  })

  it('rejects manifest entries that escape the backup root', () => {
    const error = captureBusinessError(() =>
      parseBackupManifestBase(
        {
          format: INSTANCE_BACKUP_FORMAT,
          schemaVersion: 1,
          createdAt: '2026-01-01T00:00:00.000Z',
          archiveSha256: 'a'.repeat(64),
          archiveBytes: 1,
          entries: [{ path: '../escape.txt', sizeBytes: 1, sha256: 'b'.repeat(64) }]
        },
        INSTANCE_BACKUP_FORMAT
      )
    )
    expect(error.code).toBe('PACK_PATH_UNSAFE')
  })
})
