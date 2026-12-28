// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentType } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startCliWork } from '../../brain/cliWork'
import { useGraph } from '../../graph/store'
import type { Card, OutputVersion, RunRecord } from '../../graph/types'
import { words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { AskAiCard } from './AskAiCard'
import { ResultCard } from './ResultCard'

const createdAt = '2026-12-20T00:00:00.000Z'
const position = { x: 0, y: 0 }

function show(card: Card, state: Partial<ReturnType<typeof useGraph.getState>>, View: ComponentType<NodeProps>) {
  useGraph.setState({ cards: [card], connections: [], outputs: [], runs: [], selectedCardIds: [], currentIdeaId: null, hydrated: false, ...state })
  render(<OverlayProvider><ReactFlowProvider>
    <View {...{ id: card.id, selected: false, data: { selectedCardCount: 0 } } as unknown as NodeProps} />
  </ReactFlowProvider></OverlayProvider>)
}

function showAsk(answer: object, later: object[] = []) {
  show({
    id: 'ask', kind: 'askAi', position, blocks: [{ id: 'body', text: '' }],
    meta: { askV3: { activeVersionId: 'v1', standaloneParticipants: [], versions: [{ id: 'v1', number: 1, createdAt, messages: [
      { id: 'question', role: 'user', text: 'Plan?', createdAt },
      { id: 'answer', role: 'assistant', text: 'It is', model: 'sonnet', createdAt, ...answer },
      ...later,
    ] }] } },
  }, {}, AskAiCard)
}

function showResult(version: Partial<OutputVersion>) {
  show({ id: 'result', kind: 'result', position, blocks: [{ id: 'body', text: '' }] }, {
    outputs: [{ id: 'output', resultCardId: 'result', chosenVersionId: version.id ?? 'answer', versions: [
      { id: 'answer', number: 1, text: 'It is', createdAt, fromRunId: 'run', ...version },
    ] }],
  }, ResultCard)
}

const followUp: Partial<OutputVersion> = {
  id: 'version',
  followUpThread: { messages: [
    { id: 'question', role: 'user', text: 'Why?', createdAt, status: 'complete' },
    { id: 'answer', role: 'assistant', text: 'It is', createdAt, status: 'stopped' },
  ] },
}

beforeEach(() => { HTMLElement.prototype.scrollTo = vi.fn() })
afterEach(cleanup)

describe('a stopped answer whose tool may still run', () => {
  it.each([
    ['an Ask AI Card', () => showAsk({ provisional: true }), words.followUpStopped],
    ['a Result', () => showResult({ provisional: true, provisionalReason: 'canceled' }), words.provisionalCanceled],
    ['a follow-up', () => showResult(followUp), words.followUpStopped],
  ])('says "stopped" on %s only after the tool has ended', (_place, open, stopped) => {
    const work = startCliWork('answer', 'codex')
    open()
    expect(screen.queryByText(stopped)).toBeNull()
    act(() => work.finish('stopped'))
    expect(screen.getByText(stopped)).toBeInTheDocument()
    act(() => startCliWork('answer', 'codex').finish('still-running'))
    expect(screen.queryByText(stopped)).toBeNull()
    expect(screen.getAllByText(words.errHarnessStillRunning)).toHaveLength(1)
  })

  it('warns in the thread pane when the tool of a finished reply still runs', async () => {
    startCliWork('answer', 'codex').finish('done')
    showAsk({}, [
      { id: 'more', role: 'user', text: 'Why this one?', createdAt, replyTo: { id: 'answer' } },
      { id: 'reply', role: 'assistant', text: 'It is shorter.', model: 'sonnet', createdAt, replyTo: { id: 'more' } },
    ])
    fireEvent.click(screen.getAllByRole('button', { name: /View thread/ })[0]!)
    const pane = within(await screen.findByRole('dialog', { name: 'Thread' }))
    expect(pane.queryByText(words.errHarnessStillRunning)).toBeNull()
    act(() => startCliWork('reply', 'codex').finish('done', true))
    expect(pane.getAllByText(words.errHarnessStillRunning)).toHaveLength(1)
  })

  it('says "stopped" on a version button only after the tool has ended', () => {
    const work = startCliWork('second', 'codex')
    show({ id: 'result', kind: 'result', position, blocks: [{ id: 'body', text: '' }] }, {
      outputs: [{ id: 'output', resultCardId: 'result', chosenVersionId: 'first', versions: [
        { id: 'first', number: 1, text: 'It was', createdAt, fromRunId: 'run' },
        { id: 'second', number: 2, text: 'It is', createdAt, fromRunId: 'run', provisional: true, provisionalReason: 'canceled' },
      ] }],
    }, ResultCard)
    expect(screen.getByRole('button', { name: 'Version 2' })).toBeInTheDocument()
    act(() => work.finish('stopped'))
    expect(screen.getByRole('button', { name: `Version 2: ${words.provisionalCanceled}` })).toBeInTheDocument()
    act(() => startCliWork('second', 'codex').finish('still-running'))
    expect(screen.getByRole('button', { name: `Version 2: ${words.errHarnessStillRunning}` })).toBeInTheDocument()
  })

  it('shows the warning once when the run also failed', () => {
    startCliWork('answer', 'codex').finish('still-running')
    showAsk({ error: words.errHarnessStillRunning })
    expect(screen.getAllByText(words.errHarnessStillRunning)).toHaveLength(1)
  })

  it('names the running tool as the reason when a Result has no answer', () => {
    const run: RunRecord = {
      id: 'run', startedAt: createdAt, finishedAt: createdAt, askAiCardId: 'ask', model: 'sonnet', usedCardIds: [], usedConnectionIds: [],
      modIds: [], appliedMods: [], compiledInstruction: '', producedVersionId: 'gone', status: 'failed', errorMessage: 'errHarnessStillRunning',
    }
    show({ id: 'result', kind: 'result', position, blocks: [{ id: 'body', text: '' }] }, {
      cards: [
        { id: 'ask', kind: 'askAi', position, blocks: [{ id: 'request', text: 'Plan?' }] },
        { id: 'result', kind: 'result', position, blocks: [{ id: 'body', text: '' }] },
      ],
      connections: [{ id: 'link', from: { cardId: 'ask' }, to: { cardId: 'result' }, strength: 'strong', polarity: 'helps', role: 'feeds' }],
      outputs: [{ id: 'output', resultCardId: 'result', versions: [] }],
      runs: [run],
    }, ResultCard)
    expect(screen.getByText(words.errHarnessStillRunning)).toBeInTheDocument()
  })
})
