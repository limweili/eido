// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import { createSeedMod } from '../mods'
import { words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { BottomDock } from './BottomDock'

function renderDock() {
  return render(
    <OverlayProvider>
      <ReactFlowProvider>
        <BottomDock />
      </ReactFlowProvider>
    </OverlayProvider>,
  )
}

describe('Bottom dock', () => {
  beforeEach(() => {
    useGraph.setState({
      cards: [],
      connections: [],
      outputs: [],
      runs: [],
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      hydrated: false,
      activeTool: 'select',
      highlightTags: [],
      activeHighlightTagId: null,
    })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('separates the Highlighter and active tag names with a middle dot', () => {
    useGraph.getState().createHighlightTag('Important')
    renderDock()

    expect(screen.getByRole('button', { name: `${words.toolHighlighter} · Important` })).toBeInTheDocument()
  })

  it('orders persistent tools by reach without moving undo and redo ahead of creation', () => {
    renderDock()

    const toolbox = screen.getByRole('toolbar', { name: words.toolbox })
    expect(within(toolbox).getByRole('button', { name: 'Move' })).toBeInTheDocument()
    expect(within(toolbox).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
      words.toolSelect,
      words.toolPan,
      words.toolHighlighter,
      words.addNote,
      words.askAi,
      words.addMod,
      words.addTitle,
      words.undo,
      words.redo,
    ])
  })

  it('unfolds contextual actions from the same stack without replacing the persistent bar', () => {
    renderDock()

    const toolbox = screen.getByRole('toolbar', { name: words.toolbox })
    const hiddenTray = document.querySelector(`[aria-label="${words.selectedCardActions}"]`)
    expect(hiddenTray).toHaveAttribute('role', 'toolbar')
    expect(hiddenTray).toHaveAttribute('aria-hidden', 'true')

    let cardId = ''
    act(() => {
      cardId = useGraph.getState().addCard('note', { x: 120, y: 120 })
      useGraph.setState({
        selection: { kind: 'card', id: cardId },
        selectedCardIds: [cardId],
      })
    })

    const tray = screen.getByRole('toolbar', { name: words.selectedCardActions })
    expect(screen.getByRole('toolbar', { name: words.toolbox })).toBe(toolbox)
    expect(tray).not.toHaveAttribute('aria-hidden')
    expect(tray.parentElement).toBe(toolbox.parentElement)
    expect(tray.nextElementSibling).toBe(toolbox)
    expect(within(tray).getByRole('button', { name: words.duplicateCard })).toBeInTheDocument()
    expect(within(toolbox).queryByRole('button', { name: words.duplicateCard })).toBeNull()

    act(() => {
      useGraph.setState({ selection: null, selectedCardIds: [] })
    })
    expect(tray).toHaveAttribute('aria-hidden', 'true')
    expect(within(tray).getByRole('button', { name: words.duplicateCard, hidden: true }))
      .toBeInTheDocument()
  })

  it('uses design-system dock keys with intent-delayed shortcut tooltips', () => {
    vi.useFakeTimers()
    renderDock()

    const select = screen.getByRole('button', { name: words.toolSelect })
    expect(select).toHaveClass('e-dock-key')
    expect(select).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: words.toolPan })).toHaveAttribute('aria-pressed', 'false')
    expect(select).not.toHaveAttribute('title')
    const addNote = screen.getByRole('button', { name: words.addNote })
    expect(addNote).toHaveClass('e-button--quiet')
    expect(addNote).not.toHaveClass('e-button--primary')
    expect(addNote).not.toHaveAttribute('aria-pressed')
    const undo = screen.getByRole('button', { name: words.undo })
    expect(undo).toBeDisabled()
    expect(undo).not.toHaveAttribute('aria-pressed')

    fireEvent.pointerEnter(select)
    act(() => vi.advanceTimersByTime(599))
    expect(screen.queryByRole('tooltip')).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByRole('tooltip')).toHaveTextContent('SELECT · V')

    fireEvent.pointerLeave(select)
    const move = screen.getByRole('button', { name: words.toolPan })
    fireEvent.pointerEnter(move)
    act(() => vi.advanceTimersByTime(600))
    expect(screen.getByRole('tooltip').querySelector('.shortcut-spacebar-icon')).toHaveAccessibleName(words.spacebar)
  })

  it('retires open contextual menus when the tray closes without collapsing its keys', async () => {
    const user = userEvent.setup()
    useGraph.getState().addCard('group', { x: 400, y: 400 })
    const cardId = useGraph.getState().addCard('note', { x: 120, y: 120 })
    useGraph.setState({
      selection: { kind: 'card', id: cardId },
      selectedCardIds: [cardId],
    })
    renderDock()

    const tray = screen.getByRole('toolbar', { name: words.selectedCardActions })
    await user.click(within(tray).getByRole('button', { name: words.notInGroup }))
    const menu = screen.getByRole('menu', { name: words.groupMode })
    const rows = within(menu).getAllByRole('menuitemradio')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.firstElementChild).toHaveTextContent(/\S/)
      expect(row.lastElementChild).toHaveClass('dock-check-slot')
    }

    act(() => useGraph.setState({ selection: null, selectedCardIds: [] }))

    expect(tray).toHaveAttribute('aria-hidden', 'true')
    await waitFor(() => expect(document.querySelector('.dock-popover')).toBeNull())
    expect(within(tray).getByRole('button', { name: words.duplicateCard, hidden: true }))
      .toBeInTheDocument()
  })

  it('deletes a captured group target only after the shared confirmation resolves', async () => {
    const user = userEvent.setup()
    const memberId = useGraph.getState().addCard('note', { x: 80, y: 80 })
    const groupId = useGraph.getState().addCard('group', { x: 40, y: 40 })
    useGraph.getState().addCardToGroup(memberId, groupId)
    useGraph.setState({
      selection: { kind: 'card', id: groupId },
      selectedCardIds: [groupId],
    })
    renderDock()

    const deleteGroup = screen.getByRole('button', { name: words.deleteGroup })
    await user.click(deleteGroup)
    const cancelledDialog = await screen.findByRole('dialog', { name: words.deleteGroup })
    expect(cancelledDialog).toHaveTextContent(words.deleteGroupConfirm)
    expect(useGraph.getState().cards.some(card => card.id === groupId)).toBe(true)

    await user.click(within(cancelledDialog).getByRole('button', { name: words.cancel }))
    fireEvent.transitionEnd(cancelledDialog.parentElement!, { propertyName: 'opacity' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: words.deleteGroup })).toBeNull())
    expect(useGraph.getState().cards.some(card => card.id === groupId)).toBe(true)

    await user.click(deleteGroup)
    const confirmedDialog = await screen.findByRole('dialog', { name: words.deleteGroup })
    await user.click(within(confirmedDialog).getByRole('button', { name: words.deleteGroup }))
    fireEvent.transitionEnd(confirmedDialog.parentElement!, { propertyName: 'opacity' })

    await waitFor(() => expect(useGraph.getState().cards.some(card => card.id === groupId)).toBe(false))
    expect(useGraph.getState().cards.find(card => card.id === memberId)?.groupId).toBeUndefined()
  })

  it('keeps tool controls and keyboard shortcuts mapped to graph-store outcomes', async () => {
    const user = userEvent.setup()
    renderDock()

    await user.click(screen.getByRole('button', { name: words.toolPan }))
    expect(useGraph.getState().activeTool).toBe('pan')

    fireEvent.keyDown(window, { key: 'h' })
    expect(useGraph.getState().activeTool).toBe('highlight')

    fireEvent.keyDown(window, { code: 'Space', key: ' ' })
    expect(useGraph.getState().activeTool).toBe('pan')
    expect(screen.getByRole('button', { name: words.toolPan })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.keyUp(window, { key: 'h' })
    expect(useGraph.getState().activeTool).toBe('pan')
    fireEvent.keyUp(window, { code: 'Space', key: ' ' })
    expect(useGraph.getState().activeTool).toBe('highlight')

    const before = useGraph.getState().cards.length
    fireEvent.keyDown(window, { key: 'n' })
    expect(useGraph.getState().activeTool).toBe('select')
    expect(useGraph.getState().cards).toHaveLength(before + 1)
    const cards = useGraph.getState().cards
    expect(cards[cards.length - 1]?.kind).toBe('note')

    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    fireEvent.keyDown(field, { code: 'Space', key: ' ' })
    expect(useGraph.getState().activeTool).toBe('select')
    field.remove()
  })

  it('opens one dock popup at a time and lets a held Space keep a clicked tool', async () => {
    const user = userEvent.setup()
    useGraph.getState().addCard('group', { x: 400, y: 400 })
    const cardId = useGraph.getState().addCard('note', { x: 120, y: 120 })
    useGraph.setState({ selection: { kind: 'card', id: cardId }, selectedCardIds: [cardId] })
    renderDock()

    const modKey = screen.getByRole('button', { name: words.addMod })
    const tray = screen.getByRole('toolbar', { name: words.selectedCardActions })
    const groupKey = within(tray).getByRole('button', { name: words.notInGroup })
    const expanded = () => Array.from(document.querySelectorAll('[aria-expanded="true"]'))

    await user.click(modKey)
    expect(screen.getByRole('menu', { name: words.modLibrary })).toBeInTheDocument()
    await user.click(groupKey)
    expect(screen.queryByRole('menu', { name: words.modLibrary })).toBeNull()
    expect(screen.getByRole('menu', { name: words.groupMode })).toBeInTheDocument()
    expect(expanded()).toEqual([groupKey])

    await user.click(modKey)
    expect(screen.queryByRole('menu', { name: words.groupMode })).toBeNull()
    expect(screen.getByRole('menu', { name: words.modLibrary })).toBeInTheDocument()
    expect(expanded()).toEqual([modKey])

    fireEvent.keyDown(window, { key: 'h' })
    expect(screen.queryByRole('menu', { name: words.modLibrary })).toBeNull()
    expect(document.querySelectorAll('.highlighter-pen-bar')).toHaveLength(1)
    expect(expanded()).toEqual([])

    fireEvent.keyDown(window, { code: 'Space', key: ' ' })
    expect(useGraph.getState().activeTool).toBe('pan')
    await user.click(screen.getByRole('button', { name: words.toolSelect }))
    expect(useGraph.getState().activeTool).toBe('pan')
    fireEvent.keyUp(window, { code: 'Space', key: ' ' })
    expect(useGraph.getState().activeTool).toBe('select')
  })

  it('follows tool changes made outside the dock', () => {
    renderDock()
    act(() => useGraph.getState().setActiveTool('highlight'))
    expect(screen.getByRole('button', { name: words.toolHighlighter })).toHaveAttribute('aria-pressed', 'true')
    act(() => useGraph.getState().setActiveTool('select'))
    expect(screen.getByRole('button', { name: words.toolSelect })).toHaveAttribute('aria-pressed', 'true')
    expect(useGraph.getState().activeTool).toBe('select')
  })

  it('keeps selection grouping wired through the contextual tray', async () => {
    const user = userEvent.setup()
    const firstId = useGraph.getState().addCard('note', { x: 40, y: 40 })
    const secondId = useGraph.getState().addCard('askAi', { x: 240, y: 40 })
    useGraph.setState({ selection: null, selectedCardIds: [firstId, secondId] })
    renderDock()

    const groupBtn = screen.getByRole('button', { name: words.groupSelection })
    expect(groupBtn).toHaveClass('e-button--quiet')
    expect(groupBtn).not.toHaveClass('e-button--primary')
    await user.click(groupBtn)

    const group = useGraph.getState().cards.find(card => card.kind === 'group')
    expect(group).toBeDefined()
    expect(useGraph.getState().cards.find(card => card.id === firstId)?.groupId).toBe(group?.id)
    expect(useGraph.getState().cards.find(card => card.id === secondId)?.groupId).toBe(group?.id)
  })
})

describe('Mod library menu', () => {
  beforeEach(() => {
    useGraph.setState({
      cards: [],
      connections: [],
      outputs: [],
      runs: [],
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      hydrated: false,
      activeTool: 'select',
      settings: {
        ...useGraph.getState().settings,
        profileModLibrary: [
          {
            templateId: 'saved-library-mod',
            mod: createSeedMod('switch', {
              title: 'MY FOCUS MOD',
              createId: (_, ordinal) => `saved-switch-${ordinal}`,
            }),
          },
        ],
      },
    })
  })

  afterEach(cleanup)

  it('navigates both columns and the full-width saved row', async () => {
    const user = userEvent.setup()
    renderDock()
    await user.click(screen.getByRole('button', { name: words.addMod }))
    const rows = screen.getAllByRole('menuitem')
    expect(rows[0]).toHaveFocus()
    await user.keyboard('{ArrowRight}{ArrowDown}')
    expect(rows[3]).toHaveFocus()
    await user.keyboard('{ArrowLeft}{ArrowUp}')
    expect(rows[0]).toHaveFocus()
    await user.keyboard('{End}')
    expect(rows[11]).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(rows[10]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(rows[11]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(rows[0]).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu', { name: words.modLibrary })).toBeNull()
    expect(screen.getByRole('button', { name: words.addMod })).toHaveFocus()
  })

  it('lists one plain row per kind plus saved Mods and stamps a detached v2 Mod', async () => {
    const user = userEvent.setup()
    renderDock()

    await user.click(screen.getByRole('button', { name: words.addMod }))
    const library = screen.getByRole('menu', { name: words.modLibrary })
    expect(library).not.toHaveTextContent(/template|instance|built-in|blank|add from/i)

    const rows = within(library).getAllByRole('menuitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'MIXER', 'FILTER', 'SLIDER', 'DIAL', 'COUNT', 'SWITCH',
      'PAD', 'SELECT', 'ORDER', 'RADAR', 'MATRIX',
      'MY FOCUS MOD',
    ])

    rows.forEach((row, index) => {
      const icon = row.querySelector('svg.mod-kind-icon')
      expect(icon).toHaveAttribute('aria-hidden', 'true')
      expect(icon).toHaveAttribute('data-mod-kind-icon', index === 11 ? 'switch' : row.textContent?.toLowerCase())
    })
    expect(rows[11]).toHaveClass('saved', 'first-saved')

    await user.click(within(library).getByRole('menuitem', { name: 'SELECT' }))
    const stamped = useGraph.getState().cards[0]?.modV2
    expect(stamped).toMatchObject({ kind: 'select', title: 'AUDIENCE' })
    expect(useGraph.getState().cards[0]).not.toHaveProperty('mod')

    await user.click(screen.getByRole('button', { name: words.addMod }))
    const reopened = screen.getByRole('menu', { name: words.modLibrary })
    await user.click(within(reopened).getByRole('menuitem', { name: 'MY FOCUS MOD' }))
    expect(useGraph.getState().cards[1]?.modV2).toMatchObject({
      kind: 'switch',
      title: 'MY FOCUS MOD',
    })
  })

  it('sizes planar wells generously when added from the menu', async () => {
    const user = userEvent.setup()
    renderDock()

    await user.click(screen.getByRole('button', { name: words.addMod }))
    await user.click(screen.getByRole('menuitem', { name: 'RADAR' }))
    expect(useGraph.getState().cards[0]?.size).toEqual({ width: 400, height: 350 })

    await user.click(screen.getByRole('button', { name: words.addMod }))
    await user.click(screen.getByRole('menuitem', { name: 'PAD' }))
    expect(useGraph.getState().cards[1]?.size).toEqual({ width: 400, height: 350 })

    await user.click(screen.getByRole('button', { name: words.addMod }))
    await user.click(screen.getByRole('menuitem', { name: 'SLIDER' }))
    expect(useGraph.getState().cards[2]?.size).toBeUndefined()
  })

  it('highlights the Mod dock key and previews each Mod face before adding', async () => {
    const user = userEvent.setup()
    renderDock()

    const modKey = screen.getByRole('button', { name: words.addMod })
    expect(modKey).toHaveClass('dock-mod-key')

    await user.click(modKey)
    const library = screen.getByRole('menu', { name: words.modLibrary })
    const preview = library.querySelector<HTMLElement>('.mod-library-preview')!
    expect(preview).toBeTruthy()
    expect(preview.querySelector('.mod-face-host')).toHaveAttribute('data-mod-face-kind', 'mixer')

    await user.hover(within(library).getByRole('menuitem', { name: 'RADAR' }))
    expect(preview.querySelector('.mod-face-host')).toHaveAttribute('data-mod-face-kind', 'radar')
    expect(preview.querySelector('.mod-library-preview__title')?.textContent).toBeTruthy()
    expect(preview.querySelector('.mod-library-preview__prompt')?.textContent?.trim().length).toBeGreaterThan(0)

    await user.hover(within(library).getByRole('menuitem', { name: 'FILTER' }))
    expect(preview.querySelector('.mod-face-host')).toHaveAttribute('data-mod-face-kind', 'filter')
    await user.click(preview)
    expect(useGraph.getState().cards).toHaveLength(0)
    expect(screen.getByRole('menu', { name: words.modLibrary })).toBeInTheDocument()

    await user.click(within(library).getByRole('menuitem', { name: 'RADAR' }))
    expect(useGraph.getState().cards[0]?.modV2?.kind).toBe('radar')
  })
})
