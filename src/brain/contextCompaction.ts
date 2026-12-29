import { boardAiSettingsOf } from '../graph/boardAiSettings'
import { isActiveBoardReplacing, isProfileMutationAdmitted, readBoard, useGraph } from '../graph/store'
import type { BoardAiSettings, CompactionMode, CompactionSummary, SavedBoard } from '../graph/types'
import { stableContentHash } from '../shared/stableHash'
import { resolveProfileReviewModel } from '../shared/profileReviewPolicy'
import { gatherConnectedThought, type CompiledInstruction } from './compiler'
import type { CompletionStream } from './runEngine'
import type { AiProvider } from './aiProviderTypes'
import { askAiSettingsForBoard } from './cardAiSettings'

const otherSummaries = new WeakMap<CompactionSummary, readonly CompactionSummary[]>()

function rememberSummary(record: CompactionSummary, ideaId: string | null): Promise<void> {
  const state = useGraph.getState()
  const previous = readBoard(ideaId)?.board.compactionSummaries?.find((item) => item.cardId === record.cardId)
  if (previous) {
    const others = [{ ...previous }, ...otherSummaries.get(previous) ?? []]
    otherSummaries.set(record, others.filter((item) => item.fingerprint !== record.fingerprint).slice(0, 3))
  }
  return state.recordCompactionSummary(record, state.currentIdeaId === ideaId ? undefined : ideaId)
}

export function compactionModelForBoard(board: Pick<SavedBoard, 'aiSettings'>): string {
  return resolveProfileReviewModel(boardAiSettingsOf(board)?.model ?? '')
}

export function compactionModelForSettings(settings: Readonly<{
  provider?: BoardAiSettings['provider']
  model: string
}>): string {
  return resolveProfileReviewModel(settings.model)
}

export function compactionFingerprint(
  fullText: string,
  model: string,
  systemPrompt = '',
  provider: AiProvider = 'openrouter',
): string {
  const payload = systemPrompt ? { fullText, model, systemPrompt } : { fullText, model }
  return stableContentHash(provider === 'openrouter' ? payload : { ...payload, provider })
}

export function validCachedSummaries(
  board: SavedBoard,
  inputs: Record<string, string>,
  expectedModel?: string,
  expectedProvider: AiProvider = boardAiSettingsOf(board)?.provider ?? 'openrouter',
): Map<string, string> {
  const valid = new Map<string, string>()
  const systemPrompt = boardAiSettingsOf(board)?.systemPrompt ?? ''
  for (const current of board.compactionSummaries ?? []) {
    const fullText = inputs[current.cardId]
    if (fullText === undefined) continue
    const candidates = [current, ...otherSummaries.get(current) ?? []]
    for (const summary of candidates) {
      if (expectedModel !== undefined && summary.model !== expectedModel) continue
      if (['', systemPrompt].some((prompt) => (
        summary.fingerprint === compactionFingerprint(fullText, summary.model, prompt, expectedProvider)))) {
        valid.set(current.cardId, summary.summary)
        break
      }
    }
  }
  return valid
}

export function gatherConnectedThoughtWithCachedSummaries(
  board: SavedBoard,
  askAiCardId: string,
  opts: { budgetTokens: number; mode: CompactionMode },
  owner?: { model: string; provider: AiProvider },
): CompiledInstruction {
  const first = gatherConnectedThought(board, askAiCardId, {
    ...opts,
    summaries: new Map(),
  })
  const compactionInputs = first.budget?.compactedCardIds.length ? first.compactionInputs ?? {} : {}
  if (Object.keys(compactionInputs).length === 0) return first

  const settings = owner ?? askAiSettingsForBoard(board, board.cards.find((card) => card.id === askAiCardId))
  const cached = validCachedSummaries(board, compactionInputs, settings.model, settings.provider)
  if (cached.size === 0) return first

  return gatherConnectedThought(board, askAiCardId, {
    ...opts,
    summaries: cached,
  })
}

export function buildCompactionInstruction(fullText: string): string {
  return (
    'Shorten the following context to roughly a third of its length, at most a few hundred words. ' +
    'Keep every constraint, number, name, and decision exactly; drop only elaboration. ' +
    'Reply with the shortened text only.\n\n' +
    fullText
  )
}

export async function ensureCompactionSummaries(
  inputs: Record<string, string>,
  opts: { stream: CompletionStream; signal?: AbortSignal; settings?: BoardAiSettings; shouldContinue?: (cardId?: string) => boolean; isStillSent?: (cardId: string) => boolean; stopOnFailure?: boolean; ideaId?: string | null },
): Promise<Map<string, string>> {
  const staysOnBoard = opts.ideaId !== undefined
  const originIdeaId = opts.ideaId === undefined ? useGraph.getState().currentIdeaId : opts.ideaId
  const origin = readBoard(originIdeaId)
  if (!origin) return new Map()
  const { board } = origin
  const settings = opts.settings ?? origin.settings
  const model = compactionModelForSettings(settings)
  const provider = settings.provider ?? 'openrouter'
  const summaries = validCachedSummaries(board, inputs, model, provider)
  const isBoardLost = async () => {
    if (!staysOnBoard) return isActiveBoardReplacing() || useGraph.getState().currentIdeaId !== originIdeaId
    if (!isProfileMutationAdmitted()) await useGraph.getState().waitForConversationBoard(originIdeaId)
    return !readBoard(originIdeaId)
  }

  for (const [cardId, fullText] of Object.entries(inputs)) {
    if (summaries.has(cardId)) continue
    if (opts.signal?.aborted) break
    if (await isBoardLost()) break
    if (opts.shouldContinue && !opts.shouldContinue(cardId)) break
    if (opts.isStillSent && !opts.isStillSent(cardId)) continue
    try {
      let text = ''
      await opts.stream(buildCompactionInstruction(fullText), {
        model,
        provider,
        reasoningEffort: settings.reasoningEffort,
        systemPrompt: '',
        purpose: 'summary',
        temperature: 0.2,
        signal: opts.signal,
        onAnswerRestart: () => { text = '' },
        onChunk: (chunk) => {
          text += chunk
        },
      })
      if (opts.signal?.aborted) break
      if (await isBoardLost() || opts.signal?.aborted) break
      if (opts.shouldContinue && !opts.shouldContinue(cardId)) break
      const summary = text.trim()
      if (!summary) continue
      const record: CompactionSummary = {
        cardId,
        fingerprint: compactionFingerprint(fullText, model, '', provider),
        summary,
        model,
        createdAt: new Date().toISOString(),
      }
      await rememberSummary(record, originIdeaId)
      summaries.set(cardId, summary)
    } catch (error) {
      if (opts.stopOnFailure) throw error
    }
  }

  return summaries
}
