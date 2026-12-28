// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Card } from '../graph/types'
import type { ThemeId } from '../ui/tokens'
import { summaryForCard } from './boardScene'
import { BoardOverviewLayer } from './BoardOverviewLayer'
import { createMarqueeSelectionState } from './marqueeSelectionState'
import { createOverviewDrawLoop, QUIET_FRAMES_BEFORE_SLEEP } from './overviewDrawLoop'
import { createBoardRenderIndex } from './renderPlanning'

type PixelRatioQuery = {
  media: string
  listeners: Set<() => void>
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

function installBrowserHarness() {
  const frames = new Map<number, FrameRequestCallback>()
  const resizeCallbacks = new Set<() => void>()
  const pixelRatioQueries: PixelRatioQuery[] = []
  let requestCount = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    requestCount += 1
    frames.set(requestCount, callback)
    return requestCount
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }
      observe() {
        resizeCallbacks.add(this.callback)
      }
      unobserve() {}
      disconnect() {
        resizeCallbacks.delete(this.callback)
      }
    },
  )
  vi.stubGlobal('matchMedia', (media: string) => {
    const query: PixelRatioQuery = {
      media,
      listeners: new Set(),
      addEventListener: (_type, listener) => query.listeners.add(listener),
      removeEventListener: (_type, listener) => query.listeners.delete(listener),
    }
    pixelRatioQueries.push(query)
    return query
  })
  const runFrame = () => {
    const pending = [...frames.values()]
    frames.clear()
    for (const callback of pending) callback(performance.now())
    return pending.length
  }
  return {
    frames,
    pixelRatioQueries,
    requestCount: () => requestCount,
    resize: () => resizeCallbacks.forEach((callback) => callback()),
    resizeCallbacks,
    runFrame,
    runUntilAsleep() {
      let ran = 0
      while (frames.size > 0) {
        runFrame()
        ran += 1
        if (ran > QUIET_FRAMES_BEFORE_SLEEP * 4) throw new Error('The overview draw loop never went to sleep')
      }
      return ran
    },
  }
}

function boardDom() {
  const root = document.createElement('div')
  root.className = 'react-flow'
  root.innerHTML =
    '<div class="react-flow__renderer"><div class="react-flow__pane"><div class="react-flow__viewport"></div></div></div>'
  const canvas = document.createElement('canvas')
  root.append(canvas)
  document.body.append(root)
  return {
    root,
    canvas,
    pane: root.querySelector<HTMLElement>('.react-flow__pane')!,
    viewport: root.querySelector<HTMLElement>('.react-flow__viewport')!,
  }
}

function viewportWithTransform(transform: string) {
  const viewport = document.createElement('div')
  viewport.className = 'react-flow__viewport'
  viewport.style.transform = transform
  return viewport
}

function startLoop(canvas: HTMLCanvasElement) {
  let dirty = true
  const draw = vi.fn(() => {
    dirty = false
  })
  const markDirty = () => {
    dirty = true
    loop.wake()
  }
  const loop = createOverviewDrawLoop({ canvas, isDirty: () => dirty, markDirty, draw })
  return { loop, draw, markDirty }
}

const observersDeliver = () => Promise.resolve()

let harness: ReturnType<typeof installBrowserHarness>

beforeEach(() => {
  harness = installBrowserHarness()
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (document as unknown as Record<string, unknown>).fonts
})

describe('createOverviewDrawLoop', () => {
  it('stops requesting frames once nothing has changed', () => {
    const { canvas } = boardDom()
    const { draw } = startLoop(canvas)

    expect(harness.runUntilAsleep()).toBe(QUIET_FRAMES_BEFORE_SLEEP)
    const requests = harness.requestCount()
    expect(harness.runFrame()).toBe(0)
    expect(harness.requestCount()).toBe(requests)
    expect(draw).toHaveBeenCalledTimes(1)
  })

  it('draws a viewport transform that no event announced, in the next frame', async () => {
    const { canvas, viewport } = boardDom()
    const { draw } = startLoop(canvas)
    harness.runUntilAsleep()

    viewport.style.transform = 'translate(10px, 20px) scale(0.25)'
    await observersDeliver()
    expect(harness.runFrame()).toBe(1)

    expect(draw).toHaveBeenCalledTimes(2)
  })

  it('keeps one frame pending through continuous motion so each frame draws the current transform', async () => {
    const { canvas, viewport } = boardDom()
    const { draw } = startLoop(canvas)
    harness.runUntilAsleep()
    const drawn: string[] = []
    draw.mockImplementation(() => {
      drawn.push(viewport.style.transform)
    })

    const moved: string[] = []
    viewport.style.transform = 'translate(0px, 0px) scale(0.25)'
    moved.push(viewport.style.transform)
    await observersDeliver()
    harness.runFrame()
    for (let step = 1; step <= 5; step += 1) {
      viewport.style.transform = `translate(${step}px, 0px) scale(0.25)`
      moved.push(viewport.style.transform)
      expect(harness.frames.size).toBe(1)
      harness.runFrame()
      await observersDeliver()
    }

    expect(drawn).toEqual(moved)
  })

  it('keeps a change that arrives in the frame in which the loop goes to sleep', async () => {
    const { canvas, viewport } = boardDom()
    const { draw, markDirty } = startLoop(canvas)
    for (let frame = 1; frame < QUIET_FRAMES_BEFORE_SLEEP; frame += 1) harness.runFrame()
    expect(harness.frames.size).toBe(1)

    requestAnimationFrame(markDirty)
    harness.runFrame()
    harness.runFrame()
    expect(draw).toHaveBeenCalledTimes(2)

    for (let frame = 1; frame < QUIET_FRAMES_BEFORE_SLEEP; frame += 1) harness.runFrame()
    requestAnimationFrame(() => {
      viewport.style.transform = 'translate(4px, 4px) scale(0.5)'
    })
    harness.runFrame()
    await observersDeliver()
    harness.runFrame()
    expect(draw).toHaveBeenCalledTimes(3)
  })

  it('keeps a change that arrives during the draw itself', () => {
    const { canvas } = boardDom()
    const { draw, markDirty } = startLoop(canvas)
    harness.runUntilAsleep()

    draw.mockImplementationOnce(() => undefined)
    markDirty()
    harness.runFrame()
    harness.runFrame()

    expect(draw).toHaveBeenCalledTimes(3)
  })

  it('holds one draw while the window produces no frames and draws when frames return', async () => {
    const { canvas, viewport } = boardDom()
    const { draw, markDirty } = startLoop(canvas)
    harness.runUntilAsleep()

    markDirty()
    viewport.style.transform = 'translate(1px, 1px) scale(0.5)'
    await observersDeliver()
    markDirty()
    expect(harness.frames.size).toBe(1)
    expect(draw).toHaveBeenCalledTimes(1)

    harness.runFrame()
    expect(draw).toHaveBeenCalledTimes(2)
  })

  it('draws and keeps tracking after the viewport element is replaced', async () => {
    const { canvas, pane } = boardDom()
    const { draw } = startLoop(canvas)
    harness.runUntilAsleep()

    const replacement = viewportWithTransform('')
    pane.replaceChildren(replacement)
    await observersDeliver()
    harness.runUntilAsleep()
    expect(draw).toHaveBeenCalledTimes(2)

    replacement.style.transform = 'translate(3px, 3px) scale(0.5)'
    await observersDeliver()
    harness.runUntilAsleep()
    expect(draw).toHaveBeenCalledTimes(3)
  })

  it('draws after an ancestor of the viewport element is replaced', async () => {
    const { canvas, root } = boardDom()
    const { draw } = startLoop(canvas)
    harness.runUntilAsleep()

    const renderer = document.createElement('div')
    const replacement = viewportWithTransform('translate(3px, 3px) scale(0.5)')
    renderer.append(replacement)
    root.querySelector('.react-flow__renderer')!.replaceWith(renderer)
    await observersDeliver()
    harness.runUntilAsleep()
    expect(draw).toHaveBeenCalledTimes(2)

    replacement.style.transform = 'translate(9px, 3px) scale(0.5)'
    await observersDeliver()
    harness.runUntilAsleep()
    expect(draw).toHaveBeenCalledTimes(3)
  })

  it('draws when the viewport element mounts after the loop went to sleep', async () => {
    const { canvas, pane, viewport } = boardDom()
    viewport.remove()
    const { draw } = startLoop(canvas)
    harness.runUntilAsleep()

    const late = viewportWithTransform('')
    pane.append(late)
    await observersDeliver()
    harness.runUntilAsleep()
    expect(draw).toHaveBeenCalledTimes(2)

    late.style.transform = 'translate(3px, 3px) scale(0.5)'
    await observersDeliver()
    harness.runUntilAsleep()
    expect(draw).toHaveBeenCalledTimes(3)
  })

  it('drops the late-mount search and the old viewport element once a new one is tracked', async () => {
    const { canvas, pane, viewport } = boardDom()
    viewport.remove()
    startLoop(canvas)
    const first = viewportWithTransform('')
    pane.append(first)
    await observersDeliver()
    const second = viewportWithTransform('')
    first.replaceWith(second)
    await observersDeliver()
    harness.runUntilAsleep()

    const query = vi.spyOn(Element.prototype, 'querySelector')
    second.append(document.createElement('div'))
    first.style.transform = 'translate(8px, 8px) scale(1)'
    await observersDeliver()

    expect(query).not.toHaveBeenCalled()
    expect(harness.frames.size).toBe(0)
  })

  it('stays asleep while Card content changes inside the viewport element', async () => {
    const { canvas, viewport } = boardDom()
    startLoop(canvas)
    harness.runUntilAsleep()

    const card = document.createElement('div')
    viewport.append(card)
    card.style.transform = 'translate(5px, 5px)'
    card.textContent = 'typing'
    await observersDeliver()

    expect(harness.frames.size).toBe(0)
  })

  it('draws on every device-pixel-ratio change, not only the first', () => {
    const { canvas } = boardDom()
    const { draw } = startLoop(canvas)
    harness.runUntilAsleep()

    for (const [index, ratio] of [1.5, 2].entries()) {
      vi.stubGlobal('devicePixelRatio', ratio)
      const armed = harness.pixelRatioQueries.filter((query) => query.listeners.size > 0)
      expect(armed).toHaveLength(1)
      armed[0].listeners.forEach((listener) => listener())
      harness.runUntilAsleep()
      expect(draw).toHaveBeenCalledTimes(index + 2)
    }
    expect(harness.pixelRatioQueries[harness.pixelRatioQueries.length - 1].media).toBe('(resolution: 2dppx)')
  })

  it('leaves no frame, observer or listener behind after dispose', async () => {
    const { canvas, pane, viewport } = boardDom()
    const { loop, draw } = startLoop(canvas)
    expect(harness.frames.size).toBe(1)

    loop.dispose()
    expect(harness.frames.size).toBe(0)
    expect(harness.pixelRatioQueries.every((query) => query.listeners.size === 0)).toBe(true)

    const query = vi.spyOn(Element.prototype, 'querySelector')
    viewport.style.transform = 'translate(9px, 9px) scale(1)'
    pane.replaceChildren()
    loop.wake()
    await observersDeliver()

    expect(query).not.toHaveBeenCalled()
    expect(harness.frames.size).toBe(0)
    expect(draw).toHaveBeenCalledTimes(1)
  })
})

function noteCard(id: string): Card {
  return {
    id,
    kind: 'note',
    blocks: [{ id: `${id}-block`, text: id }],
    position: { x: 100, y: 100 },
    size: { width: 220, height: 160 },
  }
}

function layerProps(id: string) {
  const cards = [noteCard(id)]
  return {
    theme: 'light' as ThemeId,
    renderIndex: createBoardRenderIndex(cards, []),
    viewport: { x: 20, y: 20, zoom: 0.25 },
    viewportSize: { width: 1200, height: 800 },
    marginPx: 200,
    renderCards: true,
    renderConnections: true,
    selectedCardIds: new Set<string>(),
    hoveredCardId: null as string | null,
    reactCardIds: new Set<string>(),
    suppressedCardIds: new Set<string>(),
    measuredCardSizesById: new Map<string, { width: number; height: number }>(),
    readingCardOpacity: 0,
    cardSummariesById: new Map(cards.map((card) => [card.id, summaryForCard(card)])),
  }
}

describe('sleeping BoardOverviewLayer', () => {
  function mountAsleep(props: Parameters<typeof BoardOverviewLayer>[0] = layerProps('idle')) {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const { root } = boardDom()
    root.querySelector('canvas')!.remove()
    const host = document.createElement('div')
    root.append(host)
    const view = render(createElement(BoardOverviewLayer, props), { container: host })
    const canvas = host.querySelector<HTMLCanvasElement>('[data-board-overview-layer]')!
    harness.runUntilAsleep()
    return { view, canvas, draws: () => Number(canvas.dataset.overviewDrawCount) }
  }

  it('requests no frames after the last change', () => {
    const { draws } = mountAsleep()
    const requests = harness.requestCount()

    for (let frame = 0; frame < 60; frame += 1) harness.runFrame()

    expect(harness.requestCount()).toBe(requests)
    expect(draws()).toBe(1)
  })

  const base = layerProps('idle')
  const commits: Array<[string, Partial<ReturnType<typeof layerProps>>]> = [
    ['a theme change', { theme: 'dark' }],
    ['a selection change', { selectedCardIds: new Set(['idle']) }],
    ['a hover change', { hoveredCardId: 'idle' }],
    ['a Board switch', layerProps('another-board')],
    ['a Detail Band change', { readingCardOpacity: 1, reactCardIds: new Set(['idle']) }],
    ['a measured size change', { measuredCardSizesById: new Map([['idle', { width: 240, height: 200 }]]) }],
  ]
  it.each(commits)('draws after %s', (_name, change) => {
    const { view, draws } = mountAsleep(base)
    const before = draws()

    view.rerender(createElement(BoardOverviewLayer, { ...base, ...change }))
    harness.runUntilAsleep()

    expect(draws()).toBeGreaterThan(before)
  })

  it('draws after the label font loads', async () => {
    let fontLoaded!: () => void
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { load: () => new Promise<FontFace[]>((resolve) => { fontLoaded = () => resolve([]) }) },
    })
    const { draws } = mountAsleep()

    await act(async () => fontLoaded())
    harness.runUntilAsleep()

    expect(draws()).toBe(2)
  })

  it('draws after the Board area resizes', () => {
    const { draws } = mountAsleep()

    harness.resize()
    harness.runUntilAsleep()

    expect(draws()).toBe(2)
  })

  it('draws after the device-pixel ratio changes', () => {
    const { draws } = mountAsleep()

    vi.stubGlobal('devicePixelRatio', 2)
    harness.pixelRatioQueries.forEach((query) => query.listeners.forEach((listener) => listener()))
    harness.runUntilAsleep()

    expect(draws()).toBe(2)
  })

  it('draws a marquee preview that never reaches React', () => {
    const marqueeSelectionState = createMarqueeSelectionState()
    const { draws } = mountAsleep({ ...layerProps('idle'), marqueeSelectionState })

    marqueeSelectionState.activate(new Set(), new Set())
    marqueeSelectionState.setCards(new Set(['idle']))
    harness.runUntilAsleep()

    expect(draws()).toBe(2)
  })

  it('keeps the forced draw and its counter working while asleep', () => {
    const { draws } = mountAsleep()

    window.__EIDO_FORCE_OVERVIEW_DRAW__!()

    expect(draws()).toBe(2)
    expect(harness.frames.size).toBe(0)
  })

  it('leaves nothing running after unmount', async () => {
    const { view, canvas, draws } = mountAsleep()
    const viewport = document.querySelector<HTMLElement>('.react-flow__viewport')!
    view.rerender(createElement(BoardOverviewLayer, { ...layerProps('idle'), hoveredCardId: 'idle' }))
    expect(harness.frames.size).toBe(1)

    view.unmount()
    viewport.style.transform = 'translate(9px, 9px) scale(1)'
    await observersDeliver()

    expect(canvas.isConnected).toBe(false)
    expect(harness.frames.size).toBe(0)
    expect(harness.resizeCallbacks.size).toBe(0)
    expect(harness.pixelRatioQueries.every((query) => query.listeners.size === 0)).toBe(true)
    expect(draws()).toBe(1)
  })
})
