import { describe, expect, it } from 'vitest'
import type { Card } from '../graph/types'
import { conversationProviders, withConversationProviders } from './conversationProviderIdentity'

const result: Card = { id: 'result', kind: 'result', blocks: [], position: { x: 0, y: 0 } }

describe('Conversation provider provenance', () => {
  it('survives ID remapping because identity uses the version number and recorded participant order', () => {
    const written = withConversationProviders(result, 2, ['openrouter', 'codex'])
    const imported = { ...JSON.parse(JSON.stringify(written)), id: 'imported-result' }
    expect(conversationProviders(imported, 2)).toEqual(['openrouter', 'codex'])
    expect(conversationProviders(imported, 1)).toBeUndefined()
  })

  it('preserves future-version metadata and refuses to guess an unknown provider on continuation', () => {
    const future = { ...result, meta: { conversationProviders: { 1: ['future-cli'], 2: ['codex'] }, untouched: true } }
    const written = withConversationProviders(future, 3, ['claude-code'])
    expect(written.meta?.untouched).toBe(true)
    expect(conversationProviders(written, 1)).toBeNull()
    expect(conversationProviders(written, 2)).toEqual(['codex'])
    expect(conversationProviders(written, 3)).toEqual(['claude-code'])
  })
})
