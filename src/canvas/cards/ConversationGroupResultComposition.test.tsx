// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as conversationRunner from '../../brain/conversationRunner'
import { startConversation, takeReturnedConversationMessage } from '../../brain/conversationStarts'
import * as runEngine from '../../brain/runEngine'
import { INCOMPLETE_TURN_NOTE } from '../../brain/transcript'
import { planAiExecution } from '../../brain/executionPlan'
import { useGraph } from '../../graph/store'
import type { Card, Connection, Output, OutputVersion, RunKind, RunRecord } from '../../graph/types'
import { unsentTextOutOfView, unsentTexts } from '../../shared/unsentWork'
import { updateWords } from '../../shared/updateWords'
import { cardChangedMeanwhile, partialVersionKept, words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { ConversationCard } from './ConversationCard'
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
  let boards = 0
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = () => undefined
    useGraph.setState({ currentIdeaId: `board-${boards += 1}`, keyPromptOpen: false })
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

  it('can be stopped before the answer starts and keeps the message', async () => {
    let finish!: (outcome: Awaited<ReturnType<typeof conversationRunner.runConversation>>) => void
    const run = vi.spyOn(conversationRunner, 'runConversation').mockReturnValue(new Promise((resolve) => { finish = resolve }))
    const cancel = vi.spyOn(conversationRunner, 'cancelConversation')
    renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    const field = screen.getByPlaceholderText(words.interjectionPlaceholder)
    fireEvent.change(field, { target: { value: 'What about Monday?' } })
    fireEvent.click(screen.getByRole('button', { name: words.continueRun }))
    fireEvent.change(field, { target: { value: 'Second message' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(run).toHaveBeenCalledTimes(1)
    expect(field).toHaveValue('Second message')
    fireEvent.click(screen.getByRole('button', { name: words.conversationCancel }))
    expect(cancel).toHaveBeenCalledWith(conversation.id)
    await act(async () => finish({ ok: true, status: 'canceled', artifacts: Object.freeze([]) }))
    expect(field).toHaveValue('What about Monday? Second message')
    expect(screen.queryByRole('button', { name: words.conversationCancel })).not.toBeInTheDocument()
  })

  it('does not put a message back that the conversation already holds', async () => {
    vi.spyOn(conversationRunner, 'runConversation').mockImplementation(async (_id, options) => {
      useGraph.getState().appendTranscriptMessage(conversationVersion.id, { id: 'sent', speakerKind: 'user', speakerName: 'You', text: options!.leadingUserMessage! })
      options!.onMessageSaved!()
      return { ok: false, reason: 'failed', message: 'errGeneric', artifacts: Object.freeze([]) }
    })
    renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    const field = screen.getByPlaceholderText(words.interjectionPlaceholder)
    fireEvent.change(field, { target: { value: 'What about Monday?' } })
    fireEvent.click(screen.getByRole('button', { name: words.continueRun }))
    expect(await screen.findByText(words.errGeneric)).toBeInTheDocument()
    expect(field).toHaveValue('')
  })

  it('says why a message was not sent and keeps its text', async () => {
    const run = vi.spyOn(conversationRunner, 'runConversation').mockResolvedValue({
      ok: false, reason: 'failed', message: 'errGroupNotCompacted', artifacts: Object.freeze([]),
    })
    renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    const field = screen.getByPlaceholderText(words.interjectionPlaceholder)
    fireEvent.change(field, { target: { value: 'What about Monday?' } })
    fireEvent.click(screen.getByRole('button', { name: words.continueRun }))
    expect(await screen.findByText(words.errGroupNotCompacted)).toBeInTheDocument()
    expect(run).toHaveBeenCalledTimes(1)
    expect(field).toHaveValue('What about Monday?')
  })

  describe('while a Conversation gets ready', () => {
    type Outcome = Awaited<ReturnType<typeof conversationRunner.runConversation>>
    const groupFailure: Outcome = {
      ok: false, reason: 'failed', message: 'errGroupNotCompacted',
      group: { label: 'Facts', cause: words.errCouldNotReach }, artifacts: Object.freeze([]),
    }
    const namedReason = `Could not compact the Group "Facts", so nothing was sent. ${words.errCouldNotReach}`
    const holdRun = () => {
      let finish!: (outcome: Outcome) => void
      const run = vi.spyOn(conversationRunner, 'runConversation')
        .mockImplementation(() => new Promise((resolve) => { finish = resolve }))
      return { run, finish: (outcome: Outcome) => act(async () => finish(outcome)) }
    }
    const resultCard = () => renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
    const conversationCard = () => renderCard(<ConversationCard {...props(conversation.id)} />)
    const messageBox = () => screen.getByPlaceholderText(words.interjectionPlaceholder)
    const stopButtons = () => screen.queryAllByRole('button', { name: words.conversationCancel })
    const send = (text: string) => {
      fireEvent.change(messageBox(), { target: { value: text } })
      fireEvent.click(screen.getByRole('button', { name: words.continueRun }))
    }

    it('keeps the message, Stop and the reason when the Result leaves the screen', async () => {
      const { run, finish } = holdRun()
      const first = resultCard()
      send('What about Monday?')
      first.unmount()
      expect(unsentTexts()).toEqual(['What about Monday?'])
      const second = resultCard()
      expect(stopButtons()).toHaveLength(1)
      expect(messageBox()).toHaveValue('')
      second.unmount()
      await finish(groupFailure)
      expect(unsentTexts()).toEqual(['What about Monday?'])
      expect(unsentTextOutOfView()).toBe(updateWords.unsentInConversation)
      resultCard()
      expect(messageBox()).toHaveValue('What about Monday?')
      expect(screen.getByText(namedReason)).toBeInTheDocument()
      expect(stopButtons()).toHaveLength(0)
      expect(unsentTexts()).toEqual(['What about Monday?'])
      expect(run).toHaveBeenCalledTimes(1)
    })

    it('does not start a second Conversation after the Card leaves the screen and comes back', async () => {
      const { run, finish } = holdRun()
      const first = conversationCard()
      fireEvent.click(screen.getByRole('button', { name: words.conversationRun }))
      first.unmount()
      conversationCard()
      expect(screen.queryByRole('button', { name: words.conversationRun })).not.toBeInTheDocument()
      expect(stopButtons()).toHaveLength(1)
      await finish({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })
      expect(screen.getByRole('button', { name: words.conversationRun })).toBeInTheDocument()
      expect(run).toHaveBeenCalledTimes(1)
    })

    it('keeps a returned message when the Conversation is started again before the Result comes back', async () => {
      const { finish } = holdRun()
      const view = resultCard()
      send('What about Monday?')
      view.unmount()
      await finish(groupFailure)
      conversationCard()
      fireEvent.click(screen.getByRole('button', { name: words.conversationRun }))
      expect(unsentTexts()).toEqual(['What about Monday?'])
      await finish({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })
      resultCard()
      expect(messageBox()).toHaveValue('What about Monday?')
    })

    it('gives both messages back when two could not be sent while the Result was off the screen', async () => {
      const { finish } = holdRun()
      for (const text of ['First', 'Second']) {
        const sent = startConversation(conversation.id, conversationResult.id, { leadingUserMessage: text })
        await finish(groupFailure)
        await sent
      }
      expect(unsentTexts()).toEqual(['First Second'])
      resultCard()
      expect(messageBox()).toHaveValue('First Second')
    })

    it('gives each Result its own message back', async () => {
      const second = { ...conversationResult, id: 'second-result' }
      useGraph.setState((state) => ({
        cards: [...state.cards, second],
        connections: [...state.connections, { ...conversationConnection, id: 'second-link', to: { cardId: second.id } }],
      }))
      const { finish } = holdRun()
      for (const [id, text] of [[conversationResult.id, 'From one'], [second.id, 'From two']] as const) {
        const sent = startConversation(conversation.id, id, { leadingUserMessage: text })
        await finish(groupFailure)
        await sent
      }
      expect(unsentTexts()).toEqual(['From one', 'From two'])
      resultCard()
      expect(messageBox()).toHaveValue('From one')
      expect(unsentTexts()).toContain('From two')
    })

    it('keeps Stop, the message and the reason on the Result when the Conversation Card is deleted', async () => {
      const { finish } = holdRun()
      const cancel = vi.spyOn(conversationRunner, 'cancelConversation')
      resultCard()
      send('What about Monday?')
      act(() => useGraph.setState((state) => ({
        cards: state.cards.filter(({ id }) => id !== conversation.id), connections: [],
      })))
      fireEvent.click(stopButtons()[0]!)
      expect(cancel).toHaveBeenCalledWith(conversation.id)
      await finish(groupFailure)
      expect(messageBox()).toHaveValue('What about Monday?')
      expect(screen.getByText(namedReason)).toBeInTheDocument()
      fireEvent.keyDown(messageBox(), { key: 'Enter' })
      expect(messageBox()).toHaveValue('What about Monday?')
    })

    it('lets go of the message when its Board is deleted while another one is open', async () => {
      const { finish } = holdRun()
      const board = useGraph.getState().currentIdeaId!
      const view = resultCard()
      send('What about Monday?')
      view.unmount()
      useGraph.setState({ currentIdeaId: 'other-board', ideas: [{ id: board }, { id: 'other-board' }] as never })
      await finish(groupFailure)
      expect(unsentTexts()).toEqual(['What about Monday?'])
      useGraph.setState({ ideas: [{ id: 'other-board' }] as never })
      expect(unsentTexts()).toEqual([])
    })

    it('says that the Board changed, not that the key is wrong', async () => {
      const { finish } = holdRun()
      resultCard()
      send('What about Monday?')
      await finish({ ok: false, reason: 'plan-changed', message: 'chainPlanChanged', artifacts: Object.freeze([]) })
      expect(screen.getByText(words.chainPlanChanged)).toBeInTheDocument()
    })

    it('names the Card that changed', async () => {
      const { finish } = holdRun()
      resultCard()
      send('What about Monday?')
      await finish({ ok: false, reason: 'plan-changed', message: 'chainPlanChanged', changedCard: 'Facts', artifacts: Object.freeze([]) })
      expect(screen.getByText('"Facts" changed before this could run. Try again.')).toBeInTheDocument()
      expect(messageBox()).toHaveValue('What about Monday?')
    })

    it('ignores a second start while the first one gets ready', async () => {
      const { run, finish } = holdRun()
      const first = startConversation(conversation.id, conversationResult.id, { leadingUserMessage: 'First' })
      await startConversation(conversation.id, conversation.id)
      expect(run).toHaveBeenCalledTimes(1)
      expect(unsentTexts()).toEqual(['First'])
      await finish({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })
      await first
      expect(takeReturnedConversationMessage(useGraph.getState().currentIdeaId, conversationResult.id)).toBe('First')
    })

    it('gives a message back when the Conversation already gets ready', async () => {
      const { run, finish } = holdRun()
      const first = startConversation(conversation.id, conversation.id)
      await startConversation(conversation.id, conversationResult.id, { leadingUserMessage: 'What about Monday?' })
      expect(run).toHaveBeenCalledTimes(1)
      expect(unsentTexts()).toEqual(['What about Monday?'])
      resultCard()
      expect(messageBox()).toHaveValue('What about Monday?')
      await finish({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })
      await first
    })

    it('sends no message while a run that was started on the Conversation Card gets ready', async () => {
      const { run, finish } = holdRun()
      conversationCard()
      fireEvent.click(screen.getByRole('button', { name: words.conversationRun }))
      resultCard()
      fireEvent.change(messageBox(), { target: { value: 'What about Monday?' } })
      fireEvent.keyDown(messageBox(), { key: 'Enter' })
      expect(messageBox()).toHaveValue('What about Monday?')
      expect(run).toHaveBeenCalledTimes(1)
      await finish({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })
    })

    it('shows the reason only on the Result that started the run', async () => {
      const second = { ...conversationResult, id: 'second-result' }
      useGraph.setState((state) => ({
        cards: [...state.cards, second],
        connections: [...state.connections, { ...conversationConnection, id: 'second-link', to: { cardId: second.id } }],
      }))
      const { finish } = holdRun()
      const first = resultCard()
      const other = renderCard(<ConversationResultCard {...props(second.id)} />)
      const sent = startConversation(conversation.id, second.id, { leadingUserMessage: 'What about Monday?' })
      await finish(groupFailure)
      await sent
      expect(within(other.container).getByText(namedReason)).toBeInTheDocument()
      expect(within(first.container).queryByText(namedReason)).not.toBeInTheDocument()
    })

    it('gives the message back when the run breaks', async () => {
      vi.spyOn(conversationRunner, 'runConversation').mockRejectedValue(new Error('broken'))
      resultCard()
      send('What about Monday?')
      expect(await screen.findByText(words.errGeneric)).toBeInTheDocument()
      expect(messageBox()).toHaveValue('What about Monday?')
      expect(stopButtons()).toHaveLength(0)
    })

    it('shows Stop on the Conversation and its Result, and the reason only where it was started', async () => {
      const { finish } = holdRun()
      conversationCard()
      resultCard()
      send('What about Monday?')
      expect(stopButtons()).toHaveLength(2)
      await finish(groupFailure)
      expect(stopButtons()).toHaveLength(0)
      expect(screen.getAllByText(namedReason)).toHaveLength(1)
    })

    it('does not show it on a copy of the Board, where the Cards have the same ids', async () => {
      const { finish } = holdRun()
      resultCard()
      send('What about Monday?')
      const board = useGraph.getState().currentIdeaId!
      act(() => useGraph.setState({ currentIdeaId: 'copied-board', ideas: [{ id: board }] as never }))
      expect(stopButtons()).toHaveLength(0)
      await finish(groupFailure)
      expect(messageBox()).toHaveValue('')
      expect(unsentTexts()).toEqual(['What about Monday?'])
      act(() => useGraph.setState({ currentIdeaId: board }))
      expect(messageBox()).toHaveValue('What about Monday?')
    })

    it('lets go of the message when the Result is deleted', async () => {
      const { finish } = holdRun()
      const view = resultCard()
      send('What about Monday?')
      view.unmount()
      useGraph.setState((state) => ({ cards: state.cards.filter(({ id }) => id !== conversationResult.id) }))
      expect(unsentTexts()).toEqual([])
      await finish(groupFailure)
      expect(unsentTexts()).toEqual([])
      expect(unsentTextOutOfView()).toBeUndefined()
    })

    it('does not wait again for the message of a deleted Result when another Board is opened', async () => {
      const { finish } = holdRun()
      const board = useGraph.getState().currentIdeaId!
      const view = resultCard()
      send('What about Monday?')
      view.unmount()
      await finish(groupFailure)
      const { cards } = useGraph.getState()
      useGraph.setState({ cards: cards.filter(({ id }) => id !== conversationResult.id) })
      useGraph.setState({ cards: [], currentIdeaId: 'other-board', ideas: [{ id: board }, { id: 'other-board' }] as never })
      expect(unsentTexts()).toEqual([])
      useGraph.setState({ cards, currentIdeaId: board })
      expect(unsentTexts()).toEqual(['What about Monday?'])
    })

    it('does not wait for the message of a deleted Result when another Board is opened before the run ends', async () => {
      const { finish } = holdRun()
      const board = useGraph.getState().currentIdeaId!
      const view = resultCard()
      send('What about Monday?')
      view.unmount()
      const { cards } = useGraph.getState()
      useGraph.setState({ cards: cards.filter(({ id }) => id !== conversationResult.id) })
      useGraph.setState({ cards: [], currentIdeaId: 'other-board', ideas: [{ id: board }, { id: 'other-board' }] as never })
      await finish(groupFailure)
      expect(unsentTexts()).toEqual([])
      useGraph.setState({ cards, currentIdeaId: board })
      expect(unsentTexts()).toEqual(['What about Monday?'])
    })

    it('does not show the reason of an earlier Conversation after the Result is linked to another one', async () => {
      const { finish } = holdRun()
      resultCard()
      send('What about Monday?')
      await finish(groupFailure)
      expect(screen.getByText(namedReason)).toBeInTheDocument()
      act(() => useGraph.setState((state) => ({
        cards: [...state.cards, { ...conversation, id: 'other-conversation' }],
        connections: [{ ...conversationConnection, from: { cardId: 'other-conversation' } }],
      })))
      expect(screen.queryByText(namedReason)).not.toBeInTheDocument()
    })

    it('asks for a key and keeps the message when there is no key', async () => {
      const { finish } = holdRun()
      resultCard()
      send('What about Monday?')
      await finish({ ok: false, reason: 'no-key', message: 'errNoKey', artifacts: Object.freeze([]) })
      expect(useGraph.getState().keyPromptOpen).toBe(true)
      expect(messageBox()).toHaveValue('What about Monday?')
    })

    it('can stop variations before the first answer and says why they failed', async () => {
      let finish!: (outcome: Outcome) => void
      vi.spyOn(conversationRunner, 'makeConversationVariations').mockReturnValue(new Promise((resolve) => { finish = resolve }))
      const cancel = vi.spyOn(conversationRunner, 'cancelConversation')
      resultCard()
      fireEvent.click(screen.getByRole('button', { name: words.makeVariations }))
      fireEvent.click(stopButtons()[0]!)
      expect(cancel).toHaveBeenCalledWith(conversation.id)
      await act(async () => finish(groupFailure))
      expect(screen.getByText(namedReason)).toBeInTheDocument()
      expect(stopButtons()).toHaveLength(0)
    })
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

  it('calls a Conversation incomplete only when its last text broke off, and gives the cause once', async () => {
    const turn = (id: string, text: string) => ({ id, speakerKind: 'participant' as const, speakerName: 'Critic', text })
    const question = { id: 'question', speakerKind: 'user' as const, speakerName: words.you, text: 'And Monday?' }
    const show = async (transcript: OutputVersion['transcript'], outcome: Awaited<ReturnType<typeof conversationRunner.runConversation>>) => {
      const failed: OutputVersion = { ...conversationVersion, transcript, provisionalReason: 'failed', provisionalMessage: 'errProviderTrouble' }
      reset([member, conversation, conversationResult], [conversationConnection], [{
        id: 'failed-output', resultCardId: conversationResult.id, chosenVersionId: failed.id, versions: [failed],
      }], [{ ...conversationRun, status: 'failed' }])
      vi.spyOn(conversationRunner, 'runConversation').mockResolvedValue(outcome)
      const view = renderCard(<ConversationResultCard {...props(conversationResult.id)} />)
      await act(() => startConversation(conversation.id, conversationResult.id))
      const boxes = [...view.container.querySelectorAll('.e-callout')].map((box) => box.textContent?.replace(/^!/, ''))
      view.unmount()
      return boxes
    }
    const artifacts = Object.freeze([])
    const sameCause = { ok: false, reason: 'failed', message: 'errProviderTrouble', artifacts } as const
    const whole = turn('whole', 'All is said.')
    const half = turn('half', `Half a${INCOMPLETE_TURN_NOTE}`)
    const silent = turn('silent', '')

    expect(await show([whole, half], sameCause)).toEqual([`${words.incompleteText} ${words.errProviderTrouble}`])
    expect(await show([whole, question, silent], sameCause)).toEqual([words.errProviderTrouble])
    expect(await show([whole], sameCause)).toEqual([words.errProviderTrouble])
    expect(await show([half, question, silent], sameCause)).toEqual([words.errProviderTrouble])
    expect(await show([whole, half, question], sameCause)).toEqual([`${words.incompleteText} ${words.errProviderTrouble}`])
    expect(await show([whole, half], { ...sameCause, message: 'errRateLimited' }))
      .toEqual([`${words.incompleteText} ${words.errProviderTrouble}`, words.errRateLimited])
    expect(await show([whole], { ok: false, reason: 'plan-changed', message: 'chainPlanChanged', changedCard: 'Budget', artifacts }))
      .toEqual([words.errProviderTrouble, cardChangedMeanwhile('Budget')])
  })

  it('says why a Conversation or a Group compaction was cut off', async () => {
    const cutOffVersion: OutputVersion = {
      ...conversationVersion, provisionalReason: 'failed', provisionalMessage: 'errAnswerCutOff',
      transcript: [{ id: 'half', speakerKind: 'participant', speakerName: 'Critic', text: `Half a${INCOMPLETE_TURN_NOTE}` }],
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
