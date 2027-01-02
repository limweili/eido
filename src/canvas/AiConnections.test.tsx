// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { OverlayProvider } from '../ui/overlays'
import { AiConnectionList, ToolUpdateRow } from './AiConnections'
import { useCliModels } from '../brain/cliModels'
import { useGraph } from '../graph/store'
import { DEFAULT_LOCAL_HARNESS_SETTINGS } from '../brain/aiProviderTypes'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each(['choose', 'settings'] as const)('distinguishes file agents and Chat during %s', async mode => {
  const request = vi.fn(async (_provider: string, _operation: string) => 'ready')
  const choose = vi.fn()
  const manageKey = vi.fn()
  const onDefault = vi.fn()
  vi.stubGlobal('eidoCliSetup', { request })
  render(<OverlayProvider>
    {mode === 'choose' ? (
      <AiConnectionList mode={mode} choose={choose} hasKey={false} manageKey={manageKey} />
    ) : (
      <AiConnectionList mode={mode} commands={DEFAULT_LOCAL_HARNESS_SETTINGS} hasKey={false}
        keyEditor={<input aria-label="Key" />} showKey={false} defaultProvider="openrouter" onDefault={onDefault} />
    )}
  </OverlayProvider>)
  expect(screen.getByRole('heading', { name: /Agents.*Work in your folders/ })).toBeVisible()
  expect(screen.getByRole('heading', { name: /Chats.*Can’t open your folders/ })).toBeVisible()
  const codex = within(screen.getByRole('group', { name: 'Codex' }))
  expect(screen.queryByRole('switch')).toBeNull()
  if (mode === 'choose') {
    expect(await codex.findByRole('button', { name: 'Use Codex' })).toBeVisible()
    expect(codex.getAllByRole('button')).toHaveLength(1)
  } else {
    expect(await codex.findByText('Connected')).toBeVisible()
    expect(codex.getByRole('button', { name: 'Disconnect Codex' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /Use / })).toBeNull()
    await userEvent.setup().click(codex.getByRole('button', { name: 'Set default' }))
    expect(onDefault).toHaveBeenCalledWith('codex')
  }
  await userEvent.setup().click(screen.getByRole('button', {
    name: 'Add key',
  }))
  if (mode === 'choose') expect(manageKey).toHaveBeenCalledOnce()
  else expect(screen.getByLabelText('Key')).toBeVisible()
  expect(choose).not.toHaveBeenCalled()
  expect(request.mock.calls.every(call => call[1] === 'status')).toBe(true)
})

it('says that a setup tool may still run when Eido could not stop it', async () => {
  vi.stubGlobal('eidoCliSetup', { request: vi.fn(async (provider: string) => provider === 'codex' ? 'still-running' : 'ready') })
  render(<OverlayProvider><AiConnectionList mode="choose" choose={vi.fn()} hasKey={false} manageKey={vi.fn()} /></OverlayProvider>)
  await userEvent.setup().click(screen.getByRole('button', { name: 'Check again' }))
  const codex = within(screen.getByRole('group', { name: 'Codex' }))
  expect(await codex.findByText('This may still be running. Restart your computer to stop it.')).toBeVisible()
  expect(codex.queryByRole('link', { name: 'Setup help' })).toBeNull()
  expect(codex.getByRole('button', { name: 'Retry' })).toBeVisible()
})

it.each([
  ['signed-out', 'Sign in', 'Continue in your browser.'],
  ['missing', 'Install', 'Installing…'],
])('says that Eido stops a tool after its time limit (%s)', async (before, start, working) => {
  let limit!: () => void
  let answer!: (result: string) => void
  vi.stubGlobal('eidoCliSetup', { request: vi.fn((_provider: string, operation: string, onStopping?: () => void) => operation === 'status'
    ? Promise.resolve(before)
    : new Promise(resolve => { limit = onStopping!; answer = resolve })) })
  render(<OverlayProvider><AiConnectionList mode="choose" choose={vi.fn()} hasKey={false} manageKey={vi.fn()} /></OverlayProvider>)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Check again' }))
  const codex = within(screen.getByRole('group', { name: 'Codex' }))
  await user.click(await codex.findByRole('button', { name: start }))
  expect(codex.getByText(working)).toBeVisible()
  act(() => limit())
  expect(codex.getByText('Stopping…')).toBeVisible()
  expect(codex.queryByText(working)).toBeNull()
  expect(codex.queryByRole('link', { name: 'Setup help' })).toBeNull()
  expect(codex.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await act(async () => answer('timeout'))
  expect(codex.getByText('This took too long.')).toBeVisible()
  await user.click(codex.getByRole('button', { name: 'Retry' }))
  await user.click(await codex.findByRole('button', { name: start }))
  await act(async () => answer(before))
  act(() => limit())
  await user.click(codex.getByRole('button', { name: start }))
  expect(codex.getByText(working)).toBeVisible()
  expect(codex.getByRole('button', { name: 'Cancel' })).toBeEnabled()
  await act(async () => answer('timeout'))
})

it('updates a tool on request, then shows its new models and keeps it connected', async () => {
  let answer!: (result: string) => void
  const request = vi.fn((_provider: string, operation: string) => operation === 'update'
    ? new Promise(resolve => { answer = resolve }) : Promise.resolve('ready'))
  const models = vi.fn(async () => [{ id: 'opus', name: 'Opus 5.6' }])
  vi.stubGlobal('eidoCliSetup', { request, models })
  const Names = () => <p>{useCliModels()['claude-code']?.models.map(model => model.name)}</p>
  render(<OverlayProvider>
    <AiConnectionList mode="choose" choose={vi.fn()} hasKey={false} manageKey={vi.fn()} />
    <ToolUpdateRow id="claude-code" /><Names />
  </OverlayProvider>)
  const user = userEvent.setup()
  const claude = within(screen.getByRole('group', { name: 'Claude Code' }))
  await user.click(screen.getByRole('button', { name: 'Check again' }))
  await claude.findByRole('button', { name: 'Use Claude Code' })

  await user.click(screen.getByRole('button', { name: 'Update Claude Code' }))
  expect(claude.getByText('Updating…')).toBeVisible()
  expect(models).not.toHaveBeenCalled()
  await act(async () => answer('ready'))
  expect(screen.getByText('Update finished.')).toBeVisible()
  expect(request.mock.calls.filter(call => call[0] === 'claude-code').slice(-1)[0]?.[1]).toBe('status')
  expect(screen.getByText('Opus 5.6')).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'Update Claude Code' }))
  await act(async () => answer('failed'))
  expect(screen.getByText('Couldn’t update. Run “claude update” in a terminal.')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Check again' }))
  expect(screen.getByText('Couldn’t update. Run “claude update” in a terminal.')).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Update Claude Code' }))
  await act(async () => answer('unchanged'))
  expect(screen.getByText(/^Claude Code did not change\./)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Update Claude Code' }))
  await act(async () => answer('cancelled'))
  expect(screen.getByText(/^This list comes from Claude Code\./)).toBeVisible()
  expect(claude.getByRole('button', { name: 'Use Claude Code' })).toBeVisible()
})

it.each([
  ['missing', undefined], ['ready', { command: 'claude', paused: true }], ['ready', { command: '/opt/claude' }],
] as const)('offers no update for a tool that Eido cannot update (%s, %o)', async (status, claude) => {
  vi.stubGlobal('eidoCliSetup', { request: vi.fn(async () => status), models: vi.fn(async () => []) })
  const settings = useGraph.getState().settings
  const view = () => <OverlayProvider>
    <AiConnectionList mode="choose" choose={vi.fn()} hasKey={false} manageKey={vi.fn()} />
    <ToolUpdateRow id="claude-code" /><ToolUpdateRow id="codex" />
  </OverlayProvider>
  try {
    render(view())
    await userEvent.setup().click(screen.getByRole('button', { name: 'Check again' }))
    if (status === 'ready') expect(await screen.findByRole('button', { name: 'Update Claude Code' })).toBeVisible()
    act(() => useGraph.setState({ settings: { ...settings, harnesses: { ...DEFAULT_LOCAL_HARNESS_SETTINGS, ...(claude ? { 'claude-code': claude } : {}) } } }))
    if (status === 'ready') expect(screen.getByRole('button', { name: 'Update Codex' })).toBeVisible()
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Update Claude Code' })).toBeNull())
  } finally { useGraph.setState({ settings }) }
})
