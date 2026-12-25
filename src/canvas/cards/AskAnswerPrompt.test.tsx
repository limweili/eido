// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { ReactFlowProvider } from '@xyflow/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ASK_V3_META_KEY } from '../../brain/askMode'
import { useGraph } from '../../graph/store'
import type { Card } from '../../graph/types'
import { words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { AskAiCard } from './AskAiCard'

const LONG_PROMPT =
  'Compare our Friday desktop launch readiness against mobile Safari risk across checkout retries, partner newsletter demand, and on-call weekend rollback triggers in full detail.'

function seedAskCard(card: Card) {
  useGraph.setState((state) => ({
    currentIdeaId: null,
    cards: [card],
    connections: [],
    outputs: [],
    runs: [],
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    settings: {
      ...state.settings,
      provider: 'openrouter',
      apiKey: 'test-key',
      model: 'openai/gpt-5',
      models: ['openai/gpt-5'],
    },
  }))
}

function renderAsk(cardId: string) {
  const appRoot = document.createElement('div')
  appRoot.id = 'root'
  document.body.append(appRoot)
  return render(
    <OverlayProvider>
      <ReactFlowProvider>
        <AskAiCard
          id={cardId}
          type="askAi"
          data={{ cardId }}
          selected={false}
          dragging={false}
          draggable
          selectable
          deletable
          zIndex={1}
          isConnectable
          positionAbsoluteX={0}
          positionAbsoluteY={0}
        />
      </ReactFlowProvider>
    </OverlayProvider>,
    { container: appRoot },
  )
}

beforeEach(() => {
  cleanup()
  document.body.replaceChildren()
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

describe('AskAiCard Answer-mode collapsible prompt', () => {
  it('collapses long prompts by default, toggles expand/collapse, and resets collapsed when switching versions', () => {
    seedAskCard({
      id: 'ask-1',
      kind: 'askAi',
      title: 'Launch decision',
      blocks: [{ id: 'b-1', text: '' }],
      position: { x: 0, y: 0 },
      meta: {
        [ASK_V3_META_KEY]: {
          mode: 'answer',
          chosenAnswerVersionId: 'v2',
          answerVersions: [
            {
              id: 'v1',
              number: 1,
              prompt: 'Short prompt',
              text: 'First concise recommendation.',
              model: 'openai/gpt-5',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
            {
              id: 'v2',
              number: 2,
              prompt: LONG_PROMPT,
              text: 'Second detailed recommendation.',
              model: 'openai/gpt-5',
              createdAt: '2026-01-02T00:00:00.000Z',
            },
          ],
        },
      },
    })

    const { container } = renderAsk('ask-1')
    const promptEl = () => container.querySelector<HTMLElement>('.ask-answer-prompt')!
    const textEl = () => container.querySelector<HTMLElement>('.ask-answer-prompt__text')!

    expect(promptEl()).toHaveClass('is-collapsible')
    expect(textEl()).toHaveClass('is-clamped')
    const expandBtn = within(promptEl()).getByRole('button', { name: words.askPromptExpand })
    expect(expandBtn).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(expandBtn)
    expect(textEl()).not.toHaveClass('is-clamped')
    const collapseBtn = within(promptEl()).getByRole('button', { name: words.askPromptCollapse })
    expect(collapseBtn).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(screen.getByRole('button', { name: 'v1' }))
    expect(promptEl()).not.toHaveClass('is-collapsible')
    expect(within(promptEl()).queryByRole('button')).toBeNull()
    expect(textEl()).toHaveTextContent('Short prompt')

    fireEvent.click(screen.getByRole('button', { name: 'v2' }))
    expect(textEl()).toHaveClass('is-clamped')
    expect(within(promptEl()).getByRole('button', { name: words.askPromptExpand })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })
})
