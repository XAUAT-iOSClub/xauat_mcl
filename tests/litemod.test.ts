import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BusinessError } from '../src/shared/errors'
import { parseLitemodMetadata, readLitemodMetadata } from '../src/core/mods/litemod'

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'xauatmcl-litemod-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function captureError(promise: Promise<unknown>): Promise<BusinessError> {
  try {
    await promise
  } catch (error) {
    return error as BusinessError
  }
  throw new Error('expected a BusinessError rejection')
}

describe('litemod metadata', () => {
  it('normalizes name and optional fields', () => {
    expect(
      parseLitemodMetadata({
        name: ' Example Mod ',
        version: '1.0',
        mcversion: '1.10.2',
        author: 'Tester',
        extra: true
      })
    ).toEqual({
      id: 'Example Mod',
      name: 'Example Mod',
      version: '1.0',
      mcversion: '1.10.2',
      author: 'Tester'
    })
  })

  it('rejects missing names and malformed metadata files', async () => {
    expect((await captureError(readLitemodMetadata(join(root, 'missing.litemod')))).code).toBe(
      'INVALID_INPUT'
    )
    expect(
      (await captureError(Promise.resolve().then(() => parseLitemodMetadata({ version: '1.0' }))))
        .context
    ).toMatchObject({ field: 'name' })

    const brokenPath = join(root, 'broken.litemod')
    await writeFile(brokenPath, Buffer.from(zipSync({ 'litemod.json': strToU8('{oops') })))
    expect((await captureError(readLitemodMetadata(brokenPath))).code).toBe('PACK_INVALID')

    const noMetadata = join(root, 'nometa.litemod')
    await writeFile(noMetadata, Buffer.from(zipSync({ 'a.txt': strToU8('x') })))
    const missing = await captureError(readLitemodMetadata(noMetadata))
    expect(missing.code).toBe('PACK_INVALID')
    expect(missing.context).toMatchObject({ metadata: 'litemod.json' })
  })
})
