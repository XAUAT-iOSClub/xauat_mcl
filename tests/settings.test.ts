import { existsSync } from 'node:fs'
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { quarantineFile, readJsonFile, writeJsonAtomic } from '../src/core/fs/atomic'
import {
  defaultSettings,
  mergeSettings,
  SETTINGS_SCHEMA_VERSION,
  SettingsStore
} from '../src/core/settings'
import type { Settings, SettingsPatch } from '../src/shared/dto'
import type { BusinessError } from '../src/shared/errors'

let tempDir: string
let settingsPath: string

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'xauatmcl-settings-'))
  settingsPath = join(tempDir, 'state', 'settings.json')
})

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true })
})

function captureBusinessError(action: () => unknown): BusinessError {
  try {
    action()
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError to be thrown')
}

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

function validSettings(): Settings {
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    download: { ...defaultSettings().download, strategy: 'official' },
    java: { mode: 'manual', path: '/opt/java/bin/java' },
    memory: { minMb: 2048, maxMb: 8192 },
    storage: { ...defaultSettings().storage },
    lastInstanceId: 'instance-demo',
    manualSteps: { registrationConfirmed: true }
  }
}

describe('SettingsStore.load', () => {
  it('returns defaults without warnings when the settings file is missing', async () => {
    const result = await new SettingsStore(settingsPath).load()

    expect(result.settings).toEqual(defaultSettings())
    expect(result.settings.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION)
    expect(result.settings.java).toEqual({ mode: 'auto' })
    expect(result.warnings).toEqual([])
    await expect(access(settingsPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('round-trips valid settings through save and load', async () => {
    const settings = validSettings()
    const store = new SettingsStore(settingsPath)
    await store.save(settings)

    const onDisk = JSON.parse(await readFile(settingsPath, 'utf8')) as Settings
    expect(onDisk).toEqual(settings)

    const reloaded = await new SettingsStore(settingsPath).load()
    expect(reloaded.warnings).toEqual([])
    expect(reloaded.settings).toEqual(settings)
  })

  it('quarantines malformed JSON, keeps a backup, and returns defaults with SETTINGS_CORRUPTED', async () => {
    const raw = '{"schemaVersion": 1, "download": '
    await mkdir(dirname(settingsPath), { recursive: true })
    await writeFile(settingsPath, raw, 'utf8')

    const result = await new SettingsStore(settingsPath).load()

    expect(result.settings).toEqual(defaultSettings())
    expect(result.warnings).toHaveLength(1)
    const warning = result.warnings[0]
    expect(warning.code).toBe('SETTINGS_CORRUPTED')
    expect(warning.context?.reason).toBe('SyntaxError')

    const recoveryPath = warning.context?.recoveryPath
    expect(typeof recoveryPath).toBe('string')
    if (typeof recoveryPath !== 'string') throw new Error('missing recoveryPath')
    expect(recoveryPath.startsWith(`${settingsPath}.corrupted-`)).toBe(true)
    expect(existsSync(recoveryPath)).toBe(true)
    expect(await readFile(recoveryPath, 'utf8')).toBe(raw)

    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual(defaultSettings())
  })

  it('keeps a future-schema file untouched and runs with defaults', async () => {
    const invalid = { ...validSettings(), schemaVersion: 99 }
    const raw = JSON.stringify(invalid, null, 2)
    await mkdir(dirname(settingsPath), { recursive: true })
    await writeFile(settingsPath, raw, 'utf8')

    const store = new SettingsStore(settingsPath)
    const result = await store.load()

    expect(result.settings).toEqual(defaultSettings())
    expect(result.warnings).toHaveLength(1)
    const warning = result.warnings[0]
    expect(warning.code).toBe('SETTINGS_INVALID')
    expect(warning.context?.reason).toBe('SETTINGS_FUTURE_SCHEMA')
    expect(warning.context?.schemaVersion).toBe(99)
    expect(await readFile(settingsPath, 'utf8')).toBe(raw)
    const entries = await readdir(dirname(settingsPath))
    expect(entries.some((entry) => entry.startsWith('settings.json.corrupted-'))).toBe(false)
    await expect(store.save(defaultSettings())).rejects.toMatchObject({
      code: 'SETTINGS_INVALID'
    })
  })
})

describe('SettingsStore validation', () => {
  it('rejects invalid patches with SETTINGS_INVALID and leaves the file untouched', async () => {
    const store = new SettingsStore(settingsPath)
    const saved = validSettings()
    await store.save(saved)
    const before = await readFile(settingsPath, 'utf8')

    const memoryError = await captureAsyncBusinessError(store.update({ memory: { minMb: 128 } }))
    expect(memoryError.code).toBe('SETTINGS_INVALID')
    expect(memoryError.context).toMatchObject({ field: 'memory.minMb' })

    const rangeError = await captureAsyncBusinessError(
      store.update({ memory: { minMb: 8192, maxMb: 1024 } })
    )
    expect(rangeError.code).toBe('SETTINGS_INVALID')
    expect(rangeError.context).toMatchObject({ field: 'memory' })

    const strategyPatch = { download: { strategy: 'ftp' } } as unknown as SettingsPatch
    const strategyError = await captureAsyncBusinessError(store.update(strategyPatch))
    expect(strategyError.code).toBe('SETTINGS_INVALID')
    expect(strategyError.context).toMatchObject({ field: 'download.strategy' })

    expect(await readFile(settingsPath, 'utf8')).toBe(before)

    const saveError = await captureAsyncBusinessError(
      store.save({ ...saved, memory: { minMb: 0, maxMb: 10 } })
    )
    expect(saveError.code).toBe('SETTINGS_INVALID')
    expect(await readFile(settingsPath, 'utf8')).toBe(before)
  })

  it('serializes concurrent updates so no patch is lost', async () => {
    const store = new SettingsStore(settingsPath)
    await store.save(validSettings())

    await Promise.all([
      store.update({ memory: { minMb: 2048, maxMb: 4096 } }),
      store.update({ download: { strategy: 'auto' } }),
      store.update({ manualSteps: { registrationConfirmed: false } })
    ])

    const onDisk = JSON.parse(await readFile(settingsPath, 'utf8')) as Settings
    expect(onDisk.memory).toEqual({ minMb: 2048, maxMb: 4096 })
    expect(onDisk.download).toEqual(defaultSettings().download)
    expect(onDisk.manualSteps).toEqual({ registrationConfirmed: false })
  })

  it.skipIf(process.getuid?.() === 0)(
    'reports SETTINGS_WRITE_FAILED and preserves the previous file when the directory is read-only',
    async () => {
      const store = new SettingsStore(settingsPath)
      const saved = validSettings()
      await store.save(saved)
      const before = await readFile(settingsPath, 'utf8')
      const directory = dirname(settingsPath)
      await chmod(directory, 0o500)
      try {
        const error = await captureAsyncBusinessError(
          store.update({ memory: { minMb: 2048, maxMb: 4096 } })
        )
        expect(error.code).toBe('SETTINGS_WRITE_FAILED')
        expect(error.context).toMatchObject({ directory, reason: 'EACCES' })
      } finally {
        await chmod(directory, 0o700)
      }

      expect(await readFile(settingsPath, 'utf8')).toBe(before)
      expect(await readdir(directory)).toEqual(['settings.json'])
    }
  )
})

describe('mergeSettings', () => {
  it('clears java.path and java.runtimeId when mode becomes auto', () => {
    const manual = mergeSettings(defaultSettings(), {
      java: { mode: 'manual', path: '  /opt/java/bin/java  ' }
    })
    expect(manual.java).toEqual({ mode: 'manual', path: '/opt/java/bin/java' })

    const manualToAuto = mergeSettings(manual, { java: { mode: 'auto' } })
    expect(manualToAuto.java).toEqual({ mode: 'auto' })
    expect('path' in manualToAuto.java).toBe(false)
    expect('runtimeId' in manualToAuto.java).toBe(false)

    const managed = mergeSettings(defaultSettings(), {
      java: { mode: 'managed', runtimeId: 'temurin-21' }
    })
    expect(managed.java).toEqual({ mode: 'managed', runtimeId: 'temurin-21' })

    const managedToAuto = mergeSettings(managed, { java: { mode: 'auto' } })
    expect(managedToAuto.java).toEqual({ mode: 'auto' })
    expect('path' in managedToAuto.java).toBe(false)
    expect('runtimeId' in managedToAuto.java).toBe(false)
  })

  it('keeps unrelated sections when patching one section', () => {
    const merged = mergeSettings(defaultSettings(), {
      manualSteps: { registrationConfirmed: true }
    })
    expect(merged.manualSteps.registrationConfirmed).toBe(true)
    expect(merged.download).toEqual(defaultSettings().download)
    expect(merged.memory).toEqual(defaultSettings().memory)
  })

  it('supports clearing lastInstanceId with null', () => {
    const withInstance = mergeSettings(defaultSettings(), { lastInstanceId: 'instance-a' })
    expect(withInstance.lastInstanceId).toBe('instance-a')

    const cleared = mergeSettings(withInstance, { lastInstanceId: null })
    expect('lastInstanceId' in cleared).toBe(false)
  })

  it('rejects non-object patches and invalid java selections', () => {
    const patchError = captureBusinessError(() =>
      mergeSettings(defaultSettings(), null as unknown as SettingsPatch)
    )
    expect(patchError.code).toBe('SETTINGS_INVALID')
    expect(patchError.context).toMatchObject({ field: 'patch' })

    const manualError = captureBusinessError(() =>
      mergeSettings(defaultSettings(), { java: { mode: 'manual' } })
    )
    expect(manualError.code).toBe('SETTINGS_INVALID')
    expect(manualError.context).toMatchObject({ field: 'java.path' })

    const relativeError = captureBusinessError(() =>
      mergeSettings(defaultSettings(), { java: { mode: 'manual', path: 'bin/java' } })
    )
    expect(relativeError.code).toBe('SETTINGS_INVALID')
    expect(relativeError.context).toMatchObject({ field: 'java.path' })

    const windowsPath = mergeSettings(defaultSettings(), {
      java: { mode: 'manual', path: 'C:\\Java\\bin\\java.exe' }
    })
    expect(windowsPath.java).toEqual({ mode: 'manual', path: 'C:\\Java\\bin\\java.exe' })

    const runtimeError = captureBusinessError(() =>
      mergeSettings(defaultSettings(), { java: { mode: 'managed', runtimeId: '../bad id' } })
    )
    expect(runtimeError.code).toBe('SETTINGS_INVALID')
    expect(runtimeError.context).toMatchObject({ field: 'java.runtimeId' })
  })
})

describe('atomic file helpers', () => {
  it('reports missing and corrupt JSON reads', async () => {
    expect(await readJsonFile(join(tempDir, 'absent.json'))).toEqual({
      ok: false,
      reason: 'missing'
    })

    const corruptPath = join(tempDir, 'corrupt.json')
    await writeFile(corruptPath, '{nope', 'utf8')
    expect(await readJsonFile(corruptPath)).toMatchObject({
      ok: false,
      reason: 'corrupt',
      raw: '{nope'
    })
  })

  it('writes atomically and round-trips without leaving temp files', async () => {
    const target = join(tempDir, 'deep', 'nested', 'value.json')
    await writeJsonAtomic(target, { hello: 'world' })

    expect(await readJsonFile(target)).toEqual({ ok: true, value: { hello: 'world' } })
    expect(await readdir(join(tempDir, 'deep', 'nested'))).toEqual(['value.json'])
  })

  it('quarantines a file by renaming it with a timestamp suffix', async () => {
    const source = join(tempDir, 'to-quarantine.json')
    await writeFile(source, 'original-content', 'utf8')

    const target = await quarantineFile(source)

    expect(target.startsWith(`${source}.corrupted-`)).toBe(true)
    expect(existsSync(source)).toBe(false)
    expect(existsSync(target)).toBe(true)
    expect(await readFile(target, 'utf8')).toBe('original-content')
  })
})
