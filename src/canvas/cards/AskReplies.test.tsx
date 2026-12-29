// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { RoomMessage } from '../../brain/askMode'
import { sentExcerpt } from '../../brain/roomReplies'
import { ReplyLine } from './AskReplies'

afterEach(cleanup)

it.each([
  ['Open the doors at **four** and run `plan.md`.', 'Open the doors at four and run plan.md.'],
  ['## Friday plan', 'Friday plan'],
  ['Saved as [plan.html](plan.html).', 'Saved as plan.html.'],
  ['Keep the file my_notes_v2 at 3 * 4 metres', 'Keep the file my_notes_v2 at 3 * 4 metres'],
])('quotes %s as it reads in the answer', (text, shown) => {
  const parent: RoomMessage = { id: 'a', role: 'speaker', text, createdAt: '2026-12-22T00:00:00.000Z' }
  render(<ReplyLine parent={parent} link={{ id: 'a' }} author="Codex" />)
  expect(screen.getByRole('button')).toHaveTextContent('Codex · ' + shown)
})

it.each([
  ['a short', 'https://a.test/b?token=c', 'https://a.test/b?token=c'],
  ['a very long', 'https://a.test/' + 'b'.repeat(3_000) + '?token=c', 'https://a.test/' + 'b'.repeat(49) + '…' + 'b'.repeat(31) + '?token=c'],
])('tells that %s address goes with the quote', (_, address, told) => {
  const parent: RoomMessage = { id: 'a', role: 'speaker', text: `See [the site](${address}) now`, createdAt: '2026-12-22T00:00:00.000Z' }
  const link = { id: 'a', range: [0, parent.text.length] } as const
  for (const dismiss of [undefined, () => {}]) {
    render(<ReplyLine parent={parent} link={link} author="Codex" dismiss={dismiss} />)
    const line = dismiss ? screen.getByRole('group') : screen.getByRole('button')
    expect(line).toHaveTextContent('Codex · See the site now')
    const sent = `See [the site](${told}) now`
    expect(screen.getByTitle(sent)).toHaveTextContent('Codex · See the site now')
    expect(line).toHaveAccessibleDescription(sent)
    cleanup()
  }
})

it('keeps an address in the middle of a long text without spaces', () => {
  const text = '字'.repeat(96) + '[网站](https://a.test/b?token=c)' + '👍'.repeat(130)
  const parent: RoomMessage = { id: 'a', role: 'speaker', text, createdAt: '2026-12-22T00:00:00.000Z' }
  expect(sentExcerpt(parent, { id: 'a', range: [0, text.length] })).toBe(text)
})

it('names an AI in the sent text by its present name', () => {
  const parent: RoomMessage = { id: 'a', role: 'speaker', text: 'Ask @News about [it](https://a.test)', createdAt: '2026-12-22T00:00:00.000Z' }
  const show = (text: string) => text.replace('@News', '@Editor')
  for (const dismiss of [undefined, () => {}]) {
    render(<ReplyLine parent={parent} link={{ id: 'a', range: [0, parent.text.length] }} author="Codex" show={show} dismiss={dismiss} />)
    expect(screen.getByTitle('Ask @Editor about [it](https://a.test)')).toHaveTextContent('Codex · Ask @Editor about it')
    cleanup()
  }
})
