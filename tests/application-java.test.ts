import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { DEFAULT_ROOT_ID } from '../src/core/instances/roots'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstanceRecord, JavaCandidate, TaskSnapshot } from '../src/shared/dto'
import type { BusinessError } from '../src/shared/errors'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0',
    isPackaged: false
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn()
  },
  safeStorage: {
    isEncryptionAvailable: () => false
  },
  shell: {
    openPath: vi.fn(),
    openExternal: vi.fn()
  }
}))

const javaState = vi.hoisted(() => ({
  scans: [] as Array<Record<string, unknown>>,
  candidates: [] as JavaCandidate[],
  installs: [] as Array<{ major: number; arch: string; targetInstanceId?: string }>
}))

vi.mock('../src/core/java/detect', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/java/detect')>()
  return {
    ...actual,
    scanJava: vi.fn(async (options: Record<string, unknown>) => {
      javaState.scans.push(options)
      const candidates = javaState.candidates
      return {
        candidates,
        selected: candidates.find((candidate) => candidate.compatible),
        requiredMajor: options.requiredMajor,
        systemArch: options.systemArch
      }
    }),
    resolveJavaExecutable: vi.fn(async (path: string) => path),
    probeJava: vi.fn(async (path: string) => ({
      path,
      version: '17.0.1',
      major: 17,
      arch: 'arm64'
    }))
  }
})

vi.mock('../src/core/java/runtime', () => ({
  AdoptiumRuntimeProvider: class {
    async resolve(input: { major: number; arch: string }): Promise<Record<string, unknown>> {
      return {
        id: `temurin-${input.major}-${input.arch}`,
        version: `${input.major}.0.1+12`,
        major: input.major,
        arch: input.arch,
        archiveName: `OpenJDK-${input.major}.zip`,
        archiveType: 'zip',
        download: { official: ['https://example.invalid/java.zip'], mirror: [] },
        expected: { sha256: '0'.repeat(64), size: 1 }
      }
    }
  },
  installManagedRuntime: vi.fn(
    async (options: { descriptor: { id: string; major: number; arch: string } }) => {
      javaState.installs.push({
        major: options.descriptor.major,
        arch: options.descriptor.arch
      })
      return {
        id: options.descriptor.id,
        path: `/managed/${options.descriptor.id}/bin/java`,
        version: `${options.descriptor.major}.0.1+12`,
        major: options.descriptor.major,
        arch: options.descriptor.arch
      }
    }
  )
}))

import { normalizeArch } from '../src/core/java/detect'
import { ApplicationService } from '../src/main/services/application'

const INSTANCE_ID = '11111111-1111-4111-8111-111111111111'

let root: string
let service: ApplicationService | null = null

beforeEach(async () => {
  javaState.scans.length = 0
  javaState.candidates.length = 0
  javaState.installs.length = 0
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-app-java-'))
})

afterEach(async () => {
  await service?.shutdown()
  service = null
  await rm(root, { recursive: true, force: true })
})

async function createService(): Promise<ApplicationService> {
  service = await ApplicationService.create({
    dataRoot: root,
    broadcast: vi.fn(),
    credentialStore: null
  })
  return service
}

function recordFor(
  overrides: Partial<Pick<InstanceRecord, 'minecraftVersion' | 'runtimeJavaMajor' | 'java'>> = {}
): InstanceRecord {
  return {
    schemaVersion: 3,
    rootId: DEFAULT_ROOT_ID,
    revision: 1,
    id: INSTANCE_ID,
    name: 'Java Test',
    directory: INSTANCE_ID,
    minecraftVersion: overrides.minecraftVersion ?? '1.20.1',
    loader: {
      type: 'fabric',
      version: '0.16.9',
      versionId: `fabric-loader-0.16.9-${overrides.minecraftVersion ?? '1.20.1'}`
    },
    java: overrides.java ?? { mode: 'auto' },
    ...(overrides.runtimeJavaMajor !== undefined
      ? { runtimeJavaMajor: overrides.runtimeJavaMajor }
      : { runtimeJavaMajor: 17 }),
    source: { kind: 'local', fileName: 'pack.mrpack', sha256: 'a'.repeat(64) },
    installedAt: '2026-12-07T00:00:00.000Z',
    installTaskId: 'task-java',
    modCount: 0
  }
}

async function writeInstance(record: InstanceRecord): Promise<void> {
  const instanceDir = join(root, 'instances', record.id)
  await mkdir(join(instanceDir, '.minecraft'), { recursive: true })
  await writeFile(join(instanceDir, 'instance.json'), JSON.stringify(record), 'utf8')
}

async function readRecord(instanceId = INSTANCE_ID): Promise<InstanceRecord> {
  return JSON.parse(
    await readFile(join(root, 'instances', instanceId, 'instance.json'), 'utf8')
  ) as InstanceRecord
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

function candidate(overrides: Partial<JavaCandidate> = {}): JavaCandidate {
  return {
    path: '/opt/java/bin/java',
    version: '17.0.1',
    major: 17,
    arch: 'arm64',
    source: 'managed',
    managedRuntimeId: 'temurin-17-arm64',
    compatible: true,
    ...overrides
  }
}

async function waitForTask(taskId: string): Promise<TaskSnapshot> {
  const deadline = Date.now() + 5000
  for (;;) {
    const task = await service!.getTask(taskId)
    if (task.status === 'succeeded' || task.status === 'failed' || task.status === 'cancelled') {
      return task
    }
    if (Date.now() > deadline) throw new Error(`task ${taskId} did not finish`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('ApplicationService per-instance Java', () => {
  it('scans with the instance Java requirement instead of the global default', async () => {
    await writeInstance(recordFor({ runtimeJavaMajor: 17 }))
    const app = await createService()

    const scan = await app.scanInstanceJava(INSTANCE_ID)

    expect(scan.requiredMajor).toBe(17)
    expect(javaState.scans).toHaveLength(1)
    expect(javaState.scans[0]).toMatchObject({
      requiredMajor: 17,
      systemArch: normalizeArch(process.arch)
    })
  })

  it('rejects an unknown Java requirement instead of guessing', async () => {
    const record = recordFor({ minecraftVersion: '26.1' })
    delete record.runtimeJavaMajor
    await writeInstance(record)
    const app = await createService()

    const error = await captureError(app.scanInstanceJava(INSTANCE_ID))
    expect(error.code).toBe('JAVA_INCOMPATIBLE')
    expect(error.context).toMatchObject({ reason: 'java-requirement-unknown' })
    expect(javaState.scans).toHaveLength(0)
  })

  it('selects auto and managed runtimes on the instance record only', async () => {
    await writeInstance(recordFor())
    const app = await createService()
    javaState.candidates.push(candidate())

    const automatic = await app.selectInstanceJava(INSTANCE_ID, { mode: 'auto' })
    expect(automatic.java).toEqual({ mode: 'auto' })

    const managed = await app.selectInstanceJava(INSTANCE_ID, {
      mode: 'managed',
      runtimeId: 'temurin-17-arm64'
    })
    expect(managed.java).toEqual({ mode: 'managed', runtimeId: 'temurin-17-arm64' })
    expect((await readRecord()).java).toEqual({
      mode: 'managed',
      runtimeId: 'temurin-17-arm64'
    })
    expect(app.getSettings().java).not.toEqual({
      mode: 'managed',
      runtimeId: 'temurin-17-arm64'
    })
  })

  it('rejects an incompatible manual path without changing the record', async () => {
    await writeInstance(recordFor())
    const app = await createService()
    javaState.candidates.push(
      candidate({ path: '/opt/java8/bin/java', major: 8, compatible: false })
    )

    const error = await captureError(
      app.selectInstanceJava(INSTANCE_ID, { mode: 'manual', path: '/opt/java8/bin/java' })
    )
    expect(error.code).toBe('JAVA_INCOMPATIBLE')
    expect((await readRecord()).java).toEqual({ mode: 'auto' })
  })

  it('installs the instance requirement and records the managed runtime', async () => {
    await writeInstance(recordFor({ runtimeJavaMajor: 17 }))
    await createService()
    const before = service!.getSettings().java

    const snapshot = await service!.installInstanceJava(INSTANCE_ID)
    const finished = await waitForTask(snapshot.id)

    const arch = normalizeArch(process.arch)
    const runtimeId = `temurin-17-${arch}`
    expect(finished.status).toBe('succeeded')
    expect(finished.target.runtimeId).toBe(runtimeId)
    expect(javaState.installs).toEqual([{ major: 17, arch }])
    expect((await readRecord()).java).toEqual({ mode: 'managed', runtimeId })
    expect(service!.getSettings().java).toEqual(before)
  })

  it('keeps managed runtimes for different Java majors per instance', async () => {
    const legacyId = '22222222-2222-4222-8222-222222222222'
    const legacy = recordFor({ minecraftVersion: '1.12.2', runtimeJavaMajor: 8 })
    legacy.id = legacyId
    legacy.directory = legacyId
    legacy.name = 'Legacy Java Test'
    legacy.loader = {
      type: 'fabric',
      version: '0.16.9',
      versionId: 'fabric-loader-0.16.9-1.12.2'
    }
    await writeInstance(recordFor({ runtimeJavaMajor: 17 }))
    await writeInstance(legacy)
    await createService()

    const modernTask = await service!.installInstanceJava(INSTANCE_ID)
    const legacyTask = await service!.installInstanceJava(legacyId)
    expect((await waitForTask(modernTask.id)).status).toBe('succeeded')
    expect((await waitForTask(legacyTask.id)).status).toBe('succeeded')

    const arch = normalizeArch(process.arch)
    expect(javaState.installs).toEqual([
      { major: 17, arch },
      { major: 8, arch }
    ])
    expect((await readRecord()).java).toEqual({
      mode: 'managed',
      runtimeId: `temurin-17-${arch}`
    })
    expect((await readRecord(legacyId)).java).toEqual({
      mode: 'managed',
      runtimeId: `temurin-8-${arch}`
    })
  })
})
