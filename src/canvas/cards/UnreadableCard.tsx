import type { NodeProps } from '@xyflow/react'
import { FileX2 } from 'lucide-react'
import type { ComponentType } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { unreadableCardMessage } from '../../graph/boardSemantics'
import { cardLabel } from '../../graph/graphHelpers'
import { useGraph } from '../../graph/store'
import { unreadableCard } from '../../graph/unreadable'
import { words } from '../../shared/words'
import { useDialogs } from '../../ui/overlays'
import { Button } from '../../ui/primitives'
import { CardShell } from './CardShell'

function UnreadableCard({ id, selected, data }: NodeProps) {
  const card = useGraph(useShallow((s) => {
    const found = s.graph().cardById(id)
    return found && {
      isGroup: found.kind === 'group',
      label: cardLabel(found),
      message: unreadableCardMessage(found),
    }
  }))
  const convertUnreadableCard = useGraph((s) => s.convertUnreadableCard)
  const requestCardFocus = useGraph((s) => s.requestCardFocus)
  const deleteCard = useGraph((s) => s.deleteCard)
  const dialogs = useDialogs()
  if (!card) return null

  const onConvert = () => {
    const noteId = convertUnreadableCard(id)
    if (noteId) requestCardFocus(noteId)
  }

  const onRemove = async () => {
    if (card.isGroup && !await dialogs.confirm({
      title: words.deleteGroup,
      message: words.deleteGroupConfirm,
      confirmLabel: words.deleteGroup,
      tone: 'danger',
    })) return
    deleteCard(id)
  }

  const message = <p className="unreadable-card-message t-hint">{card.message}</p>
  const actions = (
    <div className="unreadable-card-actions nodrag nopan" onClick={(event) => event.stopPropagation()}>
      <Button size="compact" onClick={onConvert}>{words.convertToNote}</Button>
      <Button size="compact" variant="danger" onClick={() => void onRemove()}>{words.removeCard}</Button>
    </div>
  )

  return (
    <CardShell
      id={id}
      kind={card.isGroup ? 'group' : 'note'}
      selected={!!selected}
      data={data}
      unreadableMark={<FileX2 className="unreadable-card-mark" size={16} aria-hidden="true" />}
      titleControl={<span className="unreadable-card-title t-title">{card.label}</span>}
      headActions={card.isGroup ? <>{message}{actions}</> : undefined}
    >
      {card.isGroup
        ? <div className="card-body group-frame-space" />
        : <div className="card-body unreadable-card-body nowheel">{message}{actions}</div>}
    </CardShell>
  )
}

export function orUnreadableCard(Card: ComponentType<NodeProps>): ComponentType<NodeProps> {
  function ReadableCard(props: NodeProps) {
    const unreadable = useGraph((s) => {
      const card = s.graph().cardById(props.id)
      return Boolean(card && unreadableCard(card))
    })
    return unreadable ? <UnreadableCard {...props} /> : <Card {...props} />
  }
  ReadableCard.displayName = Card.displayName ?? Card.name
  return ReadableCard
}
