// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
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
