import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { safeStorage } from 'electron'
import type { CredentialStore, StoredAuthSession } from '../../core/auth/service'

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

export async function removeStaleCredentialFile(filePath: string): Promise<void> {
  await rm(filePath, { force: true })
}

export function createElectronCredentialStore(filePath: string): CredentialStore | null {
  if (!storageIsSecure()) return null
  return {
    secure: true,
    async load(): Promise<StoredAuthSession | undefined> {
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
        return JSON.parse(decrypted) as StoredAuthSession
      } catch {
        return undefined
      }
    },
    async save(session: StoredAuthSession): Promise<void> {
      const encrypted = safeStorage.encryptString(JSON.stringify(session))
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
