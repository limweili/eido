// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import './RichMarkdownEditor'
import { MarkdownCardEditor } from './MarkdownCardEditor'

vi.mock('prismjs', () => ({ default: {} }))

const open = () => render(
  <MarkdownCardEditor
    markdown="Plan for Monday"
    placeholder="Write"
    ariaLabel="Note body"
    focusPoint={null}
    onChange={vi.fn()}
    onBlur={vi.fn()}
  />,
)
const isReady = (page: ReturnType<typeof render>) => page.container.querySelector('[data-editor-ready="true"]')

beforeEach(() => { Range.prototype.getBoundingClientRect = () => new DOMRect() })

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
})

it('shows the editor of a Note when the computer stops for a minute while it starts', async () => {
  const first = open()
  await vi.waitFor(() => expect(isReady(first)).toBeTruthy(), { timeout: 10_000 })
  first.unmount()

  const clock = performance.now.bind(performance)
  let stopped = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock() + stopped)
  const page = open()
  expect(page.container.querySelector('.markdown-card-editor-boundary')).toBeTruthy()
  expect(isReady(page)).toBeNull()
  stopped = 60_000
  await vi.waitFor(() => expect(isReady(page)).toBeTruthy(), { timeout: 10_000 })
})
