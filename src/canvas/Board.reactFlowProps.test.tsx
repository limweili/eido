// @vitest-environment jsdom

import { ReactFlowProvider, useStoreApi, type NodeChange } from '@xyflow/react'
import { act, cleanup, render } from '@testing-library/react'
import { flushSync } from 'react-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import type { Card } from '../graph/types'
import { OverlayProvider } from '../ui/overlays'
import { Board } from './Board'

type StoreApi = ReturnType<typeof useStoreApi>

const READING_ZOOM = 1
const LOW_ZOOM = 0.2

const note = (id: string, x: number): Card => ({
  id,
  kind: 'note',
  blocks: [{ id: `${id}-block`, text: id }],
  position: { x, y: 0 },
})

const select = (id: string, selected = true): NodeChange => ({ type: 'select', id, selected })
const drag = (id: string, x: number, dragging = true): NodeChange => ({
  type: 'position',
  id,
  position: { x, y: 0 },
  dragging,
})

let api: StoreApi

function StoreProbe() {
  api = useStoreApi()
  return null
}

const tree = (readOnly = false) => (
  <OverlayProvider>
    <ReactFlowProvider>
      <StoreProbe />
      <Board theme="light" reducedMotion readOnly={readOnly} />
    </ReactFlowProvider>
  </OverlayProvider>
)

const settle = () => act(async () => {
  for (let frame = 0; frame < 4; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve))
  await new Promise((resolve) => setTimeout(resolve, 250))
})

async function openBoard() {
  const view = render(tree())
  await settle()
  return view
}

const setZoom = (zoom: number) => act(async () => api.setState({ transform: [0, 0, zoom] }))
const sendNodes = (...changes: NodeChange[]) => api.getState().triggerNodeChanges(changes)
const selectedIds = () => api.getState().nodes.filter((node) => node.selected).map((node) => node.id).sort()
const cardX = (id: string) => useGraph.getState().cards.find((card) => card.id === id)?.position.x

async function changedFieldsPerStep(steps: ReadonlyArray<() => void>) {
  const perStep: string[][] = []
  let previous = api.getState()
  let fields: string[] = []
  const stop = api.subscribe((state) => {
    const before = previous
    previous = state
    fields.push(
      (Object.keys(state) as Array<keyof typeof state>)
        .filter((key) => state[key] !== before[key])
        .join('+') || 'no field',
    )
  })
  for (const step of steps) {
    fields = []
    await act(async () => step())
    perStep.push(fields)
  }
  stop()
  return perStep
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  vi.stubGlobal('DOMMatrixReadOnly', class {
    m22 = 1
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1200, 800))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  useGraph.setState({
    hydrated: true,
    currentIdeaId: 'board-one',
    cards: [note('a', 0), note('b', 400), note('c', 800)],
    connections: [{
      id: 'a-to-b',
      from: { cardId: 'a' },
      to: { cardId: 'b' },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    }],
    outputs: [],
    runs: [],
    selection: null,
    selectedCardIds: [],
    cardFocusRequest: null,
    activeTool: 'select',
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Board props for React Flow', () => {
  it('broadcasts only the camera on a camera step', async () => {
    await openBoard()
    await setZoom(READING_ZOOM)
    const steps = [10, 20, 30, 40].map((x) => () => api.setState({ transform: [x, 0, READING_ZOOM] }))
    expect(await changedFieldsPerStep(steps)).toEqual(steps.map(() => ['transform']))
  })

  it('sends the zoom limit once to a fit that stays queued', async () => {
    await openBoard()
    await setZoom(READING_ZOOM)
    await act(async () => api.setState({ fitViewQueued: true, fitViewOptions: undefined }))
    const steps = [10, 20, 30].map((x) => () => api.setState({ transform: [x, 0, READING_ZOOM] }))
    expect(await changedFieldsPerStep(steps)).toEqual([['transform', 'fitViewOptions'], ['transform'], ['transform']])
    expect(api.getState()).toMatchObject({ fitViewQueued: true, fitViewOptions: { maxZoom: 1.5 } })
  })

  it('broadcasts only Card and Connection data while a Card moves', async () => {
    await openBoard()
    const steps = [5, 10, 15].map((x) => () =>
      useGraph.getState().moveCards([{ id: 'b', position: { x: 400 + x, y: 0 } }], { recordHistory: false }))
    const perStep = await changedFieldsPerStep(steps)
    expect(perStep.flat()).toContain('nodes')
    expect(perStep.flat().filter((field) => field !== 'nodes' && field !== 'edges')).toEqual([])
  })

  it('keeps one handler identity through selection, tool, zoom and Card changes', async () => {
    await openBoard()
    const handlers = () => {
      const { onNodesChange, onEdgesChange, onConnect } = api.getState()
      return [onNodesChange, onEdgesChange, onConnect]
    }
    const first = handlers()
    first.forEach((handler) => expect(handler).toBeTypeOf('function'))
    const expectSame = () => handlers().forEach((handler, index) => expect(handler).toBe(first[index]))
    await act(async () => sendNodes(select('a')))
    expectSame()
    await act(async () => useGraph.getState().setActiveTool('pan'))
    expect(api.getState().nodesDraggable).toBe(false)
    expectSame()
    await setZoom(LOW_ZOOM)
    expectSame()
    await act(async () => useGraph.setState({ cards: [note('a', 0)] }))
    expectSame()
  })
})

describe('Board events after a change', () => {
  it('adds to the latest selection, also in the same tick as the change', async () => {
    await openBoard()
    act(() => {
      flushSync(() => sendNodes(select('a')))
      flushSync(() => sendNodes(select('b')))
      flushSync(() => sendNodes(select('a', false), select('c')))
    })
    expect(selectedIds()).toEqual(['b', 'c'])
  })

  it('uses the latest zoom band: a low zoom drag moves the whole selection, a reading zoom drag does not', async () => {
    await openBoard()
    await act(async () => sendNodes(select('a'), select('b')))
    await act(async () => {
      sendNodes(drag('a', 30))
      sendNodes(drag('a', 30, false))
    })
    expect([cardX('a'), cardX('b')]).toEqual([30, 400])
    await act(async () => {
      flushSync(() => api.setState({ transform: [0, 0, LOW_ZOOM] }))
      sendNodes(drag('a', 80))
      sendNodes(drag('a', 80, false))
    })
    expect([cardX('a'), cardX('b')]).toEqual([80, 450])
  })

  it('uses the latest Card list for a drag that starts in the same tick', async () => {
    await openBoard()
    await setZoom(LOW_ZOOM)
    await act(async () => sendNodes(select('a'), select('b')))
    await act(async () => {
      flushSync(() => useGraph.setState({ cards: [note('a', 100), note('b', 700), note('c', 800)] }))
      sendNodes(drag('a', 110))
      sendNodes(drag('a', 110, false))
    })
    expect([cardX('a'), cardX('b')]).toEqual([110, 710])
  })

  it('uses the Cards and the selection of the next Board after a Board change', async () => {
    await openBoard()
    await setZoom(LOW_ZOOM)
    await act(async () => sendNodes(select('a'), select('b')))
    await act(async () => useGraph.setState({
      currentIdeaId: 'board-two',
      cards: [note('b', 50), note('d', 500), note('e', 900)],
      connections: [],
    }))
    await settle()
    await setZoom(LOW_ZOOM)
    await act(async () => {
      flushSync(() => sendNodes(select('b', false), select('d'), select('e')))
      sendNodes(drag('d', 520))
      sendNodes(drag('d', 520, false))
    })
    expect(useGraph.getState().selectedCardIds).toEqual(['d', 'e'])
    expect(['b', 'd', 'e'].map(cardX)).toEqual([50, 520, 920])
  })

  it('ignores an event from a handler that React Flow still holds after Playback opens', async () => {
    const { rerender } = await openBoard()
    const { onNodesChange, onEdgesChange, onConnect } = api.getState()
    const heldEvents = () => {
      onNodesChange?.([{ type: 'remove', id: 'c' }])
      onEdgesChange?.([{ type: 'remove', id: 'a-to-b' }])
      onConnect?.({ source: 'b', target: 'c', sourceHandle: null, targetHandle: null })
    }
    const boardIds = () => ({
      cards: useGraph.getState().cards.map((card) => card.id),
      connections: useGraph.getState().connections.map(({ from, to }) => `${from.cardId}-${to.cardId}`),
    })
    act(() => {
      flushSync(() => rerender(tree(true)))
      heldEvents()
    })
    expect(boardIds()).toEqual({ cards: ['a', 'b', 'c'], connections: ['a-b'] })
    act(() => {
      flushSync(() => rerender(tree(false)))
      api.getState().onConnect?.({ source: 'b', target: 'c', sourceHandle: null, targetHandle: null })
      sendNodes({ type: 'remove', id: 'a' })
    })
    expect(boardIds()).toEqual({ cards: ['b', 'c'], connections: ['b-c'] })
  })

  it('gives React Flow the zoom limit together with the fit that another Board queues', async () => {
    await openBoard()
    await act(async () => api.setState({ fitViewQueued: false, fitViewOptions: undefined }))
    const [fields] = await changedFieldsPerStep([
      () => useGraph.setState({ currentIdeaId: 'board-two', cards: [note('d', 0)], connections: [] }),
    ])
    expect(fields[fields.indexOf('fitViewQueued') + 1]).toBe('fitViewOptions')
    expect(api.getState()).toMatchObject({ fitViewQueued: true, fitViewOptions: { maxZoom: 1.5 } })
  })

  it('gives React Flow the zoom limit again each time the Fit button queues a fit', async () => {
    const { container } = await openBoard()
    const pressFit = () => act(async () =>
      container.querySelector<HTMLButtonElement>('.react-flow__controls-fitview')?.click())
    await act(async () => useGraph.setState({ cards: [], connections: [] }))
    for (const cards of [[note('d', 0)], [note('d', 0), note('e', 400)]]) {
      await pressFit()
      expect(api.getState()).toMatchObject({ fitViewQueued: true, fitViewOptions: undefined })
      await act(async () => useGraph.setState({ cards }))
      expect(api.getState()).toMatchObject({ fitViewQueued: true, fitViewOptions: { maxZoom: 1.5 } })
    }
  })
})
