import { describe, expect, it } from 'vitest'
import {
  groupStillNotCompacted,
  groupNotCompacted,
  cardChangedMeanwhile,
  chainConfirmAllLabel,
  chainConfirmHint,
  chainConfirmRunLabel,
  chainResearchSummaryLabel,
  chainRunAllLabel,
  chainRunPrimaryLabel,
  chainSourceChangedLabel,
  chainStepWillRunStatus,
  chatHistoryLabel,
  contextFit,
  contextGoToCardLabel,
  contextStrengthLabel,
  contextStrengthTooltip,
  words,
} from './words'

const FORBIDDEN_SAAS_WORDS = [
  'configure',
  'manage',
  'enable',
  'workspace',
  'preferences',
  'optimize',
  'leverage',
  'seamless',
] as const

describe('user-visible copy', () => {
  it('keeps running words ready for the shared pulse instead of spelling an ellipsis', () => {
    expect(words.runningState).toBe('Running')
    expect(words.transcriptStreaming).toBe('Writing')
  })

  it('keeps system-owned chips to one word', () => {
    expect([words.builtIn, words.versionSnapshotChip]).toEqual(['Built-in', 'Snapshot'])
  })

  it('keeps chain confirmation and run-button copy aligned with extra-step semantics', () => {
    expect(chainConfirmHint(1)).toBe('Ask before running more than 1 extra card.')
    expect(chainConfirmHint(2)).toBe('Ask before running more than 2 extra cards.')
    expect(chainConfirmHint(0)).toBe('Ask before running more than 0 extra cards.')
    expect(chainRunPrimaryLabel(1, 0)).toBe('Run')
    expect(chainRunPrimaryLabel(1, 2)).toBe('Run 1')
    expect(chainRunPrimaryLabel(3, 1)).toBe('Run 3')
    expect(chainConfirmRunLabel(1, 0)).toBe('Confirm')
    expect(chainConfirmRunLabel(1, 2)).toBe('Confirm 1')
    expect(chainConfirmRunLabel(3, 1)).toBe('Confirm 3')
    expect(chainRunAllLabel(4)).toBe('Run all 4')
    expect(chainConfirmAllLabel(4)).toBe('Confirm all 4')
    expect(chainStepWillRunStatus(1, 3)).toBe('Step 1 of 3, will run')
    expect(words.chainStepKeptStatus).toBe('Already up to date, kept')
    expect(chainSourceChangedLabel('Pricing notes')).toBe('Pricing notes changed')
    expect(chainResearchSummaryLabel(6, '$1.50')).toBe('6 paid · $1.50')
  })

  it('names connections, Group sharing and compaction with the approved vocabulary', () => {
    expect(words.strong).toBe('Strong')
    expect(words.weak).toBe('Light')
    expect(words.groupFull).toBe('Full')
    expect(words.groupCompress).toBe('Compact')
    expect(words.groupShares).toBe('Compaction')
    expect(words.groupCompactionAuto).toBe('Auto')
    expect(words.groupCompactionAlways).toBe('Always')
    expect(words.peekStatusCompacted).toBe('Compacted')
    expect(words.peekStatusOmitted).toBe('Omitted')
    expect(words.settingsCompactionTitle).toBe('Compaction')
    expect(words.compactionNever).toBe('Off')
    expect(words.compactionWhenNeeded).toBe('Auto')
    expect(words.compactionEager).toBe('Early')
  })

  it('keeps the Group, Settings and budget sentences literal', () => {
    expect(words.groupAutoCue).toBe('Compacts automatically when used. Run now to preview.')
    expect(words.groupNoMembers).toBe('No cards in this group.')
    expect(words.compactionNeverHint).toBe('Keep full text; omit overflow if needed')
    expect(words.compactionWhenNeededHint).toBe('Compact lighter context when needed')
    expect(words.compactionEagerHint).toBe('Compact lighter context to keep more room')
    expect(words.compactionCompactedMarker).toBe('Some context was compacted to fit.')
    expect(words.compactionDroppedMarker).toBe('Some context was omitted to fit.')
    expect(words.compactionMarkerBoth).toBe('Some context was compacted or omitted to fit.')
    expect(words.compactionPendingMarker).toBe('Some context will be compacted when this runs.')
    expect(words.peekStatusPending).toBe('Pending')
  })

  it('counts chat history in singular and plural', () => {
    expect(chatHistoryLabel('This chat', 1)).toBe('This chat (1 message)')
    expect(chatHistoryLabel('This chat', 2)).toBe('This chat (2 messages)')
    expect(chatHistoryLabel('This chat', 0)).toBe('This chat (0 messages)')
  })

  it('formats every contextFit combination', () => {
    expect(contextFit(0, 0)).toBe('')
    expect(contextFit(2, 0)).toBe('2 compacted to fit')
    expect(contextFit(0, 1)).toBe('1 omitted to fit')
    expect(contextFit(2, 1)).toBe('2 compacted, 1 omitted to fit')
    expect(contextFit(0, 0, 2)).toBe('2 to compact to fit')
    expect(contextFit(1, 1, 2)).toBe('1 compacted, 2 to compact, 1 omitted to fit')
  })

  it('labels the Context strength stem and card navigation', () => {
    expect(contextStrengthTooltip('strong')).toBe('Strong')
    expect(contextStrengthTooltip('weak')).toBe('Light')
    expect(contextStrengthLabel('Launch facts')).toBe('Strong connection for Launch facts')
    expect(contextGoToCardLabel('Launch facts')).toBe('Go to card: Launch facts')
  })

  it('keeps SaaS vocabulary out of the user-visible words boundary', () => {
    const visibleCopy = Object.values(words).join('\n').toLowerCase()

    for (const word of FORBIDDEN_SAAS_WORDS) {
      const stem = word.replace(/e$/, '')
      expect(visibleCopy, `forbidden user-visible word: ${word}`)
        .not.toMatch(new RegExp(`\\b(?:${word}(?:s|d|ing)?|${stem}ing)\\b`, 'i'))
    }
  })

  it('keeps the em dash out of every user-visible string', () => {
    for (const [key, value] of Object.entries(words)) {
      if (typeof value !== 'string') continue
      expect(value, `em dash in words.${key}`).not.toContain('\u2014')
    }
  })

  it('does not retain prose removed from the Context surfaces', () => {
    for (const obsoleteKey of [
      'versionContextNote',
      'ctxConversationNote',
      'peekIntro',
      'chainPreviewGateIntro',
      'chainPreviewPeekIntro',
      'chainFreshOne',
      'chainFreshMany',
      'chainAllFresh',
      'chainAllFreshHint',
      'chainThisCard',
      'chainTagNew',
      'chainTagUpstreamChip',
      'chainTagReused',
      'chainTagNeverRan',
      'chainRunEverything',
      'chainResearchRerunNotice',
      'peekHop',
      'groupDetailsNote',
      'groupDigest',
      'groupDigestEmpty',
      'groupMembers',
      'removeFromGroup',
      'seeExactText',
      'groupSharesEverything',
      'groupSharesSummary',
      'modConnectionHint',
      'peekGroupDigestChip',
      'peekAllFull',
      'peekShortenEarly',
      'peekPriorityHint',
      'peekBuildOn',
      'peekInfluences',
      'peekIndirect',
      'peekIndirectHint',
      'peekAvoidHint',
      'peekStatusCompactedDetail',
      'peekStatusWillCompactDetail',
      'peekStatusDroppedDetail',
      'trimsFirst',
      'chainTrimmedToFit',
      'chainTrimmedToFitTooltip',
      'compactionCompactedTag',
      'compactionDroppedTag',
    ]) {
      expect(words).not.toHaveProperty(obsoleteKey)
    }
  })
})

describe('names in messages', () => {
  it.each([['a Card', cardChangedMeanwhile], ['a Group', (name: string) => groupNotCompacted(name)], ['a Group without a summary', groupStillNotCompacted]])('shortens a long name of %s', (_what, message) => {
    expect(message('n'.repeat(60))).toContain(`"${'n'.repeat(60)}"`)
    expect(message('n'.repeat(5000))).toContain(`"${'n'.repeat(59)}…"`)
    for (const letter of ['😀', '🇦🇺', '👍🏽', '👨‍👩‍👧‍👦', 'e\u0301']) {
      expect(message(letter.repeat(60))).toContain(`"${letter.repeat(60)}"`)
      expect(message(letter.repeat(5000))).toContain(`"${letter.repeat(59)}…"`)
    }
  })
})
