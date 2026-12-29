import type { NodeProps } from '@xyflow/react'
import { ArrowUp, Check, Copy, Eye, FilePlus2, GitBranch, MessageCircle, MoreHorizontal } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { type GraphState, useGraph } from '../../graph/store'
import { agenticReachFor, effectiveCardReach } from '../../brain/agenticRun'
import { cardAiProvider, followUpModel } from '../../brain/cardAiSettings'
import { reachModeOf } from '../../brain/reachMode'
import { researchDepthOf, researchDepthPrice } from '../../brain/researchDepth'
import type { ResearchReasoningDepth } from '../../brain/linkup'
import { buildApprovedPaidPlan, cancelAiRun, makeVariations } from '../../brain/runEngine'
import {
  cancelFollowUp,
  isFollowUpRunning,
  runFollowUp,
  subscribeFollowUpActivity,
} from '../../brain/followUpRunner'
import { chosenVersion, isCutOffVersion, textHasContent } from '../../graph/graphHelpers'
import type { FollowUpInput, FollowUpMessage } from '../../graph/types'
import { modelLabel } from '../../brain/models'
import { followCardTextLink } from '../cardLinks'
import { writeTextToClipboard } from '../../shared/clipboardText'
import { renderMarkdown } from '../../shared/markdown'
import { useAutoGrow } from '../../shared/useAutoGrow'
import { cardChangedMeanwhile, words } from '../../shared/words'
import { Button, Callout, IconButton, Menu, MenuItem, Popover, TextArea } from '../../ui/primitives'
import {
  useIsAskRunning,
  useIsConversationResult,
  useOutputForResultCard,
  useProducingAskId,
  useRunById,
  useSourceChangeStatus,
} from '../graphSelectors'
import { VersionContext } from '../VersionContext'
import { AiSetupDialog, toolName } from '../AiConnections'
import { needsAiSetup, setupFailure } from '../aiConnectionStatus'
import { OpenRouterWebSearchReminderModal } from '../OpenRouterWebSearchReminderModal'
import {
  setOpenRouterWebSearchReminderDismissed,
  useOpenRouterWebSearchReminderDismissed,
} from '../../ui/openRouterWebSearchReminder'
import {
  dragBlockingClass,
  highlightableTextDragBlockingClass,
  preserveCardSelectionOnTextRangeClick,
  useRetainedCardScrollPosition,
  useWheelGate,
} from '../cardInteraction'
import { BudgetMarker } from './BudgetMarker'
import { RunToolTrail } from './RunToolTrail'
import { CardShell } from './CardShell'
import { useCardHighlights } from './useCardHighlights'
import { ConversationResultCard } from './ConversationResultCard'
import { SourceChangedBadge } from './SourceChangedBadge'
import { VersionSwitcher } from './VersionSwitcher'
import { incompleteFailureText, makeBudgetLabel, provisionalReasonLabel, shownFailureText } from './cardChrome'

import { CliWork, OnceToolEnded } from '../CliWork'
import { CliSkillComposer } from './CliSkillComposer'
import { useBoardFolders } from '../useBoardFolders'
import { ReplyInputs, ReplayReview, useReplyDraft, useReplyDrop, type ReplyDraft } from './ReplyInputs'
import { replayedInputs } from '../../brain/followUpDelivery'
import { followUpImagesNotSent } from '../../brain/followUpImagesNotSent'
import { FollowUpBubble, type RenderedFollowUpMessage } from './ResultFollowUpBubble'

export const ResultCard = memo(function ResultCard(props: NodeProps) {
  const isConversation = useIsConversationResult(props.id)
  return isConversation ? <ConversationResultCard {...props} /> : <PlainResultCard {...props} />
}, (previous, next) => (
  previous.id === next.id
  && previous.selected === next.selected
  && previous.data === next.data
))

function newestAskRun(state: GraphState, askAiCardId?: string) {
  if (!askAiCardId) return undefined
  const runs = state.graph().runsForCard(askAiCardId)
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index]
    if ((run?.kind ?? 'ask') === 'ask') return run
  }
  return undefined
}

function PlainResultCard({ id, selected, data }: NodeProps) {
  const cardPresent = useGraph((s) => Boolean(s.graph().cardById(id)))
  const cardMeta = useGraph((s) => s.graph().cardById(id)?.meta)
  const output = useOutputForResultCard(id)
  const askAiCardId = useProducingAskId(id)
  const sourceAsk = useGraph(useShallow((s) => {
    if (!askAiCardId) return undefined
    const found = s.graph().cardById(askAiCardId)
    return found ? { agentic: found.agentic, meta: found.meta } : undefined
  }))
  const provider = useGraph((s) => cardAiProvider(sourceAsk, s.settings))
  const { workspaceId } = useBoardFolders()
  const linkupKeyPresent = useGraph((s) => s.linkupKeyPresent)
  const latestAskRun = useGraph((s) => newestAskRun(s, askAiCardId))
  const chooseVersion = useGraph((s) => s.chooseVersion)
  const setVersionAccepted = useGraph((s) => s.setVersionAccepted)
  const createVersionNote = useGraph((s) => s.createVersionNote)
  const setKeyPromptOpen = useGraph((s) => s.setKeyPromptOpen)
  const dismissSourceChanges = useGraph((s) => s.dismissSourceChanges)
  const activeTool = useGraph((s) => s.activeTool)

  const [copied, setCopied] = useState(false)
  const [copiedFollowUpMessageId, setCopiedFollowUpMessageId] = useState<string | null>(null)
  const [varying, setVarying] = useState(false)
  const [stoppedTry, setStoppedTry] = useState<{ reason: string; earlierRunIds: ReadonlySet<string> } | null>(null)
  if (stoppedTry && latestAskRun && !stoppedTry.earlierRunIds.has(latestAskRun.id)) setStoppedTry(null)
  const variationError = stoppedTry?.reason ?? null
  const setVariationError = (reason: string | null) => {
    setStoppedTry(reason === null ? null : { reason, earlierRunIds: new Set(useGraph.getState().runs.map((run) => run.id)) })
  }
  const [setupOpen, setSetupOpen] = useState(false)
  const [confirmVariationDepth, setConfirmVariationDepth] = useState<ResearchReasoningDepth | null>(null)
  const [webSearchReminderState, setWebSearchReminderState] = useState<'closed' | 'open' | 'exiting'>('closed')
  const [webSearchReminderAction, setWebSearchReminderAction] = useState<
    { kind: 'variation' } | { kind: 'follow-up'; draft: ReplyDraft; versionId: string }
  >({ kind: 'variation' })
  const [variationFallbackVersionId, setVariationFallbackVersionId] = useState<string | null>(null)
  const webSearchReminderDismissed = useOpenRouterWebSearchReminderDismissed()
  const [contextOpen, setContextOpen] = useState(false)
  const [footActionsOpen, setFootActionsOpen] = useState(false)
  const bodyScrollRef = useRef<HTMLDivElement | null>(null)
  const currentIdeaId = useGraph((s) => s.currentIdeaId)
  const bodyWheelGate = useWheelGate(!!selected, bodyScrollRef)
  const {
    pinnedToEndRef: bodyPinnedRef,
    rememberScrollPosition,
  } = useRetainedCardScrollPosition(currentIdeaId, id, bodyScrollRef)
  const highlightRootRef = useRef<HTMLDivElement | null>(null)
  const dragBlock = dragBlockingClass(!!selected)
  const textDragBlock = highlightableTextDragBlockingClass(activeTool, !!selected)

  const versions = output?.versions ?? []
  const chosen = chosenVersion(output)
  const chosenId = output?.chosenVersionId ?? chosen?.id
  const chosenVersionId = chosen?.id ?? ''
  const subscribeToChosenFollowUp = useCallback(
    (subscriber: () => void) => subscribeFollowUpActivity(chosenVersionId, subscriber),
    [chosenVersionId],
  )
  const readChosenFollowUpActivity = useCallback(
    () => Boolean(chosenVersionId && isFollowUpRunning(chosenVersionId)),
    [chosenVersionId],
  )
  const followUpActive = useSyncExternalStore(
    subscribeToChosenFollowUp,
    readChosenFollowUpActivity,
    () => false,
  )
  const renderedVersion = useMemo(() => {
    if (!varying || textHasContent(chosen?.text ?? '')) return chosen
    return versions.find((version) => version.id === variationFallbackVersionId) ?? chosen
  }, [chosen, variationFallbackVersionId, varying, versions])
  const renderedVersionId = renderedVersion?.id
  const reply = useReplyDraft(currentIdeaId, renderedVersionId ?? '', versions)
  const { draft, setInputs } = reply
  const followUpDraft = draft.text
  const followUpInputRef = useAutoGrow(followUpDraft, false, { skipWhileFocused: false })
  const onResend = useCallback((input: FollowUpInput) => {
    setInputs([...draft.inputs.filter(item => item.sourceId !== input.sourceId), input])
    followUpInputRef.current?.focus()
  }, [draft.inputs, setInputs, followUpInputRef])
  const chosenText = renderedVersion?.text ?? ''
  const hasText = useMemo(() => textHasContent(chosenText), [chosenText])
  const chosenHtml = useMemo(
    () => (hasText ? renderMarkdown(chosenText) : ''),
    [chosenText, hasText],
  )
  const renderedRun = useRunById(renderedVersion?.fromRunId)
  const running = useIsAskRunning(askAiCardId)
  const sourceEffectiveReach = effectiveCardReach(sourceAsk, { provider, linkupKeyPresent })
  const sourceUsesPaidResearch = sourceEffectiveReach === 'linkup-research'
  const sourceResearchDepth = researchDepthOf(sourceAsk)
  const replyModel = useGraph((s) => (
    renderedRun ? followUpModel(renderedRun, s.graph().cardById(renderedRun.askAiCardId), s.settings) : ''
  ))
  const followUpDeclared = renderedRun?.agentic === true && agenticReachFor(provider) === 'declared'
  const followUpResearchUnavailable =
    followUpDeclared && !linkupKeyPresent && reachModeOf(sourceAsk) === 'research'
  const followUpUsesOpenRouterWeb =
    followUpDeclared && !linkupKeyPresent && !followUpResearchUnavailable
  const variationResearchAsking =
    confirmVariationDepth === sourceResearchDepth && sourceUsesPaidResearch && !running && !varying
  const canFollowUp = hasText && renderedRun?.status === 'done' && !running && !varying
  const drop = useReplyDrop(id, renderedVersionId ?? '', canFollowUp, draft.inputs, setInputs)
  const followUpThread = renderedVersion?.followUpThread
  const followUpMessages = followUpThread?.messages ?? []
  const renderedFollowUpCacheRef = useRef(new Map<string, RenderedFollowUpMessage>())
  const renderedFollowUpMessages = useMemo(() => {
    const previous = renderedFollowUpCacheRef.current
    const next = new Map<string, RenderedFollowUpMessage>()
    const rendered: RenderedFollowUpMessage[] = []

    for (const message of followUpMessages) {
      const cached = previous.get(message.id)
      const imagesNotSent = message.role === 'user' ? followUpImagesNotSent({ meta: cardMeta }, message) : undefined
      const row = cached?.message === message && cached.imagesNotSent === imagesNotSent
        ? cached
        : {
            message,
            html: message.text.trim() ? renderMarkdown(message.text) : '',
            imagesNotSent,
          }
      next.set(message.id, row)
      rendered.push(row)
    }

    renderedFollowUpCacheRef.current = next
    return rendered
  }, [followUpMessages, cardMeta])
  const earlierInputs = useMemo(() => replayedInputs(followUpMessages), [followUpMessages])
  const retainedFollowUpRunning = useMemo(
    () => followUpMessages.some((message) => message.status === 'streaming'),
    [followUpMessages],
  )
  const followUpRunning = followUpActive || retainedFollowUpRunning
  const lastFollowUpText = followUpMessages[followUpMessages.length - 1]?.text ?? ''
  const highlightRenderedKey = useMemo(
    () => ({ answerHtml: chosenHtml, followUpMessages }),
    [chosenHtml, followUpMessages],
  )

  const resultRunning = running || varying

  useEffect(() => {
    const el = bodyScrollRef.current
    if (!el || !bodyPinnedRef.current) return
    if (!followUpThread && !resultRunning) return
    el.scrollTo({ top: el.scrollHeight })
  }, [followUpThread, followUpMessages.length, lastFollowUpText, chosenText, resultRunning, selected])

  const onBodyScroll = () => {
    const el = bodyScrollRef.current
    if (!el) return
    rememberScrollPosition()
    bodyPinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
  }

  const sourceStatus = useSourceChangeStatus(renderedVersion)

  const budgetCardLabel = makeBudgetLabel()

  useCardHighlights(id, highlightRootRef, highlightRenderedKey)

  const trailRun = renderedRun ?? latestAskRun
  const toolSteps = trailRun?.toolSteps?.length ? trailRun.toolSteps : undefined
  const latestRunVersion = useMemo(() => (
    latestAskRun && versions.find((version) => (
      version.fromRunId === latestAskRun.id || version.id === latestAskRun.producedVersionId
    ))
  ), [latestAskRun, versions])
  const showsCutOffVersion = isCutOffVersion(renderedVersion)
  const showFailedRunCallout = Boolean(
    !resultRunning && !showsCutOffVersion && latestAskRun?.status === 'failed'
    && (!latestRunVersion || isCutOffVersion(latestRunVersion)),
  )
  const failureNextStep = shownFailureText(
    latestAskRun?.errorMessage, hasText ? 'earlier' : 'nothing', latestRunVersion,
  )
  const provisionalLabel = showsCutOffVersion && renderedRun?.errorMessage
    ? incompleteFailureText(renderedRun.errorMessage,
      latestAskRun?.status === 'failed' && latestAskRun.id !== renderedVersion?.fromRunId
        ? { key: latestAskRun.errorMessage } : undefined)
    : provisionalReasonLabel(renderedVersion?.provisionalReason)
  const showProvisionalCallout = Boolean(
    renderedVersion?.provisional && !showFailedRunCallout && (showsCutOffVersion || versions.length <= 1),
  )
  const showKeepAction = Boolean(versions.length > 1 && renderedVersion)
  const showCancelAction = Boolean(resultRunning && askAiCardId)
  const showContextAction = Boolean(renderedRun)
  const footActionCount = 4 + Number(showKeepAction) + Number(showCancelAction) + Number(showContextAction)
  const overflowContext = showContextAction && footActionCount > 5
  const overflowVariations = footActionCount - Number(overflowContext) > 5
  const showActionOverflow = overflowContext || overflowVariations

  useEffect(() => {
    if (!showActionOverflow) setFootActionsOpen(false)
  }, [showActionOverflow])

  const onTurnFollowUpIntoNote = useCallback((message: FollowUpMessage) => {
    if (!renderedVersionId || !message.text.trim()) return
    const position = useGraph.getState().graph().cardById(id)?.position
    if (!position) return
    createVersionNote(
      renderedVersionId,
      message.text,
      { x: position.x + 300, y: position.y + 40 },
      'followup',
      message.id,
    )
  }, [renderedVersionId, createVersionNote, id])

  const onCopyFollowUp = useCallback(async (message: FollowUpMessage) => {
    setCopiedFollowUpMessageId(message.id)
    const clear = () => {
      setCopiedFollowUpMessageId((current) => current === message.id ? null : current)
    }
    setTimeout(clear, 1200)
    if (!(await writeTextToClipboard(message.text))) clear()
  }, [])

  if (!cardPresent) return null

  const onCopy = async () => {
    if (!renderedVersion) return
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
    if (!(await writeTextToClipboard(renderedVersion.text))) setCopied(false)
  }

  const onTurnIntoNote = () => {
    if (!renderedVersion?.text.trim()) return
    const position = useGraph.getState().graph().cardById(id)?.position
    if (!position) return
    createVersionNote(
      renderedVersion.id,
      showsCutOffVersion ? `${renderedVersion.text}\n\n${words.incompleteText}` : renderedVersion.text,
      { x: position.x + 300, y: position.y },
      'version',
    )
  }

  const runVariation = async () => {
    if (!askAiCardId || varying || running) return
    setConfirmVariationDepth(null)
    setVariationError(null)
    setVariationFallbackVersionId(chosen?.id ?? null)
    setVarying(true)
    const store = useGraph.getState()
    const approvedPaidPlan = buildApprovedPaidPlan(
      store.snapshot(),
      [askAiCardId],
      {
        provider: store.settings.provider,
        linkupKey: store.settings.linkupKey,
        linkupKeyPresent: store.linkupKeyPresent,
      },
      store.currentIdeaId,
    )
    const outcome = await makeVariations(askAiCardId, 1, { approvedPaidPlan })
    setVarying(false)
    setVariationFallbackVersionId(null)
    if (!outcome.ok) {
      if (setupFailure(outcome.message)) setSetupOpen(true)
      if (outcome.reason === 'no-key') setKeyPromptOpen(true)
      else if ('changedCard' in outcome && outcome.changedCard) setVariationError(cardChangedMeanwhile(outcome.changedCard))
      else setVariationError(words[outcome.message as keyof typeof words] ?? words.errGeneric)
    }
  }

  const onMakeVariations = async () => {
    if (!askAiCardId || varying || running) return
    if (needsAiSetup(provider, useGraph.getState().settings)) return setSetupOpen(true)
    setVariationError(null)
    if (sourceEffectiveReach === 'research-unavailable') {
      setVariationError(words.errResearchNoLinkupKey)
      return
    }
    if (sourceUsesPaidResearch) {
      setConfirmVariationDepth(sourceResearchDepth)
      return
    }
    if (sourceEffectiveReach === 'openrouter-web' && !webSearchReminderDismissed) {
      setWebSearchReminderAction({ kind: 'variation' })
      setWebSearchReminderState('open')
      return
    }
    await runVariation()
  }

  const onOpenFollowUp = () => {
    if (!renderedVersion || !canFollowUp) return
    followUpInputRef.current?.focus()
  }

  const dispatchFollowUp = async (sent: ReplyDraft, approvedOpenRouterServerSearch: boolean) => {
    const text = sent.text.trim()
    if (!renderedVersion || !text || followUpRunning || running || varying) return
    setVariationError(null)
    reply.clear()
    const outcome = await runFollowUp(renderedVersion.id, text, {
      approvedOpenRouterServerSearch,
      ...(sent.inputs.length ? { inputs: sent.inputs } : {}),
      confirmReplay: reply.confirmReplay,
    })
    if (!outcome.ok || outcome.status === 'cancelled-before-start') reply.restore(sent)
    if (!outcome.ok) {
      if (setupFailure(outcome.message)) setSetupOpen(true)
      if (outcome.reason === 'no-key') setKeyPromptOpen(true)
      else setVariationError(words[outcome.message as keyof typeof words] ?? words.errGeneric)
    }
  }

  const onSendFollowUp = async () => {
    const text = followUpDraft.trim()
    if (!renderedVersion || !text || followUpRunning || running || varying) return
    if (askAiCardId && needsAiSetup(provider, useGraph.getState().settings)) return setSetupOpen(true)
    setVariationError(null)
    if (followUpResearchUnavailable) {
      setVariationError(words.errResearchNoLinkupKey)
      return
    }
    if (followUpUsesOpenRouterWeb && !webSearchReminderDismissed) {
      setWebSearchReminderAction({ kind: 'follow-up', draft, versionId: renderedVersion.id })
      setWebSearchReminderState('open')
      return
    }
    await dispatchFollowUp(draft, followUpUsesOpenRouterWeb)
  }

  return (
    <CardShell
      id={id}
      kind="result"
      selected={!!selected}
      data={data}
    >
      <div className="card-body" ref={bodyWheelGate} onScroll={onBodyScroll}>
        <VersionSwitcher
          versions={versions}
          chosenId={renderedVersionId ?? chosenId}
          selected={!!selected}
          onChoose={(versionId) => output && chooseVersion(output.id, versionId)}
        />
        {(renderedRun || sourceStatus) && (
          <div className="card-meta t-micro">
            {renderedRun && (
              <span className="card-meta__model" title={renderedRun.model}>
                {renderedRun.model === 'default' && renderedRun.provider && renderedRun.provider !== 'openrouter'
                  ? toolName(renderedRun.provider) : modelLabel(renderedRun.model)}
              </span>
            )}
            <SourceChangedBadge
              status={sourceStatus}
              selected={!!selected}
              onDismiss={(signature) => dismissSourceChanges(renderedVersion!.id, signature)}
            />
          </div>
        )}
        <BudgetMarker budget={renderedRun?.contextBudget} label={budgetCardLabel} selected={!!selected} />
        {toolSteps && (
          <RunToolTrail steps={toolSteps} running={resultRunning} selected={!!selected} />
        )}
        {renderedVersion && <CliWork key={renderedVersion.id} workKey={renderedVersion.id} text={chosenText} />}
        <div ref={highlightRootRef} className={`result-highlight-root ${textDragBlock}`}>
          <ResultText html={chosenHtml} hasText={hasText} loading={varying || running} />
          {showFailedRunCallout ? (
            <Callout tone="avoid" className="result-provisional-callout">
              {failureNextStep}
            </Callout>
          ) : showProvisionalCallout ? (
            <OnceToolEnded workKey={renderedVersion!.id}>
              <Callout
                tone={renderedVersion?.provisionalReason === 'failed' ? 'avoid' : 'attention'}
                className="result-provisional-callout"
              >
                {provisionalLabel}
              </Callout>
            </OnceToolEnded>
          ) : null}
          {renderedVersion && followUpThread && (
            <FollowUpThread
              messages={renderedFollowUpMessages}
              copiedMessageId={copiedFollowUpMessageId}
              onResend={onResend}
              onCopy={onCopyFollowUp}
              onTurnIntoNote={onTurnFollowUpIntoNote}
            />
          )}
        </div>
      </div>
      {variationError && !(showFailedRunCallout ? failureNextStep : provisionalLabel).endsWith(variationError) && (
        <Callout tone="avoid" className={`result-provisional-callout ${dragBlock}`}>
          {variationError}
        </Callout>
      )}
      {variationResearchAsking && (
        <Callout tone="attention" className={`result-variation-research reach-note ${dragBlock}`}>
          <span className="reach-note-words">
            {`${words.variationResearchNote} (${words.chainResearchLabel} · ${sourceResearchDepth} · ${researchDepthPrice(sourceResearchDepth)}).`}
          </span>
          <div className="result-variation-research__actions">
            <Button
              variant="quiet"
              size="compact"
              onClick={() => setConfirmVariationDepth(null)}
            >
              {words.cancel}
            </Button>
            <Button
              variant="primary"
              size="compact"
              onClick={() => void runVariation()}
            >
              {words.variationResearchConfirm}
            </Button>
          </div>
        </Callout>
      )}
      <div ref={drop.root} className={`card-foot ${dragBlock}`}>
        <IconButton
          label={copied ? words.copied : words.copy}
          tooltipOpen={copied}
          icon={<Copy aria-hidden="true" />}
          size="compact"
          onClick={onCopy}
          disabled={!hasText}
        />
        <IconButton
          label={words.turnIntoNote}
          icon={<FilePlus2 aria-hidden="true" />}
          size="compact"
          onClick={onTurnIntoNote}
          disabled={!hasText}
        />
        {!overflowVariations && (
          <IconButton
            label={words.makeVariations}
            icon={<GitBranch aria-hidden="true" />}
            size="compact"
            onClick={onMakeVariations}
            disabled={!askAiCardId || varying || running}
          />
        )}
        <IconButton
          data-reply-target={canFollowUp ? 'true' : undefined}
          label={words.followUp}
          icon={<MessageCircle aria-hidden="true" />}
          size="compact"
          onClick={onOpenFollowUp}
          disabled={!canFollowUp}
        />
        {showKeepAction && renderedVersion && (
          <IconButton
            label={words.keepThis}
            tooltip={renderedVersion.accepted ? words.unkeep : words.keepThis}
            icon={<Check aria-hidden="true" />}
            size="compact"
            className="result-foot-keep e-icon-button--go-selected"
            pressed={Boolean(renderedVersion.accepted)}
            onClick={() => output && setVersionAccepted(output.id, renderedVersion.id)}
          />
        )}
        {resultRunning && askAiCardId && (
          <Button
            variant="quiet"
            size="compact"
            onClick={() => cancelAiRun(askAiCardId)}
          >
            {words.cancel}
          </Button>
        )}
        {showContextAction && !overflowContext && (
          <IconButton
            label={words.showWhatAiUsed}
            icon={<Eye aria-hidden="true" />}
            size="compact"
            onClick={() => setContextOpen(true)}
          />
        )}
        {showActionOverflow && (
          <Popover
            open={footActionsOpen}
            onOpenChange={setFootActionsOpen}
            trigger={
              <IconButton
                label={words.moreActions}
                icon={<MoreHorizontal aria-hidden="true" />}
                size="compact"
              />
            }
          >
            <Menu ariaLabel={words.resultActions}>
              {overflowVariations && (
                <MenuItem
                  disabled={!askAiCardId || varying || running}
                  onClick={() => {
                    setFootActionsOpen(false)
                    void onMakeVariations()
                  }}
                >
                  {words.makeVariations}
                </MenuItem>
              )}
              {overflowContext && (
                <MenuItem
                  onClick={() => {
                    setFootActionsOpen(false)
                    setContextOpen(true)
                  }}
                >
                  {words.showWhatAiUsed}
                </MenuItem>
              )}
            </Menu>
          </Popover>
        )}
      </div>
      {renderedVersion && canFollowUp && (selected || Boolean(followUpThread) || draft.inputs.length > 0 || drop.error) && (
        <div className={`followup-ask ${dragBlock}`}>
          <ReplyInputs key={renderedVersion.id} versionId={renderedVersion.id} inputs={draft.inputs}
            provider={provider} model={replyModel} earlier={earlierInputs} selected={!!selected} change={setInputs} error={drop.error} />
          <CliSkillComposer provider={provider} workspaceId={workspaceId} active={!!selected}
            text={followUpDraft} onChange={reply.setText}>
          <div className="followup-compose">
            <TextArea
              ref={followUpInputRef}
              className="followup-input"
              prose
              rows={1}
              placeholder={words.followUpPlaceholder}
              value={followUpDraft}
              onChange={(e) => reply.setText(e.target.value)}
              onClick={preserveCardSelectionOnTextRangeClick}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey && !followUpRunning) {
                  e.preventDefault()
                  void onSendFollowUp()
                }
              }}
            />
            {followUpRunning && (
              <Button
                variant="quiet"
                size="field-mate"
                onClick={() => renderedVersion && cancelFollowUp(renderedVersion.id)}
              >
                {words.stop}
              </Button>
            )}
            <IconButton
              label={words.interjectionSend}
              icon={<ArrowUp aria-hidden="true" />}
              variant="primary"
              size="field-mate"
              className="followup-send"
              onClick={() => void onSendFollowUp()}
              disabled={!followUpDraft.trim() || followUpRunning}
            />
          </div>
          </CliSkillComposer>
        </div>
      )}
      {reply.review && <ReplayReview review={reply.review} />}
      {setupOpen && askAiCardId && <AiSetupDialog fromResult askId={askAiCardId} onClose={() => setSetupOpen(false)} />}
      {webSearchReminderState !== 'closed' && (
        <OpenRouterWebSearchReminderModal
          open={
            webSearchReminderState === 'open'
            && (
              (webSearchReminderAction.kind === 'variation' && sourceEffectiveReach === 'openrouter-web')
              || (webSearchReminderAction.kind === 'follow-up' && followUpUsesOpenRouterWeb)
            )
          }
          confirmLabel={words.openRouterWebSearchRunContinue}
          onConfirm={(neverRemind) => {
            if (neverRemind) setOpenRouterWebSearchReminderDismissed(true)
            if (webSearchReminderAction.kind === 'follow-up') {
              if (webSearchReminderAction.versionId === renderedVersionId) void dispatchFollowUp(webSearchReminderAction.draft, true)
              return
            }
            void runVariation()
          }}
          onOpenSettings={() => setKeyPromptOpen(true)}
          onClose={() => setWebSearchReminderState('exiting')}
          onExited={() =>
            setWebSearchReminderState((current) => (current === 'exiting' ? 'closed' : current))
          }
        />
      )}
      {contextOpen && renderedVersion && (
        <VersionContext version={renderedVersion} onClose={() => setContextOpen(false)} />
      )}
    </CardShell>
  )
}

const ResultText = memo(function ResultText({
  html,
  hasText,
  loading,
}: {
  html: string
  hasText: boolean
  loading: boolean
}) {
  if (hasText) {
    return (
      <>
        <div
          className="result-text markdown e-prose t-prose-m"
          onClick={followCardTextLink}
          dangerouslySetInnerHTML={{ __html: html }}
        />
        {loading && (
          <span className="streaming-dot" role="status" aria-label={words.runningState} />
        )}
      </>
    )
  }

  return (
    <div className="result-text e-prose t-prose-m">
      {loading ? (
        <span className="streaming-dot" role="status" aria-label={words.runningState} />
      ) : (
        <span className="result-empty">{words.resultEmpty}</span>
      )}
    </div>
  )
})

const FollowUpThread = memo(function FollowUpThread({
  messages,
  copiedMessageId,
  onResend,
  onCopy,
  onTurnIntoNote,
}: {
  messages: readonly RenderedFollowUpMessage[]
  copiedMessageId: string | null
  onResend: (input: FollowUpInput) => void
  onCopy: (message: FollowUpMessage) => Promise<void>
  onTurnIntoNote: (message: FollowUpMessage) => void
}) {
  return (
    <div className="followup-thread">
      {messages.map((row) => (
        <FollowUpBubble
          key={row.message.id}
          onResend={onResend}
          {...row}
          copied={copiedMessageId === row.message.id}
          onCopy={onCopy}
          onTurnIntoNote={onTurnIntoNote}
        />
      ))}
    </div>
  )
})
