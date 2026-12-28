import { cardAiSettingsForBoard } from './cardAiSettings'
import {
  boardAiSettingsOf,
} from '../graph/boardAiSettings'
import { cardLabel, cardText, chosenVersion, isCutOffVersion, membersOf } from '../graph/graphHelpers'
import type { Card, Connection, ConnectionGroupMode, Output, OutputVersion, RunRecord, SavedBoard } from '../graph/types'
import { unreadableCard } from '../graph/unreadable'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { stableContentHash } from '../shared/stableHash'
import { isSingleAnswer, readAskV3State } from './askMode'
import { askInlineOutputText, chosenInlineAnswer, isSettledInlineAnswer, resolvedAskAnswerInfo } from './askOutput'
import { followUpDiscussionSection } from './followUpThread'
import { leftOutLine, sendableAssets } from './leftOut'
import { imagesNotSent, readsNoImages, saysImagesNotSent } from './imageInput'
import { quotedNames, singleLineName } from './modScope'

export const DEFAULT_COMPRESSION_PROMPT =
  'Shorten these Cards so another AI can use them in place of the originals. Keep each Card\'s name and every fact, '
  + 'number, requirement, decision and ruled-out direction. Cut repetition. Add nothing.'

const RETIRED_DEFAULT_COMPRESSION_PROMPTS: readonly string[] = [
  'Compact these cards into a short, useful version. Keep the useful distinctions, preserve constraints, and do not add new ideas.',
  'Compress these cards into a short, useful version. Keep the useful distinctions, preserve constraints, and do not add new ideas.',
]

export function groupContentMembers<T extends Pick<Card, 'kind'>>(members: readonly T[]): T[] {
  return members.filter((member) => member.kind !== 'mod')
}

export function groupPromptForEditing(group: Pick<Card, 'compressionPrompt'>): string {
  if (group.compressionPrompt === undefined) return DEFAULT_COMPRESSION_PROMPT
  if (RETIRED_DEFAULT_COMPRESSION_PROMPTS.includes(group.compressionPrompt)) return DEFAULT_COMPRESSION_PROMPT
  return group.compressionPrompt
}

export function compressionPromptFor(group: Pick<Card, 'compressionPrompt'>): string {
  return groupPromptForEditing(group).trim() || DEFAULT_COMPRESSION_PROMPT
}

export function groupMemberCompressionText(board: SavedBoard, member: Card): string {
  const parts: string[] = []
  const title = singleLineName(member.title?.trim() ?? '')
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

    case 'result': {
      parts.push('Type: Result')
      if (title) parts.push(`Title: ${title}`)
      const output = board.outputs.find((candidate) => candidate.resultCardId === member.id)
      if (output?.versions.length) {
        const chosen = chosenVersion(output)
        parts.push(
          'Output versions:\n' +
            output.versions
              .filter((version) => version === chosen || version.accepted || !isCutOffVersion(version))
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

export function groupDigestInput(board: SavedBoard, _group: Card, members: readonly Card[]): string {
  return groupContentMembers(members)
    .map((member, index) => `${index + 1}. ${singleLineName(digestCardLabel(member, board))}\n${groupMemberCompressionText(board, member)}`)
    .join('\n\n')
    .trim()
}

function hasReadableText(member: Card): boolean {
  if (unreadableCard(member)) return false
  return member.kind === 'askAi' || member.kind === 'result' || Boolean(cardText(member).trim())
}

export function hasOnlyImagesTheSummaryCannotRead(board: SavedBoard, group: Card, members: readonly Card[]): boolean {
  const { provider, model } = cardAiSettingsForBoard(board, group)
  if (!readsNoImages(provider, model)) return false
  const content = groupContentMembers(members)
  const assets = content.flatMap(sendableAssets)
  return assets.length > 0 && assets.every((asset) => asset.kind === 'image')
    && !content.some(hasReadableText)
}

export function groupModeToSend(
  board: SavedBoard, group: Card, members: readonly Card[], mode: ConnectionGroupMode,
): ConnectionGroupMode {
  if (mode !== 'compress' || !hasOnlyImagesTheSummaryCannotRead(board, group, members)) return mode
  const { model } = cardAiSettingsForBoard(board, group)
  const output = board.outputs.find((candidate) => candidate.resultCardId === group.id)
  return isDigestCurrent(output, groupDigestCompatibleCacheKeys(board, group, [...members], model), board.runs) ? mode : 'full'
}

export function groupSummaryInput(board: SavedBoard, group: Card, members: readonly Card[]): string {
  return groupModeToSend(board, group, members, 'compress') === 'full' ? '' : groupDigestInput(board, group, members)
}

export function imagesNotInSummaryLine(board: SavedBoard, group: Card, members: readonly Card[]): string {
  const images = groupContentMembers(members).flatMap(sendableAssets).filter((asset) => asset.kind === 'image')
  if (!images.length) return ''
  const summary = chosenDigestVersion(board.outputs.find((output) => output.resultCardId === group.id))
  const run = summary ? board.runs.find((candidate) => candidate.id === summary.fromRunId) : undefined
  const { provider, model } = cardAiSettingsForBoard(board, group)
  const missing = run
    ? images.filter((image) => saysImagesNotSent(run.compiledInstruction, [image]))
    : imagesNotSent(images, provider, model)
  return missing.length
    ? `(Not in this summary because the model that writes it cannot read pictures: ${quotedNames(missing.map((image) => image.name))}.)`
    : ''
}

export function buildGroupDigestInstruction(board: SavedBoard, group: Card, members: readonly Card[]): string {
  return digestInstruction(board, group, members, compressionPromptFor(group), CURRENT_DIGEST_WORDING)
}

function digestInstruction(
  board: SavedBoard,
  group: Card,
  members: readonly Card[],
  prompt: string,
  wording: DigestWording,
): string {
  const input = groupDigestInput(board, group, members) || '(No cards in this group.)'
  const relationships = groupRelationshipText(board, group, members) || '(No direct relationships inside this group.)'
  return (
    `${prompt}\n\n` +
    `Group: ${singleLineName(cardLabel(group))}\n\n` +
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
  const memberById = new Map(groupContentMembers(members).map((member) => [member.id, member] as const))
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
  return digestCacheKeyFor(board, group, members, model, buildGroupDigestInstruction(board, group, members), '')
}

function digestCacheKeyFor(
  board: SavedBoard,
  group: Card,
  members: Card[],
  model: string | undefined,
  instruction: string,
  systemPrompt: string,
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
    systemPrompt,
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
      yield groupDigestCacheKey(board, group, members, model)
      const systemPrompt = boardAiSettingsOf(board)?.systemPrompt ?? ''
      for (const wording of LEGACY_DIGEST_WORDINGS) {
        for (const prompt of legacyCompressionPrompts(group)) {
          yield digestCacheKeyFor(
            board, group, members, model, digestInstruction(board, group, members, prompt, wording), systemPrompt,
          )
        }
      }
    },
  }
}

function legacyCompressionPrompts(group: Pick<Card, 'compressionPrompt'>): readonly string[] {
  const current = compressionPromptFor(group)
  return current === DEFAULT_COMPRESSION_PROMPT ? RETIRED_DEFAULT_COMPRESSION_PROMPTS : [current]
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
  if (!members.length || !groupSummaryInput(board, group, members)) return 'empty'
  const model = cardAiSettingsForBoard(board, group).model || resolveProfileReviewModel(fallbackModel ?? '')
  const output = board.outputs.find((candidate) => candidate.resultCardId === group.id)
  return isDigestCurrent(output, groupDigestCompatibleCacheKeys(board, group, members, model), board.runs)
    ? 'current'
    : 'stale'
}

export function isGroupDigestCurrent(board: SavedBoard, group: Card, fallbackModel?: string): boolean {
  return groupDigestFreshness(board, group, fallbackModel) === 'current'
}

function unsettledCompactedGroupIds(board: SavedBoard): ReadonlySet<string> {
  const unsettled = new Set<string>()
  for (const connection of board.connections) {
    if (connection.meta?.groupMode !== 'compress' || unsettled.has(connection.from.cardId)) continue
    const group = board.cards.find((card) => card.id === connection.from.cardId)
    if (group?.kind === 'group' && !isGroupDigestCurrent(board, group)) unsettled.add(group.id)
  }
  return unsettled
}

function withoutOutputsOf(board: SavedBoard, cardIds: ReadonlySet<string>): SavedBoard {
  const outputs = board.outputs.filter((output) => !cardIds.has(output.resultCardId))
  return outputs.length === board.outputs.length ? board : { ...board, outputs }
}

export function withoutUnsettledGroupDigests(board: SavedBoard): SavedBoard {
  if (!board.outputs.length) return board
  return withoutOutputsOf(board, unsettledCompactedGroupIds(board))
}

export function withoutUnsettledGroupDigest(board: SavedBoard, group: Card): SavedBoard {
  return isGroupDigestCurrent(board, group) ? board : withoutOutputsOf(board, new Set([group.id]))
}

function versionText(version: OutputVersion, chosen: boolean): string {
  const markers = [chosen ? 'chosen' : '', version.accepted ? 'kept' : '', isCutOffVersion(version) ? 'incomplete' : ''].filter(Boolean).join(', ')
  const markerText = markers ? ` (${markers})` : ''
  const base = `v${version.number}${markerText}:\n${version.text.trim() || '(empty)'}`
  const discussion = chosen ? followUpDiscussionSection(version.followUpThread?.messages ?? []) : ''
  return discussion ? `${base}\n\n${discussion}` : base
}

type DigestWording = Readonly<{ guide: string; closing: string }>

function cardTypeGuide(askLine: string, resultLine: string, connectionLine: string, modLine = ''): string {
  return [
    '- Note: source material, facts, observations, or constraints written by the user.',
    askLine,
    resultLine,
    modLine,
    '- Title: a board label. Ignore it unless the user deliberately includes its text.',
    connectionLine,
  ].filter(Boolean).join('\n')
}

const LEGACY_MOD_GUIDE = '- Mod: hand-set guidance. Read its treatment first, then its statements in order.'
const ASK_AI_GUIDE =
  '- Ask AI: a question or action and, when present, its AI-generated Output; compact the settled Output when present, otherwise treat the question as intent.'
const LEGACY_ASK_AI_GUIDE =
  '- Ask AI: a question or action the user wants answered; treat it as intent, not as generated output.'
const RESULT_GUIDE =
  '- Result: AI-generated output from an earlier run; compact the text itself, especially the chosen version.'
const CONNECTION_GUIDE =
  '- Connection: a directed relationship. Strong Connections are primary support; Light Connections are secondary support; Avoid Connections are tensions or constraints.'
const PREVIOUS_CONNECTION_GUIDE =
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
    guide: cardTypeGuide(ASK_AI_GUIDE, RESULT_GUIDE, PREVIOUS_CONNECTION_GUIDE, LEGACY_MOD_GUIDE),
    closing: COMPACTED_CLOSING,
  },
  {
    guide: cardTypeGuide(LEGACY_ASK_AI_GUIDE, RESULT_GUIDE, PREVIOUS_CONNECTION_GUIDE, LEGACY_MOD_GUIDE),
    closing: COMPACTED_CLOSING,
  },
  {
    guide: cardTypeGuide(LEGACY_ASK_AI_GUIDE, RESULT_GUIDE, LEGACY_CONNECTION_GUIDE, LEGACY_MOD_GUIDE),
    closing: COMPACTED_CLOSING,
  },
  {
    guide: cardTypeGuide(
      LEGACY_ASK_AI_GUIDE,
      '- Result: AI-generated output from an earlier run; compress the text itself, especially the chosen version.',
      LEGACY_CONNECTION_GUIDE,
      LEGACY_MOD_GUIDE,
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
  return singleLineName(label).trim().replace(/[.!?]+$/, '')
}
