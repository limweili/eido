import type { NodeProps } from '@xyflow/react'
import { ArrowUp, Check, CodeXml, Copy, Eye, RotateCcw, RotateCw, Square } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { readAskV3State } from '../../brain/askMode'
import { askInlineOutputText, chosenInlineAnswer } from '../../brain/askOutput'
import { followUpDiscussionSection } from '../../brain/followUpThread'
import {
  buildGroupDigestInstruction,
  DEFAULT_COMPRESSION_PROMPT,
  groupPromptForEditing,
  groupContentMembers,
  groupModeToSend,
  groupRelationshipText,
  hasOnlyImagesTheSummaryCannotRead,
} from '../../brain/groupDigestFreshness'
import { renderModBlockEntry } from '../../brain/modBlock'
import { modelLabel } from '../../brain/models'
import { useOpenRouterCatalog } from '../../brain/openRouterCatalog'
import { cancelAiRun, runGroupCompression } from '../../brain/runEngine'
import { cardLabel, cardText, chosenVersion, isCutOffVersion, textHasContent } from '../../graph/graphHelpers'
import { unreadableCardMessage } from '../../graph/boardSemantics'
import { useGraph } from '../../graph/store'
import { isUnavailableAsset } from '../../graph/unreadable'
import type { BoardChange } from '../../graph/boardChange'
import type { Card, CardAsset, Output } from '../../graph/types'
import { readModContext } from '../../mods/prompt'
import { followCardTextLink } from '../cardLinks'
import { writeTextToClipboard } from '../../shared/clipboardText'
import { renderMarkdown } from '../../shared/markdown'
import { useAutoGrow } from '../../shared/useAutoGrow'
import { words } from '../../shared/words'
import { ModalShell, useDialogs } from '../../ui/overlays'
import {
  Badge,
  Button,
  Callout,
  Chip,
  Field,
  FieldLabel,
  IconButton,
  StateWord,
  TextArea,
} from '../../ui/primitives'
import { RoomModelPicker } from './RoomModelPicker'
import {
  boardSnapshotNow,
  useOutputForResultCard,
  useRunById,
  useSourceChangeStatus,
} from '../graphSelectors'
import { dragBlockingClass, useWheelGate } from '../cardInteraction'
import { ContextList, goToContextCard, type ContextMemberItem, type ContextRowKey } from '../ContextList'
import { MarkdownPreview } from '../MarkdownPreview'
import { VersionContext } from '../VersionContext'
import { CardShell } from './CardShell'
import { SourceChangedBadge } from './SourceChangedBadge'
import { VersionSwitcher } from './VersionSwitcher'
import { incompleteFailureText, provisionalReasonLabel, shownFailureText } from './cardChrome'
import {
  NO_LAUNCH,
  deriveCompactionView,
  latestCompactionRun,
  settleLaunch,
  startLaunch,
  type CompactionLaunch,
} from './groupCompactionMachine'

let groupMemberSemanticProjectionVisitCount = 0
let groupMemberDetailsProjectionCount = 0

export function groupMemberSemanticProjectionVisitCountForTests(): number {
  return groupMemberSemanticProjectionVisitCount
}

export function resetGroupMemberSemanticProjectionVisitCountForTests(): void {
  groupMemberSemanticProjectionVisitCount = 0
}

export function groupMemberDetailsProjectionCountForTests(): number {
  return groupMemberDetailsProjectionCount
}

export function resetGroupMemberDetailsProjectionCountForTests(): void {
  groupMemberDetailsProjectionCount = 0
}

type GroupMemberReadingProjection = Readonly<{
  kind: Card['kind']
  markdown: string
  versions: readonly Readonly<{
    id: string
    number: number
    text: string
    chosen: boolean
    kept: boolean
    incomplete?: boolean
  }>[]
  discussion: string
  assets: readonly Readonly<{ id: string; kind: string; name: string; unavailable?: boolean }>[]
}>

export function groupMemberReadingProjection(
  member: Card,
  output: Output | undefined,
): GroupMemberReadingProjection {
  groupMemberDetailsProjectionCount += 1
  const unreadable = unreadableCardMessage(member)
  if (unreadable) return { kind: member.kind, markdown: unreadable, versions: [], discussion: '', assets: [] }
  const assets = (member.assets ?? []).map((asset) => ({
    id: asset.id, kind: asset.kind, name: asset.name,
    ...(isUnavailableAsset(asset) ? { unavailable: true } : {}),
  }))
  if (member.kind === 'mod' && member.modV2) {
    return {
      kind: member.kind,
      markdown: renderModBlockEntry(readModContext(member.modV2)),
      versions: [],
      discussion: '',
      assets,
    }
  }
  if (member.kind === 'result' && output?.versions.length) {
    const chosen = chosenVersion(output)
    return {
      kind: member.kind,
      markdown: '',
      versions: output.versions.map((version) => ({
        id: version.id,
        number: version.number,
        text: version.text,
        chosen: version.id === chosen?.id,
        kept: Boolean(version.accepted),
        ...(isCutOffVersion(version) ? { incomplete: true } : {}),
      })),
      discussion: chosen ? followUpDiscussionSection(chosen.followUpThread?.messages ?? []) : '',
      assets,
    }
  }
  if (member.kind === 'askAi') {
    const askState = readAskV3State(member.meta)
    if (askState.mode === 'answer' && askState.answerVersions.length > 0) {
      const chosen = chosenInlineAnswer(askState)
      return {
        kind: member.kind,
        markdown: '',
        versions: askState.answerVersions.map((version) => ({
          id: version.id,
          number: version.number,
          text: version.text,
          chosen: version.id === chosen?.id,
          kept: Boolean(version.accepted),
        })),
        discussion: '',
        assets,
      }
    }
    const inlineText = askInlineOutputText(boardSnapshotNow(), member)
    return {
      kind: member.kind,
      markdown: inlineText || cardText(member),
      versions: [],
      discussion: '',
      assets,
    }
  }
  return { kind: member.kind, markdown: cardText(member), versions: [], discussion: '', assets }
}

function GroupMemberReading({ projection }: { projection: GroupMemberReadingProjection }) {
  return (
    <div className={`group-member-reading group-member-reading--${projection.kind}`}>
      {projection.versions.length > 0 ? (
        projection.versions.map((version) => (
          <section
            key={version.id}
            className="group-member-version"
            data-chosen={version.chosen || undefined}
          >
            <div className="group-member-version__head">
              <span className="group-member-version__number t-micro">v{version.number}</span>
              {version.kept && <Chip tone="go">{words.kept}</Chip>}
              {version.chosen && <Chip tone="scope">{words.groupChosenVersion}</Chip>}
              {version.incomplete && <Chip tone="avoid">{words.groupIncompleteVersion}</Chip>}
            </div>
            <MarkdownPreview
              className="context-surface__card-markdown"
              text={version.text}
              emptyText={words.peekNoText}
            />
          </section>
        ))
      ) : (
        <MarkdownPreview
          className="context-surface__card-markdown"
          text={projection.markdown}
          emptyText={words.peekNoText}
        />
      )}
      {projection.discussion && (
        <MarkdownPreview
          className="context-surface__card-markdown group-member-discussion"
          text={projection.discussion}
          emptyText={words.peekNoText}
        />
      )}
      {projection.assets.length > 0 && (
        <div className="context-surface__assets">
          {projection.assets.map((asset) => (
            <span className="context-surface__asset" key={asset.id}>
              {asset.kind}: {asset.name}{asset.unavailable && ` · ${words.assetUnavailable}`}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

export function GroupMemberBody({ memberId }: { memberId: string }) {
  const member = useGraph((state) => state.graph().cardById(memberId))
  const output = useGraph((state) => {
    const card = state.graph().cardById(memberId)
    return card?.kind === 'result' ? state.graph().outputForResultCard(memberId) : undefined
  })
  const projection = useMemo(
    () => (member ? groupMemberReadingProjection(member, output) : undefined),
    [member, output],
  )
  if (!projection) return <p className="result-empty t-prose-s">{words.peekNoText}</p>
  return <GroupMemberReading projection={projection} />
}

function useGroupRelationshipText(groupId: string): string {
  return useGraph((state) => {
    const graph = state.graph()
    const group = graph.cardById(groupId)
    if (!group) return ''
    const members = graph.membersOf(groupId)
    if (!members.length) return ''
    const connections = graph.connectionsAmong(members.map((member) => member.id))
    if (!connections.length) return ''
    return groupRelationshipText({ connections }, group, members)
  })
}

export function GroupContentsReading({
  groupId,
  fallbackText,
  fallbackAssets = [],
}: {
  groupId: string
  fallbackText?: string
  fallbackAssets?: readonly CardAsset[]
}) {
  const exists = useGraph((state) => Boolean(state.graph().cardById(groupId)))
  const unreadable = useGraph((state) => {
    const group = state.graph().cardById(groupId)
    return group && unreadableCardMessage(group)
  })
  const members = useGraph(useShallow((state) => groupContentMembers(state.graph().membersOf(groupId))
    .concat(state.graph().membersOf(groupId).filter((member) => member.kind === 'mod'
      && member.assets?.some((asset) => fallbackAssets.some((sent) => sent.id === asset.id))))))
  const relationships = useGroupRelationshipText(groupId)
  if (!exists) {
    return (
      <>
        <MarkdownPreview
          className="context-surface__card-markdown"
          text={fallbackText ?? ''}
          emptyText={words.peekNoText}
        />
        {fallbackAssets.length > 0 && (
          <div className="context-surface__assets">
            {fallbackAssets.map((asset) => (
              <span className="context-surface__asset" key={asset.id}>
                {asset.kind}: {asset.name}
              </span>
            ))}
          </div>
        )}
      </>
    )
  }
  if (!members.length) return <p className="result-empty t-prose-s">{words.groupNoMembers}</p>
  return (
    <div className="group-contents-reading">
      {unreadable && <p className="t-hint">{unreadable}</p>}
      {members.map((member) => (
        <section key={member.id} className="group-contents-reading__member">
          <h4 className="group-contents-reading__title t-label">{cardLabel(member)}</h4>
          <GroupMemberBody memberId={member.id} />
        </section>
      ))}
      {relationships && (
        <MarkdownPreview
          className="context-surface__card-markdown group-contents-reading__relationships"
          text={relationships}
          emptyText={words.peekNoText}
        />
      )}
    </div>
  )
}

type GroupMemberSemanticProjectionCache = {
  cards: readonly Card[] | undefined
  outputs: ReturnType<typeof useGraph.getState>['outputs'] | undefined
  changeSeq: number | undefined
  members: readonly Card[]
  memberIds: Set<string>
  resultOutputIds: Set<string>
  resultOutputs: Map<string, Output>
}

function createGroupMemberSemanticProjectionCache(): GroupMemberSemanticProjectionCache {
  return {
    cards: undefined,
    outputs: undefined,
    changeSeq: undefined,
    members: [],
    memberIds: new Set(),
    resultOutputIds: new Set(),
    resultOutputs: new Map(),
  }
}

const GROUP_MEMBER_GEOMETRY_ASPECTS = new Set(['position', 'size', 'layer'])

type GroupMemberRenderedField = 'id' | 'kind' | 'title' | 'blocks' | 'modV2' | 'meta'

const GROUP_MEMBER_RENDERED_FIELD_RECORD = {
  id: true,
  kind: true,
  title: true,
  blocks: true,
  modV2: true,
  meta: true,
} satisfies Record<GroupMemberRenderedField, true>

const GROUP_MEMBER_RENDERED_FIELDS = Object.keys(
  GROUP_MEMBER_RENDERED_FIELD_RECORD,
) as GroupMemberRenderedField[]

function sameGroupMemberRenderedSemantics(
  previous: readonly Card[],
  next: readonly Card[],
): boolean {
  if (previous.length !== next.length) return false
  return next.every((member, index) => {
    const prior = previous[index]
    return Boolean(prior) && GROUP_MEMBER_RENDERED_FIELDS.every(
      (field) => Object.is(prior[field], member[field]),
    )
  })
}

function sameResultOutputs(
  previous: ReadonlyMap<string, Output>,
  next: ReadonlyMap<string, Output>,
): boolean {
  if (previous.size !== next.size) return false
  for (const [outputId, output] of next) {
    if (previous.get(outputId) !== output) return false
  }
  return true
}

function groupMemberChangeIsSemantic(
  state: ReturnType<typeof useGraph.getState>,
  groupId: string,
  change: BoardChange,
  cache: GroupMemberSemanticProjectionCache,
): boolean {
  const cardChange = change.cards
  if (cardChange) {
    if ((cardChange.removed ?? []).some((cardId) => cache.memberIds.has(cardId))) return true
    for (const cardId of cardChange.added ?? []) {
      if (state.graph().cardById(cardId)?.groupId === groupId) return true
    }
    const updated = cardChange.updated ?? []
    if (updated.length) {
      if (!change.cardAspects?.length) {
        if (updated.some((cardId) => cache.memberIds.has(cardId))) return true
      } else if (!change.cardAspects.every((aspect) => GROUP_MEMBER_GEOMETRY_ASPECTS.has(aspect))) {
        if (change.cardAspects.includes('grouping') || change.cardAspects.includes('order')) return true
        if (updated.some((cardId) => cache.memberIds.has(cardId))) return true
      }
    }
  }

  const outputChange = change.outputs
  if (outputChange) {
    if ((outputChange.removed ?? []).some((outputId) => cache.resultOutputIds.has(outputId))) return true
    for (const outputId of [...(outputChange.added ?? []), ...(outputChange.updated ?? [])]) {
      if (cache.resultOutputIds.has(outputId)) return true
      const output = state.outputs.find((candidate) => candidate.id === outputId)
      if (output && cache.memberIds.has(output.resultCardId)) return true
    }
  }
  return false
}

function groupMemberSemanticProjection(
  state: ReturnType<typeof useGraph.getState>,
  groupId: string,
  cache: GroupMemberSemanticProjectionCache,
): readonly Card[] {
  if (cache.cards === state.cards && cache.outputs === state.outputs) return cache.members

  const emission = state.lastBoardChange
  if (
    cache.cards &&
    cache.outputs &&
    emission &&
    cache.changeSeq !== undefined &&
    emission.seq === cache.changeSeq + 1 &&
    !groupMemberChangeIsSemantic(state, groupId, emission.change, cache)
  ) {
    cache.cards = state.cards
    cache.outputs = state.outputs
    cache.changeSeq = emission.seq
    return cache.members
  }

  const graph = state.graph()
  const members = [...graph.membersOf(groupId)]
  const memberIds = new Set<string>()
  const resultOutputIds = new Set<string>()
  const resultOutputs = new Map<string, Output>()
  for (const member of members) {
    groupMemberSemanticProjectionVisitCount += 1
    memberIds.add(member.id)
    if (member.kind !== 'result') continue
    const output = graph.outputForResultCard(member.id)
    if (output) {
      resultOutputIds.add(output.id)
      resultOutputs.set(output.id, output)
    }
  }
  const canonicalMembers =
    sameGroupMemberRenderedSemantics(cache.members, members) &&
    sameResultOutputs(cache.resultOutputs, resultOutputs)
      ? cache.members
      : members
  cache.cards = state.cards
  cache.outputs = state.outputs
  cache.changeSeq = emission?.seq ?? state.boardChangeSeq
  cache.members = canonicalMembers
  cache.memberIds = memberIds
  cache.resultOutputIds = resultOutputIds
  cache.resultOutputs = resultOutputs
  return canonicalMembers
}

export function GroupCard({ id, selected, data }: NodeProps) {
  const dialogs = useDialogs()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [showExactText, setShowExactText] = useState(false)
  const [copiedVersionId, setCopiedVersionId] = useState<string | null>(null)
  const [contextOpen, setContextOpen] = useState(false)
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<ContextRowKey>>(() => new Set())
  const [launch, setLaunch] = useState<CompactionLaunch>(NO_LAUNCH)
  const versionTextWheelGate = useWheelGate(true)
  const nameEditStartRef = useRef('')
  const promptFieldRef = useRef<HTMLTextAreaElement | null>(null)
  const copyTimerRef = useRef<number | null>(null)
  const compactionHeadingId = useId()
  const contextHeadingId = useId()
  const rawPromptId = useId()
  const group = useGraph(useShallow((s) => {
    const found = s.graph().cardById(id)
    return {
      exists: Boolean(found),
      title: s.waitingText[id]?.title ?? found?.title,
      compressionPrompt: found?.compressionPrompt,
    }
  }))
  const memberProjectionCache = useMemo(
    () => createGroupMemberSemanticProjectionCache(),
    [id],
  )
  const members = useGraph((state) => groupMemberSemanticProjection(state, id, memberProjectionCache))
  useOpenRouterCatalog()
  const notCompacted = useGraph((s) => {
    const card = detailsOpen ? s.graph().cardById(id) : undefined
    const members = s.graph().membersOf(id)
    if (!card || !hasOnlyImagesTheSummaryCannotRead(boardSnapshotNow(), card, members)) return undefined
    return groupModeToSend(boardSnapshotNow(), card, members, 'compress') === 'full' ? words.groupOnlyImages : words.groupKeepsSummary
  })
  const compactable = groupContentMembers(members).length > 0 && !notCompacted
  const output = useOutputForResultCard(id)
  const setCardTitle = useGraph((s) => s.setCardTitle)
  const recordCardContentEdited = useGraph((s) => s.recordCardContentEdited)
  const setGroupCompressionPrompt = useGraph((s) => s.setGroupCompressionPrompt)
  const deleteCard = useGraph((s) => s.deleteCard)
  const reorderGroupMembers = useGraph((s) => s.reorderGroupMembers)
  const chooseVersion = useGraph((s) => s.chooseVersion)
  const setVersionAccepted = useGraph((s) => s.setVersionAccepted)
  const setKeyPromptOpen = useGraph((s) => s.setKeyPromptOpen)
  const dismissSourceChanges = useGraph((s) => s.dismissSourceChanges)

  const versions = output?.versions ?? []
  const chosen = chosenVersion(output)
  const chosenId = output?.chosenVersionId ?? chosen?.id
  const chosenRun = useRunById(chosen?.fromRunId)
  const sourceStatus = useSourceChangeStatus(chosen)
  const exactCompressionText = useGraph((s) => {
    if (!detailsOpen || !showExactText) return ''
    const groupCard = s.graph().cardById(id)
    if (!groupCard) return ''
    return buildGroupDigestInstruction(boardSnapshotNow(), groupCard, [...s.graph().membersOf(id)])
  })
  const latestRun = useGraph(useShallow((s) => latestCompactionRun(s.graph().runsForCard(id))))

  useEffect(() => () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
  }, [])

  const hasChosenText = useMemo(
    () => detailsOpen && textHasContent(chosen?.text ?? ''),
    [chosen?.text, detailsOpen],
  )

  const memberItems = useMemo<ContextMemberItem[]>(
    () => members.map((member) => ({
      kind: 'member',
      key: `member:${member.id}`,
      cardId: member.id,
      title: cardLabel(member),
      renderBody: () => <GroupMemberBody memberId={member.id} />,
    })),
    [members],
  )

  if (!group.exists) return null

  const nameFieldId = `group-name-${id}`
  const promptFieldId = `group-prompt-${id}`
  const view = deriveCompactionView({
    members: members.length,
    versions: versions.length,
    latestRun,
    launch,
    chosen,
  })
  const failedVersion = versions.find((version) => version.fromRunId === latestRun?.id)
  const refused = launch.kind === 'refused' && launch.baselineRunId === (latestRun?.id ?? null)
  const failureText = view.kind !== 'failed' ? ''
    : isCutOffVersion(chosen) ? incompleteFailureText(chosenRun?.errorMessage,
      refused || (latestRun?.status === 'failed' && latestRun.id !== chosen?.fromRunId)
        ? { key: view.errorMessage } : undefined)
      : shownFailureText(view.errorMessage, hasChosenText ? 'earlier' : 'nothing', failedVersion)
  const runningCompression = view.kind === 'running'
  const showPreviewStage = view.kind !== 'none' && view.kind !== 'empty'
  const copied = Boolean(chosen && copiedVersionId === chosen.id)

  const onCopyVersion = async () => {
    if (!chosen) return
    const versionId = chosen.id
    if (await writeTextToClipboard(chosen.text)) {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
      setCopiedVersionId(versionId)
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null
        setCopiedVersionId(null)
      }, 1200)
    }
  }

  const onRunCompression = async () => {
    if (runningCompression) {
      cancelAiRun(id)
      return
    }
    if (!compactable) return
    const started = startLaunch(latestRun)
    setLaunch(started)
    const outcome = await runGroupCompression(id)
    const noKey = !outcome.ok && outcome.reason === 'no-key'
    setLaunch(settleLaunch(started, !outcome.ok && !noKey))
    if (noKey) setKeyPromptOpen(true)
  }

  const dismissDetails = () => {
    setShowExactText(false)
    setDetailsOpen(false)
  }

  const onDeleteGroup = async () => {
    const groupId = id
    const confirmed = await dialogs.confirm({
      title: words.deleteGroup,
      message: words.deleteGroupConfirm,
      confirmLabel: words.deleteGroup,
      tone: 'danger',
    })
    if (!confirmed) return
    deleteCard(groupId)
    dismissDetails()
    setContextOpen(false)
  }

  const toggleExpanded = (key: ContextRowKey) => {
    setExpandedKeys((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const versionControls = versions.length > 1 ? (
    <VersionSwitcher
      versions={versions}
      chosenId={chosenId}
      selected={!!selected}
      onChoose={(versionId) => {
        if (output) chooseVersion(output.id, versionId)
      }}
    />
  ) : versions.length === 1 && versions[0] ? (
    <Chip tone="neutral" className="group-version-single">v{versions[0].number}</Chip>
  ) : null

  const previewStage = (
    <div className="group-version-review">
      {(versionControls || chosenRun || sourceStatus || (runningCompression && hasChosenText)) && (
        <div className="group-version-review__head">
          {versionControls}
          {runningCompression && hasChosenText && (
            <StateWord tone="running">{words.runningState}</StateWord>
          )}
          {(chosenRun || (chosen && sourceStatus)) && (
            <div className="card-meta t-micro">
              {chosenRun && (
                <span className="card-meta__model" title={chosenRun.model}>
                  {modelLabel(chosenRun.model)}
                </span>
              )}
              {chosen && (
                <SourceChangedBadge
                  status={sourceStatus}
                  selected={!!selected}
                  onDismiss={(signature) => dismissSourceChanges(chosen.id, signature)}
                />
              )}
            </div>
          )}
        </div>
      )}
      {hasChosenText && chosen ? (
        <div
          className="result-text markdown e-prose t-prose-s group-version-text"
          ref={versionTextWheelGate}
          onClick={followCardTextLink}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(chosen.text) }}
        />
      ) : runningCompression ? (
        <div className="result-text e-prose t-prose-s group-version-text">
          <StateWord tone="running" className="result-empty">{words.runningState}</StateWord>
        </div>
      ) : null}
      {view.kind === 'failed' ? (
        <div className="group-version-feedback">
          <StateWord tone="failed">{words.couldntRun}</StateWord>
          <Callout tone="avoid" className="result-provisional-callout">
            {failureText}
          </Callout>
        </div>
      ) : view.kind === 'provisional' ? (
        <Callout tone="attention" className="result-provisional-callout">
          {provisionalReasonLabel(view.reason)}
        </Callout>
      ) : null}
      {(hasChosenText || (output && chosen) || (chosenRun && chosen)) && (
        <div className="group-version-actions">
          {hasChosenText && (
            <IconButton
              label={copied ? words.copied : words.copy}
              tooltip={copied ? words.copied : words.copy}
              tooltipOpen={copied}
              icon={<Copy aria-hidden="true" />}
              variant="ghost"
              size="inline"
              onClick={onCopyVersion}
            />
          )}
          {output && chosen && (
            <IconButton
              label={words.keepThis}
              tooltip={chosen.accepted ? words.unkeep : words.keepThis}
              icon={<Check aria-hidden="true" />}
              variant="ghost"
              size="inline"
              className="group-version-keep e-icon-button--go-selected"
              pressed={Boolean(chosen.accepted)}
              onClick={() => setVersionAccepted(output.id, chosen.id)}
            />
          )}
          {chosenRun && chosen && (
            <IconButton
              label={words.showWhatAiUsed}
              tooltip={words.showWhatAiUsed}
              icon={<Eye aria-hidden="true" />}
              variant="ghost"
              size="inline"
              onClick={() => setContextOpen(true)}
            />
          )}
        </div>
      )}
    </div>
  )

  const promptValue = groupPromptForEditing({ compressionPrompt: group.compressionPrompt })
  const isPromptEdited = promptValue !== DEFAULT_COMPRESSION_PROMPT
  const primaryActionLabel = runningCompression ? words.cancel : words.groupCompress
  const primaryActionIcon = runningCompression ? (
    <Square size={12} fill="currentColor" aria-hidden="true" />
  ) : versions.length > 0 ? (
    <RotateCw size={14} aria-hidden="true" />
  ) : (
    <ArrowUp size={15} aria-hidden="true" />
  )

  return (
    <>
      <CardShell
        id={id}
        kind="group"
        selected={!!selected}
        data={data}
        headActions={
          <div className="group-head-meta">
            <StateWord>
              {members.length} {members.length === 1 ? words.groupItemSingular : words.groupItemPlural}
            </StateWord>
            <IconButton
              variant="ghost"
              size="compact"
              label={words.groupDetails}
              tooltip={words.groupDetails}
              icon={<Eye aria-hidden="true" />}
              className={dragBlockingClass(!!selected)}
              onClick={(event) => {
                event.stopPropagation()
                setDetailsOpen(true)
              }}
            />
          </div>
        }
      >
        <div className="card-body group-frame-space" />
      </CardShell>
      <ModalShell
        open={detailsOpen}
        title={words.groupDetailsTitle}
        dismissOnBackdrop
        className="group-modal"
        onDismiss={dismissDetails}
        footer={
          <Button className="group-modal-delete" variant="danger" onClick={onDeleteGroup}>
            {words.deleteGroup}
          </Button>
        }
      >
        {detailsOpen && (
          <>
            <div className="group-modal-section group-name">
              <FieldLabel htmlFor={nameFieldId}>{words.groupName}</FieldLabel>
              <Field
                id={nameFieldId}
                className="group-modal-field group-modal-name"
                value={group.title ?? ''}
                placeholder={words.groupNamePlaceholder}
                onFocus={() => {
                  nameEditStartRef.current = group.title ?? ''
                }}
                onChange={(event) => setCardTitle(id, event.target.value)}
                onBlur={(event) => {
                  if (event.target.value !== nameEditStartRef.current) recordCardContentEdited(id, 'title')
                }}
              />
            </div>

            <section
              className="group-modal-section group-compaction"
              aria-labelledby={compactionHeadingId}
            >
              <div className="group-compaction__heading">
                <h3 id={compactionHeadingId} className="group-modal-section__title t-title">
                  {words.settingsCompactionTitle}
                </h3>
                <Chip tone="scope">{words.compactionWhenNeeded}</Chip>
              </div>
              <p className="group-compaction__cue">{notCompacted ?? words.groupAutoCue}</p>
              <div className="group-compaction-card">
                {showPreviewStage && previewStage}
                <div className="group-compaction-dock">
                  <div className="ask-composer group-compaction-composer">
                    <GroupCompactionEditor
                      groupId={id}
                      fieldId={promptFieldId}
                      promptValue={promptValue}
                      inputRef={promptFieldRef}
                      onSubmit={() => {
                        if (!runningCompression && compactable) void onRunCompression()
                      }}
                    />
                    <div className="ask-composer-bar">
                      <div className="ask-composer-bar__left">
                        <RoomModelPicker
                          cardId={id} variant="ghost"
                          ariaLabel={words.modelLabel}
                          className="ask-composer-model group-compaction-model"
                        />
                      </div>
                      <div className="ask-composer-bar__right">
                        {isPromptEdited && (
                          <Button
                            variant="ghost"
                            size="compact"
                            className="group-compaction-reset"
                            onPointerDown={(event) => event.preventDefault()}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => {
                              setGroupCompressionPrompt(id, DEFAULT_COMPRESSION_PROMPT)
                              recordCardContentEdited(id, 'groupPrompt')
                              promptFieldRef.current?.focus()
                            }}
                          >
                            <RotateCcw size={12} aria-hidden="true" />
                            <span>{words.groupReset}</span>
                          </Button>
                        )}
                        <IconButton
                          variant="ghost"
                          size="compact"
                          className="group-compaction-raw-toggle"
                          label={showExactText ? words.groupHideRawPrompt : words.groupRawPrompt}
                          tooltip={showExactText ? words.groupHideRawPrompt : words.groupRawPrompt}
                          icon={<CodeXml size={14} aria-hidden="true" />}
                          aria-expanded={showExactText}
                          aria-controls={rawPromptId}
                          onClick={() => setShowExactText((visible) => !visible)}
                        />
                        <IconButton
                          variant={runningCompression ? 'quiet' : 'primary'}
                          size="compact"
                          label={primaryActionLabel}
                          tooltip={primaryActionLabel}
                          icon={primaryActionIcon}
                          className={`ask-primary-btn group-compaction-run ${runningCompression ? 'is-stop' : ''}`}
                          onClick={onRunCompression}
                          disabled={!runningCompression && !compactable}
                        />
                      </div>
                    </div>
                  </div>
                </div>
                {showExactText && (
                  <GroupRawPrompt id={rawPromptId} text={exactCompressionText} />
                )}
              </div>
            </section>

            <section
              className="group-modal-section group-context"
              aria-labelledby={contextHeadingId}
            >
              <div className="group-context__heading">
                <h3 id={contextHeadingId} className="group-modal-section__title t-title">
                  {words.peekTitle}
                </h3>
                <Badge>{members.length}</Badge>
              </div>
              {members.length === 0 ? (
                <div className="group-empty t-hint">{words.groupNoMembers}</div>
              ) : (
                <ContextList
                  items={memberItems}
                  ariaLabel={words.peekTitle}
                  expandedKeys={expandedKeys}
                  onToggleExpanded={toggleExpanded}
                  onGoToCard={(cardId) => goToContextCard(cardId, dismissDetails)}
                  onReorder={(band, memberIds) => {
                    if (band === 'members') reorderGroupMembers(id, memberIds)
                  }}
                />
              )}
            </section>
          </>
        )}
      </ModalShell>
      {contextOpen && chosen && (
        <VersionContext
          version={chosen}
          onClose={() => setContextOpen(false)}
          onNavigate={dismissDetails}
        />
      )}
    </>
  )
}

function GroupCompactionEditor({
  groupId,
  fieldId,
  promptValue,
  inputRef,
  onSubmit,
}: {
  groupId: string
  fieldId: string
  promptValue: string
  inputRef: { current: HTMLTextAreaElement | null }
  onSubmit: () => void
}) {
  const setPrompt = useGraph((s) => s.setGroupCompressionPrompt)
  const recordCardContentEdited = useGraph((s) => s.recordCardContentEdited)
  const promptRef = useAutoGrow(promptValue, false, { skipWhileFocused: false })
  const baselineRef = useRef(promptValue)

  useEffect(() => {
    if (promptValue === DEFAULT_COMPRESSION_PROMPT) {
      baselineRef.current = DEFAULT_COMPRESSION_PROMPT
    }
  }, [promptValue])

  useEffect(() => {
    inputRef.current = promptRef.current
    return () => {
      inputRef.current = null
    }
  }, [inputRef, promptRef])

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      event.stopPropagation()
      onSubmit()
    }
  }

  return (
    <div className="group-compaction-editor">
      <TextArea
        ref={promptRef}
        id={fieldId}
        aria-label={words.groupPrompt}
        className="ask-composer-input group-compaction-input"
        value={promptValue}
        placeholder={words.groupPromptPlaceholder}
        rows={2}
        onFocus={() => {
          baselineRef.current = promptValue
        }}
        onChange={(event) => setPrompt(groupId, event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={(event) => {
          if (event.target.value !== baselineRef.current) {
            recordCardContentEdited(groupId, 'groupPrompt')
            baselineRef.current = event.target.value
          }
        }}
      />
    </div>
  )
}

function GroupRawPrompt({ id, text }: { id: string; text: string }) {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)
  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])
  useEffect(() => setCopied(false), [text])
  return (
    <section id={id} className="context-surface__raw-box" aria-label={words.groupPrompt}>
      <div className="context-surface__raw-head">
        <span className="context-surface__raw-label t-micro">{words.peekRawLabel}</span>
        <Button
          variant="quiet"
          size="compact"
          onClick={async () => {
            if (!(await writeTextToClipboard(text))) return
            if (timerRef.current !== null) window.clearTimeout(timerRef.current)
            setCopied(true)
            timerRef.current = window.setTimeout(() => {
              timerRef.current = null
              setCopied(false)
            }, 1200)
          }}
        >
          {copied ? words.copied : words.copy}
        </Button>
      </div>
      <pre className="context-surface__raw-text">{text}</pre>
    </section>
  )
}
