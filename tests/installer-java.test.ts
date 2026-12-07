import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BusinessError } from '../src/shared/errors'

const mocks = vi.hoisted(() => ({
  scanJava: vi.fn(),
  resolve: vi.fn(),
  install: vi.fn()
}))

vi.mock('../src/core/java/detect', () => ({
  normalizeArch: () => 'arm64',
  scanJava: mocks.scanJava
}))

vi.mock('../src/core/java/runtime', () => ({
  AdoptiumRuntimeProvider: class {
    resolve = mocks.resolve
  },
  installManagedRuntime: mocks.install
}))

import { resolveInstallerJava } from '../src/core/java/installer'

function options(
  overrides: Partial<Parameters<typeof resolveInstallerJava>[0]> = {}
): Parameters<typeof resolveInstallerJava>[0] {
  return {
    loader: 'forge' as const,
    minecraftVersion: '1.20.1',
    loaderVersion: '47.2.0',
    runtimesDir: '/data/runtimes',
    downloadsDir: '/data/downloads',
    strategy: 'official' as const,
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
  mocks.scanJava.mockReset()
  mocks.resolve.mockReset()
  mocks.install.mockReset()
  mocks.scanJava.mockResolvedValue({ candidates: [] })
  mocks.resolve.mockResolvedValue({
    major: 17,
    arch: 'arm64',
    platform: 'darwin',
    imageType: 'jdk',
    releaseName: 'jdk-17',
    vendor: 'eclipse'
  })
  mocks.install.mockImplementation(async ({ descriptor }: { descriptor: { major: number } }) => ({
    id: `temurin-${descriptor.major}-arm64`,
    path: `/data/runtimes/temurin-${descriptor.major}-arm64/bin/java`,
    version: '17.0.0',
    major: descriptor.major,
    arch: 'arm64'
  }))
})

describe('resolveInstallerJava', () => {
  it('skips installer Java for loaders without processors', async () => {
    await expect(resolveInstallerJava(options({ loader: 'fabric' }))).resolves.toEqual({})
    await expect(resolveInstallerJava(options({ loader: 'quilt' }))).resolves.toEqual({})
    await expect(resolveInstallerJava(options({ loader: 'liteloader' }))).resolves.toEqual({})
    expect(mocks.scanJava).not.toHaveBeenCalled()
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('reuses a compatible installed Java for modern Forge', async () => {
    mocks.scanJava.mockResolvedValue({
      candidates: [
        { path: '/opt/java/17/bin/java', arch: 'arm64', compatible: true, source: 'system' },
        { path: '/opt/java/8/bin/java', arch: 'arm64', compatible: false, source: 'system' }
      ]
    })
    await expect(resolveInstallerJava(options())).resolves.toEqual({
      major: 17,
      path: '/opt/java/17/bin/java'
    })
    expect(mocks.scanJava).toHaveBeenCalledWith({
      requiredMajor: 17,
      systemArch: 'arm64',
      managedRuntimesRoot: '/data/runtimes'
    })
    expect(mocks.resolve).not.toHaveBeenCalled()
  })

  it('uses Java 8 for legacy Forge and installs a runtime when none is installed', async () => {
    mocks.resolve.mockResolvedValue({
      major: 8,
      arch: 'arm64',
      platform: 'darwin',
      imageType: 'jdk',
      releaseName: 'jdk8u',
      vendor: 'eclipse'
    })
    const onStage = vi.fn()
    const signal = new AbortController().signal
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const onProgress = vi.fn()
    await expect(
      resolveInstallerJava(
        options({
          minecraftVersion: '1.12.2',
          loaderVersion: '14.23.5.2860',
          onStage,
          signal,
          fetchImpl,
          onProgress
        })
      )
    ).resolves.toEqual({ major: 8, path: '/data/runtimes/temurin-8-arm64/bin/java' })

    expect(mocks.scanJava).toHaveBeenCalledWith(expect.objectContaining({ requiredMajor: 8 }))
    expect(onStage).toHaveBeenCalledWith('downloading')
    expect(mocks.install).toHaveBeenCalledWith(
      expect.objectContaining({
        runtimesRoot: '/data/runtimes',
        downloadsRoot: '/data/downloads',
        strategy: 'official',
        signal,
        fetchImpl,
        onProgress
      })
    )
  })

  it('fails explicitly when the processor Java requirement is unknown', async () => {
    const error = await captureError(
      resolveInstallerJava(options({ loader: 'neoforge', minecraftVersion: '1.99' }))
    )
    expect(error.code).toBe('JAVA_INCOMPATIBLE')
    expect(error.context).toMatchObject({ reason: 'installer-java-requirement-unknown' })
    expect(mocks.scanJava).not.toHaveBeenCalled()
  })

  it('fails when no runtime is published for the platform', async () => {
    mocks.resolve.mockResolvedValue(undefined)
    const error = await captureError(resolveInstallerJava(options()))
    expect(error.code).toBe('JAVA_INSTALL_FAILED')
    expect(mocks.install).not.toHaveBeenCalled()
  })
})
