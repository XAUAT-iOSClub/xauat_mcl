import { describe, expect, it } from 'vitest'
import {
  installerJavaMajorFor,
  javaMajorForMinecraft,
  parseMinecraftVersion,
  resolveRuntimeJavaMajor
} from '../src/core/java/rules'

describe('javaMajorForMinecraft', () => {
  it('maps legacy and vanilla 1.x versions to their verified Java majors', () => {
    expect(javaMajorForMinecraft('1.12.2')).toBe(8)
    expect(javaMajorForMinecraft('1.16.5')).toBe(8)
    expect(javaMajorForMinecraft('1.17.1')).toBe(16)
    expect(javaMajorForMinecraft('1.18.2')).toBe(17)
    expect(javaMajorForMinecraft('1.20.4')).toBe(17)
    expect(javaMajorForMinecraft('1.20.5')).toBe(21)
    expect(javaMajorForMinecraft('1.20.6')).toBe(21)
  })

  it('maps the 1.21 series and the 26.2 baseline', () => {
    expect(javaMajorForMinecraft('1.21')).toBe(21)
    expect(javaMajorForMinecraft('1.21.4')).toBe(21)
    expect(javaMajorForMinecraft('1.21.99')).toBe(21)
    expect(javaMajorForMinecraft('26.2')).toBe(25)
  })

  it('returns undefined for unverified or malformed versions', () => {
    expect(javaMajorForMinecraft('1.99')).toBeUndefined()
    expect(javaMajorForMinecraft('1.22')).toBeUndefined()
    expect(javaMajorForMinecraft('1.20.7')).toBeUndefined()
    expect(javaMajorForMinecraft('1')).toBeUndefined()
    expect(javaMajorForMinecraft('26.1')).toBeUndefined()
    expect(javaMajorForMinecraft('latest')).toBeUndefined()
  })
})

describe('installerJavaMajorFor', () => {
  it('does not require installer Java for loaders without processors', () => {
    expect(installerJavaMajorFor('fabric', '1.20.1')).toBeUndefined()
    expect(installerJavaMajorFor('quilt', '1.20.1')).toBeUndefined()
    expect(installerJavaMajorFor('liteloader', '1.12.2')).toBeUndefined()
  })

  it('uses Java 8 for legacy Forge and the runtime generation for modern Forge', () => {
    expect(installerJavaMajorFor('forge', '1.12.2')).toBe(8)
    expect(installerJavaMajorFor('forge', '1.16.5')).toBe(8)
    expect(installerJavaMajorFor('forge', '1.17.1')).toBe(16)
    expect(installerJavaMajorFor('forge', '1.20.1')).toBe(17)
  })

  it('follows the runtime generation for NeoForge', () => {
    expect(installerJavaMajorFor('neoforge', '1.20.2')).toBe(17)
    expect(installerJavaMajorFor('neoforge', '1.20.6')).toBe(21)
  })

  it('stays undefined when the runtime requirement is unknown', () => {
    expect(installerJavaMajorFor('forge', '1.99')).toBeUndefined()
    expect(installerJavaMajorFor('neoforge', '26.1')).toBeUndefined()
  })
})

describe('parseMinecraftVersion', () => {
  it('parses stable version components and rejects non-version labels', () => {
    expect(parseMinecraftVersion('1.21.4')).toEqual({ major: 1, minor: 21, patch: 4 })
    expect(parseMinecraftVersion('26.2')).toEqual({ major: 26, minor: 2 })
    expect(parseMinecraftVersion('1.21-pre1')).toBeUndefined()
    expect(parseMinecraftVersion('')).toBeUndefined()
  })
})

describe('resolveRuntimeJavaMajor', () => {
  it('prefers metadata, then the recorded major, then the version rules', () => {
    expect(resolveRuntimeJavaMajor('1.20.1', 21, 17)).toBe(21)
    expect(resolveRuntimeJavaMajor('1.20.1', undefined, 21)).toBe(21)
    expect(resolveRuntimeJavaMajor('1.20.1', undefined, undefined)).toBe(17)
    expect(resolveRuntimeJavaMajor('1.99', undefined, undefined)).toBeUndefined()
  })
})
