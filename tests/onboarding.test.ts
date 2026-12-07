import { gunzipSync } from 'node:zlib'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { deriveOnboardingStatus, type OnboardingInput } from '../src/core/onboarding'
import { encodeServersDat, seedServersDat, type ServerEntry } from '../src/core/install/serversDat'
import type { SessionSummary } from '../src/shared/dto'

function session(valid: boolean, selectedProfileId?: string): SessionSummary {
  return {
    accountName: 'tester',
    profiles: [{ id: 'profile-uuid', name: 'Steve' }],
    valid,
    persistence: 'memory',
    ...(selectedProfileId === undefined ? {} : { selectedProfileId })
  }
}

function input(overrides: Partial<OnboardingInput> = {}): OnboardingInput {
  return {
    javaCompatible: false,
    session: session(false),
    hasPlayableInstance: false,
    registrationConfirmed: false,
    ...overrides
  }
}

describe('deriveOnboardingStatus', () => {
  it('maps the all-incomplete state', () => {
    const status = deriveOnboardingStatus(input())
    expect(status.steps).toEqual([
      { id: 'java', label: '安装兼容的 Java', status: 'pending', action: 'install-java' },
      {
        id: 'registration',
        label: '注册社团账号',
        status: 'manual-confirm',
        action: 'open-skin-site'
      },
      { id: 'login', label: '登录并选择角色', status: 'pending', action: 'login' },
      { id: 'instance', label: '安装或导入整合包', status: 'pending', action: 'install-featured' }
    ])
    expect(status.completed).toBe(0)
    expect(status.total).toBe(4)
  })

  it('maps the all-complete state', () => {
    const status = deriveOnboardingStatus({
      javaCompatible: true,
      session: session(true, 'profile-uuid'),
      hasPlayableInstance: true,
      registrationConfirmed: true
    })
    expect(status.steps.map((step) => step.status)).toEqual([
      'complete',
      'complete',
      'complete',
      'complete'
    ])
    expect(status.steps.every((step) => step.action === undefined)).toBe(true)
    expect(status.completed).toBe(4)
  })

  it('enumerates every flag combination consistently', () => {
    for (const javaCompatible of [false, true]) {
      for (const registrationConfirmed of [false, true]) {
        for (const valid of [false, true]) {
          for (const selected of [undefined, 'profile-uuid'] as const) {
            for (const hasPlayableInstance of [false, true]) {
              const status = deriveOnboardingStatus({
                javaCompatible,
                registrationConfirmed,
                session: session(valid, selected),
                hasPlayableInstance
              })
              const [java, registration, login, instance] = status.steps
              expect(status.steps.map((step) => step.id)).toEqual([
                'java',
                'registration',
                'login',
                'instance'
              ])
              expect(java).toEqual(
                javaCompatible
                  ? { id: 'java', label: '安装兼容的 Java', status: 'complete' }
                  : {
                      id: 'java',
                      label: '安装兼容的 Java',
                      status: 'pending',
                      action: 'install-java'
                    }
              )
              expect(registration).toEqual(
                registrationConfirmed
                  ? { id: 'registration', label: '注册社团账号', status: 'complete' }
                  : {
                      id: 'registration',
                      label: '注册社团账号',
                      status: 'manual-confirm',
                      action: 'open-skin-site'
                    }
              )
              // Login is only complete with a valid session AND a chosen profile.
              const loginComplete = valid && Boolean(selected)
              expect(login).toEqual(
                loginComplete
                  ? { id: 'login', label: '登录并选择角色', status: 'complete' }
                  : {
                      id: 'login',
                      label: '登录并选择角色',
                      status: 'pending',
                      action: 'login'
                    }
              )
              expect(instance).toEqual(
                hasPlayableInstance
                  ? { id: 'instance', label: '安装或导入整合包', status: 'complete' }
                  : {
                      id: 'instance',
                      label: '安装或导入整合包',
                      status: 'pending',
                      action: 'install-featured'
                    }
              )
              expect(status.completed).toBe(
                Number(javaCompatible) +
                  Number(registrationConfirmed) +
                  Number(loginComplete) +
                  Number(hasPlayableInstance)
              )
              expect(status.total).toBe(4)
            }
          }
        }
      }
    }
  })

  it('treats an empty selectedProfileId as not logged in', () => {
    const status = deriveOnboardingStatus(
      input({ session: session(true, ''), javaCompatible: true })
    )
    expect(status.steps[2]).toMatchObject({ status: 'pending', action: 'login' })
  })
})

interface ParsedTag {
  type: number
  name: string
  value: unknown
}

function readServersDatNbt(compressed: Buffer): ParsedTag {
  const buffer = gunzipSync(compressed)
  let offset = 0

  const readByte = (): number => buffer[offset++]!
  const readInt = (): number => {
    const value = buffer.readInt32BE(offset)
    offset += 4
    return value
  }
  const readString = (): string => {
    const length = buffer.readUInt16BE(offset)
    offset += 2
    const value = buffer.subarray(offset, offset + length).toString('utf8')
    offset += length
    return value
  }
  const readPayload = (type: number): unknown => {
    switch (type) {
      case 0:
        return null
      case 8:
        return readString()
      case 9: {
        const elementType = readByte()
        const length = readInt()
        return Array.from({ length }, () => readPayload(elementType))
      }
      case 10: {
        const entries: Record<string, unknown> = {}
        for (;;) {
          const childType = readByte()
          if (childType === 0) return entries
          const childName = readString()
          entries[childName] = readPayload(childType)
        }
      }
      default:
        throw new Error(`unsupported NBT tag ${type}`)
    }
  }

  const rootType = readByte()
  const rootName = readString()
  return { type: rootType, name: rootName, value: readPayload(rootType) }
}

describe('servers.dat encoding and seeding', () => {
  const servers: ServerEntry[] = [
    { name: '仙建世界', ip: 'play.xauatcraft.com' },
    { name: '小游戏服', ip: 'minigame.xauatcraft.com:25566' }
  ]

  it('encodes a gzip NBT document with a servers list in order', () => {
    const parsed = readServersDatNbt(encodeServersDat(servers))
    expect(parsed.type).toBe(10)
    expect(parsed.name).toBe('')
    expect(parsed.value).toEqual({
      servers: [
        { name: '仙建世界', ip: 'play.xauatcraft.com' },
        { name: '小游戏服', ip: 'minigame.xauatcraft.com:25566' }
      ]
    })
  })

  it('encodes an empty server list without corrupting the NBT root', () => {
    const parsed = readServersDatNbt(encodeServersDat([]))
    expect(parsed.value).toEqual({ servers: [] })
  })

  describe('seedServersDat', () => {
    let tempDir: string

    beforeEach(async () => {
      tempDir = await mkdtemp(join(tmpdir(), 'xauatmcl-serversdat-'))
    })

    afterEach(async () => {
      await rm(tempDir, { recursive: true, force: true })
    })

    it('creates servers.dat when absent and writes the encoded entries', async () => {
      const minecraftDir = join(tempDir, 'instance', '.minecraft')
      const result = await seedServersDat(minecraftDir, servers)
      expect(result).toEqual({ created: true, path: join(minecraftDir, 'servers.dat') })
      const written = await readFile(result.path)
      expect(readServersDatNbt(written).value).toEqual({
        servers: servers.map((server) => ({ name: server.name, ip: server.ip }))
      })
    })

    it('preserves an existing servers.dat instead of overwriting its entries', async () => {
      const minecraftDir = join(tempDir, 'instance', '.minecraft')
      const target = join(minecraftDir, 'servers.dat')
      await mkdir(minecraftDir, { recursive: true })
      const existing = encodeServersDat([{ name: '既有服务器', ip: 'old.example.com' }])
      await writeFile(target, existing)

      const result = await seedServersDat(minecraftDir, servers)
      expect(result).toEqual({ created: false, path: target })
      const preserved = await readFile(target)
      expect(preserved.equals(existing)).toBe(true)
      expect(readServersDatNbt(preserved).value).toEqual({
        servers: [{ name: '既有服务器', ip: 'old.example.com' }]
      })
    })
  })
})
