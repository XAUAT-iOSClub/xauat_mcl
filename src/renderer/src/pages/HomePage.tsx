import { SkinCapeWidget } from '../components/widgets/SkinCapeWidget'

export interface HomePageProps {
  skinDataUrl?: string | null
  capeDataUrl?: string | null
  skinModel?: 'classic' | 'slim'
  loadingTextures?: boolean
}

export function HomePage({
  skinDataUrl,
  capeDataUrl,
  skinModel = 'classic',
  loadingTextures = false
}: HomePageProps): React.JSX.Element {
  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div className="flex flex-1 min-h-0">
        <div className="h-full min-h-0 w-[clamp(280px,38%,400px)]">
          <SkinCapeWidget
            skinDataUrl={skinDataUrl}
            capeDataUrl={capeDataUrl}
            model={skinModel}
            loadingTextures={loadingTextures}
          />
        </div>
      </div>
    </div>
  )
}
