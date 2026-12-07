import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PUBLIC_CONFIG } from '../src/shared/config'
import type { BusinessError } from '../src/shared/errors'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0',
    isPackaged: false
  },
  dialog: {
    showOpenDialog: vi.fn(),
    showSaveDialog: vi.fn()
  },
  safeStorage: {
    isEncryptionAvailable: () => false
  },
  shell: {
    openPath: vi.fn(),
    openExternal: vi.fn()
  }
}))

import { ApplicationService } from '../src/main/services/application'

const FIXED = PUBLIC_CONFIG.authlibInjector
const METADATA_URL = FIXED.metadataUrl as string

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-app-injector-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}

function artifactResponse(bytes: Buffer): Response {
  return new Response(new Uint8Array(bytes), { status: 200 })
}

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('ApplicationService authlib-injector wiring', () => {
  it('exposes status, metadata checks and strategy-aware repair through the service', async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url === METADATA_URL) {
        return jsonResponse({
          version: FIXED.version,
          build_number: FIXED.buildNumber,
          download_url: FIXED.url,
          checksums: { sha256: FIXED.sha256 }
        })
      }
      return artifactResponse(Buffer.from('not-the-pinned-artifact'))
    }) as typeof fetch

    const broadcast = vi.fn()
    const service = await ApplicationService.create({
      dataRoot: root,
      broadcast,
      fetchImpl,
      credentialStore: null
    })
    try {
      await expect(service.getAuthlibInjectorStatus()).resolves.toMatchObject({
        state: 'missing',
        configuredVersion: FIXED.version
      })

      const checked = await service.checkAuthlibInjectorMetadata()
      expect(checked.updateAvailable).toBeUndefined()
      expect(checked.metadataIssue).toBeUndefined()

      const mismatch = await captureError(service.repairAuthlibInjector())
      expect(mismatch.code).toBe('AUTHLIB_INTEGRITY_FAILED')
      await expect(service.getAuthlibInjectorStatus()).resolves.toMatchObject({
        state: 'error',
        error: { code: 'AUTHLIB_INTEGRITY_FAILED' }
      })

      await service.updateSettings({ download: { strategy: 'mirror' } })
      const stillMismatched = await captureError(service.repairAuthlibInjector())
      expect(stillMismatched.code).toBe('AUTHLIB_INTEGRITY_FAILED')
    } finally {
      await service.shutdown()
    }
  })
})
