import { linkupKeyOf } from '../graph/store'
import { webToolFailureLabel, webToolFailureWordKey, words } from '../shared/words'
import type { EidoExecutedTool, EidoToolOutcome, EidoToolSet } from './agenticRun'
import {
  fetchPage,
  resumeResearch,
  runResearch,
  searchWeb,
  WebToolError,
  type FetchPageMode,
  type ResearchReasoningDepth,
  type ResearchReport,
  type WebSearchDepth,
} from './linkup'
import { DEFAULT_RESEARCH_DEPTH } from './researchDepth'
import { DEFAULT_REACH_MODE, type ReachMode } from './reachMode'

export const WEB_TOOL_BRIEF = [
  'These tools are here because the person asking turned them on. That is a',
  'deliberate act, and it means they want an answer grounded in what the web',
  'says now, not in what you remember. Look it up. Answering from memory when',
  'you were handed a way to check is the one failure this cannot tolerate,',
  'even when you are confident, and especially when the subject is recent.',
  '',
  'Web lookups here run through Linkup. A Linkup query is an instruction to a',
  'retrieval system, not a question to a person: say what to find, where, and',
  'which fields to return, then do the reasoning yourself.',
  '',
  'Choose the search depth from the job, not from how important it feels.',
  'Default to `fast`. Move up only for a reason:',
  '',
  '- `fast` for one fact that lives in a snippet. Sub-second, no interpretation.',
  '  Write it keyword-shaped. It ignores instructions, so never give it steps.',
  '- `standard` for several independent lookups that can all be planned now.',
  '  Name the separate facets so they run as separate searches.',
  '- `deep` when a later step needs an earlier step\'s result: find a page, then',
  '  read it; follow a link you have not seen yet; verify a claim across sources',
  '  you must discover first. Write it as ordered steps.',
  '',
  '`standard` cannot discover a URL and then scrape it in the same call. That is',
  'the most common way to get a thin answer. Use `deep`, or search and then fetch.',
  '',
  'When you already have the URL, fetch it rather than searching for it.',
  '',
  'Avoid: keyword soup with no named fields; rewording one search several ways',
  'instead of naming distinct facets; inventing a domain or a URL; asking for a',
  'whole page when you need three fields.',
  '',
  'Every claim you make from a lookup should be traceable to a source you were',
  'given. If nothing relevant came back, say so rather than filling the gap.',
].join('\n')

const TOOL_RESULT_CAP_CHARS = 16_000
const CAP_HEAD_CHARS = 12_000
const CAP_TAIL_CHARS = TOOL_RESULT_CAP_CHARS - CAP_HEAD_CHARS

export const WEB_TOOL_PROMPT_RESERVE_TOKENS = 48_000
const RESERVE_CAP_TOKENS = WEB_TOOL_PROMPT_RESERVE_TOKENS

function capForPrompt(text: string): string {
  if (text.length <= TOOL_RESULT_CAP_CHARS) return text
  const cut = text.length - CAP_HEAD_CHARS - CAP_TAIL_CHARS
  return [
    text.slice(0, CAP_HEAD_CHARS),
    `[${cut} characters were cut from the middle of this result so it fits the conversation. The beginning and the end are intact.]`,
    text.slice(text.length - CAP_TAIL_CHARS),
  ].join('\n\n')
}

function capSourcesForPrompt(entries: readonly string[]): string {
  const kept: string[] = []
  let length = 0
  for (const entry of entries) {
    const capped = capForPrompt(entry)
    const added = capped.length + (kept.length ? 2 : 0)
    if (kept.length && length + added > TOOL_RESULT_CAP_CHARS) break
    kept.push(capped)
    length += added
  }
  if (kept.length < entries.length) {
    kept.push(
      `[Only the first ${kept.length} of ${entries.length} sources are kept so this fits the conversation.]`,
    )
  }
  return kept.join('\n\n')
}

function failureOutcome(err: unknown, detail: string): EidoToolOutcome {
  if (err instanceof WebToolError && err.code === 'canceled') throw err
  const code = err instanceof WebToolError ? err.code : 'failed'
  const step = { kind: 'trouble', detail, title: webToolFailureLabel(code) }
  if (code === 'rate-limited') {
    const reset = err instanceof WebToolError ? err.rateLimit?.resetSeconds : undefined
    return {
      resultText:
        'The web rate limit was hit. There is a pause before your next lookup runs; do not repeat this call immediately.',
      step,
      failed: true,
      waitSeconds: Math.min(Math.max(reset ?? 5, 1), 30),
    }
  }
  if (code === 'no-results') {
    return {
      resultText: 'The web had no results for this. Try different words, or answer without it.',
      step,
      failed: true,
    }
  }
  return {
    resultText: `The lookup failed (${code}). Do not retry this exact call.`,
    step,
    failed: true,
  }
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
    : []
}

function isoDate(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function searchTool(apiKey: string): EidoExecutedTool {
  return {
    declaration: {
      type: 'function',
      function: {
        name: 'search_web',
        description:
          'Search the live web. Returns ranked sources, each with a title, an address, and an excerpt. ' +
          'Choose depth by answering three questions in order. One: what do you already have? A URL ' +
          'means fetch_page, not a search. Two: where does the answer live? One fact that fits a ' +
          'snippet is fast; several independent facts across snippets is standard; content on full ' +
          'pages you have not found yet means deep, or a search followed by fetch_page. Three: does a ' +
          'later step depend on an earlier result? All-parallel work is standard; find-then-read ' +
          'inside one call is deep. Hard rule: standard cannot discover a URL and then scrape it in ' +
          'the same call. That needs deep, or a search and then fetch_page.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'An instruction to a retrieval system, not a question: name the target entity, what ' +
                'to find, which sources matter, and the exact fields to return. Keyword-shaped at ' +
                'fast; separate named facets at standard; ordered steps at deep.',
            },
            depth: {
              type: 'string',
              enum: ['fast', 'standard', 'deep'],
              description:
                'How hard to look. fast answers in under a second from snippets and ignores ' +
                'instructions, so never give it steps. standard fans out over lookups you can all ' +
                'plan now. deep reuses earlier results inside the call. Default to fast; move up ' +
                'only for a reason.',
            },
            includeDomains: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Search only these domains. Only when the source family is implied by the task; ' +
                'never invent a domain.',
            },
            excludeDomains: {
              type: 'array',
              items: { type: 'string' },
              description: 'Leave these domains out of the results.',
            },
            fromDate: {
              type: 'string',
              description:
                'Earliest publish date to accept, as YYYY-MM-DD. Only when the timeframe is ' +
                'implied by the task.',
            },
            toDate: {
              type: 'string',
              description: 'Latest publish date to accept, as YYYY-MM-DD.',
            },
          },
          required: ['query', 'depth'],
        },
      },
    },
    matches: (name) => name === 'search_web',
    execute: async (args, signal) => {
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      if (!query) return { resultText: 'search_web needs a non-empty "query" string.', failed: true }
      const depth: WebSearchDepth =
        args.depth === 'standard' || args.depth === 'deep' ? args.depth : 'fast'
      try {
        const result = await searchWeb(query, {
          apiKey,
          depth,
          includeDomains: stringList(args.includeDomains),
          excludeDomains: stringList(args.excludeDomains),
          fromDate: isoDate(args.fromDate),
          toDate: isoDate(args.toDate),
          signal,
        })
        const entries = result.sources.map((source, position) =>
          `${position + 1}. ${source.title}\n${source.url}\n${source.snippet}`.trim(),
        )
        return {
          resultText: capSourcesForPrompt(entries),
          step: { kind: 'search', detail: query },
        }
      } catch (err) {
        return failureOutcome(err, query)
      }
    },
  }
}

function fetchTool(apiKey: string): EidoExecutedTool {
  return {
    declaration: {
      type: 'function',
      function: {
        name: 'fetch_page',
        description:
          'Open one web page and read it as markdown. When you already have the address, this beats ' +
          'searching for it: faster, cheaper, more reliable. Handles articles and PDFs. Very long ' +
          'pages arrive with their middle cut. Cannot see pages behind a login.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'The full http or https address of the page to read.' },
            renderJs: {
              type: 'boolean',
              description:
                'Run the page\'s scripts before reading it; many sites read as empty without this. ' +
                'Defaults to true. Turn it off only when speed matters more on a known-static page.',
            },
            mode: {
              type: 'string',
              enum: ['standard', 'pro'],
              description:
                'Use pro when a page resists retrieval, such as a fetch that came back empty or ' +
                'thin. Defaults to standard.',
            },
          },
          required: ['url'],
        },
      },
    },
    matches: (name) => name === 'fetch_page',
    execute: async (args, signal) => {
      const url = typeof args.url === 'string' ? args.url.trim() : ''
      if (!url) return { resultText: 'fetch_page needs a non-empty "url" string.', failed: true }
      const renderJs = args.renderJs !== false
      const mode: FetchPageMode = args.mode === 'pro' ? 'pro' : 'standard'
      try {
        const page = await fetchPage(url, { apiKey, renderJs, mode, signal })
        return {
          resultText: capForPrompt(page.markdown),
          step: { kind: 'read', detail: page.url },
        }
      } catch (err) {
        return failureOutcome(err, url)
      }
    },
  }
}

export type ResearchJobHooks = Readonly<{
  onSubmitted: (jobId: string) => unknown
  onSettled: (jobId: string) => void
}>

const RESEARCH_TOOL_NAME = 'research'

function researchTool(
  apiKey: string,
  reasoningDepth: ResearchReasoningDepth,
  jobHooks?: ResearchJobHooks,
  beforeSubmit?: () => boolean,
): EidoExecutedTool {
  let jobState:
    | 'idle'
    | 'submitting'
    | 'completed'
    | 'submitted-failed'
    | 'settled-failed'
    | 'uncertain-failed' = 'idle'
  let uncertainTerminalError = 'research-uncertain'
  return {
    declaration: {
      type: 'function',
      function: {
        name: RESEARCH_TOOL_NAME,
        description:
          'Hand one whole investigation to an autonomous research agent that searches, ' +
          'cross-checks claims across sources, and returns a cited answer, taking minutes rather ' +
          'than seconds. The person who started this run has already chosen how long it may work.',
        parameters: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description:
                'A well-scoped instruction: the angles to cover, leads to pursue, facts to verify, ' +
                'entities to compare, constraints and exclusions, and the output structure you want.',
            },
            mode: {
              type: 'string',
              enum: ['answer', 'investigate', 'research'],
              description:
                'answer for a precise question with one correct, self-verified answer. investigate ' +
                'for a deep analysis of one defined entity. research for broad exploration across ' +
                'many entities. Choose it from the job.',
            },
          },
          required: ['query', 'mode'],
        },
      },
    },
    matches: (name) => name === RESEARCH_TOOL_NAME,
    execute: async (args, signal, announce) => {
      if (jobState === 'completed') {
        return {
          resultText:
            'One paid research job has already been submitted for this run. Answer from its report without starting another research job.',
        }
      }
      if (jobState === 'submitting' || jobState === 'submitted-failed') {
        return {
          resultText:
            'A paid research job was already submitted for this run, but its report could not be retrieved. Do not start another research job.',
          failed: true,
          terminalError: 'research-interrupted',
        }
      }
      if (jobState === 'settled-failed') {
        return {
          resultText:
            'The paid research job for this run finished without a usable report. Do not start another research job.',
          failed: true,
          terminalError: 'research-failed',
        }
      }
      if (jobState === 'uncertain-failed') {
        return {
          resultText:
            'A paid research submission was already dispatched in this run and could not be confirmed. Do not start another research job.',
          failed: true,
          terminalError: uncertainTerminalError,
        }
      }
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      if (!query) return { resultText: 'research needs a non-empty "query" string.', failed: true }
      const mode =
        args.mode === 'answer' || args.mode === 'investigate' || args.mode === 'research'
          ? args.mode
          : null
      if (!mode) {
        return {
          resultText: 'research needs "mode": one of answer, investigate, research.',
          failed: true,
        }
      }
      if (beforeSubmit && !beforeSubmit()) {
        return {
          resultText: 'The card changed before research started. Do not start a research job.',
          failed: true,
          terminalError: 'plan-changed',
        }
      }
      jobState = 'submitting'
      let dispatched = false
      let acceptedByVendor = false
      let settled = false
      let ackPersistError: unknown = null
      try {
        const report = await runResearch(query, {
          apiKey,
          mode,
          reasoningDepth,
          signal,
          onDispatch: () => {
            dispatched = true
          },
          onSubmitted: async (jobId) => {
            acceptedByVendor = true
            try {
              await jobHooks?.onSubmitted?.(jobId)
            } catch (err) {
              ackPersistError = err
              throw err
            }
            announce?.({ kind: 'research', detail: query })
          },
          onSettled: (jobId) => {
            settled = true
            jobHooks?.onSettled?.(jobId)
          },
        })
        jobState = 'completed'
        return { resultText: researchReportText(report) }
      } catch (err) {
        if (ackPersistError !== null) {
          jobState = 'submitted-failed'
          return { ...failureOutcome(ackPersistError, query), terminalError: 'research-uncertain' }
        }
        if (err instanceof WebToolError && err.code === 'canceled') {
          jobState = !dispatched
            ? 'idle'
            : acceptedByVendor
              ? 'submitted-failed'
              : 'uncertain-failed'
          throw err
        }
        if (!dispatched) {
          jobState = 'idle'
          return failureOutcome(err, query)
        }
        if (acceptedByVendor && !settled) {
          jobState = 'submitted-failed'
          return { ...failureOutcome(err, query), terminalError: 'research-interrupted' }
        }
        if (acceptedByVendor && settled) {
          jobState = 'settled-failed'
          return { ...failureOutcome(err, query), terminalError: 'research-failed' }
        }
        jobState = 'uncertain-failed'
        const terminalError =
          err instanceof WebToolError && err.code === 'bad-key'
            ? 'research-bad-key'
            : err instanceof WebToolError && err.code === 'out-of-credit'
              ? 'research-out-of-credit'
              : err instanceof WebToolError && err.code === 'no-key'
                ? 'research-no-key'
                : 'research-uncertain'
        uncertainTerminalError = terminalError
        return { ...failureOutcome(err, query), terminalError }
      }
    },
  }
}

function researchReportText(report: ResearchReport): string {
  const entries = report.sources.map((source, position) =>
    `${position + 1}. ${source.title}\n${source.url}\n${source.snippet}`.trim(),
  )
  return entries.length
    ? [capForPrompt(report.answer), 'Sources:', capSourcesForPrompt(entries)].join('\n\n')
    : capForPrompt(report.answer)
}

export type ResumedResearch =
  | Readonly<{ status: 'done'; answerText: string }>
  | Readonly<{ status: 'canceled' }>
  | Readonly<{ status: 'failed'; messageKey: keyof typeof words }>

export async function resumeResearchJob(
  settings: Readonly<{ linkupKey?: string }>,
  jobId: string,
  options: Readonly<{ signal?: AbortSignal; onSettled?: (jobId: string) => void }> = {},
): Promise<ResumedResearch> {
  const apiKey = linkupKeyOf(settings)
  if (!apiKey) return { status: 'failed', messageKey: webToolFailureWordKey('no-key') }
  try {
    const report = await resumeResearch(jobId, {
      apiKey,
      signal: options.signal,
      onSettled: options.onSettled,
    })
    return { status: 'done', answerText: researchReportText(report) }
  } catch (err) {
    if (err instanceof WebToolError && err.code === 'canceled') return { status: 'canceled' }
    if (
      err instanceof WebToolError
      && (err.message === 'poll-timeout' || err.message === 'unrecognized-status')
    ) {
      return { status: 'failed', messageKey: 'errResearchInterrupted' }
    }
    const code = err instanceof WebToolError ? err.code : 'failed'
    return { status: 'failed', messageKey: webToolFailureWordKey(code) }
  }
}

export type ResearchRunConfig = Readonly<{
  depth?: ResearchReasoningDepth
  hooks?: ResearchJobHooks
  beforeSubmit?: () => boolean
}>

export function eidoWebToolSetFor(
  settings: Readonly<{ linkupKey?: string }>,
  mode: ReachMode = DEFAULT_REACH_MODE,
  research?: ResearchRunConfig,
): EidoToolSet | undefined {
  const apiKey = linkupKeyOf(settings)
  if (!apiKey) return undefined
  const researching = mode === 'research'
  return {
    tools: [
      searchTool(apiKey),
      fetchTool(apiKey),
      ...(researching
        ? [
            researchTool(
              apiKey,
              research?.depth ?? DEFAULT_RESEARCH_DEPTH,
              research?.hooks,
              research?.beforeSubmit,
            ),
          ]
        : []),
    ],
    promptReserveTokens: RESERVE_CAP_TOKENS,
    brief: WEB_TOOL_BRIEF,
    ...(researching
      ? { requireFirstCall: RESEARCH_TOOL_NAME, endToolsAfterRequiredCall: true }
      : {}),
  }
}
