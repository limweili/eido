import { describe, expect, it } from 'vitest'
import type { BoardAiSettings } from '../graph/types'
import { resolveCardAiSettings } from './cardAiSettings'

const settings: BoardAiSettings = {
  provider: 'openrouter', model: 'vendor/model', models: ['vendor/model'], reasoningEffort: 'low',
}

describe('Card native AI selections', () => {
  it('uses an explicit effort on either kind of Card without changing the Idea', () => {
    const card = { model: 'default', meta: { aiProvider: 'codex', cliReasoningEffort: 'high' } }
    expect(resolveCardAiSettings(card, settings).reasoningEffort).toBe('high')
    expect(resolveCardAiSettings(undefined, settings).reasoningEffort).toBe('low')
    expect(resolveCardAiSettings({ ...card, meta: { ...card.meta, aiProvider: 'openrouter' } }, settings).reasoningEffort).toBe('high')
    expect(settings.reasoningEffort).toBe('low')
  })

  it('never uses legacy folder metadata as AI settings', () => {
    const meta = { aiProvider: 'codex', cliWorkspaceId: 'ae333060-7526-457b-91ec-35bccd6267c6' }
    expect(resolveCardAiSettings({ meta }, settings))
      .toEqual(resolveCardAiSettings({ meta: { aiProvider: 'codex' } }, settings))
  })
})
