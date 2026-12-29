// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  budgetFor,
  contextWindowFor,
  recordModelWindow,
  resetModelWindowsForTests,
  syncModelWindowsFromCatalog,
} from './modelWindows'
import {
  CATALOG_FETCH_TIMEOUT_MS,
  CATALOG_REFRESH_INTERVAL_MS,
  CATALOG_RETRY_INTERVAL_MS,
  curateFreeModels,
  curateNewModels,
  curateRecommendedModels,
  ensureOpenRouterCatalogFresh,
  formatModelPricing,
  getOpenRouterCatalogSnapshot,
  OPENROUTER_MODELS_ENDPOINT,
  parseOpenRouterCatalogEntry,
  resetOpenRouterCatalogForTests,
  searchOpenRouterModels,
  vendorDisplayName,
} from './openRouterCatalog'

const NOW_MS = Date.UTC(2026, 11, 17, 12, 0, 0)
const NOW_SEC = Math.floor(NOW_MS / 1000)
const DAY = 86_400

function rawModel(overrides: Record<string, unknown> = {}) {
  return {
    id: 'openai/gpt-6.3-astra',
    name: 'OpenAI: GPT-6.3 Astra',
    created: NOW_SEC - 3 * DAY,
    context_length: 1_048_576,
    pricing: { prompt: '0.000008', completion: '0.000024' },
    architecture: {
      input_modalities: ['text', 'image'],
      output_modalities: ['text'],
      tokenizer: 'GPT',
    },
    endpoints: ['/api/v1/chat/completions'],
    supported_parameters: ['tools', 'reasoning', 'temperature'],
    benchmarks: {
      artificial_analysis: {
        intelligence_index: 64,
      },
    },
    ...overrides,
  }
}

function catalogResponse(data: unknown): Response {
  return { ok: true, json: async () => ({ data }) } as unknown as Response
}

beforeEach(() => {
  localStorage.clear()
  resetOpenRouterCatalogForTests()
  resetModelWindowsForTests()
})

afterEach(() => {
  vi.unstubAllGlobals()
  resetOpenRouterCatalogForTests()
  resetModelWindowsForTests()
})

describe('parseOpenRouterCatalogEntry (strict text-only filtering)', () => {
  it('keeps strict text-output chat models and extracts benchmarks and weekly rank', () => {
    const parsed = parseOpenRouterCatalogEntry(rawModel(), 14, NOW_MS)
    expect(parsed.model).toMatchObject({
      id: 'openai/gpt-6.3-astra',
      name: 'GPT-6.3 Astra',
      vendor: 'openai',
      contextLength: 1_048_576,
      promptPerMillion: 8,
      completionPerMillion: 24,
      weeklyRank: 14,
      intelligenceIndex: 64,
      isFree: false,
      isVariant: false,
    })
    expect(parsed.windowEntry).toEqual({ slug: 'openai/gpt-6.3-astra', tokens: 1_048_576 })

    const freeModel = parseOpenRouterCatalogEntry(rawModel({
      id: 'z-ai/glm-5.3:free',
      name: 'Z.ai: GLM 5.3 (free)',
      pricing: { prompt: '0', completion: '0', request: '0' },
    }), 15, NOW_MS)
    expect(freeModel.model?.name).toBe('GLM 5.3')
    expect(freeModel.model?.isFree).toBe(true)
  })

  it('rejects image, video, audio/music, batch, tee, router, guard, and expired models while preserving windows', () => {
    const lyria = parseOpenRouterCatalogEntry(rawModel({
      id: 'google/lyria-4',
      architecture: { input_modalities: ['text', 'audio'], output_modalities: ['text', 'audio'] },
      pricing: { prompt: '0', completion: '0', request: '0.1' },
      context_length: 1_048_576,
    }), 1, NOW_MS)
    expect(lyria.model).toBeNull()
    expect(lyria.windowEntry?.tokens).toBe(1_048_576)

    const imageGen = parseOpenRouterCatalogEntry(rawModel({
      id: 'google/gemini-nano-banana-3',
      architecture: { input_modalities: ['text'], output_modalities: ['image', 'text'] },
      endpoints: ['/api/v1/chat/completions', '/api/v1/images'],
    }), 2, NOW_MS)
    expect(imageGen.model).toBeNull()

    const videoGen = parseOpenRouterCatalogEntry(rawModel({
      id: 'google/gemini-omni-1.2-flash',
      architecture: { input_modalities: ['text'], output_modalities: ['text', 'video'] },
      endpoints: ['/api/v1/chat/completions', '/api/v1/videos'],
    }), 3, NOW_MS)
    expect(videoGen.model).toBeNull()

    const batch = parseOpenRouterCatalogEntry(rawModel({
      id: 'openai/gpt-6.3-astra:batch',
      endpoints: ['/api/v1/batches'],
    }), 4, NOW_MS)
    expect(batch.model).toBeNull()

    const tee = parseOpenRouterCatalogEntry(rawModel({ id: 'qwen/qwen4-35b:tee' }), 5, NOW_MS)
    expect(tee.model).toBeNull()

    const alias = parseOpenRouterCatalogEntry(rawModel({ id: '~openai/gpt-astra-latest' }), 6, NOW_MS)
    expect(alias.model).toBeNull()

    const guard = parseOpenRouterCatalogEntry(rawModel({ id: 'meta-llama/llama-guard-4-12b' }), 7, NOW_MS)
    expect(guard.model).toBeNull()

    const expired = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/expired-model',
      expiration_date: '2026-01-01',
    }), 8, NOW_MS)
    expect(expired.model).toBeNull()
  })

  it('uses the smaller top_provider context length when serving window is narrower', () => {
    const parsed = parseOpenRouterCatalogEntry(rawModel({
      context_length: 1_000_000,
      top_provider: { context_length: 131_072 },
    }), 1, NOW_MS)
    expect(parsed.model?.contextLength).toBe(131_072)
  })
})

describe('curateRecommendedModels, curateNewModels, and curateFreeModels', () => {
  const models = [
    parseOpenRouterCatalogEntry(rawModel({
      id: 'anthropic/claude-fable-5.2',
      name: 'Anthropic: Claude Fable 5.2',
      created: NOW_SEC - 45 * DAY,
      pricing: { prompt: '0.000008', completion: '0.000024' },
      benchmarks: { artificial_analysis: { intelligence_index: 65 } },
    }), 23, NOW_MS).model!,
    parseOpenRouterCatalogEntry(rawModel({
      id: 'anthropic/claude-opus-5.5',
      name: 'Anthropic: Claude Opus 5.5',
      created: NOW_SEC - 40 * DAY,
      pricing: { prompt: '0.000004', completion: '0.000020' },
      benchmarks: { artificial_analysis: { intelligence_index: 59 } },
    }), 5, NOW_MS).model!,
    parseOpenRouterCatalogEntry(rawModel({
      id: 'openai/gpt-6.3-astra',
      name: 'OpenAI: GPT-6.3 Astra',
      created: NOW_SEC - 5 * DAY,
      pricing: { prompt: '0.000008', completion: '0.000024' },
      benchmarks: { artificial_analysis: { intelligence_index: 64 } },
    }), 34, NOW_MS).model!,
    parseOpenRouterCatalogEntry(rawModel({
      id: 'openai/gpt-6.2-sol',
      name: 'OpenAI: GPT-6.2 Sol',
      created: NOW_SEC - 35 * DAY,
      pricing: { prompt: '0.000002', completion: '0.000010' },
      benchmarks: { artificial_analysis: { intelligence_index: 57 } },
    }), 16, NOW_MS).model!,
    parseOpenRouterCatalogEntry(rawModel({
      id: 'openai/gpt-6.2-astra-pro',
      name: 'OpenAI: GPT-6.2 Astra Pro',
      created: NOW_SEC - 10 * DAY,
      pricing: { prompt: '0.000015', completion: '0.000060' },
      benchmarks: null,
    }), 179, NOW_MS).model!,
    parseOpenRouterCatalogEntry(rawModel({
      id: 'deepseek/deepseek-v4.1-flash-1214',
      name: 'DeepSeek: DeepSeek V4.1 Flash 1214',
      created: NOW_SEC - 2 * DAY,
      pricing: { prompt: '0.000000034', completion: '0.0000001' },
      benchmarks: { artificial_analysis: { intelligence_index: 41 } },
    }), 2, NOW_MS).model!,
    parseOpenRouterCatalogEntry(rawModel({
      id: 'z-ai/glm-5.3:free',
      name: 'Z.ai: GLM 5.3 (free)',
      created: NOW_SEC - 1 * DAY,
      pricing: { prompt: '0', completion: '0' },
      benchmarks: { artificial_analysis: { intelligence_index: 32 } },
    }), 133, NOW_MS).model!,
    parseOpenRouterCatalogEntry(rawModel({
      id: 'nvidia/nemotron-3-ultra:free',
      name: 'NVIDIA: Nemotron 3 Ultra (free)',
      created: NOW_SEC - 15 * DAY,
      pricing: { prompt: '0', completion: '0' },
      benchmarks: { artificial_analysis: { intelligence_index: 12 } },
    }), 11, NOW_MS).model!,
  ]

  it('picks lab flagships plus high-adoption daily drivers sorted by intelligence score', () => {
    const recommended = curateRecommendedModels(models)
    expect(recommended.map((m) => m.id)).toEqual([
      'anthropic/claude-fable-5.2',
      'openai/gpt-6.3-astra',
      'anthropic/claude-opus-5.5',
      'openai/gpt-6.2-sol',
      'deepseek/deepseek-v4.1-flash-1214',
    ])
  })

  it('curates low-noise New models excluding free variants and unscored low-adoption pro copies', () => {
    const newest = curateNewModels(models, NOW_MS)
    expect(newest.map((m) => m.id)).toEqual([
      'deepseek/deepseek-v4.1-flash-1214',
      'openai/gpt-6.3-astra',
    ])
  })

  it('curates strict Free text models sorted by intelligence then popularity', () => {
    const free = curateFreeModels(models)
    expect(free.map((m) => m.id)).toEqual([
      'z-ai/glm-5.3:free',
      'nvidia/nemotron-3-ultra:free',
    ])
  })
})

describe('ensureOpenRouterCatalogFresh', () => {
  it('loads the list again when the stored one is dated in the future', async () => {
    const fetchMock = vi.fn(async () => catalogResponse([rawModel({ id: 'maker/new' })]))
    vi.stubGlobal('fetch', fetchMock)
    await ensureOpenRouterCatalogFresh({ now: NOW_MS + 60_000 })
    await ensureOpenRouterCatalogFresh({ now: NOW_MS })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(getOpenRouterCatalogSnapshot().fetchedAt).toBe(NOW_MS)
  })

  it('fetches top-weekly without auth, caches four hours, syncs windows, and preserves refusal corrections', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      catalogResponse([
        rawModel({ id: 'openai/gpt-6.3-astra', context_length: 1_050_000 }),
        rawModel({
          id: 'google/lyria-4',
          architecture: { input_modalities: ['text'], output_modalities: ['text', 'audio'] },
          pricing: { prompt: '0', completion: '0', request: '0.1' },
          context_length: 256_000,
        }),
      ]),
    )
    vi.stubGlobal('fetch', fetchMock)

    recordModelWindow('openai/gpt-6.3-astra', 64_000)

    await ensureOpenRouterCatalogFresh({ now: NOW_MS })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(OPENROUTER_MODELS_ENDPOINT)
    expect(fetchMock.mock.calls[0]?.[1]?.headers).not.toHaveProperty('Authorization')

    const snap = getOpenRouterCatalogSnapshot(NOW_MS)
    expect(snap.status).toBe('ready')
    expect(snap.models.map((m) => m.id)).toEqual(['openai/gpt-6.3-astra'])
    expect(contextWindowFor('google/lyria-4')).toBe(128_000)
    expect(contextWindowFor('openai/gpt-6.3-astra')).toBe(64_000)

    await ensureOpenRouterCatalogFresh({ now: NOW_MS + CATALOG_REFRESH_INTERVAL_MS - 1_000 })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await ensureOpenRouterCatalogFresh({ force: true, now: NOW_MS + 10_000 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('backs off on offline failures and recovers after backoff', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('offline')
    })
    vi.stubGlobal('fetch', fetchMock)

    await ensureOpenRouterCatalogFresh({ now: NOW_MS })
    expect(getOpenRouterCatalogSnapshot(NOW_MS).status).toBe('offline')

    await ensureOpenRouterCatalogFresh({ now: NOW_MS + CATALOG_RETRY_INTERVAL_MS - 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    await ensureOpenRouterCatalogFresh({ now: NOW_MS + CATALOG_RETRY_INTERVAL_MS + 1 })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not advertise unknown, missing, or negative completion pricing as Free', () => {
    const missingCompletion = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/unknown-completion',
      pricing: { prompt: '0' },
    }), 1, NOW_MS).model!
    const negativeCompletion = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/negative-completion',
      pricing: { prompt: '0', completion: '-1' },
    }), 2, NOW_MS).model!
    const invalidCompletion = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/invalid-completion',
      pricing: { prompt: '0', completion: 'not-a-number' },
    }), 3, NOW_MS).model!
    const invalidRequestFee = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/invalid-request',
      pricing: { prompt: '0', completion: '0', request: '-0.1' },
    }), 4, NOW_MS).model!
    const garbagePrompt = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/garbage-prompt',
      pricing: { prompt: '0abc', completion: '0' },
    }), 5, NOW_MS).model!
    const commaPrice = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/comma-price',
      pricing: { prompt: '0,005', completion: '0' },
    }), 6, NOW_MS).model!
    const questionPrice = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/question-price',
      pricing: { prompt: '0', completion: '0?' },
    }), 7, NOW_MS).model!
    const imageSurcharge = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/image-surcharge',
      pricing: { prompt: '0', completion: '0', image: '0.01' },
    }), 8, NOW_MS).model!
    const reasoningSurcharge = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/reasoning-surcharge',
      pricing: { prompt: '0', completion: '0', internal_reasoning: '1' },
    }), 9, NOW_MS).model!
    const webSearchSurcharge = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/web-surcharge',
      pricing: { prompt: '0', completion: '0', web_search: '0.02' },
    }), 10, NOW_MS).model!
    const cacheReadSurcharge = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/cache-read-surcharge',
      pricing: { prompt: '0', completion: '0', input_cache_read: '0.000001' },
    }), 11, NOW_MS).model!
    const blankFee = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/blank-fee',
      pricing: { prompt: '0', completion: '0', request: ' ' },
    }), 12, NOW_MS).model!
    const underflowPositive = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/underflow-pos',
      pricing: { prompt: '1e-999', completion: '0' },
    }), 13, NOW_MS).model!
    const underflowNegative = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/underflow-neg',
      pricing: { prompt: '0', completion: '-1e-999' },
    }), 14, NOW_MS).model!
    const genuinelyFree = parseOpenRouterCatalogEntry(rawModel({
      id: 'vendor/genuinely-free',
      pricing: {
        prompt: '0',
        completion: '0',
        request: '0',
        image: '0',
        internal_reasoning: '0',
        web_search: '0',
        input_cache_read: '0',
        input_cache_write: null,
      },
    }), 15, NOW_MS).model!

    expect(missingCompletion.isFree).toBe(false)
    expect(negativeCompletion.isFree).toBe(false)
    expect(invalidCompletion.isFree).toBe(false)
    expect(invalidRequestFee.isFree).toBe(false)
    expect(garbagePrompt.isFree).toBe(false)
    expect(commaPrice.isFree).toBe(false)
    expect(questionPrice.isFree).toBe(false)
    expect(imageSurcharge.isFree).toBe(false)
    expect(reasoningSurcharge.isFree).toBe(false)
    expect(webSearchSurcharge.isFree).toBe(false)
    expect(cacheReadSurcharge.isFree).toBe(false)
    expect(blankFee.isFree).toBe(false)
    expect(underflowPositive.isFree).toBe(false)
    expect(underflowNegative.isFree).toBe(false)
    expect(genuinelyFree.isFree).toBe(true)

    expect(
      curateFreeModels([
        missingCompletion,
        negativeCompletion,
        invalidCompletion,
        invalidRequestFee,
        garbagePrompt,
        commaPrice,
        questionPrice,
        imageSurcharge,
        reasoningSurcharge,
        webSearchSurcharge,
        cacheReadSurcharge,
        blankFee,
        underflowPositive,
        underflowNegative,
        genuinelyFree,
      ]).map((m) => m.id),
    ).toEqual(['vendor/genuinely-free'])
  })

  it('ignores rejected duplicate windows, accepts later valid duplicate windows, preserves cached windows, and blocks same-ms/older public overwrites', async () => {
    syncModelWindowsFromCatalog({ 'vendor/small-model': 32_768 }, NOW_MS - 10_000)
    expect(contextWindowFor('vendor/small-model')).toBe(32_768)
    expect(budgetFor('vendor/small-model')).toBe(26_214)

    vi.stubGlobal('fetch', vi.fn(async () => catalogResponse([
      rawModel({ id: 'vendor/model', context_length: 32_768 }),
      rawModel({
        id: 'vendor/model',
        context_length: 1,
        architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
      }),
      rawModel({ id: 'vendor/later-valid', context_length: 1 }),
      rawModel({ id: 'vendor/later-valid', context_length: 65_536 }),
    ])))

    await ensureOpenRouterCatalogFresh({ force: true, now: NOW_MS })
    expect(contextWindowFor('vendor/model')).toBe(32_768)
    expect(budgetFor('vendor/model')).toBe(26_214)
    expect(contextWindowFor('vendor/later-valid')).toBe(65_536)
    expect(contextWindowFor('vendor/small-model')).toBe(32_768)
    expect(budgetFor('vendor/small-model')).toBe(26_214)

    syncModelWindowsFromCatalog({ 'vendor/model': 65_536 }, NOW_MS + 5_000)
    expect(contextWindowFor('vendor/model')).toBe(65_536)
    syncModelWindowsFromCatalog({ 'vendor/model': 16_384 }, NOW_MS + 5_000, { preserveFreshness: true })
    expect(contextWindowFor('vendor/model')).toBe(65_536)
    syncModelWindowsFromCatalog({ 'vendor/model': 16_384 }, NOW_MS + 1_000, { preserveFreshness: true })
    expect(contextWindowFor('vendor/model')).toBe(65_536)
  })

  it('does not corrupt context budgets when a rejected or malformed catalog refresh arrives', async () => {
    syncModelWindowsFromCatalog({ 'vendor/small-model': 32_768 }, NOW_MS - 10_000)
    expect(contextWindowFor('vendor/small-model')).toBe(32_768)
    expect(budgetFor('vendor/small-model')).toBe(26_214)

    const invalidSlug = parseOpenRouterCatalogEntry(rawModel({
      id: 'not-a-slug',
      context_length: 128_000,
    }), 1, NOW_MS)
    expect(invalidSlug.model).toBeNull()
    expect(invalidSlug.windowEntry).toBeNull()

    vi.stubGlobal('fetch', vi.fn(async () => catalogResponse([
      rawModel({ id: 'not-a-slug', context_length: 128_000 }),
      rawModel({
        id: 'google/lyria-4',
        architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
        context_length: 256_000,
      }),
    ])))

    await ensureOpenRouterCatalogFresh({ force: true, now: NOW_MS })
    expect(contextWindowFor('vendor/small-model')).toBe(32_768)
    expect(budgetFor('vendor/small-model')).toBe(26_214)
    expect(getOpenRouterCatalogSnapshot(NOW_MS).lastRefreshFailed).toBe(true)
  })

  it('surfaces failed refresh when cached models exist and times out hung fetches', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => catalogResponse([
      rawModel({ id: 'openai/gpt-6.3-astra', context_length: 1_050_000 }),
    ])))
    await ensureOpenRouterCatalogFresh({ now: NOW_MS })
    expect(getOpenRouterCatalogSnapshot(NOW_MS).lastRefreshFailed).toBe(false)

    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503 } as unknown as Response)))
    await ensureOpenRouterCatalogFresh({ force: true, now: NOW_MS + 1_000 })
    const afterFailure = getOpenRouterCatalogSnapshot(NOW_MS + 1_000)
    expect(afterFailure.models.map((m) => m.id)).toEqual(['openai/gpt-6.3-astra'])
    expect(afterFailure.lastRefreshFailed).toBe(true)

    vi.useFakeTimers()
    try {
      vi.stubGlobal('fetch', vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })))
      const pending = ensureOpenRouterCatalogFresh({ force: true, now: NOW_MS + 2_000 })
      expect(getOpenRouterCatalogSnapshot(NOW_MS + 2_000).status).toBe('loading')
      await vi.advanceTimersByTimeAsync(CATALOG_FETCH_TIMEOUT_MS + 50)
      await pending
      const afterTimeout = getOpenRouterCatalogSnapshot(NOW_MS + 2_000)
      expect(afterTimeout.status).toBe('ready')
      expect(afterTimeout.lastRefreshFailed).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles restricted localStorage SecurityError without crashing snapshot reads', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Access denied', 'SecurityError')
      },
    })
    try {
      resetOpenRouterCatalogForTests()
      expect(() => getOpenRouterCatalogSnapshot(NOW_MS)).not.toThrow()
      expect(getOpenRouterCatalogSnapshot(NOW_MS).models).toEqual([])
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor)
      }
    }
  })
})

describe('search and display helpers', () => {
  it('matches by clean vendor display name, model name, slug, and free/new keywords', () => {
    const models = [
      parseOpenRouterCatalogEntry(rawModel({
        id: 'anthropic/claude-fable-5.2',
        name: 'Anthropic: Claude Fable 5.2',
      }), 1, NOW_MS).model!,
      parseOpenRouterCatalogEntry(rawModel({
        id: 'z-ai/glm-5.3:free',
        name: 'Z.ai: GLM 5.3 (free)',
        pricing: { prompt: '0', completion: '0' },
      }), 2, NOW_MS).model!,
    ]

    expect(searchOpenRouterModels(models, 'anthropic').map((m) => m.id)).toEqual([
      'anthropic/claude-fable-5.2',
    ])
    expect(searchOpenRouterModels(models, 'free').map((m) => m.id)).toEqual([
      'z-ai/glm-5.3:free',
    ])
    expect(vendorDisplayName('x-ai')).toBe('xAI')
    expect(vendorDisplayName('openai')).toBe('OpenAI')
    expect(formatModelPricing(0.2, 0.8, false)).toBe('$0.20 / $0.80 per 1M')
    expect(formatModelPricing(8, 24, false)).toBe('$8 / $24 per 1M')
    expect(formatModelPricing(0.034, 0.1, false)).toBe('$0.03 / $0.10 per 1M')
    expect(formatModelPricing(0, 0, true)).toBeNull()
  })
})
