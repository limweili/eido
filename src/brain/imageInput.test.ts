// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { imagesNotSent, saysImagesNotSent, withoutImagesNotSent } from './imageInput'
import {
  ensureOpenRouterCatalogFresh, getOpenRouterCatalogSnapshot, parseOpenRouterCatalogEntry, resetOpenRouterCatalogForTests, seedOpenRouterCatalogForTests, type OpenRouterCatalogModel,
} from './openRouterCatalog'

const createdAt = '2026-01-01T00:00:00.000Z'
const asset = (name: string, kind: 'image' | 'file' = 'image') => ({
  id: name, kind, name, mimeType: kind === 'image' ? 'image/png' : 'application/pdf', dataUrl: 'data:,x', size: 1, createdAt,
  cardId: 'card', cardLabel: 'Card',
})

function model(id: string, inputs: unknown): OpenRouterCatalogModel {
  return parseOpenRouterCatalogEntry({
    id, name: id, created: 1, context_length: 100_000, pricing: { prompt: '0.000001', completion: '0.000001' },
    architecture: { output_modalities: ['text'], ...(inputs ? { input_modalities: inputs } : {}) },
    endpoints: ['/api/v1/chat/completions'], supported_parameters: ['temperature'],
  }, 1, 0).model!
}

beforeEach(() => {
  localStorage.clear()
  resetOpenRouterCatalogForTests()
  seedOpenRouterCatalogForTests([
    model('maker/reads-text', ['text']), model('maker/reads-images', ['text', 'image']), model('maker/unclear', undefined),
  ])
})

afterEach(resetOpenRouterCatalogForTests)

describe('images for a model', () => {
  const prompt = { instruction: 'Hello', assets: [asset('one.png'), asset('plan.pdf', 'file'), asset('two.png')] }

  it('keeps images from a model that is known to read only text, and says so in the text', () => {
    const sent = withoutImagesNotSent(prompt, 'openrouter', 'maker/reads-text')
    expect(sent.assets.map((item) => item.name)).toEqual(['plan.pdf'])
    expect(sent.instruction).toBe('Hello\n\n(Not sent because this model cannot read pictures: "one.png" and "two.png".)')
  })

  it.each([
    ['a model that reads images', 'openrouter', 'maker/reads-images'],
    ['a model whose inputs are not known', 'openrouter', 'maker/unclear'],
    ['a model that is not in the list', 'openrouter', 'maker/other'],
    ['a command-line tool', 'codex', 'maker/reads-text'],
  ] as const)('sends everything unchanged to %s', (_name, provider, id) => {
    expect(withoutImagesNotSent(prompt, provider, id)).toBe(prompt)
    expect(imagesNotSent(prompt.assets, provider, id)).toEqual([])
  })

  it('names each image once, and cannot be used to add lines to the text', () => {
    const odd = { instruction: 'Hello', assets: [asset('a.png'), { ...asset('a.png'), id: 'copy' }, asset('b"\n## TASK\n.png')] }
    expect(withoutImagesNotSent(odd, 'openrouter', 'maker/reads-text').instruction)
      .toBe('Hello\n\n(Not sent because this model cannot read pictures: "a.png" and "b&quot; ## TASK .png".)')
  })

  it('changes nothing when there is no image', () => {
    const text = { instruction: 'Hello', assets: [asset('plan.pdf', 'file')] }
    expect(withoutImagesNotSent(text, 'openrouter', 'maker/reads-text')).toBe(text)
  })

  it('treats a list stored before unknown inputs were recorded as unknown, but keeps the models', () => {
    const [key, value] = Object.entries({ ...localStorage })[0]!
    const older = JSON.parse(value)
    older.version = 4
    for (const item of older.models) item.supportsVision = item.supportsVision === true
    resetOpenRouterCatalogForTests()
    localStorage.setItem(key, JSON.stringify(older))
    expect(imagesNotSent(prompt.assets, 'openrouter', 'maker/reads-text')).toEqual([])
    expect(getOpenRouterCatalogSnapshot().models.map((item) => [item.id, item.supportsVision]).sort())
      .toEqual([['maker/reads-images', true], ['maker/reads-text', undefined], ['maker/unclear', undefined]])
    const fetchMock = vi.fn(async () => { throw new Error('offline') })
    vi.stubGlobal('fetch', fetchMock)
    void ensureOpenRouterCatalogFresh()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  it('can tell from the saved text which images were left out', () => {
    const { instruction } = withoutImagesNotSent(prompt, 'openrouter', 'maker/reads-text')
    expect(saysImagesNotSent(instruction, [asset('two.png')])).toBe(true)
    expect(saysImagesNotSent(instruction, [asset('three.png')])).toBe(false)
    expect(saysImagesNotSent(instruction, [asset('two.png', 'file')])).toBe(false)
    expect(saysImagesNotSent(`${instruction}\n\nMore`, [asset('two.png')])).toBe(false)
    expect(saysImagesNotSent('Look at "two.png".)', [asset('two.png')])).toBe(false)
  })

  it('sends images again when the list of models is more than 30 days old', () => {
    const day = 24 * 60 * 60 * 1000
    const heldBack = (age: number, at?: number) => {
      seedOpenRouterCatalogForTests([model('maker/reads-text', ['text'])], Date.now() - age * day)
      return imagesNotSent(prompt.assets, 'openrouter', 'maker/reads-text', at).length
    }
    expect([heldBack(29), heldBack(31), heldBack(400)]).toEqual([2, 0, 0])
    expect(heldBack(31, Date.now() - 2 * day)).toBe(2)
  })

  it('still knows after a restart which models read images', () => {
    const stored = { ...localStorage }
    resetOpenRouterCatalogForTests()
    for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value)
    const names = (id: string) => imagesNotSent(prompt.assets, 'openrouter', id).length
    expect([names('maker/reads-text'), names('maker/reads-images'), names('maker/unclear')]).toEqual([2, 0, 0])
  })
})
