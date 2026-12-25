import type { NodeProps } from '@xyflow/react'
import { memo, type ComponentType } from 'react'

function semanticScopeKey(data: unknown, cardId: string): string {
  if (!data || typeof data !== 'object') return cardId
  const key = (data as { semanticScopeKey?: unknown }).semanticScopeKey
  return typeof key === 'string' ? key : cardId
}

function semanticSelected(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false
  const selected = (data as { semanticSelected?: unknown }).semanticSelected
  return selected === true
}

export function memoCardNode(
  Card: ComponentType<NodeProps>,
): ComponentType<NodeProps> {
  const MemoCard = memo(
    function ScopedCardNode(props: NodeProps) {
      return (
        <Card
          key={semanticScopeKey(props.data, props.id)}
          {...props}
          selected={semanticSelected(props.data)}
        />
      )
    },
    (previous, next) =>
      previous.id === next.id &&
      previous.data === next.data,
  )
  MemoCard.displayName = `memoCardNode(${Card.displayName ?? Card.name ?? 'Card'})`
  return MemoCard
}
