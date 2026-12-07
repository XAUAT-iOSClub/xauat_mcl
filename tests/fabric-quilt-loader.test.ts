import { beforeEach, describe, expect, it, vi } from 'vitest'
import { businessError, type BusinessError } from '../src/shared/errors'
import type { LoaderInstallContext } from '../src/core/loaders/types'

const mocks = vi.hoisted(() => ({
  resolveFabric: vi.fn(),
  resolveQuilt: vi.fn(),
  execute: vi.fn(),
  createRuntime: vi.fn(),
  installLibraries: vi.fn()
}))

vi.mock('@xmcl/installer', () => ({
  resolveFabricInstallManifest: mocks.resolveFabric,
  resolveQuiltInstallManifest: mocks.resolveQuilt,
  executeInstallManifest: mocks.execute
}))

vi.mock('../src/core/loaders/runtime', () => ({
  createLoaderRuntime: mocks.createRuntime
}))

vi.mock('../src/core/loaders/common', () => ({
  installResolvedLibraries: mocks.installLibraries
}))

import { FabricLoaderAdapter } from '../src/core/loaders/fabric'
import { QuiltLoaderAdapter } from '../src/core/loaders/quilt'

interface FakeRuntime {
  stats: { fileCount: number; sources: string[] }
  download: ReturnType<typeof vi.fn>
}

let runtime: FakeRuntime

function context(overrides: Partial<LoaderInstallContext> = {}): LoaderInstallContext {
  return {
    gameRoot: '/games',
    minecraftVersion: '1.20.1',
    loaderVersion: '0.16.9',
    strategy: 'official',
    mirrorBase: null,
    downloadRoot: '/downloads',
    platform: { name: 'linux', version: 'test', arch: 'x64', systemArch: 'x64' },
    ...overrides
  }
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

beforeEach(() => {
  mocks.resolveFabric.mockReset()
  mocks.resolveQuilt.mockReset()
  mocks.execute.mockReset().mockResolvedValue(undefined)
  mocks.installLibraries.mockReset()
  runtime = { stats: { fileCount: 3, sources: ['official'] }, download: vi.fn() }
  mocks.createRuntime.mockReset().mockReturnValue(runtime)
})

describe('FabricLoaderAdapter', () => {
  it('resolves the manifest, executes it and returns the installed version id', async () => {
    const plan = { id: 'fabric-plan' }
    const versionId = 'fabric-loader-0.16.9-1.20.1'
    const signal = new AbortController().signal
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const log = vi.fn()
    mocks.resolveFabric.mockResolvedValue({ plan, version: versionId })
    mocks.installLibraries.mockResolvedValue({ id: versionId })

    const result = await new FabricLoaderAdapter().install(context({ signal, fetchImpl, log }))

    expect(mocks.resolveFabric).toHaveBeenCalledWith({
      minecraftVersion: '1.20.1',
      version: '0.16.9',
      minecraft: '/games',
      side: 'client',
      fetch: fetchImpl,
      signal
    })
    expect(mocks.execute).toHaveBeenCalledWith(plan, runtime, { signal })
    expect(mocks.installLibraries).toHaveBeenCalledWith(runtime, expect.anything(), versionId)
    expect(result).toEqual({ versionId, fileCount: 4, sources: ['official'] })
    expect(log).toHaveBeenCalledWith('loader.fabric.ready', {
      versionId,
      loaderVersion: '0.16.9'
    })
  })

  it('maps metadata failures and aborts explicitly', async () => {
    mocks.resolveFabric.mockRejectedValue(new TypeError('offline'))
    const failed = await captureError(new FabricLoaderAdapter().install(context()))
    expect(failed.code).toBe('LOADER_INSTALL_FAILED')
    expect(failed.context).toMatchObject({ reason: 'TypeError' })

    const controller = new AbortController()
    controller.abort()
    mocks.resolveFabric.mockRejectedValue(new Error('aborted'))
    const cancelled = await captureError(
      new FabricLoaderAdapter().install(context({ signal: controller.signal }))
    )
    expect(cancelled.code).toBe('DOWNLOAD_CANCELLED')
  })

  it('maps execution failures and preserves business errors', async () => {
    mocks.resolveFabric.mockResolvedValue({ plan: {}, version: 'fabric-version' })
    mocks.execute.mockRejectedValue(new Error('manifest'))
    const failed = await captureError(new FabricLoaderAdapter().install(context()))
    expect(failed.code).toBe('LOADER_INSTALL_FAILED')
    expect(failed.context).toMatchObject({ reason: 'Error' })

    mocks.execute.mockRejectedValue(businessError('DOWNLOAD_HASH_MISMATCH'))
    await expect(new FabricLoaderAdapter().install(context())).rejects.toMatchObject({
      code: 'DOWNLOAD_HASH_MISMATCH'
    })
  })

  it('reports cancellation when the signal aborts during execution', async () => {
    const controller = new AbortController()
    mocks.resolveFabric.mockResolvedValue({ plan: {}, version: 'fabric-version' })
    mocks.execute.mockImplementation(async () => {
      controller.abort()
      throw new Error('killed')
    })
    const error = await captureError(
      new FabricLoaderAdapter().install(context({ signal: controller.signal }))
    )
    expect(error.code).toBe('DOWNLOAD_CANCELLED')
  })
})

describe('QuiltLoaderAdapter', () => {
  it('uses the Quilt manifest resolver and installs the resolved version', async () => {
    const plan = { id: 'quilt-plan' }
    const versionId = 'quilt-loader-0.26.0-1.20.1'
    mocks.resolveQuilt.mockResolvedValue({ plan, version: versionId })
    mocks.installLibraries.mockResolvedValue({ id: versionId })

    const result = await new QuiltLoaderAdapter().install(context({ loaderVersion: '0.26.0' }))

    expect(mocks.resolveQuilt).toHaveBeenCalledWith({
      minecraftVersion: '1.20.1',
      version: '0.26.0',
      minecraft: '/games',
      side: 'client'
    })
    expect(mocks.execute).toHaveBeenCalledWith(plan, runtime, {})
    expect(result).toEqual({ versionId, fileCount: 4, sources: ['official'] })
  })

  it('maps Quilt metadata and library failures', async () => {
    mocks.resolveQuilt.mockRejectedValue(new Error('offline'))
    const metadata = await captureError(new QuiltLoaderAdapter().install(context()))
    expect(metadata.code).toBe('LOADER_INSTALL_FAILED')
    expect(metadata.context).toMatchObject({ reason: 'Error' })

    mocks.resolveQuilt.mockResolvedValue({ plan: {}, version: 'quilt-version' })
    mocks.installLibraries.mockRejectedValue(new Error('parse'))
    const library = await captureError(new QuiltLoaderAdapter().install(context()))
    expect(library.code).toBe('LOADER_INSTALL_FAILED')
    expect(library.context).toMatchObject({ reason: 'Error' })
  })
})
