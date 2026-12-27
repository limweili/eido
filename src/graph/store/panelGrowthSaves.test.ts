// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InstalledProfileBridge } from '../../../electron/profileBridgeContract'
import { createCompleteProfileFixture } from '../../persistence/fixtures/profileLogicalProjectionFixture'
import type { ProfileSnapshot } from '../../persistence/profileServiceContract'
import { ATTACHMENT_PANEL_HEIGHT_MIN } from '../attachmentPanelGrowth'
import { createProfileRendererPersistence } from '../profileRendererPersistence'
import {
  configureGraphPersistence,
  PACKAGED_PROFILE_CAPTURE_QUIET_MS,
  profileRendererCheckpointPersistence,
  resetGraphPersistenceForTests,
  useGraph,
} from '../store'
import type { Card, SavedBoard } from '../types'

const at = '2026-07-20T00:00:00.000Z'
const first = { id: 'idea-first', name: 'First', createdAt: at, updatedAt: at, lastOpenedAt: at }
const second = { ...first, id: 'idea-second', name: 'Second' }
const cardIds = Array.from({ length: 200 }, (_, index) => `picture-${index}`)
const size = { width: 320, height: 400 }
const grown = { attachmentPanelsGrown: ['images'] }

function picture(id: string): Card {
  return {
    id, kind: 'note', position: { x: 0, y: 0 }, size,
    blocks: [{ id: `${id}-text`, text: 'A picture' }],
    assets: [{
      id: `${id}-image`, kind: 'image', name: 'picture.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AAAA', size: 3, createdAt: at,
    }],
  }
}

function board(cards: Card[]): SavedBoard {
  return { version: 1, cards, connections: [], outputs: [], runs: [], intentLog: [], updatedAt: at }
}

type Projection = Parameters<InstalledProfileBridge['commitGuiProjection']>[0]
let submitted: Projection[]
let cancelExport: (() => void) | undefined

beforeEach(async () => {
  resetGraphPersistenceForTests()
  submitted = []
  cancelExport = undefined
  const snapshot: ProfileSnapshot = {
    ...createCompleteProfileFixture().snapshot,
    activeIdeaId: first.id,
    ideas: [first, second],
    boards: { [first.id]: board(cardIds.map(picture)), [second.id]: board([]) },
    modTemplates: [],
    modInstances: [],
  }
  let generation = 0
  const receipt = () => ({ generation, revision: snapshot.revision + generation })
  const bridge = {
    hydrate: async () => ({
      ok: true,
      value: {
        intentActorId: 'actor-owner', snapshot,
        acknowledgement: { epoch: 'epoch', revision: snapshot.revision },
      },
    }),
    ackHydration: async (epoch: string, revision: number) => ({
      ok: true, value: { acknowledged: true, epoch, revision },
    }),
    commitGuiProjection: async (projection: Projection) => {
      submitted.push(projection)
      generation += 1
      return { ok: true, value: { ...receipt(), durable: true, dirty: false } }
    },
    flush: async () => ({ ok: true, value: receipt() }),
    exportIdeaClosure: () => new Promise((resolve) => {
      cancelExport = () => resolve({ ok: true, value: { cancelled: true } })
    }),
  } as unknown as InstalledProfileBridge
  configureGraphPersistence({
    kind: 'packaged-profile',
    persistence: createProfileRendererPersistence(bridge),
  })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await useGraph.getState().hydrate()
  vi.useFakeTimers()
})

afterEach(() => {
  resetGraphPersistenceForTests()
  vi.useRealTimers()
})

const showPanels = () => {
  for (const id of cardIds) {
    useGraph.getState().growCardForAttachmentPanels(id, ['images'], 'already-there')
  }
}

const savedMeta = (projection: Projection | undefined) => {
  const replaced = projection?.boardReplacements[first.id]?.cards
  const changed = projection?.boardDeltas?.[first.id]?.upsertedCards
  return (replaced ?? changed ?? []).map((card) => card.meta)
}

const allSaved = () => vi.waitFor(() => expect(useGraph.getState().saveState).toBe('saved'))

describe('the image panels of a Board that opens', () => {
  it('are saved together in one ordinary save that starts at once', async () => {
    showPanels()
    await Promise.resolve()

    expect(submitted).toHaveLength(1)
    expect(savedMeta(submitted[0])).toEqual(cardIds.map(() => grown))
    expect(vi.getTimerCount()).toBe(0)

    await allSaved()
    showPanels()
    await vi.advanceTimersByTimeAsync(PACKAGED_PROFILE_CAPTURE_QUIET_MS * 2)
    expect(submitted).toHaveLength(1)
  })

  it('never hold back typed text that waits for its save', async () => {
    useGraph.getState().setCardText(cardIds[0]!, 'Typed just now')
    await vi.advanceTimersByTimeAsync(PACKAGED_PROFILE_CAPTURE_QUIET_MS - 50)
    expect(submitted).toHaveLength(0)

    showPanels()
    await Promise.resolve()

    expect(submitted).toHaveLength(1)
    expect(JSON.stringify(submitted[0])).toContain('Typed just now')
  })

  it('never make a cancelled export look like a failed save', async () => {
    const exported = useGraph.getState().exportIdea(first.id)
    await vi.waitFor(() => expect(cancelExport).toBeDefined())
    showPanels()
    await Promise.resolve()
    cancelExport!()
    await exported

    expect(useGraph.getState().saveState).not.toBe('failed')
    await allSaved()
  })

  it('are saved when Eido quits right after they show', async () => {
    showPanels()
    await Promise.resolve()
    await profileRendererCheckpointPersistence().flush()

    expect(savedMeta(submitted[submitted.length - 1])).toEqual(cardIds.map(() => grown))
  })

  it('are saved when another Board opens right after they show', async () => {
    showPanels()
    await Promise.resolve()
    await useGraph.getState().loadIdea(second.id)

    expect(useGraph.getState().currentIdeaId).toBe(second.id)
    expect(savedMeta(submitted[0])).toEqual(cardIds.map(() => grown))
  })

  it('mark no Card of a Board that took their place in the same moment', async () => {
    showPanels()
    const sameIds = cardIds.map(picture)
    useGraph.setState({ currentIdeaId: second.id, cards: sameIds })
    await Promise.resolve()

    expect(useGraph.getState().cards).toBe(sameIds)
    expect(submitted).toHaveLength(0)
  })

  it('stay marked when an edit made in the same moment is undone', async () => {
    useGraph.getState().moveCard(cardIds[0]!, { x: 500, y: 0 })
    showPanels()
    useGraph.getState().undo()
    await Promise.resolve()

    const card = useGraph.getState().cards.find(({ id }) => id === cardIds[0])
    expect(card).toMatchObject({ position: { x: 0, y: 0 }, meta: grown })
    expect(useGraph.getState().undoStack).toHaveLength(0)
  })

  it('count before a preview that arrives in the same moment, so the Card grows for the preview only', () => {
    useGraph.getState().growCardForAttachmentPanels(cardIds[0]!, ['images'], 'already-there')
    useGraph.getState().growCardForAttachmentPanels(cardIds[0]!, ['images', 'previews'], 'arrived')

    expect(submitted).toHaveLength(1)
    expect(useGraph.getState().cards[0]!.size)
      .toEqual({ width: size.width, height: size.height + ATTACHMENT_PANEL_HEIGHT_MIN })
  })

  it('save at once when an image arrives and the Card grows', () => {
    useGraph.getState().growCardForAttachmentPanels(cardIds[0]!, ['images'], 'arrived')

    expect(submitted).toHaveLength(1)
    expect(useGraph.getState().cards[0]!.size)
      .toEqual({ width: size.width, height: size.height + ATTACHMENT_PANEL_HEIGHT_MIN })
  })
})
