import { describe, expect, it } from 'vitest'
import type { FollowUpInput } from '../graph/types'
import { isValidFollowUpInputs } from '../persistence/profileLogicalProjection'
import { noteLinkPreviews, type LinkPreview } from '../shared/linkPreview'

const input = (change: Partial<FollowUpInput> = {}): FollowUpInput => ({
  sourceId: 'note',
  title: 'Note',
  text: 'Sent with this question.',
  fingerprint: 'sent',
  assets: [],
  ...change,
})

const picture = (length: number) => {
  const header = 'data:image/png;base64,'
  return {
    kind: 'image' as const,
    name: 'picture.png',
    mimeType: 'image/png',
    dataUrl: header + 'A'.repeat(length - header.length),
  }
}

const file = (mimeType: string) => ({
  kind: 'file' as const,
  name: 'plan',
  mimeType,
  dataUrl: `data:${mimeType};base64,AAAA`,
})

describe('Boards saved at the size an earlier version allowed still open', () => {
  it.each([
    ['50 connected Cards', Array.from({ length: 50 }, (_, at) => input({ sourceId: `note-${at}` }))],
    ['120,000 characters from one Card', [input({ text: 'x'.repeat(120_000) })]],
    ['a 1,000 character title', [input({ title: 'x'.repeat(1_000) })]],
    ['a Card ID of 512 characters', [input({ sourceId: 'x'.repeat(512) })]],
    ['20 files from one Card', [input({ assets: Array.from({ length: 20 }, () => picture(26)) })]],
    ['a file name of 1,000 characters', [input({ assets: [{ ...picture(26), name: 'x'.repeat(1_000) }] })]],
    ['a file type of 255 characters', [input({ assets: [file('application/' + 'x'.repeat(243))] })]],
    ['20 MB of files', [input({ assets: [picture(20 * 1024 * 1024 - 2)] })]],
  ])('accepts a sent question with %s', (_name, inputs) => {
    expect(isValidFollowUpInputs(inputs)).toBe(true)
  })

  it('shows all 33 website previews of a Note from a version that allowed more', () => {
    const [first, ...rest] = Array.from({ length: 33 }, (_, at): LinkPreview => ({
      url: `https://example.test/${at}`, status: 'ready', title: `Page ${at}`,
    }))

    expect(noteLinkPreviews({ linkPreview: first, meta: { linkPreviewExtras: rest } })).toHaveLength(33)
  })
})
