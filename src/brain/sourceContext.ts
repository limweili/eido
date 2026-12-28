import { cardById, cardLabel, membersOf } from '../graph/graphHelpers'
import type {
  Card,
  CardAsset,
  ConnectionGroupMode,
  OutputVersion,
  SavedBoard,
  SourceContextFingerprint,
  SourceContextSnapshot,
} from '../graph/types'
import { unreadableCard } from '../graph/unreadable'
import { snapshotModPromptSource } from '../mods/snapshot'
import { stableContentHash } from '../shared/stableHash'
import { askOutputPayloadForFingerprint, resolvedLegacyResultOutput } from './askOutput'
import type { CompiledInstruction } from './compiler'
import type { ResolvedConversation } from './conversationCompiler'
import { settledFollowUpMessages } from './followUpThread'

export type SourceContextRef = {
  cardId: string
  groupMode?: ConnectionGroupMode
}

export type SourceContextChange = {
  cardId: string
  kind: SourceContextFingerprint['kind']
  label: string
  groupMode?: ConnectionGroupMode
  reason: 'changed' | 'deleted'
  previousHash: string
  currentHash?: string
}

export type SourceChangeStatus = {
  signature: string
  changes: SourceContextChange[]
}

export function sourceRefsForCompiled(
  rootCardId: string,
  compiled: CompiledInstruction,
): SourceContextRef[] {
  const groupModes = new Map<string, ConnectionGroupMode>()
  for (const entry of [
    ...compiled.sections.buildOn,
    ...compiled.sections.influences,
    ...compiled.sections.alreadyExplored,
  ]) {
    if (entry.groupMode) groupModes.set(entry.cardId, entry.groupMode)
  }

  return normalizeRefs([
    { cardId: rootCardId },
    ...compiled.usedCardIds.map((cardId) => ({ cardId, groupMode: groupModes.get(cardId) })),
  ])
}

export function sourceRefsForConversation(
  conversationCardId: string,
  resolved: ResolvedConversation,
): SourceContextRef[] {
  return normalizeRefs([
    { cardId: conversationCardId },
    ...resolved.participants.flatMap((participant) =>
      sourceRefsForCompiled(participant.cardId, participant.privateContext),
    ),
    ...resolved.sharedContext.map((entry) => ({ cardId: entry.cardId })),
    ...resolved.alreadyExplored.map((entry) => ({ cardId: entry.cardId, groupMode: entry.groupMode })),
    ...resolved.topLevelMods.map((mod) => ({ cardId: mod.cardId })),
  ])
}

export type SourceContextOptions = {
  ownerCardId?: string
  groupContentOnly?: boolean
}

export function createSourceContextSnapshot(
  board: SavedBoard,
  refs: SourceContextRef[],
  options?: SourceContextOptions,
): SourceContextSnapshot {
  return {
    version: 1,
    sources: normalizeRefs(refs)
      .map((ref) => fingerprintSource(board, ref, options?.ownerCardId, options?.groupContentOnly))
      .filter((source): source is SourceContextFingerprint => Boolean(source)),
  }
}

export function sourceChangeStatus(
  board: SavedBoard,
  version: OutputVersion,
  options?: SourceContextOptions,
): SourceChangeStatus | null {
  const snapshot = version.sourceContext
  if (!snapshot?.sources.length) return null

  const ownerCardId = options?.ownerCardId
    ?? (version.fromRunId ? board.runs.find((run) => run.id === version.fromRunId)?.askAiCardId : undefined)

  const changes: SourceContextChange[] = []
  for (const previous of snapshot.sources) {
    const current = fingerprintSource(board, previous, ownerCardId)
    if (!current) {
      changes.push({
        cardId: previous.cardId,
        kind: previous.kind,
        label: previous.label,
        groupMode: previous.groupMode,
        reason: 'deleted',
        previousHash: previous.hash,
      })
      continue
    }
    if (current.hash !== previous.hash && !(previous.kind === 'group' && previous.groupMode === undefined
      && fingerprintSource(board, previous, ownerCardId, true)?.hash === previous.hash)) {
      changes.push({
        cardId: previous.cardId,
        kind: previous.kind,
        label: current.label || previous.label,
        groupMode: previous.groupMode,
        reason: 'changed',
        previousHash: previous.hash,
        currentHash: current.hash,
      })
    }
  }

  if (!changes.length) return null
  const signature = sourceChangeSignature(changes)
  if (version.sourceChangeDismissedSignature === signature) return null
  return { signature, changes }
}

export function sourceChangeSignature(changes: SourceContextChange[]): string {
  return `source:${stableContentHash(
    changes.map((change) => ({
      cardId: change.cardId,
      groupMode: change.groupMode,
      reason: change.reason,
      previousHash: change.previousHash,
      currentHash: change.currentHash,
    })),
  )}`
}

function fingerprintSource(
  board: SavedBoard,
  ref: SourceContextRef,
  ownerCardId?: string,
  groupContentOnly?: boolean,
): SourceContextFingerprint | null {
  const card = cardById(board, ref.cardId)
  if (!card) return null
  const payload = sourcePayload(board, card, ref.groupMode, ownerCardId, groupContentOnly)
  return {
    cardId: card.id,
    kind: card.kind,
    label: cardLabel(card),
    ...(ref.groupMode === undefined ? {} : { groupMode: ref.groupMode }),
    hash: stableContentHash(payload),
  }
}

function sourcePayload(
  board: SavedBoard,
  card: Card,
  groupMode?: ConnectionGroupMode,
  ownerCardId?: string,
  groupContentOnly?: boolean,
): unknown {
  const payload: Record<string, unknown> = {
    kind: card.kind,
    blocks: card.blocks.map((block) => ({
      text: block.text,
      kind: block.kind,
    })),
    assets: normalizeAssets(card.assets),
  }

  const unreadable = unreadableCard(card)
  if (unreadable) payload.unreadable = unreadable.reason

  if (card.kind === 'mod') {
    payload.mod = card.modV2 ? snapshotModPromptSource(card.modV2) : null
  }

  if (card.kind === 'conversation') {
    payload.conversation = {
      style: card.conversationStyle,
      turns: card.conversationTurns,
    }
  }

  if (card.kind === 'result') {
    payload.output = chosenResultPayload(board, card.id)
  }

  if (card.kind === 'askAi' && card.id !== ownerCardId) {
    const askOutput = askOutputPayloadForFingerprint(board, card)
    if (askOutput !== null) payload.askOutput = askOutput
  }

  if (card.kind === 'group') {
    const members = membersOf(board, card.id).filter((member) => !groupContentOnly || member.kind !== 'mod')
    payload.group = {
      mode: groupMode ?? 'digest',
      compressionPrompt: groupMode === 'full' ? undefined : card.compressionPrompt,
      members: members.map((member) => ({
        cardId: member.id,
        hash: stableContentHash(sourcePayload(board, member, undefined, ownerCardId)),
      })),
      digest: groupMode === 'compress' ? chosenResultPayload(board, card.id) : undefined,
    }
  }

  return payload
}

function chosenResultPayload(board: SavedBoard, resultCardId: string): unknown {
  const resolved = resolvedLegacyResultOutput(board, resultCardId)
  if (resolved?.source === 'inline') {
    return {
      versionId: resolved.version.id,
      text: resolved.version.text,
    }
  }
  const output = board.outputs.find((candidate) => candidate.resultCardId === resultCardId)
  if (!output) return null
  const chosenId = output.chosenVersionId ?? output.versions[output.versions.length - 1]?.id
  const chosen = output.versions.find((version) => version.id === chosenId)
  if (!chosen) return null
  const payload: Record<string, unknown> = {
    versionId: chosen.id,
    text: chosen.text,
    transcript: chosen.transcript?.map((message) => ({
      speakerKind: message.speakerKind,
      participantCardId: message.participantCardId,
      text: message.text,
      turnNumber: message.turnNumber,
    })),
    digestKey: chosen.digestKey,
  }
  const followUps = settledFollowUpMessages(chosen.followUpThread?.messages ?? []).map(
    (message) => ({ role: message.role, text: message.text }),
  )
  if (followUps.length) payload.followUps = followUps
  return payload
}

function normalizeAssets(assets: CardAsset[] | undefined): unknown[] {
  return (assets ?? []).map((asset) => ({
    kind: asset.kind,
    name: asset.name,
    mimeType: asset.mimeType,
    dataUrl: asset.dataUrl,
    size: asset.size,
  }))
}

function normalizeRefs(refs: SourceContextRef[]): SourceContextRef[] {
  const seen = new Set<string>()
  const out: SourceContextRef[] = []
  for (const ref of refs) {
    const key = `${ref.cardId}:${ref.groupMode ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(ref)
  }
  return out
}
