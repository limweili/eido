// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readModContext } from '../prompt'
import { createSeedMod } from '../seeds'
import { ModContextPopover, modContextWords } from './contextPopover'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const trigger = <button type="button">Context</button>

describe('Mod context popover', () => {
  it('keeps its headings to two words, with no em dash in any copy', () => {
    expect(modContextWords.aiContext).toBe('AI context')
    expect(modContextWords.aiGuide).toBe('AI guide')
    for (const heading of [modContextWords.aiContext, modContextWords.aiGuide]) {
      expect(heading.split(/\s+/)).toHaveLength(2)
    }
    for (const copy of Object.values(modContextWords)) {
      expect(copy).not.toContain(String.fromCharCode(0x2014))
    }
    expect(Object.keys(modContextWords)).not.toContain('sendsToAi')
    expect(Object.keys(modContextWords)).not.toContain('howAiReadsIt')
  })

  it('renders the shared live sentence projection, with silent lines muted and accent emphasis', () => {
    const mod = createSeedMod('switch', {
      createId: (_, ordinal) => `switch-part-${ordinal}`,
    })
    mod.accent = '#F1666D'

    render(<ModContextPopover mod={mod} open onOpenChange={vi.fn()} trigger={trigger} />)

    const dialog = screen.getByRole('dialog', { name: 'Mod context' })
    const sentences = within(dialog).getAllByRole('listitem')
    expect(sentences.map((sentence) => sentence.textContent)).toEqual([
      'Cite sources.',
      'End with a summary.',
      'allow jargon is off, says nothing.',
    ])
    expect(sentences.map((sentence) => sentence.classList.contains('is-muted'))).toEqual([
      false,
      false,
      true,
    ])
    expect(dialog.style.getPropertyValue('--e-mod-face-accent')).toBe('#F1666D')
  })

  it('highlights each live value with the generator markup', () => {
    const mod = createSeedMod('slider', {
      createId: (_, ordinal) => `slider-part-${ordinal}`,
    })
    render(<ModContextPopover mod={mod} open onOpenChange={vi.fn()} trigger={trigger} />)

    const dialog = screen.getByRole('dialog', { name: 'Mod context' })
    const values = Array.from(dialog.querySelectorAll('li b')).map((value) => value.textContent)
    expect(values).toEqual(['62%', '35%'])
    expect(within(dialog).getByText('AI context')).toBeInTheDocument()
    expect(within(dialog).queryByText('Sends to AI')).toBeNull()
  })

  it('shows the AI guide read-only and re-syncs it with live Mod state', () => {
    const mod = createSeedMod('count', {
      createId: (_, ordinal) => `count-part-${ordinal}`,
    })
    mod.state.mode = 'ratio'
    mod.state.steps = 4
    const view = render(<ModContextPopover mod={mod} open onOpenChange={vi.fn()} trigger={trigger} />)

    const dialog = screen.getByRole('dialog', { name: 'Mod context' })
    const note = within(dialog).getByRole('region', { name: 'AI guide' })
    expect(note).toHaveTextContent(
      'Each value is a proportion out of 4. Read it as a share, not an exact count.',
    )
    expect(within(dialog).queryByRole('textbox')).toBeNull()
    expect(within(note).queryByText('Custom')).toBeNull()

    const changed = structuredClone(mod)
    changed.state.steps = 7
    view.rerender(<ModContextPopover mod={changed} open onOpenChange={vi.fn()} trigger={trigger} />)
    expect(note).toHaveTextContent(
      'Each value is a proportion out of 7. Read it as a share, not an exact count.',
    )
    expect(note.textContent).toContain(readModContext(changed).treatment)
  })

  it('marks Custom only for a real override', () => {
    const mod = createSeedMod('count', {
      createId: (_, ordinal) => `count-part-${ordinal}`,
    })
    mod.state.mode = 'ratio'
    mod.state.steps = 4
    mod.treatOverride = 'Each value is a proportion out of 4. Read it as a share, not an exact count.'
    const view = render(<ModContextPopover mod={mod} open onOpenChange={vi.fn()} trigger={trigger} />)
    const note = () => screen.getByRole('region', { name: 'AI guide' })
    expect(within(note()).queryByText('Custom')).toBeNull()

    const custom = structuredClone(mod)
    custom.treatOverride = 'Read the scale as a strength, not a quota.'
    view.rerender(<ModContextPopover mod={custom} open onOpenChange={vi.fn()} trigger={trigger} />)
    expect(within(note()).getByText('Custom')).toBeInTheDocument()
    expect(note()).toHaveTextContent('Read the scale as a strength, not a quota.')
  })

  it('hands off to Settings through Edit prompts and Edit guide, and focuses Edit prompts first', async () => {
    const user = userEvent.setup()
    const onEditPrompts = vi.fn()
    const onEditTreatment = vi.fn()
    const mod = createSeedMod('slider', {
      createId: (_, ordinal) => `slider-part-${ordinal}`,
    })
    render(
      <ModContextPopover
        mod={mod}
        open
        onOpenChange={vi.fn()}
        onEditPrompts={onEditPrompts}
        onEditTreatment={onEditTreatment}
        trigger={trigger}
      />,
    )

    const editPrompts = screen.getByRole('button', { name: 'Edit prompts' })
    expect(editPrompts).toHaveFocus()
    await user.click(editPrompts)
    expect(onEditPrompts).toHaveBeenCalledOnce()
    const editGuide = screen.getByRole('button', { name: 'Edit AI guide' })
    expect(editGuide).toHaveTextContent('Edit guide')
    await user.click(editGuide)
    expect(onEditTreatment).toHaveBeenCalledOnce()
  })

  it('explains each handoff with a short Eido tooltip', () => {
    vi.useFakeTimers()
    const mod = createSeedMod('slider', {
      createId: (_, ordinal) => `slider-part-${ordinal}`,
    })
    render(
      <ModContextPopover
        mod={mod}
        open
        onOpenChange={vi.fn()}
        onEditPrompts={vi.fn()}
        onEditTreatment={vi.fn()}
        trigger={trigger}
      />,
    )
    for (const tip of [modContextWords.editPromptsTip, modContextWords.editGuideTip]) {
      expect(tip.split(/\s+/).length).toBeLessThanOrEqual(3)
    }

    const editPrompts = screen.getByRole('button', { name: 'Edit prompts' })
    fireEvent.pointerEnter(editPrompts)
    act(() => vi.advanceTimersByTime(600))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Open Mod settings')
    fireEvent.pointerLeave(editPrompts)
    act(() => vi.advanceTimersByTime(600))

    const editGuide = screen.getByRole('button', { name: 'Edit AI guide' })
    fireEvent.pointerEnter(editGuide)
    act(() => vi.advanceTimersByTime(600))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Edit AI guide')
    expect(editGuide.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id)
  })

  it('stays read-only without handoffs and focuses its heading instead', () => {
    const mod = createSeedMod('slider', {
      createId: (_, ordinal) => `slider-part-${ordinal}`,
    })
    render(<ModContextPopover mod={mod} open onOpenChange={vi.fn()} trigger={trigger} />)

    expect(screen.queryByRole('button', { name: 'Edit prompts' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit AI guide' })).toBeNull()
    expect(screen.getByRole('heading', { name: 'AI context' })).toHaveFocus()
  })

  it('opens as a dialog, contains board keys, and disposes its portal', async () => {
    const user = userEvent.setup()
    const boardKey = vi.fn()
    const mod = createSeedMod('slider', {
      createId: (_, ordinal) => `slider-part-${ordinal}`,
    })
    const view = render(
      <div onKeyDown={boardKey}>
        <ModContextPopover mod={mod} open onOpenChange={vi.fn()} onEditPrompts={vi.fn()} trigger={trigger} />
      </div>,
    )

    expect(screen.getByRole('button', { name: 'Context' })).toHaveAttribute('aria-haspopup', 'dialog')
    await user.keyboard('x')
    expect(boardKey).not.toHaveBeenCalled()

    view.unmount()
    expect(screen.queryByRole('dialog', { name: 'Mod context' })).toBeNull()
  })
})
