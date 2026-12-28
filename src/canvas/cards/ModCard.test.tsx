// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider, useStoreApi, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useShallow } from 'zustand/react/shallow'
import { useGraph } from '../../graph/store'
import type { Card } from '../../graph/types'
import { createSeedMod } from '../../mods'
import { commitV2Mod } from '../../mods/commit'
import { clearStopNameMemory } from '../../mods/faces/settings'
import {
  activeSettings,
  hasDirtySettings,
  MOD_SETTINGS_FLUSH_EVENT,
  runBoardHistory,
  sessionFor,
} from '../../mods/faces/settingsHistory'
import type { Mod, ModKind } from '../../mods/model'
import { cloneDetached } from '../../mods/snapshot'
import { modChromeWords, modGrowWords, words } from '../../shared/words'
import { OverlayProvider, useDialogs, type DialogService } from '../../ui/overlays'
import { BottomDock } from '../BottomDock'
import { UndoControls } from '../UndoControls'
import { ModCard } from './ModCard'

const SLIDER_ID = 'mod-card'
const COUNT_ID = 'count-card'
const SWITCH_ID = 'switch-card'

function seedCard<K extends ModKind>(id: string, kind: K, title: string, x = 120): Card {
  return {
    id,
    kind: 'mod',
    blocks: [{ id: `${id}-block`, text: '' }],
    position: { x, y: 80 },
    modV2: createSeedMod(kind, {
      title,
      createId: (_, ordinal) => `${id}-part-${ordinal}`,
    }) as Mod,
  }
}

const modCard: Card = seedCard(SLIDER_ID, 'slider', 'Intensity')

function sliderOf(id = SLIDER_ID): Mod<'slider'> {
  const mod = useGraph.getState().cards.find((card) => card.id === id)?.modV2
  if (mod?.kind !== 'slider') throw new Error(`no slider Mod on ${id}`)
  return mod
}

function warmthFrame(id = SLIDER_ID): string | undefined {
  return sliderOf(id).state.items[0]?.frame
}

function depths() {
  const state = useGraph.getState()
  return { undo: state.undoStack.length, redo: state.redoStack.length }
}

function resetStore(cards: Card[], selectedId: string | null = cards[0]?.id ?? null) {
  useGraph.setState({
    cards: cards.map((card) => structuredClone(card)),
    connections: [],
    outputs: [],
    runs: [],
    intentLog: [],
    lastBoardChange: null,
    boardChangeSeq: 0,
    selection: selectedId ? { kind: 'card', id: selectedId } : null,
    selectedCardIds: selectedId ? [selectedId] : [],
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    hydrated: false,
    currentIdeaId: null,
    activeTool: 'select',
    highlightTags: [],
    activeHighlightTagId: null,
  })
}

function commitTitle(title: string, id = SLIDER_ID) {
  const card = useGraph.getState().cards.find((candidate) => candidate.id === id)
  const next = cloneDetached(card!.modV2!)
  next.title = title
  act(() => {
    expect(commitV2Mod(useGraph.getState(), id, next, 'Rename Mod')).toBe(true)
  })
}

function appRoot() {
  const root = document.createElement('div')
  root.id = 'root'
  document.body.append(root)
  return root
}

function renderCard(onModFaceGestureChange = vi.fn(), selected = true) {
  const props = {
    id: modCard.id,
    selected,
    data: { selectedCardCount: selected ? 1 : 0, onModFaceGestureChange },
  } as unknown as NodeProps
  return {
    ...render(
      <OverlayProvider>
        <ReactFlowProvider>
          <ModCard {...props} />
        </ReactFlowProvider>
      </OverlayProvider>,
      { container: appRoot() },
    ),
    onModFaceGestureChange,
  }
}

let dialogs: DialogService | null = null

function DialogProbe() {
  const service = useDialogs()
  useEffect(() => {
    dialogs = service
    return () => {
      dialogs = null
    }
  }, [service])
  return null
}

function HarnessBoard() {
  const modIds = useGraph(useShallow((state) => (
    state.cards.filter((card) => card.kind === 'mod').map((card) => card.id)
  )))
  const selection = useGraph((state) => state.selection)
  const selectedIds = useGraph((state) => state.selectedCardIds)
  return (
    <>
      <div className="harness-canvas" data-testid="canvas">
        {modIds.map((id) => {
          const selected = selectedIds.includes(id) || (selection?.kind === 'card' && selection.id === id)
          const props = {
            id,
            selected,
            data: { selectedCardCount: selectedIds.length, onModFaceGestureChange: vi.fn() },
          } as unknown as NodeProps
          return (
            <div key={id} data-testid={`node-${id}`} className="react-flow__node">
              <ModCard {...props} />
            </div>
          )
        })}
      </div>
      <BottomDock />
      <UndoControls />
      <DialogProbe />
    </>
  )
}

function renderBoard() {
  return render(
    <OverlayProvider>
      <ReactFlowProvider>
        <HarnessBoard />
      </ReactFlowProvider>
    </OverlayProvider>,
    { container: appRoot() },
  )
}

const node = (id: string) => screen.getByTestId(`node-${id}`)
const dockUndo = () => screen.getByRole('button', { name: words.undo })
const dockRedo = () => screen.getByRole('button', { name: words.redo })
const settingsDialog = () => screen.getByRole('dialog', { name: modChromeWords.settings })
const settingsBody = () => settingsDialog().querySelector<HTMLElement>('.mod-settings-body')!
const prose = (name = 'Warmth prompt') => within(settingsDialog()).getByRole('textbox', { name })

async function openSettings(user: ReturnType<typeof userEvent.setup>, id = SLIDER_ID) {
  await user.click(within(node(id)).getByRole('button', { name: modChromeWords.settings }))
  return settingsDialog()
}

function placeCaret(target: Node, offset: number) {
  const range = document.createRange()
  range.setStart(target, offset)
  range.collapse(true)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

function firstText(editor: HTMLElement): Text {
  const text = Array.from(editor.childNodes).find((child): child is Text => child.nodeType === Node.TEXT_NODE)
  if (!text) throw new Error('editor has no text node')
  return text
}

function nativeEdit(editor: HTMLElement, mutate: (text: Text) => number, inputType = 'insertText', data: string | null = null) {
  act(() => {
    if (document.activeElement !== editor) editor.focus()
    const text = firstText(editor)
    editor.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data }))
    const caret = mutate(text)
    placeCaret(text, caret)
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType, data }))
  })
}

function typePrefix(editor: HTMLElement, prefix: string) {
  nativeEdit(editor, (text) => {
    text.data = prefix + text.data
    return prefix.length
  }, 'insertText', prefix)
}

function removePrefix(editor: HTMLElement, prefix: string, inputType = 'deleteContentBackward') {
  nativeEdit(editor, (text) => {
    if (!text.data.startsWith(prefix)) throw new Error(`"${text.data}" lacks "${prefix}"`)
    text.data = text.data.slice(prefix.length)
    return 0
  }, inputType)
}

function key(target: Element, init: KeyboardEventInit): boolean {
  let notPrevented = true
  act(() => {
    notPrevented = fireEvent.keyDown(target, init)
  })
  return notPrevented
}

function rect(left: number, top: number, right: number, bottom: number): DOMRect {
  return {
    x: left, y: top, left, top, right, bottom, width: right - left, height: bottom - top,
    toJSON: () => ({}),
  } as DOMRect
}

function mockViewport(width: number, height: number) {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width)
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height)
}

function layerOf(dialog: HTMLElement) {
  return dialog.closest<HTMLElement>('.e-popover')!
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  cleanup()
  document.body.replaceChildren()
  clearStopNameMemory()
  delete document.documentElement.dataset.reducedMotion
})

describe('production v2 Mod card', () => {
  beforeEach(() => resetStore([modCard]))

  it('mounts the registered imperative face', () => {
    const { container } = renderCard()

    expect(container.querySelector('.mod-face-host')).toHaveAttribute('data-mod-face-kind', 'slider')
  })

  it('keeps unselected chrome closed and lets the first click bubble to Board selection', async () => {
    const user = userEvent.setup()
    const { container } = renderCard(vi.fn(), false)
    const card = container.querySelector('.card')!
    const bubbled = vi.fn()
    card.addEventListener('click', bubbled)

    await user.click(screen.getByRole('button', { name: modChromeWords.settings }))
    await user.click(screen.getByRole('button', { name: modChromeWords.context }))
    await user.click(screen.getByRole('button', { name: modChromeWords.colour }))

    expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: modChromeWords.context })).not.toBeInTheDocument()
    expect(bubbled).toHaveBeenCalledTimes(3)
    expect(useGraph.getState().undoStack).toHaveLength(0)
  })

  it('commits an inline title rename as one undoable Mod change', async () => {
    const user = userEvent.setup()
    renderCard()

    await user.click(screen.getByRole('button', { name: modChromeWords.title }))
    const editor = screen.getByRole('textbox', { name: modChromeWords.title })
    await user.clear(editor)
    await user.type(editor, 'Precision')
    await user.keyboard('{Enter}')

    expect(useGraph.getState().cards[0]?.modV2?.title).toBe('Precision')
    expect(useGraph.getState().undoStack).toHaveLength(1)
  })

  it('cancels an inline title rename on Escape without creating undo history', async () => {
    const user = userEvent.setup()
    renderCard()

    await user.click(screen.getByRole('button', { name: modChromeWords.title }))
    const editor = screen.getByRole('textbox', { name: modChromeWords.title })
    await user.clear(editor)
    await user.type(editor, 'Discard me')
    await user.keyboard('{Escape}')

    expect(useGraph.getState().cards[0]?.modV2?.title).toBe('Intensity')
    expect(useGraph.getState().undoStack).toHaveLength(0)
    expect(screen.getByRole('button', { name: modChromeWords.title })).toHaveTextContent('Intensity')
  })

  it('shows a read-only AI context and hands off to Settings with Edit prompts', async () => {
    const user = userEvent.setup()
    renderCard()

    await user.click(screen.getByRole('button', { name: modChromeWords.context }))
    const context = screen.getByRole('dialog', { name: modChromeWords.context })
    expect(within(context).getByRole('heading', { name: 'AI context' })).toBeInTheDocument()
    expect(within(context).getByRole('region', { name: 'AI guide' })).toBeInTheDocument()
    expect(context).not.toHaveTextContent('Sends to AI')
    expect(context).not.toHaveTextContent('How AI reads it')
    expect(within(context).queryByRole('textbox')).toBeNull()
    expect(context.querySelectorAll('li').length).toBeGreaterThan(0)

    await user.click(within(context).getByRole('button', { name: 'Edit prompts' }))
    const settings = await screen.findByRole('dialog', { name: modChromeWords.settings })
    expect(within(settings).getByRole('textbox', { name: 'Warmth prompt' })).toHaveFocus()
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.context })).toBeNull()
    })
    expect(screen.getByRole('dialog', { name: modChromeWords.settings })).toBeInTheDocument()
  })

  it('opens Settings straight to the expanded AI guide from Edit AI guide', async () => {
    const user = userEvent.setup()
    renderCard()

    await user.click(screen.getByRole('button', { name: modChromeWords.context }))
    const context = screen.getByRole('dialog', { name: modChromeWords.context })
    expect(within(context).getByRole('button', { name: 'Edit AI guide' })).toHaveTextContent('Edit guide')
    await user.click(within(context).getByRole('button', { name: 'Edit AI guide' }))
    const settings = await screen.findByRole('dialog', { name: modChromeWords.settings })
    const trigger = within(settings).getByRole('button', { name: 'AI guide' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(within(settings).getByRole('region', { name: 'AI guide' })).toBeVisible()
    expect(within(settings).getByRole('textbox', { name: 'AI guide' })).toHaveFocus()
    expect(within(settings).queryByRole('button', { name: 'Reset AI guide' })).toBeNull()
    expect(settings).not.toHaveTextContent('Default')
  })

  it('opens Settings with the guide collapsed, and its disclosure toggles only the guide', async () => {
    const user = userEvent.setup()
    renderCard()

    const settings = await openSettingsAlone(user)
    const trigger = within(settings).getByRole('button', { name: 'AI guide' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(settings.querySelector(`#${trigger.getAttribute('aria-controls')}`)).not.toBeVisible()
    expect(settings.querySelectorAll('[aria-expanded]')).toHaveLength(1)

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(within(settings).getByRole('textbox', { name: 'AI guide' })).toBeVisible()
    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(useGraph.getState().undoStack).toHaveLength(0)
    expect(settings).toBeInTheDocument()
  })

  it('mounts definition-owned settings with the Mod accent and commits one undo step per stop change', async () => {
    const user = userEvent.setup()
    renderCard()

    const dialog = await openSettingsAlone(user)
    expect(dialog.style.getPropertyValue('--e-mod-face-accent')).not.toBe('')
    expect(within(dialog).queryByRole('textbox', { name: 'Name' })).toBeNull()
    const stops = within(dialog).getByRole('group', { name: 'Stops' })
    expect(within(stops).getByRole('button', { name: 'Fewer stops' })).toBeDisabled()
    expect(stops).toHaveTextContent('Smooth')
    const more = () => within(dialog).getByRole('button', { name: 'More stops' })
    expect(dialog.querySelector('.mod-settings-stops')).not.toBeVisible()

    await user.click(more())
    expect(stops).toHaveTextContent('3')
    expect(dialog.querySelector('.mod-settings-stops')).toBeVisible()
    expect(within(dialog).getAllByRole('textbox', { name: /^Stop label at / }).map((input) => input.getAttribute('aria-label')))
      .toEqual(['Stop label at 0%', 'Stop label at 50%', 'Stop label at 100%'])
    expect(more()).toHaveFocus()
    await user.click(more())
    expect(stops).toHaveTextContent('4')

    const committed = sliderOf()
    expect(committed.state.steps).toBe(3)
    expect(committed.state.stops).toHaveLength(4)
    expect(useGraph.getState().undoStack).toHaveLength(2)
  })

  it('commits an unsaved prompt once when an outside press closes Settings', async () => {
    const user = userEvent.setup()
    renderCard()

    await openSettingsAlone(user)
    const prompt = prose()
    expect(prompt).toHaveFocus()
    expect(prompt).toHaveTextContent('WARMTH: 62 out of 100.')
    typePrefix(prompt, 'Keep ')
    expect(prompt).toHaveAttribute('data-mode', 'custom')
    expect(useGraph.getState().undoStack).toHaveLength(0)

    fireEvent.pointerDown(document.body)
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
    expect(warmthFrame()).not.toContain('62%')
    expect(useGraph.getState().undoStack).toHaveLength(1)
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })
    expect(useGraph.getState().undoStack).toHaveLength(1)
  })

  it('discards the unsaved prompt when Escape closes Settings and returns focus to the gear', async () => {
    const user = userEvent.setup()
    renderCard()

    await openSettingsAlone(user)
    typePrefix(prose(), 'Throw this away. ')
    await user.keyboard('{Escape}')

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })
    expect(warmthFrame()).toBe('')
    expect(useGraph.getState().undoStack).toHaveLength(0)
    expect(screen.getByRole('button', { name: modChromeWords.settings })).toHaveFocus()
  })

  it('keeps the actual gear as the dialog trigger', async () => {
    const user = userEvent.setup()
    renderCard()

    const gear = screen.getByRole('button', { name: modChromeWords.settings })
    expect(gear).toHaveAttribute('aria-haspopup', 'dialog')
    expect(gear).toHaveAttribute('aria-expanded', 'false')
    const dialog = await openSettingsAlone(user)
    expect(gear).toHaveAttribute('aria-expanded', 'true')
    expect(gear.getAttribute('aria-controls')).toBe(layerOf(dialog).id)
  })
})

async function openSettingsAlone(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: modChromeWords.settings }))
  return settingsDialog()
}

describe('Mod popover placement', () => {
  beforeEach(() => resetStore([modCard]))

  function placeCard(container: HTMLElement, card: DOMRect, button: DOMRect) {
    const shell = container.querySelector<HTMLElement>('.card.mod')!
    vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(card)
    for (const name of [modChromeWords.context, modChromeWords.settings]) {
      vi.spyOn(screen.getByRole('button', { name }), 'getBoundingClientRect').mockReturnValue(button)
    }
  }

  function sheetHeight(height: number) {
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight')!
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(function (this: Element) {
      if (this.classList.contains('mod-settings-popover')) return height
      return original.get!.call(this) as number
    })
  }

  function position(layer: HTMLElement) {
    return {
      side: layer.getAttribute('data-side'),
      left: Number.parseFloat(layer.style.left),
      top: Number.parseFloat(layer.style.top),
    }
  }

  it('docks Settings to the right of the Card from Card geometry, not the gear', async () => {
    const user = userEvent.setup()
    mockViewport(1200, 900)
    sheetHeight(320)
    const { container } = renderCard()
    placeCard(container, rect(200, 120, 500, 450), rect(470, 790, 496, 812))

    const dialog = await openSettingsAlone(user)
    const layer = layerOf(dialog)
    expect(position(layer)).toEqual({ side: 'right', left: 508, top: 120 })
    expect(layer).toHaveAttribute('data-fixed-width')
    expect(layer.style.width).toBe('344px')
    expect(Number.parseFloat(layer.style.maxHeight)).toBe(900 - 100 - 12)
  })

  it('docks Settings to the left when the right side has no room', async () => {
    const user = userEvent.setup()
    mockViewport(1200, 900)
    sheetHeight(320)
    const { container } = renderCard()
    placeCard(container, rect(550, 620, 850, 770), rect(820, 626, 846, 648))

    const layer = layerOf(await openSettingsAlone(user))
    expect(position(layer)).toEqual({ side: 'left', left: 198, top: 480 })
  })

  it('falls back above or below only when neither side fits', async () => {
    const user = userEvent.setup()
    mockViewport(1200, 900)
    sheetHeight(320)
    const { container } = renderCard()
    placeCard(container, rect(200, 550, 1000, 780), rect(970, 556, 996, 578))

    const layer = layerOf(await openSettingsAlone(user))
    expect(position(layer)).toEqual({ side: 'top', left: 200, top: 222 })
  })

  it('falls back below a wide Card when below has more room', async () => {
    const user = userEvent.setup()
    mockViewport(1200, 900)
    sheetHeight(320)
    const { container } = renderCard()
    placeCard(container, rect(200, 150, 1000, 350), rect(970, 156, 996, 178))

    const layer = layerOf(await openSettingsAlone(user))
    expect(position(layer)).toEqual({ side: 'bottom', left: 200, top: 358 })
    expect(layer.style.width).toBe('344px')
  })

  it('narrows Settings beside a Pad-sized Card in a 960x600 window instead of covering it', async () => {
    const user = userEvent.setup()
    mockViewport(960, 600)
    sheetHeight(320)
    const { container } = renderCard()
    const card = rect(280, 144, 680, 456)
    placeCard(container, card, rect(650, 150, 674, 174))

    const layer = layerOf(await openSettingsAlone(user))
    expect(position(layer)).toEqual({ side: 'right', left: 688, top: 144 })
    expect(layer.style.width).toBe('260px')
    const sheetLeft = Number.parseFloat(layer.style.left)
    expect(sheetLeft).toBeGreaterThanOrEqual(card.right)
    expect(sheetLeft + Number.parseFloat(layer.style.width)).toBeLessThanOrEqual(960 - 12)
  })

  type Camera = Readonly<{ x: number; y: number; zoom: number }>

  function renderCardWithCamera(start: Camera, card: DOMRect, origin = { left: 0, top: 0 }) {
    const camera: { api?: ReturnType<typeof useStoreApi> } = {}
    function CameraProbe() {
      camera.api = useStoreApi()
      return null
    }
    const props = {
      id: modCard.id,
      selected: true,
      data: { selectedCardCount: 1, onModFaceGestureChange: vi.fn() },
    } as unknown as NodeProps
    const rendered = render(
      <OverlayProvider>
        <ReactFlowProvider>
          <CameraProbe />
          <ModCard {...props} />
        </ReactFlowProvider>
      </OverlayProvider>,
      { container: appRoot() },
    )
    const shell = rendered.container.querySelector<HTMLElement>('.card.mod')!
    vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(card)
    vi.spyOn(screen.getByRole('button', { name: modChromeWords.settings }), 'getBoundingClientRect')
      .mockReturnValue(rect(card.right - 30, card.top + 6, card.right - 6, card.top + 30))
    const moves: Array<Readonly<{ to: Camera; duration: number | undefined }>> = []
    const setViewport = vi.fn((to: Camera, options?: { duration?: number }) => {
      moves.push({ to, duration: options?.duration })
      const place = (screen: number, from: number, offset: number, nextOffset: number) =>
        from + nextOffset + ((screen - from - offset) * to.zoom) / start.zoom
      vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue(rect(
        place(card.left, origin.left, start.x, to.x),
        place(card.top, origin.top, start.y, to.y),
        place(card.right, origin.left, start.x, to.x),
        place(card.bottom, origin.top, start.y, to.y),
      ))
      return Promise.resolve()
    })
    act(() => camera.api!.setState({
      transform: [start.x, start.y, start.zoom],
      panZoom: { setViewport } as never,
    }))
    return { ...rendered, moves }
  }

  it('pans a zoomed, centred Pad so Settings opens beside it at full width', async () => {
    const user = userEvent.setup()
    mockViewport(960, 600)
    sheetHeight(320)
    const { moves } = renderCardWithCamera({ x: 50, y: 20, zoom: 1.25 }, rect(230, 105, 730, 495))

    const layer = layerOf(await openSettingsAlone(user))
    expect(moves).toEqual([{ to: { x: -84, y: 20, zoom: 1.25 }, duration: 180 }])
    expect(position(layer)).toEqual({ side: 'right', left: 604, top: 105 })
    expect(layer.style.width).toBe('344px')
  })

  for (const [viewportWidth, viewportHeight, zoom] of [[960, 600, 1.5], [960, 420, 1.5], [1200, 400, 2]] as const) {
    it(`pans a centred Pad at ${viewportWidth}x${viewportHeight} and ${zoom * 100}% so Settings never covers it`, async () => {
      const user = userEvent.setup()
      mockViewport(viewportWidth, viewportHeight)
      sheetHeight(320)
      const width = 400 * zoom
      const height = 312 * zoom
      const left = (viewportWidth - width) / 2
      const top = (viewportHeight - height) / 2
      const { moves } = renderCardWithCamera({ x: 0, y: 0, zoom }, rect(left, top, left + width, top + height))

      const layer = layerOf(await openSettingsAlone(user))
      expect(moves).toHaveLength(1)
      expect(moves[0]!.to.zoom).toBe(zoom)
      expect(moves[0]!.to.y).toBe(0)
      const cardRight = left + moves[0]!.to.x + width
      const sheetLeft = Number.parseFloat(layer.style.left)
      expect(layer).toHaveAttribute('data-side', 'right')
      expect(sheetLeft).toBeGreaterThanOrEqual(cardRight)
      expect(Number.parseFloat(layer.style.width)).toBeGreaterThanOrEqual(256)
      expect(sheetLeft + Number.parseFloat(layer.style.width)).toBeLessThanOrEqual(viewportWidth - 12)
    })
  }

  it('zooms out a Card too wide for the window, measured from the Board origin, with no motion when reduced', async () => {
    const user = userEvent.setup()
    document.documentElement.dataset.reducedMotion = 'true'
    mockViewport(960, 600)
    sheetHeight(320)
    const { moves } = renderCardWithCamera(
      { x: -100, y: -50, zoom: 2 },
      rect(80, -12, 880, 612),
      { left: 40, top: 30 },
    )
    const root = document.getElementById('root')!
    root.classList.add('react-flow')
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(rect(40, 30, 1000, 630))

    const layer = layerOf(await openSettingsAlone(user))
    expect(moves).toHaveLength(1)
    const [{ to, duration }] = moves as [(typeof moves)[number]]
    expect(duration).toBe(0)
    expect(to.zoom).toBeCloseTo(1.68)
    expect(to.x).toBeCloseTo(-145.6)
    expect(to.y).toBeCloseTo(-48.72)
    expect(position(layer)).toMatchObject({ side: 'right', left: 692 })
    expect(layer.style.width).toBe('256px')
  })

  it('leaves the Board alone when Settings already has a clean place', async () => {
    const user = userEvent.setup()
    mockViewport(960, 600)
    sheetHeight(320)
    const { moves } = renderCardWithCamera({ x: 0, y: 0, zoom: 1 }, rect(280, 144, 680, 456))

    const layer = layerOf(await openSettingsAlone(user))
    expect(moves).toEqual([])
    expect(position(layer)).toEqual({ side: 'right', left: 688, top: 144 })
  })

  it('leaves the Board alone when the reframe would move it less than half a pixel', async () => {
    const user = userEvent.setup()
    mockViewport(960, 600)
    sheetHeight(320)
    const { moves } = renderCardWithCamera({ x: 0, y: 0, zoom: 1 }, rect(12.2, 56, 684.2, 380))

    const layer = layerOf(await openSettingsAlone(user))
    expect(moves).toEqual([])
    expect(position(layer)).toMatchObject({ side: 'right', left: 692 })
    expect(layer.style.width).toBe('256px')
  })

  function resizeWindow(width: number, height: number, times = 1) {
    mockViewport(width, height)
    act(() => {
      for (let count = 0; count < times; count += 1) window.dispatchEvent(new Event('resize'))
    })
  }

  for (const reduced of [false, true]) {
    it(`makes room immediately with zero transient overlap when the window narrows under an open sheet${reduced ? ', with reduced motion on' : ''}`, async () => {
      const user = userEvent.setup()
      if (reduced) document.documentElement.dataset.reducedMotion = 'true'
      mockViewport(1280, 600)
      sheetHeight(320)
      const { moves, container } = renderCardWithCamera({ x: 0, y: 0, zoom: 1 }, rect(20, 56, 939, 500))
      const layer = layerOf(await openSettingsAlone(user))
      expect(moves).toEqual([])
      expect(position(layer)).toEqual({ side: 'right', left: 947, top: 56 })
      expect(layer.style.width).toBe('321px')

      resizeWindow(960, 600, 3)
      expect(moves).toHaveLength(1)
      const [{ to, duration }] = moves as [(typeof moves)[number]]
      expect(duration).toBe(0)
      const scale = 672 / 919
      expect(to.zoom).toBeCloseTo(scale)
      expect(to.x).toBeCloseTo(12 - 20 * scale)
      expect(to.y).toBeCloseTo(56 - 56 * scale)
      expect(position(layer)).toEqual({ side: 'right', left: 692, top: 56 })
      expect(layer.style.width).toBe('256px')

      resizeWindow(960, 600)
      expect(moves).toHaveLength(1)
      const pad = container.querySelector<HTMLElement>('.card.mod')!.getBoundingClientRect()
      expect(pad.left).toBeCloseTo(12)
      expect(pad.right).toBeCloseTo(684)
      expect(Number.parseFloat(layer.style.left)).toBeGreaterThanOrEqual(pad.right)
    })
  }

  it('stops making room once Settings closes', async () => {
    const user = userEvent.setup()
    mockViewport(1280, 600)
    sheetHeight(320)
    const { moves } = renderCardWithCamera({ x: 0, y: 0, zoom: 1 }, rect(20, 56, 939, 500))
    await openSettingsAlone(user)
    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })

    resizeWindow(900, 600)
    expect(moves).toEqual([])
  })

  it('makes the Settings sheet a keyboard stop so its scroll works without a pointer', async () => {
    const user = userEvent.setup()
    renderCard()
    const dialog = await openSettingsAlone(user)
    expect(dialog).toHaveAttribute('tabindex', '0')
    act(() => dialog.focus())
    expect(dialog).toHaveFocus()
  })

  it('keeps Context above the gear near the dock while Settings goes beside the Card', async () => {
    const user = userEvent.setup()
    mockViewport(1200, 900)
    const { container } = renderCard()
    placeCard(container, rect(560, 600, 860, 812), rect(600, 790, 626, 812))

    await user.click(screen.getByRole('button', { name: modChromeWords.context }))
    const context = screen.getByRole('dialog', { name: modChromeWords.context })
    expect(layerOf(context)).toHaveAttribute('data-side', 'top')

    await user.click(within(context).getByRole('button', { name: 'Edit prompts' }))
    const settings = await screen.findByRole('dialog', { name: modChromeWords.settings })
    expect(layerOf(settings)).toHaveAttribute('data-side', 'left')
    expect(settings.style.maxHeight).toBe('')
  })
})

describe('Mod Settings and Board history', () => {
  beforeEach(() => resetStore([modCard]))

  it('lets dock Undo take back an uncommitted prompt on a fresh Board, and Redo bring it back', async () => {
    const user = userEvent.setup()
    renderBoard()
    expect(dockUndo()).toBeDisabled()
    expect(dockRedo()).toBeDisabled()

    await openSettings(user)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')
    expect(hasDirtySettings()).toBe(true)
    expect(dockUndo()).toBeEnabled()
    expect(depths()).toEqual({ undo: 0, redo: 0 })

    await user.click(dockUndo())
    expect(warmthFrame()).toBe('')
    expect(depths()).toEqual({ undo: 0, redo: 1 })
    expect(prompt.isConnected).toBe(true)
    expect(prompt).toHaveFocus()
    expect(prompt).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(prompt).toHaveAttribute('data-mode', 'automatic')
    expect(hasDirtySettings()).toBe(false)
    expect(useGraph.getState().selectedCardIds).toEqual([SLIDER_ID])
    expect(useGraph.getState().selection).toEqual({ kind: 'card', id: SLIDER_ID })
    expect(within(node(SLIDER_ID)).getByRole('slider', { name: 'WARMTH slider' }))
      .toHaveAttribute('aria-disabled', 'false')
    expect(settingsDialog()).toBeInTheDocument()
    expect(dockUndo()).toBeDisabled()
    expect(dockRedo()).toBeEnabled()

    await user.click(dockRedo())
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
    expect(depths()).toEqual({ undo: 1, redo: 0 })
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    expect(prompt).toHaveAttribute('data-mode', 'custom')
    expect(hasDirtySettings()).toBe(false)
    expect(settingsDialog()).toBeInTheDocument()

    act(() => prompt.blur())
    expect(depths()).toEqual({ undo: 1, redo: 0 })
  })

  it('discards a dirty draft on dock Redo, never writing it, and the next blur is silent', async () => {
    const user = userEvent.setup()
    renderBoard()

    await openSettings(user)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')
    await user.click(dockUndo())
    expect(depths()).toEqual({ undo: 0, redo: 1 })

    typePrefix(prompt, 'Drop ')
    expect(hasDirtySettings()).toBe(true)
    const frames: Array<string | undefined> = []
    const unsubscribe = useGraph.subscribe(() => frames.push(warmthFrame()))
    await user.click(dockRedo())
    unsubscribe()

    expect(frames).not.toContain('Drop WARMTH: {value}.')
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
    expect(depths()).toEqual({ undo: 1, redo: 0 })
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    expect(hasDirtySettings()).toBe(false)

    act(() => prompt.blur())
    expect(depths()).toEqual({ undo: 1, redo: 0 })
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
  })

  it('flushes over an existing stack and undoes only the new entry', async () => {
    const user = userEvent.setup()
    commitTitle('Earlier')
    renderBoard()

    await openSettings(user)
    typePrefix(prose(), 'Keep ')
    await user.click(dockUndo())

    expect(depths()).toEqual({ undo: 1, redo: 1 })
    expect(sliderOf().title).toBe('Earlier')
    expect(warmthFrame()).toBe('')

    await user.click(dockUndo())
    expect(depths()).toEqual({ undo: 0, redo: 2 })
    expect(sliderOf().title).toBe('Intensity')
    expect(settingsDialog()).toBeInTheDocument()
  })

  it('restores focus and scroll across clean dock Undo and Redo after a stop change', async () => {
    const user = userEvent.setup()
    renderBoard()

    const dialog = await openSettings(user)
    const more = within(dialog).getByRole('button', { name: 'More stops' })
    await user.click(more)
    expect(sliderOf().state.steps).toBe(2)
    expect(sliderOf().state.items.map((item) => item.v)).toEqual([50, 50])
    expect(more).toHaveFocus()

    Object.defineProperty(dialog, 'scrollHeight', { configurable: true, value: 600 })
    Object.defineProperty(dialog, 'clientHeight', { configurable: true, value: 200 })
    dialog.scrollTop = 40

    await user.click(dockUndo())
    expect(sliderOf().state.steps).toBe(0)
    expect(sliderOf().state.items.map((item) => item.v)).toEqual([62, 35])
    expect(depths()).toEqual({ undo: 0, redo: 1 })
    expect(within(dialog).getByRole('group', { name: 'Stops' })).toHaveTextContent('Smooth')
    expect(within(dialog).queryAllByRole('textbox', { name: /^Stop label at / })).toHaveLength(0)
    expect(more).toHaveFocus()
    expect(dialog.scrollTop).toBe(40)

    await user.click(dockRedo())
    expect(sliderOf().state.steps).toBe(2)
    expect(depths()).toEqual({ undo: 1, redo: 0 })
    expect(within(dialog).getAllByRole('textbox', { name: /^Stop label at / })).toHaveLength(3)
    expect(more).toHaveFocus()
    expect(dialog.scrollTop).toBe(40)
  })

  it('restores order and grip focus across clean dock Undo after a keyboard move', async () => {
    const user = userEvent.setup()
    renderBoard()

    const dialog = await openSettings(user)
    const grip = within(dialog).getByRole('button', { name: 'Move Warmth, 1 of 2' })
    act(() => grip.focus())
    await user.keyboard('{ArrowDown}')
    expect(sliderOf().state.items.map((item) => item.label)).toEqual(['FORMALITY', 'WARMTH'])
    expect(within(dialog).getByRole('button', { name: 'Move Warmth, 2 of 2' })).toHaveFocus()
    expect(dialog.querySelector('.mod-settings-status')).toHaveTextContent('Moved Warmth to 2 of 2.')

    await user.click(dockUndo())
    expect(sliderOf().state.items.map((item) => item.label)).toEqual(['WARMTH', 'FORMALITY'])
    expect(within(dialog).getByRole('button', { name: 'Move Warmth, 1 of 2' })).toHaveFocus()
    expect(depths()).toEqual({ undo: 0, redo: 1 })
  })

  it('keeps the sheet open with its text when the flush before Undo is refused', async () => {
    const user = userEvent.setup()
    commitTitle('Earlier')
    renderBoard()

    await openSettings(user)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')
    const original = useGraph.getState().commit
    act(() => useGraph.setState({ commit: (() => ({ changed: false })) as unknown as typeof original }))
    try {
      await user.click(dockUndo())
    } finally {
      act(() => useGraph.setState({ commit: original }))
    }

    expect(warmthFrame()).toBe('')
    expect(sliderOf().title).toBe('Earlier')
    expect(depths()).toEqual({ undo: 1, redo: 0 })
    expect(settingsDialog()).toBeInTheDocument()
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    expect(hasDirtySettings()).toBe(true)
    const failure = within(settingsDialog()).getByRole('alert')
    expect(failure).toHaveTextContent("Couldn't save changes.")
    expect(within(failure).getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(within(failure).getByRole('button', { name: 'Discard' })).toBeEnabled()

    await user.click(dockUndo())
    expect(depths()).toEqual({ undo: 1, redo: 1 })
    expect(warmthFrame()).toBe('')
    expect(sliderOf().title).toBe('Earlier')
  })

  it('dock Redo never throws away a refused save; focus goes to Retry', async () => {
    const user = userEvent.setup()
    commitTitle('Earlier')
    renderBoard()
    await user.click(dockUndo())
    expect(depths()).toEqual({ undo: 0, redo: 1 })

    await openSettings(user)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')
    const original = useGraph.getState().commit
    act(() => useGraph.setState({ commit: (() => ({ changed: false })) as unknown as typeof original }))
    try {
      await user.click(dockUndo())
    } finally {
      act(() => useGraph.setState({ commit: original }))
    }
    const failure = within(settingsDialog()).getByRole('alert')
    expect(failure).toBeVisible()

    await user.click(dockRedo())
    expect(depths()).toEqual({ undo: 0, redo: 1 })
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    expect(hasDirtySettings()).toBe(true)
    expect(failure).toBeVisible()
    expect(within(failure).getByRole('button', { name: 'Retry' })).toHaveFocus()

    await user.click(within(failure).getByRole('button', { name: 'Retry' }))
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
    expect(failure).not.toBeVisible()
  })

  it('keeps a refused sheet open through an outside press, then closes once Retry lands', async () => {
    const user = userEvent.setup()
    renderBoard()
    await openSettings(user)
    typePrefix(prose(), 'Keep ')
    const original = useGraph.getState().commit
    act(() => useGraph.setState({ commit: (() => ({ changed: false })) as unknown as typeof original }))
    try {
      await user.click(dockUndo())
    } finally {
      act(() => useGraph.setState({ commit: original }))
    }
    await user.click(document.body)
    expect(settingsDialog()).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(settingsDialog()).toBeInTheDocument()
    expect(within(settingsDialog()).getByRole('button', { name: 'Retry' })).toHaveFocus()
  })

  it('shows the undone Mod in the sheet before React renders again', async () => {
    const user = userEvent.setup()
    renderBoard()
    await openSettings(user)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')

    act(() => {
      runBoardHistory('undo', useGraph.getState())
      expect(warmthFrame()).toBe('')
      expect(prompt).toHaveTextContent('WARMTH: 62 out of 100.')
      expect(prompt).toHaveAttribute('data-mode', 'automatic')
      expect(hasDirtySettings()).toBe(false)
    })
    expect(depths()).toEqual({ undo: 0, redo: 1 })

    act(() => {
      runBoardHistory('redo', useGraph.getState())
      expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
      expect(prompt).toHaveAttribute('data-mode', 'custom')
    })
    expect(depths()).toEqual({ undo: 1, redo: 0 })
  })

  it('retires a closing sheet from history at once, before its exit fade renders', async () => {
    const user = userEvent.setup()
    commitTitle('Earlier')
    renderBoard()
    await openSettings(user)
    const root = settingsBody()
    typePrefix(prose(), 'Keep ')

    act(() => {
      fireEvent.pointerDown(screen.getByTestId('canvas'))
      expect(depths()).toEqual({ undo: 2, redo: 0 })
      expect(root).not.toHaveAttribute('data-mod-settings-open')
      expect(activeSettings()).toBeUndefined()
      expect(hasDirtySettings()).toBe(false)
      runBoardHistory('undo', useGraph.getState())
    })
    expect(depths()).toEqual({ undo: 1, redo: 1 })
    expect(warmthFrame()).toBe('')
    expect(sliderOf().title).toBe('Earlier')
  })

  it('unmounts the Card once when Undo removes it, without flushing, and Redo does not reopen it', async () => {
    const user = userEvent.setup()
    resetStore([], null)
    renderBoard()

    let id = ''
    act(() => {
      id = useGraph.getState().addCard('mod', { x: 100, y: 100 })
      useGraph.setState({ selection: { kind: 'card', id }, selectedCardIds: [id] })
    })
    expect(depths()).toEqual({ undo: 1, redo: 0 })

    await openSettings(user, id)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')
    const root = settingsBody()
    const flushes = vi.fn()
    root.addEventListener(MOD_SETTINGS_FLUSH_EVENT, flushes)

    await user.click(dockUndo())
    expect(flushes).toHaveBeenCalledTimes(1)
    expect(depths()).toEqual({ undo: 1, redo: 1 })
    expect(prompt).toHaveTextContent('WARMTH: 62 out of 100.')

    await user.click(dockUndo())
    expect(depths()).toEqual({ undo: 0, redo: 2 })
    expect(useGraph.getState().cards).toHaveLength(0)
    expect(screen.queryByTestId(`node-${id}`)).toBeNull()
    expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    expect(document.querySelectorAll('.mod-settings-body')).toHaveLength(0)
    expect(flushes).toHaveBeenCalledTimes(2)
    expect(sessionFor(root)).toBeUndefined()
    expect(activeSettings()).toBeUndefined()
    expect(hasDirtySettings()).toBe(false)
    expect(useGraph.getState().selectedCardIds).toEqual([])
    expect(useGraph.getState().selection).toBeNull()

    await user.click(dockRedo())
    expect(useGraph.getState().cards).toHaveLength(1)
    expect(screen.getByTestId(`node-${id}`)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    const recreated = useGraph.getState().cards[0]?.modV2
    expect(recreated?.kind === 'slider' && recreated.state.items[0]?.frame).toBe('')
    expect(depths()).toEqual({ undo: 1, redo: 1 })
  })
})

type Shortcut = Readonly<{ label: string; init: KeyboardEventInit; direction: 'undo' | 'redo' }>

const SHORTCUTS: readonly Shortcut[] = [
  { label: 'Ctrl+Z', init: { key: 'z', ctrlKey: true }, direction: 'undo' },
  { label: 'Meta+Z', init: { key: 'z', metaKey: true }, direction: 'undo' },
  { label: 'Shift+Meta+Z', init: { key: 'Z', metaKey: true, shiftKey: true }, direction: 'redo' },
  { label: 'Ctrl+Y', init: { key: 'y', ctrlKey: true }, direction: 'redo' },
  { label: 'Meta+Z', init: { key: 'z', metaKey: true }, direction: 'undo' },
  { label: 'Meta+Y', init: { key: 'y', metaKey: true }, direction: 'redo' },
]

function expectOneActionPerShortcut(target: () => Element) {
  let expected = depths()
  for (const shortcut of SHORTCUTS) {
    const notPrevented = key(target(), shortcut.init)
    expected = shortcut.direction === 'undo'
      ? { undo: expected.undo - 1, redo: expected.redo + 1 }
      : { undo: expected.undo + 1, redo: expected.redo - 1 }
    expect({ shortcut: shortcut.label, prevented: !notPrevented, ...depths() })
      .toEqual({ shortcut: shortcut.label, prevented: true, ...expected })
  }
}

describe('history shortcuts inside an open Mod sheet', () => {
  beforeEach(() => {
    const sliderWithCustom = structuredClone(modCard)
    const mod = sliderWithCustom.modV2!
    if (mod.kind === 'slider') mod.state.items[1]!.frame = 'Stay formal at {value}.'
    resetStore([sliderWithCustom, seedCard(COUNT_ID, 'count', 'Depth', 520)], SLIDER_ID)
    commitTitle('First')
    commitTitle('Second')
  })

  const targets: ReadonlyArray<Readonly<{
    name: string
    card?: string
    find: (dialog: HTMLElement) => HTMLElement
    prepare?: (dialog: HTMLElement, user: ReturnType<typeof userEvent.setup>) => Promise<void>
  }>> = [
    { name: 'clean title', find: (dialog) => within(dialog).getByRole('textbox', { name: 'Warmth title' }) },
    { name: 'clean prose', find: (dialog) => within(dialog).getByRole('textbox', { name: 'Warmth prompt' }) },
    {
      name: 'clean guide',
      find: (dialog) => within(dialog).getByRole('textbox', { name: 'AI guide' }),
      prepare: async (dialog, user) => {
        await user.click(within(dialog).getByRole('button', { name: 'AI guide' }))
      },
    },
    { name: 'step key', find: (dialog) => within(dialog).getByRole('button', { name: 'More stops' }) },
    { name: 'grip', find: (dialog) => within(dialog).getByRole('button', { name: /^Move Warmth, / }) },
    { name: 'disclosure', find: (dialog) => within(dialog).getByRole('button', { name: 'AI guide' }) },
    { name: 'Reset', find: (dialog) => within(dialog).getByRole('button', { name: 'Reset Formality prompt' }) },
    {
      name: 'Count mode radio',
      card: COUNT_ID,
      find: (dialog) => within(dialog).getByRole('radio', { name: 'Number' }),
    },
    {
      name: 'nested pill',
      find: (dialog) => within(dialog).getByRole('textbox', { name: 'Warmth prompt' })
        .querySelector<HTMLElement>('.mod-token')!,
    },
  ]

  for (const target of targets) {
    it(`claims each shortcut once on a ${target.name}`, async () => {
      if (target.card) {
        act(() => useGraph.setState({
          selection: { kind: 'card', id: target.card! },
          selectedCardIds: [target.card!],
        }))
      }
      const user = userEvent.setup()
      renderBoard()
      const dialog = await openSettings(user, target.card ?? SLIDER_ID)
      await target.prepare?.(dialog, user)
      const element = target.find(dialog)
      if (element.matches('input, textarea, button, [role="textbox"]')) act(() => element.focus())
      expect(depths()).toEqual({ undo: 2, redo: 0 })

      expectOneActionPerShortcut(() => target.find(settingsDialog()))
      expect(settingsDialog()).toBeInTheDocument()
    })
  }

  it('leaves a dirty field its native undo, then gives the next key to the Board once clean', async () => {
    const user = userEvent.setup()
    renderBoard()
    await openSettings(user)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')

    expect(key(prompt, { key: 'z', metaKey: true })).toBe(true)
    expect(key(prompt.querySelector('.mod-token')!, { key: 'z', ctrlKey: true })).toBe(true)
    expect(depths()).toEqual({ undo: 2, redo: 0 })
    expect(sliderOf().title).toBe('Second')

    removePrefix(prompt, 'Keep ', 'historyUndo')
    expect(prompt).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(hasDirtySettings()).toBe(false)
    expect(depths()).toEqual({ undo: 2, redo: 0 })

    expect(key(prompt, { key: 'z', metaKey: true })).toBe(false)
    expect(depths()).toEqual({ undo: 1, redo: 1 })
    expect(sliderOf().title).toBe('First')
  })

  it('ignores pre-prevented, Alt and composing keys, and keys under an active modal', async () => {
    const user = userEvent.setup()
    renderBoard()
    const dialog = await openSettings(user)
    const button = within(dialog).getByRole('button', { name: 'More stops' })
    act(() => button.focus())

    const preventFirst = (event: KeyboardEvent) => event.preventDefault()
    window.addEventListener('keydown', preventFirst, true)
    key(button, { key: 'z', ctrlKey: true })
    window.removeEventListener('keydown', preventFirst, true)
    expect(depths()).toEqual({ undo: 2, redo: 0 })

    expect(key(button, { key: 'z', ctrlKey: true, altKey: true })).toBe(true)
    expect(key(button, { key: 'z', metaKey: true, isComposing: true })).toBe(true)
    expect(key(button, { key: 'z' })).toBe(true)
    expect(depths()).toEqual({ undo: 2, redo: 0 })

    let answer: Promise<boolean> | undefined
    act(() => {
      answer = dialogs!.confirm({ title: 'Leave', message: 'Leave the Board?', confirmLabel: 'Leave' })
    })
    await screen.findByRole('dialog', { name: 'Leave' })
    key(button, { key: 'z', ctrlKey: true })
    key(document.body, { key: 'z', ctrlKey: true })
    expect(depths()).toEqual({ undo: 2, redo: 0 })
    await user.keyboard('{Escape}')
    await answer
  })

  it('keeps Board shortcuts outside the sheet on the global listener, settling the sheet first', async () => {
    const user = userEvent.setup()
    renderBoard()

    expect(key(document.body, { key: 'z', ctrlKey: true })).toBe(false)
    expect(depths()).toEqual({ undo: 1, redo: 1 })

    await openSettings(user)
    const track = within(node(SLIDER_ID)).getByRole('slider', { name: 'WARMTH slider' })
    act(() => track.focus())
    expect(key(track, { key: 'y', ctrlKey: true })).toBe(false)
    expect(depths()).toEqual({ undo: 2, redo: 0 })
    expect(settingsDialog()).toBeInTheDocument()

    expect(key(screen.getByTestId('canvas'), { key: 'z', metaKey: true })).toBe(false)
    expect(depths()).toEqual({ undo: 1, redo: 1 })
  })

  it('cancels a grip drag on the first Escape and closes on the second', async () => {
    const user = userEvent.setup()
    renderBoard()
    const dialog = await openSettings(user)
    const grip = within(dialog).getByRole('button', { name: 'Move Warmth, 1 of 2' })

    act(() => {
      fireEvent.pointerDown(grip, { button: 0, pointerId: 7, clientX: 4, clientY: 10 })
    })
    expect(sessionFor(settingsBody())?.cancelDrag).toBeDefined()

    await user.keyboard('{Escape}')
    expect(settingsDialog()).toBeInTheDocument()
    expect(layerOf(settingsDialog())).not.toHaveAttribute('data-state', 'exiting')
    act(() => {
      fireEvent.pointerUp(grip, { button: 0, pointerId: 7, clientX: 4, clientY: 80 })
    })
    expect(depths()).toEqual({ undo: 2, redo: 0 })

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })
    expect(depths()).toEqual({ undo: 2, redo: 0 })
  })

  it('ignores the exiting root, the old root after teardown, and stale delayed undo work', async () => {
    const user = userEvent.setup()
    renderBoard()
    const dialog = await openSettings(user)
    const root = settingsBody()
    const prompt = prose()
    typePrefix(prompt, 'Keep ')
    expect(key(prompt, { key: 'z', metaKey: true })).toBe(true)

    await user.keyboard('{Escape}')
    expect(root).not.toHaveAttribute('data-mod-settings-open')
    expect(activeSettings()).toBeUndefined()
    if (dialog.isConnected) {
      expect(key(dialog.querySelector('[data-settings-key]') ?? dialog, { key: 'z', metaKey: true })).toBe(true)
      expect(depths()).toEqual({ undo: 2, redo: 0 })
    }

    await waitFor(() => {
      expect(document.querySelectorAll('.mod-settings-body')).toHaveLength(0)
    })
    expect(root.isConnected).toBe(false)
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)))

    act(() => {
      root.dispatchEvent(new Event(MOD_SETTINGS_FLUSH_EVENT, { cancelable: true }))
    })
    key(prompt, { key: 'z', metaKey: true })
    expect(depths()).toEqual({ undo: 2, redo: 0 })
    expect(warmthFrame()).toBe('')
    expect(sessionFor(root)).toBeUndefined()
  })
})

describe('an open Mod sheet beside its Card', () => {
  beforeEach(() => {
    resetStore([
      modCard,
      seedCard(COUNT_ID, 'count', 'Depth', 520),
      seedCard(SWITCH_ID, 'switch', 'Rules', 920),
    ], SLIDER_ID)
  })

  function selectOnly(id: string) {
    act(() => useGraph.setState({ selection: { kind: 'card', id }, selectedCardIds: [id] }))
  }

  it('streams a Card slider drag into the open prompt before release, then commits once', async () => {
    const user = userEvent.setup()
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback)
      return frames.length
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    renderBoard()
    await openSettings(user)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')
    const caretNode = firstText(prompt)
    expect(prompt).toHaveFocus()

    const track = within(node(SLIDER_ID)).getByRole('slider', { name: 'WARMTH slider' })
    const rail = track.querySelector<HTMLElement>('.i-rail')!
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue(rect(0, 0, 100, 10))

    act(() => {
      fireEvent.pointerDown(track, { button: 0, pointerId: 3, clientX: 80, clientY: 5 })
    })
    expect(prompt).toHaveTextContent('Keep WARMTH: 80%.')
    expect(prompt).toHaveFocus()
    expect(firstText(prompt)).toBe(caretNode)
    expect(sliderOf().state.items[0]?.v).toBe(62)
    expect(depths()).toEqual({ undo: 0, redo: 0 })
    expect(settingsDialog()).toBeInTheDocument()

    act(() => {
      fireEvent.pointerMove(track, { button: 0, pointerId: 3, clientX: 90, clientY: 5 })
      for (const frame of frames.splice(0)) frame(0)
    })
    expect(prompt).toHaveTextContent('Keep WARMTH: 90%.')
    expect(depths()).toEqual({ undo: 0, redo: 0 })

    act(() => {
      fireEvent.pointerUp(track, { button: 0, pointerId: 3, clientX: 90, clientY: 5 })
      for (const frame of frames.splice(0)) frame(0)
    })
    expect(sliderOf().state.items[0]?.v).toBe(90)
    expect(depths()).toEqual({ undo: 1, redo: 0 })
    expect(prompt).toHaveTextContent('Keep WARMTH: 90%.')
    expect(prompt).toHaveFocus()
    expect(hasDirtySettings()).toBe(true)
    expect(settingsDialog()).toBeInTheDocument()
  })

  it('keeps the sheet open for a slider key, a grow click and the pointer press on the face', async () => {
    const user = userEvent.setup()
    renderBoard()
    const dialog = await openSettings(user)
    const track = within(node(SLIDER_ID)).getByRole('slider', { name: 'WARMTH slider' })

    act(() => track.focus())
    await user.keyboard('{ArrowRight}')
    expect(sliderOf().state.items[0]?.v).toBe(63)
    expect(prose()).toHaveTextContent('WARMTH: 63 out of 100.')
    expect(settingsDialog()).toBe(dialog)

    await user.click(within(node(SLIDER_ID)).getByRole('button', { name: 'Add a slider' }))
    expect(sliderOf().state.items).toHaveLength(3)
    expect(within(dialog).getAllByRole('textbox', { name: / prompt$/ })).toHaveLength(3)
    expect(settingsDialog()).toBe(dialog)
    expect(depths()).toEqual({ undo: 2, redo: 0 })
  })

  it('keeps the sheet open for a same-Card Switch toggle and Count mode change', async () => {
    const user = userEvent.setup()
    selectOnly(SWITCH_ID)
    renderBoard()
    let dialog = await openSettings(user, SWITCH_ID)
    const jargon = within(dialog).getByRole('textbox', { name: 'Allow jargon prompt' })
    expect(jargon.closest('.mod-script-row')).toHaveAttribute('data-muted', 'true')
    await user.click(within(node(SWITCH_ID)).getByRole('switch', { name: 'ALLOW JARGON' }))
    expect(settingsDialog()).toBe(dialog)
    expect(jargon.closest('.mod-script-row')).toHaveAttribute('data-muted', 'false')
    expect(within(jargon.closest('.mod-script-row')!).getByText('On')).toBeInTheDocument()

    await user.click(screen.getByTestId('canvas'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull())
    selectOnly(COUNT_ID)
    dialog = await openSettings(user, COUNT_ID)
    await user.click(within(node(COUNT_ID)).getByRole('button', { name: /^Count mode NUMBER\. Change to PERCENT$/ }))
    expect(settingsDialog()).toBe(dialog)
    expect(within(dialog).getByRole('radio', { name: 'Percent' })).toHaveAttribute('aria-checked', 'true')
    expect(within(dialog).getByRole('group', { name: 'Scale max' })).toBeVisible()
  })

  it('closes and flushes for a press on a different Card, the empty canvas or a non-history dock tool', async () => {
    const user = userEvent.setup()
    renderBoard()

    const closes = [
      () => fireEvent.pointerDown(within(node(COUNT_ID)).getByRole('button', { name: modChromeWords.title })),
      () => fireEvent.pointerDown(screen.getByTestId('canvas')),
      () => fireEvent.pointerDown(screen.getByRole('button', { name: words.toolPan })),
    ]
    let expected = 0
    for (const close of closes) {
      await openSettings(user)
      typePrefix(prose(), 'Keep ')
      act(() => {
        close()
      })
      expected += 1
      expect(depths()).toEqual({ undo: expected, redo: 0 })
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
      })
      act(() => useGraph.getState().undo())
      expected -= 1
      act(() => useGraph.setState({ redoStack: [] }))
    }
    expect(useGraph.getState().activeTool).toBe('select')
  })

  it('preserves the sheet across preserved dock history presses only', async () => {
    const user = userEvent.setup()
    commitTitle('Earlier')
    renderBoard()
    const dialog = await openSettings(user)
    const prompt = prose()
    act(() => prompt.focus())

    await user.click(dockUndo())
    expect(settingsDialog()).toBe(dialog)
    expect(prompt).toHaveFocus()
    await user.click(dockRedo())
    expect(settingsDialog()).toBe(dialog)
    expect(layerOf(dialog)).not.toHaveAttribute('data-state', 'exiting')
    expect(depths()).toEqual({ undo: 1, redo: 0 })
  })

  it('mounts one settings session however fast the gear is toggled', async () => {
    const user = userEvent.setup()
    commitTitle('First')
    commitTitle('Second')
    renderBoard()
    const gear = within(node(SLIDER_ID)).getByRole('button', { name: modChromeWords.settings })
    for (let index = 0; index < 5; index += 1) await user.click(gear)
    await waitFor(() => {
      expect(document.querySelectorAll('.mod-settings-body')).toHaveLength(1)
    })
    const dialog = settingsDialog()
    expect(within(dialog).getAllByRole('button', { name: 'AI guide' })).toHaveLength(1)
    expect(within(dialog).getAllByRole('textbox', { name: 'Warmth prompt' })).toHaveLength(1)
    const root = settingsBody()
    expect(sessionFor(root)).toBeDefined()
    expect(activeSettings()?.root).toBe(root)

    expect(key(prose(), { key: 'z', ctrlKey: true })).toBe(false)
    expect(depths()).toEqual({ undo: 1, redo: 1 })

    typePrefix(prose(), 'Keep ')
    act(() => {
      fireEvent.pointerDown(screen.getByTestId('canvas'))
    })
    expect(depths()).toEqual({ undo: 2, redo: 0 })
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
  })
})

describe('stop names across closing and reopening Settings', () => {
  beforeEach(() => {
    const card = structuredClone(modCard)
    const mod = card.modV2!
    if (mod.kind === 'slider') {
      mod.state.steps = 2
      mod.state.stops = ['Cool', 'Balanced', 'Warm']
      mod.state.items.forEach((item) => { item.v = 50 })
    }
    resetStore([card])
  })

  const more = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'More stops' })

  async function closeSettings(how: 'Escape' | 'outside click', user: ReturnType<typeof userEvent.setup>) {
    if (how === 'Escape') await user.keyboard('{Escape}')
    else await user.click(screen.getByTestId('canvas'))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })
  }

  for (const how of ['Escape', 'outside click'] as const) {
    it(`brings Balanced back at 50% going 3, 4, close by ${how}, reopen, 5`, async () => {
      const user = userEvent.setup()
      renderBoard()
      await user.click(more(await openSettings(user)))
      expect(sliderOf().state.stops).toEqual(['Cool', '', '', 'Warm'])

      await closeSettings(how, user)

      const reopened = await openSettings(user)
      expect(within(reopened).getByRole('group', { name: 'Stops' })).toHaveTextContent('4')
      await user.click(more(reopened))
      expect(sliderOf().state.stops).toEqual(['Cool', '', 'Balanced', '', 'Warm'])
      expect(within(reopened).getByRole('textbox', { name: 'Stop label at 50%' })).toHaveValue('Balanced')
      expect(depths()).toEqual({ undo: 2, redo: 0 })
    })
  }

  it('forgets the waiting names once the Card is deleted', async () => {
    const user = userEvent.setup()
    renderBoard()
    await user.click(more(await openSettings(user)))
    await closeSettings('Escape', user)
    const fourStops = structuredClone(useGraph.getState().cards[0]!)

    act(() => useGraph.getState().deleteCard(SLIDER_ID))
    expect(screen.queryByTestId(`node-${SLIDER_ID}`)).toBeNull()
    act(() => useGraph.setState({
      cards: [fourStops],
      selection: { kind: 'card', id: SLIDER_ID },
      selectedCardIds: [SLIDER_ID],
    }))

    await user.click(more(await openSettings(user)))
    expect(sliderOf().state.stops).toEqual(['Cool', '', '', '', 'Warm'])
  })
})

describe('a refused save and a press outside the sheet', () => {
  const realCommit = useGraph.getState().commit
  beforeEach(() => resetStore([modCard]))
  afterEach(() => {
    useGraph.setState({ commit: realCommit })
  })

  const PRESS_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'] as const

  function pressLog(target: HTMLElement) {
    const reached: string[] = []
    for (const type of PRESS_EVENTS) target.addEventListener(type, () => reached.push(type))
    return reached
  }

  function refuseWrites() {
    const original = useGraph.getState().commit
    act(() => useGraph.setState({ commit: (() => ({ changed: false })) as unknown as typeof original }))
    return () => act(() => useGraph.setState({ commit: original }))
  }

  function setSelected(selected: boolean) {
    act(() => useGraph.setState(selected
      ? { selection: { kind: 'card', id: SLIDER_ID }, selectedCardIds: [SLIDER_ID] }
      : { selection: null, selectedCardIds: [] }))
  }

  async function refusedProse(user: ReturnType<typeof userEvent.setup>) {
    renderBoard()
    await openSettings(user)
    const prompt = prose()
    typePrefix(prompt, 'Keep ')
    const acceptWrites = refuseWrites()
    act(() => prompt.blur())
    const alert = within(settingsDialog()).getByRole('alert')
    expect(alert).toBeVisible()
    expect(alert).toHaveTextContent("Couldn't save changes.")
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    expect(warmthFrame()).toBe('')
    return { prompt, alert, acceptWrites }
  }

  it('keeps refused prose and its alert through a canvas click and reselection, then Retry saves it', async () => {
    const user = userEvent.setup()
    const { prompt, alert, acceptWrites } = await refusedProse(user)

    const canvas = screen.getByTestId('canvas')
    const reached = pressLog(canvas)
    await user.click(canvas)
    expect(reached).toEqual([])
    expect(settingsDialog()).toBeInTheDocument()
    expect(layerOf(settingsDialog())).not.toHaveAttribute('data-state', 'exiting')
    expect(alert).toBeVisible()
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')

    setSelected(false)
    expect(alert).toBeVisible()
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeDisabled()
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    setSelected(true)
    expect(alert).toBeVisible()
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeEnabled()
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    expect(prompt).toHaveAttribute('data-mode', 'custom')
    expect(hasDirtySettings()).toBe(true)
    expect(warmthFrame()).toBe('')

    acceptWrites()
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
    expect(depths()).toEqual({ undo: 1, redo: 0 })
    expect(alert).not.toBeVisible()
    expect(hasDirtySettings()).toBe(false)

    await user.click(canvas)
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })
    expect(reached).toEqual([...PRESS_EVENTS])
    expect(depths()).toEqual({ undo: 1, redo: 0 })
  })

  it('keeps refused prose through a canvas click and reselection, then Discard drops it', async () => {
    const user = userEvent.setup()
    const { prompt, alert } = await refusedProse(user)
    const canvas = screen.getByTestId('canvas')
    const reached = pressLog(canvas)
    await user.click(canvas)
    setSelected(false)
    setSelected(true)
    expect(reached).toEqual([])
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')

    await user.click(within(alert).getByRole('button', { name: 'Discard' }))
    expect(alert).not.toBeVisible()
    expect(prompt).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(prompt).not.toHaveTextContent('Keep')
    expect(prompt).toHaveAttribute('data-mode', 'automatic')
    expect(hasDirtySettings()).toBe(false)
    expect(depths()).toEqual({ undo: 0, redo: 0 })
    expect(settingsDialog()).toBeInTheDocument()
  })

  it('blocks a canvas click whose own save is refused, then closes once the save lands', async () => {
    const user = userEvent.setup()
    renderBoard()
    await openSettings(user)
    typePrefix(prose(), 'Keep ')
    const acceptWrites = refuseWrites()
    const canvas = screen.getByTestId('canvas')
    const reached = pressLog(canvas)

    await user.click(canvas)
    expect(reached).toEqual([])
    expect(settingsDialog()).toBeInTheDocument()
    const alert = within(settingsDialog()).getByRole('alert')
    expect(alert).toBeVisible()
    expect(prose()).toHaveTextContent('Keep WARMTH: 62%.')
    expect(warmthFrame()).toBe('')

    acceptWrites()
    await user.click(within(alert).getByRole('button', { name: 'Retry' }))
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
    await user.click(canvas)
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })
    expect(depths()).toEqual({ undo: 1, redo: 0 })
  })

  function expectRefusedSheetKept(prompt: HTMLElement, alert: HTMLElement) {
    expect(settingsDialog()).toBeInTheDocument()
    expect(layerOf(settingsDialog())).not.toHaveAttribute('data-state', 'exiting')
    expect(alert).toBeVisible()
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    expect(prompt).toHaveAttribute('data-mode', 'custom')
    expect(hasDirtySettings()).toBe(true)
    expect(warmthFrame()).toBe('')
    expect(depths()).toEqual({ undo: 0, redo: 0 })
  }

  it('keeps a refused sheet open for its own gear and for Escape, focusing Retry, until Retry saves it', async () => {
    const user = userEvent.setup()
    const { prompt, alert, acceptWrites } = await refusedProse(user)
    const gear = within(node(SLIDER_ID)).getByRole('button', { name: modChromeWords.settings })
    const retry = within(alert).getByRole('button', { name: 'Retry' })

    await user.click(gear)
    expectRefusedSheetKept(prompt, alert)

    await user.keyboard('{Escape}')
    expectRefusedSheetKept(prompt, alert)
    expect(retry).toHaveFocus()
    await user.keyboard('{Escape}')
    expectRefusedSheetKept(prompt, alert)
    expect(retry).toHaveFocus()

    acceptWrites()
    await user.click(retry)
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
    expect(depths()).toEqual({ undo: 1, redo: 0 })
    expect(alert).not.toBeVisible()
    expect(hasDirtySettings()).toBe(false)

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })
    expect(warmthFrame()).toBe('Keep WARMTH: {value}.')
    expect(depths()).toEqual({ undo: 1, redo: 0 })
  })

  it('keeps refused prose on Escape from inside the field, then Discard drops it and Escape closes', async () => {
    const user = userEvent.setup()
    const { prompt, alert } = await refusedProse(user)
    const retry = within(alert).getByRole('button', { name: 'Retry' })

    act(() => prompt.focus())
    await user.keyboard('{Escape}')
    expectRefusedSheetKept(prompt, alert)
    expect(retry).toHaveFocus()

    await user.click(within(alert).getByRole('button', { name: 'Discard' }))
    expect(alert).not.toBeVisible()
    expect(prompt).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(prompt).not.toHaveTextContent('Keep')
    expect(prompt).toHaveAttribute('data-mode', 'automatic')
    expect(hasDirtySettings()).toBe(false)
    expect(warmthFrame()).toBe('')
    expect(depths()).toEqual({ undo: 0, redo: 0 })
    expect(settingsDialog()).toBeInTheDocument()

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: modChromeWords.settings })).toBeNull()
    })
    expect(warmthFrame()).toBe('')
    expect(depths()).toEqual({ undo: 0, redo: 0 })
  })

  it('focuses the sheet itself on Escape while Retry and Discard wait for the selection', async () => {
    const user = userEvent.setup()
    const { prompt, alert } = await refusedProse(user)
    setSelected(false)
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeDisabled()
    expect(within(alert).getByRole('button', { name: 'Discard' })).toBeDisabled()

    await user.keyboard('{Escape}')
    expect(settingsDialog()).toHaveFocus()
    expect(alert).toBeVisible()
    expect(prompt).toHaveTextContent('Keep WARMTH: 62%.')
    expect(warmthFrame()).toBe('')

    setSelected(true)
    expectRefusedSheetKept(prompt, alert)
    await user.keyboard('{Escape}')
    expectRefusedSheetKept(prompt, alert)
    expect(within(alert).getByRole('button', { name: 'Retry' })).toHaveFocus()
  })

  it('scrolls the Mod face to the bottom when adding a new item on a short card without resizing it', async () => {
    const user = userEvent.setup()
    useGraph.setState((s) => ({
      cards: s.cards.map((c) => (c.id === SLIDER_ID ? { ...c, size: { width: 280, height: 140 } } : c)),
    }))
    renderBoard()

    const faceHost = node(SLIDER_ID).querySelector<HTMLElement>('.mod-face-host')!
    Object.defineProperty(faceHost, 'clientHeight', { configurable: true, value: 96 })
    Object.defineProperty(faceHost, 'scrollHeight', { configurable: true, value: 260 })
    const scrollTo = vi.fn(({ top }: { top?: number }) => {
      if (typeof top === 'number') faceHost.scrollTop = top
    })
    Object.defineProperty(faceHost, 'scrollTo', { configurable: true, value: scrollTo })

    await user.click(within(node(SLIDER_ID)).getByRole('button', { name: modGrowWords.slider }))

    expect(scrollTo).toHaveBeenCalledWith({ top: 260, behavior: 'smooth' })
    expect(useGraph.getState().graph().cardById(SLIDER_ID)?.size).toEqual({ width: 280, height: 140 })
  })
})
