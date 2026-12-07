import { ActiveInstanceWidget } from '../components/widgets/ActiveInstanceWidget'
import { CommunityStatusWidget } from '../components/widgets/CommunityStatusWidget'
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
      {/* Transparent Widget Grid over Florwyn Wallpaper */}
      <div className="grid flex-1 min-h-0 grid-cols-[minmax(280px,38%)_1fr] gap-4">
        <div className="min-h-0">
          <SkinCapeWidget
            skinDataUrl={skinDataUrl}
            capeDataUrl={capeDataUrl}
            model={skinModel}
            loadingTextures={loadingTextures}
          />
        </div>

        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto warm-scroll pr-1">
          <ActiveInstanceWidget />
          <CommunityStatusWidget />
        </div>
      </div>
    </div>
  )
}
