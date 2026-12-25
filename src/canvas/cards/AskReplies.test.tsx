// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { RoomMessage } from '../../brain/askMode'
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
