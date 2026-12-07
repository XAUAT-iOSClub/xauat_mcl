import type { LoaderType } from '../../shared/dto'
import { FabricLoaderAdapter } from './fabric'
import { ForgeLoaderAdapter } from './forge'
import { LiteLoaderAdapter } from './liteloader'
import { NeoForgeLoaderAdapter } from './neoforge'
import { QuiltLoaderAdapter } from './quilt'
import type { LoaderAdapter } from './types'

export function createLoaderAdapter(type: LoaderType): LoaderAdapter | null {
  switch (type) {
    case 'fabric':
      return new FabricLoaderAdapter()
    case 'quilt':
      return new QuiltLoaderAdapter()
    case 'liteloader':
      return new LiteLoaderAdapter()
    case 'forge':
      return new ForgeLoaderAdapter()
    case 'neoforge':
      return new NeoForgeLoaderAdapter()
    default:
      return null
  }
}
