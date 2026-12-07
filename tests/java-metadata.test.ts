import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Version } from '@xmcl/core'
import { afterEach, describe, expect, it } from 'vitest'
import { readExplicitJavaMajor } from '../src/core/java/metadata'
import { resolveRuntimeJavaMajor } from '../src/core/java/rules'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function writeVersion(
  root: string,
  id: string,
  json: Record<string, unknown>
): Promise<void> {
  const dir = join(root, 'versions', id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, `${id}.json`), JSON.stringify(json), 'utf8')
}

function versionJson(id: string, inheritsFrom?: string): Record<string, unknown> {
  return {
    id,
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    assets: '1.20.1',
    arguments: { game: [], jvm: [] },
    libraries: [],
    ...(inheritsFrom ? { inheritsFrom } : {})
  }
}

const PLATFORM = { name: 'osx', version: '14.0.0', arch: 'arm64' } as never

describe('explicit Java metadata', () => {
  it('does not mistake the real Version.parse Java 8 default for metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'xauatmcl-java-metadata-'))
    roots.push(root)
    await writeVersion(root, '1.20.1', versionJson('1.20.1'))

    const parsed = await Version.parse(root, '1.20.1', PLATFORM)
    expect(parsed.javaVersion?.majorVersion).toBe(8)
    await expect(readExplicitJavaMajor(root, '1.20.1')).resolves.toBeUndefined()
    expect(resolveRuntimeJavaMajor('1.20.1', undefined, undefined)).toBe(17)
  })

  it('reads explicit metadata from an inherited parent and prefers the child', async () => {
    const root = await mkdtemp(join(tmpdir(), 'xauatmcl-java-metadata-'))
    roots.push(root)
    await writeVersion(root, '1.20.1', {
      ...versionJson('1.20.1'),
      javaVersion: { majorVersion: 17, component: 'java-runtime-gamma' }
    })
    await writeVersion(root, 'fabric-loader-0.16.9-1.20.1', {
      ...versionJson('fabric-loader-0.16.9-1.20.1', '1.20.1'),
      javaVersion: { majorVersion: 21, component: 'java-runtime-delta' }
    })

    await expect(readExplicitJavaMajor(root, 'fabric-loader-0.16.9-1.20.1')).resolves.toBe(21)
    await expect(readExplicitJavaMajor(root, '1.20.1')).resolves.toBe(17)
  })

  it('rejects unsafe version ids without reading outside versions', async () => {
    const root = await mkdtemp(join(tmpdir(), 'xauatmcl-java-metadata-'))
    roots.push(root)
    await mkdir(join(root, 'versions'), { recursive: true })
    await writeFile(
      join(root, 'versions', 'escape.json'),
      JSON.stringify({ javaVersion: { majorVersion: 99 } }),
      'utf8'
    )

    await expect(readExplicitJavaMajor(root, '../escape')).resolves.toBeUndefined()
    await expect(readExplicitJavaMajor(root, '..')).resolves.toBeUndefined()
    await expect(readExplicitJavaMajor(root, 'a/b')).resolves.toBeUndefined()
  })

  it('prioritizes explicit metadata over the recorded runtime major', () => {
    expect(resolveRuntimeJavaMajor('1.20.1', 21, 17)).toBe(21)
    expect(resolveRuntimeJavaMajor('1.20.1', undefined, 21)).toBe(21)
    expect(resolveRuntimeJavaMajor('1.20.1', undefined, undefined)).toBe(17)
    expect(resolveRuntimeJavaMajor('unknown-version', undefined, undefined)).toBeUndefined()
  })
})
