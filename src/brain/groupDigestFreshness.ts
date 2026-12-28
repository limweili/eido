import { cardAiSettingsForBoard } from './cardAiSettings'
import {
  boardAiSettingsOf,
} from '../graph/boardAiSettings'
import { cardLabel, cardText, chosenVersion, membersOf } from '../graph/graphHelpers'
import type { Card, Connection, Output, OutputVersion, RunRecord, SavedBoard } from '../graph/types'
import { unreadableCard } from '../graph/unreadable'
import type { Mod, ModKind } from '../mods/model'
import { readModContext } from '../mods/prompt'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { stableContentHash } from '../shared/stableHash'
import { isSingleAnswer, readAskV3State } from './askMode'
import { askInlineOutputText, chosenInlineAnswer, isSettledInlineAnswer, resolvedAskAnswerInfo } from './askOutput'
import { followUpDiscussionSection } from './followUpThread'
import { leftOutLine, sendableAssets } from './leftOut'

export const DEFAULT_COMPRESSION_PROMPT =
  'Compact these cards into a short, useful version. Keep the useful distinctions, preserve constraints, and do not add new ideas.'

const LEGACY_DEFAULT_COMPRESSION_PROMPT =
  'Compress these cards into a short, useful version. Keep the useful distinctions, preserve constraints, and do not add new ideas.'

export function groupPromptForEditing(group: Pick<Card, 'compressionPrompt'>): string {
  if (group.compressionPrompt === undefined) return DEFAULT_COMPRESSION_PROMPT
  if (group.compressionPrompt === LEGACY_DEFAULT_COMPRESSION_PROMPT) return DEFAULT_COMPRESSION_PROMPT
  return group.compressionPrompt
}

export function compressionPromptFor(group: Pick<Card, 'compressionPrompt'>): string {
  return groupPromptForEditing(group).trim() || DEFAULT_COMPRESSION_PROMPT
}

export function groupMemberCompressionText(board: SavedBoard, member: Card): string {
  return memberCompressionText(board, member, 'current')
}

type TreatmentWording = 'current' | 'legacy'

function memberCompressionText(board: SavedBoard, member: Card, treatmentWording: TreatmentWording): string {
  const parts: string[] = []
  const title = member.title?.trim()
  const text = cardText(member)
  const leftOut = leftOutLine(member)
  if (unreadableCard(member)) return [title && `Title: ${title}`, leftOut].filter(Boolean).join('\n')

  switch (member.kind) {
    case 'note':
      parts.push('Type: Note')
      if (title) parts.push(`Title: ${title}`)
      parts.push(`Text:\n${text || '(empty)'}`)
      break

    case 'askAi': {
      parts.push('Type: Ask AI')
      if (title) parts.push(`Title: ${title}`)
      const askState = readAskV3State(member.meta)
      if (isSingleAnswer(board, member)) {
        const answerInfo = resolvedAskAnswerInfo(board, member)
        const pairedQuestion = answerInfo?.source === 'inline'
          ? (answerInfo.prompt !== undefined
              ? answerInfo.prompt
              : askState.answerVersions.length <= 1
                ? text
                : '')
          : text
        if (pairedQuestion) parts.push(`Question or action:\n${pairedQuestion}`)
        if (answerInfo?.text) parts.push(`Output:\n${answerInfo.text}`)
        else if (!pairedQuestion) parts.push('Question or action:\n(empty)')
      } else {
        const inlineOutput = askInlineOutputText(board, member)
        if (inlineOutput) parts.push(`Output:\n${inlineOutput}`)
        else if (text) parts.push(`Question or action:\n${text}`)
        else parts.push('Question or action:\n(empty)')
      }
      break
    }

    case 'mod':
      parts.push('Type: Mod')
      if (title) parts.push(`Title: ${title}`)
      if (member.modV2) {
        const context = readModContext(member.modV2)
        const treatment = treatmentWording === 'legacy'
          ? legacyAutomaticTreatment(member.modV2) ?? context.treatment
          : context.treatment
        parts.push(`Mod title: ${context.title}`)
        parts.push(`How to read it: ${treatment}`)
        parts.push(
          context.sentences.length
            ? `Statements:\n${context.sentences.map((sentence) => `- ${sentence.text}`).join('\n')}`
            : 'Statements: (none)',
        )
      }
      break

    case 'result': {
      parts.push('Type: Result')
      if (title) parts.push(`Title: ${title}`)
      const output = board.outputs.find((candidate) => candidate.resultCardId === member.id)
      if (output?.versions.length) {
        const chosen = chosenVersion(output)
        parts.push(
          'Output versions:\n' +
            output.versions
              .map((version) => versionText(version, version.id === chosen?.id))
              .join('\n\n'),
        )
      } else {
        parts.push(`Text:\n${text || '(no output yet)'}`)
      }
      break
    }

    case 'group':
      parts.push('Type: Group')
      if (title) parts.push(`Title: ${title}`)
      parts.push(`Text:\n${text || '(empty)'}`)
      break

    case 'title':
      parts.push('Type: Title')
      parts.push(`Text:\n${text || '(empty)'}`)
      break
  }
  if (leftOut) parts.push(leftOut)

  return parts.join('\n')
}

export function groupDigestInput(board: SavedBoard, group: Card, members: Card[]): string {
  return digestInputFor(board, group, members, 'current')
}

function digestInputFor(
  board: SavedBoard,
  _group: Card,
  members: Card[],
  treatmentWording: TreatmentWording,
): string {
  return members
    .map((member, index) => {
      const label = digestCardLabel(member, board)
      const text = memberCompressionText(board, member, treatmentWording)
      return `${index + 1}. ${label}\n${text}`
    })
    .join('\n\n')
    .trim()
}

export function buildGroupDigestInstruction(board: SavedBoard, group: Card, members: Card[]): string {
  return digestInstruction(board, group, members, compressionPromptFor(group), CURRENT_DIGEST_WORDING, 'current')
}

function digestInstruction(
  board: SavedBoard,
  group: Card,
  members: Card[],
  prompt: string,
  wording: DigestWording,
  treatmentWording: TreatmentWording,
): string {
  const input = digestInputFor(board, group, members, treatmentWording) || '(No cards in this group.)'
  const relationships = groupRelationshipText(board, group, members) || '(No direct relationships inside this group.)'
  return (
    `${prompt}\n\n` +
    `Group: ${cardLabel(group)}\n\n` +
    `How to read these cards:\n${wording.guide}\n\n` +
    `Cards in this group:\n${input}\n\n` +
    `Relationships in this group:\n${relationships}\n\n` +
    wording.closing
  )
}

export function groupRelationshipText(
  board: Pick<SavedBoard, 'connections'> & Partial<Pick<SavedBoard, 'cards' | 'outputs' | 'runs'>>,
  _group: Card,
  members: readonly Card[],
): string {
  const memberById = new Map(members.map((member) => [member.id, member] as const))
  const lines: string[] = []
  for (const connection of board.connections) {
    const from = memberById.get(connection.from.cardId)
    const to = memberById.get(connection.to.cardId)
    if (from && to) lines.push(`- ${relationshipSentence(from, to, connection, board)}`)
  }
  return lines.join('\n')
}

export function groupRelationshipConnectionIds(board: SavedBoard, members: Card[]): string[] {
  const memberIds = new Set(members.map((member) => member.id))
  return board.connections
    .filter((connection) => memberIds.has(connection.from.cardId) && memberIds.has(connection.to.cardId))
    .map((connection) => connection.id)
}

export function groupDigestCacheKey(
  board: SavedBoard,
  group: Card,
  members: Card[],
  model?: string,
): string {
  return digestCacheKeyFor(board, group, members, model, buildGroupDigestInstruction(board, group, members))
}

function digestCacheKeyFor(
  board: SavedBoard,
  group: Card,
  members: Card[],
  model: string | undefined,
  instruction: string,
): string {
  const assets = members.flatMap((member) => sendableAssets(member).map((asset) => ({
    kind: asset.kind,
    name: asset.name,
    mimeType: asset.mimeType,
    dataUrl: asset.dataUrl,
  })))
  const settings = cardAiSettingsForBoard(board, group)
  const payload = {
    version: 3,
    instruction,
    provider: settings.provider,
    model: model ?? group.model ?? '',
    reasoningEffort: settings.reasoningEffort,
    systemPrompt: boardAiSettingsOf(board)?.systemPrompt ?? '',
    temperature: 0.2,
    assets,
  }
  return `digest:${stableContentHash(payload)}`
}

export function groupDigestCompatibleCacheKeys(
  board: SavedBoard,
  group: Card,
  members: Card[],
  model?: string,
): Iterable<string> {
  return {
    *[Symbol.iterator]() {
      const prompts = equivalentCompressionPrompts(group)
      const treatmentWordings: TreatmentWording[] = members.some(
        (member) => member.kind === 'mod' && member.modV2 && legacyAutomaticTreatment(member.modV2) !== undefined,
      )
        ? ['current', 'legacy']
        : ['current']
      const seen = new Set<string>()
      for (const treatmentWording of treatmentWordings) {
        for (const wording of [CURRENT_DIGEST_WORDING, ...LEGACY_DIGEST_WORDINGS]) {
          for (const prompt of prompts) {
            const key = digestCacheKeyFor(
              board,
              group,
              members,
              model,
              digestInstruction(board, group, members, prompt, wording, treatmentWording),
            )
            if (seen.has(key)) continue
            seen.add(key)
            yield key
          }
        }
      }
    },
  }
}

const LEGACY_AUTOMATIC_TREATMENTS: Partial<Record<ModKind, string>> = {
  slider: 'Each value runs 0 to 100 \u2014 0 not at all, 100 as much as possible.',
  dial: 'Each value runs 0 to 100 \u2014 0 not at all, 100 as much as possible.',
  pad: 'One position on two axes. Each axis runs 0 to 100 between its two named ends \u2014 read both axes together.',
  matrix: 'Each value applies only where it is named. Anything unmentioned is left out on purpose \u2014 do not fill it in.',
}

function legacyAutomaticTreatment(mod: Mod): string | undefined {
  if (mod.treatOverride?.trim()) return undefined
  return LEGACY_AUTOMATIC_TREATMENTS[mod.kind]
}

function equivalentCompressionPrompts(group: Pick<Card, 'compressionPrompt'>): string[] {
  const current = compressionPromptFor(group)
  const stored = group.compressionPrompt?.trim() ?? ''
  const usesDefault =
    !stored || stored === DEFAULT_COMPRESSION_PROMPT || stored === LEGACY_DEFAULT_COMPRESSION_PROMPT
  if (!usesDefault) return [current]
  return [...new Set([current, DEFAULT_COMPRESSION_PROMPT, LEGACY_DEFAULT_COMPRESSION_PROMPT])]
}

export function chosenDigestVersion(output: Output | undefined) {
  return chosenVersion(output)
}

export function isDigestCurrent(
  output: Output | undefined,
  cacheKey: string | Iterable<string>,
  runs?: readonly RunRecord[],
): boolean {
  const chosen = chosenDigestVersion(output)
  if (!chosen?.digestKey) return false
  if (chosen.provisional || !chosen.text.trim()) return false
  if (runs && chosen.fromRunId) {
    const producingRun = runs.find((run) => run.id === chosen.fromRunId)
    if (producingRun && producingRun.status !== 'done') return false
  }
  if (typeof cacheKey === 'string') return chosen.digestKey === cacheKey
  for (const key of cacheKey) {
    if (key === chosen.digestKey) return true
  }
  return false
}

export type GroupDigestFreshness = 'empty' | 'current' | 'stale'

export function groupDigestFreshness(
  board: SavedBoard,
  group: Card,
  fallbackModel?: string,
): GroupDigestFreshness {
  const members = membersOf(board, group.id)
  if (!members.length || !groupDigestInput(board, group, members)) return 'empty'
  const model = resolveProfileReviewModel(
    group.model || fallbackModel || boardAiSettingsOf(board)?.model || '',
  )
  const output = board.outputs.find((candidate) => candidate.resultCardId === group.id)
  return isDigestCurrent(output, groupDigestCompatibleCacheKeys(board, group, members, model), board.runs)
    ? 'current'
    : 'stale'
}

export function isGroupDigestCurrent(board: SavedBoard, group: Card, fallbackModel?: string): boolean {
  return groupDigestFreshness(board, group, fallbackModel) === 'current'
}

export function withoutUnsettledGroupDigests(board: SavedBoard): SavedBoard {
  if (!board.outputs.length) return board
  const compactedGroupIds = new Set(
    board.connections
      .filter((connection) => connection.meta?.groupMode === 'compress')
      .map((connection) => connection.from.cardId),
  )
  if (!compactedGroupIds.size) return board
  const withdrawn = new Set<string>()
  for (const output of board.outputs) {
    if (!compactedGroupIds.has(output.resultCardId)) continue
    const group = board.cards.find((card) => card.id === output.resultCardId)
    if (group?.kind === 'group' && !isGroupDigestCurrent(board, group)) withdrawn.add(group.id)
  }
  if (!withdrawn.size) return board
  return { ...board, outputs: board.outputs.filter((output) => !withdrawn.has(output.resultCardId)) }
}

const INTERRUPTED_GROUP_DIGEST_MESSAGE = 'Compaction was interrupted before it finished.'

/**
 * A Group compression run that is still 'running' when a Board loads was cut
 * short by the app closing, so no live controller will ever settle it. Mark it
 * failed so the Group can be compacted again. Runs in `liveRunIds` are still
 * running in this process and are left alone.
 */
export function settleInterruptedGroupDigestRuns(
  board: SavedBoard,
  liveRunIds: ReadonlySet<string> = new Set(),
  settledAt = new Date().toISOString(),
): SavedBoard {
  const interrupted = board.runs.filter(
    (run) => run.kind === 'groupDigest' && run.status === 'running' && !liveRunIds.has(run.id),
  )
  if (!interrupted.length) return board
  const interruptedRunIds = new Set(interrupted.map((run) => run.id))
  const producedVersionIds = new Set(
    interrupted.flatMap((run) => (run.producedVersionId ? [run.producedVersionId] : [])),
  )
  const runs = board.runs.map((run) => interruptedRunIds.has(run.id)
    ? { ...run, status: 'failed' as const, finishedAt: settledAt, errorMessage: INTERRUPTED_GROUP_DIGEST_MESSAGE }
    : run)
  const outputs = board.outputs.map((output) => {
    if (!output.versions.some((version) => producedVersionIds.has(version.id))) return output
    return {
      ...output,
      versions: output.versions.map((version) => producedVersionIds.has(version.id)
        ? { ...version, provisional: true, provisionalReason: 'failed' as const }
        : version),
    }
  })
  return { ...board, runs, outputs }
}

function versionText(version: OutputVersion, chosen: boolean): string {
  const markers = [chosen ? 'chosen' : '', version.accepted ? 'kept' : ''].filter(Boolean).join(', ')
  const markerText = markers ? ` (${markers})` : ''
  const base = `v${version.number}${markerText}:\n${version.text.trim() || '(empty)'}`
  const discussion = chosen ? followUpDiscussionSection(version.followUpThread?.messages ?? []) : ''
  return discussion ? `${base}\n\n${discussion}` : base
}

type DigestWording = Readonly<{ guide: string; closing: string }>

function cardTypeGuide(askLine: string, resultLine: string, connectionLine: string): string {
  return [
    '- Note: source material, facts, observations, or constraints written by the user.',
    askLine,
    resultLine,
    '- Mod: hand-set guidance. Read its treatment first, then its statements in order.',
    '- Title: a board label. Ignore it unless the user deliberately includes its text.',
    connectionLine,
  ].join('\n')
}

const ASK_AI_GUIDE =
  '- Ask AI: a question or action and, when present, its AI-generated Output; compact the settled Output when present, otherwise treat the question as intent.'
const LEGACY_ASK_AI_GUIDE =
  '- Ask AI: a question or action the user wants answered; treat it as intent, not as generated output.'
const RESULT_GUIDE =
  '- Result: AI-generated output from an earlier run; compact the text itself, especially the chosen version.'
const CONNECTION_GUIDE =
  '- Connection: a directed relationship. Strong positive connections are primary support; Light positive connections are secondary support; Avoid connections are tensions or constraints; Mod connections adjust how the target should be interpreted.'
const COMPACTED_CLOSING = 'Return only the compacted version.'

const CURRENT_DIGEST_WORDING: DigestWording = {
  guide: cardTypeGuide(ASK_AI_GUIDE, RESULT_GUIDE, CONNECTION_GUIDE),
  closing: COMPACTED_CLOSING,
}

const LEGACY_CONNECTION_GUIDE =
  '- Connection: a directed relationship. Strong positive connections are primary support; weak positive connections are secondary support; negative connections are tensions or constraints; Mod connections adjust how the target should be interpreted.'
const LEGACY_DIGEST_WORDINGS: readonly DigestWording[] = [
  {
    guide: cardTypeGuide(LEGACY_ASK_AI_GUIDE, RESULT_GUIDE, CONNECTION_GUIDE),
    closing: COMPACTED_CLOSING,
  },
  {
    guide: cardTypeGuide(LEGACY_ASK_AI_GUIDE, RESULT_GUIDE, LEGACY_CONNECTION_GUIDE),
    closing: COMPACTED_CLOSING,
  },
  {
    guide: cardTypeGuide(
      LEGACY_ASK_AI_GUIDE,
      '- Result: AI-generated output from an earlier run; compress the text itself, especially the chosen version.',
      LEGACY_CONNECTION_GUIDE,
    ),
    closing: 'Return only the compressed version.',
  },
]

function relationshipSentence(
  fromCard: Card,
  toCard: Card,
  connection: Connection,
  board?: Pick<SavedBoard, 'connections'> & Partial<Pick<SavedBoard, 'cards' | 'outputs' | 'runs'>>,
): string {
  const from = sentenceLabel(digestCardLabel(fromCard, board))
  const to = sentenceLabel(digestCardLabel(toCard, board))
  if (connection.role === 'modifies') {
    return `${from} modifies how ${to} should be interpreted.`
  }
  if (connection.polarity === 'pushesAgainst') {
    const weight = connection.strength === 'strong' ? 'strong' : 'light'
    return `${from} creates a ${weight} constraint or tension for ${to}.`
  }
  const weight = connection.strength === 'strong' ? 'primary' : 'secondary'
  return `${from} supports ${to} as ${weight} context.`
}

function digestCardLabel(
  card: Card,
  board?: Pick<SavedBoard, 'connections'> & Partial<Pick<SavedBoard, 'cards' | 'outputs' | 'runs'>>,
): string {
  if (card.kind === 'mod' && card.modV2?.title.trim()) return card.modV2.title.trim()
  if (card.kind === 'askAi' && !card.title?.trim()) {
    let hasInlineAnswer = false
    let prompt: string | undefined
    if (board && board.cards && board.outputs) {
      const info = resolvedAskAnswerInfo(
        board as Pick<SavedBoard, 'cards' | 'connections' | 'outputs'> & Partial<Pick<SavedBoard, 'runs'>>,
        card,
      )
      if (info?.source === 'inline') {
        hasInlineAnswer = true
        prompt = info.prompt
      }
    } else {
      const state = readAskV3State(card.meta)
      if (state.mode === 'answer') {
        const chosen = chosenInlineAnswer(state)
        if (isSettledInlineAnswer(chosen)) {
          hasInlineAnswer = true
          prompt = chosen.prompt !== undefined ? chosen.prompt.trim() : undefined
        }
      }
    }
    if (hasInlineAnswer && prompt !== undefined) {
      const firstLine = prompt.split('\n').map((line) => line.trim()).find(Boolean)
      return firstLine ? (firstLine.length > 60 ? `${firstLine.slice(0, 57)}…` : firstLine) : 'Ask AI'
    }
  }
  return cardLabel(card)
}

function sentenceLabel(label: string): string {
  return label.trim().replace(/[.!?]+$/, '')
}
