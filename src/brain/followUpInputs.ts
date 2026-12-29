import { contractFor } from '../graph/contextContracts'
import { graphIndexForBoard, type BoardGraphIndex } from '../graph/graphIndex'
import type { Card, CardKind, Connection, ConnectionGroupMode, FollowUpInput, OutputVersion, RunRecord, SavedBoard } from '../graph/types'
import { isV2ModCard } from '../mods/card'
import { readModContext } from '../mods/prompt'
import { FOLLOW_UP_INPUT_LIMITS } from '../shared/followUpInputLimits'
import { noteLinkPreviews } from '../shared/linkPreview'
import { stableContentHash } from '../shared/stableHash'
import { snapshotModValues } from '../mods/snapshot'
import { renderCard } from './cardBlock'
import { contextEntryForCard, contextLabel, renderTask, type ContextEntry } from './compiler'
import { groupContentMembers, groupMemberCompressionText, groupModeToSend, isGroupDigestCurrent, withoutUnsettledGroupDigest } from './groupDigestFreshness'
import { cardLabel, membersOf } from '../graph/graphHelpers'
import { renderModBlockEntry, renderModsBlock } from './modBlock'
import { saysImagesNotSent } from './imageInput'
import { quotedNames } from './modScope'
import { completedDiscussion } from './followUpDelivery'
import { createSourceContextSnapshot } from './sourceContext'

const BUILD_ON_FRAMING = "Use this as primary material. Preserve the user's framing and build directly from it."
const INFLUENCES_FRAMING =
  'Use these as ambient color and secondary signals. Let them subtly shape tone, associations, and options, but do not treat them as requirements or make them the focal point.'
const ALREADY_EXPLORED_FRAMING =
  'These are explored dead ends. Do not reuse their approach or merely avoid their exact words; steer toward structurally different directions.'

export type FollowUpInputState = 'available' | 'changed' | 'summarized' | 'already-included' | 'empty' | 'needs-summary' | 'too-large'
export type FollowUpInputCandidate = Readonly<{
  sourceId: string
  title: string
  kind: CardKind
  preview: string
  state: FollowUpInputState
  suggested: boolean
  role: 'direct' | 'light' | 'avoid' | 'mod'
  versionNumber?: number
  assetCount: number
}>
export type MaterializedFollowUpInput =
  | Readonly<{ ok: true; input: FollowUpInput }>
  | Readonly<{ ok: false; reason: 'missing-version' | 'missing-card' | 'self-reference' | 'empty' | 'needs-summary' | 'too-large' | 'already-included' }>

type InputContext = {
  board: SavedBoard
  graph: BoardGraphIndex
  version: OutputVersion
  run: RunRecord
  resultId: string
  connections: Map<string, Connection>
  previous: Map<string, FollowUpInput>
  coveringGroups: Map<string, boolean>
}
type Inspection = { candidate: FollowUpInputCandidate; input: FollowUpInput }

export function listFollowUpInputCandidates(
  board: SavedBoard, versionId: string, pending: readonly FollowUpInput[] = [],
): FollowUpInputCandidate[] {
  const context = inputContext(board, versionId, pending)
  if (!context) return []
  return board.cards.flatMap((card) => {
    const inspection = inspect(context, card)
    return inspection ? [inspection.candidate] : []
  })
}

export function suggestFollowUpInputs(
  board: SavedBoard, versionId: string, pending: readonly FollowUpInput[] = [],
): FollowUpInputCandidate[] {
  const context = inputContext(board, versionId, pending)
  if (!context) return []
  const sourceIds = new Set([
    ...context.connections.keys(),
    ...(context.version.sourceContext?.sources.map((source) => source.cardId)
      ?? [...context.run.usedCardIds, ...context.run.modIds]),
    ...context.previous.keys(),
  ])
  return [...sourceIds].flatMap((sourceId) => {
    const card = context.graph.cardById(sourceId)
    const candidate = card && inspect(context, card)?.candidate
    return candidate?.suggested && ['available', 'changed', 'summarized'].includes(candidate.state)
      ? [candidate] : []
  })
}

export function materializeFollowUpInput(
  board: SavedBoard, versionId: string, sourceId: string,
  options: Readonly<{ pending?: readonly FollowUpInput[]; resend?: boolean }> = {},
): MaterializedFollowUpInput {
  const context = inputContext(board, versionId, options.pending ?? [])
  if (!context) return { ok: false, reason: 'missing-version' }
  const card = context.graph.cardById(sourceId)
  if (!card) return { ok: false, reason: 'missing-card' }
  if (selfReference(context, card)) return { ok: false, reason: 'self-reference' }
  const inspection = inspect(context, card)
  if (!inspection || inspection.candidate.state === 'empty') return { ok: false, reason: 'empty' }
  if (inspection.candidate.state === 'needs-summary') return { ok: false, reason: 'needs-summary' }
  if (inspection.candidate.state === 'too-large'
    || ((options.pending?.length ?? 0) >= FOLLOW_UP_INPUT_LIMITS.maxInputs
      && !options.pending?.some((input) => input.sourceId === sourceId))) {
    return { ok: false, reason: 'too-large' }
  }
  const stagedAssetChars = (options.pending ?? []).filter((input) => input.sourceId !== sourceId)
    .reduce((sum, input) => sum + (input.assets ?? []).reduce((size, asset) => size + asset.dataUrl.length, 0), 0)
  const addedAssetChars = (inspection.input.assets ?? []).reduce((size, asset) => size + asset.dataUrl.length, 0)
  if (stagedAssetChars + addedAssetChars > FOLLOW_UP_INPUT_LIMITS.maxTotalAssetDataUrlLength) {
    return { ok: false, reason: 'too-large' }
  }
  if (inspection.candidate.state === 'already-included' && !options.resend) {
    return { ok: false, reason: 'already-included' }
  }
  return { ok: true, input: { ...inspection.input,
    ...(inspection.input.assets ? { assets: inspection.input.assets.map((asset) => ({ ...asset })) } : {}),
  } }
}

function inputContext(board: SavedBoard, versionId: string, pending: readonly FollowUpInput[]): InputContext | undefined {
  const graph = graphIndexForBoard(board)
  const located = graph.versionById(versionId)
  const run = located && graph.runById(located.version.fromRunId)
  if (!located || !run) return undefined
  const connections = new Map<string, Connection>()
  for (const id of run.usedConnectionIds) {
    const connection = graph.connectionById(id)
    if (connection) connections.set(connection.from.cardId, connection)
  }
  for (const targetId of [run.askAiCardId, located.output.resultCardId]) {
    for (const connection of graph.incomingConnections(targetId)) connections.set(connection.from.cardId, connection)
  }
  const previous = new Map<string, FollowUpInput>()
  for (const message of completedDiscussion(located.version.followUpThread?.messages ?? [])) {
    if (message.role !== 'user') continue
    for (const input of message.inputs ?? []) previous.set(input.sourceId, input)
  }
  for (const input of pending) previous.set(input.sourceId, input)
  return { board, graph, version: located.version, run, resultId: located.output.resultCardId, connections, previous,
    coveringGroups: new Map() }
}

const isAvoid = (connection: Connection | undefined) => connection?.polarity === 'pushesAgainst'

function connectionFor({ connections }: InputContext, card: Card | undefined): Connection | undefined {
  return card && (connections.get(card.id) ?? (card.groupId ? connections.get(card.groupId) : undefined))
}

function isAvoidedMod(context: InputContext, card: Card): boolean {
  if (card.kind !== 'mod') return false
  const { graph, run, resultId } = context
  const outgoing = graph.outgoingConnections(card.id)
  const direct = outgoing.filter(({ to }) => to.cardId === run.askAiCardId || to.cardId === resultId)
  if (direct.length) return direct.every(isAvoid)
  const routes = outgoing
    .filter(({ id, to }) => run.usedConnectionIds.includes(id) || run.usedCardIds.includes(to.cardId))
    .map((connection) => isAvoid(connection) || isAvoid(connectionFor(context, graph.cardById(connection.to.cardId))))
  const groupConnection = card.groupId ? context.connections.get(card.groupId) : undefined
  if (groupConnection) routes.push(isAvoid(groupConnection))
  return routes.length > 0 && routes.every(Boolean)
}

function someGroupWasCut({ graph, run }: InputContext): boolean {
  const cut = [...(run.contextBudget?.compactedCardIds ?? []), ...(run.contextBudget?.droppedCardIds ?? [])]
  return cut.some((id) => (graph.cardById(id)?.kind ?? 'group') === 'group')
}

function isCoveredByGroup(context: InputContext, card: Card): boolean {
  const group = card.groupId && card.kind !== 'mod' && context.connections.has(card.groupId)
    ? context.graph.cardById(card.groupId) : undefined
  if (!group) return false
  const known = context.coveringGroups.get(group.id)
  if (known !== undefined) return known
  const state = inspect(context, group)?.candidate.state
  const covers = state !== undefined && state !== 'needs-summary' && state !== 'too-large'
  context.coveringGroups.set(group.id, covers)
  return covers
}

function selfReference(context: InputContext, card: Card): boolean {
  return card.id === context.resultId || (card.kind === 'group'
    && context.graph.membersOf(card.id).some((member) => member.id === context.resultId))
}

function inspect(context: InputContext, card: Card): Inspection | undefined {
  if (selfReference(context, card) || contractFor(card.kind).contributes === 'nothing') return undefined
  const connection = connectionFor(context, card)
  const role = card.kind === 'mod' ? 'mod' : isAvoid(connection) ? 'avoid'
    : connection?.strength === 'weak' ? 'light' : 'direct'
  const original = context.version.sourceContext?.sources.find((source) => source.cardId === card.id)
  const groupMode = card.kind === 'group'
    ? groupModeToSend(context.board, card, context.graph.membersOf(card.id), connection?.meta?.groupMode ?? original?.groupMode ?? 'full')
    : undefined
  const { entry, sourceVersion, body, links, groupMods, assets, title, text, fingerprint, sourceHash, tooLarge } =
    projectCard(context, card, connection, groupMode, role)
  const prior = context.previous.get(card.id)
  const originallySelected = context.run.askAiCardId === card.id
    || context.run.modIds.includes(card.id) || (role !== 'mod' && context.run.usedCardIds.includes(card.id))
  const groupId = role !== 'mod' && !context.connections.has(card.id) ? card.groupId : undefined
  const wasSentAs = (cardIds: readonly string[] | undefined) =>
    cardIds !== undefined && (cardIds.includes(card.id) || (groupId !== undefined && cardIds.includes(groupId)))
  const originallyDropped = wasSentAs(context.run.contextBudget?.droppedCardIds)
  const originallySummarized = wasSentAs(context.run.contextBudget?.compactedCardIds)
  const sawOriginal = originallySelected && !originallyDropped
  const originalMatches = sawOriginal && (original ? original.hash === sourceHash : assets.length === 0)
  const originalFull = originalMatches && links.length === 0
    && ((groupId !== undefined && original?.label === cardLabel(card) && !originallySummarized
      && !someGroupWasCut(context))
      || originalContains(context, card, entry, body, role))
  const imagesNotSent = saysImagesNotSent(context.run.compiledInstruction, assets)
  const onlyMods = groupMods !== '' && !groupContentMembers(context.graph.membersOf(card.id)).length
  const needsSummary = groupMode === 'compress' && !isGroupDigestCurrent(context.board, card)
    && groupContentMembers(context.graph.membersOf(card.id)).length > 0
  const state: FollowUpInputState = needsSummary ? 'needs-summary' : !body.trim() && assets.length === 0 && links.length === 0 && !onlyMods ? 'empty'
    : tooLarge ? 'too-large'
      : prior ? prior.fingerprint === fingerprint ? 'already-included' : 'changed'
        : originalFull ? imagesNotSent ? 'available' : 'already-included' : sawOriginal && originallySummarized ? 'summarized'
          : sawOriginal ? 'changed' : 'available'
  const suggested = Boolean(prior) || (!isAvoidedMod(context, card)
    && (context.connections.has(card.id) || ((sawOriginal || (originallySelected && connection !== undefined)) && !isCoveredByGroup(context, card))))
  const replaces = prior?.fingerprint ?? (sawOriginal ? original?.hash : undefined)
  return {
    candidate: {
      sourceId: card.id, title, kind: card.kind, preview: [body, ...links, groupMods].filter(Boolean).join('\n\n').slice(0, 220),
      state, suggested,
      role, ...(sourceVersion ? { versionNumber: sourceVersion.number } : {}), assetCount: assets.length,
    },
    input: { sourceId: card.id, title, text, fingerprint,
      ...(replaces ? { replaces } : {}), ...(assets.length ? { assets } : {}) },
  }
}

type Projection = ReturnType<typeof buildProjection>
const projectionCache = new WeakMap<Card, {
  connection: Connection | undefined
  groupMode: ConnectionGroupMode | undefined
  version: OutputVersion | undefined
  projection: Projection
}>()

function projectCard(context: InputContext, card: Card, connection: Connection | undefined,
  groupMode: ConnectionGroupMode | undefined, role: FollowUpInputCandidate['role']): Projection {
  const version = card.kind === 'result' || groupMode === 'compress'
    ? context.graph.chosenVersionForResultCard(card.id) : undefined
  if (card.kind === 'group') return buildProjection(context, card, connection, groupMode, role)
  const cached = projectionCache.get(card)
  if (cached && cached.connection === connection && cached.groupMode === groupMode
    && cached.version === version) return cached.projection
  const projection = buildProjection(context, card, connection, groupMode, role)
  projectionCache.set(card, { connection, groupMode, version, projection })
  return projection
}

function buildProjection(context: InputContext, card: Card, connection: Connection | undefined,
  groupMode: ConnectionGroupMode | undefined, role: FollowUpInputCandidate['role']) {
  const board = groupMode === 'compress' ? withoutUnsettledGroupDigest(context.board, card) : context.board
  const entry = contextEntryForCard(board, {
    card, groupMode, relation: role === 'mod' ? undefined : role, reason: connection?.reason,
  })
  const sourceVersion = card.kind === 'result' || (groupMode === 'compress' && board === context.board)
    ? context.graph.chosenVersionForResultCard(card.id) : undefined
  const body = card.kind === 'mod'
    ? isV2ModCard(card) ? renderModBlockEntry(readModContext(card.modV2)) : '' : entry.text
  const links = groupMode === 'full'
    ? context.graph.membersOf(card.id).flatMap((member) => savedLinkText(member, body))
    : groupMode === 'compress' ? [] : savedLinkText(card, body)
  const assets = entry.assets.map(({ kind, name, mimeType, dataUrl }) => ({ kind, name, mimeType, dataUrl }))
  const title = contextLabel(context.board, card) || card.kind
  const versionLabel = sourceVersion ? ` · version ${sourceVersion.number}` : ''
  const groupLabel = groupMode === 'compress' ? ' · saved digest' : groupMode === 'full' ? ' · current members' : ''
  const framing = role === 'avoid' ? ALREADY_EXPLORED_FRAMING : role === 'light' ? INFLUENCES_FRAMING
    : role === 'mod' ? 'Apply these explicitly added Mod settings to this follow-up.' : BUILD_ON_FRAMING
  const groupMods = card.kind === 'group' && role !== 'avoid' ? groupModsText(context, card, title) : ''
  const text = [
    `${title} (${card.kind}${versionLabel}${groupLabel})`, framing, body, ...links, groupMods,
    connection?.reason && role === 'avoid' ? `Reason this path died: ${connection.reason}` : '',
    assets.length ? `Attachments: ${assets.map((asset) => `${asset.name} (${asset.kind})`).join(', ')}` : '',
  ].filter(Boolean).join('\n\n')
  const tooLarge = text.length > FOLLOW_UP_INPUT_LIMITS.maxTextLength
    || title.length > FOLLOW_UP_INPUT_LIMITS.maxTitleLength
    || card.id.length > FOLLOW_UP_INPUT_LIMITS.maxIdentityLength
    || assets.length > FOLLOW_UP_INPUT_LIMITS.maxAssets
    || assets.some((asset) => asset.name.length > FOLLOW_UP_INPUT_LIMITS.maxAssetNameLength
      || asset.mimeType.length > FOLLOW_UP_INPUT_LIMITS.maxMimeTypeLength)
    || assets.reduce((size, asset) => size + asset.dataUrl.length, 0) > FOLLOW_UP_INPUT_LIMITS.maxAssetDataUrlLength
  const fingerprint = tooLarge ? '' : stableContentHash({ role, groupMode, versionNumber: sourceVersion?.number, text, assets })
  const sourceHash = tooLarge ? undefined
    : createSourceContextSnapshot(board, [{ cardId: card.id, groupMode }]).sources[0]?.hash
  return { entry, sourceVersion, body, links, groupMods, assets, title, text, fingerprint, sourceHash, tooLarge }
}

function groupModsText(context: InputContext, group: Card, title: string): string {
  const mods = membersOf(context.board, group.id).flatMap((member) => isV2ModCard(member) && !isAvoidedMod(context, member)
    ? [{ ...readModContext(member.modV2), ...(quotedNames([title]) ? { scope: quotedNames([title]) } : {}) }] : [])
  return renderModsBlock(mods) ?? ''
}

function originalContains({ run, board, graph }: InputContext, card: Card, entry: ContextEntry, body: string, role: FollowUpInputCandidate['role']): boolean {
  const sent = run.compiledInstruction
  if (card.id === run.askAiCardId) return sent.includes(renderTask(body))
  if (role === 'mod') {
    const applied = run.appliedMods.find((mod) => mod.modCardId === card.id)
    return isV2ModCard(card) && applied !== undefined
      && stableContentHash(applied.controlValues) === stableContentHash(snapshotModValues(card.modV2))
  }
  const strength = role === 'direct' ? 'strong' : role
  const legacy = legacySection(sent, role)
  if (sent.includes(renderCard(entry, strength)) || legacy.includes(legacyBullet(entry, role))) return true
  const members = entry.groupMode === 'full' ? graph.membersOf(card.id) : []
  const content = groupContentMembers(members)
  return content.length > 0 && content.length < members.length && legacy !== ''
    && content.every((member) => legacy.includes(groupMemberCompressionText(board, member)))
}

const LEGACY_HEADINGS = { direct: '## BUILD ON', light: '## INFLUENCES', avoid: '## ALREADY EXPLORED' } as const

function legacySection(sent: string, role: keyof typeof LEGACY_HEADINGS): string {
  const heading = LEGACY_HEADINGS[role]
  const start = sent.indexOf(heading)
  if (start < 0) return ''
  const end = sent.indexOf('\n\n## ', start + heading.length)
  return sent.slice(start, end < 0 ? undefined : end)
}

function legacyBullet(entry: ContextEntry, role: keyof typeof LEGACY_HEADINGS): string {
  const body = entry.text.trim()
  const label = entry.label.trim()
  const assets = entry.assets.map((asset) => ` [${asset.kind}: ${asset.name}]`).join('')
  const line = !body
    ? `- ${entry.label || 'Attached context'}:${assets}`
    : label && label !== entry.text.split('\n')[0]?.trim() ? `- ${entry.label}: ${body}${assets}` : `- ${body}${assets}`
  return role === 'avoid' && entry.reason ? `${line}\n  Reason this path died: ${entry.reason}` : line
}

function savedLinkText(card: Card, body: string): string[] {
  const links = new Map<string, string>()
  for (const preview of noteLinkPreviews(card)) {
    if (!body.includes(preview.url)) links.set(preview.url,
      [preview.title, preview.url, preview.description].filter(Boolean).join('\n'))
  }
  if (card.source?.url && !body.includes(card.source.url)) {
    links.set(card.source.url, `Saved source: ${card.source.url}\nRetrieved: ${card.source.retrievedAt}`)
  }
  return [...links.values()]
}
