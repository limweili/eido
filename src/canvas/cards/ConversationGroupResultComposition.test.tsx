// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as conversationRunner from '../../brain/conversationRunner'
import * as runEngine from '../../brain/runEngine'
import { planAiExecution } from '../../brain/executionPlan'
import { useGraph } from '../../graph/store'
import type { Card, Connection, Output, OutputVersion, RunKind, RunRecord } from '../../graph/types'
import { partialVersionKept, words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { ConversationResultCard } from './ConversationResultCard'
import { GroupCard } from './GroupCard'

const member: Card = {
  id: 'source', kind: 'note', title: 'Source note',
  blocks: [{ id: 'source-body', text: 'Changed source' }],
  position: { x: -300, y: 0 }, groupId: 'group',
}
const conversation: Card = {
  id: 'conversation', kind: 'conversation',
  blocks: [{ id: 'conversation-body', text: 'Should we ship?' }],
  position: { x: 0, y: 0 }, conversationStyle: 'critique', conversationTurns: 3,
}
const conversationResult: Card = {
  id: 'conversation-result', kind: 'result',
  blocks: [{ id: 'conversation-result-body', text: '' }], position: { x: 200, y: 100 },
}
const group: Card = {
  id: 'group', kind: 'group', title: 'Launch group',
  blocks: [{ id: 'group-body', text: '' }], position: { x: 500, y: 100 },
  compressionPrompt: 'Keep only the decision.', model: 'openai/fable-5',
}
const conversationConnection: Connection = {
  id: 'conversation-result-connection',
  from: { cardId: conversation.id }, to: { cardId: conversationResult.id },
  strength: 'strong', polarity: 'helps', role: 'feeds',
}

function chosenVersion(
  id: string,
  fromRunId: string,
  text: string,
  transcript?: OutputVersion['transcript'],
): OutputVersion {
  return {
    id, number: 2, text, fromRunId, transcript,
    createdAt: '2026-07-18T00:00:01.000Z',
    accepted: true, provisional: true, provisionalReason: 'canceled',
    sourceContext: {
      version: 1,
      sources: [{ cardId: member.id, kind: member.kind, label: 'Original source', hash: 'old-hash' }],
    },
  }
}

const conversationVersion = chosenVersion('conversation-v2', 'conversation-run', 'Fallback', [
  { id: 'critic', speakerKind: 'participant', speakerName: 'Critic', text: 'First concern' },
  { id: 'question', speakerKind: 'user', speakerName: 'You', text: 'What next?' },
])
const groupVersion = chosenVersion('group-v2', 'group-run', 'Compacted decision')

function output(id: string, resultCardId: string, chosen: OutputVersion): Output {
  return {
    id, resultCardId, chosenVersionId: chosen.id,
    versions: [
      {
        id: `${id}-v1`, number: 1, text: 'Earlier version',
        createdAt: '2026-07-17T00:00:00.000Z', fromRunId: `${chosen.fromRunId}-1`,
      },
      chosen,
    ],
  }
}

function doneRun(id: string, cardId: string, producedVersionId: string, kind: RunKind): RunRecord {
  return {
    id, askAiCardId: cardId, producedVersionId, kind,
    startedAt: '2026-07-18T00:00:00.000Z', finishedAt: '2026-07-18T00:00:01.000Z',
    model: 'openai/fable-5', usedCardIds: [member.id], usedConnectionIds: [],
    modIds: [], appliedMods: [], compiledInstruction: 'Frozen instruction', status: 'done',
  }
}

const conversationOutput = output('conversation-output', conversationResult.id, conversationVersion)
const groupOutput = output('group-output', group.id, groupVersion)
const conversationRun = doneRun('conversation-run', conversation.id, conversationVersion.id, 'conversation')
const groupRun = doneRun('group-run', group.id, groupVersion.id, 'groupDigest')

function props(id: string): NodeProps {
  return { id, selected: true, data: { selectedCardCount: 1 } } as unknown as NodeProps
}

function renderCard(children: ReactNode) {
  if (!document.getElementById('eido-overlay-root')) {
    const overlayRoot = document.createElement('div')
    overlayRoot.id = 'eido-overlay-root'
    document.body.append(overlayRoot)
  }
  return render(
    <OverlayProvider>
      <ReactFlowProvider>{children}</ReactFlowProvider>
    </OverlayProvider>,
  )
}

function reset(cards: Card[], connections: Connection[], outputs: Output[], runs: RunRecord[]) {
  useGraph.setState({
    cards, connections, outputs, runs,
    intentLog: [], undoStack: [], redoStack: [],
    selection: null, selectedCardIds: [], activeTool: 'select', hydrated: false,
  })
}

describe('Conversation Result and Group shared result chrome', () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = () => undefined
    reset(
      [member, conversation, conversationResult],
      [conversationConnection],
      [conversationOutput],
      [conversationRun],
    )
  })
  afterEach(() => {
    cleanup()
    document.getElementById('eido-overlay-root')?.remove()
    vi.restoreAllMocks()
  })

  it('composes shared chrome at each consumer while preserving their distinct surface', () => {
    const conversationView = renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    const conversationMeta = conversationView.container.querySelector<HTMLElement>('.card-meta')!
    expect(conversationMeta).toHaveClass('t-micro')
    expect(conversationMeta.querySelector('.model-badge')).toBeNull()
    expect(conversationMeta.querySelector('.source-change-trigger')).toBeInTheDocument()
    expect(conversationView.container.querySelector('.version-switcher .provisional')).toBeInTheDocument()
    expect(conversationView.container.querySelector('.provisional-banner')).toBeNull()
    expect(conversationView.container.querySelector('.e-callout')).toBeNull()

    expect(conversationView.container.querySelector('.bubble-speaker')).toBeNull()
    expect(screen.getByRole('group', { name: 'Critic' })).toHaveTextContent('First concern')
    expect(screen.getByRole('group', { name: words.you })).toHaveTextContent('What next?')

    const composer = conversationView.container.querySelector<HTMLElement>('.interjection')!
    expect(within(composer).getByRole('textbox')).toHaveClass('e-field')
    const continueButton = within(composer).getByRole('button', { name: words.continueRun })
    expect(continueButton).toHaveClass('e-icon-button', 'e-button--primary')
    expect(continueButton.querySelector('.lucide-arrow-up')).toBeInTheDocument()

    const conversationFoot = conversationView.container.querySelector<HTMLElement>('.card-foot')!
    for (const name of [words.copy, words.turnIntoNote, words.makeVariations, words.keepThis, words.showWhatAiUsed]) {
      expect(within(conversationFoot).getByRole('button', { name })).toHaveClass('e-icon-button')
    }
    expect(within(conversationFoot).getByRole('button', { name: words.keepThis })).toHaveAttribute('aria-pressed', 'true')
    expect(conversationFoot.querySelector('.e-state-word')).toBeNull()
    expect(conversationView.container.querySelector('.mini-btn')).toBeNull()
    conversationView.unmount()

    reset([member, group], [], [groupOutput], [groupRun])
    const groupView = renderCard(<GroupCard {...props(group.id)} />)
    const outerHead = groupView.container.querySelector<HTMLElement>('.group-head-meta')!
    const details = within(outerHead).getByRole('button', { name: words.groupDetails })
    expect(details).toHaveClass('e-button', 'e-button--ghost', 'e-button--compact', 'e-icon-button', 'nodrag')
    expect(details.querySelector('.lucide-eye')).toBeInTheDocument()
    fireEvent.click(details)

    const groupDialog = screen.getByRole('dialog', { name: words.groupDetailsTitle })
    expect(groupDialog).toHaveClass('e-modal-shell', 'group-modal')
    expect(groupDialog.querySelector('.e-modal-shell__subtitle')).toBeNull()
    expect(within(groupDialog).getAllByRole('button', { name: words.close })).toHaveLength(1)
    expect(within(groupDialog).getByRole('textbox', { name: words.groupName }))
      .toHaveClass('e-field', 'group-modal-name')
    expect(within(groupDialog).getByRole('textbox', { name: 'Compaction prompt' }))
      .toHaveClass('e-field', 'e-textarea', 'group-compaction-input')
    expect(within(groupDialog).getByRole('heading', { name: 'Compaction' })).toHaveClass('t-title')
    expect(within(groupDialog).getByRole('heading', { name: 'Context' })).toHaveClass('t-title')
    expect(within(groupDialog).getByText('Compacts automatically when used. Run now to preview.')).toBeVisible()

    const groupCardShell = groupDialog.querySelector<HTMLElement>('.group-compaction-card')!
    const groupComposer = groupCardShell.querySelector<HTMLElement>('.group-compaction-composer')!
    expect(groupComposer).toHaveClass('ask-composer')
    const actionBar = groupComposer.querySelector<HTMLElement>('.ask-composer-bar')!
    const exactText = within(actionBar).getByRole('button', { name: words.groupRawPrompt })
    expect(exactText).toHaveAttribute('aria-expanded', 'false')
    expect(exactText.querySelector('.lucide-code-xml')).toBeInTheDocument()
    fireEvent.click(exactText)
    expect(within(actionBar).getByRole('button', { name: words.groupHideRawPrompt }))
      .toHaveAttribute('aria-expanded', 'true')
    expect(groupCardShell.querySelector('.context-surface__raw-text')).toBeInTheDocument()
    fireEvent.click(within(actionBar).getByRole('button', { name: words.groupHideRawPrompt }))
    expect(groupCardShell.querySelector('.context-surface__raw-text')).toBeNull()
    expect(within(groupDialog).queryByRole('button', { name: 'Show text' })).toBeNull()

    const memberRow = groupDialog.querySelector<HTMLElement>('.group-context .context-item[data-card-id="source"]')!
    expect(within(memberRow).queryByRole('button', { name: words.dragToRearrange })).toBeNull()
    expect(memberRow.querySelector('.context-item__grip-slot')).toBeInTheDocument()
    expect(groupDialog.querySelector('.group-member-remove')).toBeNull()
    expect(within(groupDialog).queryByRole('button', { name: 'Remove from group' })).toBeNull()

    const review = document.querySelector<HTMLElement>('.group-version-review')!
    expect(groupCardShell.contains(review)).toBe(true)
    expect(review.compareDocumentPosition(groupComposer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(review.querySelector('.group-version-text')).toBeInTheDocument()
    expect(review.querySelector('.card-meta')).toHaveClass('t-micro')
    expect(review.querySelector('.card-meta .source-change-trigger')).toBeInTheDocument()
    expect(review.querySelector('.version-switcher .provisional')).toBeInTheDocument()
    expect(review.querySelector('.provisional-banner')).toBeNull()
    expect(review.querySelector('.e-callout')).toBeNull()

    expect(within(actionBar).getByRole('button', { name: 'Compact' })).toHaveClass('e-button--primary')
    const actions = review.querySelector<HTMLElement>('.group-version-actions')!
    expect(within(actions).queryByRole('button', { name: 'Compact' })).toBeNull()
    expect(actions.querySelectorAll('.e-button--primary')).toHaveLength(0)
    for (const name of [words.copy, words.keepThis, words.showWhatAiUsed]) {
      expect(within(actions).getByRole('button', { name })).toHaveClass('e-icon-button')
    }
    expect(within(actions).getByRole('button', { name: words.keepThis })).toHaveAttribute('aria-pressed', 'true')
    expect(groupDialog.querySelectorAll('.e-state-word')).toHaveLength(0)
    expect(actions.querySelector('.mini-btn')).toBeNull()

    const footer = groupDialog.querySelector('footer')!
    expect(within(footer).getAllByRole('button')).toHaveLength(1)
    expect(within(footer).getByRole('button', { name: 'Delete group' })).toBeVisible()
  })

  it('reorders two Group members through the shared list grip', () => {
    const second: Card = {
      id: 'second', kind: 'note', title: 'Second note',
      blocks: [{ id: 'second-body', text: 'Second' }],
      position: { x: -300, y: 200 }, groupId: 'group',
    }
    reset([member, second, group], [], [], [])
    const reorderGroupMembers = vi.fn()
    useGraph.setState({ reorderGroupMembers })
    renderCard(<GroupCard {...props(group.id)} />)
    fireEvent.click(screen.getByRole('button', { name: words.groupDetails }))
    const dialog = screen.getByRole('dialog', { name: words.groupDetailsTitle })
    const grips = within(dialog).getAllByRole('button', { name: words.dragToRearrange })
    expect(grips).toHaveLength(2)
    for (const grip of grips) expect(grip).toHaveAttribute('draggable', 'true')
    fireEvent.keyDown(grips[0]!, { key: 'ArrowDown' })
    expect(reorderGroupMembers).toHaveBeenCalledExactlyOnceWith('group', ['second', 'source'])
  })

  it('keeps variation activity in the transcript and status out of the Result foot', async () => {
    let finishVariation!: (outcome: Awaited<ReturnType<
      typeof conversationRunner.makeConversationVariations
    >>) => void
    vi.spyOn(conversationRunner, 'makeConversationVariations').mockImplementationOnce(() => (
      new Promise((resolve) => {
        finishVariation = resolve
      })
    ))
    const view = renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    const foot = view.container.querySelector<HTMLElement>('.card-foot')!

    fireEvent.click(within(foot).getByRole('button', { name: words.makeVariations }))

    const transcript = view.container.querySelector<HTMLElement>('.transcript')!
    await waitFor(() => expect(
      within(transcript).getByRole('status', { name: words.runningState }),
    ).toHaveClass('streaming-dot'))
    expect(foot.querySelector('.e-state-word')).toBeNull()

    await act(async () => {
      finishVariation({
        ok: true,
        versionId: conversationVersion.id,
        status: 'done',
        artifacts: Object.freeze([]),
      })
      await Promise.resolve()
    })
    expect(within(transcript).queryByRole('status', { name: words.runningState }))
      .not.toBeInTheDocument()
  })

  it('reuses transcript rows across shell updates and preserves unchanged rows during a stream append', () => {
    const view = renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    const transcript = view.container.querySelector<HTMLElement>('.transcript')!
    const firstRow = within(transcript).getAllByRole('group', { name: 'Critic' })[0]
    const secondRow = within(transcript).getByRole('group', { name: words.you })

    view.rerender(
      <OverlayProvider>
        <ReactFlowProvider>
          <ConversationResultCard
            {...props(conversationResult.id)}
            selected={false}
            data={{ selectedCardCount: 0 }}
          />
        </ReactFlowProvider>
      </OverlayProvider>,
    )

    expect(within(transcript).getAllByRole('group', { name: 'Critic' })[0]).toBe(firstRow)
    expect(within(transcript).getByRole('group', { name: words.you })).toBe(secondRow)

    act(() => {
      useGraph.setState({
        outputs: [{
          ...conversationOutput,
          versions: [{
            ...conversationVersion,
            transcript: [
              ...(conversationVersion.transcript ?? []),
              {
                id: 'answer',
                speakerKind: 'participant',
                speakerName: 'Critic',
                text: 'The final concern is addressed.',
              },
            ],
          }],
        }],
      })
    })

    expect(within(transcript).getAllByRole('group', { name: 'Critic' })[0]).toBe(firstRow)
    expect(within(transcript).getByRole('group', { name: words.you })).toBe(secondRow)
    expect(screen.getByText('The final concern is addressed.')).toBeInTheDocument()
  })

  it('says why a Conversation or a Group compaction was cut off', async () => {
    const cutOffVersion: OutputVersion = {
      ...conversationVersion, provisionalReason: 'failed', provisionalMessage: 'errAnswerCutOff',
    }
    const earlier: OutputVersion = { ...conversationVersion, id: 'earlier', number: 1, provisional: undefined, provisionalReason: undefined }
    reset([member, conversation, conversationResult], [conversationConnection], [{
      id: 'cut-off-output', resultCardId: conversationResult.id,
      chosenVersionId: cutOffVersion.id, versions: [earlier, cutOffVersion],
    }], [conversationRun])
    const conversationView = renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    expect(conversationView.container.querySelector('.e-callout')).toHaveTextContent(`${words.incompleteText} ${words.errAnswerCutOff}`)
    conversationView.unmount()

    reset([member, group], [], [groupOutput], [{ ...groupRun, status: 'failed', errorMessage: 'errConnectionLost' }])
    renderCard(<GroupCard {...props(group.id)} />)
    await userEvent.setup().click(screen.getByRole('button', { name: words.groupDetails }))
    expect(document.querySelector('.group-version-review .e-callout')).toHaveTextContent(words.errConnectionLost)
  })

  it('tells a cut-off compaction apart from the whole one before it', async () => {
    const whole: OutputVersion = { ...groupVersion, id: 'whole', number: 1, provisional: undefined, provisionalReason: undefined, fromRunId: 'whole-run' }
    const cutOff: OutputVersion = { ...groupVersion, id: 'cut-off', text: 'Half a', provisionalReason: 'failed', fromRunId: groupRun.id }
    const cutOffRun: RunRecord = { ...groupRun, status: 'failed', errorMessage: 'errAnswerCutOff' }
    const show = async (chosenVersionId: string, later: RunRecord[] = []) => {
      reset([member, group], [], [{ id: 'cut-off-output', resultCardId: group.id, chosenVersionId, versions: [whole, cutOff] }],
        [cutOffRun, ...later])
      const view = renderCard(<GroupCard {...props(group.id)} />)
      await userEvent.setup().click(screen.getByRole('button', { name: words.groupDetails }))
      const text = document.querySelector('.group-version-review .e-callout')?.textContent?.replace(/^!/, '')
      view.unmount()
      return text
    }
    expect(await show('whole')).toBe(`${words.earlierVersionShown} ${partialVersionKept(2)} ${words.errAnswerCutOff}`)
    expect(await show('cut-off')).toBe(`${words.incompleteText} ${words.errAnswerCutOff}`)
    expect(await show('cut-off', [{ ...cutOffRun, id: 'later-run', producedVersionId: 'gone', errorMessage: 'errKeyRefused' }]))
      .toBe(`${words.incompleteText} ${words.newestRunFailedToo} ${words.errKeyRefused}`)
    expect(await show('cut-off', [{ ...cutOffRun, id: 'later-run', producedVersionId: 'whole', status: 'done', errorMessage: undefined }]))
      .toBe(`${words.incompleteText} ${words.errAnswerCutOff}`)
  })

  it('does not repeat the old reason when a new compaction is refused before it starts', async () => {
    const user = userEvent.setup()
    vi.spyOn(runEngine, 'runGroupCompression').mockResolvedValueOnce({
      ok: false, reason: 'plan-changed', message: 'chainPlanChanged', artifacts: Object.freeze([]),
    })
    const cutOff: OutputVersion = { ...groupVersion, provisionalReason: 'failed', fromRunId: groupRun.id }
    reset([member, group], [], [{ id: 'cut-off-output', resultCardId: group.id, chosenVersionId: cutOff.id, versions: [cutOff] }],
      [{ ...groupRun, status: 'failed', errorMessage: 'errConnectionLost' }])
    renderCard(<GroupCard {...props(group.id)} />)
    await user.click(screen.getByRole('button', { name: words.groupDetails }))
    const callout = () => document.querySelector('.group-version-review .e-callout')
    expect(callout()).toHaveTextContent(words.errConnectionLost)
    await user.click(screen.getByRole('button', { name: 'Compact' }))
    await waitFor(() => expect(callout()).toHaveTextContent(`${words.newestRunFailedToo} ${words.resultFailureNextStep}`))
    expect(callout()).not.toHaveTextContent(words.errConnectionLost)
  })

  it('pairs one next-step callout with the failed state for a lone conversation draft or failed compression', async () => {
    const user = userEvent.setup()
    const failedConversationVersion: OutputVersion = {
      ...conversationVersion,
      number: 1,
      provisionalReason: 'failed',
    }
    reset(
      [member, conversation, conversationResult],
      [conversationConnection],
      [{
        id: 'failed-conversation-output',
        resultCardId: conversationResult.id,
        chosenVersionId: failedConversationVersion.id,
        versions: [failedConversationVersion],
      }],
      [conversationRun],
    )

    const conversationView = renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    const conversationCallouts = conversationView.container.querySelectorAll('.e-callout')
    expect(conversationCallouts).toHaveLength(1)
    expect(conversationCallouts[0]).toHaveClass('e-callout--avoid')
    expect(within(conversationCallouts[0] as HTMLElement).getByText(words.resultFailureNextStep)).toBeInTheDocument()
    expect(conversationView.container).not.toHaveTextContent(words.provisionalFailed)
    expect(conversationView.container.querySelector('.card-foot .e-state-word')).toBeNull()
    expect(within(conversationView.container).queryByText(words.couldntRun)).not.toBeInTheDocument()
    conversationView.unmount()

    vi.spyOn(runEngine, 'runGroupCompression').mockResolvedValueOnce({
      ok: false,
      reason: 'failed',
      message: 'Provider unavailable',
      artifacts: Object.freeze([]),
    })
    reset([member, group], [], [groupOutput], [groupRun])
    renderCard(<GroupCard {...props(group.id)} />)
    await user.click(screen.getByRole('button', { name: words.groupDetails }))
    await user.click(screen.getByRole('button', { name: 'Compact' }))

    const groupReview = document.querySelector<HTMLElement>('.group-version-review')!
    await waitFor(() => expect(within(groupReview).getByText(words.couldntRun)).toHaveClass('e-state-word--failed'))
    const groupCallouts = groupReview.querySelectorAll('.e-callout')
    expect(groupCallouts).toHaveLength(1)
    expect(groupCallouts[0]).toHaveClass('e-callout--avoid')
    expect(within(groupCallouts[0] as HTMLElement).getByText(words.resultFailureNextStep)).toBeInTheDocument()
    expect(groupReview.querySelector('.version-switcher .provisional')).toBeInTheDocument()

    const failedStoreRun: RunRecord = {
      ...groupRun,
      status: 'failed',
      errorMessage: 'Provider unavailable',
    }
    act(() => useGraph.setState({ runs: [failedStoreRun] }))
    const implicitRetry: RunRecord = {
      ...groupRun,
      id: 'implicit-group-retry',
      status: 'running',
      finishedAt: undefined,
      producedVersionId: undefined,
    }
    act(() => useGraph.setState({ runs: [failedStoreRun, implicitRetry] }))
    await waitFor(() => expect(within(groupReview).getByText(words.runningState)).toHaveClass('e-state-word--running'))
    expect(groupReview.querySelector('.e-callout')).toBeNull()

    act(() => useGraph.setState({
      runs: [failedStoreRun, { ...implicitRetry, status: 'done', finishedAt: '2026-07-18T00:00:02.000Z' }],
    }))
    await waitFor(() => expect(within(groupReview).queryByText(words.runningState)).toBeNull())
    expect(groupReview.querySelector('.e-callout')).toBeNull()
    expect(groupReview).not.toHaveTextContent(words.couldntRun)
    expect(groupReview).not.toHaveTextContent(words.ready)
    expect(screen.getByRole('button', { name: 'Compact' })).toBeEnabled()
  })

  it('uses the Group picker’s provider and model for a compressed Ask after changing the Idea default', async () => {
    const original = useGraph.getState().settings
    const ask: Card = { ...conversation, id: 'ask', kind: 'askAi' }
    reset([group, member, ask], [{
      ...conversationConnection, from: { cardId: group.id }, to: { cardId: ask.id },
      meta: { groupMode: 'compress' },
    }], [], [])
    useGraph.setState({ settings: { ...original, apiKey: 'synthetic', provider: 'openrouter', model: group.model!, models: [group.model!] } })
    try {
      const view = renderCard(<GroupCard {...props(group.id)} />)
      act(() => useGraph.getState().setProvider('claude-code'))
      fireEvent.click(screen.getByRole('button', { name: words.groupDetails }))
      const dialog = within(await screen.findByRole('dialog', { name: words.groupDetailsTitle }))
      const model = dialog.getByRole('combobox', { name: words.modelLabel })
      fireEvent.click(model)
      expect(screen.getByRole('radio', { name: words.aiProviderOpenRouter })).toHaveAttribute('aria-checked', 'true')
      await userEvent.setup().click(screen.getByRole('radio', { name: words.aiProviderClaudeCode }))
      fireEvent.click(screen.getByRole('option', { name: 'Sonnet' }))
      expect(model).toHaveTextContent(/Claude Code.*Sonnet/)
      view.unmount()
      const plan = planAiExecution(useGraph.getState().snapshot(), { kind: 'ask', askAiCardId: ask.id })
      expect(plan?.providerCallManifest[0]).toEqual({
        callClass: 'group-digest', provider: 'claude-code', providerModelId: 'sonnet',
      })
      const calls: unknown[] = []
      const outcome = await runEngine.runCard(ask.id, { stream: async (instruction, options) => {
        calls.push([options.provider, options.model])
        const text = calls.length === 1 ? 'Chosen digest' : instruction.includes('Chosen digest') ? 'Answer' : ''
        options.onChunk(text)
        return text
      } })
      expect(outcome).toMatchObject({ ok: true, status: 'done' })
      expect(calls).toEqual([['claude-code', 'sonnet'], ['openrouter', group.model]])
      expect(useGraph.getState().runs.find((run) => run.askAiCardId === ask.id)?.compiledInstruction).toContain('Chosen digest')
    } finally {
      useGraph.setState({ settings: original })
    }
  })

  it('keeps compression available without an empty version well or copy action', async () => {
    const user = userEvent.setup()
    reset([member, group], [], [], [])
    renderCard(<GroupCard {...props(group.id)} />)
    await user.click(screen.getByRole('button', { name: words.groupDetails }))
    const dialog = await screen.findByRole('dialog', { name: words.groupDetailsTitle })
    expect(within(dialog).getByRole('button', { name: words.deleteGroup })).toHaveClass('group-modal-delete')
    expect(dialog.querySelector('.group-version-text')).toBeNull()
    expect(dialog.querySelector('.group-version-review')).toBeNull()
    expect(within(dialog).queryByRole('button', { name: words.copy })).toBeNull()
    const actionBar = dialog.querySelector<HTMLElement>('.group-compaction-composer .ask-composer-bar')!
    expect(within(actionBar).getByRole('button', { name: 'Compact' })).toBeEnabled()
  })

  it('unwinds nested Version Context before shared group deletion confirmation', async () => {
    const user = userEvent.setup()
    reset([member, group], [], [groupOutput], [groupRun])
    renderCard(<GroupCard {...props(group.id)} />)

    await user.click(screen.getByRole('button', { name: words.groupDetails }))
    const groupDialog = await screen.findByRole('dialog', { name: words.groupDetailsTitle })
    const versionInvoker = within(groupDialog).getByRole('button', { name: words.showWhatAiUsed })
    await user.click(versionInvoker)

    const versionTitle = `${words.versionContextTitle} · v${groupVersion.number}`
    const versionDialog = await screen.findByRole('dialog', { name: versionTitle })
    expect(screen.getByRole('dialog', { name: words.groupDetailsTitle, hidden: true }))
      .toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })
    const versionBackdrop = versionDialog.parentElement!
    expect(versionBackdrop).toHaveAttribute('data-state', 'exiting')
    expect(screen.getByRole('dialog', { name: words.groupDetailsTitle, hidden: true }))
      .toBeInTheDocument()
    fireEvent.transitionEnd(versionBackdrop, { propertyName: 'opacity' })

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: versionTitle, hidden: true })).toBeNull()
    })
    expect(screen.getByRole('dialog', { name: words.groupDetailsTitle })).toBe(groupDialog)
    await waitFor(() => expect(versionInvoker).toHaveFocus())

    await user.click(screen.getByRole('button', { name: words.deleteGroup }))
    let dialog = await screen.findByRole('dialog', { name: words.deleteGroup })
    expect(dialog).toHaveTextContent(words.deleteGroupConfirm)

    await user.click(within(dialog).getByRole('button', { name: words.cancel }))
    fireEvent.transitionEnd(dialog.parentElement!, { propertyName: 'opacity' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: words.deleteGroup })).toBeNull())
    expect(useGraph.getState().cards.some(card => card.id === group.id)).toBe(true)

    await user.click(screen.getByRole('button', { name: words.deleteGroup }))
    dialog = await screen.findByRole('dialog', { name: words.deleteGroup })
    await user.click(within(dialog).getByRole('button', { name: words.deleteGroup }))
    fireEvent.transitionEnd(dialog.parentElement!, { propertyName: 'opacity' })

    await waitFor(() => {
      expect(useGraph.getState().cards.some(card => card.id === group.id)).toBe(false)
    })
  })
})
