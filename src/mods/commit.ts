import type { GraphState } from '../graph/store'
import type { Card } from '../graph/types'
import type { Mod } from './model'
import { normalizeMod } from './normalizer'
import { cloneDetached } from './snapshot'

export type V2ModCommitStore = Pick<GraphState, 'graph' | 'commit'>

const MATRIX_ROOMY_COLUMNS = 4

export function matrixComfortableCardWidth(columnCount: number): number {
  return Math.max(260, 120 + columnCount * 48)
}

function grownMatrixCardSize(card: Card, nextMod: Mod): Card['size'] | undefined {
  const previous = card.modV2
  if (nextMod.kind !== 'matrix' || previous?.kind !== 'matrix' || !card.size) return undefined
  const columns = nextMod.state.cols.length
  if (columns < MATRIX_ROOMY_COLUMNS || columns <= previous.state.cols.length) return undefined
  const width = matrixComfortableCardWidth(columns)
  return card.size.width < width ? { width, height: card.size.height } : undefined
}

export function commitV2Mod(
  store: V2ModCommitStore,
  cardId: string,
  nextMod: Mod,
  label: string,
): boolean {
  const graph = store.graph()
  const order = graph.cardOrder(cardId)
  const card = graph.cardById(cardId)
  if (
    order === undefined
    || card?.kind !== 'mod'
    || !card.modV2
    || card.modV2.kind !== nextMod.kind
    || normalizeMod(nextMod) !== nextMod
  ) return false

  const detached = cloneDetached(nextMod)
  if (JSON.stringify(card.modV2) === JSON.stringify(detached)) return false
  const grownSize = grownMatrixCardSize(card, detached)

  return store.commit(
    label.trim() || 'Edit Mod',
    (draft) => {
      const current = draft.cards[order]
      if (
        current?.id === cardId
        && current.kind === 'mod'
        && current.modV2?.kind === detached.kind
      ) {
        current.modV2 = detached
        if (grownSize) current.size = grownSize
      }
    },
    [],
  ).changed
}
