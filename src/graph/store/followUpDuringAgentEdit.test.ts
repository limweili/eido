import { afterEach, expect, it, vi } from 'vitest'
import type { InstalledProfileBridge } from '../../../electron/profileBridgeContract'
import { createCompleteProfileFixture } from '../../persistence/fixtures/profileLogicalProjectionFixture'
import type { ProfileSnapshot } from '../../persistence/profileServiceContract'
import { createProfileRendererPersistence } from '../profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../store'
import type { FollowUpMessage, IntentLogEvent, SavedBoard } from '../types'
import { captureCurrentProfileRendererCommitState } from './profileCapture'

const message = (id: string, role: FollowUpMessage['role']): FollowUpMessage => ({
  id, role, text: id, createdAt: '2026-07-22T00:00:00.000Z', status: 'complete',
})

const store = () => useGraph.getState()

const withoutCard = (board: SavedBoard, cardId: string): Partial<SavedBoard> => ({
  cards: board.cards.filter(({ id }) => id !== cardId),
  connections: board.connections.filter(({ from, to }) => from.cardId !== cardId && to.cardId !== cardId),
  outputs: board.outputs.filter(({ resultCardId }) => resultCardId !== cardId),
  highlights: board.highlights?.filter((highlight) => highlight.cardId !== cardId),
})

afterEach(resetGraphPersistenceForTests)

it.each([
  ['edits the Board', false],
  ['deletes the Result', true],
])('keeps the saved history in order when a follow-up is sent while an agent %s', async (_name, deletesResult) => {
  let snapshot: ProfileSnapshot = structuredClone(createCompleteProfileFixture().snapshot)
  let generation = 0
  const ideaId = snapshot.activeIdeaId
  const bridge = {
    hydrate: async () => ({
      ok: true,
      value: {
        intentActorId: 'actor-owner',
        snapshot,
        acknowledgement: { epoch: `epoch-${snapshot.revision}`, revision: snapshot.revision },
      },
    }),
    ackHydration: async (epoch: string, revision: number) => ({ ok: true, value: { acknowledged: true, epoch, revision } }),
    commitGuiProjection: async (projection: Parameters<InstalledProfileBridge['commitGuiProjection']>[0]) => {
      generation += 1
      snapshot = {
        ...snapshot,
        revision: snapshot.revision + 1,
        boards: { ...snapshot.boards, ...projection.boardReplacements },
      }
      return { ok: true, value: { generation, revision: snapshot.revision, durable: true, dirty: false } }
    },
    flush: async () => ({ ok: true, value: { generation, revision: snapshot.revision } }),
  } as unknown as InstalledProfileBridge
  const persistence = createProfileRendererPersistence(bridge)
  const savedHistory = () => snapshot.boards[ideaId]!.intentLog ?? []
  resetGraphPersistenceForTests()
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()

  await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
  const { resultCardId, versions } = store().outputs[0]!
  const sent = store().beginFollowUpTurn(
    versions[0]!.id,
    message('question', 'user'),
    message('answer', 'assistant'),
  ).then(() => 'sent', () => 'refused')
  await vi.waitFor(() => expect(store().saveState).toBe('saving'))
  const board = snapshot.boards[ideaId]!
  const history = savedHistory()
  const agentEvent: IntentLogEvent = { ...history[0]!, id: 'agent-event', at: new Date(Date.now() + 60_000).toISOString(), seq: 50 }
  snapshot = {
    ...snapshot,
    revision: snapshot.revision + 1,
    boards: {
      ...snapshot.boards,
      [ideaId]: {
        ...board,
        ...(deletesResult ? withoutCard(board, resultCardId) : {}),
        intentLog: [...history, agentEvent],
      },
    },
  }
  persistence.captureAuthoritativeMutationProgress(captureCurrentProfileRendererCommitState())
  expect(persistence.applyAuthoritativeSnapshot(snapshot).status).toBe('applied')
  await persistence.finishAuthoritativeMutation()
  expect(await sent).toBe(deletesResult ? 'refused' : 'sent')
  await persistence.flush()

  const added = savedHistory().slice(history.length)
  expect(added.map((event) => (event.type === 'followup.message.added' ? event.data.message.id : event.id))).toEqual([
    'agent-event', 'question', 'answer',
  ])
  expect(added.map(({ seq }) => seq)).toEqual([50, 51, 52])
  expect(added.map(({ at }) => at)).toEqual(Array(3).fill(agentEvent.at))
  expect(store().outputs[0]?.versions[0]!.followUpThread?.messages.slice(-2).map(({ id }) => id))
    .toEqual(deletesResult ? undefined : ['question', 'answer'])
})
