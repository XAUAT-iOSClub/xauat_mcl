import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredAuthSession } from '../src/core/auth/service'

const state = vi.hoisted(() => ({
  available: true,
  backend: 'keychain',
  encrypted: [] as string[]
}))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => state.available,
    getSelectedStorageBackend: () => state.backend,
    encryptString: (text: string) => {
      state.encrypted.push(text)
      return Buffer.from(`enc:${text}`, 'utf8')
    },
    decryptString: (buffer: Buffer) => {
      const text = buffer.toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('not encrypted')
      return text.slice(4)
    }
  }
}))

import {
  createElectronCredentialStore,
  removeStaleCredentialFile
} from '../src/main/adapters/credentials'

const SESSION: StoredAuthSession = {
  schemaVersion: 1,
  accessToken: 'SYNTHETIC-ACCESS-TOKEN-ABC',
  clientToken: 'SYNTHETIC-CLIENT-TOKEN-XYZ',
  profiles: [{ id: '0123456789abcdef0123456789abcdef', name: 'TestProfile' }],
  selectedProfileId: '0123456789abcdef0123456789abcdef'
}

describe('electron credential store', () => {
  let root: string
  let filePath: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'xauatmc-credentials-'))
    filePath = join(root, 'credentials.bin')
    state.available = true
    state.backend = 'keychain'
    state.encrypted = []
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('returns null when encryption is unavailable', async () => {
    state.available = false
    expect(createElectronCredentialStore(filePath)).toBeNull()
  })

  it('returns null when Linux falls back to basic_text', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    try {
      state.backend = 'basic_text'
      expect(createElectronCredentialStore(filePath)).toBeNull()
      state.backend = 'gnome_libsecret'
      expect(createElectronCredentialStore(filePath)).not.toBeNull()
    } finally {
      if (original) Object.defineProperty(process, 'platform', original)
    }
  })

  it('stores only encrypted payload and round-trips the session', async () => {
    const store = createElectronCredentialStore(filePath)
    expect(store?.secure).toBe(true)
    await store?.save(SESSION)

    const raw = await readFile(filePath, 'utf8')
    expect(raw).not.toContain(SESSION.accessToken)
    expect(raw).not.toContain(SESSION.clientToken)
    const payload = JSON.parse(raw) as { schemaVersion: number; data: string }
    expect(payload.schemaVersion).toBe(1)
    expect(typeof payload.data).toBe('string')
    expect(payload.data.length).toBeGreaterThan(0)
    if (process.platform !== 'win32') {
      const info = await stat(filePath)
      expect(info.mode & 0o777).toBe(0o600)
    }

    expect(await store?.load()).toEqual(SESSION)
    await store?.clear()
    expect(await store?.load()).toBeUndefined()
  })

  it('removes a stale encrypted file after secure storage becomes unavailable', async () => {
    const store = createElectronCredentialStore(filePath)
    await store?.save(SESSION)
    expect(await readFile(filePath, 'utf8')).not.toContain(SESSION.accessToken)

    state.available = false
    expect(createElectronCredentialStore(filePath)).toBeNull()
    await removeStaleCredentialFile(filePath)
    await expect(stat(filePath)).rejects.toThrow()
  })

  it('ignores corrupted or incompatible files', async () => {
    const store = createElectronCredentialStore(filePath)
    await writeFile(filePath, 'not-json', 'utf8')
    expect(await store?.load()).toBeUndefined()

    await writeFile(filePath, JSON.stringify({ schemaVersion: 2, data: 'x' }), 'utf8')
    expect(await store?.load()).toBeUndefined()

    await writeFile(
      filePath,
      JSON.stringify({ schemaVersion: 1, data: 'bm90LWVuY3J5cHRlZA==' }),
      'utf8'
    )
    expect(await store?.load()).toBeUndefined()

    await chmod(filePath, 0o600)
    await store?.save(SESSION)
    expect(await store?.load()).toEqual(SESSION)
  })
})
