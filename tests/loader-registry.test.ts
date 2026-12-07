import { describe, expect, it } from 'vitest'
import { createLoaderAdapter } from '../src/core/loaders/registry'

describe('createLoaderAdapter', () => {
  it('registers the implemented loader adapters', () => {
    expect(createLoaderAdapter('fabric')?.type).toBe('fabric')
    expect(createLoaderAdapter('quilt')?.type).toBe('quilt')
    expect(createLoaderAdapter('liteloader')?.type).toBe('liteloader')
    expect(createLoaderAdapter('forge')?.type).toBe('forge')
    expect(createLoaderAdapter('neoforge')?.type).toBe('neoforge')
  })
})
