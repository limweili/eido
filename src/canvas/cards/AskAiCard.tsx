import type { NodeProps } from '@xyflow/react'
import {
  ArrowDown,
  ArrowUp,
  CornerUpLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  FilePlus2,
  Globe,
  Paperclip,
  AtSign,
  Plus,
  RotateCw,
  Route,
  Square,
  X,
} from 'lucide-react'
import { type CSSProperties,
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useGraph } from '../../graph/store'
import {
  buildApprovedPaidPlan,
  cancelAiRun,
  resumeResearchRun,
} from '../../brain/runEngine'
import { chainRunPreview, extraRunCount } from '../../brain/chainStaleness'
import { DEFAULT_MODEL_SLUGS } from '../../brain/models'
import { catalogDisplayName, useOpenRouterCatalog } from '../../brain/openRouterCatalog'
import { resolveCardAiSettings, resolveRoomAiSettings } from '../../brain/cardAiSettings'
import type { AiProvider } from '../../brain/aiProviderTypes'
import { parseCliSkill } from '../../brain/cliSkill'
import { hasAiSetup, needsAiSetup } from '../aiConnectionStatus'
import { AiSetupDialog } from '../AiConnections'
import { AddModButton } from './AddModButton'
import { AiRoleIcon } from '../AiIdentity'
import { AskAvatar } from './AskAvatar'
import { BoardReadingPane } from '../CliWorkPreview'
import { MessageList, MentionText, ReplyLine, ThreadBody } from './AskReplies'
import { markMentions, mentionTags } from './mentionTags'
import { canReply, readingOrder, roomThreads, type RoomReply } from '../../brain/roomReplies'
import type { RoomMessage } from '../../brain/askMode'
import { CliWork, OnceToolEnded, openReplyFile, StopTurn } from '../CliWork'
import { CliSkillComposer } from './CliSkillComposer'
import { changeBoardFolders, useBoardFolders } from '../useBoardFolders'
import { continueDraftList, DraftFiles, useAskDraft } from './AskDraft'
import { AskContextPeek } from '../AskContextPeek'
export { AskContextPeek } from '../AskContextPeek'
import {
  activeVersion,
  MAX_DEBATE_PARTICIPANTS,
  newRoomVersion,
  nextAiModelForRoom,
  readAskV3State,
  roomParticipants,
  seatColors,
  setHoveredDebateNoteId,
  withOwnAi,
} from '../../brain/askMode'
import {
  cancelAskV3Run,
  isAskV3Running,
  isAskV3Stopping,
  runInlineAnswer,
  runInlineChain,
  runInlineChat,
  runInlineDebate,
  subscribeAskV3Running,
} from '../../brain/askV3Runner'
import { hasLeft, renameMentions, roomAddresses, roomMentions, roomReading } from '../../brain/roomMentions'
import { groupInputKey, liveRoomInput, subscribeRoomInput } from '../../brain/roomInput'
import { aiCardDisplayName, publicRoomMessage } from '../../brain/askOutput'
import { newId } from '../../shared/ids'
import { canBeAiConnection, cardIdentityColor, isAiConnection } from '../../graph/aiConnection'
import { cardLabel, cardTextFromBlocks } from '../../graph/graphHelpers'
import { DEFAULT_CHAIN_CONFIRM_THRESHOLD, type ReasoningEffort } from '../../graph/types'
import { isProfileReviewExecution } from '../../shared/profileReviewPolicy'
import { writeTextToClipboard } from '../../shared/clipboardText'
import { linkLocalFiles, localFileTarget, renderMarkdown, rewriteMarkdownProse } from '../../shared/markdown'
import { useAskScroll } from './useAskScroll'
import { useAutoGrow } from '../../shared/useAutoGrow'
import { useFilePicker } from '../../shared/useFilePicker'
import { useUnsentText } from '../../shared/useUnsentText'
import { words } from '../../shared/words'
import {
  Button,
  Callout,
  IconButton,
  Menu,
  MenuItem,
  Popover,
  Segmented,
  Tooltip,
} from '../../ui/primitives'
import { RoomModelPicker, roomModelLabel } from './RoomModelPicker'
import { ChainPreview, CHAIN_RESEARCH_DEPTHS } from '../ChainPreview'
import { OpenRouterWebSearchReminderModal } from '../OpenRouterWebSearchReminderModal'
import {
  setOpenRouterWebSearchReminderDismissed,
  useOpenRouterWebSearchReminderDismissed,
} from '../../ui/openRouterWebSearchReminder'
import { useAskSourcesChanged, useAskChainSummary } from '../graphSelectors'
import { followCardTextLink } from '../cardLinks'
import {
  dragBlockingClass,
  resultPlacementContextFromNodeData,
  useWheelGate,
} from '../cardInteraction'
import { CardShell } from './CardShell'
import {
  cardUsesPaidResearch,
  effectiveCardReach,
} from '../../brain/agenticRun'
import { researchDepthOf } from '../../brain/researchDepth'
import { researchJobOf } from '../../brain/researchJobMeta'
import type { InlineRunOutcome } from '../../brain/askRunSlot'
import {
  composerTransition,
  contextOpen,
  initialComposerState,
  paidJobsFor,
  paidNoticeText,
  runFeedback,
  sameAction,
  type Overlay,
  type PaidAction,
  type RunIntent,
} from './askComposerMachine'

const ReplyProse = memo(function ReplyProse({ id, text, tags }: { id: string; text: string; tags: string }) {
  return <div dir="auto" className="ask-answer-prose markdown e-prose t-prose-s"
    onClick={event => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null
      const target = localFileTarget(link?.getAttribute('href') ?? '')
      if (!link || target === undefined) { followCardTextLink(event); return }
      event.preventDefault()
      event.stopPropagation()
      openReplyFile(id, target, link as HTMLElement)
    }} dangerouslySetInnerHTML={{ __html: markMentions(renderMarkdown(linkLocalFiles(text)), tags) }} />
})

const RESEARCH_DEPTHS = CHAIN_RESEARCH_DEPTHS
type ResearchDepthChoice = (typeof RESEARCH_DEPTHS)[number]['value']

const AddParticipantTrigger = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<'button'> & { tooltip: string }
>(function AddParticipantTrigger({ tooltip, ...props }, ref) {
  return (
    <Tooltip content={tooltip}>
      <button ref={ref} {...props} />
    </Tooltip>
  )
})

function writtenMessageCount(cardId: string): number {
  const meta = useGraph.getState().graph().cardById(cardId)?.meta
  return readAskV3State(meta).versions.reduce((sum, version) => sum + version.messages.length, 0)
}

function lastReplyShowsError(cardId: string): boolean {
  const messages = activeVersion(readAskV3State(useGraph.getState().graph().cardById(cardId)?.meta))?.messages ?? []
  return Boolean(messages[messages.length - 1]?.error)
}

export function AskAiCard({ id, selected, data }: NodeProps) {
  const card = useGraph(useShallow((s) => {
    const found = s.graph().cardById(id)
    if (!found) return undefined
    const { kind, blocks, meta, model, agentic } = found
    return { id, kind, blocks, meta, model, agentic, width: found.size?.width }
  }))
  const incoming = useGraph(useShallow((s) => s.graph().incomingConnections(id)))
  const sources = useGraph(useShallow((s) => s.graph().incomingConnections(id).map((c) => s.graph().cardById(c.from.cardId))))
  const available = incoming.flatMap((wire, i) => {
    const source = sources[i]
    return source && canBeAiConnection(wire, card, source) && !isAiConnection(wire, card, source) ? [{ wire, source }] : []
  })
  const setCardText = useGraph((s) => s.setCardText)
  const setCardReach = useGraph((s) => s.setCardReach)
  const setCardResearchDepth = useGraph((s) => s.setCardResearchDepth)
  const updateAskV3State = useGraph((s) => s.updateAskV3State)
  const createNoteFromAskMessage = useGraph((s) => s.createNoteFromAskMessage)
  const linkupKeyPresent = useGraph((s) => s.linkupKeyPresent)
  const aiSettings = useGraph(useShallow((s) => ({
    provider: s.settings.provider,
    model: s.settings.model,
    models: s.settings.models,
    providerModels: s.settings.providerModels,
    reasoningEffort: s.settings.reasoningEffort,
  })))
  const { provider, model: baseModel, models: modelChoices, reasoningEffort } = useMemo(
    () => resolveCardAiSettings(card, aiSettings), [card, aiSettings],
  )
  const pinnedModels = useGraph((s) => s.settings.recommendedModelCatalog ?? DEFAULT_MODEL_SLUGS)
  const setKeyPromptOpen = useGraph((s) => s.setKeyPromptOpen)
  const runningChain = useGraph((s) =>
    s.graph().runsForCard(id).some((r) => (r.kind ?? 'ask') === 'ask' && r.status === 'running'),
  )

  const subscribeLocalRun = useCallback(
    (listener: () => void) => subscribeAskV3Running(id, listener),
    [id],
  )
  const readLocalRun = useCallback(() => isAskV3Running(id), [id])
  const localRunning = useSyncExternalStore(subscribeLocalRun, readLocalRun, () => false)
  const readStopping = useCallback(() => isAskV3Stopping(id), [id])
  const stopping = useSyncExternalStore(subscribeLocalRun, readStopping, () => false)

  const catalog = useOpenRouterCatalog()
  const chainSummary = useAskChainSummary(id)
  const webSearchReminderDismissed = useOpenRouterWebSearchReminderDismissed()

  const [composer, dispatch] = useReducer(composerTransition, initialComposerState)
  const ideaId = useGraph((s) => s.currentIdeaId)
  const [setupMode, setSetupMode] = useState<'choose' | 'send' | null>(null)
  const sendAfterSetup = useRef<{ ideaId: string | null; prompt: string; provider: AiProvider } | undefined>(undefined)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [measuredWidth, setMeasuredWidth] = useState<number>(card?.width ?? 540)
  const { phase, overlay } = composer
  const error = phase.kind === 'error' ? phase.message : null
  const overlayToggle = (kind: Exclude<Overlay['kind'], 'none' | 'chain' | 'webReminder'>) =>
    (open: boolean) => dispatch(open ? { type: 'open', overlay: { kind } } : { type: 'close', overlay: kind })
  const addMenuOpen = overlay.kind === 'addMenu'
  const addModelPickerOpen = overlay.kind === 'addModelPicker'
  const rosterMenuOpen = overlay.kind === 'roster'
  const peekOpen = contextOpen(overlay)
  const previewMode = overlay.kind === 'chain' ? overlay.mode : null
  const previewOpener = overlay.kind === 'chain' ? overlay.opener : 'route'

  const shellRef = useRef<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const runButtonRef = useRef<HTMLButtonElement | null>(null)
  const globeButtonRef = useRef<HTMLButtonElement | null>(null)
  const contextButtonRef = useRef<HTMLButtonElement | null>(null)
  const routeButtonRef = useRef<HTMLButtonElement | null>(null)
  const filePicker = useFilePicker()
  const addParticipantBtnRef = useRef<HTMLButtonElement | null>(null)
  const previewIgnoreOutsideRefs = useMemo(
    () => [runButtonRef, contextButtonRef, routeButtonRef] as const,
    [],
  )

  const text = card?.blocks ? cardTextFromBlocks(card.blocks) : ''
  const dragBlock = dragBlockingClass(!!selected)
  const stageWheelGate = useWheelGate(!!selected, stageRef)

  const profileReview = isProfileReviewExecution()
  const askState = useMemo(() => readAskV3State(card?.meta, {
    primaryModel: baseModel, pinnedModels, savedModels: modelChoices, provider,
  }), [card?.meta, baseModel, pinnedModels, modelChoices, provider])
  const participants = useMemo(() => card ? roomParticipants({
    cards: sources.filter((source) => !!source), connections: [...incoming],
  }, card, askState, baseModel).map((speaker) => {
    const { model, provider, reasoningEffort } = resolveRoomAiSettings(card, aiSettings, speaker)
    return { ...speaker, model, provider, reasoningEffort }
  }) : [], [askState, baseModel, card, aiSettings, incoming, sources])
  const isGroup = participants.length > 1
  const hasPills = isGroup || !!participants[0]?.noteId
  const colors = useMemo(() => seatColors(participants, id => sources.find(s => s?.id === id), askState.versions),
    [participants, sources, askState.versions])
  const names = askState.names
  const past = useGraph(useShallow(s => (names ?? []).flatMap(n => {
    const found = s.graph().cardById(n.owner)
    return found ? [found] : []
  })))
  const { mentions, reading } = useMemo(() => {
    const addresses = roomAddresses(participants, sources.filter(s => !!s), provider, names)
    const reading = roomReading(participants, addresses, names ?? [], owner => {
      const source = sources.find(s => s?.id === owner) ?? past.find(s => s.id === owner)
      return source && !source.title?.trim() ? aiCardDisplayName(source, sources) : undefined
    })
    const models = participants.map(p => p.provider === 'openrouter' && !p.noteId ? catalogDisplayName(p.model, catalog.byId) : '')
    return { reading, mentions: isGroup ? addresses.map((p, i) => ({
      id: p.id, name: reading.aliases[i], address: p.name, label: roomModelLabel(participants[i].provider, participants[i].model), provider: participants[i].provider,
      displayName: models[i] && models.indexOf(models[i]) === models.lastIndexOf(models[i]) ? models[i] : reading.aliases[i],
      color: colors[i],
    })) : [] }
  }, [participants, colors, sources, isGroup, provider, catalog.byId, names, past])
  const stored = (text: string) => renameMentions(text, reading.to, reading.from)
  const shown = (text: string) => rewriteMarkdownProse(text, prose => renameMentions(prose, reading.from, reading.to))
  const mentioned = (storedText: string) => roomMentions(storedText, reading.known)
  const tagsIn = (text: string, sender?: string) => !isGroup && !names?.length ? '' : mentionTags(text, reading.from, reading.to, reading.aliases,
    sender && reading.aliases[participants.findIndex(p => p.id === sender)])
  const mentionColors = Object.fromEntries(colors.map((color, i) => ['--e-ai-' + i, color])) as CSSProperties
  const primary = participants.find((p) => p.id === 'default') ?? participants[0]
  const soloPrimary = !isGroup && primary?.id === 'default'
  const speakerProvider = primary?.provider ?? provider
  const providerOwnsTools = provider !== 'openrouter' || participants.some((p) => p.provider !== 'openrouter')
  const { workspaceId } = useBoardFolders()
  const agents = useMemo(() => participants.flatMap(p => {
    if (p.provider === 'openrouter') return []
    const source = sources.find(s => s?.id === p.noteId)
    return [{ id: p.id, provider: p.provider, label: aiCardDisplayName(source, sources) ?? roomModelLabel(p.provider, p.model) }]
  }), [participants, sources])
  const currentModel = isGroup ? baseModel : participants[0]?.model || baseModel
  const version = activeVersion(askState)
  const { messages, held, links } = useMemo(() => {
    const board = { cards: sources.filter((c) => !!c) }
    const sent = version?.messages.map((m) => publicRoomMessage(m, board, participants)) ?? []
    const everyone = (names ?? []).map(n => ({ id: n.owner, name: n.name }))
    return { ...readingOrder(sent, m => new Set([reading.known, everyone].flatMap(who => [...roomMentions(m.text, who).targets]))), links: roomThreads(sent) }
  }, [version, sources, participants, reading, names])
  const [threadId, setThreadId] = useState<string>()
  const threadOpener = useRef<HTMLElement | null>(null)
  const thread = threadId ? links.threads.get(threadId) : undefined
  const closeThread = useCallback(() => {
    setThreadId(undefined)
    dispatch({ type: 'dismissPaid' })
    dispatch({ type: 'clearError' })
  }, [])
  useEffect(() => { if (threadId && !thread) closeThread() }, [threadId, thread, closeThread])
  const reply = useAskDraft(ideaId, id, thread?.[0].id, links.threads)
  const { text: activeDraft } = reply.draft
  const setDraft = reply.setText
  const chosenReply = reply.draft.replyTo && links.byId.has(reply.draft.replyTo.id) ? reply.draft.replyTo : undefined
  const replyTo = chosenReply ?? (thread ? { id: thread[0].id } : undefined)
  const parent = replyTo && links.byId.get(replyTo.id)
  const lastMentions = useRef(mentions)
  useEffect(() => {
    const before = lastMentions.current
    lastMentions.current = mentions
    const now = (id: string) => mentions.find(m => m.id === id)?.name
    const gone = before.filter(m => participants.length && !participants.some(p => p.id === m.id))
    const moved = before.filter(m => now(m.id) && now(m.id) !== m.name)
    if (gone.length || moved.length) reply.rename(text => renameMentions(
      gone.reduce((left, m) => left.replace(new RegExp('(^|\\s)@' + m.name + '(?![\\p{L}\\p{N}_-])[ \\t]*', 'giu'), '$1'), text),
      moved.map(m => m.name), moved.map(m => now(m.id)!)))
  }, [mentions])
  const { skillChoice } = reply.draft
  const skill = parseCliSkill(activeDraft)
  const chosenAgent = skillChoice?.name === skill?.name
    ? agents.find(agent => agent.id === skillChoice?.agentId) : undefined
  const skillTarget = isGroup && skill ? chosenAgent ?? (agents.length === 1 ? agents[0] : undefined) : undefined
  useEffect(() => {
    if (skillChoice && !chosenAgent) reply.setSkillChoice(undefined)
  }, [skill?.name, chosenAgent?.id, skillChoice])
  const stale = useAskSourcesChanged(id)
  useEffect(() => () => setHoveredDebateNoteId(null), [id, rosterMenuOpen])
  const composerInputRef = useAutoGrow(activeDraft, false, { skipWhileFocused: false })
  useEffect(() => {
    dispatch({ type: 'reminderInputsChanged' })
  }, [linkupKeyPresent, providerOwnsTools])

  useEffect(() => {
    if (!copiedId) return
    const timer = window.setTimeout(() => setCopiedId(null), 1300)
    return () => window.clearTimeout(timer)
  }, [copiedId])

  useEffect(() => {
    const el = shellRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const update = (w: number) => {
      if (Number.isFinite(w) && w > 0) setMeasuredWidth(w)
    }
    update(el.offsetWidth)
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      const borderBox = Array.isArray(entry.borderBoxSize)
        ? entry.borderBoxSize[0]
        : entry.borderBoxSize
      update(borderBox?.inlineSize ?? el.offsetWidth)
    })
    observer.observe(el, { box: 'border-box' })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!soloPrimary) setSetupMode(null)
  }, [soloPrimary])

  const running = localRunning || runningChain
  const liveReplyId = localRunning && !stopping && version
    ? isGroup ? groupInputKey(id, version.id) : messages[messages.length - 1]?.id
    : undefined
  const liveInput = useSyncExternalStore(subscribeRoomInput, () => liveRoomInput(liveReplyId), () => undefined)
  const [sending, setSending] = useState<{ workKey: string; id: string; text: string }>()
  useUnsentText(sending ? [sending.text] : [])
  const pendingInput = sending && sending.workKey === liveReplyId ? sending : undefined
  const canSteer = liveInput && !reply.draft.attachments.length && !reply.draft.loading
    && !!activeDraft.trim() && !activeDraft.trimStart().startsWith('/')
  const sendWhileWorking = async () => {
    if (!liveInput || !canSteer || !liveReplyId || pendingInput) return
    if (isGroup && !groupTargets(stored(activeDraft))) return
    dispatch({ type: 'clearError' })
    const message = { id: newId('user'), text: stored(activeDraft.trim()), ...(replyTo ? { replyTo } : {}) }
    const restore = reply.take()
    setSending({ ...message, workKey: liveReplyId })
    try {
      const result = await liveInput(message)
      if (result !== 'accepted' && useGraph.getState().currentIdeaId === ideaId) {
        const reason = result === 'uncertain' ? words.cliInputUnconfirmed : words.cliInputLater
        const keep = composerInputRef.current?.value
        restore()
        dispatch({ type: 'fail', message: keep ? reason + ' “' + shown(message.text) + '”' : reason })
      }
    } finally {
      setSending(current => current?.id === message.id ? undefined : current)
    }
  }
  const scroll = useAskScroll(stageRef, version?.id, running, messages[messages.length - 1])
  const multipleAuthors = useMemo(() => {
    const first = messages.find(m => m.role !== 'user' && m.provider && m.model)
    return first && messages.some(m => m.role !== 'user' && m.provider && m.model &&
      (m.provider !== first.provider || m.model !== first.model))
  }, [messages])
  useEffect(() => {
    const pending = sendAfterSetup.current
    if (!pending || setupMode) return
    sendAfterSetup.current = undefined
    if (card && soloPrimary && !running && !messages.length && pending.ideaId === ideaId &&
      pending.prompt === activeDraft && pending.provider === provider) void onPrimaryAction()
  })

  if (!card) return null

  const displayModelName = (slug: string | undefined, owner = provider) => {
    if (!slug) return words.none
    return owner === 'openrouter'
      ? catalogDisplayName(slug, catalog.byId)
      : roomModelLabel(owner, slug)
  }

  const agentic = card.agentic === true
  const effectiveReach = providerOwnsTools ? 'provider-owned' : effectiveCardReach(card, { provider, linkupKeyPresent })
  const usesPaidResearch = effectiveReach === 'linkup-research'
  const researchNeedsLinkupKey = effectiveReach === 'research-unavailable'
  const reach: 'off' | 'web' | 'research' = !agentic
    ? 'off'
    : (usesPaidResearch || researchNeedsLinkupKey)
      ? 'research'
      : 'web'
  const reachWord = reach === 'research' ? 'Research' : reach === 'web' ? 'Web on' : 'Web'
  const paidConfirm = phase.kind === 'confirmPaid' && usesPaidResearch && !running ? phase : null
  const roomFull = participants.length >= MAX_DEBATE_PARTICIPANTS
  const researchDepth = researchDepthOf(card)
  const researchJob = researchJobOf(card)
  const canResume = usesPaidResearch && !running && researchJob !== null

  const handleCopyText = async (copyKey: string, content: string) => {
    if (await writeTextToClipboard(content)) {
      setCopiedId(copyKey)
    }
  }

  const handleTurnIntoNote = (content: string, title?: string) => {
    createNoteFromAskMessage(id, content, title)
  }

  const firstQuestion = messages.find((m) => m.role === 'user')
  const firstPrompt = firstQuestion?.text
  const rerunHint = 'Rerun the first question' +
    (firstQuestion?.attachmentNames?.length ? ' without attachments' : '') +
    (agents.length ? '. Earlier file edits remain.' : '')
  const firstSkillTarget = firstPrompt && parseCliSkill(firstPrompt)
    ? agents.find(agent => agent.id === messages.find(m => m.role === 'speaker')?.participantId)
    : undefined
  const hasMessages = messages.length > 0
  const hasVersions = askState.versions.length > 1
  const changeVersion = (versionId?: string) => {
    if (versionId && versionId === version?.id) return
    closeThread()
    reply.clear()
    dispatch({ type: 'dismissPaid' })
    if (!versionId) composerInputRef.current?.focus()
    updateAskV3State(id, (current) => {
      if (versionId) return { ...current, activeVersionId: versionId }
      const next = newRoomVersion(current)
      return { ...current, versions: [...current.versions, next], activeVersionId: next.id }
    })
  }
  const addStandalone = (model: string, owner = provider, effort: ReasoningEffort = reasoningEffort) => {
    dispatch({ type: 'close', overlay: 'addMenu' })
    dispatch({ type: 'close', overlay: 'addModelPicker' })
    if (roomFull) return
    updateAskV3State(id, (current) => {
      const room = participants.some(p => p.id === 'default') ? withOwnAi(current, baseModel) : current
      return { ...room, standaloneParticipants: [
        ...room.standaloneParticipants, { id: newId('seat'), model, provider: owner, reasoningEffort: effort },
      ] }
    })
  }
  const addLabel = roomFull ? 'Attach images or PDFs' : 'Add files or AI'
  const focusDraft = () => composerInputRef.current?.focus({ preventScroll: true })
  const addControl = (
    <>
      <input hidden type="file" ref={filePicker.input} multiple accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (files.length) void reply.addFiles(files)
          focusDraft()
        }} />
      <Popover open={addMenuOpen} onOpenChange={overlayToggle('addMenu')}
        side="top" returnFocusRef={addParticipantBtnRef}
        trigger={
          <AddParticipantTrigger ref={addParticipantBtnRef} type="button" aria-label={addLabel} tooltip={addLabel}
            className="ask-add-participant-btn" onPointerDown={(e) => e.stopPropagation()}>
            <Plus size={14} aria-hidden="true" />
          </AddParticipantTrigger>
        }
      >
        <Menu ariaLabel={addLabel} className="ask-add-menu">
          <div className="ask-add-menu__group">
            <MenuItem onClick={() => {
              dispatch({ type: 'close', overlay: 'addMenu' })
              filePicker.open()
            }}>
              <span className="ask-add-menu__icon" aria-hidden="true"><Paperclip size={14} /></span>
              <span className="ask-add-menu__label">Attach images or PDFs</span>
            </MenuItem>
            {roomFull && <div className="t-hint">{words.askRoomFull}</div>}
          </div>
          {!roomFull && <div className="ask-add-menu__group" role="group" aria-label="Add AI model">
            <div className="t-micro" aria-hidden="true">Add AI model</div>
            {(provider === 'openrouter' ? pinnedModels : modelChoices).map((model) => (
              <MenuItem key={model} disabled={profileReview} onClick={() => addStandalone(model)}>
                <span className="ask-add-menu__icon" aria-hidden="true"><AiRoleIcon provider={provider} size={14} /></span>
                <span className="ask-add-menu__label ask-add-menu__label--wrap">{displayModelName(model)}</span>
              </MenuItem>
            ))}
            <MenuItem className="ask-add-menu__browse" disabled={profileReview} onClick={() => {
              dispatch({ type: 'open', overlay: { kind: 'addModelPicker' } })
            }}>
              <span className="ask-add-menu__label">Browse all models</span>
              <ChevronRight size={14} aria-hidden="true" />
            </MenuItem>
          </div>}
          {!roomFull && !running && available.length > 0 && <div className="ask-add-menu__group" role="group" aria-label="Add connected Card">
            <div className="t-micro" aria-hidden="true">Add connected Card</div>
            {available.map(({ wire, source }) => (
              <MenuItem key={wire.id} onClick={() => {
                dispatch({ type: 'close', overlay: 'addMenu' })
                if (roomFull) return
                const state = useGraph.getState()
                const nextModel = nextAiModelForRoom(state, card, {
                  primaryModel: baseModel,
                  pinnedModels,
                  savedModels: modelChoices,
                  provider,
                })
                state.setConnectionAsAi(wire.id, nextModel, provider, reasoningEffort)
              }}>
                <span className="ask-add-menu__icon" aria-hidden="true">
                  <span className="ask-roster-dots__dot" style={{ background: cardIdentityColor(source) }} />
                </span>
                <span className="ask-add-menu__label">{aiCardDisplayName(source, sources) ?? cardLabel(source)}</span>
              </MenuItem>
            ))}
          </div>}
        </Menu>
      </Popover>
      <RoomModelPicker cardId={id} adding ariaLabel="Models" onSelect={addStandalone}
        disabled={profileReview} open={addModelPickerOpen}
        onOpenChange={overlayToggle('addModelPicker')} externalAnchorRef={addParticipantBtnRef} hideTrigger />
    </>
  )

  const roomOptions = {
    onSetup: (owner: AiProvider) => {
      if (!hasAiSetup() || !soloPrimary || owner !== provider) setKeyPromptOpen(true, owner === 'openrouter' ? 'keys' : 'ai')
      else setSetupMode('choose')
    },
  }

  const reportOutcome = (outcome: InlineRunOutcome, writtenBefore: number) => {
    if (outcome === 'workspace-unavailable' && ideaId) void changeBoardFolders(ideaId, { kind: 'load' })
    const feedback = runFeedback(outcome, writtenMessageCount(id) > writtenBefore, lastReplyShowsError(id))
    if (feedback.error) {
      dispatch({ type: 'fail', message: feedback.error === 'busy' ? words.askRunBusy
        : feedback.error === 'workspace' ? words.cliFolderUnavailable : words.errGeneric })
    }
    return feedback
  }

  const startRun = async (intent: RunIntent) => {
    dispatch({ type: 'close', overlay: 'chain' })
    dispatch({ type: 'clearError' })
    const rerun = intent.kind === 'rerun' || (intent.kind === 'chain' && hasMessages)
    const typed = rerun ? '' : stored(activeDraft.trim())
    const prompt = rerun ? firstPrompt ?? 'Synthesise the connected notes.' : typed || (reply.draft.attachments.length ? '' : text.trim())
    const restoreDraft = !rerun ? reply.take() : undefined
    const writtenBefore = writtenMessageCount(id)
    const approvedPaidPlan = intent.plan
    let answered = false
    let setupRequested = false
    let wasWritten = false
    const stopWatching = useGraph.subscribe(() => { wasWritten ||= writtenMessageCount(id) > writtenBefore })
    const options = {
      ...roomOptions,
      attachments: rerun ? undefined : reply.draft.attachments,
      replyTo: rerun ? undefined : replyTo,
      onSetup: (owner: AiProvider) => {
        setupRequested = true
        roomOptions.onSetup(owner)
      },
    }
    try {
      let outcome: InlineRunOutcome
      if (isGroup) {
        outcome = await runInlineDebate(id, {
          ...options, userMessage: prompt, newVersion: rerun, approvedPaidPlan,
          participantId: (rerun ? firstSkillTarget : skillTarget)?.id,
          onFirstReply: () => { answered = true },
        })
      } else if (hasMessages && !rerun) {
        outcome = await runInlineChat(id, prompt, currentModel, approvedPaidPlan, options)
      } else {
        if (prompt) setCardText(id, prompt)
        const newVersion = rerun || !version
        const everything = intent.kind === 'chain' && intent.everything
        outcome = askState.mode === 'answer'
          ? await runInlineChain(id, { ...options, everything, approvedPaidPlan, targetPrompt: prompt, targetModel: currentModel, newVersion })
          : await runInlineAnswer(id, prompt, currentModel, { ...options, approvedPaidPlan, newVersion })
      }
      const feedback = reportOutcome(outcome, writtenBefore)
      const isUnsent = outcome === 'canceled' && !wasWritten
      if (!rerun && !answered && (feedback.restoreDraft || setupRequested || isUnsent)) restoreDraft?.()
    } catch {
      if (!rerun && !answered) restoreDraft?.()
      dispatch({ type: 'fail', message: words.errGeneric })
    } finally {
      stopWatching()
    }
  }

  const addMention = (name = '') => {
    dispatch({ type: 'clearError' })
    const draft = activeDraft.trimEnd()
    const partial = /(?:^|\s)@[\p{L}\p{N}_-]*$/u.exec(draft)
    const replace = partial && !mentions.some(p => '@' + p.name.toLowerCase() === partial[0].trim().toLowerCase())
      && partial[0].trim().toLowerCase() !== '@all'
    const before = replace ? draft.slice(0, partial.index).trimEnd() : draft
    if (name && partial?.[0].trim().toLowerCase() === '@' + name.toLowerCase()) {
      focusDraft()
      return
    }
    const next = (before ? before + ' ' : '') + '@' + name + (name ? ' ' : '')
    setDraft(next)
    focusDraft()
  }

  const runOrRemindOpenRouterWebSearch = async (intent: RunIntent) => {
    const usesOpenRouterSearch = Object.values(intent.plan?.steps ?? {}).some(
      (step) => step.reach === 'openrouter-web',
    )
    if (usesOpenRouterSearch && !webSearchReminderDismissed) {
      dispatch({ type: 'open', overlay: { kind: 'webReminder', phase: 'open', then: { kind: 'run', intent } } })
      return
    }
    await startRun(intent)
  }

  const onResearchDepth = (depth: ResearchDepthChoice) => {
    setCardResearchDepth(id, depth)
  }

  const onResume = async () => {
    dispatch({ type: 'dismissPaid' })
    dispatch({ type: 'clearError' })
    const outcome = await resumeResearchRun(id, {
      resultPlacementContext: resultPlacementContextFromNodeData(data),
    })
    if (!outcome.ok) {
      dispatch({ type: 'fail', message: words[outcome.message as keyof typeof words] ?? words.errGeneric })
    }
  }

  const groupTargets = (draft: string, rerun = false) => {
    const { targets, unknown } = mentioned(draft)
    const left = [...unknown].find(name => hasLeft(name, names))
    if (targets.size && (!unknown.size || (rerun && [...unknown].every(name => hasLeft(name, names))))) return [...targets]
    if (!isGroup && !left) return []
    if (!unknown.size && !/(?:^|\s)@$/.test(draft) && draft.trim() && !rerun) return addMention()
    dispatch({ type: 'fail', message: left
      ? shown('@' + left).slice(1) + ' is no longer in this chat. Add it again, or ask someone else.'
      : unknown.size
      ? 'Choose a name from this chat. Unknown mention @' + [...unknown][0] + '.'
      : 'Mention someone with @ or use @all to ask everyone.' })
    focusDraft()
  }

  const admit = (action: PaidAction) => {
    if (!soloPrimary) {
      const settings = useGraph.getState().settings
      const recipients = action.kind === 'participant'
        ? participants.filter((p) => p.id === action.participantId)
        : action.kind === 'mentions' ? participants.filter(p => action.ids.includes(p.id)) : participants
      const unavailable = recipients.find((p) => needsAiSetup(p.provider, settings))
      if (unavailable) {
        dispatch({ type: 'dismissPaid' })
        setKeyPromptOpen(true, unavailable.provider === 'openrouter' ? 'keys' : 'ai')
        return false
      }
    }
    if (researchNeedsLinkupKey) {
      dispatch({ type: 'fail', message: words.errResearchNoLinkupKey })
      return false
    }
    if (canResume) {
      dispatch({ type: 'fail', message: 'Resume the pending research job first.' })
      return false
    }
    if (!usesPaidResearch) {
      dispatch({ type: 'dismissPaid' })
      return true
    }
    if (!paidConfirm || !sameAction(paidConfirm.action, action)) {
      dispatch({ type: 'requestPaid', action, jobs: paidJobsFor(action, participants.length) })
      return false
    }
    dispatch({ type: 'confirmPaid' })
    return true
  }
  const onPrimaryAction = async (rerun = false) => {
    if (running) {
      dispatch({ type: 'dismissPaid' })
      cancelAskV3Run(id)
      cancelAiRun(id)
      return
    }
    dispatch({ type: 'clearError' })
    if (!rerun && !canSubmitPrimary) return
    if (soloPrimary && needsAiSetup(provider, useGraph.getState().settings)) {
      dispatch({ type: 'dismissPaid' })
      setSetupMode(hasMessages || rerun ? 'choose' : 'send')
      return
    }
    if (isGroup && agents.length && parseCliSkill(rerun ? firstPrompt ?? '' : activeDraft) && !(rerun ? firstSkillTarget : skillTarget)) {
      dispatch({ type: 'fail', message: words.cliSkillSolo })
      return
    }
    let stepIds = [id]
    if (!isGroup && askState.mode === 'answer' && (!hasMessages || rerun)) {
      const store = useGraph.getState()
      const board = store.snapshot()
      const paidResearch = {
        provider: store.settings.provider,
        linkupKey: store.settings.linkupKey,
        linkupKeyPresent: store.linkupKeyPresent,
      }
      const statuses = chainRunPreview(board, id, { paidResearch, rerunTarget: true })
      stepIds = statuses.filter((status) => status.willRun).map((status) => status.step.cardId)
      const threshold = store.settings.chainConfirmThreshold ?? DEFAULT_CHAIN_CONFIRM_THRESHOLD
      const paid = statuses.some((status) => status.willRun &&
        cardUsesPaidResearch(store.graph().cardById(status.step.cardId), paidResearch))
      if (statuses.length > 1 && (extraRunCount(statuses, id) > threshold || paid)) {
        dispatch({ type: 'open', overlay: { kind: 'chain', mode: 'gate', opener: 'run', contextOnTop: false } })
        return
      }
    }
    const kind = rerun ? 'rerun' : 'send'
    const target = rerun ? firstSkillTarget : skillTarget
    let action: PaidAction = target ? { kind: 'participant', participantId: target.id } : { kind }
    if (!target) {
      const ids = groupTargets(rerun ? firstPrompt ?? '' : stored(activeDraft), rerun)
      if (!ids) return
      if (isGroup) action = { kind: 'mentions', ids, rerun }
    }
    if (!admit(action)) return
    if (!webSearchReminderDismissed && (effectiveReach === 'openrouter-web' || stepIds.length > 1)) {
      const store = useGraph.getState()
      const plan = buildApprovedPaidPlan(store.snapshot(), stepIds, store.settings, store.currentIdeaId)
      await runOrRemindOpenRouterWebSearch({ kind, plan })
      return
    }
    await startRun({ kind })
  }

  const selectedMentions = isGroup ? mentioned(stored(activeDraft)).targets : undefined
  const faceLimit = measuredWidth >= 620 ? 5 : measuredWidth >= 460 ? 4 : measuredWidth >= 380 ? 3 : 2
  const visibleCount = participants.length > faceLimit ? faceLimit - 1 : participants.length
  const visible = participants.slice(0, visibleCount)
  const target = skillTarget && participants.find(p => p.id === skillTarget.id)
  if (target && !visible.includes(target)) visible[visible.length - 1] = target
  const hidden = participants.filter(p => !visible.includes(p))
  const focusConnectedCard = (cardId: string) => {
    dispatch({ type: 'close', overlay: 'roster' })
    setHoveredDebateNoteId(null)
    const state = useGraph.getState()
    if (!state.graph().cardById(cardId)) return
    state.setActiveTool('select')
    state.requestCardFocus(cardId)
  }
  const renderFace = (participant: typeof participants[number]) => {
    const index = participants.indexOf(participant)
    const source = sources.find((s) => s?.id === participant.noteId)
    const model = displayModelName(participant.model, participant.provider)
    const name = aiCardDisplayName(source, sources) ?? model
    const handle = mentions[index]?.displayName ?? name
    const color = colors[index]
    const speaking = messages.some((m) => m.streaming && 'participantId' in m && m.participantId === participant.id)
    const chooseRecipient = () => {
      dispatch({ type: 'close', overlay: 'roster' })
      setHoveredDebateNoteId(null)
      if (isGroup) addMention(mentions[index]?.name)
      else if (participant.noteId) focusConnectedCard(participant.noteId)
    }
    return (
      <div data-mentioned={selectedMentions?.has(participant.id) || undefined} data-skill-target={skillTarget?.id === participant.id || undefined} className={`ask-face ${speaking ? 'speaking' : ''}`}
        key={participant.id}
        style={{ '--card-header-color': color } as React.CSSProperties}
        onPointerEnter={() => setHoveredDebateNoteId(participant.noteId ?? null)}
        onPointerLeave={() => setHoveredDebateNoteId(null)}>
        <Tooltip content={model}><button type="button" className="ask-face-trigger"
          aria-label={name} disabled={running && !liveInput} onClick={chooseRecipient}>
          <AskAvatar provider={participant.provider} color={color} showLabel>
            <AtSign size={10} aria-hidden="true" />
          </AskAvatar>
          <span className="ask-face-name">{participant.noteId || skillTarget?.id === participant.id ? name : handle}</span>
        </button></Tooltip>
        <RoomModelPicker cardId={id} participant={participant}
          ariaLabel={participant.id === 'default' ? 'Model' : `Model for ${name}`}
          triggerTitle="Change model" triggerContent={<span className="ask-face-picker-label">{model}</span>}
          className="ask-participant-model" disabled={running || profileReview} />
        <Tooltip content={participant.noteId ? 'Remove AI. The Card stays connected.' : 'Remove AI'}>
          <button type="button" className="ask-face-remove" aria-label={'Remove ' + name} onClick={() => useGraph.getState().removeAskParticipant(id, participant.id)}>
            <X size={11} aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
    )
  }
  const canSubmitPrimary = running || (!reply.draft.loading && (
    !!activeDraft.trim() || !!reply.draft.attachments.length || (!version && !isGroup && !!(text.trim() || incoming.length))
  ))
  const primaryTooltip = stopping ? words.askStopping : running ? 'Stop' : skillTarget ? 'Send to ' + skillTarget.label : 'Send'
  const primaryIcon = running ? <Square fill="currentColor" aria-hidden="true" /> : <ArrowUp aria-hidden="true" />
  const previewOpen = previewMode !== null

  const author = (message: RoomMessage) => {
    if (message.role === 'user') return 'You'
    const noteId = message.role === 'speaker' ? message.noteId : undefined
    const card = noteId && (sources.find(s => s?.id === noteId) ?? past.find(s => s.id === noteId))
    if (card) return aiCardDisplayName(card, sources) ?? ''
    const model = displayModelName(message.model, message.provider ?? provider)
    const seat = participants.findIndex(p => p.id === message.participantId)
    if (seat >= 0 && (participants[seat].provider !== message.provider
      || (message.provider === 'openrouter' && participants[seat].model !== message.model))) return model
    if (mentions[seat]) return mentions[seat].displayName
    const former = names?.filter(n => n.owner === (noteId ?? message.participantId)).pop()?.name
    return former && (message.provider !== 'openrouter' || noteId || mentions.some(m => m.displayName === model)) ? former
      : message.role === 'speaker' && message.noteTitle || model
  }
  const startReply = (message: RoomMessage, link: RoomReply) => {
    const person = mentions.find(p => p.id === message.participantId && p.provider === message.provider)
    const draft = reply.draft.autoMention === activeDraft ? '' : activeDraft
    const prefix = person && !mentioned(stored(draft)).targets.size && !draft.trimStart().startsWith('/')
      ? '@' + person.name + ' ' : ''
    reply.setReplyTo(link, prefix)
    window.getSelection()?.removeAllRanges()
    dispatch({ type: 'clearError' })
    focusDraft()
  }
  const onInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Escape' && reply.draft.replyTo) {
      event.preventDefault()
      event.stopPropagation()
      reply.setReplyTo()
      return
    }
    if (event.shiftKey) return continueDraftList(event, setDraft)
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      if (!running) void onPrimaryAction()
      else if (canSteer) void sendWhileWorking()
    }
  }

  const heldLine = (msg: RoomMessage, next: RoomMessage | undefined) => {
    const waiting = held.get(msg.id)
    if (!waiting || (next && held.get(next.id)?.on.join() === waiting.on.join())) return null
    if (!waiting.on.length) return running && !waiting.over ? null : <span className="t-hint">Not answered</span>
    const people = waiting.on.flatMap(target => {
      const at = participants.findIndex(p => p.id === target)
      const source = sources.find(s => s && s.id === participants[at]?.noteId)
      return (source && aiCardDisplayName(source, sources)) ?? mentions[at]?.displayName ?? []
    })
    return <span className="t-hint" role="status">Waiting for {people.join(' and ')}</span>
  }

  const renderMessage = (msg: RoomMessage, index: number, inThread: boolean) => {
    const source = msg.replyTo && links.roots.get(msg.id) !== msg.id ? links.byId.get(msg.replyTo.id) : undefined
    const peer = source && source.role !== 'user'
    const rootId = links.roots.get(msg.id)
    const group = rootId ? links.threads.get(rootId) : undefined
    const related = !inThread && canReply(msg) && group?.slice(1).some(m => m.role === 'user' || m.replyTo?.id !== rootId)
      ? group : undefined
    const replies = related ? related.length === 2 ? '1 reply' : (related.length - 1) + ' replies' : ''
    const participantsInThread = related ? [...new Set(related.slice(1).map(m => m.participantId))]
      .map(id => mentions.find(m => m.id === id)).filter(m => !!m) : []
    const count = related ? <Button variant="ghost" size="inline" className="ask-thread-link"
      aria-label={'View thread · ' + replies}
      onClick={event => {
        threadOpener.current = event.currentTarget
        setThreadId(rootId)
        dispatch({ type: 'dismissPaid' })
        dispatch({ type: 'clearError' })
      }}>
      {participantsInThread.length > 0 && <span className="ask-working__stack">
        {participantsInThread.slice(0, 3).map(p => <AskAvatar key={p.id} {...p} />)}
      </span>}
      {replies}
    </Button> : null
    const list = inThread ? threadMessages : messages
    const prior = list?.[index - 1]
    const parentLine = source && msg.replyTo && (msg.role === 'user' || peer ||
      (prior?.id !== source.id && prior?.replyTo?.id !== source.id))
      ? <ReplyLine parent={source} link={msg.replyTo} author={author(source)} show={shown} /> : null
    const replyAction = canReply(msg) && (!thread || inThread) && (
      <IconButton label="Reply" tooltip="Reply" icon={<CornerUpLeft />} variant="ghost" size="inline"
        onClick={() => startReply(msg, { id: msg.id })} />
    )
    if (msg.role === 'user') {
      const fileNames = Array.isArray(msg.attachmentNames)
        ? msg.attachmentNames.filter(name => typeof name === 'string').join(' · ') : ''
      const receipt = fileNames
        ? <div className="ask-sent-files t-hint" title={fileNames}>{fileNames}</div> : null
      if (!msg.text && !receipt) return null
      return <div key={msg.id} data-message={msg.id} tabIndex={-1} role="listitem" aria-label="You" className="ask-msg ask-msg--user" data-waiting={!!held.get(msg.id)?.on.length || undefined}>
        {receipt}
        {msg.text && <div className="ask-question">
          {replyAction && <span className="ask-user-reply">{replyAction}</span>}
          {index === 0
            ? <AskAnswerPrompt versionId={version!.id} prompt={shown(msg.text)} tags={tagsIn(msg.text)} dragBlock={dragBlock} />
            : <div className="ask-user-bubble t-prose-s" dir="auto">{parentLine}<MentionText text={shown(msg.text)} tags={tagsIn(msg.text)} /></div>}
        </div>}
        {heldLine(msg, list?.[index + 1])}
        {count}
      </div>
    }
    const model = displayModelName(msg.model, msg.provider ?? provider)
    const name = author(msg)
    const seat = msg.participantId ? participants.findIndex(p => p.id === msg.participantId) : -1
    const color = seat >= 0 ? colors[seat]
      : (msg.role === 'speaker' && msg.noteColor) || 'var(--e-ink)'
    const showAuthor = isGroup || msg.role === 'speaker' || (msg.provider && msg.model &&
      (multipleAuthors || msg.provider !== speakerProvider || msg.model !== currentModel))
    const answer = msg.text && <ReplyProse id={msg.id} text={shown(msg.text)} tags={tagsIn(msg.text, msg.participantId ?? 'default')} />
    const copyLabel = copiedId === msg.id ? 'Copied' : 'Copy'
    const resend = !isGroup && !running && (msg.error || msg.provisional) && index === messages.length - 1
      && prior?.role === 'user' && !prior.attachmentNames?.length && !activeDraft ? prior.text : undefined
    return (
      <div key={msg.id} data-message={msg.id} tabIndex={-1} role="listitem" aria-label={name} className={`ask-msg ask-msg--assistant${showAuthor ? ' ask-msg--named' : ''}`}>
        {showAuthor && (
          <div className="ask-speaker-head">
            {(isGroup || msg.role === 'speaker') && (msg.provider
              ? <AskAvatar provider={msg.provider} color={color} showLabel />
              : <span className="ask-avatar" style={{ background: color }}>{name.charAt(0).toUpperCase()}</span>)}
            {model === name ? <span className="ask-speaker-name">{name}</span>
              : <Tooltip content={model}><span className="ask-speaker-name">{name}</span></Tooltip>}
          </div>
        )}
        {parentLine}
        {msg.streaming && isGroup && msg.replyTo && !stopping && <StopTurn workKey={msg.id} name={name} />}
        {inThread && !msg.streaming ? answer : <CliWork workKey={msg.id} name={name} color={isGroup || msg.role === 'speaker' ? color : undefined} ideaId={ideaId} files={msg.workFiles} text={msg.streaming || msg.provisional ? '' : msg.text}>{answer}</CliWork>}
        {msg.streaming && (
          <span
            className="streaming-dot"
            role="status"
            aria-label="Running"
            style={isGroup || msg.role === 'speaker' ? { background: color } : undefined}
          />
        )}
        {!msg.streaming && (msg.error || msg.provisional || inThread) && <OnceToolEnded workKey={msg.id} panel={!inThread}>
          {msg.error ? <Callout tone="avoid" className="card-run-callout">{msg.error}</Callout>
            : msg.provisional && <span className="t-hint">{words.followUpStopped}</span>}
        </OnceToolEnded>}
        {resend && <Button variant="quiet" size="compact" className="ask-resend" onClick={() => { setDraft(shown(resend)); focusDraft() }}>Edit and resend</Button>}
        {count}
        {!msg.streaming && !msg.provisional && !msg.error && msg.text.trim() && (
          <div className="ask-msg-actions">
            {replyAction}
            <IconButton label={copyLabel} tooltip={copyLabel} icon={copiedId === msg.id ? <Check /> : <Copy />} variant="ghost" size="inline"
              onClick={() => void handleCopyText(msg.id, shown(msg.text))} />
            <IconButton label="Create note" tooltip="Create note" icon={<FilePlus2 />} variant="ghost" size="inline"
              onClick={() => handleTurnIntoNote(msg.text, msg.role === 'speaker' ? name : undefined)} />
          </div>
        )}
      </div>
    )
  }

  const composerDock = (
    <div className="ask-composer-dock">
      {!thread && scroll.away && <IconButton className={`ask-latest ${dragBlock}`} label="Jump to latest" tooltip="Jump to latest"
        icon={<ArrowDown />} size="compact" onClick={() => {
          scroll.jump()
          composerInputRef.current?.focus({ preventScroll: true })
        }} />}
      {error && <Callout tone="avoid" className="card-run-callout">{error}</Callout>}
      {paidConfirm && (
        <Callout tone="attention" className="card-run-callout web-reach-note reach-note" tabIndex={0}>
          <span className="web-reach-note-words reach-note-words">
            {paidNoticeText(paidConfirm, isGroup, words.reachResearchNote)}
          </span>
          <span className="web-reach-depths reach-depths">
            <Segmented
              ariaLabel={words.researchDepthChoiceLabel}
              className={`web-reach-depth-pick reach-depth-pick ${dragBlock}`}
              value={researchDepth}
              options={RESEARCH_DEPTHS}
              onValueChange={onResearchDepth}
            />
            <span className="web-reach-depth-cost reach-depth-cost t-micro">
              {RESEARCH_DEPTHS.find(({ value }) => value === researchDepth)?.cost}
            </span>
          </span>
        </Callout>
      )}

      {hasPills && (
        <div className="ask-participants-row">
          {visible.map(renderFace)}
          {hidden.length > 0 && (
            <Popover open={rosterMenuOpen} onOpenChange={overlayToggle('roster')} side="top" ariaHasPopup="dialog"
              trigger={<button type="button" className="ask-roster-trigger" aria-label="More AIs">
                <span className="ask-roster-dots">
                  {hidden.slice(0, 3).map(p => (
                    <span key={p.id} className="ask-roster-dots__dot"
                      style={{ background: colors[participants.indexOf(p)] }} />
                  ))}
                </span>
                <span className="ask-roster-trigger__count">{hidden.length}</span>
                <ChevronDown size={12} aria-hidden="true" />
              </button>}>
              <div className="ask-roster-popover" role="dialog" aria-label="AIs">{hidden.map(renderFace)}</div>
            </Popover>
          )}
        </div>
      )}

      <div className={`ask-composer ${dragBlock}`} onDrop={reply.onDrop}
        onDragOver={event => {
          if (event.dataTransfer.types.includes('Files')) {
            event.preventDefault()
            event.stopPropagation()
          }
        }}>
        {reply.draft.replyTo && parent && <ReplyLine parent={parent} author={author(parent)} show={shown}
          link={reply.draft.replyTo} dismiss={() => { reply.setReplyTo(); focusDraft() }} />}
        <DraftFiles draft={reply.draft} remove={fileId => { reply.remove(fileId); focusDraft() }} />
        <CliSkillComposer provider={speakerProvider} workspaceId={workspaceId} active={(agents.length > 0 || isGroup) && (!running || (isGroup && !!liveInput))}
          skillsEnabled={!running}
          mentions={mentions}
          agents={isGroup ? agents : undefined} onChooseAgent={(agentId, name) => reply.setSkillChoice({ agentId, name })}
          text={activeDraft} onChange={setDraft}>
          <textarea ref={composerInputRef} className={`ask-composer-input ${dragBlock}`} rows={2}
            dir="auto" aria-label={thread ? "Reply in thread" : "Ask AI"} placeholder={isGroup ? 'Mention someone or @all…' : hasMessages ? 'Follow up...' : 'Ask anything...'}
            value={activeDraft} onPaste={reply.onPaste} onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)} onKeyDown={onInputKeyDown} />
        </CliSkillComposer>
        <div className="ask-composer-bar">
          <div className="ask-composer-bar__left">
            {addControl}
            {!hasPills && <RoomModelPicker cardId={id} ariaLabel="Model" className={`ask-composer-model ${dragBlock}`}
              participant={primary?.id === 'default' ? undefined : primary}
              onConnectAI={soloPrimary && hasAiSetup() ? () => setSetupMode('choose') : undefined}
              disabled={profileReview || running} />}
            {isGroup && (
              <IconButton label="Mention" tooltip="Mention someone or @all" icon={<AtSign aria-hidden="true" />}
                variant="ghost" size="compact" disabled={running && !liveInput}
                onClick={event => { event.stopPropagation(); addMention() }} />
            )}
          </div>
          <div className="ask-composer-bar__right">
            {!thread && hasMessages && !running && (
              <IconButton label="Rerun" tooltip={rerunHint} icon={<RotateCw />} variant="ghost" size="compact"
                className={stale ? 'ask-rerun stale' : 'ask-rerun'}
                onClick={() => void onPrimaryAction(true)} />
            )}
            {canResume && (
              <Tooltip content={'Resume'}>
                <Button
                  size="compact"
                  className={dragBlock}
                  onClick={() => void onResume()}
                >
                  {words.researchResume}
                </Button>
              </Tooltip>
            )}

            {!providerOwnsTools && (
              <IconButton
                ref={globeButtonRef}
                label={reachWord}
                tooltip={reachWord}
                icon={<Globe aria-hidden="true" />}
                variant="ghost"
                size="compact"
                pressed={reach !== 'off'}
                className={[
                  'web-reach-toggle',
                  'reach-toggle',
                  'e-icon-button--go-selected',
                  reach === 'research' && 'web-reach-toggle--research',
                  reach === 'research' && 'reach-toggle--research',
                  dragBlock,
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={(e) => {
                  e.stopPropagation()
                  dispatch({ type: 'dismissPaid' })
                  if (reach === 'off' && !linkupKeyPresent && !webSearchReminderDismissed) {
                    dispatch({ type: 'open', overlay: { kind: 'webReminder', phase: 'open', then: { kind: 'enable-web' } } })
                    return
                  }
                  const next = reach === 'off' ? 'web' : reach === 'web' && linkupKeyPresent ? 'research' : 'off'
                  setCardReach(id, next)
                }}
              />
            )}

            {running && !stopping && !!activeDraft.trim() && (
              <IconButton label="Send" tooltip={canSteer ? 'Send' : 'You can send this when the current answer finishes'}
                icon={<ArrowUp aria-hidden="true" />}
                variant="primary" size="compact" disabled={!canSteer || !!pendingInput}
                className={`ask-primary-btn ${dragBlock}`}
                onClick={event => {
                  event.stopPropagation()
                  void sendWhileWorking()
                }} />
            )}
            <IconButton
              ref={runButtonRef}
              label={primaryTooltip}
              tooltip={primaryTooltip}
              icon={primaryIcon}
              variant={running || previewOpen ? 'quiet' : 'primary'}
              size="compact"
              disabled={!canSubmitPrimary || stopping}
              className={`ask-primary-btn ${previewOpen ? 'ask-run-subdued' : ''} ${running ? 'is-stop' : ''} ${dragBlock}`}
              onClick={(e) => {
                e.stopPropagation()
                void onPrimaryAction()
              }}
            />
          </div>
        </div>
      </div>
    </div>
  )
  const threadWork = thread && messages.filter(m => m.streaming && links.roots.get(m.id) === thread[0].id)
  const place = (m: RoomMessage) => messages.findIndex(other => other.id === m.id)
  const threadMessages = thread && threadWork
    && [thread[0], ...[...thread.slice(1), ...threadWork].sort((a, b) => place(a) - place(b))]
  return (
    <CardShell
      id={id}
      kind="askAi"
      selected={!!selected}
      data={data}
      shellRef={shellRef}
      headActions={
        <>
          <IconButton
            ref={contextButtonRef}
            label={words.showWhatAiUsed}
            tooltip={words.showWhatAiUsed}
            icon={<Eye aria-hidden="true" />}
            variant="ghost"
            size="compact"
            className={dragBlock}
            onClick={(e) => {
              e.stopPropagation()
              dispatch({ type: 'open', overlay: { kind: 'context' } })
            }}
          />
          {!isGroup && askState.mode === 'answer' && chainSummary.isChain && (
            <Tooltip content={'Chain'}>
              <button
                ref={routeButtonRef}
                type="button"
                className={[
                  'e-button',
                  'e-button--ghost',
                  'e-button--compact',
                  'e-icon-button',
                  'ask-chain-route-btn',
                  dragBlock,
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-label={'Chain'}
                aria-expanded={previewOpen}
                data-active={previewOpen || undefined}
                onClick={(e) => {
                  e.stopPropagation()
                  dispatch(overlay.kind === 'chain'
                    ? { type: 'close', overlay: 'chain' }
                    : { type: 'open', overlay: { kind: 'chain', mode: 'peek', opener: 'route', contextOnTop: false } })
                }}
              >
                <Route size={14} aria-hidden="true" />
                {chainSummary.willRunCount > 1 && (
                  <span className="ask-chain-route-count">{chainSummary.willRunCount}</span>
                )}
              </button>
            </Tooltip>
          )}
          <AddModButton cardId={id} className={dragBlock} />
        </>
      }
    >
      <div className={`card-body ask-stage ${!hasMessages && !hasVersions ? 'is-empty' : ''}`} ref={stageWheelGate} onScroll={scroll.measure}>
        {hasVersions && (
          <div className={`version-switcher ${dragBlock}`} role="group" aria-label="Versions">
            {askState.versions.map((v) => {
              const isActive = v.id === version?.id
              const isKept = Boolean(v.accepted)
              if (isActive && (isKept || messages.some(message =>
                message.role !== 'user' && !message.streaming && !message.provisional && !message.error && message.text.trim()))) {
                return (
                  <span key={v.id} className={`ver-pill active ${isKept ? 'kept' : ''}`}>
                    <button
                      type="button"
                      disabled={running}
                      className={`ver-chip t-value active ${isKept ? 'kept' : ''}`}
                      aria-current="true"
                      onClick={() => changeVersion(v.id)}
                    >
                      v{v.number}
                    </button>
                    <Tooltip content={isKept ? 'Kept' : 'Keep'}>
                      <button
                        type="button"
                        className={`ver-keep-btn ${isKept ? 'is-kept' : ''}`}
                        aria-label={isKept ? 'Kept' : 'Keep'}
                        aria-pressed={isKept}
                        disabled={running}
                        onClick={() => updateAskV3State(id, (current) => ({
                          ...current,
                          versions: current.versions.map((item) =>
                            item.id === v.id ? { ...item, accepted: !item.accepted } : { ...item, accepted: false },
                          ),
                        }))}
                      >
                        <Check size={11} strokeWidth={isKept ? 2.8 : 2.3} aria-hidden="true" />
                      </button>
                    </Tooltip>
                  </span>
                )
              }
              return (
                <button
                  key={v.id}
                  type="button"
                  disabled={running}
                  className={`ver-chip t-value ${isActive ? 'active' : ''} ${isKept ? 'kept' : ''}`}
                  aria-current={isActive || undefined}
                  onClick={() => changeVersion(v.id)}
                >
                  v{v.number}
                </button>
              )
            })}
            <IconButton label="New version" tooltip="New version" variant="ghost" size="inline"
              icon={<Plus />} disabled={running} onClick={() => changeVersion()} />
          </div>
        )}
        <MessageList messages={messages} className={dragBlock} style={mentionColors} stored={stored} onReply={thread ? undefined : startReply}>
          {messages.map((msg, index) => renderMessage(msg, index, false))}
          {pendingInput && !messages.some(m => m.id === pendingInput.id) && (
            <div role="listitem" aria-label="Sending" className="ask-msg ask-msg--user">
              <div className="ask-user-bubble t-prose-s" dir="auto">{shown(pendingInput.text)}</div>
              <span className="t-hint" role="status">Sending…</span>
            </div>
          )}
        </MessageList>
      </div>

      {thread && threadWork && threadMessages ? <>
        <div className={`ask-composer-dock ${dragBlock}`}>
          <Button variant="ghost" className="ask-return-draft" onClick={closeThread}>
            <CornerUpLeft size={14} aria-hidden /><span>{reply.main?.text || 'Back to chat'}</span>
          </Button>
        </div>
        <BoardReadingPane label="Thread" thread onClose={closeThread} returnFocusRef={threadOpener}
          onEscape={() => reply.draft.replyTo ? reply.setReplyTo() : closeThread()}>
          <ThreadBody key={thread[0].id} rootId={thread[0].id} last={thread[thread.length - 1]}
            running={!!threadWork.length} composer={composerDock}>
            <MessageList className="nodrag nopan" style={mentionColors} messages={thread} stored={stored} onReply={startReply}>
              {renderMessage(thread[0], 0, true)}
              <div className="ask-thread-divider t-hint">{thread.length === 2 ? '1 reply' : thread.length - 1 + ' replies'}</div>
              {threadMessages.slice(1).map((message, index) => renderMessage(message, index + 1, true))}
            </MessageList>
          </ThreadBody>
        </BoardReadingPane>
      </> : composerDock}

      {setupMode && soloPrimary && <AiSetupDialog askId={id} onClose={() => setSetupMode(null)}
        onRun={setupMode === 'send' ? (owner) => {
          sendAfterSetup.current = { ideaId, prompt: activeDraft, provider: owner }
        } : undefined} />}
      {peekOpen && (
        <AskContextPeek
          askAiCardId={id}
          activeDraft={stored(activeDraft)}
          replyTo={replyTo}
          onClose={() => dispatch({ type: 'close', overlay: 'context' })}
        />
      )}

      {overlay.kind === 'webReminder' && (
        <OpenRouterWebSearchReminderModal
          open={overlay.phase === 'open'}
          returnFocusRef={globeButtonRef}
          confirmLabel={
            overlay.then.kind === 'run'
              ? words.openRouterWebSearchRunContinue
              : words.openRouterWebSearchContinue
          }
          onConfirm={(neverRemind) => {
            if (neverRemind) setOpenRouterWebSearchReminderDismissed(true)
            const then = overlay.then
            if (then.kind === 'enable-web') {
              setCardReach(id, 'web')
              return
            }
            void startRun(then.intent)
          }}
          onOpenSettings={() => setKeyPromptOpen(true)}
          onClose={() => dispatch({ type: 'close', overlay: 'webReminder' })}
          onExited={() => dispatch({ type: 'reminderExited' })}
        />
      )}

      {previewMode && (
        <ChainPreview
          targetAskAiCardId={id}
          mode={previewMode}
          anchorRef={shellRef}
          returnFocusRef={previewOpener === 'run' ? runButtonRef : routeButtonRef}
          ignoreOutsideRefs={previewIgnoreOutsideRefs}
          onRun={(everything, approvedPaidPlan) => {
            void runOrRemindOpenRouterWebSearch({ kind: 'chain', everything, plan: approvedPaidPlan })
          }}
          onClose={() => dispatch({ type: 'close', overlay: 'chain' })}
        />
      )}
    </CardShell>
  )
}

function AskAnswerPrompt({
  versionId,
  prompt,
  tags,
  dragBlock,
}: {
  versionId: string
  prompt: string
  tags: string
  dragBlock: string
}) {
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)
  const textRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setExpanded(false)
  }, [versionId])

  useEffect(() => {
    const el = textRef.current
    if (!el) return
    const check = () => {
      if (expanded) return
      const measured = el.scrollHeight > el.clientHeight + 1
      const fallback = el.clientHeight === 0 && (prompt.length > 140 || prompt.split('\n').length > 2)
      setOverflowing(measured || fallback)
    }
    check()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(check)
    observer.observe(el)
    return () => observer.disconnect()
  }, [prompt, expanded])

  const collapsible = overflowing || expanded
  const toggle = () => {
    if (!collapsible) return
    const selection = typeof window !== 'undefined' ? window.getSelection()?.toString() : ''
    if (selection) return
    setExpanded((current) => !current)
  }

  return (
    <div
      className={`ask-answer-prompt ${collapsible ? 'is-collapsible' : ''} ${expanded ? 'is-expanded' : ''} ${dragBlock}`}
      onClick={collapsible ? (e) => {
        e.stopPropagation()
        toggle()
      } : undefined}
    >
      <div
        dir="auto"
        ref={textRef}
        className={`ask-answer-prompt__text t-prose-s ${!expanded ? 'is-clamped' : ''}`}
      >
        <MentionText text={prompt} tags={tags} />
      </div>
      {collapsible && (
        <Tooltip content={expanded ? words.askPromptCollapse : words.askPromptExpand}>
          <button
            type="button"
            className="ask-answer-prompt__toggle"
            aria-expanded={expanded}
            aria-label={expanded ? words.askPromptCollapse : words.askPromptExpand}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              setExpanded((current) => !current)
            }}
          >
            <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </Tooltip>
      )}
    </div>
  )
}
