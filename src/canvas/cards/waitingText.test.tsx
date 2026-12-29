// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useGraph } from '../../graph/store'
import type { Card } from '../../graph/types'
import { words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { ConversationCard } from './ConversationCard'
import { GroupCard } from './GroupCard'
import { NoteCard } from './NoteCard'
import { TitleCard } from './TitleCard'

const START = useGraph.getState()

const card = (id: string, kind: Card['kind']): Card => ({
  id, kind, title: 'Saved title', blocks: [{ id: `${id}-body`, text: 'Saved text' }], position: { x: 0, y: 0 },
})

function show(Shown: ComponentType<NodeProps>, id: string) {
  const overlayRoot = document.createElement('div')
  overlayRoot.id = 'eido-overlay-root'
  document.body.append(overlayRoot)
  render(
    <OverlayProvider>
      <ReactFlowProvider>
        <Shown {...({ id, selected: true, data: { selectedCardCount: 1 } } as unknown as NodeProps)} />
      </ReactFlowProvider>
    </OverlayProvider>,
  )
}

beforeEach(() => {
  const waiting = { title: 'Waiting title', blocks: [{ id: 'waiting', text: 'Waiting text' }] }
  useGraph.setState({
    cards: [card('note', 'note'), card('title', 'title'), card('conversation', 'conversation'), card('group', 'group')],
    waitingText: { note: waiting, title: waiting, conversation: waiting, group: waiting },
  })
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  useGraph.setState(START, true)
})

it.each([
  ['Note', NoteCard, 'note'],
  ['Conversation', ConversationCard, 'conversation'],
])('shows the text and the title that wait to be saved on a %s', (_name, Shown, id) => {
  show(Shown, id)

  expect(screen.getByText('Waiting text')).toBeInTheDocument()
  expect(screen.getByText('Waiting title')).toBeInTheDocument()
  expect(screen.queryByText(/^Saved/)).toBeNull()
})

it('shows the text that waits to be saved on a Title', () => {
  show(TitleCard, 'title')

  expect(screen.getByDisplayValue('Waiting text')).toBeInTheDocument()
})

it('shows the name that waits to be saved on a Group and in its window', async () => {
  show(GroupCard, 'group')
  expect(screen.getByText('Waiting title')).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: words.groupDetails }))

  expect(await screen.findByRole('textbox', { name: words.groupName })).toHaveValue('Waiting title')
})
