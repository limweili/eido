import { FileX2 } from 'lucide-react'
import { words } from '../../shared/words'

export function UnavailableAsset({ name, className }: { name: string; className?: string }) {
  return (
    <span className={`unavailable-asset t-hint ${className ?? ''}`}>
      <FileX2 size={16} aria-hidden="true" />
      <span className="unavailable-asset-name">{name}</span>
      <span>{words.assetUnavailable}</span>
    </span>
  )
}
