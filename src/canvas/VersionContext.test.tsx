// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gatherConnectedThought } from '../brain/compiler'
import type { OutputVersion, RunRecord } from '../graph/types'
import { useGraph } from '../graph/store'
import * as clipboard from '../shared/clipboardText'
import { words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { VersionContext } from './VersionContext'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

function renderSnapshot(
  text: string,
  sources?: OutputVersion['sourceContext'],
  extra: { contextBudget?: RunRecord['contextBudget']; onNavigate?: () => void; onClose?: () => void } = {},
) {
  const version: OutputVersion = {
    id: 'snapshot', number: 1, text: '', createdAt: '2026-07-14T00:00:00.000Z',
    fromRunId: 'snapshot-run', sourceContext: sources,
  }
  const run: RunRecord = {
    id: 'snapshot-run',
    startedAt: version.createdAt,
    askAiCardId: 'ask',
    model: 'provider/test-model',
    usedCardIds: [],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: text,
    producedVersionId: version.id,
    status: 'done',
    contextBudget: extra.contextBudget,
  }
  useGraph.setState({ runs: [run] })
  const root = document.createElement('div')
  root.id = 'root'
  document.body.append(root)
  render(
    <OverlayProvider>
      <VersionContext version={version} onClose={extra.onClose ?? vi.fn()} onNavigate={extra.onNavigate} />
    </OverlayProvider>,
    { container: root },
  )
  return version
}

function compileNotes(texts: string[], reason?: string) {
  return gatherConnectedThought({
    ...useGraph.getState().snapshot(),
    cards: [
      { id: 'ask', kind: 'askAi', blocks: [{ id: 'task', text: 'Review' }], position: { x: 0, y: 0 } },
      ...texts.map((text, i) => ({
        id: `note-${i}`, kind: 'note' as const, blocks: [{ id: `body-${i}`, text }], position: { x: 0, y: 0 },
      })),
    ],
    connections: texts.map((_, i) => ({
      id: `input-${i}`, from: { cardId: `note-${i}` }, to: { cardId: 'ask' }, role: 'feeds',
      strength: 'strong', polarity: reason ? 'pushesAgainst' : 'helps', reason,
    })),
  }, 'ask')
}

function frozenInstruction() {
  const region = screen.getByRole('region', { name: words.versionContextSent })
  const pre = region.querySelector('pre')
  expect(pre).toBeVisible()
  return pre?.textContent
}

describe('Ask snapshots', () => {
  it('preserves a compiled Note heading and unindented list without inventing sources', () => {
    const { text } = compileNotes(['# Launch checklist\n- Ship beta\n- Collect feedback'])
    renderSnapshot(text)
    expect(frozenInstruction()).toBe(text)
    expect(document.querySelector('.e-context-row')).toBeNull()
  })

  it('preserves every line of a compiled Avoid reason without inventing sources', () => {
    const { text } = compileNotes(['Launch at the mall'], 'Too costly\n- High rent\nNo foot traffic')
    renderSnapshot(text)
    expect(frozenInstruction()).toBe(text)
    expect(text).toContain('Reason this path died: Too costly\n- High rent\nNo foot traffic')
    expect(document.querySelector('.e-context-row')).toBeNull()
  })

  it('keeps an Avoid-like heading inside a positive Note verbatim', () => {
    const note = '## ALREADY EXPLORED\nAdopt Option A'
    const compiled = compileNotes([note])
    expect(compiled.preview.context.map((entry) => entry.relation)).toEqual(['direct'])
    renderSnapshot(compiled.text)
    expect(screen.queryByRole('region', { name: words.peekAvoid })).toBeNull()
    expect(screen.queryByText('Steer away from these')).toBeNull()
    expect(frozenInstruction()).toContain(note)
    expect(frozenInstruction()).toBe(compiled.text)
  })

  it('keeps all fields of a Note following a two-column table', () => {
    const { text } = compileNotes(['| A | B |\n| --- | --- |\n| 1 | 2 |', 'Budget | Revenue | Profit'])
    renderSnapshot(text)
    expect(frozenInstruction()).toContain('Budget | Revenue | Profit')
    expect(frozenInstruction()).toBe(text)
  })

  it('shows the empty message for whitespace alone', () => {
    renderSnapshot(' \n ')
    expect(screen.getByText(words.peekNoText)).toBeVisible()
    expect(screen.queryByRole('button', { name: words.copy })).toBeNull()
  })

  it('summarizes the model and date without metadata disclosures', () => {
    const version = renderSnapshot('Legacy **evidence**')
    expect(screen.getByText(words.versionSnapshotChip)).toHaveClass('e-chip--scope')
    const summary = document.querySelector('.context-surface__summary')
    expect(summary).toHaveTextContent('Test Model')
    expect(summary).toHaveTextContent(new Date(version.createdAt).toLocaleString())
    expect(document.querySelector('details')).toBeNull()
    expect(frozenInstruction()).toBe('Legacy **evidence**')
  })

  it('links changed cards, labels deleted sources and starts closing on focus', () => {
    const focus = vi.spyOn(useGraph.getState(), 'requestCardFocus').mockImplementation(() => {})
    useGraph.setState({
      cards: [{
        id: 'source', kind: 'note', title: 'Market notes', position: { x: 0, y: 0 },
        blocks: [{ id: 'content', text: 'Updated' }],
      }],
    })
    renderSnapshot('## TASK\nReview', {
      version: 1,
      sources: [
        { cardId: 'source', kind: 'note', label: 'Market notes', hash: 'previous' },
        { cardId: 'gone', kind: 'note', label: 'Old draft', hash: 'previous' },
      ],
    })
    expect(screen.getByText('Changed since v1')).toBeVisible()
    expect(screen.getByText('Old draft (Deleted)')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Market notes' }))
    expect(focus).toHaveBeenCalledWith('source')
    expect(document.querySelector('.e-overlay-backdrop')).toHaveAttribute('data-state', 'exiting')
  })

  it('shows the frozen instruction and copies the original text unchanged', async () => {
    const copy = vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    const instruction = [
      '## TASK\nFind **evidence**.',
      '## MODS\nKeep it **brief**.',
      '## BUILD ON\nUse these facts.\n- Notes: First **fact**\n  - Nested fact',
      '## INFLUENCES\n- Earlier study',
      '## ALREADY EXPLORED\n- Launch: Initial plan\n  Reason this path died: Too costly',
    ].join('\n\n')
    renderSnapshot(instruction)
    expect(screen.getByRole('heading', { name: words.versionContextSent })).toBeVisible()
    expect(frozenInstruction()).toBe(instruction)
    fireEvent.click(screen.getByText(words.copy))
    expect(await screen.findByText(words.copied)).toBeVisible()
    expect(copy).toHaveBeenCalledWith(instruction)
  })

  it('preserves Markdown syntax in frozen Ask instructions', () => {
    const text = '### Sent context\n\n- First fact\n  - Nested fact'
    renderSnapshot(text)
    expect(screen.getByRole('dialog', { name: `${words.versionContextTitle} · v1` })).toBeVisible()
    expect(frozenInstruction()).toBe(text)
    expect(screen.queryByRole('listitem')).toBeNull()
  })
})

describe('Version Context shell and navigation', () => {
  const sources: OutputVersion['sourceContext'] = {
    version: 1,
    sources: [
      { cardId: 'source', kind: 'note', label: 'Market notes', hash: 'previous' },
      { cardId: 'gone', kind: 'note', label: 'Old draft', hash: 'previous' },
    ],
  }

  function seedSource() {
    useGraph.setState({
      activeTool: 'pan',
      cards: [{
        id: 'source', kind: 'note', title: 'Market notes', position: { x: 0, y: 0 },
        blocks: [{ id: 'content', text: 'Updated' }],
      }],
    })
  }

  it('relies on the shell for its single Close control', () => {
    renderSnapshot('## TASK\nReview')
    const dialog = screen.getByRole('dialog', { name: `${words.versionContextTitle} · v1` })
    expect(within(dialog).getAllByRole('button', { name: words.close })).toHaveLength(1)
    expect(dialog.querySelector('.e-modal-shell__footer')).toBeNull()
  })

  it('names a recorded mixed budget with the canonical Compacted and Omitted chips', () => {
    renderSnapshot('## TASK\nReview', undefined, {
      contextBudget: {
        budgetTokens: 100,
        estimatedTokens: 300,
        finalTokens: 90,
        compactedCardIds: ['a'],
        droppedCardIds: ['b'],
        mode: 'when-needed',
      },
    })
    expect(document.querySelector('.context-surface__summary')).toHaveTextContent('1 compacted, 1 omitted to fit')
    const banner = document.querySelector<HTMLElement>('.context-surface__budget-banner')!
    expect(within(banner).getByText('Compacted')).toHaveClass('e-chip--attention')
    expect(within(banner).getByText('Omitted')).toHaveClass('e-chip--avoid')
  })

  it('switches to Select before focusing a changed source and tells a nested owner', () => {
    const order: string[] = []
    const state = useGraph.getState()
    const setActiveTool = vi.fn((tool: Parameters<typeof state.setActiveTool>[0]) => {
      order.push(`tool:${tool}`)
      state.setActiveTool(tool)
    })
    const requestCardFocus = vi.fn((cardId: string) => {
      order.push(`focus:${cardId}`)
    })
    seedSource()
    useGraph.setState({ setActiveTool, requestCardFocus })
    const onNavigate = vi.fn()
    renderSnapshot('## TASK\nReview', sources, { onNavigate })
    fireEvent.click(screen.getByRole('button', { name: 'Market notes' }))
    expect(order).toEqual(['tool:select', 'focus:source'])
    expect(onNavigate).toHaveBeenCalledOnce()
    expect(document.querySelector('.e-overlay-backdrop')).toHaveAttribute('data-state', 'exiting')
    useGraph.setState({ setActiveTool: state.setActiveTool, requestCardFocus: state.requestCardFocus })
  })

  it('keeps deleted sources as plain text and never tells the owner on Escape', () => {
    seedSource()
    const onNavigate = vi.fn()
    renderSnapshot('## TASK\nReview', sources, { onNavigate })
    const deleted = screen.getByText('Old draft (Deleted)')
    expect(deleted.closest('button')).toBeNull()
    expect(screen.queryByRole('button', { name: /Old draft/ })).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.querySelector('.e-overlay-backdrop')).toHaveAttribute('data-state', 'exiting')
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('copies historical instruction bytes without translating old vocabulary', async () => {
    const copy = vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    const instruction = [
      '## TASK\nKeep the Direct line.',
      '## BUILD ON\n- Digest: Shortened notes \u00b7 HELPS \u00b7 DIRECT',
      '### Authored heading\n  - nested  ',
    ].join('\n\n')
    renderSnapshot(instruction)
    expect(frozenInstruction()).toBe(instruction)
    fireEvent.click(screen.getByText(words.copy))
    expect(await screen.findByText(words.copied)).toBeVisible()
    expect(copy).toHaveBeenCalledExactlyOnceWith(instruction)
  })
})

describe('Conversation Context provenance', () => {
  it('attributes participant-scoped Mod lines to the participant they shaped', () => {
    const run: RunRecord = {
      id: 'run-conversation',
      startedAt: '2026-07-14T00:00:00.000Z',
      askAiCardId: 'conversation',
      model: 'default/model',
      usedCardIds: ['conversation', 'pro', 'con', 'pro-mod'],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
      compiledInstruction: '',
      producedVersionId: 'version',
      status: 'done',
      kind: 'conversation',
      conversation: {
        settings: { topic: '', style: 'debate', turnsPerParticipant: 1 },
        participants: [
          {
            cardId: 'pro',
            name: 'Pro',
            model: 'default/model',
            role: '### Shipping advocate\n\n- Argue for shipping.',
            participantMods: [
              {
                cardId: 'pro-mod',
                label: 'Pro challenger',
                instructions: ['Challenge confident assumptions.'],
              },
            ],
          },
          {
            cardId: 'con',
            name: 'Con',
            model: 'default/model',
            role: 'Argue against shipping.',
            participantMods: [],
          },
        ],
        sharedContext: [{
          cardId: 'shared-note',
          label: 'Shared evidence',
          text: '### Shared evidence\n\n- One shared fact',
        }],
        topLevelMods: [{
          cardId: 'top-mod',
          label: 'Top guidance',
          instructions: ['**Keep every claim grounded.**'],
        }],
        turns: [{
          speakerName: 'Pro',
          participantCardId: 'pro',
          currentTurn: 1,
          totalTurns: 2,
          instruction: '### Turn instruction\n\n1. Make the opening case.',
        }],
      },
    }
    const version: OutputVersion = {
      id: 'version',
      number: 1,
      text: '',
      createdAt: '2026-07-14T00:00:00.000Z',
      fromRunId: run.id,
    }
    useGraph.setState({ runs: [run] })

    const appRoot = document.createElement('div')
    appRoot.id = 'root'
    document.body.append(appRoot)
    render(
      <OverlayProvider>
        <VersionContext version={version} onClose={() => undefined} />
      </OverlayProvider>,
      { container: appRoot },
    )

    const dialog = screen.getByRole('dialog', { name: `${words.ctxConversationTitle} · v1` })
    const settings = within(dialog).getByRole('region', { name: words.ctxSettings })
    expect(within(settings).getByText(words.peekEmptyValue)).toBeVisible()
    expect(within(settings).getByText(`${words.ctxTopic}: ${words.peekEmptyValue}`)).toBeVisible()

    const pro = screen.getByText('Pro').closest<HTMLElement>('.e-context-row')!
    const con = screen.getByText('Con').closest<HTMLElement>('.e-context-row')!
    expect(within(pro).getByRole('heading', { level: 3, name: 'Shipping advocate' })).toBeVisible()
    expect(within(pro).getByText('Argue for shipping.').closest('li')).toBeVisible()
    expect(within(pro).queryByText(/### Shipping advocate/)).toBeNull()
    expect(within(pro).getByText('Guidance for this participant')).toBeTruthy()
    expect(within(pro).getByText('Pro challenger')).toBeTruthy()
    expect(within(pro).getByText('Challenge confident assumptions.')).toBeTruthy()
    expect(within(con).queryByText('Challenge confident assumptions.')).toBeNull()
    expect(screen.getByText('Guidance for everyone').closest('.context-surface__section')).not.toHaveTextContent(
      'Challenge confident assumptions.',
    )
    expect(screen.getByRole('heading', { level: 3, name: 'Shared evidence' })).toBeVisible()
    expect(screen.getByText('Keep every claim grounded.').tagName).toBe('STRONG')
    expect(screen.getByRole('heading', { level: 3, name: 'Turn instruction' })).toBeInTheDocument()
  })
})
