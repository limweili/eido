import { expect, it } from 'vitest'
import { formatResearchTotalUsd, RESEARCH_DEPTHS, researchDepthPrice } from '../brain/researchDepth'
import { researchJobOf } from '../brain/researchJobMeta'

it.each(RESEARCH_DEPTHS)('adds paid research at depth %s to a total at the price shown for one', (depth) => {
  expect(formatResearchTotalUsd([depth])).toBe(researchDepthPrice(depth))
})

it('never treats a broken record as a paid job that can be resumed', () => {
  const submittedAt = '2026-08-18T00:00:00.000Z'
  const broken = [{ id: '', submittedAt }, { id: '  ', submittedAt }, { id: 7, submittedAt }, { id: 'job-1' }, 'job-1']

  expect(broken.map((researchJob) => researchJobOf({ meta: { researchJob } }))).toEqual(broken.map(() => null))
  expect(researchJobOf({ meta: { researchJob: { id: 'job-1', submittedAt } } })).toEqual({ id: 'job-1', submittedAt })
})
