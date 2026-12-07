import { randomUUID } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { LibraryInfo, MinecraftFolder } from '@xmcl/core'
import {
  createProfileInstallWorkflow,
  executeInstallWorkflow,
  type InstallFile,
  type InstallMaterializeOperation,
  type InstallProfile
} from '@xmcl/installer'
import { businessError, unwrapBusinessError, type BusinessError } from '../../shared/errors'
import { isSafeRelativePath } from '../../shared/paths'
import { extractZipEntries, readZipEntryBuffer, readZipEntryText } from '../fs/extract'
import { isWithin, resolveInside } from '../fs/paths'
import { installResolvedLibraries } from './common'
import { createLoaderRuntime } from './runtime'
import type { LoaderAdapter, LoaderAdapterInstallResult, LoaderInstallContext } from './types'

const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases'
const INSTALL_PROFILE_ENTRY = 'install_profile.json'
const VERSION_ENTRY = 'version.json'
const MAX_INSTALLER_JSON_BYTES = 16 * 1024 * 1024
const MAX_INSTALLER_DATA_BYTES = 64 * 1024 * 1024
const MAVEN_EXTRACTION_LIMITS = {
  maxEntries: 5_000,
  maxFileBytes: 256 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024
}
const SAFE_VERSION_ID = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/

export interface NeoForgeArtifact {
  project: 'neoforge' | 'forge'
  version: string
}

export function resolveNeoForgeArtifact(
  minecraftVersion: string,
  loaderVersion: string
): NeoForgeArtifact {
  const trimmed = loaderVersion.trim()
  const normalized = trimmed.toLowerCase().startsWith('neoforge-')
    ? trimmed.slice('neoforge-'.length)
    : trimmed
  if (!/^\d[A-Za-z0-9._+-]*$/.test(normalized)) {
    throw businessError('LOADER_INSTALL_FAILED', {
      message: 'NeoForge 加载器版本格式无效。',
      context: { reason: 'loader-version', loaderVersion }
    })
  }
  if (normalized.startsWith(`${minecraftVersion}-`)) {
    return { project: 'forge', version: normalized }
  }
  if (normalized.startsWith('47.')) {
    return { project: 'forge', version: `${minecraftVersion}-${normalized}` }
  }
  return { project: 'neoforge', version: normalized }
}

function requireInstallerJava(context: LoaderInstallContext): string {
  const java = context.installerJavaPath?.trim()
  if (!java) {
    throw businessError('LOADER_INSTALL_FAILED', {
      message: 'NeoForge 安装需要安装处理器 Java，但当前上下文未提供 Java 路径。',
      context: { reason: 'installer-java-missing' }
    })
  }
  return java
}

function installError(
  error: unknown,
  context: LoaderInstallContext,
  reason: string
): BusinessError {
  if (context.signal?.aborted) return businessError('DOWNLOAD_CANCELLED')
  const carried = unwrapBusinessError(error)
  if (carried) return carried
  if (error instanceof Error && error.name === 'AbortError') {
    return businessError('DOWNLOAD_CANCELLED')
  }
  return businessError('LOADER_INSTALL_FAILED', {
    message: 'NeoForge 加载器安装失败，安装未完成。',
    context: { reason }
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readInstallerJson(
  installerPath: string,
  entry: string,
  signal: AbortSignal | undefined
): Promise<Record<string, unknown>> {
  if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
  let text: string
  try {
    text = await readZipEntryText(installerPath, entry, MAX_INSTALLER_JSON_BYTES)
  } catch {
    if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    throw businessError('LOADER_INSTALL_FAILED', {
      message: `NeoForge 安装器缺少 ${entry}。`,
      context: { reason: 'installer-json-missing', entry }
    })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw businessError('LOADER_INSTALL_FAILED', {
      message: `NeoForge 安装器的 ${entry} 不是有效 JSON。`,
      context: { reason: 'installer-json-invalid', entry }
    })
  }
  if (!isRecord(parsed)) {
    throw businessError('LOADER_INSTALL_FAILED', {
      message: `NeoForge 安装器的 ${entry} 结构无效。`,
      context: { reason: 'installer-json-invalid', entry }
    })
  }
  return parsed
}

interface DataLocation {
  coordinate: string
  path: string
}

function dataLocation(mavenPath: string, entry: string, minecraft: MinecraftFolder): DataLocation {
  const base = entry.split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  const rawExtension = dot > 0 ? base.slice(dot + 1).toLowerCase() : 'bin'
  const extension = /^[a-z0-9]+$/.test(rawExtension) ? rawExtension : 'bin'
  const stem = dot > 0 ? base.slice(0, dot) : base
  const classifier =
    stem === 'client'
      ? 'clientdata'
      : stem === 'server'
        ? 'serverdata'
        : `${stem.replace(/[^A-Za-z0-9._-]/g, '_') || 'data'}data`
  const coordinate = `${mavenPath}:${classifier}@${extension}`
  return {
    coordinate,
    path: minecraft.getLibraryByPath(LibraryInfo.resolve(coordinate).path)
  }
}

function installerDataEntry(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('/data/')) return undefined
  const entry = value.slice(1)
  if (entry.endsWith('/')) return undefined
  return entry
}

interface PreparedProfile {
  profile: InstallProfile
  operations: InstallMaterializeOperation[]
  cleanup(): Promise<void>
}

export class NeoForgeLoaderAdapter implements LoaderAdapter {
  readonly type = 'neoforge' as const

  async install(context: LoaderInstallContext): Promise<LoaderAdapterInstallResult> {
    const java = requireInstallerJava(context)
    const runtime = createLoaderRuntime(context)
    const minecraft = MinecraftFolder.from(context.gameRoot)
    const artifact = resolveNeoForgeArtifact(context.minecraftVersion, context.loaderVersion)
    const mavenPath = `net.neoforged:${artifact.project}:${artifact.version}`
    const installerPath = minecraft.getLibraryByPath(
      LibraryInfo.resolve(`${mavenPath}:installer`).path
    )
    const installerUrl = `${NEOFORGE_MAVEN}/net/neoforged/${artifact.project}/${artifact.version}/${artifact.project}-${artifact.version}-installer.jar`
    const installer: InstallFile = {
      path: installerPath,
      urls: [installerUrl],
      validator: 'zip'
    }

    // The runtime requires an upstream .sha1/.sha256 sidecar, so an installer
    // without strong verification is rejected instead of installed blindly.
    try {
      await runtime.download([installer])
    } catch (error) {
      throw installError(error, context, 'installer-download')
    }

    let prepared: PreparedProfile
    try {
      const versionJson = await readInstallerJson(installerPath, VERSION_ENTRY, context.signal)
      const versionId = this.readVersionId(versionJson)
      const profile = (await readInstallerJson(
        installerPath,
        INSTALL_PROFILE_ENTRY,
        context.signal
      )) as unknown as InstallProfile
      this.validateInstaller(context, versionJson, profile)
      prepared = await this.prepareProfile(
        context,
        minecraft,
        installerPath,
        mavenPath,
        versionId,
        versionJson,
        profile
      )
      try {
        const transaction = await runtime.materialize(prepared.operations)
        try {
          await transaction.commit()
        } catch (error) {
          await transaction.rollback().catch(() => undefined)
          throw error
        }
      } finally {
        await prepared.cleanup().catch(() => undefined)
      }
    } catch (error) {
      throw installError(error, context, 'installer-materialize')
    }

    let installedVersionId: string
    try {
      const workflow = createProfileInstallWorkflow({
        id: `neoforge-${artifact.version}`,
        profile: prepared.profile,
        minecraft,
        java,
        installOptions: {},
        side: 'client'
      })
      installedVersionId = await executeInstallWorkflow(workflow, runtime, {
        ...(context.signal ? { signal: context.signal } : {})
      })
    } catch (error) {
      throw installError(error, context, 'neoforge-install')
    }

    const version = await installResolvedLibraries(runtime, context, installedVersionId)
    context.log?.('loader.neoforge.ready', {
      versionId: version.id,
      loaderVersion: context.loaderVersion,
      project: artifact.project,
      artifactVersion: artifact.version
    })
    return {
      versionId: version.id,
      fileCount: runtime.stats.fileCount + 1,
      sources: runtime.stats.sources
    }
  }

  private readVersionId(versionJson: Record<string, unknown>): string {
    const id = versionJson.id
    if (typeof id !== 'string' || !SAFE_VERSION_ID.test(id)) {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: 'NeoForge 安装器的版本标识无效。',
        context: { reason: 'installer-version-id' }
      })
    }
    return id
  }

  private validateInstaller(
    context: LoaderInstallContext,
    versionJson: Record<string, unknown>,
    profile: InstallProfile
  ): void {
    const inheritsFrom = versionJson.inheritsFrom
    if (typeof inheritsFrom === 'string' && inheritsFrom !== context.minecraftVersion) {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: 'NeoForge 安装器与目标 Minecraft 版本不一致。',
        context: {
          reason: 'minecraft-mismatch',
          expected: context.minecraftVersion,
          actual: inheritsFrom
        }
      })
    }
    if (typeof profile.minecraft === 'string' && profile.minecraft !== context.minecraftVersion) {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: 'NeoForge 安装器与目标 Minecraft 版本不一致。',
        context: {
          reason: 'minecraft-mismatch',
          expected: context.minecraftVersion,
          actual: profile.minecraft
        }
      })
    }
    if (!Array.isArray(profile.libraries)) {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: 'NeoForge 安装器缺少运行库清单。',
        context: { reason: 'installer-libraries' }
      })
    }
    if (!Array.isArray(versionJson.libraries) || versionJson.libraries.length === 0) {
      throw businessError('LOADER_INSTALL_FAILED', {
        message: 'NeoForge 安装器版本文件缺少运行库。',
        context: { reason: 'installer-version-libraries' }
      })
    }
  }

  private async prepareProfile(
    context: LoaderInstallContext,
    minecraft: MinecraftFolder,
    installerPath: string,
    mavenPath: string,
    versionId: string,
    versionJson: Record<string, unknown>,
    profile: InstallProfile
  ): Promise<PreparedProfile> {
    // Bundled maven artifacts and processor data are untrusted archive content.
    // Stream them into a bounded staging directory instead of handing the
    // archive straight to materialize, which has no size or entry caps.
    const staging = join(context.gameRoot, `.neoforge-staging-${randomUUID()}`)
    const cleanup = (): Promise<void> => rm(staging, { recursive: true, force: true })
    try {
      const mavenRoot = join(staging, 'maven')
      let mavenFiles: string[]
      try {
        mavenFiles = (
          await extractZipEntries(installerPath, mavenRoot, {
            predicate: (entry) => !entry.isDirectory && entry.name.startsWith('maven/'),
            limits: MAVEN_EXTRACTION_LIMITS
          })
        ).files
      } catch (error) {
        throw installError(error, context, 'installer-maven-extract')
      }
      const operations: InstallMaterializeOperation[] = []
      const targets = new Set<string>()
      // Older NeoForge/Forge installers bundle runtime artifacts under maven/.
      // They belong in the shared libraries tree without the maven/ prefix.
      for (const file of mavenFiles) {
        if (!file.startsWith('maven/')) continue
        const relative = file.slice('maven/'.length)
        if (!isSafeRelativePath(relative)) {
          throw businessError('LOADER_INSTALL_FAILED', {
            message: 'NeoForge 安装器包含不安全的运行库路径。',
            context: { reason: 'installer-maven-path', entry: file }
          })
        }
        const target = minecraft.getLibraryByPath(relative)
        if (!isWithin(context.gameRoot, target)) {
          throw businessError('LOADER_INSTALL_FAILED', {
            message: 'NeoForge 安装器运行库目标路径越界。',
            context: { reason: 'installer-maven-path', entry: file }
          })
        }
        const key = target.toLowerCase()
        if (targets.has(key)) {
          throw businessError('LOADER_INSTALL_FAILED', {
            message: 'NeoForge 安装器包含重复的运行库目标。',
            context: { reason: 'installer-maven-duplicate', entry: file }
          })
        }
        targets.add(key)
        operations.push({ type: 'copy', source: join(mavenRoot, file), path: target })
      }
      const extracted = new Set<string>()
      const data = profile.data ?? {}
      for (const [variable, sides] of Object.entries(data)) {
        if (!isRecord(sides)) {
          throw businessError('LOADER_INSTALL_FAILED', {
            message: 'NeoForge 安装器数据处理变量无效。',
            context: { reason: 'installer-data', variable }
          })
        }
        for (const side of ['client', 'server'] as const) {
          const entry = installerDataEntry(sides[side])
          if (!entry) continue
          if (!isSafeRelativePath(entry)) {
            throw businessError('LOADER_INSTALL_FAILED', {
              message: 'NeoForge 安装器包含不安全的处理数据路径。',
              context: { reason: 'installer-data-path', entry }
            })
          }
          const location = dataLocation(mavenPath, entry, minecraft)
          if (!isWithin(context.gameRoot, location.path)) {
            throw businessError('LOADER_INSTALL_FAILED', {
              message: 'NeoForge 安装器处理数据目标路径越界。',
              context: { reason: 'installer-data-path', entry }
            })
          }
          sides[side] = `[${location.coordinate}]`
          if (!extracted.has(entry)) {
            let content: Buffer
            try {
              content = await readZipEntryBuffer(installerPath, entry, MAX_INSTALLER_DATA_BYTES)
            } catch {
              if (context.signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
              throw businessError('LOADER_INSTALL_FAILED', {
                message: 'NeoForge 安装器缺少处理器数据文件。',
                context: { reason: 'installer-data-missing', entry }
              })
            }
            const staged = resolveInside(staging, entry)
            await mkdir(dirname(staged), { recursive: true })
            await writeFile(staged, content, { flag: 'wx', mode: 0o600 })
            extracted.add(entry)
            operations.push({ type: 'copy', source: staged, path: location.path })
          }
        }
      }
      profile.data = {
        ...data,
        INSTALLER: {
          client: `[${mavenPath}:installer]`,
          server: `[${mavenPath}:installer]`
        }
      }
      profile.version = versionId
      profile.minecraft = context.minecraftVersion
      const versionRoot = minecraft.getVersionRoot(versionId)
      operations.unshift(
        {
          type: 'write',
          path: minecraft.getVersionJson(versionId),
          content: JSON.stringify(versionJson)
        },
        {
          type: 'write',
          path: join(versionRoot, INSTALL_PROFILE_ENTRY),
          content: JSON.stringify(profile)
        }
      )
      return { profile, operations, cleanup }
    } catch (error) {
      await cleanup().catch(() => undefined)
      throw error
    }
  }
}
