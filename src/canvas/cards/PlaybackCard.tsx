import { Position, type NodeProps } from '@xyflow/react'
import type { CSSProperties } from 'react'
import type { PlaybackCardNodeData } from '../cardInteraction'
import { unreadableCardMessage } from '../../graph/boardSemantics'
import { readModContext } from '../../mods/prompt'
import { MarkdownPreview } from '../MarkdownPreview'
import { cardKindLabels, words } from '../../shared/words'
import { resolveCardIdentity } from '../../ui/cardIdentity'
import {
  cardBodyForegroundVariables,
  type NeutralCardBodyForegroundVariables,
} from './cardIdentityStyle'
import { CardConnector } from './CardConnector'

type CardStyle = CSSProperties & Partial<NeutralCardBodyForegroundVariables> & {
  '--card-header-color'?: string
  '--card-header-soft'?: string
  '--card-header-body'?: string
  '--card-header-ink'?: string
  '--card-header-pattern-head'?: string
  '--card-header-pattern'?: string
}

export function PlaybackCard({ data }: NodeProps) {
  const { card, ghost } = data as unknown as PlaybackCardNodeData
  const unreadable = unreadableCardMessage(card)
  const text = card.blocks.map((block) => block.text).join('\n').trim()
  if (card.kind === 'title') {
    return (
      <div className={`title-card playback-card playback-title-card ${card.size?.height ? 'fixed-h' : ''} ${ghost ? 'timeline-ghost-card' : ''}`}>
        <div className={`title-card-input t-title-canvas playback-title-text ${text ? '' : 'is-empty'}`}>
          {text || words.titlePlaceholder}
        </div>
      </div>
    )
  }

  const modContext = card.kind === 'mod' && card.modV2 ? readModContext(card.modV2) : undefined
  const title = modContext?.title.trim() || card.title?.trim()
    || (unreadable ? words.unreadableCard : cardKindLabels[card.kind])
  const summary = modContext?.sentences.map(sentence => sentence.text).join('\n')
  const modText = summary || text || modContext?.treatment
  const headerFill = card.headerColor ? card.headerFill ?? 'half' : undefined
  const identity = card.headerColor ? resolveCardIdentity(card.headerColor) : undefined
  const cardStyle: CardStyle = card.headerColor
    ? {
        height: card.size?.height ? '100%' : undefined,
        '--card-header-color': identity!.solid,
        '--card-header-soft': identity!.soft,
        '--card-header-body': identity!.body,
        '--card-header-ink': identity!.onSolid,
        ...cardBodyForegroundVariables(identity!, 'neutral'),
        '--card-header-pattern-head': identity!.patternHead,
        '--card-header-pattern': identity!.pattern,
      }
    : { height: card.size?.height ? '100%' : undefined }

  return (
    <div
      className={`card playback-card ${card.kind} ${headerFill ? `fill-${headerFill}` : ''} ${
        ghost ? 'timeline-ghost-card' : ''
      } ${unreadable ? 'unreadable' : ''}`}
      style={cardStyle}
    >
      <CardConnector type="target" position={Position.Left} isConnectable={false} />
      <div className="card-head">
        <span className={`playback-kind-dot ${card.headerColor ? 'has-color' : ''}`} />
        <div className="card-title-display t-title has-title">
          <span>{title}</span>
        </div>
      </div>
      {card.kind !== 'group' && (
        <div className="card-body playback-card-body">
          {card.kind === 'mod' && modText ? (
            <div className="playback-card-text playback-mod-summary">{modText}</div>
          ) : text ? (
            <MarkdownPreview text={text} emptyText="No text yet." className="playback-card-text playback-card-markdown" />
          ) : (
            <span className="result-empty">{unreadable ?? 'No text yet.'}</span>
          )}
          {!unreadable && card.assets?.length ? (
            <span className="playback-asset-count">
              {card.assets.length} {card.assets.length === 1 ? 'asset' : 'assets'}
            </span>
          ) : null}
        </div>
      )}
      {card.kind === 'group' && <div className="card-body group-frame-space" />}
      <CardConnector type="source" position={Position.Right} isConnectable={false} />
    </div>
  )
}
