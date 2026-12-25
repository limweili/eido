// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateSurface } from '../../electron/updateBridgeContract'
import { useGraph } from '../graph/store'
import { duringFileOperation, holdUnsavedChange, holdUnsentText } from '../shared/unsentWork'
import { updateWords } from '../shared/updateWords'
import { OverlayProvider } from '../ui/overlays'
import { UpdateSurfaces } from './UpdateSurfaces'

const ready: UpdateSurface = { kind: 'ready', version: '1.0.0' }
const checking: UpdateSurface = { kind: 'working', version: '1.0.0', stage: 'checking' }
const recalled: UpdateSurface = { kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: 'saving' }
let tell: (surface: UpdateSurface) => void
let text = ''
let releaseText: () => void
const show = (surface: UpdateSurface) => act(() => tell(surface))
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const pressOnPage = (key: string) => fireEvent.keyDown(document.activeElement!, { key })
const respond = vi.fn<(action: string) => Promise<void>>(async () => {})
const takesInput = () => {
  const event = new Event('beforeinput', { bubbles: true, cancelable: true })
  screen.getByRole('textbox', { name: 'Note' }).dispatchEvent(event)
  return !event.defaultPrevented
}

beforeEach(() => {
  vi.useFakeTimers()
  text = ''
  releaseText = holdUnsentText(() => [text])
  Object.defineProperty(window, 'eidoUpdates', {
    configurable: true,
    value: { watch(listener: typeof tell) { tell = listener; return () => {} }, respond },
  })
  useGraph.setState({ hydrated: true })
  render(<OverlayProvider><textarea aria-label="Note" /><UpdateSurfaces /></OverlayProvider>)
})

afterEach(() => {
  show({ kind: 'none' })
  cleanup()
  releaseText()
  respond.mockReset()
  respond.mockResolvedValue(undefined)
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'eidoUpdates')
})

describe('when the update is ready', () => {
  it('restarts at once when nothing is unsent, and takes no more input', () => {
    let inputAtAnswer: boolean | undefined
    respond.mockImplementation(async () => { inputAtAnswer = takesInput() })
    show(ready)
    expect(respond.mock.calls).toEqual([['restart']])
    expect(inputAtAnswer).toBe(false)
    expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull()
  })

  it('restarts also before the Boards are open', () => {
    act(() => useGraph.setState({ hydrated: false }))
    show(ready)
    expect(respond.mock.calls).toEqual([['restart']])
  })

  it('waits for unsent text, says why and lets the person type on', async () => {
    text = 'A question'
    screen.getByRole('textbox', { name: 'Note' }).focus()
    show(ready)
    await wait(60_000)
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveFocus()
    expect(respond).not.toHaveBeenCalled()
    expect(screen.getByRole('status', { name: updateWords.workingLabel })).toHaveTextContent(updateWords.waitsForText)
    expect(takesInput()).toBe(true)
  })

  it('goes on by itself when the text is gone, but not while the person starts again', async () => {
    text = 'A question'
    show(ready)
    text = ''
    await wait(1_000)
    expect(respond).not.toHaveBeenCalled()
    text = 'Another question'
    await wait(5_000)
    expect(respond).not.toHaveBeenCalled()
    text = ''
    await wait(2_000)
    expect(respond.mock.calls).toEqual([['ask-again']])
    show({ ...ready })
    expect(respond.mock.calls).toEqual([['ask-again'], ['restart']])
    expect(takesInput()).toBe(false)
  })

  it('leaves the open edit alone until the feed was read again', async () => {
    const board = vi.fn()
    window.addEventListener('keydown', board)
    text = 'A question'
    show(ready)
    const note = screen.getByRole('textbox', { name: 'Note' })
    note.focus()
    text = ''
    await wait(2_000)
    expect(respond.mock.calls).toEqual([['ask-again']])
    show(checking)
    expect(takesInput()).toBe(true)
    expect(note).toHaveFocus()
    for (const key of ['Backspace', 'n']) pressOnPage(key)
    expect(board.mock.calls.map(([event]) => event.target)).toEqual([note, note])
    window.removeEventListener('keydown', board)
  })

  it('goes on at once with Restart now', () => {
    text = 'A question'
    show(ready)
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    expect(respond.mock.calls).toEqual([['restart']])
    expect(takesInput()).toBe(false)
  })

  it('takes text while the feed is read, and then waits for it', async () => {
    text = 'A question'
    show(ready)
    text = ''
    await wait(2_000)
    show(checking)
    expect(takesInput()).toBe(true)
    text = 'Typed during the check'
    show(ready)
    await wait(5_000)
    expect(respond.mock.calls).toEqual([['ask-again']])
    expect(takesInput()).toBe(true)
    expect(screen.getByText(updateWords.waitsForText)).toBeVisible()
  })

  it('takes no input when the feed is read again after the open edit has ended', () => {
    show(ready)
    show(checking)
    expect(takesInput()).toBe(false)
    show(ready)
    expect(takesInput()).toBe(false)
    expect(respond.mock.calls).toEqual([['restart'], ['restart']])
  })

  it('gives the open edit its focus back when the update is dropped', () => {
    const note = screen.getByRole('textbox', { name: 'Note' })
    note.focus()
    show(ready)
    expect(note).not.toHaveFocus()
    show({ kind: 'none' })
    expect(note).toHaveFocus()
    expect(takesInput()).toBe(true)
  })

  it.each<[string, () => unknown]>([
    ['pauses', () => wait(1_000)],
    ['clicks', () => fireEvent.pointerDown(document.body)],
  ])('keeps the keys of an ended edit from the Board until the person %s', async (_case, stopTyping) => {
    const board = vi.fn()
    window.addEventListener('keydown', board)
    const note = document.createElement('textarea')
    document.body.append(note)
    note.focus()
    show(ready)
    note.remove()
    show({ kind: 'failed', version: '1.0.0', rejected: false })
    for (const key of ['Backspace', 'n']) {
      pressOnPage(key)
      await wait(900)
    }
    expect(board).not.toHaveBeenCalled()
    await stopTyping()
    pressOnPage('n')
    expect(board).toHaveBeenCalledTimes(1)
    window.removeEventListener('keydown', board)
  })

  it('remembers Restart now while the feed is read', () => {
    text = 'A question'
    show(ready)
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    show(checking)
    expect(takesInput()).toBe(false)
    show(ready)
    expect(respond.mock.calls).toEqual([['restart'], ['restart']])
    expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull()
  })

  it('forgets Restart now when that update is dropped', async () => {
    text = 'A question'
    show(ready)
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    show(checking)
    show({ kind: 'none' })
    expect(takesInput()).toBe(true)
    show(checking)
    expect(takesInput()).toBe(true)
    show(ready)
    await wait(5_000)
    expect(respond.mock.calls).toEqual([['restart']])
  })

  it('waits for a change that has no text', async () => {
    let unsaved = true
    const release = holdUnsavedChange(() => unsaved)
    show(ready)
    await wait(5_000)
    expect(respond).not.toHaveBeenCalled()
    expect(screen.getByText(updateWords.waitsForText)).toBeVisible()
    unsaved = false
    await wait(2_000)
    expect(respond.mock.calls).toEqual([['ask-again']])
    release()
  })

  it('says where the text is when it is out of view', async () => {
    let place: string | undefined = 'Look under v1 of a Result.'
    const release = holdUnsentText(() => ['A follow-up'], () => place)
    show(ready)
    expect(screen.getByRole('status', { name: updateWords.workingLabel })).toHaveTextContent(place)
    place = undefined
    await wait(1_000)
    expect(screen.getByRole('status', { name: updateWords.workingLabel })).not.toHaveTextContent('Look under')
    release()
  })

  it('waits for a file operation without a button and goes on when it ends', async () => {
    let end!: () => void
    const operation = duringFileOperation(() => new Promise<void>((resolve) => { end = resolve }))
    show(ready)
    await wait(60_000)
    expect(screen.getByText(updateWords.waitsForFile)).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
    expect(respond).not.toHaveBeenCalled()
    end()
    await operation
    await wait(2_000)
    expect(respond.mock.calls).toEqual([['ask-again']])
  })

  it('does not restart when a file operation began just before Restart now', async () => {
    text = 'A question'
    show(ready)
    let end!: () => void
    const operation = duringFileOperation(() => new Promise<void>((resolve) => { end = resolve }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    expect(respond).not.toHaveBeenCalled()
    await wait(1_000)
    expect(screen.queryByRole('button', { name: 'Restart now' })).toBeNull()
    end()
    await operation
  })

  it('waits when ending the open edit shows that its text was not saved', () => {
    const note = screen.getByRole('textbox', { name: 'Note' })
    note.addEventListener('blur', () => { text = 'Refused text' })
    note.focus()
    show(ready)
    expect(respond).not.toHaveBeenCalled()
    expect(takesInput()).toBe(true)
    expect(screen.getByText(updateWords.waitsForText)).toBeVisible()
  })

  it('takes input again when Eido cannot hear the answer', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    respond.mockRejectedValue(new Error('closed'))
    show(ready)
    await wait(0)
    expect(takesInput()).toBe(true)
  })

  it('waits for the text again when Eido could not hear Restart now', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    respond.mockRejectedValue(new Error('closed'))
    text = 'A question'
    show(ready)
    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    await wait(5_000)
    expect(respond).toHaveBeenCalledTimes(1)
    expect(takesInput()).toBe(true)
    expect(screen.getByRole('button', { name: 'Restart now' })).toBeVisible()
  })

  it('stops asking when the update is taken back', async () => {
    text = 'A question'
    show(ready)
    show({ kind: 'none' })
    text = ''
    await wait(5_000)
    expect(respond).not.toHaveBeenCalled()
  })
})

describe('when the version is recalled', () => {
  it('keeps the unsent text in a box that can be copied, also after the Board let go of it', () => {
    text = 'A question\non two lines'
    const releaseSecond = holdUnsentText(() => ['A follow-up'])
    const releaseChange = holdUnsavedChange(() => true)
    show(recalled)
    releaseSecond()
    releaseChange()
    text = ''
    show({ ...recalled, saved: true })
    const box = screen.getByRole('textbox', { name: updateWords.unsentTextLabel })
    expect(box).toHaveValue('A question\non two lines\n\nA follow-up')
    expect(box).toHaveAttribute('readonly')
    expect(respond).not.toHaveBeenCalled()
  })

  it('shows no box when nothing is unsent', () => {
    show(recalled)
    expect(screen.queryByRole('textbox', { name: updateWords.unsentTextLabel })).toBeNull()
  })
})
