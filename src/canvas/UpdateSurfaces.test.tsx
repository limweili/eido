// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateSurface } from '../../electron/updateBridgeContract'
import { useGraph } from '../graph/store'
import { OverlayProvider } from '../ui/overlays'
import { UpdateSurfaces } from './UpdateSurfaces'

let tell: (surface: UpdateSurface) => void
const show = (surface: UpdateSurface) => act(() => tell(surface))
const respond = vi.fn(async () => {})

beforeEach(() => {
  Object.defineProperty(window, 'eidoUpdates', {
    configurable: true,
    value: {
      watch(listener: (surface: UpdateSurface) => void) {
        tell = listener
        return () => {}
      },
      respond,
    },
  })
  useGraph.setState({ hydrated: true })
  render(<OverlayProvider><button type="button">Board</button><UpdateSurfaces /></OverlayProvider>)
})

afterEach(() => {
  show({ kind: 'none' })
  cleanup()
  respond.mockClear()
  Reflect.deleteProperty(window, 'eidoUpdates')
})

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('update surfaces', () => {
  it('shows nothing until there is something to say, and nothing before the Boards open', () => {
    expect(screen.queryByRole('status')).toBeNull()
    act(() => useGraph.setState({ hydrated: false }))
    show({ kind: 'offer', version: '1.0.0' })
    expect(screen.queryByRole('status')).toBeNull()
    act(() => useGraph.setState({ hydrated: true }))
    expect(screen.getByRole('status', { name: 'Update available' })).toBeVisible()
  })

  it('offers the two choices without taking focus', () => {
    screen.getByRole('button', { name: 'Board' }).focus()
    show({ kind: 'offer', version: '1.0.0' })
    expect(screen.getByRole('button', { name: 'Board' })).toHaveFocus()
    expect(screen.getByText(/Version 1\.0\.0 is out\. Eido will save your board/)).toBeVisible()
    press('Remind me later')
    press('Update now')
    expect(respond.mock.calls).toEqual([['later'], ['install']])
  })

  it('reports the running update without buttons', () => {
    show({ kind: 'working', version: '1.0.0', stage: 'downloading', receivedBytes: 40_000_000, totalBytes: 160_000_000 })
    expect(screen.getByText('40 MB of 160 MB')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Update now' })).toBeNull()
    show({ kind: 'working', version: '1.0.0', stage: 'saving' })
    expect(screen.getByText('Saving your work')).toBeVisible()
  })

  it('explains a failure and gives the download page', () => {
    show({ kind: 'failed', version: '1.0.0', rejected: true })
    expect(screen.getByText(/did not match the release Eido expected/)).toBeVisible()
    press('Download update')
    press('Not now')
    expect(respond.mock.calls).toEqual([['download'], ['dismiss']])
  })

  describe('while Eido saves for the last time', () => {
    const commit = vi.fn()
    const reachedBoard = vi.fn()
    const field = () => screen.getByRole('textbox', { name: 'Note' })
    const input = ['keydown', 'beforeinput', 'paste', 'pointerdown', 'click', 'drop']
    const send = () => input.map((type) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      field().dispatchEvent(event)
      return event.defaultPrevented
    })

    beforeEach(() => {
      commit.mockClear()
      reachedBoard.mockClear()
      const note = document.createElement('textarea')
      note.setAttribute('aria-label', 'Note')
      note.addEventListener('blur', commit)
      for (const type of input) note.addEventListener(type, reachedBoard)
      document.body.append(note)
      note.focus()
    })

    afterEach(() => {
      show({ kind: 'none' })
      field().remove()
    })

    it.each<[string, UpdateSurface]>([
      ['an update saves', { kind: 'working', version: '1.0.0', stage: 'saving' }],
      ['an update still prepares', { kind: 'working', version: '1.0.0', stage: 'still-preparing' }],
      ['an update restarts', { kind: 'working', version: '1.0.0', stage: 'restarting' }],
      ['a recall saves', { kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: 'saving' }],
    ])('ends the open edit and takes no input when %s', (_case, surface) => {
      let committedAtOnce = 0
      act(() => {
        tell(surface)
        committedAtOnce = commit.mock.calls.length
        expect(send()).toEqual(input.map(() => true))
      })
      expect(committedAtOnce).toBe(1)
      expect(reachedBoard).not.toHaveBeenCalled()
    })

    it.each<[string, UpdateSurface]>([
      ['the offer', { kind: 'offer', version: '1.0.0' }],
      ['the download', { kind: 'working', version: '1.0.0', stage: 'downloading' }],
    ])('lets the person type during %s', (_case, surface) => {
      show(surface)
      expect(field()).toHaveFocus()
      expect(send()).toEqual(input.map(() => false))
      expect(reachedBoard).toHaveBeenCalledTimes(input.length)
    })

    it('takes input again when the update stops before Eido closes', () => {
      show({ kind: 'working', version: '1.0.0', stage: 'saving' })
      show({ kind: 'failed', version: '1.0.0', rejected: false })
      expect(send()).toEqual(input.map(() => false))
      press('Not now')
      expect(respond.mock.calls).toEqual([['dismiss']])
    })

    it('still opens the download page from the recall screen', () => {
      show({ kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: true })
      press('Download update')
      expect(respond.mock.calls).toEqual([['download']])
    })
  })

  it('halts a recalled version, keeps keys from the Board and claims a save only when it happened', () => {
    const boardKey = vi.fn()
    window.addEventListener('keydown', boardKey)
    show({ kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: 'saving' })
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(
      'This release contains critical issues. Eido is saving your work. Please update to a safe release.',
    )
    show({ kind: 'halted', reason: 'recalled', hasNewerVersion: true, saved: false })
    const halt = screen.getByRole('alertdialog', { name: 'This version of Eido is recalled' })
    expect(halt).toHaveAccessibleDescription(
      'This release contains critical issues. Recent work may not be fully saved yet. Please update to a safe release.',
    )
    expect(screen.getByRole('button', { name: 'Download update' })).toHaveFocus()
    fireEvent.keyDown(halt, { key: 'Escape' })
    fireEvent.keyDown(halt, { key: 'z', ctrlKey: true })
    expect(boardKey).not.toHaveBeenCalled()
    expect(halt).toBeVisible()
    show({ kind: 'halted', reason: 'recalled', hasNewerVersion: false, saved: true })
    expect(halt).toHaveAccessibleDescription(/Your work has been safely saved\. Please visit the download page/)
    window.removeEventListener('keydown', boardKey)
  })
})
