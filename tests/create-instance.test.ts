import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDataPaths } from '../src/core/data/paths'
import { businessError, type BusinessError } from '../src/shared/errors'
import type { InstanceRecord } from '../src/shared/dto'

const mocks = vi.hoisted(() => ({
  provisionVanilla: vi.fn(),
  createAdapter: vi.fn(),
  install: vi.fn(),
  resolveInstallerJava: vi.fn()
}))

vi.mock('../src/core/game/vanilla', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/game/vanilla')>()
  return {
    ...actual,
    provisionVanilla: mocks.provisionVanilla,
    currentPlatform: () => ({ name: 'osx', arch: 'arm64' })
  }
})

vi.mock('../src/core/loaders/registry', () => ({
  createLoaderAdapter: mocks.createAdapter
}))

vi.mock('../src/core/java/installer', () => ({
  resolveInstallerJava: mocks.resolveInstallerJava
}))

import { createInstance } from '../src/core/instances/create'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-create-instance-'))
  mocks.provisionVanilla.mockReset().mockResolvedValue({ javaMajor: 21 })
  mocks.createAdapter.mockReset().mockReturnValue({ type: 'forge', install: mocks.install })
  mocks.install.mockReset().mockResolvedValue({
    versionId: 'forge-47.2.0-1.20.1',
    fileCount: 3,
    sources: []
  })
  mocks.resolveInstallerJava.mockReset().mockResolvedValue({
    major: 17,
    path: '/opt/java/17/bin/java'
  })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

function options(): Parameters<typeof createInstance>[0] {
  return {
    dataPaths: createDataPaths(root),
    minecraftVersion: '1.20.1',
    loader: 'forge' as const,
    loaderVersion: '47.2.0',
    java: { mode: 'auto' as const },
    strategy: 'official' as const,
    mirrorBase: null
  }
}

describe('createInstance', () => {
  it('resolves processor Java, records both majors and commits a manual instance', async () => {
    mocks.install.mockResolvedValue({
      versionId: 'forge-47.2.0-1.20.1',
      fileCount: 3,
      sources: [],
      installerJavaMajor: 8
    })
    const created = await createInstance(options())

    expect(mocks.resolveInstallerJava).toHaveBeenCalledWith(
      expect.objectContaining({
        loader: 'forge',
        minecraftVersion: '1.20.1',
        loaderVersion: '47.2.0',
        runtimesDir: join(root, 'cache', 'runtimes'),
        downloadsDir: join(root, 'cache', 'downloads'),
        strategy: 'official'
      })
    )
    expect(mocks.install).toHaveBeenCalledWith(
      expect.objectContaining({
        installerJavaPath: '/opt/java/17/bin/java',
        minecraftVersion: '1.20.1'
      })
    )
    expect(created.record).toMatchObject({
      schemaVersion: 2,
      loader: { type: 'forge', version: '47.2.0', versionId: 'forge-47.2.0-1.20.1' },
      runtimeJavaMajor: 21,
      installerJavaMajor: 17,
      java: { mode: 'auto' },
      source: { kind: 'manual' },
      modCount: 0
    })
    const onDisk = JSON.parse(
      await readFile(join(created.instanceDir, 'instance.json'), 'utf8')
    ) as InstanceRecord
    expect(onDisk).toEqual(created.record)
    await expect(readdir(join(created.instanceDir, '.minecraft'))).resolves.toEqual([])
  })

  it('falls back to the adapter installer Java major when no requirement is resolved', async () => {
    mocks.createAdapter.mockReturnValue({ type: 'fabric', install: mocks.install })
    mocks.resolveInstallerJava.mockResolvedValue({})
    mocks.install.mockResolvedValue({
      versionId: 'fabric-loader-0.16.9-1.20.1',
      fileCount: 1,
      sources: [],
      installerJavaMajor: 17
    })
    const created = await createInstance({
      ...options(),
      loader: 'fabric',
      loaderVersion: '0.16.9'
    })
    expect(created.record.installerJavaMajor).toBe(17)
    expect(mocks.install).toHaveBeenCalledWith(
      expect.not.objectContaining({ installerJavaPath: expect.anything() })
    )
  })

  it('cleans the staging directory when processor Java resolution fails', async () => {
    mocks.resolveInstallerJava.mockRejectedValue(
      businessError('JAVA_INCOMPATIBLE', {
        context: { reason: 'installer-java-requirement-unknown' }
      })
    )
    const error = await captureError(createInstance(options()))
    expect(error.code).toBe('JAVA_INCOMPATIBLE')
    expect(mocks.install).not.toHaveBeenCalled()
    await expect(readdir(join(root, 'staging'))).resolves.toEqual([])
  })

  it('fails explicitly when the runtime Java requirement is unknown', async () => {
    mocks.provisionVanilla.mockResolvedValue({ javaMajor: undefined })
    const error = await captureError(
      createInstance({ ...options(), minecraftVersion: '1.99', loader: 'fabric' })
    )
    expect(error.code).toBe('JAVA_INCOMPATIBLE')
    expect(error.context).toMatchObject({ reason: 'java-requirement-unknown' })
    expect(mocks.resolveInstallerJava).not.toHaveBeenCalled()
    await expect(readdir(join(root, 'staging'))).resolves.toEqual([])
  })

  it('rejects missing adapters before creating staging content', async () => {
    mocks.createAdapter.mockReturnValue(undefined)
    const error = await captureError(createInstance(options()))
    expect(error.code).toBe('LOADER_UNSUPPORTED')
    expect(mocks.provisionVanilla).not.toHaveBeenCalled()
  })

  it('cleans staging when the adapter install fails', async () => {
    mocks.install.mockRejectedValue(businessError('LOADER_INSTALL_FAILED'))
    const error = await captureError(createInstance(options()))
    expect(error.code).toBe('LOADER_INSTALL_FAILED')
    await expect(readdir(join(root, 'staging'))).resolves.toEqual([])
  })
})
