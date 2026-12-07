import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { constants as fsConstants } from 'node:fs'
import { access, chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import * as tar from 'tar'
import {
  normalizeArch,
  probeJava,
  resolveJavaExecutable,
  scanJava,
  type SpawnLike
} from '../src/core/java/detect'
import {
  AdoptiumRuntimeProvider,
  installManagedRuntime,
  normalizeAdoptiumResponse,
  runtimeInstallLockPath,
  type ManagedRuntimeDescriptor
} from '../src/core/java/runtime'
import { acquireFileLock } from '../src/core/locks'
import type { BusinessError } from '../src/shared/errors'
import { isJavaExecutablePath, isSafeJavaPathInput } from '../src/shared/paths'

async function captureAsyncBusinessError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

interface FakeJavaFields {
  version: string
  arch?: string
  vendor?: string
  exitCode?: number
}

async function writeFakeJava(filePath: string, fields: FakeJavaFields): Promise<void> {
  const arch = fields.arch ?? 'arm64'
  const vendor = fields.vendor ?? 'Eclipse Adoptium'
  const script = `#!/bin/sh
cat >&2 <<'JAVA_PROBE_EOF'
Property settings:
    java.home = /opt/fake-jdk
    java.vendor = ${vendor}
    java.version = ${fields.version}
    os.arch = ${arch}

openjdk version "${fields.version}" 2026-01-01
OpenJDK Runtime Environment (build ${fields.version})
JAVA_PROBE_EOF
exit ${fields.exitCode ?? 0}
`
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, script)
  await chmod(filePath, 0o755)
}

/** Spawns a fake child that reports probe output on stderr and then closes. */
function fakeProbeSpawn(output: string): SpawnLike {
  return (() => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter
      stderr: EventEmitter
      kill: () => boolean
    }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => true
    setTimeout(() => {
      child.stderr.emit('data', Buffer.from(output))
      child.emit('close', 0)
    }, 0)
    return child as unknown as ReturnType<SpawnLike>
  }) as unknown as SpawnLike
}

describe('normalizeArch', () => {
  it('maps common architecture aliases and keeps unknown values lowercase', () => {
    expect(normalizeArch('x86_64')).toBe('x64')
    expect(normalizeArch('AMD64')).toBe('x64')
    expect(normalizeArch(' x64 ')).toBe('x64')
    expect(normalizeArch('aarch64')).toBe('arm64')
    expect(normalizeArch('ARM64')).toBe('arm64')
    expect(normalizeArch('x86')).toBe('x86')
    expect(normalizeArch('i386')).toBe('x86')
    expect(normalizeArch('i686')).toBe('x86')
    expect(normalizeArch(' PPW64 ')).toBe('ppw64')
  })
})

describe('resolveJavaExecutable', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'xauatmcl-java-resolve-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('returns a directly executable java path', async () => {
    const binary = join(tempDir, 'bin', 'java')
    await writeFakeJava(binary, { version: '21.0.2' })
    await expect(resolveJavaExecutable(binary)).resolves.toBe(binary)
  })

  it('returns undefined for a missing path and for a non-executable file', async () => {
    const plainFile = join(tempDir, 'java')
    await writeFile(plainFile, '#!/bin/sh\nexit 0\n')
    await chmod(plainFile, 0o644)

    await expect(resolveJavaExecutable(plainFile)).resolves.toBeUndefined()
    await expect(resolveJavaExecutable(join(tempDir, 'missing-java'))).resolves.toBeUndefined()
    await expect(resolveJavaExecutable(join(tempDir, 'missing-home'))).resolves.toBeUndefined()
  })

  it('resolves <home>/bin/java when the candidate is a java home directory', async () => {
    const home = join(tempDir, 'jdk-home')
    const homeBinary = join(home, 'bin', 'java')
    await writeFakeJava(homeBinary, { version: '21.0.2' })

    // A directory itself is not executable java; only regular files count.
    await expect(resolveJavaExecutable(home)).resolves.toBe(homeBinary)
    await expect(resolveJavaExecutable(homeBinary)).resolves.toBe(homeBinary)
  })

  it('rejects UNC shares while keeping absolute JDK roots valid', async () => {
    await expect(resolveJavaExecutable('\\\\server\\share\\bin\\java')).resolves.toBeUndefined()
    await expect(resolveJavaExecutable('//server/share/jdk')).resolves.toBeUndefined()

    expect(isJavaExecutablePath('\\\\server\\share\\java')).toBe(false)
    expect(isJavaExecutablePath('//server/share/java.exe')).toBe(false)
    expect(isSafeJavaPathInput('\\\\server\\share\\jdk')).toBe(false)
    expect(isSafeJavaPathInput('//server/share/jdk')).toBe(false)
    expect(isSafeJavaPathInput(join(tempDir, 'jdk-home'))).toBe(true)
  })
})

describe('probeJava', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'xauatmcl-java-probe-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('parses -XshowSettings style properties and the version banner', async () => {
    const binary = join(tempDir, 'java')
    await writeFakeJava(binary, { version: '21.0.2', arch: 'aarch64' })

    const info = await probeJava(binary)
    expect(info).toEqual({
      path: binary,
      version: '21.0.2',
      major: 21,
      arch: 'arm64',
      vendor: 'Eclipse Adoptium'
    })
  })

  it('maps legacy 1.8 version strings to major 8 and unknown arch to unknown', async () => {
    const binary = join(tempDir, 'java8')
    const script = `#!/bin/sh
cat >&2 <<'JAVA_PROBE_EOF'
    java.version = 1.8.0_402
openjdk version "1.8.0_402"
JAVA_PROBE_EOF
`
    await writeFile(binary, script)
    await chmod(binary, 0o755)

    const info = await probeJava(binary)
    expect(info.major).toBe(8)
    expect(info.version).toBe('1.8.0_402')
    expect(info.arch).toBe('unknown')
    // The banner fallback matches the lowercase "openjdk" token verbatim.
    expect(info.vendor).toBe('openjdk')
  })

  it('rejects unparseable output with JAVA_PROBE_FAILED', async () => {
    const binary = join(tempDir, 'not-java')
    await writeFile(binary, '#!/bin/sh\necho hello\n')
    await chmod(binary, 0o755)

    const error = await captureAsyncBusinessError(probeJava(binary))
    expect(error.code).toBe('JAVA_PROBE_FAILED')
    expect(error.context).toMatchObject({ path: binary })
  })

  it('maps a missing executable to JAVA_PROBE_FAILED with ENOENT reason', async () => {
    const missing = join(tempDir, 'missing-java')
    const error = await captureAsyncBusinessError(probeJava(missing))
    expect(error.code).toBe('JAVA_PROBE_FAILED')
    expect(error.context).toMatchObject({ reason: 'ENOENT' })
  })

  it('maps a non-executable file to JAVA_PROBE_FAILED with EACCES reason', async () => {
    const plainFile = join(tempDir, 'plain-java')
    await writeFile(plainFile, '#!/bin/sh\nexit 0\n')
    await chmod(plainFile, 0o644)

    const error = await captureAsyncBusinessError(probeJava(plainFile))
    expect(error.code).toBe('JAVA_PROBE_FAILED')
    expect(error.context).toMatchObject({ reason: 'EACCES' })
  })

  it('rejects with a timeout error when the probe never exits', async () => {
    const spawnImpl = (() => {
      const child = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter
        stderr: EventEmitter
        kill: () => boolean
      }
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
      child.kill = () => {
        setImmediate(() => child.emit('close', null))
        return true
      }
      return child as unknown as ReturnType<SpawnLike>
    }) as unknown as SpawnLike

    const error = await captureAsyncBusinessError(
      probeJava('/fake/java', { spawnImpl, timeoutMs: 20 })
    )
    expect(error.code).toBe('JAVA_PROBE_FAILED')
    expect(error.message).toContain('超时')
  })
})

describe('scanJava', () => {
  let tempDir: string
  let manualBinary: string
  let homeBinary: string
  let pathBinary: string
  let managedBinary: string
  let fallbackManagedBinary: string
  let managedRuntimesRoot: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'xauatmcl-java-scan-'))
    manualBinary = join(tempDir, 'manual', 'java')
    homeBinary = join(tempDir, 'home', 'bin', 'java')
    pathBinary = join(tempDir, 'path-bin', 'java')
    managedRuntimesRoot = join(tempDir, 'runtimes')
    managedBinary = join(managedRuntimesRoot, 'temurin-8137-arm64', 'bin', 'java')
    fallbackManagedBinary = join(managedRuntimesRoot, 'legacy-jdk', 'bin', 'java')

    for (const binary of [
      manualBinary,
      homeBinary,
      pathBinary,
      managedBinary,
      fallbackManagedBinary
    ]) {
      await writeFakeJava(binary, { version: '8137.0.0', arch: 'arm64' })
    }
    await writeFile(
      join(managedRuntimesRoot, 'temurin-8137-arm64', 'runtime.json'),
      JSON.stringify({
        id: 'temurin-8137-arm64',
        binaryPath: 'bin/java',
        version: '8137.0.0',
        major: 8137,
        arch: 'arm64'
      })
    )
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('collects manual, java-home, PATH and managed candidates and selects the compatible one', async () => {
    const result = await scanJava({
      requiredMajor: 8137,
      systemArch: 'arm64',
      manualPath: manualBinary,
      javaHome: join(tempDir, 'home'),
      pathEnv: join(tempDir, 'path-bin'),
      managedRuntimesRoot,
      // Avoid probing the host's real JDK installations.
      platform: 'win32',
      env: {}
    })

    expect(result.requiredMajor).toBe(8137)
    expect(result.systemArch).toBe('arm64')
    expect(result.candidates.map((candidate) => candidate.path)).toEqual(
      expect.arrayContaining([
        manualBinary,
        homeBinary,
        pathBinary,
        managedBinary,
        fallbackManagedBinary
      ])
    )

    const manual = result.candidates.find((candidate) => candidate.path === manualBinary)
    expect(manual).toMatchObject({
      source: 'manual',
      major: 8137,
      arch: 'arm64',
      compatible: true
    })

    const fromHome = result.candidates.find((candidate) => candidate.path === homeBinary)
    expect(fromHome).toMatchObject({ source: 'java-home', compatible: true })

    const fromPath = result.candidates.find((candidate) => candidate.path === pathBinary)
    expect(fromPath).toMatchObject({ source: 'path', compatible: true })

    const managed = result.candidates.find((candidate) => candidate.path === managedBinary)
    expect(managed).toMatchObject({
      source: 'managed',
      managedRuntimeId: 'temurin-8137-arm64',
      compatible: true
    })

    const fallback = result.candidates.find((candidate) => candidate.path === fallbackManagedBinary)
    expect(fallback).toMatchObject({ source: 'managed', managedRuntimeId: 'legacy-jdk' })

    // `selected` picks the first compatible candidate (manual has top priority).
    expect(result.selected?.path).toBe(manualBinary)
    expect(result.candidates.every((candidate) => candidate.issue === undefined)).toBe(true)
  })

  it('reports major mismatches without selecting a candidate', async () => {
    const result = await scanJava({
      requiredMajor: 26,
      systemArch: 'arm64',
      manualPath: manualBinary,
      pathEnv: '',
      javaHome: '',
      platform: 'win32',
      env: {}
    })

    expect(result.candidates.length).toBe(1)
    expect(result.selected).toBeUndefined()
    expect(result.candidates[0]).toMatchObject({
      compatible: false,
      issue: '需要 Java 26，当前为 8137。'
    })
  })

  it('reports architecture mismatches without selecting a candidate', async () => {
    const result = await scanJava({
      requiredMajor: 8137,
      systemArch: 'x64',
      manualPath: manualBinary,
      pathEnv: '',
      javaHome: '',
      platform: 'win32',
      env: {}
    })

    expect(result.selected).toBeUndefined()
    expect(result.candidates[0]).toMatchObject({
      compatible: false,
      arch: 'arm64',
      issue: 'Java 架构为 arm64，与系统 x64 不一致。'
    })
  })

  it('rejects a relative manual path with INVALID_INPUT', async () => {
    const error = await captureAsyncBusinessError(
      scanJava({ requiredMajor: 8137, manualPath: 'relative/java', platform: 'win32', env: {} })
    )
    expect(error.code).toBe('INVALID_INPUT')
    expect(error.context).toMatchObject({ field: 'java.path' })
  })
})

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

interface LocalServer {
  url: string
  requests: string[]
  close(): Promise<void>
}

async function startServer(payload: Buffer): Promise<LocalServer> {
  const requests: string[] = []
  const server = createServer((request, response) => {
    requests.push(request.url ?? '')
    response.writeHead(200, {
      'content-type': 'application/octet-stream',
      'content-length': payload.length
    })
    response.end(payload)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${address.port}/runtime-archive`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
  }
}

const PROBE_8137 = `Property settings:
    java.version = 8137.0.0
    os.arch = arm64
    java.vendor = Test Vendor
openjdk version "8137.0.0" 2026-01-01
`

function buildZipFixture(): Buffer {
  return Buffer.from(
    zipSync({
      'jdk-8137/bin/java': strToU8('#!/bin/sh\nexit 0\n'),
      'jdk-8137/release': strToU8('JAVA_VERSION="8137"\n')
    })
  )
}

interface TestRuntimeDescriptor {
  id: string
  version: string
  major: number
  arch: string
  archiveName: string
  archiveType: 'zip' | 'tar.gz'
  url: string
  payload: Buffer
}

function makeDescriptor(input: TestRuntimeDescriptor): ManagedRuntimeDescriptor {
  return {
    id: input.id,
    version: input.version,
    major: input.major,
    arch: input.arch,
    archiveName: input.archiveName,
    archiveType: input.archiveType,
    download: { official: [input.url], mirror: [] },
    expected: { sha256: sha256(input.payload), size: input.payload.length }
  }
}

describe('Adoptium descriptor selection', () => {
  const macArm64Jdk = {
    binary: {
      os: 'mac',
      architecture: 'aarch64',
      image_type: 'jdk',
      package: {
        name: 'OpenJDK21U-jdk_aarch64_mac_hotspot_21.0.2_13.tar.gz',
        link: 'https://example.test/21.tar.gz',
        checksum: 'a'.repeat(64),
        size: 12345
      }
    },
    version: { major: 21, semver: '21.0.2+13' }
  }

  it('selects the matching jdk asset and normalizes architecture/os', () => {
    const descriptor = normalizeAdoptiumResponse(
      [
        {
          binary: {
            os: 'linux',
            architecture: 'x64',
            image_type: 'jdk',
            package: { ...macArm64Jdk.binary.package, name: 'linux.tar.gz' }
          }
        },
        {
          binary: { ...macArm64Jdk.binary, architecture: 'x64' }
        },
        {
          binary: { ...macArm64Jdk.binary, image_type: 'jre' }
        },
        {
          binary: {
            ...macArm64Jdk.binary,
            package: { ...macArm64Jdk.binary.package, name: 'OpenJDK21U.msi' }
          }
        },
        macArm64Jdk
      ],
      { major: 21, arch: 'arm64', platform: 'darwin' }
    )

    expect(descriptor).toEqual({
      id: 'temurin-21-arm64',
      version: '21.0.2+13',
      major: 21,
      arch: 'arm64',
      archiveName: 'OpenJDK21U-jdk_aarch64_mac_hotspot_21.0.2_13.tar.gz',
      archiveType: 'tar.gz',
      download: { official: ['https://example.test/21.tar.gz'], mirror: [] },
      expected: { sha256: 'a'.repeat(64), size: 12345 }
    })
  })

  it('recognizes zip assets and falls back to the requested major when semver is absent', () => {
    const descriptor = normalizeAdoptiumResponse(
      [
        {
          binary: {
            os: 'windows',
            architecture: 'x64',
            image_type: 'jdk',
            package: {
              name: 'OpenJDK21U-jdk_x64_windows_hotspot_21.0.2_13.zip',
              link: 'https://example.test/21.zip',
              checksum: 'b'.repeat(64)
            }
          }
        }
      ],
      { major: 21, arch: 'x64', platform: 'win32' }
    )

    expect(descriptor).toMatchObject({
      id: 'temurin-21-x64',
      version: '21',
      archiveType: 'zip',
      expected: { sha256: 'b'.repeat(64) }
    })
    expect(descriptor?.expected.size).toBeUndefined()
  })

  it('returns null when no asset matches or the payload is not an array', () => {
    expect(normalizeAdoptiumResponse([], { major: 21, arch: 'arm64', platform: 'darwin' })).toBe(
      null
    )
    expect(normalizeAdoptiumResponse({}, { major: 21, arch: 'arm64', platform: 'darwin' })).toBe(
      null
    )
    expect(
      normalizeAdoptiumResponse([{ binary: { os: 'mac' } }], {
        major: 21,
        arch: 'arm64',
        platform: 'darwin'
      })
    ).toBe(null)
  })

  it('AdoptiumRuntimeProvider.resolve builds the expected API URL and maps the response', async () => {
    const requested: string[] = []
    const fetchImpl = (async (input: RequestInfo | URL) => {
      requested.push(String(input))
      return new Response(JSON.stringify([macArm64Jdk]), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch

    const provider = new AdoptiumRuntimeProvider(fetchImpl, 'http://api.test/v3/')
    const descriptor = await provider.resolve({ major: 21, arch: 'arm64', platform: 'darwin' })

    expect(requested).toEqual([
      'http://api.test/v3/assets/latest/21/hotspot?architecture=aarch64&image_type=jdk&os=mac&vendor=eclipse'
    ])
    expect(descriptor).toMatchObject({
      id: 'temurin-21-arm64',
      archiveType: 'tar.gz',
      expected: { size: 12345 }
    })
  })

  it('AdoptiumRuntimeProvider.resolve maps HTTP failures to JAVA_INSTALL_FAILED', async () => {
    const fetchImpl = (async () => new Response('unavailable', { status: 503 })) as typeof fetch
    const provider = new AdoptiumRuntimeProvider(fetchImpl, 'http://api.test/v3')

    const error = await captureAsyncBusinessError(
      provider.resolve({ major: 21, arch: 'arm64', platform: 'darwin' })
    )
    expect(error.code).toBe('JAVA_INSTALL_FAILED')
    expect(error.context).toMatchObject({ status: 503 })
  })
})

describe('installManagedRuntime', () => {
  let tempDir: string
  let runtimesRoot: string
  let downloadsRoot: string

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'xauatmcl-java-install-'))
    runtimesRoot = join(tempDir, 'runtimes')
    downloadsRoot = join(tempDir, 'downloads')
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('downloads, extracts and probes a zip runtime, then reuses the installed record', async () => {
    const payload = buildZipFixture()
    const server = await startServer(payload)
    const progress: Array<{ filesDone: number; filesTotal: number }> = []
    try {
      const descriptor = makeDescriptor({
        id: 'temurin-8137-arm64',
        version: '8137.0.0',
        major: 8137,
        arch: 'arm64',
        archiveName: 'OpenJDK8137-jdk_arm64_mac_hotspot.zip',
        archiveType: 'zip',
        url: server.url,
        payload
      })

      const runtime = await installManagedRuntime({
        runtimesRoot,
        downloadsRoot,
        descriptor,
        strategy: 'official',
        spawnImpl: fakeProbeSpawn(PROBE_8137),
        onProgress: (update) => progress.push(update)
      })

      expect(runtime).toEqual({
        id: 'temurin-8137-arm64',
        path: join(runtimesRoot, 'temurin-8137-arm64', 'jdk-8137', 'bin', 'java'),
        version: '8137.0.0',
        major: 8137,
        arch: 'arm64'
      })
      await access(runtime.path, fsConstants.F_OK)

      const record = JSON.parse(
        await readFile(join(runtimesRoot, 'temurin-8137-arm64', 'runtime.json'), 'utf8')
      ) as Record<string, unknown>
      expect(record).toMatchObject({
        id: 'temurin-8137-arm64',
        version: '8137.0.0',
        major: 8137,
        arch: 'arm64',
        binaryPath: 'jdk-8137/bin/java'
      })
      expect(typeof record.installedAt).toBe('string')

      expect(await readdir(runtimesRoot)).toEqual(['temurin-8137-arm64'])
      expect(server.requests.length).toBe(1)
      expect(progress.at(-1)).toMatchObject({ filesDone: 1, filesTotal: 1 })
    } finally {
      await server.close()
    }

    // A second install must reuse runtime.json + binary without any network access.
    const failingFetch = (async () => {
      throw new Error('network must not be used for an installed runtime')
    }) as unknown as typeof fetch
    const again = await installManagedRuntime({
      runtimesRoot,
      downloadsRoot,
      descriptor: makeDescriptor({
        id: 'temurin-8137-arm64',
        version: '8137.0.0',
        major: 8137,
        arch: 'arm64',
        archiveName: 'OpenJDK8137-jdk_arm64_mac_hotspot.zip',
        archiveType: 'zip',
        url: 'http://127.0.0.1:1/unreachable',
        payload
      }),
      strategy: 'official',
      fetchImpl: failingFetch,
      spawnImpl: fakeProbeSpawn(PROBE_8137)
    })
    expect(again.path).toBe(join(runtimesRoot, 'temurin-8137-arm64', 'jdk-8137', 'bin', 'java'))
  })

  it('installs a tar.gz runtime with a real executable probe', async () => {
    const fixtureRoot = join(tempDir, 'fixture')
    await writeFakeJava(join(fixtureRoot, 'jdk-8137', 'bin', 'java'), { version: '8137.0.0' })
    const archivePath = join(tempDir, 'OpenJDK8137-jdk.tar.gz')
    await tar.c({ gzip: true, cwd: fixtureRoot, file: archivePath }, ['jdk-8137'])
    const payload = await readFile(archivePath)

    const server = await startServer(payload)
    try {
      const runtime = await installManagedRuntime({
        runtimesRoot,
        downloadsRoot,
        descriptor: makeDescriptor({
          id: 'temurin-8137-tar',
          version: '8137.0.0',
          major: 8137,
          arch: 'arm64',
          archiveName: 'OpenJDK8137-jdk_aarch64_mac_hotspot.tar.gz',
          archiveType: 'tar.gz',
          url: server.url,
          payload
        }),
        strategy: 'official'
      })

      expect(runtime).toEqual({
        id: 'temurin-8137-tar',
        path: join(runtimesRoot, 'temurin-8137-tar', 'bin', 'java'),
        version: '8137.0.0',
        major: 8137,
        arch: 'arm64'
      })
      await access(runtime.path, fsConstants.X_OK)
      expect(await readdir(runtimesRoot)).toEqual(['temurin-8137-tar'])
    } finally {
      await server.close()
    }
  })

  it('rejects when the probed major does not match the descriptor', async () => {
    const payload = buildZipFixture()
    const server = await startServer(payload)
    try {
      const error = await captureAsyncBusinessError(
        installManagedRuntime({
          runtimesRoot,
          downloadsRoot,
          descriptor: makeDescriptor({
            id: 'temurin-17-arm64',
            version: '17.0.0',
            major: 17,
            arch: 'arm64',
            archiveName: 'OpenJDK17-jdk_arm64_mac_hotspot.zip',
            archiveType: 'zip',
            url: server.url,
            payload
          }),
          strategy: 'official',
          spawnImpl: fakeProbeSpawn(PROBE_8137)
        })
      )
      expect(error.code).toBe('JAVA_INSTALL_FAILED')
      expect(error.context).toMatchObject({ expected: 17, actual: 8137 })
      expect(await readdir(runtimesRoot).catch(() => [])).not.toContain('temurin-17-arm64')
    } finally {
      await server.close()
    }
  })

  it('rejects a sha256 mismatch without installing', async () => {
    const payload = buildZipFixture()
    const server = await startServer(payload)
    try {
      const error = await captureAsyncBusinessError(
        installManagedRuntime({
          runtimesRoot,
          downloadsRoot,
          descriptor: {
            ...makeDescriptor({
              id: 'temurin-8137-arm64',
              version: '8137.0.0',
              major: 8137,
              arch: 'arm64',
              archiveName: 'OpenJDK8137-jdk.zip',
              archiveType: 'zip',
              url: server.url,
              payload
            }),
            expected: { sha256: '0'.repeat(64) }
          },
          strategy: 'official',
          spawnImpl: fakeProbeSpawn(PROBE_8137)
        })
      )
      expect(error.code).toBe('DOWNLOAD_HASH_MISMATCH')
      expect(await readdir(runtimesRoot).catch(() => [])).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('refuses to install while another process holds the runtime install lock', async () => {
    const descriptor = makeDescriptor({
      id: 'temurin-8137-arm64',
      version: '8137.0.0',
      major: 8137,
      arch: 'arm64',
      archiveName: 'OpenJDK8137-jdk.zip',
      archiveType: 'zip',
      url: 'http://127.0.0.1:1/none',
      payload: Buffer.alloc(0)
    })
    const external = await acquireFileLock(runtimeInstallLockPath(downloadsRoot, descriptor.id), {
      purpose: 'test-other-process'
    })
    try {
      const error = await captureAsyncBusinessError(
        installManagedRuntime({
          runtimesRoot,
          downloadsRoot,
          descriptor,
          strategy: 'official'
        })
      )
      expect(error.code).toBe('LOCKED')
      expect(await readdir(runtimesRoot).catch(() => [])).toEqual([])
    } finally {
      await external.release()
    }
  })

  it('rejects an already-aborted signal before creating the runtime directory', async () => {
    const controller = new AbortController()
    controller.abort()
    const descriptor = makeDescriptor({
      id: 'temurin-8137-arm64',
      version: '8137.0.0',
      major: 8137,
      arch: 'arm64',
      archiveName: 'OpenJDK8137-jdk.zip',
      archiveType: 'zip',
      url: 'http://127.0.0.1:1/none',
      payload: Buffer.alloc(0)
    })

    const error = await captureAsyncBusinessError(
      installManagedRuntime({
        runtimesRoot,
        downloadsRoot,
        descriptor,
        strategy: 'official',
        signal: controller.signal
      })
    )
    expect(error.code).toBe('DOWNLOAD_CANCELLED')
    expect(error.context).toMatchObject({ reason: 'signal' })
    expect(await readdir(runtimesRoot).catch(() => [])).toEqual([])
  })

  it('rejects unsafe runtime ids and descriptors without an official download', async () => {
    for (const id of ['unsafe/id', '.', '..']) {
      const unsafe = await captureAsyncBusinessError(
        installManagedRuntime({
          runtimesRoot,
          downloadsRoot,
          descriptor: {
            ...makeDescriptor({
              id: 'temurin-8137-arm64',
              version: '8137.0.0',
              major: 8137,
              arch: 'arm64',
              archiveName: 'jdk.zip',
              archiveType: 'zip',
              url: 'http://127.0.0.1:1/none',
              payload: Buffer.alloc(0)
            }),
            id
          },
          strategy: 'official'
        })
      )
      expect(unsafe.code).toBe('JAVA_INSTALL_FAILED')
      expect(unsafe.context).toMatchObject({ reason: 'runtime-id' })
    }
    expect(await readdir(runtimesRoot).catch(() => [])).toEqual([])

    const unsafeArchive = await captureAsyncBusinessError(
      installManagedRuntime({
        runtimesRoot,
        downloadsRoot,
        descriptor: {
          ...makeDescriptor({
            id: 'temurin-8137-arm64',
            version: '8137.0.0',
            major: 8137,
            arch: 'arm64',
            archiveName: 'jdk.zip',
            archiveType: 'zip',
            url: 'http://127.0.0.1:1/none',
            payload: Buffer.alloc(0)
          }),
          archiveName: '../jdk.zip'
        },
        strategy: 'official'
      })
    )
    expect(unsafeArchive.code).toBe('JAVA_INSTALL_FAILED')
    expect(unsafeArchive.context).toMatchObject({ reason: 'archive-name' })

    const missing = await captureAsyncBusinessError(
      installManagedRuntime({
        runtimesRoot,
        downloadsRoot,
        descriptor: {
          ...makeDescriptor({
            id: 'temurin-8137-arm64',
            version: '8137.0.0',
            major: 8137,
            arch: 'arm64',
            archiveName: 'jdk.zip',
            archiveType: 'zip',
            url: 'http://127.0.0.1:1/none',
            payload: Buffer.alloc(0)
          }),
          download: { official: [], mirror: [] }
        },
        strategy: 'official'
      })
    )
    expect(missing.code).toBe('JAVA_INSTALL_FAILED')
    expect(missing.message).toContain('下载信息缺失')
  })
})
