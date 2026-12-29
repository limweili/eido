// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliPreviewText, drawSelectedText, isSlowToDraw, placeAfterScroll, showTextPlace, textPieces, textPlace } from './CliPreviewText'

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
    const body = render(<div><CliPreviewText text={'ब'.repeat(21_000)} code /></div>).container.firstElementChild as HTMLElement
    vi.spyOn(body, 'clientHeight', 'get').mockReturnValue(500)
    const height = vi.spyOn(body, 'scrollHeight', 'get').mockReturnValue(500)
    expect(textPlace(body)?.end).toBe(false)
    height.mockReturnValue(900)
    body.scrollTop = 398
    expect(textPlace(body)?.end).toBe(true)
    body.scrollTop = 397
    expect(textPlace(body)?.end).toBe(false)
  })

  it('goes back to the line that was read when text above it changes size during a small scroll, and follows a long one', () => {
    let height = 100
    const body = render(<div><CliPreviewText text={'ब'.repeat(200_000)} code /></div>).container.firstElementChild as HTMLElement
    const pieces = [...body.querySelectorAll('pre > span')]
    vi.spyOn(body, 'clientHeight', 'get').mockReturnValue(500)
    vi.spyOn(body, 'scrollHeight', 'get').mockImplementation(() => pieces.length * height)
    pieces.forEach((piece, index) => vi.spyOn(piece, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, index * height - body.scrollTop, 0, height)))
    const after = (moved: number, end = false) => {
      height = 100
      body.scrollTop = end ? 9_500 : 5_050
      const place = textPlace(body)
      expect(place).toMatchObject({ piece: end ? 95 : 50, end })
      height = 80
      body.scrollTop = Math.min(body.scrollTop, 7_500) + moved
      const next = placeAfterScroll(body, place)
      expect(next).toEqual(textPlace(body))
      return body.scrollTop
    }
    expect(after(-30)).toBe(50 * 80 + 50 - 30)
    expect(after(30)).toBe(50 * 80 + 50 + 30)
    expect(after(-251)).toBe(5_050 - 251)
    expect(after(2_450)).toBe(7_500)
    expect(after(-30, true)).toBe(8_000 - 30)
    body.scrollTop = 1_000
    expect(placeAfterScroll(body, undefined)).toEqual(textPlace(body))
    expect(placeAfterScroll(body, { ...textPlace(body)!, top: 990, piece: 3 })).toEqual(textPlace(body))
    expect(body.scrollTop).toBe(1_000)
  })

  it('draws the piece that it goes back to', () => {
    const body = render(<div><CliPreviewText text={'ब'.repeat(21_000)} code /></div>).container.firstElementChild as HTMLElement
    showTextPlace(body, { ...textPlace(body)!, piece: 4 })
    expect([...body.querySelectorAll<HTMLElement>('pre > span')].findIndex(piece => piece.style.contentVisibility === 'visible')).toBe(4)
  })

  it('draws the pieces at both ends of a selection, and lets them go afterwards', () => {
    const body = render(<div><CliPreviewText text={'ब'.repeat(21_000)} code /></div>).container.firstElementChild as HTMLElement
    const pieces = [...body.querySelectorAll<HTMLElement>('pre > span')]
    const drawn = () => pieces.flatMap((piece, index) => piece.style.contentVisibility === 'visible' ? [index] : [])
    getSelection()!.setBaseAndExtent(pieces[6].firstChild!, 5, pieces[2].firstChild!, 5)
    drawSelectedText(body)
    expect(drawn()).toEqual([2, 6])
    getSelection()!.collapse(pieces[4].firstChild, 5)
    drawSelectedText(body)
    expect(drawn()).toEqual([4])
    getSelection()!.removeAllRanges()
    drawSelectedText(body)
    expect(drawn()).toEqual([])
  })

  it.each([
    ['code with accents', '  const café = 1 // é\n'.repeat(45_000)],
    ['a book in Chinese', '这是一个段落。\n'.repeat(28_000)],
    ['a readme with emoji', '## 🚀 Getting started ✅ now\n'.repeat(4_000)],
    ['a book in Hindi', 'यह एक साधारण हिन्दी वाक्य है\n'.repeat(8_000)],
    ['a book in Hebrew on one line', 'זהו משפט רגיל בעברית עם word '.repeat(8_000)],
    ['a book in Vietnamese', 'Chúng ta cần nói lại về kích thước. '.repeat(15_000)],
    ['a chat with emoji', 'Done 🎉👍 '.repeat(20_000)],
    ['a book in Japanese', 'これはサイドプレビューをテストするための日本語の段落です。\n'.repeat(6_600)],
    ['a book in Korean', '가나다라마바사아자차카타파하 '.repeat(14_000)],
    ['accented letters', 'aế'.repeat(80_000)],
    ['plain text', 'a'.repeat(1_000_000)],
  ])('draws all of %s', (_, text) => {
    expect(isSlowToDraw(text)).toBe(false)
    expect(render(<CliPreviewText text={text} code />).container.querySelector('.cli-preview__text--long')).toBeNull()
  })

  it.each(Object.entries({
    'accented Latin': 'éßłĳŭ', Vietnamese: 'ếộữằỹ', 'letters with separate accents': 'e\u0301\u0300\u0323\u0302', joiners: 'क\u200dक\u200cक', 'quotes and dashes': '“”‘’—', 'marks for measures': '‰′″※‹',
    Greek: 'λόγος', 'old Greek': 'ἀἐἰὀὐ', Cyrillic: 'слово', Armenian: 'բառեր', Hebrew: 'מילים', Arabic: 'كلمات', Urdu: 'ٹڈڑےں', 'Arabic for African languages': 'ݐݑݒݓݔ',
    'Arabic letter forms': 'ﭐﭑﭒﭓﭔ', 'more Arabic letter forms': 'ﺀﺁﺂﺃﺄ', Hindi: 'शब्दों', Bengali: 'শব্দটি', Punjabi: 'ਸ਼ਬਦਾਂ', Gujarati: 'શબ્દો', Odia: 'ଶବ୍ଦଟି',
    Tamil: 'சொற்கள்', Telugu: 'పదాలను', Kannada: 'ಪದಗಳು', Malayalam: 'വാക്കുകൾ', Sinhala: 'වචනයක්', Thai: 'ถ้อยคำ', Lao: 'ຄຳສັບ', Tibetan: 'མིང་ཚིག', Burmese: 'စကားလုံး',
    Georgian: 'სიტყვა', Amharic: 'ቃላትን', Khmer: 'ពាក្យនេះ', Chinese: '这是一个词', Japanese: 'ことばカタ', 'wide punctuation': '，。！？：', Korean: '단어입니다',
    currencies: '€₹₩₪₺', 'arrows and math': '™→∑≤⌘', 'boxes and signs': '┌█●✓➜', emoji: '😀🚀🎉👍🤖', flags: '🇫🇷🇯🇵🇧🇷', 'emoji with a color sign': '❤\ufe0f❤\ufe0f❤\ufe0f',
  }))('draws all of a book in %s', (_, word) => {
    expect(isSlowToDraw((word + ' ').repeat(Math.ceil(101_000 / word.length)))).toBe(false)
  })

  it.each([
    ['very much special text', 'é'.repeat(200_000), 'é'],
    ['text that changes script very often', 'אa '.repeat(75_000), 'א'],
    ['Chinese and Hindi letters by turns', '语ब '.repeat(37_500), 'ब'],
    ['Chinese and Korean letters by turns', '语语한 '.repeat(37_500), '한'],
    ['Hindi and Arabic letters by turns', 'हب '.repeat(37_500), 'ب'],
    ...Object.entries({ letters: 'ब', 'rare letters': '\ua98f', 'letter pairs': '\ufb4f', accents: '\u0301', joiners: '\u200d', 'direction marks': '\u202b', 'direction isolates': '\u2067', emoji: '😀', 'joined letters': '\ufefb' })
      .map(([name, unit]) => [`complex ${name} without a space`, unit.repeat(20_000), unit]),
    ['very many different characters', Array.from({ length: 2_500 }, (_, i) => String.fromCharCode(0x4e00 + i)).join(''), 'é'],
    ['Samaritan and Mandaic, which were not measured', 'ࠀࡀ '.repeat(10_000), 'ࠀ'],
    ['Limbu and Tai Le, which were not measured', 'ᤁᥐ '.repeat(10_000), 'ᤁ'],
    ['Tifinagh, which was not measured', 'ⴰⴱ '.repeat(50_000), 'ⴰ'],
    ['letters that do not exist', '\u0a84 '.repeat(20_000), '\u0a84'],
    ['a book in Hindi with more than a few letters that were not measured', 'शब्द '.repeat(10_000) + 'ᤁ '.repeat(1_000), 'ᤁ'],
    ['very many lines and tabs', 'a\tb\n'.repeat(99_999) + '\t', '\n'],
  ])('leaves %s undrawn until it is near the reader', (_, text, more) => {
    expect(isSlowToDraw(text)).toBe(false)
    expect(isSlowToDraw(text + more)).toBe(true)
    expect(render(<CliPreviewText text={text + more} code />).container.querySelector('.cli-preview__text--long')).not.toBeNull()
  })
})
