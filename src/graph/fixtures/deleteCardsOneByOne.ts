import { canJoinGroup } from '../cardPlacement'
import { useGraph } from '../store'
import { createBoardCommits } from '../store/boardCommits'
import { cloneForLog } from '../store/cardHelpers'
import { shared } from '../store/sharedState'

const get = useGraph.getState
const set = useGraph.setState

function deleteCardAlone(id: string): void {
  const { adoptAgentCards, commit, currentHistoryBoard } = createBoardCommits(set, get, {
    profileMutationAdmitted: () => true,
    profileMutationAdmittedBase: () => true,
    persist: () => {},
    appendStampedEvents: (state: { intentLog: unknown[] }, events: unknown[]) => ({
      intentLog: [...state.intentLog, ...events],
    }),
  } as unknown as Parameters<typeof createBoardCommits>[2])
  const graph = get().graph()
  const candidate = graph.cardById(id)
  if (!candidate) return
  const output = graph.outputForResultCard(id)
  if (output) shared.stopLiveFollowUpStreams(output.versions.map((version) => version.id))
  adoptAgentCards([
    id,
    ...(candidate.kind === 'group'
      ? get().cards.filter((card) => card.groupId === id && canJoinGroup(card)).map((card) => card.id)
      : candidate.groupId ? [candidate.groupId] : []),
  ])
  const before = currentHistoryBoard()
  const deleted = before.cards.find((card) => card.id === id)
  if (!deleted) return
  const connections = before.connections.filter((item) => item.from.cardId === id || item.to.cardId === id)
  const outputs = before.outputs.filter((item) => item.resultCardId === id)
  const memberIds = deleted.kind === 'group'
    ? before.cards.filter((card) => card.groupId === id && canJoinGroup(card)).map((card) => card.id)
    : undefined
  commit(
    deleted.kind === 'group' ? 'Delete group' : 'Delete card',
    (draft, base) => {
      draft.cards = base.cards
        .filter((card) => card.id !== id)
        .map((card) => {
          if (deleted.kind !== 'group' || card.groupId !== id) return card
          const { groupId: _groupId, ...ungrouped } = card
          return ungrouped
        })
      draft.connections = base.connections.filter((item) => item.from.cardId !== id && item.to.cardId !== id)
      draft.outputs = base.outputs.filter((item) => item.resultCardId !== id)
      draft.highlights = base.highlights.filter((item) => item.cardId !== id)
    },
    [{
      type: 'card.deleted',
      cardId: id,
      data: {
        card: cloneForLog(deleted),
        connections: cloneForLog(connections),
        ...(memberIds === undefined ? {} : { memberIds }),
        outputs: cloneForLog(outputs),
      },
    }],
  )
  set((state) => ({
    selection: null,
    selectedCardIds: state.selectedCardIds.filter((cardId) => cardId !== id),
    connectionEditorId: null,
  }))
}

export function deleteCardsOneByOne(cardIds: readonly string[], connectionIds: readonly string[]): void {
  for (const id of cardIds) deleteCardAlone(id)
  get().deleteConnections([...connectionIds])
}
