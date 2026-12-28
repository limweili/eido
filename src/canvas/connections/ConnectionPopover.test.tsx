// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../../graph/store'
import type { Connection } from '../../graph/types'
import { words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { ConnectionPopover } from './ConnectionPopover'

vi.mock('@xyflow/react', async (importOriginal) => ({
  ...await importOriginal<typeof import('@xyflow/react')>(),
  useViewport: () => ({ x: 0, y: 0, zoom: 1 }),
  ViewportPortal: ({ children }: { children: ReactNode }) => children,
}))

const css = readFileSync('src/styles/070-board-interactions.css', 'utf8')
const rule = (selector: string) => css.split(`${selector} {`)[1]?.split('}')[0]

describe('ConnectionPopover', () => {
  const initialState = useGraph.getState()

  afterEach(() => {
    cleanup()
    useGraph.setState(initialState)
  })

  it.each([
    { role: 'feeds', polarity: 'helps' },
    { role: 'feeds', polarity: 'pushesAgainst' },
  ] as const)('shows the $role controls for $polarity', ({ role, polarity }) => {
    const cardId = useGraph.getState().addCard('group', { x: 0, y: 0 })
    render(
      <OverlayProvider>
        <ConnectionPopover
          connection={{
            id: 'c1',
            from: { cardId },
            to: { cardId: 'target' },
            strength: 'strong',
            role,
            polarity,
          }}
          labelX={0}
          labelY={0}
          pillRef={{ current: null }}
          onClose={vi.fn()}
        />
      </OverlayProvider>,
    )

    const dialog = screen.getByRole('dialog', { name: words.connectionTitle })
    expect(dialog).toHaveAttribute('data-polarity', polarity)
    expect(dialog).toHaveAttribute('data-role', role)
    expect(dialog.querySelector('.popover-title')).toBeNull()
    expect(screen.queryByText(words.strength)).toBeNull()
    const strength = screen.getByRole('radiogroup', { name: words.strength })
    expect(strength.parentElement).toHaveClass('connection-character')
    for (const [name, width] of [[words.strong, '3'], [words.weak, '1.5']] as const) {
      const radio = screen.getByRole('radio', { name })
      expect(strength).toContainElement(radio)
      expect(radio).toHaveTextContent(name)
      const path = radio.querySelector('path')
      expect(path).toHaveAttribute('stroke-width', width)
      if (polarity === 'pushesAgainst') {
        expect(path).toHaveAttribute('stroke-dasharray', '0.1 6')
      } else {
        expect(path).not.toHaveAttribute('stroke-dasharray')
      }
    }
    expect(within(strength).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Strong', 'Light'])
    expect(screen.getByRole('radio', { name: 'Strong' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'false')
    expect(dialog.querySelector('.popover-hint')).toBeNull()
    const polarityGroup = screen.getByRole('radiogroup', { name: words.useAs })
    expect(polarityGroup).toHaveClass('connection-polarity')
    expect(polarityGroup.nextElementSibling).toBe(strength)
    expect(screen.getByRole('radio', { name: `+ ${words.helps}` })).toHaveAttribute('aria-checked', String(polarity === 'helps'))
    expect(screen.getByRole('radio', { name: `− ${words.pushesAgainst}` })).toHaveAttribute('aria-checked', String(polarity === 'pushesAgainst'))
    expect(screen.getByText(words.groupShares)).toHaveClass('popover-label', 't-micro')
    const groupMode = screen.getByRole('radiogroup', { name: 'Compaction' })
    expect(groupMode).toHaveClass('connection-group-mode')
    expect(within(groupMode).getAllByRole('radio').map((radio) => radio.textContent)).toEqual(['Auto', 'Always'])
    expect(within(groupMode).getByRole('radio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true')
    if (polarity === 'pushesAgainst') {
      expect(screen.getByText(words.connectionReason)).toHaveClass('popover-label', 't-micro')
      const reason = screen.getByRole('textbox', { name: words.connectionReason })
      expect(reason.tagName).toBe('TEXTAREA')
      expect(reason).toHaveAttribute('rows', '2')
      expect(reason).toHaveClass('e-field', 'e-textarea', 'connection-reason')
    } else {
      expect(screen.queryByRole('textbox')).toBeNull()
    }
    const action = screen.getByRole('menuitem', { name: words.deleteConnection })
    const icon = action.querySelector('svg')
    expect(icon).toHaveClass('lucide-trash-2')
    expect(icon).toHaveAttribute('width', '14')
    expect(icon).not.toHaveAttribute('stroke-width', '1.9')
  })

  it('offers a Mod Connection only its delete action', () => {
    const cardId = useGraph.getState().addCard('note', { x: 0, y: 0 })
    render(
      <OverlayProvider>
        <ConnectionPopover
          connection={{ id: 'c1', from: { cardId }, to: { cardId: 'target' }, strength: 'strong', role: 'modifies', polarity: 'helps' }}
          labelX={0}
          labelY={0}
          pillRef={{ current: null }}
          onClose={vi.fn()}
        />
      </OverlayProvider>,
    )
    const dialog = screen.getByRole('dialog', { name: words.connectionTitle })
    expect(within(dialog).queryByRole('radiogroup')).toBeNull()
    expect(dialog.querySelector('.connection-character')).toBeNull()
    expect(within(dialog).getByRole('menuitem', { name: words.deleteConnection })).toBeInTheDocument()
  })

  it.each([
    { stored: undefined, choose: 'Always', writes: 'compress' },
    { stored: 'compress', choose: 'Auto', writes: 'full' },
  ] as const)('writes $writes when a Group wire switches to $choose', async ({ stored, choose, writes }) => {
    const user = userEvent.setup()
    const setConnectionGroupMode = vi.fn()
    useGraph.setState({ setConnectionGroupMode })
    const cardId = useGraph.getState().addCard('group', { x: 0, y: 0 })
    render(
      <OverlayProvider>
        <ConnectionPopover
          connection={{
            id: 'c1',
            from: { cardId },
            to: { cardId: 'target' },
            strength: 'strong',
            role: 'feeds',
            polarity: 'helps',
            ...(stored ? { meta: { groupMode: stored } } : {}),
          }}
          labelX={0}
          labelY={0}
          pillRef={{ current: null }}
          onClose={vi.fn()}
        />
      </OverlayProvider>,
    )
    const groupMode = screen.getByRole('radiogroup', { name: 'Compaction' })
    await user.click(within(groupMode).getByRole('radio', { name: choose }))
    expect(setConnectionGroupMode).toHaveBeenCalledTimes(1)
    expect(setConnectionGroupMode).toHaveBeenCalledWith('c1', writes)
  })

  function seedAvoidWire(extra: Partial<Connection> = {}): Connection {
    const conn: Connection = {
      id: 'c1',
      from: { cardId: 'source' },
      to: { cardId: 'target' },
      strength: 'strong',
      role: 'feeds',
      polarity: 'pushesAgainst',
      ...extra,
    }
    useGraph.setState({
      cards: [
        { id: 'source', kind: 'note', blocks: [{ id: 'sb', text: 'Source' }], position: { x: 0, y: 0 } },
        { id: 'target', kind: 'askAi', blocks: [{ id: 'tb', text: '' }], position: { x: 400, y: 0 } },
      ],
      connections: [conn],
      undoStack: [],
      redoStack: [],
    })
    return conn
  }

  const storedReason = () => useGraph.getState().graph().connectionById('c1')?.reason

  function renderPopover(conn: Connection, onClose = vi.fn()) {
    return render(
      <OverlayProvider>
        <ConnectionPopover
          connection={conn}
          labelX={0}
          labelY={0}
          pillRef={{ current: null }}
          onClose={onClose}
        />
      </OverlayProvider>,
    )
  }

  it('preserves reason line breaks on Enter and on Escape dismissal', async () => {
    const user = userEvent.setup()
    const conn = seedAvoidWire()
    const onClose = vi.fn()
    const { unmount } = renderPopover(conn, onClose)
    const reason = screen.getByRole('textbox', { name: words.connectionReason })
    await user.type(reason, 'First{Shift>}{Enter}{/Shift}Second')
    expect(reason).toHaveValue('First\nSecond')
    fireEvent.keyDown(reason, { key: 'Enter', isComposing: true })
    expect(storedReason()).toBeUndefined()
    await user.keyboard('{Enter}')
    expect(reason).toHaveValue('First\nSecond')
    expect(reason).not.toHaveFocus()
    expect(storedReason()).toBe('First\nSecond')

    await user.type(reason, '{End}!{Escape}')
    expect(onClose).toHaveBeenCalled()
    unmount()
    expect(storedReason()).toBe('First\nSecond!')
  })

  it('never re-commits a reason over a Board Undo', async () => {
    const user = userEvent.setup()
    const conn = seedAvoidWire()
    const { unmount } = renderPopover(conn)
    const reason = screen.getByRole('textbox', { name: words.connectionReason })
    await user.type(reason, 'Too risky{Enter}')
    expect(storedReason()).toBe('Too risky')

    act(() => useGraph.getState().undo())
    expect(storedReason()).toBeUndefined()
    expect(reason).toHaveValue('')
    unmount()
    expect(storedReason()).toBeUndefined()
    expect(useGraph.getState().redoStack.length).toBeGreaterThan(0)
  })

  it('drops an unsent draft when Undo moves the reason under it', async () => {
    const user = userEvent.setup()
    const conn = seedAvoidWire()
    const { unmount } = renderPopover(conn)
    const reason = screen.getByRole('textbox', { name: words.connectionReason })
    await user.type(reason, 'Too risky{Enter}')
    await user.type(reason, ' later')
    expect(reason).toHaveValue('Too risky later')
    act(() => useGraph.getState().undo())
    unmount()
    expect(storedReason()).toBeUndefined()
  })

  it('commits an unsent draft on close when the Board did not move', async () => {
    const user = userEvent.setup()
    const conn = seedAvoidWire({ reason: 'Old' })
    const { unmount } = renderPopover(conn)
    const reason = screen.getByRole('textbox', { name: words.connectionReason })
    await user.clear(reason)
    await user.type(reason, 'New')
    unmount()
    expect(storedReason()).toBe('New')
  })

  it('writes nothing on close when the reason was not edited', () => {
    const conn = seedAvoidWire({ reason: 'Kept' })
    const before = useGraph.getState().undoStack.length
    const { unmount } = renderPopover(conn)
    unmount()
    expect(storedReason()).toBe('Kept')
    expect(useGraph.getState().undoStack.length).toBe(before)
  })

  function renderLivePopover(onClose = vi.fn()) {
    function LivePopover() {
      const conn = useGraph((s) => s.graph().connectionById('c1'))!
      return (
        <ConnectionPopover connection={conn} labelX={0} labelY={0} pillRef={{ current: null }} onClose={onClose} />
      )
    }
    render(<OverlayProvider><LivePopover /></OverlayProvider>)
  }

  it('uses the target Ask’s provider and effort and preserves a later choice on the AI wire', async () => {
    const user = userEvent.setup()
    seedAvoidWire({ polarity: 'helps' })
    useGraph.setState(({ settings }) => ({
      settings: { ...settings, provider: 'openrouter', recommendedModelCatalog: ['synthetic/pinned'] },
    }))
    useGraph.getState().setCardAiModel('target', 'default', 'claude-code', 'high')
    renderLivePopover()
    const participant = () => useGraph.getState().graph().connectionById('c1')?.meta?.aiParticipant
    const ai = screen.getByRole('radio', { name: 'AI' })
    await user.click(ai)
    expect(participant()).toMatchObject({ provider: 'claude-code', reasoningEffort: 'high' })
    expect(participant()?.model).not.toContain('/')
    const picker = screen.getByRole('combobox', { name: 'Model' })
    expect(picker).toHaveTextContent('Claude Code')
    await user.click(picker)
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    await user.click(screen.getByRole('option', { name: 'Default' }))
    expect(picker).toHaveTextContent('Codex')
    await user.click(ai)
    expect(participant()).toMatchObject({ provider: 'codex', model: 'default' })
    expect(useGraph.getState().settings.provider).toBe('openrouter')
  })

  it('restores click-away when Undo removes the AI while its model list is open', async () => {
    const user = userEvent.setup()
    seedAvoidWire({ polarity: 'helps' })
    useGraph.getState().setConnectionRole('c1', { kind: 'ai', model: 'synthetic/model' })
    const onClose = vi.fn()
    renderLivePopover(onClose)
    await user.click(screen.getByRole('combobox', { name: 'Model' }))
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveAttribute('aria-expanded', 'true')
    act(() => useGraph.getState().undo())
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull()
    fireEvent.pointerDown(document.body)
    expect(onClose).toHaveBeenCalled()
  })

  it('disables the AI choice with a reason when the room already has 8 AIs', () => {
    const seats = Array.from({ length: 9 }, (_, index) => `seat-${index}`)
    useGraph.setState({
      cards: [
        { id: 'target', kind: 'askAi', blocks: [{ id: 'tb', text: '' }], position: { x: 400, y: 0 } },
        ...seats.map((id, index) => ({
          id, kind: 'note' as const, blocks: [{ id: `${id}-b`, text: id }], position: { x: 0, y: index * 100 },
        })),
      ],
      connections: seats.map((id, index): Connection => ({
        id: `w-${index}`,
        from: { cardId: id },
        to: { cardId: 'target' },
        strength: 'strong',
        role: 'feeds',
        polarity: 'helps',
        ...(index < 8 ? { meta: { aiParticipant: { model: `synthetic/m${index}` } } } : {}),
      })),
    })
    renderPopover(useGraph.getState().graph().connectionById('w-8')!)
    expect(screen.getByRole('radio', { name: 'AI' })).toBeDisabled()
    expect(screen.getByText(words.askRoomFull)).toBeInTheDocument()
  })

  it('caps automatic reason growth without a resize handle', () => {
    const reason = rule('.connection-popover .connection-reason')
    expect(reason).toContain('resize: none;')
    expect(reason).toContain('max-height: 108px;')
  })

  it('uses ink for glyphs and preserves the polarity wash under keyboard focus', () => {
    for (const [variant, hue] of [['', 'go'], ['.pushes', 'avoid'], ['.modifies', 'mod']]) {
      const pill = rule(`.connection-pill${variant}`)
      expect(pill).toContain(`color: var(--e-${hue}-ink);`)
      expect(pill).toContain(`var(--e-${hue}) 12%`)
      expect(pill).toContain(`var(--e-${hue}) 40%`)
    }
    expect(rule('.connection-popover .line-swatch.active')).toContain('color: var(--e-go-ink);')
    const avoid = '.connection-popover[data-polarity="pushesAgainst"] .line-swatch.active'
    expect(rule(avoid)).toContain('border-color: var(--e-avoid-ink);')
    expect(rule(avoid)).toContain('background: color-mix(in srgb, var(--e-avoid) 12%, var(--e-wash-base));')
    expect(rule(avoid)).toContain('  color: var(--e-avoid-ink);')
    const focus = rule(`.connection-popover .line-swatch:focus-visible,\n${avoid}:focus-visible`)
    expect(focus).toContain('border-color: var(--e-go);')
    expect(focus).toContain('box-shadow: inset 0 0 0 1px var(--e-go);')
  })

  it('matches the polarity and strength washes', () => {
    expect(rule('.connection-popover .line-swatch')).toContain('line-height: 1.2;')
    for (const [polarity, hue] of [['helps', 'go'], ['pushesAgainst', 'avoid']]) {
      const option = rule(`.connection-popover[data-polarity="${polarity}"] .connection-polarity .e-segmented__option[aria-checked="true"]`)
      expect(option).toContain(`color: var(--e-${hue}-ink);`)
      expect(option).toContain(`var(--e-${hue}) 12%, var(--e-wash-base)`)
    }
  })
})
