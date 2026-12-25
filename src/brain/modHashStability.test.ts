import { describe, expect, it } from 'vitest'
import type { Card, Output, SavedBoard } from '../graph/types'
import { createSeedMod } from '../mods/seeds'
import { groupDigestCacheKey, groupDigestCompatibleCacheKeys, isDigestCurrent } from './groupDigestFreshness'

const groupCard: Card = {
  id: 'group-1',
  kind: 'group',
  blocks: [{ id: 'g1', text: '' }],
  position: { x: 0, y: 0 },
}

const memberSeed = createSeedMod('slider', {
  title: 'Idea pressure',
  createId: (_, ordinal) => `member-${ordinal}`,
})
const member: Card = {
  id: 'mod-2',
  kind: 'mod',
  blocks: [{ id: 'b2', text: '' }],
  position: { x: 0, y: 0 },
  groupId: 'group-1',
  modV2: {
    ...memberSeed,
    state: {
      ...memberSeed.state,
      items: [{ id: 'novelty', label: 'Novelty', v: 50, frame: '' }],
    },
  },
}

const board: SavedBoard = {
  version: 1,
  cards: [groupCard, member],
  connections: [],
  outputs: [],
  runs: [],
  updatedAt: '',
}

describe('mod hashing after intent removal', () => {
  it('pins the provider-aware v3 key for a Mod v2 member', () => {
    expect(groupDigestCacheKey(board, groupCard, [member], 'test-model')).toBe('digest:tdtnml')
  })

  it('still accepts both older pins for the same unchanged Slider member', () => {
    const keys = [...groupDigestCompatibleCacheKeys(board, groupCard, [member], 'test-model')]
    expect(keys[0]).toBe('digest:tdtnml')
    expect(keys).toContain('digest:1wr0fcg')
    expect(keys).toContain('digest:h091hz')
    const stored: Output = {
      id: 'group-1-output',
      resultCardId: 'group-1',
      chosenVersionId: 'group-1-digest',
      versions: [{
        id: 'group-1-digest',
        number: 1,
        text: 'Novelty sits at the midpoint.',
        digestKey: 'digest:h091hz',
        fromRunId: 'group-1-run',
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
    }
    expect(isDigestCurrent(stored, groupDigestCompatibleCacheKeys(board, groupCard, [member], 'test-model'), [])).toBe(true)
    const storedSecond: Output = {
      ...stored,
      versions: [{ ...stored.versions[0]!, digestKey: 'digest:1wr0fcg' }],
    }
    expect(isDigestCurrent(storedSecond, groupDigestCompatibleCacheKeys(board, groupCard, [member], 'test-model'), [])).toBe(true)
    expect(isDigestCurrent(stored, groupDigestCacheKey(board, groupCard, [member], 'test-model'))).toBe(false)
  })
})
