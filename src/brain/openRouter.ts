import type { ReasoningEffort } from '../graph/types'
import type { AiProvider } from './aiProviderTypes'
import type { AiHarnessConversation } from '../../electron/aiHarnessBridgeContract'
import { assertProfileReviewModel } from '../shared/profileReviewPolicy'
import { withoutUnavailableAssets } from './leftOut'
import {
  buildOpenRouterCompletionBody,
  type OpenRouterCompletionAsset,
} from '../shared/openRouterProtocol'
import {
  isWireRecording,
  wireRecordFailure,
  wireRecordProviderRequest,
  wireRecordToolCall,
  wireRecordToolResult,
} from '../shared/wireRecord'
import {
  createToolStepCollector,
  declaredServerToolFor,
  DECLARED_SERVER_TOOLS,
  thinkingStepFrom,
  type EidoToolSet,
  type RunToolStep,
} from './agenticRun'
import {
  assertAiAccessGrant,
  fetchOpenRouterWithAccess,
  streamLocalCompletionWithAccess,
  type AiAccessGrant,
} from './aiAccess'
import {
  buildCompactionInstruction,
  compactionStep,
  COMPACTION_FAILURE_LIMIT,
  COMPACTION_REASONING_EFFORT,
  COMPACTION_SYSTEM_PROMPT,
  COMPACTION_THRESHOLD_SHARE,
  CONTEXT_EXHAUSTED_NOTE,
  estimateConversationTokens,
  planCompaction,
  rebuildConversation,
  renderCompactionMaterial,
} from './conversationCompaction'
import { contextWindowFor, recordModelWindow } from './modelWindows'
import { calibratedTokens, recordTokenCalibration } from './tokenCalibration'

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions'

const SERVER_TOOLS = DECLARED_SERVER_TOOLS.map((tool) => tool.declaration)

export type CompletionAsset = OpenRouterCompletionAsset

type RawAssistantToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: unknown }
  | {
      role: 'assistant'
      content: string
      tool_calls: RawAssistantToolCall[]
      reasoning_details?: unknown[]
    }
  | { role: 'tool'; tool_call_id: string; content: string }

export type StreamOptions = {
  model: string
  provider: AiProvider
  conversation?: Omit<AiHarnessConversation, 'context'>
  cli?: {
    workKey: string
    promptEdition?: string
    inputText?: (message: import('./roomInput').LiveMessage) => string | undefined
    onInput?: (message: import('./roomInput').LiveMessage) => void
    ideaId?: string
    cardId?: string
    workspaceId?: string
    task: string
    assertWorkspace?: () => Promise<void>
    recover?: () => Promise<{
      message?: string
      instruction: string
      history: AiHarnessConversation['history']
      assets: CompletionAsset[]
    }>
  }
  providerCallClass?:
    | 'visible-reply'
    | 'follow-up'
    | 'group-digest'
    | 'context-compaction'
    | 'speaker-name'
  reasoningEffort: ReasoningEffort
  systemPrompt: string
  roomRules?: string
  purpose?: 'summary'
  variationNote?: string
  assets?: CompletionAsset[]
  temperature?: number
  signal?: AbortSignal
  onChunk: (text: string) => void
  agentic?: boolean
  onToolStep?: (step: RunToolStep) => void
  eidoTools?: EidoToolSet
  onAnswerRestart?: () => void
}

export type CompletionStream = (
  instruction: string,
  options: StreamOptions,
) => Promise<string>

export type AccessControlledStreamOptions = StreamOptions & Readonly<{
  accessGrant: AiAccessGrant
}>

export class AiError extends Error {}

export class InterruptedAnswerError extends AiError {
  readonly text: string
  constructor(reason: 'answer-cut-off' | 'connection-lost' | 'answer-silent', text: string) {
    super(reason)
    this.text = text
  }
}

export function streamCompletionWithAccess(
  instruction: string,
  options: AccessControlledStreamOptions,
): Promise<string> {
  const { accessGrant, ...streamOptions } = options
  return streamCompletion(instruction, streamOptions, accessGrant)
}

export function bindCompletionAccess(
  accessGrant: AiAccessGrant,
  injected?: CompletionStream,
): CompletionStream {
  return (instruction, options) => {
    if (injected) {
      assertAiAccessGrant(accessGrant, options.model)
      return injected(instruction, options)
    }
    return streamCompletionWithAccess(instruction, { ...options, accessGrant })
  }
}

export class ContextOverflowError extends AiError {
  readonly limitTokens?: number
  constructor(message: string, limitTokens?: number) {
    super(message)
    this.limitTokens = limitTokens
  }
}

const CONTEXT_OVERFLOW_PHRASES = [
  'context length',
  'context_length',
  'context window',
  'maximum context',
  'too many tokens',
  'request too large',
  'request_too_large',
  'prompt is too long',
  'input is too long',
  'reduce the length of the messages',
  'input token count',
  'exceeds the maximum number of tokens',
] as const

const NOT_CONTEXT_OVERFLOW_PHRASES = ['max_tokens', 'max tokens', 'maximum output', 'max_completion'] as const

const REQUEST_PART_PHRASES = [
  'in the message',
  'in your message',
  'in the prompt',
  'in your prompt',
  'in the completion',
  'for the completion',
] as const

const PART_PHRASE_REACH = 28

export function contextOverflowLimit(status: number, detail: string): number | null | undefined {
  if (status !== 400 && status !== 413 && status !== 422) return undefined
  const haystack = detail.toLowerCase()
  if (NOT_CONTEXT_OVERFLOW_PHRASES.some((phrase) => haystack.includes(phrase))) return undefined
  const named = CONTEXT_OVERFLOW_PHRASES.some((phrase) => haystack.includes(phrase))
  if (!named && status !== 413) return undefined

  const unclipped = (index: number, digits: string) => index + digits.length < detail.length

  const isRequestPart = (index: number, digits: string) => {
    const after = haystack.slice(index + digits.length, index + digits.length + PART_PHRASE_REACH)
    return REQUEST_PART_PHRASES.some((phrase) => after.includes(phrase))
  }

  const numbers = [...detail.matchAll(/\b(\d{4,9})\b/g)]
    .filter((match) => unclipped(match.index ?? 0, match[1]))
    .filter((match) => !isRequestPart(match.index ?? 0, match[1]))
    .map((match) => Number(match[1]))
  return numbers.length ? Math.min(...numbers) : null
}

export const TOOL_FAILURE_STOP_LIMIT = 3

export const TOOL_FAILURE_STOP_NOTE =
  'Several lookups in a row have failed and none succeeded between them. Make no more tool calls. ' +
  'Answer with what you already have, and say plainly if something important could not be checked.'

type ToolCallFragment = { name: string; args: string; emitted: boolean }

function toolActivityReader(onStep: (step: RunToolStep) => void) {
  const collector = createToolStepCollector()
  const pending = new Map<number, ToolCallFragment>()

  const emit = (step: RunToolStep) => {
    const fresh = collector.add(step)
    if (fresh) onStep(fresh)
  }

  const readCitations = (annotations: unknown) => {
    if (!Array.isArray(annotations)) return
    for (const entry of annotations) {
      const citation = (entry as { url_citation?: { url?: unknown; title?: unknown } } | null)?.url_citation
      const url = typeof citation?.url === 'string' ? citation.url.trim() : ''
      if (!url) continue
      const title = typeof citation?.title === 'string' && citation.title.trim() ? citation.title.trim() : undefined
      emit({ kind: 'read', detail: url, ...(title ? { title } : {}) })
    }
  }

  const stepFor = (fragment: ToolCallFragment): RunToolStep | null => {
    const tool = declaredServerToolFor(fragment.name)
    if (!tool) return null
    let detail = ''
    try {
      const parsed = JSON.parse(fragment.args) as Record<string, unknown>
      const value = tool.detailKeys.map((key) => parsed[key]).find((candidate) => candidate !== undefined)
      if (typeof value === 'string') detail = value.trim()
    } catch {
    }
    if (!detail) return null
    return { kind: tool.kind, detail }
  }

  const readToolCalls = (toolCalls: unknown) => {
    if (!Array.isArray(toolCalls)) return
    for (const [position, raw] of toolCalls.entries()) {
      const call = raw as { index?: unknown; type?: unknown; function?: { name?: unknown; arguments?: unknown } }
      const index = typeof call?.index === 'number' ? call.index : position
      const fragment = pending.get(index) ?? { name: '', args: '', emitted: false }
      const name = call?.function?.name ?? call?.type
      if (typeof name === 'string' && name) fragment.name = name
      if (typeof call?.function?.arguments === 'string') fragment.args += call.function.arguments
      pending.set(index, fragment)
      if (fragment.emitted) continue
      const step = stepFor(fragment)
      if (step) {
        fragment.emitted = true
        emit(step)
      }
    }
  }

  return {
    read: (json: unknown) => {
      const choice = (json as { choices?: Array<Record<string, unknown>> })?.choices?.[0]
      if (!choice) return
      const delta = choice.delta as { tool_calls?: unknown; annotations?: unknown } | undefined
      const message = choice.message as { tool_calls?: unknown; annotations?: unknown } | undefined
      readToolCalls(delta?.tool_calls)
      readToolCalls(message?.tool_calls)
      readCitations(delta?.annotations)
      readCitations(message?.annotations)
    },
    flush: () => {
      for (const fragment of pending.values()) {
        if (fragment.emitted) continue
        const tool = declaredServerToolFor(fragment.name)
        if (!tool) continue
        fragment.emitted = true
        emit({ kind: tool.kind, detail: '' })
      }
    },
    steps: collector.steps,
  }
}

function createReasoningCollector() {
  const GROWING: readonly string[] = ['text', 'summary', 'data']
  const order: Record<string, unknown>[] = []
  const byKey = new Map<string, Record<string, unknown>>()
  return {
    read: (list: unknown) => {
      if (!Array.isArray(list)) return
      for (const raw of list) {
        if (typeof raw !== 'object' || raw === null) continue
        const chunk = raw as Record<string, unknown>
        const key =
          typeof chunk.index === 'number'
            ? `index:${chunk.index}`
            : typeof chunk.id === 'string' && chunk.id
              ? `id:${chunk.id}`
              : 'lone'
        const entry = byKey.get(key)
        if (!entry) {
          const fresh = { ...chunk }
          byKey.set(key, fresh)
          order.push(fresh)
          continue
        }
        for (const [field, value] of Object.entries(chunk)) {
          if (GROWING.includes(field) && typeof value === 'string' && typeof entry[field] === 'string') {
            entry[field] = (entry[field] as string) + value
          } else if (value !== undefined && value !== null) {
            entry[field] = value
          }
        }
      }
    },
    entries: () => [...order],
  }
}

function httpFailure(status: number, detail: string): AiError {
  if (status === 401) return new AiError('bad-key')
  if (status === 403) return new AiError('key-blocked')
  if (status === 402 && detail.includes('in_flight_budget')) return new AiError('http-402: in_flight_budget')
  const message = `http-${status}${detail ? ': ' + detail.slice(0, 200) : ''}`
  const limit = contextOverflowLimit(status, detail)
  return limit === undefined ? new AiError(message) : new ContextOverflowError(message, limit ?? undefined)
}

type StreamEvent = { choices?: Array<Record<string, unknown>>; usage?: unknown; error?: unknown }

function streamFailure(event: StreamEvent, text: string): AiError | null {
  const choice = event.choices?.[0]
  const error = event.error ?? choice?.error
  if (!error && choice?.finish_reason !== 'error') return null
  const code = Number((error as { code?: unknown } | undefined)?.code)
  return !text && code >= 400
    ? httpFailure(code, JSON.stringify({ error }).slice(0, 2_000))
    : new InterruptedAnswerError('answer-cut-off', text)
}

type StreamedTurn = {
  text: string
  toolCalls: { id: string; name: string; args: string }[]
  reasoningDetails: unknown[]
  usage: { promptTokens: number; completionTokens: number; cachedTokens: number } | null
}

export const SILENCE_LIMIT_MS = 10 * 60_000

function watchForSilence(signal?: AbortSignal) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let silent = false
  const onAbort = () => controller.abort(signal?.reason)
  const heard = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      silent = true
      controller.abort()
    }, SILENCE_LIMIT_MS)
  }
  if (signal?.aborted) onAbort()
  else signal?.addEventListener('abort', onAbort, { once: true })
  heard()
  return {
    signal: controller.signal,
    heard,
    isSilent: () => silent,
    stop: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

async function streamOneRequest(
  body: Record<string, unknown>,
  options: Pick<StreamOptions, 'model' | 'signal' | 'onChunk'>,
  accessGrant: AiAccessGrant,
  serverToolReader: ReturnType<typeof toolActivityReader> | null,
  briefIncluded = false,
): Promise<StreamedTurn> {
  const silence = watchForSilence(options.signal)
  try {
    return await readOneRequest(body, options, accessGrant, serverToolReader, briefIncluded, silence)
  } finally {
    silence.stop()
  }
}

async function readOneRequest(
  body: Record<string, unknown>,
  options: Pick<StreamOptions, 'model' | 'signal' | 'onChunk'>,
  accessGrant: AiAccessGrant,
  serverToolReader: ReturnType<typeof toolActivityReader> | null,
  briefIncluded: boolean,
  silence: ReturnType<typeof watchForSilence>,
): Promise<StreamedTurn> {
  wireRecordProviderRequest(ENDPOINT, body.tools, briefIncluded)
  let res: Response
  try {
    res = await fetchOpenRouterWithAccess(
      accessGrant,
      options.model,
      JSON.stringify(body),
      {
        'HTTP-Referer': 'http://localhost',
        'X-Title': 'Eido',
      },
      silence.signal,
    )
    silence.heard()
  } catch {
    const reason = silence.isSilent() ? 'answer-silent' : 'unreachable'
    wireRecordFailure(ENDPOINT, 0, reason)
    if (options.signal?.aborted) throw new AiError('canceled')
    throw reason === 'unreachable' ? new AiError(reason) : new InterruptedAnswerError(reason, '')
  }

  if (!res.ok || !res.body) {
    wireRecordFailure(ENDPOINT, res.status, res.status === 401 || res.status === 403 ? 'bad-key' : 'http')
    let body = ''
    try {
      body = (await res.text()).slice(0, 2_000)
    } catch {
    }
    throw httpFailure(res.status, body)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let bareBody = ''
  let full = ''
  let ended = false as boolean
  let paused = false
  let onlyReported = false
  let open = false as boolean
  let failure = null as AiError | null
  const pendingCalls = new Map<number, { id?: string; name: string; args: string }>()
  const reasoning = createReasoningCollector()
  let usage: StreamedTurn['usage'] = null

  const readUsage = (raw: unknown) => {
    if (typeof raw !== 'object' || raw === null) return
    const entry = raw as {
      prompt_tokens?: unknown
      completion_tokens?: unknown
      prompt_tokens_details?: { cached_tokens?: unknown } | null
    }
    const prompt = typeof entry.prompt_tokens === 'number' ? entry.prompt_tokens : null
    if (prompt === null) return
    const cached = entry.prompt_tokens_details?.cached_tokens
    usage = {
      promptTokens: prompt,
      completionTokens: typeof entry.completion_tokens === 'number' ? entry.completion_tokens : 0,
      cachedTokens: typeof cached === 'number' && cached > 0 ? cached : 0,
    }
  }

  const readTurnToolCalls = (list: unknown, form: 'delta' | 'whole') => {
    if (!Array.isArray(list)) return
    for (const [position, raw] of list.entries()) {
      const call = raw as { index?: unknown; id?: unknown; function?: { name?: unknown; arguments?: unknown } }
      const index = typeof call?.index === 'number' ? call.index : position
      const entry = pendingCalls.get(index) ?? { name: '', args: '' }
      if (typeof call?.id === 'string' && call.id) entry.id = call.id
      const name = call?.function?.name
      if (typeof name === 'string' && name) entry.name = name
      const args = call?.function?.arguments
      if (typeof args === 'string') entry.args = form === 'delta' ? entry.args + args : args
      pendingCalls.set(index, entry)
    }
  }

  const readEvent = (data: string, bare = false) => {
    if (data === '[DONE]') {
      ended = true
      open = false
      return
    }
    try {
      const json = JSON.parse(data) as StreamEvent
      const broken = streamFailure(json, full)
      if (broken) {
        if (!ended || open) failure = broken
        return
      }
      serverToolReader?.read(json)
      readUsage(json.usage)
      const choice = json.choices?.[0]
      const delta = choice?.delta as Record<string, unknown> | undefined
      const message = choice?.message as Record<string, unknown> | undefined
      readTurnToolCalls(delta?.tool_calls, 'delta')
      readTurnToolCalls(message?.tool_calls, 'whole')
      reasoning.read(delta?.reasoning_details)
      reasoning.read(message?.reasoning_details)
      const content = bare ? message?.content : delta?.content
      const text = typeof content === 'string' ? content : ''
      const calls = delta?.tool_calls
      if (onlyReported && (text.trim() || (Array.isArray(calls) && calls.length))) ended = false
      if (text.trim()) {
        open = true
        if (paused) ended = false
      }
      const finished = Boolean(choice?.finish_reason || (bare && message))
      if (finished || choice?.native_finish_reason || json.usage) {
        onlyReported = !finished && !choice?.native_finish_reason && (onlyReported || !ended)
        ended = true
        open = !finished && Boolean(text.trim())
        if (finished) paused = choice?.finish_reason === 'tool_calls'
      }
      if (text) {
        full += text
        options.onChunk(text)
      }
    } catch {
    }
  }

  const readLine = (line: string) => {
    const trimmed = line.trim()
    if (trimmed.startsWith('data:')) readEvent(trimmed.slice('data:'.length).trim())
    else if (!trimmed.startsWith(':')) bareBody += trimmed
  }

  const stopFor = (error: AiError): never => {
    wireRecordFailure(ENDPOINT, res.status, error.message.split(':')[0])
    void reader.cancel().catch(() => {})
    throw error
  }

  while (true) {
    let part: ReadableStreamReadResult<Uint8Array>
    try {
      part = await reader.read()
      silence.heard()
    } catch (error) {
      if (options.signal?.aborted) throw error
      if (ended && !open) break
      return stopFor(new InterruptedAnswerError(silence.isSilent() ? 'answer-silent' : 'connection-lost', full))
    }
    buffer += part.done ? decoder.decode() : decoder.decode(part.value, { stream: true })
    const lines = buffer.split('\n')
    buffer = part.done ? '' : lines.pop() ?? ''
    for (const line of lines) {
      readLine(line)
      if (failure) return stopFor(failure)
    }
    if (part.done) break
  }

  if (!ended && !full && bareBody) readEvent(bareBody, true)
  if (failure) return stopFor(failure)
  if (!ended) return stopFor(new InterruptedAnswerError('answer-cut-off', full))

  serverToolReader?.flush()
  return {
    text: full,
    toolCalls: [...pendingCalls.entries()]
      .sort(([left], [right]) => left - right)
      .filter(([, call]) => call.name)
      .map(([index, call]) => ({ id: call.id ?? `call_${index}`, name: call.name, args: call.args })),
    reasoningDetails: reasoning.entries(),
    usage,
  }
}

function isCalibrationSample(
  usage: StreamedTurn['usage'],
  carriesUncountedWeight: boolean,
): usage is NonNullable<StreamedTurn['usage']> {
  return Boolean(usage) && !carriesUncountedWeight && usage!.cachedTokens === 0
}

function throwIfCanceledSignal(signal?: AbortSignal): void {
  if (signal?.aborted) throw new AiError('canceled')
}

function waitOut(seconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      reject(new AiError('canceled'))
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, Math.max(seconds, 0) * 1000)
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function parseCallArguments(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw || '{}')
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function parsedCompletionBody(
  instruction: string,
  options: StreamOptions,
): { baseBody: Record<string, unknown>; messages: ChatMessage[] } {
  const { text, assets } = withoutUnavailableAssets(instruction, options.assets)
  const { messages, ...baseBody } = JSON.parse(
    buildOpenRouterCompletionBody(text, { ...options, assets }),
  ) as Record<string, unknown> & { messages: ChatMessage[] }
  return { baseBody, messages }
}

async function streamCompletion(
  instruction: string,
  options: StreamOptions,
  accessGrant: AiAccessGrant,
): Promise<string> {
  assertProfileReviewModel(options.model)

  const local = streamLocalCompletionWithAccess(accessGrant, instruction, options)
  if (local) return local

  const { baseBody, messages } = parsedCompletionBody(instruction, options)

  const carriesUncountedWeight =
    Boolean(options.assets?.length) || Boolean(options.agentic)

  const eidoTools = options.agentic && options.eidoTools?.tools.length ? options.eidoTools : null

  if (!eidoTools) {
    const serverToolReader = options.onToolStep ? toolActivityReader(options.onToolStep) : null
    try {
      const turn = await streamOneRequest(
        {
          ...baseBody,
          ...(options.agentic ? { tools: SERVER_TOOLS } : {}),
          messages,
        },
        options,
        accessGrant,
        serverToolReader,
      )
      if (isCalibrationSample(turn.usage, carriesUncountedWeight)) {
        recordTokenCalibration(options.model, estimateConversationTokens(messages), turn.usage.promptTokens)
      }
      return turn.text
    } catch (err) {
      if (err instanceof ContextOverflowError && err.limitTokens) {
        recordModelWindow(options.model, err.limitTokens)
      }
      throw err
    }
  }

  let declarations = eidoTools.tools.map((tool) => tool.declaration)
  const brief = eidoTools.brief.trim()
  const conversation: ChatMessage[] = [...messages]
  if (brief) {
    conversation.splice(conversation.length - 1, 0, { role: 'system', content: brief })
  }
  let consecutiveFailures = 0
  let stopNoteSent = false

  let windowTokens = contextWindowFor(options.model)
  let compactionThreshold = Math.floor(windowTokens * COMPACTION_THRESHOLD_SHARE)
  let lastUsage: { promptTokens: number; completionTokens: number } | null = null
  let measuredUpTo = 0
  let previousSummary: string | undefined
  let contextExhausted = false
  let contextNoteSent = false
  let overflowRecovered = false
  let compactionFailures = 0
  let summaryInterrupted = false

  const projectedPromptTokens = (): number =>
    lastUsage
      ? lastUsage.promptTokens
        + lastUsage.completionTokens
        + calibratedTokens(options.model, estimateConversationTokens(conversation.slice(measuredUpTo)))
      : calibratedTokens(options.model, estimateConversationTokens(conversation))

  const compactConversation = async (): Promise<
    'reduced' | 'insufficient' | 'failed' | 'not-worth-it'
  > => {
    if (summaryInterrupted) return 'failed'
    const plan = planCompaction(conversation, compactionThreshold)
    if (!plan) return 'not-worth-it'
    let summary = ''
    try {
      const written = await streamOneRequest(
        {
          model: options.model,
          stream: true,
          reasoning: { effort: COMPACTION_REASONING_EFFORT },
          messages: [
            { role: 'system', content: COMPACTION_SYSTEM_PROMPT },
            {
              role: 'user',
              content: buildCompactionInstruction(
                renderCompactionMaterial(plan.summarize, previousSummary),
              ),
            },
          ],
        },
        { model: options.model, signal: options.signal, onChunk: () => {} },
        accessGrant,
        null,
      )
      summary = written.text.trim()
    } catch (err) {
      if (options.signal?.aborted) throw err
      summaryInterrupted = err instanceof InterruptedAnswerError
      return 'failed'
    }
    if (!summary) return 'failed'

    const rebuilt = rebuildConversation(plan, summary)
    conversation.splice(0, conversation.length, ...rebuilt)
    previousSummary = summary
    stopNoteSent = false
    contextNoteSent = false
    lastUsage = null
    measuredUpTo = 0
    options.onToolStep?.(compactionStep(summary))
    return projectedPromptTokens() < compactionThreshold ? 'reduced' : 'insufficient'
  }
  let owedFirstCall = eidoTools.requireFirstCall
  let requiredCallNudged = false
  let toolsEnded = false

  for (;;) {
    throwIfCanceledSignal(options.signal)

    if (
      !contextExhausted
      && compactionFailures < COMPACTION_FAILURE_LIMIT
      && projectedPromptTokens() >= compactionThreshold
    ) {
      const outcome = await compactConversation()
      if (outcome === 'insufficient') contextExhausted = true
      if (outcome === 'failed') compactionFailures += 1
      if (outcome === 'reduced') compactionFailures = 0
    }
    if (contextExhausted && !contextNoteSent) {
      contextNoteSent = true
      conversation.push({ role: 'system', content: CONTEXT_EXHAUSTED_NOTE })
    }

    const failureStopped = consecutiveFailures >= TOOL_FAILURE_STOP_LIMIT
    const stopped = failureStopped || contextExhausted
    if (stopped && owedFirstCall) {
      throw new AiError('research-not-started')
    }
    if (failureStopped && !stopNoteSent) {
      stopNoteSent = true
      conversation.push({ role: 'system', content: TOOL_FAILURE_STOP_NOTE })
    }
    const requiredTool = owedFirstCall
      ? eidoTools.tools.find((candidate) => candidate.matches(owedFirstCall!))
      : undefined
    const turnDeclarations = owedFirstCall
      ? (requiredTool ? [requiredTool.declaration] : [])
      : declarations
    const requestBody = {
        ...baseBody,
        ...(turnDeclarations.length > 0 ? { tools: turnDeclarations } : {}),
        ...(turnDeclarations.length === 0
          ? {}
          : stopped
            ? { tool_choice: 'none' }
            : owedFirstCall
              ? { tool_choice: { type: 'function', function: { name: owedFirstCall } } }
              : {}),
        messages: conversation,
    }
    let turn: StreamedTurn
    try {
      turn = await streamOneRequest(requestBody, options, accessGrant, null, brief !== '')
    } catch (err) {
      if (!(err instanceof ContextOverflowError) || overflowRecovered) throw err
      overflowRecovered = true
      if (err.limitTokens) {
        recordModelWindow(options.model, err.limitTokens)
        windowTokens = contextWindowFor(options.model)
        compactionThreshold = Math.floor(windowTokens * COMPACTION_THRESHOLD_SHARE)
      }
      lastUsage = null
      measuredUpTo = 0
      const outcome = await compactConversation()
      if (outcome !== 'reduced' && outcome !== 'insufficient') throw err
      if (outcome === 'insufficient') contextExhausted = true
      continue
    }
    overflowRecovered = false
    if (turn.toolCalls.length === 0) {
      if (owedFirstCall && !stopped) {
        if (!requiredCallNudged) {
          requiredCallNudged = true
          options.onAnswerRestart?.()
          conversation.push({
            role: 'system',
            content: `You must call "${owedFirstCall}" before answering. Make that tool call now.`,
          })
          continue
        }
        throw new AiError('research-not-started')
      }
      return turn.text
    }
    if (stopped || declarations.length === 0) return turn.text

    const thought = thinkingStepFrom(turn.reasoningDetails)
    if (thought) options.onToolStep?.(thought)

    options.onAnswerRestart?.()

    conversation.push({
      role: 'assistant',
      content: turn.text,
      tool_calls: turn.toolCalls.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: call.args },
      })),
      ...(turn.reasoningDetails.length ? { reasoning_details: turn.reasoningDetails } : {}),
    })
    if (turn.usage) {
      lastUsage = turn.usage
      measuredUpTo = conversation.length
    }

    for (const call of turn.toolCalls) {
      throwIfCanceledSignal(options.signal)
      wireRecordToolCall(call.name, call.args)
      if (toolsEnded) {
        wireRecordToolResult(call.name, 0, 0, 'stopped')
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: 'Tools are closed after the required lookup completed. Answer using the result already returned.',
        })
        continue
      }
      if (consecutiveFailures >= TOOL_FAILURE_STOP_LIMIT) {
        stopNoteSent = true
        wireRecordToolResult(call.name, 0, 0, 'stopped')
        conversation.push({ role: 'tool', tool_call_id: call.id, content: TOOL_FAILURE_STOP_NOTE })
        continue
      }
      const tool = eidoTools.tools.find((candidate) => candidate.matches(call.name))
      if (owedFirstCall && (!tool || !tool.matches(owedFirstCall))) {
        consecutiveFailures += 1
        wireRecordToolResult(call.name, 0, 0, 'wrong-tool')
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: `You must call "${owedFirstCall}" first before using any other tool. Call "${owedFirstCall}" now.`,
        })
        continue
      }
      if (!tool) {
        consecutiveFailures += 1
        wireRecordToolResult(call.name, 0, 0, 'unknown-tool')
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: `There is no tool named "${call.name}". Use only the declared tools, or answer with what you have.`,
        })
        continue
      }
      const args = parseCallArguments(call.args)
      if (!args) {
        consecutiveFailures += 1
        wireRecordToolResult(call.name, 0, 0, 'bad-arguments')
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content:
            'The arguments did not parse as one JSON object. Send arguments matching the tool parameters, or answer with what you have.',
        })
        continue
      }
      const callStartedAt = isWireRecording() ? Date.now() : 0
      let outcome
      try {
        outcome = await tool.execute(args, options.signal, (step) => options.onToolStep?.(step))
      } catch {
        if (options.signal?.aborted) throw new AiError('canceled')
        consecutiveFailures += 1
        wireRecordToolResult(call.name, callStartedAt ? Date.now() - callStartedAt : 0, 0, 'error')
        conversation.push({
          role: 'tool',
          tool_call_id: call.id,
          content: 'The tool failed before it could answer. Do not retry this exact call.',
        })
        continue
      }
      wireRecordToolResult(
        call.name,
        callStartedAt ? Date.now() - callStartedAt : 0,
        outcome.resultText.length,
        outcome.failed ? 'failed' : 'ok',
      )
      if (outcome.step) options.onToolStep?.(outcome.step)
      if (outcome.terminalError) {
        throw new AiError(outcome.terminalError)
      }
      consecutiveFailures = outcome.failed ? consecutiveFailures + 1 : 0
      if (owedFirstCall && tool.matches(owedFirstCall) && !outcome.failed) {
        owedFirstCall = undefined
        if (eidoTools.endToolsAfterRequiredCall) {
          declarations = []
          toolsEnded = true
        }
      }
      conversation.push({ role: 'tool', tool_call_id: call.id, content: outcome.resultText })
      if (outcome.waitSeconds) await waitOut(outcome.waitSeconds, options.signal)
    }
  }
}
