import {
  isWireRecording,
  wireRecordFailure,
  wireRecordRequest,
  wireRecordWebResult,
} from '../shared/wireRecord'
import { displayHost, normalizeWebUrl } from '../shared/webUrl'

const LINKUP_ENDPOINT = 'https://api.linkup.so/v1'

export type WebSearchDepth = 'fast' | 'standard' | 'deep'

export type WebSource = {
  title: string
  url: string
  snippet: string
}

export type WebSearchResult = {
  sources: WebSource[]
}

export type FetchedPage = {
  url: string
  markdown: string
  retrievedAt: string
}

export type WebToolErrorCode =
  | 'no-key'
  | 'bad-key'
  | 'out-of-credit'
  | 'rate-limited'
  | 'no-results'
  | 'page-too-large'
  | 'page-unreadable'
  | 'unsupported-content'
  | 'unreachable'
  | 'canceled'
  | 'failed'

export type WebToolRateLimit = {
  limit?: number
  remaining?: number
  resetSeconds?: number
}

export class WebToolError extends Error {
  constructor(
    readonly code: WebToolErrorCode,
    message?: string,
    readonly rateLimit?: WebToolRateLimit,
  ) {
    super(message ?? code)
    this.name = 'WebToolError'
  }
}

export type WebSearchOptions = {
  apiKey: string
  depth: WebSearchDepth
  signal?: AbortSignal
  includeDomains?: readonly string[]
  excludeDomains?: readonly string[]
  fromDate?: string
  toDate?: string
}

export type FetchPageMode = 'standard' | 'pro'

export type FetchPageOptions = {
  apiKey: string
  signal?: AbortSignal
  renderJs?: boolean
  mode?: FetchPageMode
}

export async function searchWeb(query: string, options: WebSearchOptions): Promise<WebSearchResult> {
  const payload = await request(
    '/search',
    {
      q: query,
      depth: options.depth,
      outputType: 'searchResults',
      ...(options.includeDomains?.length ? { includeDomains: options.includeDomains } : {}),
      ...(options.excludeDomains?.length ? { excludeDomains: options.excludeDomains } : {}),
      ...(options.fromDate ? { fromDate: options.fromDate } : {}),
      ...(options.toDate ? { toDate: options.toDate } : {}),
    },
    options,
  )

  const result = mapSearchResponse(payload)
  if (result.sources.length === 0) throw new WebToolError('no-results')
  return result
}

export async function fetchPage(rawUrl: string, options: FetchPageOptions): Promise<FetchedPage> {
  const url = normalizeWebUrl(rawUrl)
  if (!url) throw new WebToolError('page-unreadable', 'bad-url')

  const payload = await request(
    '/fetch',
    {
      url,
      renderJs: options.renderJs ?? true,
      ...(options.mode === 'pro' ? { mode: 'pro' } : {}),
    },
    options,
  )

  const markdown =
    isRecord(payload) && typeof payload.markdown === 'string' ? payload.markdown.trim() : ''
  if (!markdown) throw new WebToolError('page-unreadable', 'empty')

  return { url, markdown, retrievedAt: new Date().toISOString() }
}

export type ResearchMode = 'answer' | 'investigate' | 'research'
export type ResearchReasoningDepth = 'S' | 'M' | 'L' | 'XL'

export type ResearchReport = {
  answer: string
  sources: WebSource[]
}

export type ResearchOptions = {
  apiKey: string
  mode: ResearchMode
  reasoningDepth: ResearchReasoningDepth
  signal?: AbortSignal
  onDispatch?: () => void
  onSubmitted?: (jobId: string) => unknown
  onSettled?: (jobId: string) => void
  pollDeadlineMs?: number
  now?: () => number
}

const RESEARCH_POLL_START_SECONDS = 2
const RESEARCH_POLL_CAP_SECONDS = 10
const RESEARCH_POLL_FLOOR_SECONDS = 1
const RESEARCH_POLL_GIVE_UP_AFTER = 5
const RESEARCH_POLL_DEADLINE_MS = 30 * 60 * 1000
export const RESEARCH_POLL_NON_PROGRESS_LIMIT = 5

export async function runResearch(query: string, options: ResearchOptions): Promise<ResearchReport> {
  const submitted = await request(
    '/research',
    {
      q: query,
      mode: options.mode,
      reasoningDepth: options.reasoningDepth,
      outputType: 'sourcedAnswer',
    },
    options,
  )
  const jobId = isRecord(submitted) && typeof submitted.id === 'string' ? submitted.id.trim() : ''
  if (!jobId) throw new WebToolError('failed', 'no-job-id')
  const submittedAck = options.onSubmitted?.(jobId)
  if (
    submittedAck
    && (typeof submittedAck === 'object' || typeof submittedAck === 'function')
    && 'then' in submittedAck
    && typeof (submittedAck as PromiseLike<unknown>).then === 'function'
  ) {
    await submittedAck
  }

  return pollResearchOut(jobId, options, RESEARCH_POLL_START_SECONDS)
}

export type ResearchResumeOptions = Pick<
  ResearchOptions,
  'apiKey' | 'signal' | 'onSettled' | 'pollDeadlineMs' | 'now'
>

export async function resumeResearch(
  jobId: string,
  options: ResearchResumeOptions,
): Promise<ResearchReport> {
  return pollResearchOut(jobId, options, 0)
}

async function pollResearchOut(
  jobId: string,
  options: Pick<ResearchOptions, 'apiKey' | 'signal' | 'onSettled' | 'pollDeadlineMs' | 'now'>,
  firstDelaySeconds: number,
): Promise<ResearchReport> {
  const now = options.now ?? Date.now
  const deadlineAt = now() + (options.pollDeadlineMs ?? RESEARCH_POLL_DEADLINE_MS)
  let delaySeconds = firstDelaySeconds
  let troubledPolls = 0
  let nonProgressPolls = 0
  for (;;) {
    if (now() >= deadlineAt) {
      throw new WebToolError('failed', 'poll-timeout')
    }
    if (delaySeconds > 0) {
      await researchPollWait(delaySeconds, options.signal)
      if (now() >= deadlineAt) {
        throw new WebToolError('failed', 'poll-timeout')
      }
    } else if (options.signal?.aborted) {
      throw new WebToolError('canceled')
    }
    delaySeconds =
      delaySeconds === 0
        ? RESEARCH_POLL_START_SECONDS
        : Math.min(delaySeconds * 2, RESEARCH_POLL_CAP_SECONDS)

    const remainingMs = deadlineAt - now()
    if (remainingMs <= 0) {
      throw new WebToolError('failed', 'poll-timeout')
    }
    const pollController = new AbortController()
    let timedOut = false
    const onUserAbort = () => pollController.abort()
    if (options.signal?.aborted) throw new WebToolError('canceled')
    options.signal?.addEventListener('abort', onUserAbort, { once: true })
    const timeoutId = setTimeout(() => {
      timedOut = true
      pollController.abort()
    }, remainingMs)

    let envelope: unknown
    try {
      envelope = await requestGet(`/research/${jobId}`, {
        apiKey: options.apiKey,
        signal: pollController.signal,
      })
    } catch (err) {
      if (timedOut && !options.signal?.aborted) {
        throw new WebToolError('failed', 'poll-timeout')
      }
      if (!(err instanceof WebToolError) || err.code === 'canceled') throw err
      const transient =
        err.code === 'rate-limited' || err.code === 'unreachable' || err.code === 'failed'
      troubledPolls += 1
      if (!transient || troubledPolls >= RESEARCH_POLL_GIVE_UP_AFTER) throw err
      if (err.code === 'rate-limited') {
        const reset = err.rateLimit?.resetSeconds
        delaySeconds = Math.min(Math.max(reset ?? delaySeconds, delaySeconds), 30)
      }
      continue
    } finally {
      clearTimeout(timeoutId)
      options.signal?.removeEventListener('abort', onUserAbort)
    }
    troubledPolls = 0

    if (now() >= deadlineAt) {
      throw new WebToolError('failed', 'poll-timeout')
    }

    const status = isRecord(envelope) && typeof envelope.status === 'string' ? envelope.status : ''
    if (status === 'failed') {
      options.onSettled?.(jobId)
      throw new WebToolError('failed', researchErrorMessage(envelope))
    }
    if (status === 'completed') {
      const report = mapResearchOutput(isRecord(envelope) ? envelope.output : undefined)
      options.onSettled?.(jobId)
      if (!report) throw new WebToolError('failed', 'empty-report')
      return report
    }
    if (status === 'pending' || status === 'processing') {
      nonProgressPolls = 0
      continue
    }
    nonProgressPolls += 1
    if (nonProgressPolls >= RESEARCH_POLL_NON_PROGRESS_LIMIT) {
      throw new WebToolError('failed', 'unrecognized-status')
    }
  }
}

function researchPollWait(seconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new WebToolError('canceled'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(new WebToolError('canceled'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(seconds, RESEARCH_POLL_FLOOR_SECONDS) * 1000)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function mapResearchOutput(output: unknown): ResearchReport | null {
  if (!isRecord(output)) return null
  const answer = typeof output.answer === 'string' ? output.answer.trim() : ''
  if (!answer) return null
  const sources = Array.isArray(output.sources)
    ? output.sources.filter(isRecord).map(mapResearchSource)
    : []
  return { answer, sources }
}

function mapResearchSource(entry: Record<string, unknown>): WebSource {
  const url = typeof entry.url === 'string' ? entry.url : ''
  const title = typeof entry.name === 'string' ? entry.name.trim() : ''
  const snippet =
    typeof entry.snippet === 'string'
      ? entry.snippet
      : typeof entry.content === 'string'
        ? entry.content
        : ''
  return { title: title || displayHost(url), url, snippet: snippet.trim() }
}

function researchErrorMessage(envelope: unknown): string {
  if (!isRecord(envelope)) return 'job-failed'
  const error = envelope.error
  if (typeof error === 'string' && error.trim()) return error.trim()
  if (isRecord(error)) {
    if (typeof error.message === 'string' && error.message.trim()) return error.message.trim()
    if (typeof error.code === 'string' && error.code.trim()) return error.code.trim()
  }
  return 'job-failed'
}

async function request(
  path: string,
  body: Record<string, unknown>,
  options: { apiKey: string; signal?: AbortSignal; onDispatch?: () => void },
): Promise<unknown> {
  return send(path, { method: 'POST', body: JSON.stringify(body) }, options)
}

async function requestGet(
  path: string,
  options: { apiKey: string; signal?: AbortSignal },
): Promise<unknown> {
  return send(path, { method: 'GET' }, options)
}

async function send(
  path: string,
  init: { method: 'GET' | 'POST'; body?: string },
  options: { apiKey: string; signal?: AbortSignal; onDispatch?: () => void },
): Promise<unknown> {
  if (!options.apiKey.trim()) throw new WebToolError('no-key')
  if (options.signal?.aborted) throw new WebToolError('canceled')

  const url = LINKUP_ENDPOINT + path
  wireRecordRequest(url)
  const startedAt = isWireRecording() ? Date.now() : 0
  if (init.method === 'POST') options.onDispatch?.()

  let response: Response
  try {
    response = await fetch(url, {
      method: init.method,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: init.body }),
      signal: options.signal,
    })
  } catch {
    const code = options.signal?.aborted ? 'canceled' : 'unreachable'
    wireRecordFailure(url, 0, code)
    throw new WebToolError(code)
  }

  if (!response.ok) {
    const refusal = await refusalError(response)
    wireRecordFailure(url, response.status, refusal.code)
    throw refusal
  }

  try {
    const text = await response.text()
    const payload: unknown = JSON.parse(text)
    wireRecordWebResult(url, startedAt ? Date.now() - startedAt : 0, text.length)
    return payload
  } catch {
    const code = options.signal?.aborted ? 'canceled' : 'failed'
    wireRecordFailure(url, response.status, code)
    throw new WebToolError(code)
  }
}

async function refusalError(response: Response): Promise<WebToolError> {
  const bodyCode = await refusalBodyCode(response)
  return new WebToolError(
    classifyRefusal(response.status, bodyCode),
    bodyCode || `http-${response.status}`,
    readRateLimit(response.headers),
  )
}

function classifyRefusal(status: number, rawCode: string): WebToolErrorCode {
  const code = rawCode.toUpperCase()
  if (code === 'X402_PAYMENT_REQUIRED') return 'no-key'
  if (code.includes('UNAUTHORIZED')) return 'bad-key'
  if (code.includes('CREDIT') || code.includes('BALANCE') || code.includes('INSUFFICIENT'))
    return 'out-of-credit'
  if (code.includes('NO_RESULT')) return 'no-results'
  if (code.includes('TOO_LARGE')) return 'page-too-large'
  if (code.includes('UNSUPPORTED')) return 'unsupported-content'
  if (code.includes('UNREACHABLE')) return 'page-unreadable'
  if (status === 429) return 'rate-limited'
  if (status === 401 || status === 403) return 'bad-key'
  return 'failed'
}

async function refusalBodyCode(response: Response): Promise<string> {
  try {
    const payload: unknown = await response.json()
    if (isRecord(payload) && isRecord(payload.error) && typeof payload.error.code === 'string') {
      return payload.error.code
    }
  } catch {
  }
  return ''
}

function readRateLimit(headers: Headers): WebToolRateLimit | undefined {
  const limit = headerNumber(headers, 'x-ratelimit-limit')
  const remaining = headerNumber(headers, 'x-ratelimit-remaining')
  const resetSeconds = headerNumber(headers, 'x-ratelimit-reset')
  if (limit === undefined && remaining === undefined && resetSeconds === undefined) return undefined
  return { limit, remaining, resetSeconds }
}

function headerNumber(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name)
  if (raw === null) return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

function mapSearchResponse(payload: unknown): WebSearchResult {
  if (!isRecord(payload) || !Array.isArray(payload.results)) return { sources: [] }
  return {
    sources: payload.results
      .filter((entry): entry is Record<string, unknown> => isRecord(entry) && entry.type === 'text')
      .map(mapSource),
  }
}

function mapSource(entry: Record<string, unknown>): WebSource {
  const url = typeof entry.url === 'string' ? entry.url : ''
  const title = typeof entry.name === 'string' ? entry.name.trim() : ''
  const snippet = typeof entry.content === 'string' ? entry.content.trim() : ''
  return { title: title || displayHost(url), url, snippet }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
