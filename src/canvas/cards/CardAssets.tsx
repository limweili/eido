import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { dragBlockingClass } from '../cardInteraction'
import type { CardAsset } from '../../graph/types'
import { isUnavailableAsset } from '../../graph/unreadable'
import {
  getImageRenditionResolver,
  type ImageRenditionResolver,
} from '../../shared/imageRenditions'
import { words } from '../../shared/words'
import { IconButton, Tooltip } from '../../ui/primitives'
import { AttachmentPanel, AttachmentPanelItem } from './AttachmentPanel'
import { cardImageRenditionPlan } from './cardImageRenditionPolicy'
import { ImageGallery, RenditionImage } from './ImageGallery'
import { UnavailableAsset } from './UnavailableAsset'

function prettySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function CardImagePanel({
  assets,
  selected,
  onRemove,
  renditionResolver,
}: {
  assets: CardAsset[]
  selected: boolean
  onRemove?: (id: string) => void
  renditionResolver?: ImageRenditionResolver | null
}) {
  const [galleryStartId, setGalleryStartId] = useState<string | null>(null)
  const [lastTouchedId, setLastTouchedId] = useState<string | null>(null)
  const imageResolver = renditionResolver === undefined
    ? getImageRenditionResolver()
    : renditionResolver
  const { images, available, passiveDemand } = cardImageRenditionPlan(assets)
  if (!images.length) return null
  const activeId = images.some((image) => image.id === lastTouchedId) ? lastTouchedId : null

  return (
    <AttachmentPanel
      kind="images"
      label={words.attachedImages}
      scrollable={selected}
      overlay={galleryStartId ? (
        <ImageGallery
          images={available}
          startId={galleryStartId}
          onClose={() => setGalleryStartId(null)}
          onRemove={onRemove}
          renditionResolver={imageResolver}
        />
      ) : undefined}
    >
      {images.map((asset) => (
        <AttachmentPanelItem
          key={asset.id}
          kind="image"
          active={asset.id === activeId}
          onActivate={() => setLastTouchedId(asset.id)}
        >
          {isUnavailableAsset(asset) ? <UnavailableAsset name={asset.name} /> : <Tooltip content={asset.name}>
            <button
              type="button"
              className="card-attachment-open"
              aria-label={asset.name}
              onClick={() => setGalleryStartId(asset.id)}
              onMouseEnter={() => prepareLiveImage(imageResolver, asset)}
              onFocus={() => prepareLiveImage(imageResolver, asset)}
              draggable={false}
              onDragStart={(event) => event.preventDefault()}
            >
              <RenditionImage
                asset={asset}
                alt={asset.name}
                draggable={false}
                onDragStart={(event) => event.preventDefault()}
                resolver={imageResolver}
                purpose={selected ? 'active-card' : passiveDemand.purpose}
                width={selected ? 480 : passiveDemand.width}
                height={selected ? 360 : passiveDemand.height}
              />
            </button>
          </Tooltip>}
          {onRemove && (
            <RemoveAssetButton asset={asset} onRemove={onRemove} />
          )}
        </AttachmentPanelItem>
      ))}
    </AttachmentPanel>
  )
}

export function CardFileAttachments({
  assets,
  selected,
  onRemove,
}: {
  assets: CardAsset[]
  selected: boolean
  onRemove?: (id: string) => void
}) {
  const files = assets.filter((asset) => asset.kind !== 'image')
  if (!files.length) return null

  return (
    <div className={`asset-list ${dragBlockingClass(selected)}`}>
      {files.map((asset) => (
        <div className={`asset-file t-ui ${isUnavailableAsset(asset) ? 'is-unavailable' : ''}`} key={asset.id}>
          <span className="asset-file-icon t-micro">PDF</span>
          <span className="asset-file-name">{asset.name}</span>
          <span className="asset-file-size t-value">
            {isUnavailableAsset(asset) ? words.assetUnavailable : prettySize(asset.size)}
          </span>
          {onRemove && (
            <RemoveAssetButton asset={asset} onRemove={onRemove} />
          )}
        </div>
      ))}
    </div>
  )
}

function RemoveAssetButton({
  asset,
  onRemove,
}: {
  asset: CardAsset
  onRemove: (id: string) => void
}) {
  return (
    <IconButton
      className="asset-remove nodrag nopan"
      variant="danger"
      size="compact"
      label={words.removeAsset}
      icon={<Trash2 aria-hidden="true" size={14} />}
      onClick={() => onRemove(asset.id)}
    />
  )
}

function prepareLiveImage(resolver: ImageRenditionResolver | null, asset: CardAsset) {
  if (!resolver) return
  void resolver.preload([
    {
      asset,
      demand: {
        purpose: 'active-card',
        width: 640,
        height: 480,
        visibility: 'preload',
        settled: true,
      },
    },
  ])
}
