import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  assertRepairPlan,
  buildRecheckSummary,
  completeRepairJournal,
  createRepairPlan,
  executeFileRepair,
  listRepairJournals,
  readRepairJournal
} from '../src/core/diagnostics/repair'
import { actionRefs } from '../src/core/diagnostics/rules'
import type { DiagnosticActionId, DiagnosticReport } from '../src/shared/dto-capabilities'
import type { InstanceRecord } from '../src/shared/dto'
import type { BusinessError } from '../src/shared/errors'

const INSTANCE_ID = '11111111-2222-4333-8444-555555555555'
const ROOT_ID = '99999999-8888-4777-8666-555555555555'
const FIXED_NOW = (): Date => new Date('2026-01-01T00:00:00.000Z')

let root: string
let instanceDir: string
let minecraftDir: string
let modsDir: string
let trashDir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-diagnostics-repair-'))
  instanceDir = join(root, 'instances', INSTANCE_ID)
  minecraftDir = join(instanceDir, '.minecraft')
  modsDir = join(minecraftDir, 'mods')
  trashDir = join(root, 'trash')
  await mkdir(modsDir, { recursive: true })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function makeInstance(revision = 3): InstanceRecord {
  return {
    schemaVersion: 3,
    id: INSTANCE_ID,
    name: '诊断测试实例',
    directory: INSTANCE_ID,
    rootId: ROOT_ID,
    minecraftVersion: '1.20.1',
    loader: {
      type: 'fabric',
      version: '0.16.9',
      versionId: 'fabric-loader-0.16.9-1.20.1'
    },
    java: { mode: 'auto' },
    revision,
    source: { kind: 'manual' },
    installedAt: '2026-01-01T00:00:00.000Z',
    installTaskId: 'task-diagnostics',
    modCount: 0
  }
}

function makeReport(actions: DiagnosticActionId[]): DiagnosticReport {
  return {
    analyzedAt: '2026-01-01T00:00:00.000Z',
    runId: 'run-1',
    findings:
      actions.length === 0
        ? []
        : [
            {
              ruleId: 'test-rule',
              version: 1,
              category: 'mods',
              confidence: 'high',
              title: '测试发现',
              description: '测试发现',
              evidence: [],
              actions: actionRefs(actions)
            }
          ],
    logSource: 'game',
    truncated: false,
    unknown: actions.length === 0,
    readBytes: 0,
    readLines: 0
  }
}

function makePlan(
  actions: DiagnosticActionId[],
  instance = makeInstance()
): ReturnType<typeof createRepairPlan> {
  return createRepairPlan({
    instance,
    report: makeReport(actions),
    actions,
    now: FIXED_NOW
  })
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

async function writeMod(name: string, content: string): Promise<string> {
  const path = join(modsDir, name)
  await writeFile(path, content)
  return path
}

async function writeLock(entries: Array<Record<string, unknown>>): Promise<void> {
  await writeFile(
    join(instanceDir, 'resource-lock.json'),
    JSON.stringify({ schema: 1, entries }),
    'utf8'
  )
}

function captureSync(action: () => unknown): BusinessError {
  try {
    action()
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError')
}

async function captureAsync(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('createRepairPlan / assertRepairPlan', () => {
  it('builds a revision-bound plan and drops actions the DTO cannot express', () => {
    const instance = makeInstance()
    const plan = makePlan(['verify-files', 'disable-mod'], instance)

    expect(plan.instanceId).toBe(INSTANCE_ID)
    expect(plan.revision).toBe(instance.revision)
    expect(plan.runId).toBe('run-1')
    expect(plan.actions.map((action) => action.actionId)).toEqual(['verify-files'])
    expect(plan.actions[0]?.description).toContain('校验')
    expect(plan.actions[0]?.requiresBackup).toBe(true)
    expect(Date.parse(plan.expiresAt) - Date.parse(plan.createdAt)).toBe(10 * 60 * 1000)
  })

  it('rejects requested actions the findings do not allow', () => {
    const instance = makeInstance()
    const error = captureSync(() =>
      createRepairPlan({
        instance,
        report: makeReport(['verify-files']),
        actions: ['relogin'],
        now: FIXED_NOW
      })
    )
    expect(error.code).toBe('REPAIR_NOT_APPLICABLE')
  })

  it('rejects expired plans', () => {
    const instance = makeInstance()
    const plan = makePlan(['verify-files'], instance)
    const error = captureSync(() =>
      assertRepairPlan(plan, instance, () => new Date('2026-01-01T00:11:00.000Z'))
    )
    expect(error.code).toBe('REPAIR_PLAN_EXPIRED')
  })

  it('rejects plans whose instance revision changed', () => {
    const instance = makeInstance()
    const plan = makePlan(['verify-files'], instance)
    const error = captureSync(() => assertRepairPlan(plan, makeInstance(4), FIXED_NOW))
    expect(error.code).toBe('REPAIR_NOT_APPLICABLE')
  })
})

describe('executeFileRepair', () => {
  it('disables user-selected mod files through the plan guard', async () => {
    const source = await writeMod('example.jar', 'jar-bytes')
    const instance = makeInstance()
    const plan = makePlan(['disable-mod'], instance)

    const result = await executeFileRepair({
      instance,
      plan,
      instanceDir,
      selectedModFiles: ['example.jar'],
      trashDir,
      now: FIXED_NOW
    })

    expect(result.modsDisabled).toEqual(['example.jar'])
    expect(result.done).toContain('disable-mod')
    expect(result.skipped).toEqual([])
    expect(existsSync(source)).toBe(false)
    expect(await readFile(`${source}.disabled`, 'utf8')).toBe('jar-bytes')
    expect(await listRepairJournals(trashDir)).toEqual([])
  })

  it('validates selected mod basenames and duplicates', async () => {
    const instance = makeInstance()
    const plan = makePlan(['disable-mod'], instance)
    for (const selectedModFiles of [
      ['../evil.jar'],
      ['not-a-jar.txt'],
      ['a.jar', 'a.jar'],
      Array.from({ length: 101 }, (_, index) => `mod-${index}.jar`)
    ]) {
      const error = await captureAsync(
        executeFileRepair({
          instance,
          plan,
          instanceDir,
          selectedModFiles,
          trashDir,
          now: FIXED_NOW
        })
      )
      expect(error.code).toBe('INVALID_INPUT')
    }
  })

  it('quarantines corrupted managed files and preserves good ones', async () => {
    const goodContent = 'good-jar-bytes'
    const badContent = 'corrupt-jar-bytes'
    await writeMod('good.jar', goodContent)
    const badPath = await writeMod('bad.jar', badContent)
    await mkdir(join(minecraftDir, 'saves', 'world'), { recursive: true })
    const savePath = join(minecraftDir, 'saves', 'world', 'level.dat')
    await writeFile(savePath, 'save-data')
    await writeLock([
      { relativePath: 'mods/good.jar', sha256: sha256(goodContent) },
      { relativePath: 'mods/bad.jar', sha256: sha256('different-content') },
      { relativePath: 'mods/missing.jar', sha256: sha256('missing-content') },
      { relativePath: 'saves/world/level.dat', sha256: sha256('different-content') }
    ])

    const instance = makeInstance()
    const plan = makePlan(['verify-files'], instance)
    const result = await executeFileRepair({
      instance,
      plan,
      instanceDir,
      trashDir,
      now: FIXED_NOW
    })

    expect(result.done).toContain('verify-files')
    expect(result.filesQuarantined).toEqual(['mods/bad.jar'])
    expect(result.skipped.some((item) => item.reason === 'missing:mods/missing.jar')).toBe(true)
    expect(
      result.skipped.some((item) => item.reason === 'user-content:saves/world/level.dat')
    ).toBe(true)
    expect(existsSync(join(modsDir, 'good.jar'))).toBe(true)
    expect(existsSync(badPath)).toBe(false)
    expect(existsSync(savePath)).toBe(true)
    expect(await listRepairJournals(trashDir)).toEqual([])

    const trashEntries = await readdir(trashDir)
    expect(trashEntries).toHaveLength(1)
    expect(await readFile(join(trashDir, trashEntries[0]!, 'mods', 'bad.jar'), 'utf8')).toBe(
      badContent
    )
  })

  it('leaves a journal when interrupted and recovers on retry', async () => {
    await writeMod('one.jar', 'one')
    await writeMod('two.jar', 'two')
    await writeLock([
      { relativePath: 'mods/one.jar', sha256: sha256('different-one') },
      { relativePath: 'mods/two.jar', sha256: sha256('different-two') }
    ])

    const instance = makeInstance()
    const plan = makePlan(['verify-files'], instance)
    const firstSource = join(modsDir, 'one.jar')
    const signal = {
      get aborted(): boolean {
        // Abort once the first file has actually left its place.
        return !existsSync(firstSource)
      }
    } as AbortSignal

    const error = await captureAsync(
      executeFileRepair({
        instance,
        plan,
        instanceDir,
        trashDir,
        signal,
        now: FIXED_NOW
      })
    )
    expect(error.code).toBe('TASK_CANCELLED')

    const journals = await listRepairJournals(trashDir)
    expect(journals).toHaveLength(1)
    const journal = await readRepairJournal(journals[0]!)
    expect(journal?.planId).toBe(plan.planId)
    expect(journal?.entries.map((entry) => entry.relativePath)).toEqual([
      'mods/one.jar',
      'mods/two.jar'
    ])
    expect(existsSync(firstSource)).toBe(false)
    expect(existsSync(join(modsDir, 'two.jar'))).toBe(true)

    const completeError = await captureAsync(completeRepairJournal(journals[0]!))
    expect(completeError.code).toBe('IO_ERROR')

    const retry = await executeFileRepair({
      instance,
      plan,
      instanceDir,
      trashDir,
      now: FIXED_NOW
    })
    expect(retry.filesQuarantined).toEqual(['mods/two.jar'])
    expect(existsSync(join(modsDir, 'two.jar'))).toBe(false)
    expect(await listRepairJournals(trashDir)).toEqual([])
  })

  it('returns manual actions as skipped without touching files', async () => {
    const instance = makeInstance()
    const plan = makePlan(['install-java', 'relogin'], instance)
    const result = await executeFileRepair({
      instance,
      plan,
      instanceDir,
      trashDir,
      now: FIXED_NOW
    })
    expect(result.done).toEqual([])
    expect(result.skipped).toEqual([
      { action: 'install-java', reason: 'manual' },
      { action: 'relogin', reason: 'manual' }
    ])
  })
})

describe('buildRecheckSummary', () => {
  it('detects resolved, remaining and new findings', () => {
    const before = makeReport(['verify-files'])
    const after = makeReport([])
    const improved = buildRecheckSummary(before, after)
    expect(improved.improved).toBe(true)
    expect(improved.resolvedFindingIds).toEqual(['test-rule'])
    expect(improved.newFindingIds).toEqual([])

    const regressed = buildRecheckSummary(after, before)
    expect(regressed.improved).toBe(false)
    expect(regressed.newFindingIds).toEqual(['test-rule'])

    const unchanged = buildRecheckSummary(before, before)
    expect(unchanged.improved).toBe(false)
    expect(unchanged.remainingFindingIds).toEqual(['test-rule'])
  })
})
