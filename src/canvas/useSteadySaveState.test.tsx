// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { ReactFlowProvider } from '@xyflow/react'
import { createRef, useLayoutEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TopBar } from '../App'
import { useGraph } from '../graph/store'
import { SaveStatusPopover } from './SaveStatusPopover'
import { SAVED_LABEL_DELAY_MS, useSteadySaveState } from './useSteadySaveState'

let renders = 0

function Label() {
  renders += 1
  return <span role="status">{useSteadySaveState()}</span>
}

const label = () => screen.getByRole('status').textContent
const set = (saveState: 'saving' | 'saved' | 'failed') => act(() => useGraph.setState({ saveState }))
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

describe('useSteadySaveState', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useGraph.setState({ saveState: 'saved' })
    renders = 0
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    useGraph.setState({ saveState: 'saved' })
  })

  it('keeps one steady label while many short saves follow each other', () => {
    render(<Label />)
    set('saving')
    const before = renders
    for (let save = 0; save < 100; save += 1) {
      set('saved')
      wait(30)
      expect(label()).toBe('saving')
      set('saving')
      wait(20)
    }
    expect(renders - before).toBeLessThanOrEqual(1)
    set('saved')
    wait(SAVED_LABEL_DELAY_MS - 1)
    expect(label()).toBe('saving')
    wait(1)
    expect(label()).toBe('saved')
  })

  it('shows a save that starts or fails at once', () => {
    render(<Label />)
    set('saving')
    expect(label()).toBe('saving')
    set('saved')
    wait(100)
    set('failed')
    expect(label()).toBe('failed')
    wait(SAVED_LABEL_DELAY_MS)
    expect(label()).toBe('failed')
    set('saved')
    expect(label()).toBe('saved')
  })

  it('leaves no timer and no subscription behind when it unmounts', () => {
    const view = render(<Label />)
    set('saving')
    set('saved')
    expect(vi.getTimerCount()).toBe(1)
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
    set('saving')
    set('saved')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows a save that fails while the label is mounting', () => {
    const Fails = () => {
      useLayoutEffect(() => useGraph.setState({ saveState: 'failed' }), [])
      return null
    }
    render(<><Label /><Fails /></>)
    expect(label()).toBe('failed')
  })

  it.each([
    ['top bar', () => (
      <TopBar
        playbackOpen={false}
        searchOpen={false}
        onSetSearchOpen={() => {}}
        onOpenPlayback={() => {}}
        onExitPlayback={() => {}}
        onCaptureViewport={() => {}}
      />
    ), '.save-state'],
    ['save popover', () => <SaveStatusPopover open triggerRef={createRef()} onClose={() => {}} />, '.save-status-popover__head'],
  ])('keeps the %s steady between two short saves', (_name, view, selector) => {
    render(<ReactFlowProvider>{view()}</ReactFlowProvider>)
    const content = () => document.querySelector(selector)!.outerHTML
    const saved = content()
    set('saving')
    const saving = content()
    expect(saving).not.toBe(saved)
    set('saved')
    wait(50)
    expect(content()).toBe(saving)
    wait(SAVED_LABEL_DELAY_MS)
    expect(content()).toBe(saved)
  })
})
