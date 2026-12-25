// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiProvider } from '../../brain/aiProviderTypes'
import { FloatingPortalScope } from '../../ui/primitives'
import { CliSkillComposer, type CliSkillAgent } from './CliSkillComposer'

const workspaceId = 'e368bff4-7c5c-4d87-b16e-0b17d75b68a3'
const skills = [
  { name: 'review', description: 'Review the current changes' },
  { name: 'build-ui', description: 'Build an interface' },
]
const discover = vi.fn(async () => skills)
const originalBridge = Object.getOwnPropertyDescriptor(window, 'eidoWorkspaces')

function Composer({
  provider = 'codex',
  text = '',
  folder = workspaceId,
  active = true,
  onChange = vi.fn(),
  onSend = vi.fn(),
  agents,
  onChooseAgent = vi.fn(),
}: {
  provider?: AiProvider
  text?: string
  folder?: string
  active?: boolean
  onChange?: (text: string) => void
  onSend?: () => void
  agents?: readonly CliSkillAgent[]
  onChooseAgent?: (id: string) => void
}) {
  const [draft, setDraft] = useState(text)
  return <FloatingPortalScope className="test-floating-scope">
    <CliSkillComposer provider={provider} workspaceId={folder} text={draft} active={active} agents={agents} onChooseAgent={onChooseAgent}
      onChange={(next) => { setDraft(next); onChange(next) }}>
      <textarea aria-label="Task" value={draft} onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') onSend() }} />
    </CliSkillComposer>
  </FloatingPortalScope>
}

beforeEach(() => {
  discover.mockReset().mockResolvedValue(skills)
  Object.defineProperty(window, 'eidoWorkspaces', {
    configurable: true,
    value: { skills: discover },
  })
})

afterEach(() => {
  cleanup()
  if (originalBridge) Object.defineProperty(window, 'eidoWorkspaces', originalBridge)
  else Reflect.deleteProperty(window, 'eidoWorkspaces')
})

describe('CliSkillComposer', () => {
  it('does not discover or offer native skills for OpenRouter', () => {
    render(<Composer provider="openrouter" text="/" />)

    expect(discover).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Skills' })).not.toBeInTheDocument()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('discovers installed skills only after the person requests them', async () => {
    const user = userEvent.setup()
    render(<Composer text="Review the board." />)

    expect(discover).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

    expect(screen.queryByRole('button', { name: 'Skills' })).not.toBeInTheDocument()
    await user.clear(screen.getByRole('textbox', { name: 'Task' }))
    await user.type(screen.getByRole('textbox', { name: 'Task' }), '/')

    expect(await screen.findByRole('option', { name: /^\/review/ })).toBeInTheDocument()
    expect(discover).toHaveBeenCalledExactlyOnceWith('codex', workspaceId)
  })

  it('filters slash prefixes and selects with Enter without submitting the task', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    const onChange = vi.fn()
    render(<Composer onSend={onSend} onChange={onChange} />)

    await user.type(screen.getByRole('textbox', { name: 'Task' }), '/bui')
    expect(await screen.findByRole('option', { name: /^\/build-ui/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /^\/review/ })).not.toBeInTheDocument()

    await user.keyboard('{Enter}')

    expect(onChange).toHaveBeenCalledExactlyOnceWith('/build-ui ')
    expect(screen.getByRole('textbox', { name: 'Task' })).toHaveValue('/build-ui ')
    expect(screen.getByRole('textbox', { name: 'Task' })).toHaveFocus()
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('keeps a quick Enter in the draft until discovery finishes', async () => {
    let discovered!: (items: typeof skills) => void
    discover.mockReturnValueOnce(new Promise(resolve => { discovered = resolve }))
    const onSend = vi.fn()
    render(<Composer text="/bui" onSend={onSend} />)
    const input = screen.getByRole('textbox', { name: 'Task' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(input).toHaveValue('/bui')
    discovered(skills)
    await screen.findByRole('option', { name: /^\/build-ui/ })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('/build-ui ')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('uses arrows to move and Tab to choose from the /skills discovery alias', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Composer text="/skills" onChange={onChange} />)

    const first = await screen.findByRole('option', { name: /^\/review/ })
    const second = screen.getByRole('option', { name: /^\/build-ui/ })
    expect(first).toHaveAttribute('aria-selected', 'true')
    expect(second).toHaveAttribute('aria-selected', 'false')

    screen.getByRole('textbox', { name: 'Task' }).focus()
    await user.keyboard('{ArrowDown}')
    expect(second).toHaveAttribute('aria-selected', 'true')
    expect(onChange).not.toHaveBeenCalled()
    await user.keyboard('{Tab}')

    expect(onChange).toHaveBeenCalledExactlyOnceWith('/build-ui ')
    expect(screen.getByRole('textbox', { name: 'Task' })).toHaveFocus()
  })

  it('keeps a selection made immediately after completing a command', async () => {
    render(<Composer text="/rev" />)
    const task = screen.getByRole('textbox', { name: 'Task' }) as HTMLTextAreaElement
    task.focus()
    await screen.findByRole('option', { name: /^\/review/ })
    fireEvent.keyDown(task, { key: 'Enter' })
    expect(task.value).toBe('/review ')
    task.select()
    await new Promise(resolve => requestAnimationFrame(resolve))
    expect([task.selectionStart, task.selectionEnd]).toEqual([0, task.value.length])
  })

  it('preserves existing arguments when an installed skill is chosen by pointer', async () => {
    const user = userEvent.setup()
    const onSend = vi.fn()
    const onChange = vi.fn()
    render(<Composer text={'/rev Keep this instruction.\nAnd this one.'} onChange={onChange} onSend={onSend} />)

    expect(discover).not.toHaveBeenCalled()
    const task = screen.getByRole('textbox', { name: 'Task' }) as HTMLTextAreaElement
    task.focus()
    task.setSelectionRange(4, 4)
    fireEvent.select(task)
    await user.click(await screen.findByRole('option', { name: /^\/review/ }))

    expect(onChange).toHaveBeenCalledExactlyOnceWith('/review Keep this instruction.\nAnd this one.')
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Task' })).toHaveFocus()
  })

  it('dismisses on Escape without changing the draft and reopens for a changed prefix', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<Composer text="/" onChange={onChange} />)
    await screen.findByRole('option', { name: /^\/review/ })

    const task = screen.getByRole('textbox', { name: 'Task' })
    task.focus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(task).toHaveValue('/')
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.change(task, { target: { value: '/rev' } })
    expect(await screen.findByRole('option', { name: /^\/review/ })).toBeInTheDocument()
    expect(discover).toHaveBeenCalledTimes(1)
  })

  it('omits ambiguous and invalid installed skill names', async () => {
    discover.mockResolvedValue([
      ...skills,
      { name: 'duplicate', description: 'First copy' },
      { name: 'duplicate', description: 'Second copy' },
      { name: '../outside', description: 'Not a skill command' },
    ])
    render(<Composer text="/" />)

    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2))
    expect(screen.getByRole('option', { name: /^\/review/ })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: /^\/build-ui/ })).toBeInTheDocument()
  })

  it('shows one row per recipient, with no OpenRouter discovery or repeated provider scan', async () => {
    const onChooseAgent = vi.fn()
    const onSend = vi.fn()
    render(<Composer provider="openrouter" text="/rev" agents={[
      { id: 'claude', provider: 'claude-code', label: 'Claude' },
      { id: 'codex', provider: 'codex', label: 'Codex' },
      { id: 'second-codex', provider: 'codex', label: 'Second Codex' },
    ]} onChooseAgent={onChooseAgent} onSend={onSend} />)
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3))
    expect(discover).toHaveBeenCalledTimes(2)
    expect(discover).toHaveBeenCalledWith('codex', workspaceId)
    expect(discover).toHaveBeenCalledWith('claude-code', workspaceId)
    fireEvent.click(screen.getByRole('option', { name: /Second Codex/ }))
    expect(onChooseAgent).toHaveBeenCalledExactlyOnceWith('second-codex', 'review')
    expect(screen.getByRole('textbox', { name: 'Task' })).toHaveValue('/review ')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps manual typing independent of recipient selection', async () => {
    const onChooseAgent = vi.fn()
    render(<Composer text="/review Explain this" agents={[{ id: 'codex', provider: 'codex', label: 'Codex' }]} onChooseAgent={onChooseAgent} />)
    expect(discover).not.toHaveBeenCalled()
    expect(onChooseAgent).not.toHaveBeenCalled()
  })

  it('does not discover for an explicitly empty eligible group', () => {
    render(<Composer text="/" agents={[]} />)
    expect(discover).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('searches descriptions and links the selected option to the editor', async () => {
    render(<Composer text="/interface" />)
    const option = await screen.findByRole('option', { name: /^\/build-ui/ })
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Task' })).toHaveAttribute('aria-activedescendant', option.id)
    })
    expect(screen.queryByRole('option', { name: /^\/review/ })).not.toBeInTheDocument()
  })

  it('does not choose or send an IME confirmation', async () => {
    const onChange = vi.fn()
    const onSend = vi.fn()
    render(<Composer text="/" onChange={onChange} onSend={onSend} />)
    await screen.findByRole('option', { name: /^\/review/ })
    const input = screen.getByRole('textbox', { name: 'Task' })
    fireEvent.compositionStart(input)
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true, keyCode: 229 })
    expect(onChange).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.compositionEnd(input)
    expect(await screen.findByRole('option', { name: /^\/review/ })).toBeInTheDocument()
  })

  it('keeps empty searches in the draft on Enter and exposes a useful status', async () => {
    const onSend = vi.fn()
    render(<Composer text="/zzzz" onSend={onSend} />)
    expect(await screen.findByText('No matching installed skills.')).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Task' }), { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Task' })).toHaveValue('/zzzz')
  })

  it('does not discover skills while the composer is inactive', () => {
    render(<Composer text="/" active={false} />)

    expect(discover).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Skills' })).not.toBeInTheDocument()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })
})
