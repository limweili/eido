// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliPreviewText, textPieces, textPlace } from './CliPreviewText'

afterEach(cleanup)

describe('text in the side preview', () => {
  it.each([
    ['no text', ''],
    ['short text', 'one\n\n  two\r\nthree'],
    ['many lines', 'const answer = 42\n'.repeat(2_000)],
    ['one long line of words', 'word '.repeat(4_000)],
    ['one long line without spaces', 'אa'.repeat(10_000)],
    ['only line ends', '\n'.repeat(9_001)],
    ['pairs that must stay whole', 'x' + '😀'.repeat(9_000)],
    ['a broken pair', 'a\ud83d'.repeat(5_000)],
    ['mixed lines', 'שלום abc, 123.\r\n\n'.repeat(900)],
  ])('keeps %s unchanged in pieces of limited size', (_, text) => {
    const pieces = textPieces(text)
    expect(pieces.join('')).toBe(text)
    expect(pieces.every(piece => piece.length > 0 && piece.split('\n').every(line => /^[ -~\r]*$/.test(line) || Array.from(line).length <= 2_000))).toBe(true)
    expect(render(<CliPreviewText text={text} code />).container.querySelector('pre')?.textContent).toBe(text)
  })

  const sizes = (text: string) => textPieces(text).map(piece => piece.length)

  it('ends a piece at a line end, then at a space, then between whole characters', () => {
    expect(sizes('a'.repeat(1_500) + '\n' + '语'.repeat(1_000))).toEqual([1_501, 1_000])
    expect(sizes('a'.repeat(1_500) + ' ' + '语'.repeat(2_500))).toEqual([1_501, 2_000, 500])
    expect(textPieces('😀'.repeat(2_001))).toEqual(['😀'.repeat(2_000), '😀'])
    expect(textPieces('hello big 世界')).toEqual(['hello big 世界'])
  })

  it('never leaves a line end alone after a full piece', () => {
    expect(sizes('语'.repeat(2_000) + '\n')).toEqual([2_001])
    expect(sizes('语'.repeat(1_999) + '\r\n')).toEqual([2_001])
    expect(sizes('语'.repeat(2_000) + '\r\nb')).toEqual([2_002, 1])
    expect(sizes('字词 '.repeat(666) + '字 \nb')).toEqual([2_001, 1])
  })

  it('never cuts a line of plain text', () => {
    expect(sizes('{"total":1},'.repeat(1_000))).toEqual([12_000])
    expect(sizes('a\n' + 'She said "yes", then '.repeat(500) + '\nb')).toEqual([2, 10_501, 1])
    expect(sizes('\t{"total":1},'.padEnd(5_000, '0') + '\r\n')).toEqual([5_002])
  })

  it('cuts a plain line that holds many tabs or old line ends, which are slow to draw', () => {
    expect(Math.max(...sizes('a\t'.repeat(5_000)))).toBeLessThanOrEqual(2_000)
    expect(Math.max(...sizes('ab\r'.repeat(5_000)))).toBeLessThanOrEqual(2_000)
    expect(sizes('a\tb\r\n'.repeat(400) + 'x'.repeat(3_000))).toEqual([2_000, 3_000])
    expect(sizes('a\tb'.repeat(900))).toEqual([2_700])
  })

  it('is at the end only after scrolling there, not when everything fits', () => {
    const body = render(<div><CliPreviewText text={'语'.repeat(6_000)} code /></div>).container.firstElementChild as HTMLElement
    vi.spyOn(body, 'clientHeight', 'get').mockReturnValue(500)
    const height = vi.spyOn(body, 'scrollHeight', 'get').mockReturnValue(500)
    expect(textPlace(body)?.end).toBe(false)
    height.mockReturnValue(900)
    body.scrollTop = 398
    expect(textPlace(body)?.end).toBe(true)
    body.scrollTop = 397
    expect(textPlace(body)?.end).toBe(false)
  })

  it('leaves pieces of long text undrawn until they are near the reader', () => {
    const long = (text: string) => render(<CliPreviewText text={text} code={false} />).container.querySelector('pre')!.className.includes('--long')
    expect(long('a'.repeat(200_000))).toBe(false)
    expect(long('a'.repeat(200_001))).toBe(true)
    expect(long('é'.repeat(5_000))).toBe(false)
    expect(long('é'.repeat(5_001))).toBe(true)
  })
})
