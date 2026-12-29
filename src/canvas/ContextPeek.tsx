import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Paperclip } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import {
  type CompiledInstruction,
  type ContextPreviewBudgetStatus,
  type ContextPreviewContextEntry,
  type ContextPreviewModEntry,
} from '../brain/compiler'
import type {
  AskMode,
  AskV3State,
  DebateParticipant,
  RoomMessage,
} from '../brain/askMode'
import { activeVersion, seatColors } from '../brain/askMode'
import { aiCardDisplayName } from '../brain/askOutput'
import { replyText, withReplyContext, type RoomReply } from '../brain/roomReplies'
import { knownNames, roomAddresses, roomMentions, type RoomAddress } from '../brain/roomMentions'
import { publicTurnHistory, roomTurnPrompt } from '../brain/roomDelivery'
import { roomModelLabel } from './cards/RoomModelPicker'
import {
  ANSWER_TASK_FALLBACK,
  answerPrompt,
  type AskPrompt,
  chatPrompt,
  debateChangedGroupIds, debateHeldBackCards, privateAssets, privateBriefText, privateSummaryNote,
  debateSpeakerAssets,
  debateSpeakerMods,
  debateSpeakerSeat,
  withOwnAssets,
} from '../brain/askV3Prompt'
import { imagesNotSent, withoutImagesNotSent } from '../brain/imageInput'
import { useOpenRouterCatalog } from '../brain/openRouterCatalog'
import { cardLabel } from '../graph/graphHelpers'
import { useGraph } from '../graph/store'
import type {
  Card,
  CardAsset,
  Connection,
  ConnectionGroupMode,
  ConnectionStrength,
  SavedBoard,
} from '../graph/types'
import type { ModKind } from '../mods/model'
import { ModKindIcon } from '../mods/ModKindIcon'
import { renderModBlockEntry } from '../brain/modBlock'
import { writeTextToClipboard } from '../shared/clipboardText'
import { chatHistoryLabel, contextFit, contextHeldBackLine, contextImagesNotSentLine, words } from '../shared/words'
import { Badge, Button, Chip, Segmented } from '../ui/primitives'
import { ModalShell } from '../ui/overlays'
import { GroupContentsReading } from './cards/GroupCard'
import {
  ContextList,
  countContextItems,
  goToContextCard,
  type ContextAvoidItem,
  type ContextChildItem,
  type ContextItem,
  type ContextModItem,
  type ContextPositiveItem,
  type ContextReorderBand,
  type ContextRowKey,
  type ContextSpeakerItem,
  type ContextSyntheticItem,
} from './ContextList'
import { NO_FOCUS_INTENT, resolveStrengthFocus, type FocusIntent } from './contextListMachine'
import { MarkdownPreview } from './MarkdownPreview'

export { modelShortName } from '../brain/askV3Prompt'

export type LiveAskContext = Readonly<{
  board: SavedBoard
  askAiCardId: string
  state: AskV3State
  participants: readonly DebateParticipant[]
  activeDraft: string
  replyTo?: RoomReply
  model: string
  systemPrompt: string
}>

export function ContextTask({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const long = text.length > 320 || text.split('\n').length > 5
  return (
    <section className="context-surface__section" aria-labelledby="context-task-heading">
      <h3 id="context-task-heading" className="context-surface__section-title t-micro">
        {words.peekTask}
      </h3>
      <MarkdownPreview
        className={long && !expanded ? 'context-surface__task context-surface__task--clamped' : 'context-surface__task'}
        text={text}
        emptyText={words.peekEmptyValue}
      />
      {long && (
        <Button
          variant="quiet"
          size="inline"
          className="context-surface__task-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? words.peekShowLess : words.peekShowMore}
        </Button>
      )}
    </section>
  )
}

type ContextView = 'overview' | 'prompt'

type ContextSection = Readonly<{
  id: 'speakers' | 'strong' | 'light' | 'shared' | 'mods' | 'avoid'
  title: string
  items: readonly ContextItem[]
  subgroups?: readonly Readonly<{
    id: 'strong' | 'light'
    title: string
    items: readonly ContextItem[]
  }>[]
}>

type ContextOverview = Readonly<{
  mode: AskMode
  task?: string
  guidance?: ContextSyntheticItem
  history?: ContextSyntheticItem
  notSent?: string
  sections: readonly ContextSection[]
  totalCount: number
  compacted: number
  pending: number
  omitted: number
  editableConnectionIds: ReadonlySet<string>
  editableGroupModeIds: ReadonlySet<string>
}>

type ContextPeekProps = {
  compiled: CompiledInstruction
  askAiCardId?: string
  live?: LiveAskContext
  systemPrompt?: string
  onReorder: (connectionIds: string[]) => void
  onClose: () => void
}

export function ContextPeek({
  compiled,
  askAiCardId,
  live,
  systemPrompt,
  onReorder,
  onClose,
}: ContextPeekProps) {
  const [open, setOpen] = useState(true)
  const [view, setView] = useState<ContextView>('overview')
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<ContextRowKey>>(() => new Set())
  const sectionsRef = useRef<HTMLDivElement | null>(null)
  const [focusIntent, setFocusIntent] = useState<FocusIntent>(NO_FOCUS_INTENT)
  const storeConnections = useGraph((state) => state.connections)
  const storeSystemPrompt = useGraph((state) => state.settings.systemPrompt)
  const setConnectionStrength = useGraph((state) => state.setConnectionStrength)
  const setConnectionGroupMode = useGraph((state) => state.setConnectionGroupMode)
  const deleteConnection = useGraph((state) => state.deleteConnection)
  const rootId = live?.askAiCardId ?? askAiCardId
  const connections = live?.board.connections ?? storeConnections
  const modKinds = useGraph(useShallow((state) => compiled.preview.mods.map((mod) => {
    const card = state.graph().cardById(mod.cardId)
    return card?.kind === 'mod' && card.modV2 ? card.modV2.kind : ''
  })))
  const catalog = useOpenRouterCatalog()
  const guidanceText = (live?.systemPrompt ?? systemPrompt ?? storeSystemPrompt ?? '').trim()

  const overview = useMemo(
    () => buildOverview({ compiled, rootId, live, connections, guidanceText, modKinds }),
    [compiled, rootId, live, connections, guidanceText, modKinds, catalog],
  )

  const toggleExpanded = (key: ContextRowKey) => {
    setExpandedKeys((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const closeModal = () => setOpen(false)
  const goToCard = (cardId: string) => goToContextCard(cardId, closeModal)

  const toggleStrength = (connectionId: string, nextStrength: ConnectionStrength) => {
    if (!rootId) return
    if (!overview.editableConnectionIds.has(connectionId)) return
    const wire = useGraph.getState().graph().connectionById(connectionId)
    if (!wire) return
    if (wire.to.cardId !== rootId) return
    if (wire.role !== 'feeds') return
    if (wire.polarity !== 'helps' && wire.polarity !== 'pushesAgainst') return
    if (wire.strength === nextStrength) return
    setFocusIntent({ kind: 'strength', connectionId, expect: nextStrength })
    setConnectionStrength(connectionId, nextStrength)
  }

  useLayoutEffect(() => {
    if (focusIntent.kind !== 'strength') return
    const { connectionId } = focusIntent
    const storeValue = useGraph.getState().graph().connectionById(connectionId)?.strength
    const decision = resolveStrengthFocus(focusIntent, storeValue, shownStrength(overview, connectionId))
    if (decision === 'wait') return
    setFocusIntent(NO_FOCUS_INTENT)
    if (decision === 'drop') return
    const container = sectionsRef.current
    if (!container) return
    const matchingSlot = Array.from(
      container.querySelectorAll<HTMLElement>('.context-surface__row-slot'),
    ).find((slot) => slot.dataset.connectionId === connectionId)
    const stemButton = matchingSlot?.querySelector<HTMLButtonElement>(
      ':scope > .context-item > .context-item__head .context-item__strength',
    )
    if (stemButton && document.activeElement !== stemButton) stemButton.focus()
  }, [focusIntent, overview])

  const toggleGroupMode = (connectionId: string, nextMode: ConnectionGroupMode) => {
    if (!overview.editableGroupModeIds.has(connectionId)) return
    const wire = useGraph.getState().graph().connectionById(connectionId)
    if (!wire || wire.role !== 'feeds') return
    const currentMode: ConnectionGroupMode = wire.meta?.groupMode ?? 'full'
    if (currentMode === nextMode) return
    setConnectionGroupMode(connectionId, nextMode)
  }

  const removeConnection = (connectionId: string) => {
    const wire = useGraph.getState().graph().connectionById(connectionId)
    if (!wire) return
    deleteConnection(connectionId)
  }

  const reorderBand = (band: ContextReorderBand, orderedIds: string[]) => {
    if (band === 'strong' || band === 'weak') onReorder(orderedIds)
  }

  const list = (items: readonly ContextItem[], ariaLabel: string) => (
    <ContextList
      items={items}
      ariaLabel={ariaLabel}
      expandedKeys={expandedKeys}
      onToggleExpanded={toggleExpanded}
      onGoToCard={goToCard}
      onToggleStrength={toggleStrength}
      onToggleGroupMode={toggleGroupMode}
      onDeleteConnection={removeConnection}
      onReorder={reorderBand}
    />
  )

  const showBudget = overview.compacted > 0 || overview.pending > 0 || overview.omitted > 0
  const sectionById = (id: ContextSection['id']) => overview.sections.find((section) => section.id === id)
  const renderSection = (section: ContextSection | undefined) => section && (
    <section
      key={section.id}
      className={`context-surface__section context-surface__section--${section.id}`}
      aria-label={section.title}
    >
      <div className="context-surface__section-head">
        <h3 className="context-surface__section-title t-micro">{section.title}</h3>
        <Badge className="context-surface__section-count">
          {section.id === 'speakers' ? section.items.length : countContextItems(section.items)}
        </Badge>
      </div>
      {section.subgroups ? (
        <div className="context-surface__subgroups">
          {section.subgroups.map((subgroup) => (
            <div key={subgroup.id} className={`context-surface__subgroup context-surface__subgroup--${subgroup.id}`}>
              <div className="context-surface__subgroup-head">
                <span className="context-surface__subgroup-title t-micro">{subgroup.title}</span>
                <Badge className="context-surface__section-count">
                  {countContextItems(subgroup.items)}
                </Badge>
              </div>
              {list(subgroup.items, `${section.title} ${subgroup.title}`)}
            </div>
          ))}
        </div>
      ) : (
        list(section.items, section.title)
      )}
    </section>
  )
  const renderSingle = (item: ContextSyntheticItem | undefined) => item && (
    <div key={item.key} className={`context-surface__single context-surface__single--${item.kind}`}>
      {list([item], item.title)}
    </div>
  )

  const rows: ReactNode[] = overview.mode === 'debate'
    ? [
        renderSection(sectionById('speakers')),
        renderSingle(overview.guidance),
        renderSection(sectionById('shared')),
        renderSingle(overview.history),
      ]
    : overview.mode === 'chat'
      ? [
          renderSingle(overview.guidance),
          renderSection(sectionById('strong')),
          renderSection(sectionById('light')),
          renderSingle(overview.history),
        ]
      : [
          renderSingle(overview.guidance),
          renderSection(sectionById('strong')),
          renderSection(sectionById('light')),
        ]
  rows.unshift(renderSection(sectionById('mods')))
  rows.push(renderSection(sectionById('avoid')))

  const overviewView = (
    <div ref={sectionsRef} className="context-surface__sections">
      {showBudget && (
        <div className="context-peek__budget" role="status" aria-live="polite">
          {contextFit(overview.compacted, overview.omitted, overview.pending)}
        </div>
      )}
      {overview.task && <ContextTask text={overview.task} />}
      {notSentLine(overview.notSent)}
      {overview.totalCount === 0
        ? <p className="context-surface__empty result-empty">{words.peekNothing}</p>
        : rows}
    </div>
  )

  return (
    <ModalShell
      open={open}
      title={words.peekTitle}
      className="context-surface context-peek"
      titleMeta={
        <>
          <Badge className="context-peek__count">{overview.totalCount}</Badge>
          <Segmented<ContextView>
            ariaLabel={words.peekView}
            className="context-peek__view"
            value={view}
            options={[
              { value: 'overview', label: words.peekOverview },
              { value: 'prompt', label: words.askAiHeading },
            ]}
            onValueChange={setView}
          />
        </>
      }
      dismissOnBackdrop
      onDismiss={() => setOpen(false)}
      onExitComplete={onClose}
    >
      {view === 'overview'
        ? overviewView
        : <ContextPromptView compiled={compiled} live={live} />}
    </ModalShell>
  )
}

function shownStrength(overview: ContextOverview, connectionId: string): ConnectionStrength | undefined {
  for (const section of overview.sections) {
    const lists = section.subgroups ? section.subgroups.map((subgroup) => subgroup.items) : [section.items]
    for (const items of lists) {
      for (const item of items) {
        if ((item.kind === 'positive' || item.kind === 'avoid') && item.connectionId === connectionId) {
          return item.strength
        }
      }
    }
  }
  return undefined
}

type ProjectionInput = Readonly<{
  compiled: CompiledInstruction
  rootId: string | undefined
  live: LiveAskContext | undefined
  connections: readonly Connection[]
  guidanceText: string
  modKinds: readonly string[]
}>

function entryTitle(item: ContextPreviewContextEntry): string {
  if (item.groupMode) return item.label || words.peekGroupFallback
  return item.label || item.text.split('\n')[0] || words.peekUntitledContext
}

function budgetChip(status: ContextPreviewBudgetStatus | undefined): ReactNode {
  switch (status) {
    case 'compacted':
      return <Chip tone="attention" className="context-item__budget-chip">{words.peekStatusCompacted}</Chip>
    case 'will-compact':
      return <Chip tone="attention" className="context-item__budget-chip">{words.peekStatusPending}</Chip>
    case 'dropped':
      return <Chip tone="neutral" className="context-item__budget-chip context-item__omitted-chip">{words.peekStatusOmitted}</Chip>
    default:
      return null
  }
}

type CompactedGroupState = 'settled' | 'pending' | 'empty'

function compactedGroupState(item: ContextPreviewContextEntry): CompactedGroupState | undefined {
  if (item.groupMode !== 'compress') return undefined
  if (item.text.trim()) return 'settled'
  return (item.memberLabels?.length ?? 0) > 0 ? 'pending' : 'empty'
}

function entryChips(item: ContextPreviewContextEntry): ReactNode {
  const compacted = compactedGroupState(item)
  const pendingDigest = compacted === 'pending'
  const empty = !item.text.trim() && !item.assets.length && !pendingDigest
  const hideDuplicateCompacted = compacted === 'settled' && item.budgetStatus === 'compacted'
  const nodes: ReactNode[] = []
  if (item.leftOut) {
    const nothingSent = item.text === item.leftOut && !item.assets.length
    nodes.push(
      <Chip key="left-out" tone="attention" className="context-item__budget-chip">
        {nothingSent ? words.leftOutOfContext : words.partlyLeftOutOfContext}
      </Chip>,
    )
  }
  if (empty) {
    nodes.push(<Chip key="empty" tone="neutral">{words.peekEmptyChip}</Chip>)
  }
  if (pendingDigest && item.budgetStatus !== 'will-compact') {
    nodes.push(
      <Chip key="pending" tone="attention" className="context-item__budget-chip">
        {words.peekStatusPending}
      </Chip>,
    )
  }
  if (item.assets.length > 0) {
    nodes.push(
      <Chip key="assets" tone="neutral" className="context-surface__asset-chip">
        <Paperclip size={11} aria-hidden="true" />{item.assets.length}
      </Chip>,
    )
  }
  if (!hideDuplicateCompacted) {
    const budget = budgetChip(item.budgetStatus)
    if (budget) nodes.push(<span key="budget">{budget}</span>)
  }
  return nodes.length ? <>{nodes}</> : undefined
}

function AssetList({ assets }: { assets: readonly CardAsset[] }) {
  if (!assets.length) return null
  return (
    <div className="context-surface__assets">
      {assets.map((asset) => (
        <span className="context-surface__asset" key={asset.id}>
          {asset.kind}: {asset.name}
        </span>
      ))}
    </div>
  )
}

function sentInFullInstead(
  entry: ContextPreviewContextEntry, wires: ReadonlyMap<string, Connection>, compiledOnlyIds: ReadonlySet<string>,
): boolean {
  return entry.groupMode === 'full' && !compiledOnlyIds.has(entry.cardId)
    && wires.get(entry.connectionId ?? '')?.meta?.groupMode === 'compress'
}

function EntryBody({ item, compiledOnly = false, inFull = false }: {
  item: ContextPreviewContextEntry; compiledOnly?: boolean; inFull?: boolean
}) {
  const showStructuredGroup = !compiledOnly && item.groupMode === 'full' && item.budgetStatus !== 'compacted'
  return (
    <>
      {showStructuredGroup ? (
        <GroupContentsReading groupId={item.cardId} fallbackText={item.text} fallbackAssets={item.assets} />
      ) : compactedGroupState(item) === 'pending' ? (
        <>
          <p className="context-surface__pending t-hint">{words.peekNoSummaryYet}</p>
          {notSentLine(item.leftOut)}
        </>
      ) : (
        <MarkdownPreview
          className="context-surface__card-markdown"
          text={item.text}
          emptyText={words.peekNoText}
        />
      )}
      {item.reason && <div className="context-surface__reason">{item.reason}</div>}
      {!showStructuredGroup && <AssetList assets={item.assets} />}
      {inFull && notSentLine(words.groupOnlyImages)}
    </>
  )
}

type PrivateReading = Readonly<{ text: string; note?: string; assets: readonly CardAsset[]; heldBack: readonly Card[] }>

function PrivateBody({ read }: { read: () => PrivateReading }) {
  const { text, note, assets, heldBack } = read()
  return (
    <>
      <MarkdownPreview className="context-surface__card-markdown" text={text} emptyText={note ? words.peekNoSummaryYet : words.peekNoText} />
      {notSentLine(note)}
      <AssetList assets={assets} />
      {heldBack.length > 0 && (
        <p className="context-surface__pending t-hint">{contextHeldBackLine(heldBack.map(cardLabel))}</p>
      )}
    </>
  )
}

function imagesNotSentTo(participant: DebateParticipant, live: LiveAskContext | undefined, assets: readonly CardAsset[]) {
  const provider = participant.provider ?? live?.board.aiSettings?.provider ?? 'openrouter'
  const images = imagesNotSent(assets, provider, participant.model)
  return images.length
    ? contextImagesNotSentLine(roomModelLabel(provider, participant.model), [...new Set(images.map((image) => image.name))])
    : undefined
}

function notSentLine(text: string | undefined) {
  return text && <p className="context-surface__pending t-hint">{text}</p>
}

function partialChip(partial: boolean) {
  return partial
    ? <Chip tone="attention" className="context-item__budget-chip">{words.peekStatusPartial}</Chip>
    : undefined
}

function uniqueKey(used: Set<string>, preferred: string, fallback: string): string {
  if (!used.has(preferred)) {
    used.add(preferred)
    return preferred
  }
  let index = 1
  let key = `${fallback}:${index}`
  while (used.has(key)) key = `${fallback}:${++index}`
  used.add(key)
  return key
}

type ChildDraft = {
  entry: ContextPreviewContextEntry
  index: number
  children: ChildDraft[]
}

type RootDraft = {
  entry: ContextPreviewContextEntry
  item: Omit<ContextPositiveItem, 'children'>
  children: ChildDraft[]
}

type TreeParent = {
  children: ChildDraft[]
}

function groupFieldsForEntry(
  entry: ContextPreviewContextEntry,
  wires: ReadonlyMap<string, Connection>,
  compiledOnlyIds: ReadonlySet<string>,
): Pick<ContextPositiveItem, 'countBadge' | 'groupMode' | 'groupModeEditable'> {
  if (!entry.groupMode) return {}
  const wire = entry.connectionId ? wires.get(entry.connectionId) : undefined
  const editable = Boolean(
    entry.connectionId
    && wire
    && wire.from.cardId === entry.cardId
    && wire.role === 'feeds'
    && !compiledOnlyIds.has(entry.cardId)
    && !sentInFullInstead(entry, wires, compiledOnlyIds),
  )
  return {
    ...(entry.memberLabels !== undefined ? { countBadge: entry.memberLabels.length } : {}),
    groupMode: entry.groupMode,
    groupModeEditable: editable,
  }
}

function childrenFromDrafts(
  rootDrafts: readonly ChildDraft[],
  usedKeys: Set<string>,
  wires: ReadonlyMap<string, Connection>,
  compiledOnlyIds: ReadonlySet<string>,
  editableGroupModeIds: Set<string>,
): ContextChildItem[] {
  if (!rootDrafts.length) return []
  const makeNode = (draft: ChildDraft): ContextChildItem & { children?: ContextChildItem[] } => {
    const { entry, index } = draft
    const groupFields = groupFieldsForEntry(entry, wires, compiledOnlyIds)
    if (groupFields.groupModeEditable && entry.connectionId) {
      editableGroupModeIds.add(entry.connectionId)
    }
    return {
      kind: 'indirect',
      key: uniqueKey(
        usedKeys,
        entry.connectionId ? `indirect:${entry.connectionId}` : `indirect:${entry.cardId}:${index}`,
        `indirect:${entry.cardId}:${index}`,
      ),
      cardId: entry.cardId,
      connectionId: entry.connectionId || undefined,
      title: entryTitle(entry),
      ...groupFields,
      chips: entryChips(entry),
      budgetStatus: entry.budgetStatus,
      renderBody: () => <EntryBody item={entry} compiledOnly={compiledOnlyIds.has(entry.cardId)}
        inFull={sentInFullInstead(entry, wires, compiledOnlyIds)} />,
    }
  }

  const out: ContextChildItem[] = []
  const stack: Array<{ drafts: readonly ChildDraft[]; index: number; target: ContextChildItem[] }> = [
    { drafts: rootDrafts, index: 0, target: out },
  ]
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!
    if (frame.index >= frame.drafts.length) {
      stack.pop()
      continue
    }
    const draft = frame.drafts[frame.index++]!
    const node = makeNode(draft)
    frame.target.push(node)
    if (draft.children.length) {
      const childList: ContextChildItem[] = []
      node.children = childList
      stack.push({ drafts: draft.children, index: 0, target: childList })
    }
  }
  return out
}

function buildPrivateNoteTree(
  read: (card: Card) => PrivateReading,
  heldBack: ReadonlyMap<string, readonly Card[]>,
  seat: Card,
  privateNotes: readonly Card[],
  { cards, connections }: Pick<SavedBoard, 'cards' | 'connections'>,
  participantId: string,
  usedKeys: Set<string>,
): ContextChildItem[] {
  if (!privateNotes.length) return []
  const allowedIds = new Set(privateNotes.map((note) => note.id))
  const noteById = new Map(privateNotes.map((note) => [note.id, note] as const))
  const incomingByTarget = new Map<string, Connection[]>()
  for (const conn of connections) {
    if (conn.role !== 'feeds' || conn.polarity !== 'helps') continue
    if (!allowedIds.has(conn.from.cardId)) continue
    const list = incomingByTarget.get(conn.to.cardId)
    if (list) list.push(conn)
    else incomingByTarget.set(conn.to.cardId, [conn])
  }
  const visited = new Set<string>([seat.id])
  const entrances = [seat, ...(seat.kind === 'group' ? cards.filter((card) => card.groupId === seat.id) : [])]
  const out: ContextChildItem[] = []
  const stack: Array<{ conns: readonly Connection[]; index: number; target: ContextChildItem[] }> = [
    { conns: entrances.flatMap((card) => incomingByTarget.get(card.id) ?? []), index: 0, target: out },
  ]

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!
    if (frame.index >= frame.conns.length) {
      stack.pop()
      continue
    }
    const conn = frame.conns[frame.index++]!
    const sourceId = conn.from.cardId
    if (visited.has(sourceId)) continue
    const note = noteById.get(sourceId)
    if (!note) continue
    visited.add(sourceId)
    const childList: ContextChildItem[] = []
    const item: ContextChildItem & { children?: ContextChildItem[] } = {
      kind: 'private-note',
      key: uniqueKey(
        usedKeys,
        `private:${participantId}:${note.id}`,
        `private:${participantId}:${note.id}`,
      ),
      cardId: note.id,
      connectionId: conn.id,
      title: note.title?.trim() || words.peekUntitledContext,
      chips: partialChip(heldBack.has(note.id)),
      renderBody: () => <PrivateBody read={() => read(note)} />,
    }
    frame.target.push(item)
    const nextConns = incomingByTarget.get(sourceId)
    if (nextConns?.length) {
      item.children = childList
      stack.push({ conns: nextConns, index: 0, target: childList })
    }
  }
  return out
}

function groupView(live: LiveAskContext | undefined, compiled: CompiledInstruction) {
  if (!live || live.participants.length < 2) return
  const { board, participants, replyTo } = live
  const fallback = participants.find(p => p.id === 'default')?.provider ?? board.aiSettings?.provider ?? 'openrouter'
  const roster = roomAddresses(participants, board.cards, fallback, live.state.names)
  const known = knownNames(participants, roster, live.state.names)
  const text = live.activeDraft.trim()
  const { targets, unknown } = roomMentions(text.startsWith('/') ? '' : text, known)
  const messages = activeVersion(live.state)?.messages ?? []
  const next: RoomMessage = { id: 'next', role: 'user', text, createdAt: '', ...(replyTo ? { replyTo } : {}) }
  const history = publicTurnHistory([...messages.filter(m => !m.streaming), next], board, participants, false,
    messages.filter(m => m.streaming)).filter(m => text || m !== next)
  return {
    roster,
    history: history.filter(m => m !== next),
    turn: (speaker: DebateParticipant) => targets.size && !unknown.size && !targets.has(speaker.id) ? undefined : roomTurnPrompt({
      board, cardId: live.askAiCardId, participants, speaker, history, compiled, task: '', followUp: false,
      provider: speaker.provider ?? board.aiSettings?.provider ?? 'openrouter',
      addressed: { roster, triggers: [next.id], known },
    }),
  }
}

function standaloneName(participant: DebateParticipant, roster: readonly RoomAddress[] | undefined) {
  const model = roomModelLabel(participant.provider ?? 'openrouter', participant.model)
  const name = roster?.find(p => p.id === participant.id)?.name ?? model
  return name.toLowerCase() === model.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, '-')
    ? { name: model } : { name, model }
}

function unreadItems(
  turn: ReturnType<typeof roomTurnPrompt> | undefined, key: string, cards: readonly Card[], roster: readonly RoomAddress[] | undefined,
): ContextChildItem[] {
  if (!turn?.checkpoint) return []
  const count = (n: number, one: string) => n + ' ' + one + (n === 1 ? '' : 's')
  const changed = cards.filter(card => turn.changedIds.includes(card.id))
  return [
    ...(turn.unread.length ? [{
      kind: 'unread' as const, key: 'unread:' + key, title: count(turn.unread.length, 'new message'),
      renderBody: () => <ChatTranscript messages={turn.unread} roster={roster} />,
    }] : []),
    ...(changed.length ? [{
      kind: 'unread' as const, key: 'changed:' + key, title: count(changed.length, 'changed Card'),
      renderBody: () => <p className="context-surface__pending">{changed.map(cardLabel).join(', ')}</p>,
    }] : []),
  ]
}

const NOT_MENTIONED = 'This AI will see the conversation the next time you mention it.'

function buildOverview(input: ProjectionInput): ContextOverview {
  const { compiled, rootId, live, connections, guidanceText, modKinds } = input
  const mode: AskMode = live?.state.mode ?? 'answer'
  const wires = new Map(connections.map((connection) => [connection.id, connection] as const))
  const usedKeys = new Set<string>()
  const editableGroupModeIds = new Set<string>()
  const entries = compiled.preview.context
  const ordered = entries
    .map((entry, index) => ({ entry, order: entry.orderIndex ?? index, index }))
    .sort((left, right) => left.order - right.order || left.index - right.index)
  const participants = mode === 'debate' ? live?.participants ?? [] : []
  const compiledOnlyIds: ReadonlySet<string> = mode === 'debate' && live && rootId
    ? debateChangedGroupIds(live.board, participants, rootId,
      entries.filter((entry) => entry.groupMode).map((entry) => entry.cardId))
    : new Set<string>()
  const avoidEntries = ordered.filter(({ entry }) => entry.relation === 'avoid')
  const firstHop = ordered.filter(({ entry }) => entry.relation !== 'avoid' && entry.hop <= 1)
  const deeper = ordered.filter(({ entry }) => entry.relation !== 'avoid' && entry.hop > 1)

  const roots: RootDraft[] = firstHop.map(({ entry, index }) => {
    const wire = entry.connectionId ? wires.get(entry.connectionId) : undefined
    const editable = Boolean(
      rootId
      && wire
      && wire.from.cardId === entry.cardId
      && wire.to.cardId === rootId
      && wire.role === 'feeds'
      && wire.polarity === 'helps'
      && entry.hop === 1,
    )
    const strength: ConnectionStrength =
      (editable ? wire?.strength : undefined)
      ?? entry.strength
      ?? (entry.relation === 'direct' ? 'strong' : 'weak')
    const groupFields = groupFieldsForEntry(entry, wires, compiledOnlyIds)
    if (groupFields.groupModeEditable && entry.connectionId) {
      editableGroupModeIds.add(entry.connectionId)
    }
    return {
      entry,
      children: [],
      item: {
        kind: 'positive',
        key: uniqueKey(
          usedKeys,
          entry.connectionId ? `wire:${entry.connectionId}` : `wire:${entry.cardId}:${index}`,
          `wire:${entry.cardId}:${index}`,
        ),
        cardId: entry.cardId,
        connectionId: entry.connectionId,
        strength,
        editable,
        title: entryTitle(entry),
        ...groupFields,
        chips: entryChips(entry),
        budgetStatus: entry.budgetStatus,
        renderBody: () => <EntryBody item={entry} compiledOnly={compiledOnlyIds.has(entry.cardId)}
        inFull={sentInFullInstead(entry, wires, compiledOnlyIds)} />,
      },
    }
  })

  const nodeByCard = new Map<string, TreeParent>()
  for (const root of roots) {
    if (!nodeByCard.has(root.entry.cardId)) nodeByCard.set(root.entry.cardId, root)
  }
  const strongNodeByCard = new Map<string, TreeParent>()
  for (const root of roots) {
    if (root.item.strength === 'strong' && !strongNodeByCard.has(root.entry.cardId)) strongNodeByCard.set(root.entry.cardId, root)
  }
  const orphans: ChildDraft[] = []
  const strongOrphans: ChildDraft[] = []
  for (const { entry, index } of deeper) {
    const strong = entry.strength === 'strong'
    const wire = entry.connectionId ? wires.get(entry.connectionId) : undefined
    const parentId = wire && wire.from.cardId === entry.cardId ? wire.to.cardId : undefined
    const parent = parentId ? (strong ? strongNodeByCard : nodeByCard).get(parentId) : undefined
    const childDraft: ChildDraft = { entry, index, children: [] }
    if (strong) strongNodeByCard.set(entry.cardId, childDraft)
    if (!parent) {
      (strong ? strongOrphans : orphans).push(childDraft)
      if (!nodeByCard.has(entry.cardId)) nodeByCard.set(entry.cardId, childDraft)
      continue
    }
    parent.children.push(childDraft)
    if (!nodeByCard.has(entry.cardId)) nodeByCard.set(entry.cardId, childDraft)
  }

  const finalizeRoot = (root: RootDraft): ContextPositiveItem => {
    const children = childrenFromDrafts(
      root.children,
      usedKeys,
      wires,
      compiledOnlyIds,
      editableGroupModeIds,
    )
    return children.length ? { ...root.item, children } : root.item
  }

  const seatBoard = live?.board ?? { cards: [], connections: [], outputs: [] }
  const assignedNoteIds = new Set(
    participants.map((participant) => participant.noteId).filter((id): id is string => Boolean(id)),
  )
  const sharedRoots = mode === 'debate'
    ? roots.filter((root) => !assignedNoteIds.has(root.entry.cardId))
    : roots

  const strongPositiveItems: ContextItem[] = [
    ...sharedRoots.filter((root) => root.item.strength === 'strong').map(finalizeRoot),
    ...childrenFromDrafts(strongOrphans, usedKeys, wires, compiledOnlyIds, editableGroupModeIds),
  ]
  const lightPositiveItems: ContextItem[] = [
    ...sharedRoots.filter((root) => root.item.strength !== 'strong').map(finalizeRoot),
    ...childrenFromDrafts(orphans, usedKeys, wires, compiledOnlyIds, editableGroupModeIds),
  ]

  const colors = seatColors(participants, id => seatBoard.cards.find(c => c.id === id), live?.state.versions)
  const group = groupView(live, compiled)
  const speakerItems: ContextSpeakerItem[] = participants.map((participant, index) => {
    const { note, privateNotes, mods } = debateSpeakerSeat(participant, seatBoard, participants)
    const seatColor = colors[index]
    const modelName = roomModelLabel(participant.provider ?? 'openrouter', participant.model)
    const key = uniqueKey(usedKeys, `speaker:${participant.id}`, `speaker:${participant.id}:${index}`)
    const turn = group?.turn(participant)
    const secondary = group && !turn ? 'Not mentioned' : undefined
    const own = live ? debateSpeakerAssets({ participant, participants, board: live.board }) : []
    const notSent = imagesNotSentTo(participant, live, withOwnAssets(own, compiled.assets))
    const unread = unreadItems(turn, key, seatBoard.cards, group?.roster)
    if (!note) {
      const { name, model } = standaloneName(participant, group?.roster)
      return {
        kind: 'speaker',
        key,
        participantId: participant.id,
        seatColor,
        modelName,
        title: name,
        secondary,
        chips: <>{model && <Badge>{model}</Badge>}{partialChip(Boolean(notSent))}</>,
        children: unread.length ? unread : undefined,
        renderBody: () => (
          <>
            <p className="context-surface__pending">
              {!turn ? NOT_MENTIONED : turn.checkpoint
                ? 'Remembers this chat. Receives only what is new since its last reply.'
                : 'Receives the full conversation and any shared Cards.'}
            </p>
            {notSentLine(notSent)}
          </>
        ),
      }
    }
    const seatWire = rootId
      ? connections.find(
          (conn) =>
            conn.from.cardId === note.id
            && conn.to.cardId === rootId
            && conn.role === 'feeds'
            && conn.polarity === 'helps',
        )
      : undefined
    const heldBack = debateHeldBackCards(participant, seatBoard, participants)
    const read = (card: Card): PrivateReading => ({
      text: privateBriefText(seatBoard, card, participants, participant),
      note: privateSummaryNote(seatBoard, card, participants, participant),
      assets: privateAssets(seatBoard, card, participants, participant),
      heldBack: heldBack.get(card.id) ?? [],
    })
    const children = unread.concat(buildPrivateNoteTree(
      read,
      heldBack,
      note,
      privateNotes,
      seatBoard,
      participant.id,
      usedKeys,
    ).concat(debateSpeakerMods({ board: seatBoard, participants, participant }).flatMap((context, modIndex) => {
      const mod = mods[modIndex]
      if (!mod) return []
      const key = `private:${participant.id}:${mod.id}`
      return [{
        kind: 'private-note' as const, key: uniqueKey(usedKeys, key, key), cardId: mod.id, title: context.title,
        renderBody: () => <MarkdownPreview className="context-surface__mod-projection" text={renderModBlockEntry(context)} emptyText={words.peekNoText} />,
      }]
    })))
    return {
      kind: 'speaker',
      key,
      participantId: participant.id,
      cardId: note.id,
      connectionId: seatWire?.id,
      seatColor,
      modelName,
      title: aiCardDisplayName(note, seatBoard.cards) ?? modelName,
      secondary,
      chips: <><Badge>{modelName}</Badge>{partialChip(heldBack.has(note.id) || Boolean(notSent))}</>,
      children: children.length ? children : undefined,
      renderBody: () => <><PrivateBody read={() => read(note)} />{notSentLine(notSent)}</>,
    }
  })

  const modItems: ContextModItem[] = compiled.preview.mods.map((mod, index) => {
    const kind = modKinds[index]
    return {
      kind: 'mod',
      key: uniqueKey(
        usedKeys,
        mod.connectionId ? `mod:${mod.connectionId}` : `mod:${mod.cardId}:${index}`,
        `mod:${mod.cardId}:${index}`,
      ),
      cardId: mod.cardId,
      connectionId: mod.connectionId,
      title: mod.label || words.addMod,
      secondary: modActiveSummary(mod) || undefined,
      kindIcon: kind ? <ModKindIcon kind={kind as ModKind} className="context-item__mod-icon" /> : undefined,
      renderBody: () => (
        <MarkdownPreview
          className="context-surface__mod-projection"
          text={mod.markdown}
          emptyText={words.peekNoText}
        />
      ),
    }
  })

  const avoidItems: ContextAvoidItem[] = avoidEntries.map(({ entry, index }) => {
    const wire = entry.connectionId ? wires.get(entry.connectionId) : undefined
    const editable = Boolean(
      rootId
      && wire
      && wire.from.cardId === entry.cardId
      && wire.to.cardId === rootId
      && wire.role === 'feeds'
      && wire.polarity === 'pushesAgainst'
      && entry.hop === 1,
    )
    const strength: ConnectionStrength =
      (editable ? wire?.strength : undefined)
      ?? entry.strength
      ?? 'strong'
    const groupFields = groupFieldsForEntry(entry, wires, compiledOnlyIds)
    if (groupFields.groupModeEditable && entry.connectionId) {
      editableGroupModeIds.add(entry.connectionId)
    }
    return {
      kind: 'avoid',
      key: uniqueKey(
        usedKeys,
        entry.connectionId ? `avoid:${entry.connectionId}` : `avoid:${entry.cardId}:${index}`,
        `avoid:${entry.cardId}:${index}`,
      ),
      cardId: entry.cardId,
      connectionId: entry.connectionId,
      strength,
      editable,
      title: entryTitle(entry),
      ...groupFields,
      secondary: entry.reason,
      chips: entryChips(entry),
      budgetStatus: entry.budgetStatus,
      renderBody: () => <EntryBody item={entry} compiledOnly={compiledOnlyIds.has(entry.cardId)}
        inFull={sentInFullInstead(entry, wires, compiledOnlyIds)} />,
    }
  })

  const ownerKey = rootId ?? 'board'
  const guidance: ContextSyntheticItem | undefined = guidanceText
    ? {
        kind: 'guidance',
        key: `guidance:${ownerKey}`,
        title: words.peekBoardGuidance,
        chips: <Chip tone="scope">{words.board}</Chip>,
        renderBody: () => (
          <MarkdownPreview
            className="context-surface__card-markdown"
            text={guidanceText}
            emptyText={words.peekNoText}
          />
        ),
      }
    : undefined

  const chatMessages = group?.history ?? (mode === 'chat' ? live?.state.chatMessages ?? [] : [])
  const history: ContextSyntheticItem | undefined = chatMessages.length
    ? {
        kind: 'history',
        key: `history:${ownerKey}`,
        title: chatHistoryLabel('This chat', chatMessages.length),
        renderBody: () => <ChatTranscript messages={chatMessages} roster={group?.roster} />,
      }
    : undefined

  const sections: ContextSection[] = []
  if (mode === 'debate' && speakerItems.length) {
    sections.push({ id: 'speakers', title: words.peekSpeakers, items: speakerItems })
  }
  if (mode === 'debate') {
    const sharedAll = [...strongPositiveItems, ...lightPositiveItems]
    if (sharedAll.length) {
      const subgroups: Array<{ id: 'strong' | 'light'; title: string; items: readonly ContextItem[] }> = []
      if (strongPositiveItems.length) {
        subgroups.push({ id: 'strong', title: words.strong, items: strongPositiveItems })
      }
      if (lightPositiveItems.length) {
        subgroups.push({ id: 'light', title: words.weak, items: lightPositiveItems })
      }
      sections.push({
        id: 'shared',
        title: words.ctxSharedContext,
        items: sharedAll,
        ...(subgroups.length > 1 ? { subgroups } : {}),
      })
    }
  } else {
    if (strongPositiveItems.length) {
      sections.push({ id: 'strong', title: words.strong, items: strongPositiveItems })
    }
    if (lightPositiveItems.length) {
      sections.push({ id: 'light', title: words.weak, items: lightPositiveItems })
    }
  }
  if (modItems.length) sections.push({ id: 'mods', title: words.peekModifiers, items: modItems })
  if (avoidItems.length) sections.push({ id: 'avoid', title: words.peekAvoid, items: avoidItems })

  const allItems: ContextItem[] = [
    ...sections.flatMap((section) => section.items),
    ...(guidance ? [guidance] : []),
    ...(history ? [history] : []),
  ]
  let compacted = 0
  let pending = 0
  let omitted = 0
  const tally = (status: ContextPreviewBudgetStatus | undefined) => {
    if (status === 'compacted') compacted += 1
    else if (status === 'will-compact') pending += 1
    else if (status === 'dropped') omitted += 1
  }
  const tallyStack: ContextItem[] = [...allItems]
  while (tallyStack.length > 0) {
    const item = tallyStack.pop()!
    tally(item.budgetStatus)
    if ('children' in item && item.children?.length) {
      for (const child of item.children) tallyStack.push(child)
    }
  }

  const editableConnectionIds = new Set<string>()
  for (const item of [...strongPositiveItems, ...lightPositiveItems, ...avoidItems]) {
    if ((item.kind === 'positive' || item.kind === 'avoid') && item.editable) {
      editableConnectionIds.add(item.connectionId)
    }
  }

  const only = mode === 'debate' ? undefined : live?.participants[0]
  return {
    mode,
    notSent: only && imagesNotSentTo(only, live, compiled.assets),
    task: mode === 'answer' ? overviewAnswerTask(compiled) || undefined : undefined,
    guidance,
    history,
    sections,
    totalCount: countContextItems(allItems),
    compacted,
    pending,
    omitted,
    editableConnectionIds,
    editableGroupModeIds,
  }
}

function overviewAnswerTask(compiled: CompiledInstruction): string {
  const task = compiled.sections.task.trim()
  return task === ANSWER_TASK_FALLBACK ? '' : task
}

function modActiveSummary(item: ContextPreviewModEntry): string {
  const { sentences, treatment } = item.context
  const active = sentences
    .filter((sentence) => !sentence.mute && sentence.text.trim())
    .map((sentence) => sentence.text.trim().replace(/\.$/, ''))
    .join(' · ')
  return active || sentences.find((sentence) => sentence.text.trim())?.text.trim() || treatment
}

function ChatTranscript({ messages, roster }: { messages: readonly RoomMessage[]; roster?: readonly RoomAddress[] }) {
  return (
    <ol className="context-surface__transcript">
      {messages.map((message) => (
        <li
          key={message.id}
          className="context-surface__transcript-turn"
          data-role={message.role}
        >
          <span className="context-surface__transcript-role t-micro">
            {message.role === 'user'
              ? words.you
              : roster?.find(p => p.id === message.participantId)?.name ?? (message.model ? roomModelLabel(message.provider ?? 'openrouter', message.model) : words.followUpAssistant)}
          </span>
          <MarkdownPreview
            className="context-surface__card-markdown"
            text={message.text}
            emptyText={message.streaming ? words.transcriptStreaming : words.peekNoText}
          />
          {message.error && <p className="context-surface__transcript-error t-hint">{message.error}</p>}
        </li>
      ))}
    </ol>
  )
}

function speakerLabel(live: LiveAskContext, participant: DebateParticipant, roster?: readonly RoomAddress[]) {
  const note = live.board.cards.find((card) => card.id === participant.noteId)
  const label = aiCardDisplayName(note, live.board.cards)
  if (label) return label + ' · ' + roomModelLabel(participant.provider ?? 'openrouter', participant.model)
  const { name, model } = standaloneName(participant, roster)
  return model ? name + ' · ' + model : name
}

function ContextPromptView({ compiled, live }: { compiled: CompiledInstruction; live?: LiveAskContext }) {
  const mode: AskMode = live?.state.mode ?? 'answer'
  const participants = live?.participants ?? []
  const catalog = useOpenRouterCatalog()
  const group = useMemo(() => groupView(live, compiled), [live, compiled])
  const initialSpeaker = (group && participants.find(group.turn) || participants[0])?.id
  const [speakerId, setSpeakerId] = useState<string | undefined>(initialSpeaker)
  const lastSpeakerIndexRef = useRef(0)
  const chosenIndex = participants.findIndex((participant) => participant.id === speakerId)
  const selectedSpeaker = chosenIndex >= 0
    ? participants[chosenIndex]
    : participants.length
      ? participants[Math.min(lastSpeakerIndexRef.current, participants.length - 1)]
      : undefined
  if (chosenIndex >= 0) lastSpeakerIndexRef.current = chosenIndex

  const pending = useMemo(() => {
    if (!live) return ''
    const text = live.activeDraft.trim()
    const parent = live.replyTo && live.state.chatMessages.find(m => m.id === live.replyTo?.id)
    return parent && text && live.replyTo ? replyText(text, parent, live.replyTo) : text
  }, [live])

  const turn = useMemo(() => {
    if (!live || !selectedSpeaker) return
    if (group) return group.turn(selectedSpeaker)
    const provider = selectedSpeaker.provider ?? live.board.aiSettings?.provider ?? 'openrouter'
    if (provider === 'openrouter') return
    return roomTurnPrompt({
      board: live.board, cardId: live.askAiCardId, participants, speaker: selectedSpeaker,
      history: activeVersion(live.state)?.messages ?? [], compiled, provider, task: live.activeDraft.trim(),
      followUp: mode === 'chat', pending,
    })
  }, [compiled, live, mode, participants, selectedSpeaker, group, pending])
  const text = useMemo(() => {
    if (!live) return compiled.text
    const sent = (prompt: AskPrompt) => selectedSpeaker ? withoutImagesNotSent(
      prompt, selectedSpeaker.provider ?? live.board.aiSettings?.provider ?? 'openrouter', selectedSpeaker.model,
    ).instruction : prompt.instruction
    if (turn) return [turn.guidance, sent(turn.delta)].filter(Boolean).join('\n\n')
    if (group) return NOT_MENTIONED
    if (mode === 'answer') return sent(answerPrompt(compiled))
    return sent(chatPrompt(compiled, withReplyContext(live.state.chatMessages), pending))
  }, [compiled, live, mode, turn, group, pending, selectedSpeaker, catalog])

  const feedbackKey = `${mode}\u0000${selectedSpeaker?.id ?? ''}\u0000${text}`

  const caption = turn?.checkpoint ? 'Next message' : turn?.reset ? 'Current context' : words.peekRawLabel
  let sourceControl: ReactNode = <span className="context-surface__raw-label t-micro">{caption}</span>
  if (live && mode === 'debate' && participants.length > 0) {
    sourceControl = (
      <div className="context-surface__raw-source">
        <Segmented<string>
          ariaLabel={words.peekSpeakerPrompt}
          className="room-speaker-tabs"
          value={selectedSpeaker?.id ?? ''}
          options={participants.map((participant) => ({
            value: participant.id, label: speakerLabel(live, participant, group?.roster),
          }))}
          onValueChange={setSpeakerId}
        />
        {(live.state.debateMessages.length > 0 || live.activeDraft.trim()) && (
          <span className="context-surface__raw-caption t-micro">{turn?.checkpoint ? caption : words.peekCurrentHistory}</span>
        )}
      </div>
    )
  }

  return (
    <div className="context-surface__sections">
      <section className="context-surface__raw-box" aria-label={words.peekRawLabel}>
        <div className="context-surface__raw-head">
          {sourceControl}
          {text.trim() && <CopyPromptButton text={text} feedbackKey={feedbackKey} />}
        </div>
        {text.trim()
          ? <pre className="context-surface__raw-text">{text}</pre>
          : <p className="result-empty">{words.peekNoText}</p>}
      </section>
    </div>
  )
}

function CopyPromptButton({ text, feedbackKey }: { text: string; feedbackKey: string }) {
  const [state, setState] = useState<{ key: string; status: 'copied' | 'failed' } | null>(null)
  const timerRef = useRef<number | null>(null)
  const mountedRef = useRef(false)
  const latestKeyRef = useRef(feedbackKey)
  latestKeyRef.current = feedbackKey

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = null
    setState(null)
  }, [feedbackKey])

  const status = state && state.key === feedbackKey ? state.status : null
  const copy = async () => {
    const requestedKey = feedbackKey
    const ok = await writeTextToClipboard(text)
    if (!mountedRef.current || latestKeyRef.current !== requestedKey) return
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    timerRef.current = null
    if (ok) {
      setState({ key: requestedKey, status: 'copied' })
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        setState(null)
      }, 1200)
    } else {
      setState({ key: requestedKey, status: 'failed' })
    }
  }

  return (
    <span className="context-surface__copy">
      {status === 'failed' && (
        <span className="context-surface__copy-status t-micro" role="status">{words.contextCopyFailed}</span>
      )}
      <Button variant="quiet" size="compact" onClick={() => void copy()}>
        {status === 'copied' ? words.copied : words.copy}
      </Button>
    </span>
  )
}
