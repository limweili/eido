// @vitest-environment jsdom
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCard } from '../../brain/runEngine'
import { useGraph } from '../../graph/store'
import type { Card } from '../../graph/types'
import { OverlayProvider } from '../../ui/overlays'
import { AskAiCard } from './AskAiCard'
import { ResultCard } from './ResultCard'

Element.prototype.scrollTo = () => undefined

const store = () => useGraph.getState()
const props = (id: string) => ({ id, selected: true, data: {} }) as unknown as NodeProps

function buttons(id: string, View: typeof AskAiCard) {
  const view = render(<ReactFlowProvider><OverlayProvider><View {...props(id)} /></OverlayProvider></ReactFlowProvider>)
  const names = [...view.container.querySelectorAll('button')].map((button) => (
    `${button.getAttribute('aria-label') ?? button.textContent}${button.disabled || button.getAttribute('aria-disabled') === 'true' ? ' (off)' : ''}`
  ))
  view.unmount()
  return names
}

const askButtons = () => buttons('ask', AskAiCard)
const resultButtons = () => buttons(store().cards.find(({ kind }) => kind === 'result')!.id, ResultCard as never)

const ask = (end: 'finished' | 'failed') => runCard('ask', {
  stream: async (_instruction: string, { onChunk }: { onChunk: (chunk: string) => void }) => {
    onChunk('Apple')
    if (end === 'failed') throw new Error('made-up failure')
    return 'Apple'
  },
} as never)

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }))
  const card: Card = { id: 'ask', kind: 'askAi', blocks: [{ id: 'block', text: 'Name three fruits' }], position: { x: 0, y: 0 } }
  useGraph.setState(({ settings }) => ({
    cards: [card], connections: [], outputs: [], runs: [], undoStack: [], redoStack: [], hydrated: false, currentIdeaId: null,
    settings: { ...settings, provider: 'openrouter', apiKey: 'test-key', model: 'made-up/model' },
  }))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('offers Send again after Undo of a finished answer, and the same answer after Redo', async () => {
  const before = askButtons()
  expect(before).toContain('Send')
  await ask('finished')
  const ended = [askButtons(), resultButtons()]

  act(() => store().undo())
  expect(askButtons()).toEqual(before)
  expect(store().cards.map(({ id }) => id)).toEqual(['ask'])

  act(() => store().redo())
  expect([askButtons(), resultButtons()]).toEqual(ended)
})

it('offers Send and never Stop when Undo brings back the text of a failed answer', async () => {
  await ask('failed')

  act(() => store().undo())

  expect(store().outputs[0]!.versions[0]!.text).toBe('Apple')
  expect(askButtons()).toContain('Send')
  expect(askButtons()).not.toContain('Stop')
  expect(resultButtons()).not.toContain('Cancel')
  expect(resultButtons()).toContain('Make variations')
})
