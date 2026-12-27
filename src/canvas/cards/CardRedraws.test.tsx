// @vitest-environment jsdom

import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, render } from '@testing-library/react'
import { Profiler, type ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useGraph } from '../../graph/store'
import type { Card } from '../../graph/types'
import { OverlayProvider } from '../../ui/overlays'
import { AskAiCard } from './AskAiCard'
import { GroupCard } from './GroupCard'
import { NoteCard } from './NoteCard'
import { TitleCard } from './TitleCard'

function card(id: string, kind: Card['kind'], extra: Partial<Card> = {}): Card {
  return {
    id,
    kind,
    title: id,
    blocks: [{ id: `${id}-block`, text: `Text of ${id}` }],
    position: { x: 0, y: 0 },
    size: { width: 260, height: 160 },
    ...extra,
  }
}

const CARDS = [
  card('note-a', 'note', { headerColor: '#3568c6', headerFill: 'full' }),
  card('note-b', 'note'),
  card('title-a', 'title'),
  card('ask-a', 'askAi'),
  card('group-a', 'group', { position: { x: 4_000, y: 4_000 }, size: { width: 600, height: 400 } }),
  card('note-far', 'note', { position: { x: 9_000, y: 9_000 } }),
]

const COMPONENTS: Partial<Record<Card['kind'], ComponentType<NodeProps>>> = {
  note: NoteCard,
  title: TitleCard,
  askAi: AskAiCard,
  group: GroupCard,
}

const MOUNTED = CARDS.filter(({ id }) => id !== 'note-far')
const redraws = new Map<string, number>()
const data = { selectedCardCount: 0 }

function mountCards() {
  render(
    <OverlayProvider>
      <ReactFlowProvider>
        {MOUNTED.map(({ id, kind }) => {
          const Component = COMPONENTS[kind]!
          return (
            <Profiler key={id} id={id} onRender={(name) => redraws.set(name, (redraws.get(name) ?? 0) + 1)}>
              <Component {...({ id, selected: false, data } as unknown as NodeProps)} />
            </Profiler>
          )
        })}
      </ReactFlowProvider>
    </OverlayProvider>,
  )
}

function redrawsDuring(step: () => void): Record<string, number> {
  redraws.clear()
  act(step)
  return Object.fromEntries(redraws)
}

const graph = () => useGraph.getState()

describe('Card redraws', () => {
  beforeEach(() => {
    useGraph.setState({
      cards: structuredClone(CARDS),
      connections: [],
      outputs: [],
      runs: [],
      compactionSummaries: [],
      intentLog: [],
      highlights: [],
      highlightTags: [],
      lastBoardChange: null,
      boardChangeSeq: 0,
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      saveState: 'saved',
      hydrated: false,
      currentIdeaId: null,
      keyPromptOpen: false,
      activeTool: 'select',
    })
    mountCards()
  })

  afterEach(cleanup)

  it('counts the redraw of a Card that does change', () => {
    expect(redrawsDuring(() => graph().setCardText('note-a', 'New text'))).toEqual({ 'note-a': 1 })
  })

  it('draws no unchanged Card when a Card is created, undone and redone', () => {
    expect(redrawsDuring(() => { graph().addCard('note', { x: 7_000, y: 0 }) })).toEqual({})
    expect(redrawsDuring(() => graph().undo())).toEqual({})
    expect(redrawsDuring(() => graph().redo())).toEqual({})
    expect(redrawsDuring(() => graph().undo())).toEqual({})
  })

  it('draws no unchanged Card when a Card is deleted, undone and redone', () => {
    expect(redrawsDuring(() => graph().deleteCard('note-far'))).toEqual({})
    expect(redrawsDuring(() => graph().undo())).toEqual({})
    expect(redrawsDuring(() => graph().redo())).toEqual({})
  })

  it('draws no unchanged Card when a Connection is undone and redone', () => {
    act(() => { graph().addConnection('note-a', 'note-far') })
    expect(redrawsDuring(() => graph().undo())).toEqual({})
    expect(redrawsDuring(() => graph().redo())).toEqual({})
  })

  it('draws only the Card that an undo changes', () => {
    act(() => {
      graph().commit('Edit one Card', (draft) => {
        draft.cards = draft.cards.map((item) => (
          item.id === 'note-b' ? { ...item, title: 'Edited title' } : item
        ))
      }, [])
    })
    expect(Object.keys(redrawsDuring(() => graph().undo()))).toEqual(['note-b'])
  })
})
