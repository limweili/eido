// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { OverlayProvider } from '../ui/overlays'
import { AiConnectionList } from './AiConnections'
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
