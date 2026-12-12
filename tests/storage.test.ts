import { createHash, randomUUID } from 'node:crypto'
import {
  access,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDataPaths, type DataPaths } from '../src/core/data/paths'
import { RootStore } from '../src/core/instances/roots'
import { acquireFileLock } from '../src/core/locks'
import {
  executeCleanup,
  maintenanceLockPath,
  planCleanup,
  type CleanupCandidateRecord
} from '../src/core/storage/cleanup'
import {
  MIGRATION_MANIFEST_FILE,
  clearMigrationJournal,
  copyRootInstances,
  nextMigrationStep,
  planRootMigration,
  readMigrationJournal,
  verifyRootMigration,
  writeMigrationJournal,
  type MigrationJournal,
  type MigrationJournalState
} from '../src/core/storage/migration'
import { scanStorageUsage } from '../src/core/storage/usage'

const INSTANCE_A = '0f0f0f0f-1111-4222-8333-444444444444'
const INSTANCE_B = '1f1f1f1f-1111-4222-8333-555555555555'
const DAY_MS = 24 * 60 * 60 * 1000

let root: string
let paths: DataPaths
let roots: RootStore
let outsideDir: string
let migrationSource: string
let migrationTarget: string

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

async function ageFile(target: string, days: number): Promise<void> {
  const stamp = new Date(Date.now() - days * DAY_MS)
  await utimes(target, stamp, stamp)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-storage-'))
  paths = createDataPaths(root)
  roots = new RootStore(paths)
  await roots.init()
  outsideDir = await mkdtemp(join(tmpdir(), 'xauatmcl-storage-outside-'))
  migrationSource = await mkdtemp(join(tmpdir(), 'xauatmcl-migrate-src-'))
  migrationTarget = await mkdtemp(join(tmpdir(), 'xauatmcl-migrate-target-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
  await rm(outsideDir, { recursive: true, force: true })
  await rm(migrationSource, { recursive: true, force: true })
  await rm(migrationTarget, { recursive: true, force: true })
})

describe('scanStorageUsage', () => {
  it('splits usage into categories and counts hard-linked files once', async () => {
    const instanceFile = join(paths.instancesDir, INSTANCE_A, 'client.jar')
    await mkdir(join(paths.instancesDir, INSTANCE_A), { recursive: true })
    await writeFile(instanceFile, Buffer.alloc(1000))

    await mkdir(paths.backupsDir, { recursive: true })
    await mkdir(paths.worldBackupsDir, { recursive: true })
    await writeFile(join(paths.backupsDir, 'full.zip'), Buffer.alloc(500))
    await writeFile(join(paths.worldBackupsDir, 'world.zip'), Buffer.alloc(200))

    await mkdir(paths.downloadsDir, { recursive: true })
    const downloadA = join(paths.downloadsDir, 'a.bin')
    await writeFile(downloadA, Buffer.alloc(4096))
    await link(downloadA, join(paths.downloadsDir, 'b.bin'))

    await mkdir(join(paths.runtimesDir, 'temurin', 'bin'), { recursive: true })
    await writeFile(join(paths.runtimesDir, 'temurin', 'bin', 'java'), Buffer.alloc(2048))

    await mkdir(paths.logsDir, { recursive: true })
    await writeFile(join(paths.logsDir, 'launcher.log'), Buffer.alloc(300))

    await mkdir(paths.stagingDir, { recursive: true })
    await mkdir(paths.trashDir, { recursive: true })
    await writeFile(join(paths.stagingDir, 'partial.tmp'), Buffer.alloc(400))
    await writeFile(join(paths.trashDir, 'removed.bin'), Buffer.alloc(600))

    // Symlinks must never be followed or counted.
    await symlink(instanceFile, join(paths.downloadsDir, 'linked.bin'))

    const usage = await scanStorageUsage({ roots, dataPaths: paths })
    const byId = Object.fromEntries(usage.categories.map((category) => [category.id, category]))
    expect(byId.instances?.bytes).toBe(1000)
    expect(byId.backups?.bytes).toBe(700)
    expect(byId.downloads?.bytes).toBe(4096)
    expect(byId.java?.bytes).toBe(2048)
    expect(byId.logs?.bytes).toBe(300)
    expect(byId.temp?.bytes).toBe(1000)
    expect(usage.totalBytes).toBe(1000 + 700 + 4096 + 2048 + 300 + 1000)
    expect(usage.reclaimableBytes).toBe(4096 + 300 + 1000)
    expect(usage.truncated).toBe(false)
    expect(usage.unknownCount).toBe(0)
    expect(byId.instances?.reclaimableBytes).toBe(0)
    expect(usage.categories.map((category) => category.id)).toEqual([
      'instances',
      'backups',
      'downloads',
      'java',
      'logs',
      'temp'
    ])
  })

  it('returns a truncated partial result when cancelled', async () => {
    await mkdir(paths.logsDir, { recursive: true })
    await writeFile(join(paths.logsDir, 'app.log'), Buffer.alloc(10))
    const controller = new AbortController()
    controller.abort()
    const usage = await scanStorageUsage({
      roots,
      dataPaths: paths,
      signal: controller.signal
    })
    expect(usage.truncated).toBe(true)
  })
})

describe('cleanup planning and execution', () => {
  async function seedCleanupTree(): Promise<{
    oldDownload: string
    newDownload: string
    changedDownload: string
    oldLog: string
    oldStaging: string
    oldTrash: string
  }> {
    await mkdir(paths.downloadsDir, { recursive: true })
    await mkdir(paths.logsDir, { recursive: true })
    await mkdir(paths.stagingDir, { recursive: true })
    await mkdir(paths.trashDir, { recursive: true })
    const oldDownload = join(paths.downloadsDir, 'old.bin')
    const newDownload = join(paths.downloadsDir, 'new.bin')
    const changedDownload = join(paths.downloadsDir, 'changed.bin')
    const oldLog = join(paths.logsDir, 'app-old.log')
    const oldStaging = join(paths.stagingDir, 'old.tmp')
    const oldTrash = join(paths.trashDir, 'gone.bin')
    await writeFile(oldDownload, Buffer.alloc(100))
    await writeFile(newDownload, Buffer.alloc(10))
    await writeFile(changedDownload, Buffer.alloc(50))
    await writeFile(oldLog, Buffer.alloc(30))
    await writeFile(oldStaging, Buffer.alloc(20))
    await writeFile(oldTrash, Buffer.alloc(40))
    await ageFile(oldDownload, 40)
    await ageFile(changedDownload, 40)
    await ageFile(oldLog, 40)
    await ageFile(oldStaging, 40)
    await ageFile(oldTrash, 40)
    return { oldDownload, newDownload, changedDownload, oldLog, oldStaging, oldTrash }
  }

  it('plans only expired launcher-owned files and revalidates before deleting', async () => {
    const files = await seedCleanupTree()
    await mkdir(join(paths.instancesDir, INSTANCE_A), { recursive: true })
    const save = join(paths.instancesDir, INSTANCE_A, 'level.dat')
    await writeFile(save, Buffer.alloc(5))
    await ageFile(save, 40)

    const plan = await planCleanup({ roots, dataPaths: paths, retentionDays: 30 })
    const planned = plan.candidates.map((candidate) => candidate.relativePath).sort()
    expect(planned).toContain('cache/downloads/old.bin')
    expect(planned).toContain('cache/downloads/changed.bin')
    expect(planned).toContain('logs/app-old.log')
    expect(planned).toContain('staging/old.tmp')
    expect(planned).toContain('trash/gone.bin')
    expect(planned).not.toContain('cache/downloads/new.bin')
    expect(planned.some((entry) => entry.startsWith('instances/'))).toBe(false)
    expect(plan.totalBytes).toBe(100 + 50 + 30 + 20 + 40)
    expect(plan.candidates.every((candidate) => candidate.reason.length > 0)).toBe(true)

    // The file changes after preview: execution must skip it, not delete it.
    const stamp = new Date()
    await utimes(files.changedDownload, stamp, stamp)

    const result = await executeCleanup({ plan, dataPaths: paths, roots })
    expect(result.removed).toBe(4)
    expect(result.bytes).toBe(190)
    expect(result.skipped).toBe(1)
    expect(result.skippedDetails[0]?.reason).toContain('修改时间')
    expect(result.cancelled).toBe(false)

    expect(await pathExists(files.oldDownload)).toBe(false)
    expect(await pathExists(files.oldLog)).toBe(false)
    expect(await pathExists(files.oldStaging)).toBe(false)
    expect(await pathExists(files.oldTrash)).toBe(false)
    expect(await pathExists(files.changedDownload)).toBe(true)
    expect(await pathExists(files.newDownload)).toBe(true)
    expect(await pathExists(save)).toBe(true)
  })

  it('refuses forged candidates outside the allowed roots', async () => {
    const files = await seedCleanupTree()
    const plan = await planCleanup({ roots, dataPaths: paths, retentionDays: 30 })

    const outsideFile = join(outsideDir, 'secret.bin')
    await writeFile(outsideFile, Buffer.alloc(64))
    await ageFile(outsideFile, 40)
    const outsideInfo = await lstat(outsideFile)
    const instanceFile = join(paths.instancesDir, INSTANCE_A, 'level.dat')
    await mkdir(join(paths.instancesDir, INSTANCE_A), { recursive: true })
    await writeFile(instanceFile, Buffer.alloc(5))
    await ageFile(instanceFile, 40)
    const instanceInfo = await lstat(instanceFile)

    const forge = (absolutePath: string, info: typeof outsideInfo): CleanupCandidateRecord => ({
      id: sha256(absolutePath),
      category: 'downloads',
      relativePath: relative(paths.root, absolutePath),
      sizeBytes: info.size,
      reason: '伪造候选',
      mtimeMs: info.mtimeMs
    })
    plan.candidates.push(forge(outsideFile, outsideInfo))
    plan.candidates.push(forge(instanceFile, instanceInfo))
    plan.candidates.push({
      ...forge(outsideFile, outsideInfo),
      relativePath: outsideFile,
      id: sha256(outsideFile)
    })

    const result = await executeCleanup({ plan, dataPaths: paths, roots })
    // Only the legitimate expired download from the seeded tree is removed.
    expect(result.removed).toBe(5)
    expect(await pathExists(outsideFile)).toBe(true)
    expect(await pathExists(instanceFile)).toBe(true)
    expect(await pathExists(files.oldDownload)).toBe(false)
    const forgedReasons = result.skippedDetails.map((detail) => detail.reason)
    expect(forgedReasons.some((reason) => reason.includes('范围'))).toBe(true)
    expect(forgedReasons.some((reason) => reason.includes('无效'))).toBe(true)
  })

  it('rejects an expired plan', async () => {
    await seedCleanupTree()
    const plan = await planCleanup({ roots, dataPaths: paths, retentionDays: 30 })
    const expiredNow = new Date(Date.parse(plan.expiresAt) + 1)
    await expect(
      executeCleanup({ plan, dataPaths: paths, roots, now: () => expiredNow })
    ).rejects.toMatchObject({ code: 'STORAGE_PLAN_EXPIRED' })
    expect(await pathExists(join(paths.downloadsDir, 'old.bin'))).toBe(true)
  })

  it('refuses to plan while the maintenance lock is held', async () => {
    await mkdir(paths.downloadsDir, { recursive: true })
    const lock = await acquireFileLock(maintenanceLockPath(paths))
    try {
      await expect(planCleanup({ roots, dataPaths: paths, retentionDays: 30 })).rejects.toMatchObject(
        { code: 'CLEANUP_CONFLICT' }
      )
    } finally {
      await lock.release()
    }
  })

  it('is cancelled before processing when the signal aborts', async () => {
    await seedCleanupTree()
    const plan = await planCleanup({ roots, dataPaths: paths, retentionDays: 30 })
    const controller = new AbortController()
    controller.abort()
    const result = await executeCleanup({
      plan,
      dataPaths: paths,
      roots,
      signal: controller.signal
    })
    expect(result.cancelled).toBe(true)
    expect(result.removed).toBe(0)
    expect(await pathExists(join(paths.downloadsDir, 'old.bin'))).toBe(true)
  })
})

describe('root migration', () => {
  async function seedSource(): Promise<{ bytes: number }> {
    const instanceA = join(migrationSource, 'instances', INSTANCE_A)
    await mkdir(join(instanceA, '.minecraft', 'mods'), { recursive: true })
    const instanceJson = '{"name":"A"}'
    await writeFile(join(instanceA, 'instance.json'), instanceJson)
    await writeFile(join(instanceA, '.minecraft', 'mods', 'mod.jar'), Buffer.alloc(2048, 1))
    const worldDir = join(migrationSource, 'instances', INSTANCE_B, 'world')
    await mkdir(worldDir, { recursive: true })
    await writeFile(join(worldDir, 'level.dat'), Buffer.alloc(512, 2))
    // Symlinks are skipped, never copied.
    await symlink(
      join(instanceA, 'instance.json'),
      join(migrationSource, 'instances', INSTANCE_B, 'linked.json')
    )
    return { bytes: Buffer.byteLength(instanceJson) + 2048 + 512 }
  }

  it('plans, copies and verifies instance data with a manifest', async () => {
    const { bytes } = await seedSource()
    const plan = await planRootMigration({
      sourceRoot: migrationSource,
      targetPath: migrationTarget,
      dataPaths: paths
    })
    expect(plan.canProceed).toBe(true)
    expect(plan.files).toBe(3)
    expect(plan.instancesBytes).toBe(bytes)
    expect(plan.requiredBytes).toBe(Math.ceil(bytes * 1.05) + 64 * 1024 * 1024)
    expect(plan.freeBytes).toBeGreaterThan(plan.requiredBytes)
    expect(plan.expiresAt > plan.createdAt).toBe(true)

    const progress: number[] = []
    const copy = await copyRootInstances({
      sourceRoot: migrationSource,
      targetRoot: migrationTarget,
      onProgress: (update) => progress.push(update.files)
    })
    expect(copy.files).toBe(3)
    expect(copy.bytes).toBe(bytes)
    expect(progress).toEqual([1, 2, 3])
    expect(copy.manifest.entries).toHaveLength(3)
    expect(copy.manifest.entries.every((entry) => entry.path.startsWith('instances/'))).toBe(true)
    expect(await pathExists(join(migrationTarget, MIGRATION_MANIFEST_FILE))).toBe(true)

    const stored = JSON.parse(
      await readFile(join(migrationTarget, MIGRATION_MANIFEST_FILE), 'utf8')
    ) as typeof copy.manifest
    expect(stored.entries).toEqual(copy.manifest.entries)

    const verified = await verifyRootMigration({
      targetRoot: migrationTarget,
      manifest: copy.manifest
    })
    expect(verified.ok).toBe(true)
    expect(verified.mismatches).toEqual([])

    const tamperedPath = join(migrationTarget, 'instances', INSTANCE_A, 'instance.json')
    await writeFile(tamperedPath, '{"name":"B"}')
    await writeFile(join(migrationTarget, 'instances', 'extra.txt'), 'extra')
    const tampered = await verifyRootMigration({
      targetRoot: migrationTarget,
      manifest: copy.manifest
    })
    expect(tampered.ok).toBe(false)
    expect(tampered.mismatches).toContainEqual({
      path: `instances/${INSTANCE_A}/instance.json`,
      reason: 'hash'
    })
    expect(tampered.mismatches).toContainEqual({
      path: 'instances/extra.txt',
      reason: 'extra'
    })
    // The source root is untouched.
    expect(await pathExists(join(migrationSource, 'instances', INSTANCE_A, 'instance.json'))).toBe(
      true
    )
  })

  it('rejects nested and non-empty targets', async () => {
    await seedSource()
    await expect(
      planRootMigration({
        sourceRoot: migrationSource,
        targetPath: join(migrationSource, 'inner'),
        dataPaths: paths
      })
    ).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })

    const nonEmptyTarget = await mkdtemp(join(tmpdir(), 'xauatmcl-migrate-full-'))
    try {
      await writeFile(join(nonEmptyTarget, 'existing.txt'), 'x')
      await expect(
        planRootMigration({
          sourceRoot: migrationSource,
          targetPath: nonEmptyTarget,
          dataPaths: paths
        })
      ).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
      await expect(
        copyRootInstances({ sourceRoot: migrationSource, targetRoot: nonEmptyTarget })
      ).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    } finally {
      await rm(nonEmptyTarget, { recursive: true, force: true })
    }

    await expect(
      planRootMigration({
        sourceRoot: migrationSource,
        targetPath: join(paths.root, 'moved-root'),
        dataPaths: paths
      })
    ).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
  })

  it('accepts an existing empty instances directory as target', async () => {
    await seedSource()
    await mkdir(join(migrationTarget, 'instances'))
    const plan = await planRootMigration({
      sourceRoot: migrationSource,
      targetPath: migrationTarget,
      dataPaths: paths
    })
    expect(plan.canProceed).toBe(true)
    expect(plan.warnings.some((warning) => warning.includes('instances'))).toBe(true)
  })
})

describe('migration journal', () => {
  it('round-trips, quarantines corruption and maps recovery steps', async () => {
    const journalPath = join(root, 'migration-journal.json')
    const timestamp = new Date().toISOString()
    const base: MigrationJournal = {
      schemaVersion: 1,
      migrationId: randomUUID(),
      rootId: 'root-1',
      sourceRoot: migrationSource,
      targetRoot: migrationTarget,
      state: 'copying',
      startedAt: timestamp,
      updatedAt: timestamp
    }
    await writeMigrationJournal(journalPath, base)
    expect(await readMigrationJournal(journalPath)).toEqual(base)

    const steps: Array<[MigrationJournalState, string]> = [
      ['planned', 'copy'],
      ['copying', 'retry'],
      ['verifying', 'verify'],
      ['switching', 'switch'],
      ['done', 'finish'],
      ['failed', 'retry']
    ]
    for (const [state, expected] of steps) {
      expect(nextMigrationStep({ ...base, state })).toBe(expected)
    }

    await expect(
      writeMigrationJournal(journalPath, { ...base, schemaVersion: 2 } as unknown as MigrationJournal)
    ).rejects.toMatchObject({ code: 'MIGRATION_FAILED' })
    expect(await readMigrationJournal(journalPath)).toEqual(base)

    await writeFile(journalPath, '{not-json')
    expect(await readMigrationJournal(journalPath)).toBeUndefined()
    const entries = await readdir(root)
    expect(entries.some((entry) => entry.startsWith('migration-journal.json.corrupted-'))).toBe(
      true
    )

    await writeMigrationJournal(journalPath, { ...base, state: 'done' })
    await clearMigrationJournal(journalPath)
    expect(await readMigrationJournal(journalPath)).toBeUndefined()
  })
})
