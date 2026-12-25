// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { createRef, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Button } from './controls'
import { Menu, MenuItem, Popover } from './Popover'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.getElementById('eido-overlay-root')?.remove()
})

describe('Popover', () => {
  it('merges the actual trigger ref and preserves original pointer and click events', () => {
    const triggerRef = createRef<HTMLButtonElement>()
    const onPointerDown = vi.fn()
    const onClick = vi.fn()
    const onParentPointerDown = vi.fn()

    render(
      <div onPointerDown={onParentPointerDown}>
        <Popover
          trigger={
            <Button
              ref={triggerRef}
              onPointerDown={event => {
                onPointerDown(event)
                event.stopPropagation()
              }}
              onClick={onClick}
            >
              Palette
            </Button>
          }
        >
          <Menu ariaLabel="Palette"><MenuItem>Amber</MenuItem></Menu>
        </Popover>
      </div>,
    )

    const trigger = screen.getByRole('button', { name: 'Palette' })
    expect(triggerRef.current).toBe(trigger)

    fireEvent.pointerDown(trigger)
    expect(onPointerDown).toHaveBeenCalledWith(expect.objectContaining({ type: 'pointerdown' }))
    expect(onParentPointerDown).not.toHaveBeenCalled()

    fireEvent.click(trigger)
    expect(onClick).toHaveBeenCalledWith(expect.objectContaining({ type: 'click' }))
    expect(screen.getByRole('menu', { name: 'Palette' })).toBeInTheDocument()
  })

  it('restores trigger focus only for Escape, not outside pointer, supersession, or Tab', async () => {
    const user = userEvent.setup()
    render(
      <>
        <Popover trigger={<Button>First</Button>}>
          <Menu ariaLabel="First menu"><MenuItem>First item</MenuItem></Menu>
        </Popover>
        <Popover trigger={<Button>Second</Button>}>
          <Menu ariaLabel="Second menu"><MenuItem>Second item</MenuItem></Menu>
        </Popover>
        <button type="button">Outside</button>
      </>,
    )
    const first = screen.getByRole('button', { name: 'First' })
    const second = screen.getByRole('button', { name: 'Second' })
    const outside = screen.getByRole('button', { name: 'Outside' })

    await user.click(first)
    screen.getByRole('menuitem', { name: 'First item' }).focus()
    await user.keyboard('{Escape}')
    expect(first).toHaveFocus()
    expect(screen.queryByRole('menu', { name: 'First menu' })).not.toBeInTheDocument()

    await user.click(first)
    await user.click(outside)
    expect(outside).toHaveFocus()

    await user.click(first)
    await user.click(second)
    expect(screen.getByRole('menuitem', { name: 'Second item' })).toHaveFocus()
    expect(screen.queryByRole('menu', { name: 'First menu' })).not.toBeInTheDocument()

    screen.getByRole('menuitem', { name: 'Second item' }).focus()
    await user.tab()
    expect(screen.queryByRole('menu', { name: 'Second menu' })).not.toBeInTheDocument()
    expect(first).not.toHaveFocus()
    expect(second).not.toHaveFocus()
  })

  it('opens into a roving enabled MenuItem path and retires through exit presence', async () => {
    const onDisabledClick = vi.fn()
    const user = userEvent.setup()
    render(
      <>
        <Popover trigger={<Button>Actions</Button>}>
          <Menu ariaLabel="Actions menu">
            <MenuItem disabled onClick={onDisabledClick}>Unavailable</MenuItem>
            <MenuItem>Duplicate</MenuItem>
            <MenuItem danger>Delete</MenuItem>
          </Menu>
        </Popover>
        <button type="button">After</button>
      </>,
    )
    const trigger = screen.getByRole('button', { name: 'Actions' })

    await user.click(trigger)
    const unavailable = screen.getByRole('menuitem', { name: 'Unavailable' })
    const duplicate = screen.getByRole('menuitem', { name: 'Duplicate' })
    const remove = screen.getByRole('menuitem', { name: 'Delete' })
    expect(duplicate).toHaveFocus()
    expect(unavailable).toHaveAttribute('tabindex', '-1')
    fireEvent.click(unavailable)
    expect(onDisabledClick).not.toHaveBeenCalled()

    await user.keyboard('{ArrowDown}')
    expect(remove).toHaveFocus()
    await user.keyboard('{Home}')
    expect(duplicate).toHaveFocus()
    await user.keyboard('{End}{ArrowDown}')
    expect(duplicate).toHaveFocus()

    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
    expect(screen.queryByRole('menu', { name: 'Actions menu' })).toBeNull()
    const exiting = document.querySelector<HTMLElement>('.e-popover[data-state="exiting"]')
    expect(exiting).not.toBeNull()
    expect(exiting).toHaveAttribute('inert')
    fireEvent.transitionEnd(exiting!, { propertyName: 'opacity' })
    expect(document.querySelector('.e-popover')).toBeNull()

    await user.click(trigger)
    expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toHaveFocus()
    await user.tab()
    expect(screen.queryByRole('menu', { name: 'Actions menu' })).toBeNull()
    expect(trigger).not.toHaveFocus()
  })

  it('leaves roving keys to native editable and radiogroup descendants', () => {
    render(
      <Menu ariaLabel="Editable menu">
        <input aria-label="Filter" defaultValue="abcdef" />
        <div role="radiogroup" aria-label="Tone">
          <button type="button" role="radio" aria-checked="true">Warm</button>
        </div>
        <MenuItem>Apply</MenuItem>
      </Menu>,
    )

    const filter = screen.getByRole<HTMLInputElement>('textbox', { name: 'Filter' })
    const warm = screen.getByRole('radio', { name: 'Warm' })
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
      filter.focus()
      filter.setSelectionRange(3, 3)
      expect(fireEvent.keyDown(filter, { key })).toBe(true)
      expect(filter).toHaveFocus()
      expect([filter.selectionStart, filter.selectionEnd]).toEqual([3, 3])

      warm.focus()
      expect(fireEvent.keyDown(warm, { key })).toBe(true)
      expect(warm).toHaveFocus()
    }
  })
})

type SheetProps = {
  preserveWithin?: 'card' | 'other'
  preserveOnHistoryControls?: boolean
  onEscapeKeyDown?: (event: KeyboardEvent) => void
  onOutsidePointerDown?: (event: PointerEvent) => void
  onOpenChange?: (open: boolean) => void
  open?: boolean
  dismissOnTab?: boolean
  preferredWidth?: number
  minPreferredWidth?: number
}

function SheetFixture({
  preserveWithin,
  preserveOnHistoryControls,
  onEscapeKeyDown,
  onOutsidePointerDown,
  onOpenChange,
  open,
  dismissOnTab,
  preferredWidth,
  minPreferredWidth,
}: SheetProps) {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const otherRef = useRef<HTMLDivElement | null>(null)
  return (
    <>
      <div ref={cardRef} data-testid="card">
        <Popover
          trigger={<Button>Settings</Button>}
          ariaHasPopup="dialog"
          side="right"
          align="start"
          anchorRef={cardRef}
          preserveWithinRef={preserveWithin === 'card' ? cardRef : preserveWithin === 'other' ? otherRef : undefined}
          preserveOnHistoryControls={preserveOnHistoryControls}
          preferredWidth={preferredWidth}
          minPreferredWidth={minPreferredWidth}
          sideOffset={8}
          collisionPadding={12}
          bottomClearance={100}
          dismissOnTab={dismissOnTab}
          onEscapeKeyDown={onEscapeKeyDown}
          onOutsidePointerDown={onOutsidePointerDown}
          onOpenChange={onOpenChange}
          open={open}
        >
          <div role="dialog" aria-label="Sheet">
            <div data-testid="sheet-body">
              <input aria-label="Prompt" />
            </div>
          </div>
        </Popover>
        <button type="button">Card slider</button>
      </div>
      <div className="tool-cluster" data-floating-preserve="history">
        <button type="button" aria-label="Undo">
          <svg data-testid="undo-icon" aria-hidden="true"><path data-testid="undo-path" d="M0 0" /></svg>
        </button>
        <button type="button">Redo text</button>
      </div>
      <button type="button">Note tool</button>
      <div ref={otherRef}>
        <button type="button">Other card</button>
      </div>
    </>
  )
}

function sheet() {
  return screen.queryByRole('dialog', { name: 'Sheet' })
}

function openSheet() {
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
  expect(sheet()).toBeInTheDocument()
}

function layer() {
  return document.querySelector<HTMLElement>('.e-popover')
}

function rectOf(left: number, top: number, right: number, bottom: number): DOMRect {
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

describe('Popover dismissal opt-ins', () => {
  it('dismisses on any outside press by default', () => {
    render(<SheetFixture />)
    for (const name of ['Card slider', 'Undo', 'Note tool', 'Other card']) {
      openSheet()
      fireEvent.pointerDown(screen.getByRole('button', { name }))
      expect(sheet()).not.toBeInTheDocument()
    }
  })

  it('keeps the sheet open for presses inside the preserved element only', () => {
    render(<SheetFixture preserveWithin="card" />)
    openSheet()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Card slider' }))
    fireEvent.pointerDown(screen.getByTestId('card'))
    expect(sheet()).toBeInTheDocument()
    expect(layer()).not.toHaveAttribute('data-state', 'exiting')

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Undo' }))
    expect(sheet()).not.toBeInTheDocument()
  })

  it('uses the preserved ref it is given, not the anchor', () => {
    render(<SheetFixture preserveWithin="other" />)
    openSheet()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Other card' }))
    expect(sheet()).toBeInTheDocument()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Card slider' }))
    expect(sheet()).not.toBeInTheDocument()
  })

  it('keeps the sheet open for marked history controls, their SVG and their text', () => {
    render(<SheetFixture preserveOnHistoryControls />)
    openSheet()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Undo' }))
    fireEvent.pointerDown(screen.getByTestId('undo-icon'))
    fireEvent.pointerDown(screen.getByTestId('undo-path'))
    const text = screen.getByRole('button', { name: 'Redo text' }).firstChild!
    expect(text.nodeType).toBe(Node.TEXT_NODE)
    text.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(sheet()).toBeInTheDocument()

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Card slider' }))
    expect(sheet()).not.toBeInTheDocument()
  })

  it('still dismisses for an unmarked dock tool when both opt-ins are on', () => {
    render(<SheetFixture preserveWithin="card" preserveOnHistoryControls />)
    openSheet()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Undo' }))
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Card slider' }))
    expect(sheet()).toBeInTheDocument()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Note tool' }))
    expect(sheet()).not.toBeInTheDocument()
  })

  it('never cancels or stops a preserved press', () => {
    const reached = vi.fn()
    render(<SheetFixture preserveWithin="card" preserveOnHistoryControls />)
    document.addEventListener('pointerdown', reached)
    try {
      openSheet()
      for (const target of [
        screen.getByRole('button', { name: 'Undo' }),
        screen.getByRole('button', { name: 'Card slider' }),
      ]) {
        const event = new Event('pointerdown', { bubbles: true, cancelable: true })
        target.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(false)
      }
      expect(reached).toHaveBeenCalledTimes(2)
    } finally {
      document.removeEventListener('pointerdown', reached)
    }
  })

  it('does not dismiss when focus moves outside without a press', () => {
    render(<SheetFixture />)
    openSheet()
    act(() => screen.getByRole('button', { name: 'Note tool' }).focus())
    fireEvent.focusIn(screen.getByRole('button', { name: 'Note tool' }))
    expect(sheet()).toBeInTheDocument()
  })

  it('ignores outside presses and Escape behind a topmost modal', () => {
    const onEscapeKeyDown = vi.fn()
    render(<SheetFixture onEscapeKeyDown={onEscapeKeyDown} />)
    openSheet()
    const overlayRoot = document.createElement('div')
    overlayRoot.id = 'eido-overlay-root'
    const backdrop = document.createElement('div')
    backdrop.className = 'e-overlay-backdrop'
    backdrop.setAttribute('data-topmost', '')
    overlayRoot.append(backdrop)
    document.body.append(overlayRoot)

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Note tool' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Prompt' }), { key: 'Escape' })
    expect(sheet()).toBeInTheDocument()
    expect(onEscapeKeyDown).not.toHaveBeenCalled()

    overlayRoot.remove()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Note tool' }))
    expect(sheet()).not.toBeInTheDocument()
  })

  it('keeps a controlled layer open when its owner refuses the close', () => {
    const onOpenChange = vi.fn()
    render(<SheetFixture open onOpenChange={onOpenChange} />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Note tool' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(sheet()).toBeInTheDocument()
    expect(layer()).not.toHaveAttribute('data-state', 'exiting')
    expect(layer()).not.toHaveAttribute('inert')
  })

  it('lets another floating layer supersede a preserved sheet', () => {
    function Supersede() {
      const cardRef = useRef<HTMLDivElement | null>(null)
      return (
        <div ref={cardRef}>
          <Popover
            trigger={<Button>Settings</Button>}
            ariaHasPopup="dialog"
            anchorRef={cardRef}
            preserveWithinRef={cardRef}
            preserveOnHistoryControls
          >
            <div role="dialog" aria-label="Sheet">Body</div>
          </Popover>
          <Popover trigger={<Button>Colour</Button>}>
            <Menu ariaLabel="Colours"><MenuItem>Amber</MenuItem></Menu>
          </Popover>
        </div>
      )
    }
    render(<Supersede />)
    openSheet()
    const colour = screen.getByRole('button', { name: 'Colour' })
    fireEvent.pointerDown(colour)
    expect(sheet()).toBeInTheDocument()
    fireEvent.click(colour)
    expect(screen.getByRole('menu', { name: 'Colours' })).toBeInTheDocument()
    expect(sheet()).not.toBeInTheDocument()
  })
})

describe('Popover Escape callback', () => {
  it('stays open when the callback prevents default', () => {
    const onOpenChange = vi.fn()
    const onEscapeKeyDown = vi.fn((event: KeyboardEvent) => event.preventDefault())
    render(<SheetFixture onEscapeKeyDown={onEscapeKeyDown} onOpenChange={onOpenChange} />)
    openSheet()
    onOpenChange.mockClear()
    const prompt = screen.getByRole('textbox', { name: 'Prompt' })
    prompt.focus()

    fireEvent.keyDown(prompt, { key: 'Escape' })
    expect(onEscapeKeyDown).toHaveBeenCalledTimes(1)
    expect(onEscapeKeyDown.mock.calls[0]![0]).toBeInstanceOf(KeyboardEvent)
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(sheet()).toBeInTheDocument()
    expect(prompt).toHaveFocus()
  })

  it('closes and restores trigger focus when the callback lets it pass', () => {
    const onOpenChange = vi.fn()
    const onEscapeKeyDown = vi.fn()
    render(<SheetFixture onEscapeKeyDown={onEscapeKeyDown} onOpenChange={onOpenChange} />)
    openSheet()
    onOpenChange.mockClear()
    const prompt = screen.getByRole('textbox', { name: 'Prompt' })
    prompt.focus()

    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => {
      prompt.dispatchEvent(event)
    })
    expect(onEscapeKeyDown).toHaveBeenCalledTimes(1)
    expect(event.defaultPrevented).toBe(true)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(sheet()).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveFocus()
  })

  it('leaves a composing Escape to the IME when the callback is present', () => {
    const onEscapeKeyDown = vi.fn()
    render(<SheetFixture onEscapeKeyDown={onEscapeKeyDown} />)
    openSheet()
    const prompt = screen.getByRole('textbox', { name: 'Prompt' })
    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    })
    prompt.dispatchEvent(event)
    expect(onEscapeKeyDown).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
    expect(sheet()).toBeInTheDocument()
  })

  it('keeps the unset-callback Escape behavior, composing or not', () => {
    render(<SheetFixture />)
    openSheet()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Prompt' }), { key: 'Escape', isComposing: true })
    expect(sheet()).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveFocus()
  })
})

describe('Popover outside press callback', () => {
  const PRESS_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'] as const

  function pressLog(target: HTMLElement) {
    const reached: string[] = []
    for (const type of PRESS_EVENTS) target.addEventListener(type, () => reached.push(type))
    return reached
  }

  it('keeps the layer and blocks the whole press when the callback prevents default', async () => {
    const user = userEvent.setup()
    let keep = true
    const onOutsidePointerDown = vi.fn((event: PointerEvent) => {
      if (keep) event.preventDefault()
    })
    const onOpenChange = vi.fn()
    render(<SheetFixture onOutsidePointerDown={onOutsidePointerDown} onOpenChange={onOpenChange} />)
    openSheet()
    onOpenChange.mockClear()
    const other = screen.getByRole('button', { name: 'Other card' })
    const reached = pressLog(other)

    await user.click(other)
    expect(onOutsidePointerDown).toHaveBeenCalledTimes(1)
    expect(onOutsidePointerDown.mock.calls[0]![0].type).toBe('pointerdown')
    expect(sheet()).toBeInTheDocument()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(reached).toEqual([])

    keep = false
    await user.click(other)
    expect(onOutsidePointerDown).toHaveBeenCalledTimes(2)
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(sheet()).not.toBeInTheDocument()
    expect(reached).toEqual([...PRESS_EVENTS])
  })

  it('lets go of a kept press after its pointerup task when no click follows', async () => {
    render(<SheetFixture onOutsidePointerDown={(event) => event.preventDefault()} />)
    openSheet()
    const other = screen.getByRole('button', { name: 'Other card' })
    const reached = pressLog(other)

    fireEvent.pointerDown(other)
    fireEvent.mouseDown(other)
    fireEvent.pointerUp(other)
    expect(reached).toEqual([])
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
    fireEvent.click(other)
    expect(reached).toEqual(['click'])
    expect(sheet()).toBeInTheDocument()
  })

  it('asks only about real outside presses, never preserved ones or the layer itself', () => {
    const onOutsidePointerDown = vi.fn((event: PointerEvent) => event.preventDefault())
    render(<SheetFixture preserveWithin="card" onOutsidePointerDown={onOutsidePointerDown} />)
    openSheet()
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Card slider' }))
    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Prompt' }))
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Settings' }))
    expect(onOutsidePointerDown).not.toHaveBeenCalled()
    expect(sheet()).toBeInTheDocument()
  })

  it('releases a kept press when the layer closes', () => {
    const { unmount } = render(<SheetFixture onOutsidePointerDown={(event) => event.preventDefault()} />)
    openSheet()
    const other = screen.getByRole('button', { name: 'Other card' })
    fireEvent.pointerDown(other)
    unmount()
    const reached: string[] = []
    document.body.addEventListener('click', () => reached.push('click'))
    fireEvent.click(document.body)
    expect(reached).toEqual(['click'])
  })
})

describe('Popover keyboard, trigger and geometry contracts', () => {
  it('dismisses on Tab by default and keeps the sheet open when opted out', () => {
    const { unmount } = render(<SheetFixture />)
    openSheet()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Prompt' }), { key: 'Tab' })
    expect(sheet()).not.toBeInTheDocument()
    unmount()

    render(<SheetFixture dismissOnTab={false} />)
    openSheet()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Prompt' }), { key: 'Tab' })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Prompt' }), { key: 'Tab', shiftKey: true })
    expect(sheet()).toBeInTheDocument()
  })

  it('keeps the trigger contract on the actual settings button', () => {
    render(<SheetFixture />)
    const trigger = screen.getByRole('button', { name: 'Settings' })
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    openSheet()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(trigger).toHaveAttribute('aria-controls', layer()!.id)
    fireEvent.click(trigger)
    expect(sheet()).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('sets a fixed border-box width only when a preferred width is given', () => {
    const { unmount } = render(<SheetFixture preferredWidth={344} />)
    openSheet()
    expect(layer()).toHaveAttribute('data-fixed-width', '')
    expect(layer()!.style.width).toBe('344px')
    expect(layer()!.style.boxSizing).toBe('border-box')
    unmount()

    render(<SheetFixture />)
    openSheet()
    expect(layer()).not.toHaveAttribute('data-fixed-width')
    expect(layer()!.style.width).toBe('')
  })

  it('docks beside the anchor and follows a pan or zoom of its ancestors', async () => {
    render(<SheetFixture preferredWidth={344} />)
    const card = screen.getByTestId('card')
    let cardBounds = rectOf(200, 120, 500, 450)
    card.getBoundingClientRect = () => cardBounds
    screen.getByRole('button', { name: 'Settings' }).getBoundingClientRect = () => rectOf(470, 126, 494, 150)

    openSheet()
    expect(layer()).toHaveAttribute('data-side', 'right')
    expect(layer()!.style.left).toBe('508px')
    expect(layer()!.style.top).toBe('120px')
    expect(layer()!.style.maxHeight).toBe('656px')

    cardBounds = rectOf(100, 200, 400, 530)
    await act(async () => {
      document.body.style.transform = 'translate(-100px, 80px)'
      await Promise.resolve()
    })
    expect(layer()!.style.left).toBe('408px')
    expect(layer()!.style.top).toBe('200px')
    document.body.style.transform = ''
  })

  it('applies a narrower width when the sheet shrinks to stay beside its anchor', async () => {
    render(<SheetFixture preferredWidth={344} minPreferredWidth={256} />)
    const card = screen.getByTestId('card')
    let cardBounds = rectOf(280, 120, 744, 450)
    card.getBoundingClientRect = () => cardBounds
    screen.getByRole('button', { name: 'Settings' }).getBoundingClientRect = () => rectOf(714, 126, 738, 150)

    openSheet()
    expect(layer()).toHaveAttribute('data-side', 'right')
    expect(layer()!.style.width).toBe('260px')
    expect(layer()!.style.left).toBe('752px')
    expect(layer()!.style.boxSizing).toBe('border-box')

    cardBounds = rectOf(100, 120, 500, 450)
    await act(async () => {
      card.style.transform = 'translate(-180px, 0)'
      await Promise.resolve()
    })
    expect(layer()!.style.width).toBe('344px')
    expect(layer()!.style.left).toBe('508px')
  })

  it('observes trigger, anchor, layer and sheet body, and tears every observer down', () => {
    const resizeObserved: Element[] = []
    const resizeDisconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      observe(target: Element) { resizeObserved.push(target) }
      unobserve() {}
      disconnect() { resizeDisconnect() }
    })
    const mutationObserve = vi.spyOn(MutationObserver.prototype, 'observe')
    const mutationDisconnect = vi.spyOn(MutationObserver.prototype, 'disconnect')

    const { unmount } = render(<SheetFixture preferredWidth={344} />)
    openSheet()
    const trigger = screen.getByRole('button', { name: 'Settings' })
    const card = screen.getByTestId('card')
    expect(resizeObserved).toEqual(expect.arrayContaining([
      trigger,
      card,
      layer(),
      sheet(),
      screen.getByTestId('sheet-body'),
    ]))
    const watched = mutationObserve.mock.calls.map(([target]) => target)
    expect(watched).toContain(trigger)
    expect(watched).toContain(card)
    expect(watched).not.toContain(layer())
    expect(new Set(watched).size).toBe(watched.length)

    fireEvent.click(trigger)
    expect(resizeDisconnect).toHaveBeenCalledTimes(1)
    expect(mutationDisconnect).toHaveBeenCalledTimes(1)

    openSheet()
    unmount()
    expect(resizeDisconnect).toHaveBeenCalledTimes(2)
    expect(mutationDisconnect).toHaveBeenCalledTimes(2)
  })

  it('keeps an exiting layer inert and out of dismissal after a preserved press', () => {
    function Toggle() {
      const [open, setOpen] = useState(true)
      return (
        <>
          <SheetFixture open={open} onOpenChange={setOpen} preserveWithin="card" />
          <button type="button" onClick={() => setOpen(false)}>Close from outside</button>
        </>
      )
    }
    render(<Toggle />)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Card slider' }))
    expect(layer()).not.toHaveAttribute('data-state', 'exiting')
    fireEvent.click(screen.getByRole('button', { name: 'Close from outside' }))
    expect(layer()).toHaveAttribute('data-state', 'exiting')
    expect(layer()).toHaveAttribute('inert')
    fireEvent.transitionEnd(layer()!, { propertyName: 'opacity' })
    expect(layer()).toBeNull()
  })
})
