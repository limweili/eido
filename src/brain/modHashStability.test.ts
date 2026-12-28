import { describe, expect, it } from 'vitest'
import type { Card, SavedBoard } from '../graph/types'
import { createSeedMod } from '../mods/seeds'
import { groupDigestCacheKey, groupDigestCompatibleCacheKeys, groupDigestFreshness } from './groupDigestFreshness'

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

describe('Group summary keys and Mods', () => {
  it('accepts no summary that was written with a Mod inside it', () => {
    const keys = [...groupDigestCompatibleCacheKeys(board, groupCard, [member], 'test-model')]
    expect(keys).toEqual([groupDigestCacheKey(board, groupCard, [member], 'test-model')])
    for (const older of ['digest:tdtnml', 'digest:1wr0fcg', 'digest:h091hz']) expect(keys).not.toContain(older)
  })

  it('needs no summary for a Group that holds only Mods', () => {
    expect(groupDigestFreshness(board, groupCard, 'test-model')).toBe('empty')
  })
})
