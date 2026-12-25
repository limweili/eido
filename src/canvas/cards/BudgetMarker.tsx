import { ChevronDown } from 'lucide-react'
import { useId } from 'react'
import { dragBlockingClass } from '../cardInteraction'
import type { RunContextBudget } from '../../graph/types'
import { words } from '../../shared/words'
import { Chip } from '../../ui/primitives'

export function BudgetMarker({
  budget,
  label,
  selected,
}: {
  budget: RunContextBudget | undefined
  label: (cardId: string) => string
  selected: boolean
}) {
  const descriptionId = `budget-marker-${useId().replace(/:/g, '')}`
  if (!budget) return null
  const compacted = budget.compactedCardIds.length
  const dropped = budget.droppedCardIds.length
  if (!compacted && !dropped) return null

  const title = compacted && dropped
    ? `${compacted} compacted, ${dropped} omitted to fit`
    : compacted
      ? `${compacted} ${compacted === 1 ? 'input' : 'inputs'} compacted to fit`
      : `${dropped} ${dropped === 1 ? 'input' : 'inputs'} omitted to fit`
  const description = compacted && dropped
    ? words.compactionMarkerBoth
    : compacted
      ? words.compactionCompactedMarker
      : words.compactionDroppedMarker

  return (
    <details className={`budget-marker ${dragBlockingClass(selected)}`}>
      <summary className="budget-marker__summary" aria-describedby={descriptionId}>
        <ChevronDown size={14} className="budget-marker__chevron" aria-hidden="true" />
        <span className="budget-marker__title">{title}</span>
      </summary>
      <span id={descriptionId} hidden>{description}</span>
      <div className="budget-marker__list" role="list">
        {budget.compactedCardIds.map((cardId) => (
          <div key={`c-${cardId}`} className="budget-marker__item" role="listitem">
            <span className="budget-marker__card">{label(cardId)}</span>
            <Chip tone="attention">{words.peekStatusCompacted}</Chip>
          </div>
        ))}
        {budget.droppedCardIds.map((cardId) => (
          <div key={`d-${cardId}`} className="budget-marker__item" role="listitem">
            <span className="budget-marker__card">{label(cardId)}</span>
            <Chip tone="avoid">{words.peekStatusOmitted}</Chip>
          </div>
        ))}
      </div>
    </details>
  )
}
