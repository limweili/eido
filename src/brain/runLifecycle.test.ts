import { beforeEach, describe, expect, it } from 'vitest'
import { useGraph } from '../graph/store'
import { compactionFingerprint } from './contextCompaction'
import { words } from '../shared/words'
import { AiError, ContextOverflowError } from './openRouter'
import type { CompletionStream } from './runEngine'
import { compileUnderBudget, ContextChangedMeanwhile, createAbortRegistry, isRunCanceled, plainError } from './runLifecycle'

function resetStore() {
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    compactionSummaries: [],
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    hydrated: false,
    currentIdeaId: null,
    keyPromptOpen: false,
    settings: {
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      reasoningEffort: 'medium',
    },
  })
}

beforeEach(resetStore)

describe('createAbortRegistry', () => {
  it('aborts every controller registered under a key', () => {
    const registry = createAbortRegistry()
    const a = new AbortController()
    const b = new AbortController()
    registry.add('card-1', a)
    registry.add('card-1', b)

    registry.abort('card-1')

    expect(a.signal.aborted).toBe(true)
    expect(b.signal.aborted).toBe(true)
  })

  it('aborts a controller registered under two keys from either key', () => {
    const registry = createAbortRegistry()
    const shared = new AbortController()
    registry.add('ask-card', shared)
    registry.add('group-card', shared)

    registry.abort('group-card')

    expect(shared.signal.aborted).toBe(true)
  })

  it('keeps the key active until the last controller is removed', () => {
    const registry = createAbortRegistry()
    const a = new AbortController()
    const b = new AbortController()
    registry.add('card-1', a)
    registry.add('card-1', b)

    registry.remove('card-1', a)
    expect(registry.has('card-1')).toBe(true)

    registry.remove('card-1', b)
    expect(registry.has('card-1')).toBe(false)
  })

  it('removing a controller that was never added changes nothing', () => {
    const registry = createAbortRegistry()
    const active = new AbortController()
    registry.add('card-1', active)

    registry.remove('card-1', new AbortController())
    registry.remove('other-card', active)

    expect(registry.has('card-1')).toBe(true)
    expect(registry.has('other-card')).toBe(false)
  })

  it('aborting an unknown key is a no-op', () => {
    const registry = createAbortRegistry()
    expect(() => registry.abort('never-registered')).not.toThrow()
  })
})

describe('isRunCanceled', () => {
  const runRecord = (id: string, status: 'running' | 'canceled') =>
    ({ id, status }) as unknown as ReturnType<typeof useGraph.getState>['runs'][number]

  it('is false while the run is live and the signal untouched', () => {
    useGraph.setState({ runs: [runRecord('run-1', 'running')] })
    expect(isRunCanceled('run-1', new AbortController().signal)).toBe(false)
  })

  it('is true once the signal aborts, before the store hears about it', () => {
    useGraph.setState({ runs: [runRecord('run-1', 'running')] })
    const controller = new AbortController()
    controller.abort()
    expect(isRunCanceled('run-1', controller.signal)).toBe(true)
  })

  it('is true once the store settled the run as canceled, even with a live signal', () => {
    useGraph.setState({ runs: [runRecord('run-1', 'canceled')] })
    expect(isRunCanceled('run-1', new AbortController().signal)).toBe(true)
  })

  it('is false for a run the store does not know', () => {
    expect(isRunCanceled('missing-run', new AbortController().signal)).toBe(false)
  })
})

describe('plainError', () => {
  it.each([
    ['no-key', 'errNoKey'],
    ['bad-key', 'errKeyRefused'],
    ['key-blocked', 'errRequestBlocked'],
    ['unreachable', 'errNoConnection'],
    ['answer-cut-off', 'errAnswerCutOff'],
    ['connection-lost', 'errConnectionLost'],
    ['answer-silent', 'errAnswerSilent'],
    ['http-402: Insufficient credits', 'errOutOfCredit'],
    ['http-429', 'errRateLimited'],
    ['http-429: Rate limited', 'errRateLimited'],
    ['http-408: Timed out', 'errProviderTrouble'],
    ['http-500: Provider error', 'errProviderTrouble'],
    ['http-503', 'errProviderTrouble'],
    ['http-404: No such model', 'errGeneric'],
  ])('maps AiError %s to %s', (code, word) => {
    expect(plainError(new AiError(code))).toBe(word)
  })

  it('mentions the key only when the key is the reason', () => {
    const others = ['unreachable', 'answer-cut-off', 'connection-lost', 'answer-silent', 'http-429', 'http-500', 'http-404', 'other']
    for (const code of others) {
      expect(words[plainError(new AiError(code)) as keyof typeof words]).not.toMatch(/key/i)
    }
  })

  it('gives advice for too many requests that also holds for a daily limit', () => {
    expect(words.errRateLimited).toMatch(/try again later, or choose another model/)
  })

  it('explains when a configured local harness cannot be found', () => {
    expect(plainError(new AiError('harness-unavailable'))).toBe('errHarnessUnavailable')
  })

  it('explains when a local harness exits unsuccessfully', () => {
    expect(plainError(new AiError('failed'))).toBe('errHarnessFailed')
  })

  it('explains when a local harness output contract has changed', () => {
    expect(plainError(new AiError('incompatible-output'))).toBe('errHarnessIncompatible')
  })

  it('maps any other AiError to the generic message', () => {
    expect(plainError(new ContextOverflowError('context length exceeded', 128_000))).toBe(
      'errTooLong',
    )
    expect(plainError(new AiError('rate-limited'))).toBe('errGeneric')
  })

  it('maps non-AI errors to the generic message', () => {
    expect(plainError(new Error('boom'))).toBe('errGeneric')
    expect(plainError('boom')).toBe('errGeneric')
  })
})

describe('compileUnderBudget', () => {
  const neverStream: CompletionStream = async () => {
    throw new Error('the summariser must not be called when nothing is over budget')
  }

  const summarizingStream = (calls: string[]): CompletionStream => {
    return async (instruction, opts) => {
      calls.push(instruction)
      opts.onChunk('a short summary')
      return 'a short summary'
    }
  }

  const overBudgetCompile =
    (first: string, second: string) =>
    (summaries: Map<string, string>): { compiled: string; compactionInputs: Record<string, string> } =>
      summaries.size === 0
        ? { compiled: first, compactionInputs: { 'card-1': 'a very long card text' } }
        : { compiled: second, compactionInputs: {} }

  it('returns the first pass untouched when nothing is over budget', async () => {
    const passes: number[] = []
    const result = await compileUnderBudget(
      (summaries) => {
        passes.push(summaries.size)
        return { compiled: 'compiled-once', compactionInputs: {} }
      },
      { stream: neverStream },
    )

    expect(result).toBe('compiled-once')
    expect(passes).toEqual([0])
  })

  it('summarizes the over-budget cards and recompiles with the summaries', async () => {
    const summaryCalls: string[] = []
    const passSummaries: Map<string, string>[] = []
    const compile = overBudgetCompile('first-pass', 'compacted-pass')
    const result = await compileUnderBudget(
      (summaries) => {
        passSummaries.push(new Map(summaries))
        return compile(summaries)
      },
      { stream: summarizingStream(summaryCalls) },
    )

    expect(result).toBe('compacted-pass')
    expect(summaryCalls).toHaveLength(1)
    expect(summaryCalls[0]).toContain('a very long card text')
    expect(passSummaries.map((summaries) => summaries.get('card-1')).filter(Boolean)).toEqual(['a short summary'])
  })

  const changingCompile = (texts: Record<string, string>) => (summaries: Map<string, string>) => (
    { compiled: [...summaries.values()].join(), compactionInputs: { ...texts } }
  )

  it.each(['first', 'second'])('stops, and asks for nothing more, when the text of the %s Card changes meanwhile', async (changed) => {
    const texts: Record<string, string> = { first: 'FIRST', second: 'SECOND' }
    const sent: string[] = []
    const stream: CompletionStream = async (instruction, opts) => {
      sent.push(instruction)
      texts[changed] = 'EDITED'
      opts.onChunk('short')
      return 'short'
    }
    await expect(compileUnderBudget(changingCompile(texts), { stream })).rejects.toBeInstanceOf(ContextChangedMeanwhile)
    expect(sent).toHaveLength(1)
  })

  it('stops when the text changes while the last Card is shortened', async () => {
    const texts: Record<string, string> = { only: 'BEFORE' }
    const stream: CompletionStream = async (_instruction, opts) => {
      delete texts.only
      opts.onChunk('short')
      return 'short'
    }
    await expect(compileUnderBudget(changingCompile(texts), { stream })).rejects.toBeInstanceOf(ContextChangedMeanwhile)
  })

  it('leaves a stopped run to its caller', async () => {
    const texts: Record<string, string> = { only: 'BEFORE' }
    const controller = new AbortController()
    const stream: CompletionStream = async () => {
      texts.only = 'EDITED'
      controller.abort()
      return ''
    }
    await expect(compileUnderBudget(changingCompile(texts), { stream, signal: controller.signal })).resolves.toBe('')
  })

  it('compiles again when no summary could be obtained, because the Board can have changed', async () => {
    const passes: number[] = []
    const failingStream: CompletionStream = async () => {
      throw new AiError('unreachable')
    }
    const result = await compileUnderBudget(
      (summaries) => {
        passes.push(summaries.size)
        return { compiled: `pass-${passes.length}`, compactionInputs: { 'card-1': 'a very long card text' } }
      },
      { stream: failingStream },
    )

    expect(result).not.toBe('pass-1')
    expect(new Set(passes)).toEqual(new Set([0]))
  })

  it('reuses a valid cached summary without calling the summariser again', async () => {
    const summaryCalls: string[] = []
    await compileUnderBudget(overBudgetCompile('first', 'second'), {
      stream: summarizingStream(summaryCalls),
    })
    expect(summaryCalls).toHaveLength(1)

    const result = await compileUnderBudget(overBudgetCompile('first', 'second-from-cache'), {
      stream: neverStream,
    })

    expect(result).toBe('second-from-cache')
    expect(summaryCalls).toHaveLength(1)
  })

  it.each([
    ['openrouter', 'openai/gpt-5.6', 'xhigh'],
    ['claude-code', 'sonnet', 'high'],
    ['codex', 'default', 'low'],
    ['antigravity', 'pro', 'medium'],
  ] as const)('summarizes on the %s settings the Idea already has', async (provider, model, effort) => {
    useGraph.setState({
      settings: { ...useGraph.getState().settings, provider, model, reasoningEffort: effort },
    })
    const sent: { model: string; reasoningEffort: string }[] = []
    const stream: CompletionStream = async (_instruction, opts) => {
      sent.push({ model: opts.model, reasoningEffort: opts.reasoningEffort })
      opts.onChunk('a short summary')
      return 'a short summary'
    }

    await compileUnderBudget(overBudgetCompile('first', 'second'), {
      stream,
    })

    expect(sent).toEqual([{ model, reasoningEffort: effort }])
  })

  it('remakes a summary cached under a different model', async () => {
    const summaryCalls: string[] = []
    await compileUnderBudget(overBudgetCompile('first', 'second'), {
      stream: summarizingStream(summaryCalls),
    })
    expect(useGraph.getState().compactionSummaries[0]?.model).toBe('default/model')

    useGraph.setState({
      settings: { ...useGraph.getState().settings, model: 'another/model' },
    })
    const afterSwitch: string[] = []
    await compileUnderBudget(overBudgetCompile('first', 'second'), {
      stream: summarizingStream(afterSwitch),
    })

    expect(afterSwitch).toHaveLength(1)
  })

  it('writes a summary without Guidance for AI, so changing the guidance keeps it', async () => {
    useGraph.setState({
      settings: { ...useGraph.getState().settings, systemPrompt: 'Prompt A' },
    })
    const sent: Array<Pick<Parameters<CompletionStream>[1], 'systemPrompt' | 'purpose'>> = []
    const stream: CompletionStream = async (_instruction, opts) => {
      sent.push({ systemPrompt: opts.systemPrompt, purpose: opts.purpose })
      opts.onChunk('plain summary')
      return 'plain summary'
    }

    await compileUnderBudget(overBudgetCompile('first', 'second'), { stream })

    expect(sent).toEqual([{ systemPrompt: '', purpose: 'summary' }])
    expect(useGraph.getState().compactionSummaries[0]?.fingerprint).toBe(
      compactionFingerprint('a very long card text', 'default/model', ''),
    )
  })
})
