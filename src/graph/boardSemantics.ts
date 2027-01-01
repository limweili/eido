import { writeTextToClipboard, type ClipboardTextWriter } from '../shared/clipboardText'
import { readModContext } from '../mods'
import { noteLinkPreviews } from '../shared/linkPreview'
import { rewriteMarkdownProse, unescapeMarkdownPunctuation } from '../shared/markdown'
import { cardKindLabels, words } from '../shared/words'
import {
  creatorKindMatchesFilter,
  effectiveCardCreatorKind,
  type CardCreatorFilter,
} from './cardAuthorship'
import { cardLabel, chosenVersion, isCutOffVersion } from './graphHelpers'
import { graphIndexForBoard, type BoardGraphIndex, type GraphIndexBoard } from './graphIndex'
import type { Card, Connection, Output, OutputVersion, RunRecord } from './types'
import { isUnavailableAsset, unreadableCard } from './unreadable'

export type SemanticBoard = GraphIndexBoard

export type BoardSearchResult = {
  cardId: string
  label: string
  excerpt: string
}

type SemanticCard = Pick<BoardSearchResult, 'cardId' | 'label'> & {
  normalizedText: string
  visibleBody: string
  savedBody: string
  creator: ReturnType<typeof effectiveCardCreatorKind>
}

export function unreadableCardMessage(card: Pick<Card, 'meta'>): string | undefined {
  const unreadable = unreadableCard(card)
  if (!unreadable) return undefined
  return unreadable.reason === 'unsupported' ? words.cardUnsupported : words.cardDamaged
}

export type BoardSearchIndex = ReturnType<typeof createBoardSearchIndex>

function modSemanticLines(card: Card): string[] {
  if (!card.modV2) return []
  const context = readModContext(card.modV2)
  return [context.title, context.treatment, ...context.sentences.map((sentence) => sentence.text)]
}

function versionSemanticLines(version: OutputVersion): string[] {
  return [
    `Version ${version.number}`,
    version.text,
    version.provisionalMessage,
    ...(version.transcript ?? []).flatMap((message) => [message.speakerName, message.text]),
    ...(version.followUpThread?.messages ?? []).flatMap((message) => [message.role, message.text]),
  ].filter((line): line is string => Boolean(line?.trim()))
}

function outputSemanticLines(output: Output | undefined): string[] {
  return output ? output.versions.flatMap(versionSemanticLines) : []
}

function linkPreviewSemanticLines(card: Card): string[] {
  return noteLinkPreviews(card)
    .flatMap((preview) => [preview.title, preview.description, preview.siteName])
    .filter((line): line is string => Boolean(line?.trim()))
}

type MarkdownSource = { text: string }
type ReadMarkdown = (source: MarkdownSource) => string

const shownTexts = new WeakMap<MarkdownSource, { saved: string; shown: string }>()
const savedText: ReadMarkdown = (source) => source.text

function withoutBackslashes(markdown: string): string {
  return markdown.includes('`')
    ? rewriteMarkdownProse(markdown, unescapeMarkdownPunctuation)
    : unescapeMarkdownPunctuation(markdown)
}

const shownText: ReadMarkdown = (source) => {
  if (!source.text.includes('\\')) return source.text
  const known = shownTexts.get(source)
  if (known?.saved === source.text) return known.shown
  const shown = withoutBackslashes(source.text)
  shownTexts.set(source, { saved: source.text, shown })
  return shown
}

function showsBlocksAsMarkdown(card: Card): boolean {
  return card.kind === 'note' || card.kind === 'conversation'
}

function shownLines(card: Card, output: Output | undefined): string[] {
  const sources: MarkdownSource[] = [
    ...(showsBlocksAsMarkdown(card) ? card.blocks : []),
    ...(output?.versions ?? []).flatMap((version) => [
      version,
      ...(version.transcript ?? []),
      ...(version.followUpThread?.messages ?? []),
    ]),
  ]
  return sources.filter((source) => shownText(source) !== source.text).map(shownText)
}

function cardSemanticLines(card: Card, output: Output | undefined): string[] {
  return [
    card.title,
    ...card.blocks.map((block) => block.text),
    ...linkPreviewSemanticLines(card),
    ...((card.assets ?? []).flatMap((asset) => [asset.name, asset.mimeType])),
    card.compressionPrompt,
    ...modSemanticLines(card),
    card.kind === 'conversation' ? card.conversationStyle : undefined,
    card.kind === 'conversation' && card.conversationTurns != null
      ? `${card.conversationTurns} turns`
      : undefined,
    ...outputSemanticLines(output),
  ].filter((line): line is string => Boolean(line?.trim()))
}

function runSemanticLines(run: RunRecord): string[] {
  return [
    run.compiledInstruction,
    run.errorMessage,
    ...run.appliedMods.flatMap((mod) => mod.appliedInstructions),
    ...(run.conversation ? [
      run.conversation.settings.topic,
      run.conversation.settings.style,
      String(run.conversation.settings.turnsPerParticipant),
    ] : []),
    ...(run.conversation?.participants.flatMap((participant) => [
      participant.name,
      participant.model,
      participant.role,
      ...(participant.participantMods?.flatMap((mod) => [mod.label, ...mod.instructions]) ?? []),
    ]) ?? []),
    ...(run.conversation?.sharedContext.flatMap((context) => [context.label, context.text]) ?? []),
    ...(run.conversation?.topLevelMods.flatMap((mod) => [mod.label, ...mod.instructions]) ?? []),
    ...(run.conversation?.turns.flatMap((turn) => [turn.speakerName, turn.instruction]) ?? []),
  ].filter((line): line is string => Boolean(line?.trim()))
}

function connectionSemanticLine(connection: Connection, cardById: (id: string) => Card | undefined): string {
  const from = cardById(connection.from.cardId)
  const to = cardById(connection.to.cardId)
  const polarity = connection.polarity === 'helps' ? 'Helps' : 'Avoid'
  const strength = words[connection.strength]
  return [
    from ? cardLabel(from) : connection.from.cardId,
    'to',
    to ? cardLabel(to) : connection.to.cardId,
    polarity,
    strength,
    connection.reason,
  ].filter(Boolean).join(' · ')
}

function searchResultLabel(card: Card): string {
  if (card.title?.trim()) return card.title.trim()
  if (card.kind === 'mod' && card.modV2?.title.trim()) return card.modV2.title.trim()
  return cardLabel({ ...card, blocks: [] })
}

function cardBody(
  card: Card,
  output: Output | undefined,
  isConversationResult: boolean,
  readMarkdown: ReadMarkdown,
): string {
  const unreadable = unreadableCardMessage(card)
  if (unreadable) return unreadable
  if (card.kind === 'result') {
    const chosen = chosenVersion(output)
    if (!chosen) return ''
    if (isConversationResult) {
      const transcriptText = (chosen.transcript ?? [])
        .map((message) => readMarkdown(message).trim())
        .filter(Boolean)
        .join('\n')
      return transcriptText || readMarkdown(chosen).trim()
    }
    return [
      chosen,
      ...(chosen.followUpThread?.messages ?? []),
    ].map((source) => readMarkdown(source).trim()).filter(Boolean).join('\n')
  }
  const readBlock = showsBlocksAsMarkdown(card) ? readMarkdown : savedText
  const blockText = card.blocks.map((block) => readBlock(block).trim()).filter(Boolean).join('\n').trim()
  if (blockText) return blockText
  const linkPreviewText = linkPreviewSemanticLines(card).join('\n')
  if (linkPreviewText) return linkPreviewText
  if (card.kind === 'mod') return modSemanticLines(card).join('\n')
  return ''
}

function searchPreview(card: Card, index: BoardGraphIndex, output: Output | undefined) {
  const isConversationResult = card.kind === 'result' && (
    Boolean(output?.versions.some((version) => version.transcript)) ||
    index.incomingConnections(card.id).some((connection) => (
      index.cardById(connection.from.cardId)?.kind === 'conversation'
    ))
  )
  return {
    cardId: card.id,
    label: searchResultLabel(card),
    visibleBody: cardBody(card, output, isConversationResult, shownText),
    savedBody: cardBody(card, output, isConversationResult, savedText),
  }
}

function semanticCards(cards: readonly Card[], connections: readonly Connection[], index: BoardGraphIndex): SemanticCard[] {
  const connectionLinesByCardId = new Map<string, string[]>()
  const appendLine = (cardId: string, line: string) => {
    const lines = connectionLinesByCardId.get(cardId)
    if (lines) lines.push(line)
    else connectionLinesByCardId.set(cardId, [line])
  }
  for (const connection of connections) {
    const line = connectionSemanticLine(connection, index.cardById)
    appendLine(connection.from.cardId, line)
    if (connection.to.cardId !== connection.from.cardId) appendLine(connection.to.cardId, line)
  }

  return cards.map((card) => {
    const output = index.outputForResultCard(card.id)
    const preview = searchPreview(card, index, output)
    return {
      ...preview,
      creator: effectiveCardCreatorKind(card),
      normalizedText: [
        cardLabel(card),
        ...cardSemanticLines(card, output),
        ...shownLines(card, output),
        ...(connectionLinesByCardId.get(card.id) ?? []),
        ...index.runsForCard(card.id).flatMap(runSemanticLines),
      ].join('\n').toLocaleLowerCase(),
    }
  })
}

function excerptFor(
  { visibleBody, savedBody }: Pick<SemanticCard, 'visibleBody' | 'savedBody'>,
  [token = '']: readonly string[],
): string {
  const read = (body: string) => {
    const compact = body.replace(/\s+/g, ' ').trim()
    return { compact, firstMatch: compact.toLocaleLowerCase().indexOf(token) }
  }
  const shown = read(visibleBody)
  const saved = shown.firstMatch < 0 ? read(savedBody) : shown
  const { compact, firstMatch } = saved.firstMatch < 0 ? shown : saved
  const start = Math.max(0, firstMatch - 48)
  const excerpt = compact.slice(start, start + 168)
  return `${start > 0 ? '…' : ''}${excerpt}${start + excerpt.length < compact.length ? '…' : ''}`
}

function searchPage<T>(matches: readonly T[], format: (entry: T) => BoardSearchResult) {
  return {
    count: matches.length,
    results(start = 0, end = matches.length) {
      return matches.slice(start, end).map(format)
    },
  }
}

export function createBoardSearchIndex(board: SemanticBoard) {
  const { cards, connections } = board
  const index = graphIndexForBoard(board)
  let entries: SemanticCard[] | undefined
  return {
    get entries(): readonly SemanticCard[] {
      return entries ??= semanticCards(cards, connections, index)
    },
    browse(creator: CardCreatorFilter) {
      const matches = creator === 'all' ? cards : cards.filter((card) =>
        creatorKindMatchesFilter(effectiveCardCreatorKind(card), creator),
      )
      return searchPage(matches, (card) => {
        const output = card.kind === 'result' ? index.outputForResultCard(card.id) : undefined
        const preview = searchPreview(card, index, output)
        return { cardId: card.id, label: preview.label, excerpt: excerptFor(preview, []) }
      })
    },
  }
}

export function queryBoardSearchIndex(
  index: BoardSearchIndex,
  query: string,
  creator: CardCreatorFilter = 'all',
) {
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) return index.browse(creator)
  const matches = index.entries.filter((entry) =>
    creatorKindMatchesFilter(entry.creator, creator)
    && tokens.every((token) => entry.normalizedText.includes(token)),
  )
  return searchPage(matches, (entry) => ({
    cardId: entry.cardId,
    label: entry.label,
    excerpt: excerptFor(entry, tokens),
  }))
}

function serializeVersion(version: OutputVersion, chosenVersionId: string | undefined): string[] {
  const heading = `### Version ${version.number}${version.id === chosenVersionId ? ' · Chosen' : ''}${isCutOffVersion(version) ? ' · Incomplete' : ''}`
  const transcript = (version.transcript ?? []).flatMap((message) => [
    `${message.speakerName}:`,
    message.text,
  ])
  const followUp = (version.followUpThread?.messages ?? []).flatMap((message) => [
    `${message.role === 'user' ? 'You' : 'AI'}:`,
    message.text,
  ])
  return [
    heading,
    version.text,
    ...(transcript.length ? ['#### Transcript', ...transcript] : []),
    ...(followUp.length ? ['#### Follow-up', ...followUp] : []),
  ].filter((line) => Boolean(line.trim()))
}

function serializeRun(run: RunRecord, number: number): string[] {
  const lines = [
    `#### Run ${number} · ${run.status}`,
    `Model: ${run.model}`,
    'Instruction sent:',
    run.compiledInstruction,
  ]
  if (run.errorMessage?.trim()) lines.push('Error:', run.errorMessage)
  const appliedInstructions = run.appliedMods.flatMap((mod) => mod.appliedInstructions)
  if (appliedInstructions.length) lines.push('Guidance applied:', ...appliedInstructions)
  if (run.conversation) {
    lines.push(
      'Conversation settings:',
      `Topic: ${run.conversation.settings.topic}`,
      `Style: ${run.conversation.settings.style}`,
      `Turns each: ${run.conversation.settings.turnsPerParticipant}`,
    )
    lines.push('Conversation participants:')
    for (const participant of run.conversation.participants) {
      lines.push(`${participant.name} · ${participant.model}: ${participant.role}`)
      for (const mod of participant.participantMods ?? []) {
        lines.push(`${mod.label}:`, ...mod.instructions)
      }
    }
    if (run.conversation.sharedContext.length) {
      lines.push('Shared context:')
      for (const context of run.conversation.sharedContext) lines.push(`${context.label}: ${context.text}`)
    }
    if (run.conversation.topLevelMods.length) {
      lines.push('Conversation guidance:')
      for (const mod of run.conversation.topLevelMods) lines.push(mod.label, ...mod.instructions)
    }
    if (run.conversation.turns.length) {
      lines.push('Turn instructions:')
      for (const turn of run.conversation.turns) lines.push(`${turn.speakerName}: ${turn.instruction}`)
    }
  }
  return lines.filter((line) => Boolean(line.trim()))
}

function serializeCard(card: Card, output: Output | undefined, runs: readonly RunRecord[]): string[] {
  const unreadable = unreadableCardMessage(card)
  if (unreadable) return [`## ${cardLabel(card)}`, unreadable]
  const lines = [`## ${cardLabel(card)}`, `Kind: ${cardKindLabels[card.kind]}`]
  if (card.title?.trim()) lines.push('', card.title.trim())
  for (const block of card.blocks) {
    if (block.text.trim()) lines.push('', block.text)
  }
  const linkPreviewLines = linkPreviewSemanticLines(card)
  if (linkPreviewLines.length) lines.push('', '### Website preview', ...linkPreviewLines)
  if (card.compressionPrompt?.trim()) lines.push('', 'Compaction prompt:', card.compressionPrompt)
  if (card.kind === 'conversation') {
    if (card.conversationStyle) lines.push('', `Style: ${card.conversationStyle}`)
    if (card.conversationTurns != null) lines.push(`Turns each: ${card.conversationTurns}`)
  }
  if (card.modV2) {
    const context = readModContext(card.modV2)
    lines.push('', '### Mod', context.title, `How to read it: ${context.treatment}`)
    for (const sentence of context.sentences) lines.push(`- ${sentence.text}`)
  }
  if (card.assets?.length) {
    lines.push('', '### Attachments')
    for (const asset of card.assets) {
      lines.push(`- ${asset.name} · ${isUnavailableAsset(asset) ? words.assetUnavailable : asset.mimeType}`)
    }
  }
  if (output?.versions.length) {
    lines.push('', '### Saved result versions')
    for (const version of output.versions) lines.push('', ...serializeVersion(version, output.chosenVersionId))
  }
  if (runs.length) {
    lines.push('', '### Run history')
    runs.forEach((run, index) => lines.push('', ...serializeRun(run, index + 1)))
  }
  return lines
}

export function serializeBoardSelection(board: SemanticBoard, cardIds: readonly string[]): string {
  const selectedIds = new Set(cardIds)
  const selectedCards = board.cards.filter((card) => selectedIds.has(card.id))
  if (!selectedCards.length) return ''
  const index = graphIndexForBoard(board)
  const lines = ['# Board']
  for (const card of selectedCards) {
    lines.push('', ...serializeCard(card, index.outputForResultCard(card.id), index.runsForCard(card.id)))
  }

  const connections = index.connectionsAmong(selectedIds)
  if (connections.length) {
    lines.push('', '## Connections')
    for (const connection of connections) {
      lines.push(`- ${connectionSemanticLine(connection, index.cardById)}`)
    }
  }
  return lines.join('\n').trim()
}

export async function copyBoardSelection({
  board,
  cardIds,
  writeText = writeTextToClipboard,
}: {
  board: SemanticBoard
  cardIds: readonly string[]
  writeText?: ClipboardTextWriter
}): Promise<boolean> {
  const text = serializeBoardSelection(board, cardIds)
  return text ? writeText(text) : false
}
