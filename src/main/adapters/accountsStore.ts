import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'
import type { SecureJsonStore } from '../../core/auth/accounts'

interface EncryptedPayload {
  schemaVersion: 1
  data: string
}

function storageIsSecure(): boolean {
  if (!safeStorage.isEncryptionAvailable()) return false
  if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
    return safeStorage.getSelectedStorageBackend() !== 'basic_text'
  }
  return true
}

/**
 * safeStorage-backed blob store for the unified account envelope. When the OS
 * keychain is unavailable the envelope lives in memory for this session only;
 * tokens are never written as plaintext.
 */
export function createElectronAccountsStore(filePath: string): SecureJsonStore {
  if (!storageIsSecure()) {
    let memory: unknown
    return {
      secure: false,
      async read() {
        return memory
      },
      async write(value: unknown) {
        memory = value
      },
      async clear() {
        memory = undefined
      }
    }
  }
  return {
    secure: true,
    async read(): Promise<unknown | undefined> {
      let raw: string
      try {
        raw = await readFile(filePath, 'utf8')
      } catch {
        return undefined
      }
      try {
        const payload = JSON.parse(raw) as Partial<EncryptedPayload>
        if (payload.schemaVersion !== 1 || typeof payload.data !== 'string') return undefined
        const decrypted = safeStorage.decryptString(Buffer.from(payload.data, 'base64'))
        return JSON.parse(decrypted) as unknown
      } catch {
        return undefined
      }
    },
    async write(value: unknown): Promise<void> {
      const encrypted = safeStorage.encryptString(JSON.stringify(value))
      const payload: EncryptedPayload = { schemaVersion: 1, data: encrypted.toString('base64') }
      await mkdir(dirname(filePath), { recursive: true })
      const temporary = `${filePath}.tmp`
      await writeFile(temporary, JSON.stringify(payload), { mode: 0o600 })
      await chmod(temporary, 0o600).catch(() => undefined)
      await rename(temporary, filePath)
    },
    async clear(): Promise<void> {
      await rm(filePath, { force: true })
    }
  }
}
