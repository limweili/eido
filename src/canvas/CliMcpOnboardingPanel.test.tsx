// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createBrowserFallbackCliMcpSnapshot,
  formatAntigravityConnectCommand,
  formatClaudeCodeConnectCommand,
  formatCodexConnectCommand,
  formatGenericMcpJsonConfig,
  type ConnectableExternalClientId,
  type EidoCliMcpBridge,
  type EidoCliMcpSetupSnapshot,
  type EidoCliMcpTestResult,
} from '../shared/eidoCliMcpContract'
import { words } from '../shared/words'
import { CliMcpOnboardingPanel } from './CliMcpOnboardingPanel'

const command = '/synthetic/bin/eido'
const browser = createBrowserFallbackCliMcpSnapshot()

function desktop(overrides: Partial<EidoCliMcpSetupSnapshot> = {}): EidoCliMcpSetupSnapshot {
  return {
    environment: 'packaged-desktop',
    platform: 'darwin',
    cliState: 'installed',
    cliCommandPath: command,
    cliInvokeCommand: command,
    canInstallCommand: false,
    liveGatewayReady: true,
    clients: {
      'claude-code': { ...browser.clients['claude-code'], installed: true },
      codex: { ...browser.clients.codex, installed: true },
      antigravity: { ...browser.clients.antigravity, installed: true },
    },
    ...overrides,
  }
}

function connected(id: ConnectableExternalClientId = 'claude-code') {
  const { clients } = desktop()
  return desktop({ clients: { ...clients, [id]: { ...clients[id], connected: true } } })
}

const success: EidoCliMcpTestResult = {
  ok: true,
  toolCount: 12,
  route: 'active-owner',
  latencyMs: 28,
  message: 'Test passed.',
}

function setupBridge(initial = desktop()) {
  return {
    inspect: vi.fn(async () => initial),
    installCommand: vi.fn(async () => ({ ok: true, message: 'Command is ready.', snapshot: desktop() })),
    connectClient: vi.fn(async (id: ConnectableExternalClientId) => ({
      ok: true,
      message: 'Restart your AI tool.',
      snapshot: connected(id),
    })),
    testConnection: vi.fn(async () => success),
  } satisfies EidoCliMcpBridge
}

function button(name: string) {
  return screen.getByRole('button', { name })
}

function expectPrimary(name?: string) {
  const buttons = [...document.querySelectorAll('.e-button--primary')]
  expect(buttons).toEqual(name ? [button(name)] : [])
}

function deferredSnapshot() {
  let resolve!: (snapshot: EidoCliMcpSetupSnapshot) => void
  const promise = new Promise<EidoCliMcpSetupSnapshot>(done => { resolve = done })
  return { promise, resolve }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('CliMcpOnboardingPanel', () => {
  it.each([
    ['not-installed', 'Not installed', 'Install eido'],
    ['needs-update', 'Update available', 'Update eido'],
  ] as const)('inspects %s and advances the primary action using the returned snapshot', async (cliState, label, action) => {
    const user = userEvent.setup()
    const bridge = setupBridge(desktop({ cliState, canInstallCommand: true, cliInvokeCommand: 'eido' }))
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)

    expect(await screen.findByText(label)).toBeVisible()
    expect(screen.getByText('2 quick steps to connect your AI tool')).toBeVisible()
    expect(screen.getByRole('radio', { name: 'Claude Code' })).toBeChecked()
    expectPrimary(action)
    await user.click(button(action))
    expect(bridge.installCommand).toHaveBeenCalledTimes(1)
    expect(bridge.inspect).toHaveBeenCalledTimes(1)
    expect(screen.getByText('Command is ready.').closest('[aria-live="polite"]')).toBeTruthy()
    expect(screen.getByText('Installed')).toBeVisible()
    expect(screen.getByText('1 quick step left to connect your AI tool')).toBeVisible()
    expect(screen.getByText(formatClaudeCodeConnectCommand(command, 'darwin'))).toBeVisible()
    expectPrimary('Connect Claude Code')
  })

  it.each([true, false])('never offers to overwrite a conflict (canInstallCommand = %s)', async canInstallCommand => {
    const bridge = setupBridge(desktop({ cliState: 'conflict', canInstallCommand }))
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    expect(await screen.findByText('Needs attention')).toBeVisible()
    expect(screen.getByText(words.cliMcpConflictHint)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Install eido' })).toBeNull()
    expectPrimary()
  })

  it.each([
    'The Eido check in Claude Code timed out. Click Refresh to try again.',
    'Could not check the Eido registration in Claude Code.',
    'The Eido server is disabled in Claude Code.',
    'Claude Code points to an old Eido command. Reconnect to update it.',
  ])('shows only the selected client detail in step 2: %s', async detail => {
    const user = userEvent.setup()
    const { clients } = desktop()
    const bridge = setupBridge(desktop({
      clients: { ...clients, 'claude-code': { ...clients['claude-code'], detail } },
    }))
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    const step = (await screen.findByRole('heading', { name: words.cliMcpConnectTitle })).closest('li')
    expect(step).toContainElement(screen.getByText(detail))
    expectPrimary('Connect Claude Code')
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    expect(screen.queryByText(detail)).toBeNull()
    expect(step?.querySelector('.t-hint')).toBeNull()
    expectPrimary('Connect Codex')
  })

  it('distinguishes an unavailable development command from a browser preview', async () => {
    const bridge = setupBridge(desktop({ environment: 'dev-desktop', cliState: 'dev-unavailable' }))
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    expect(await screen.findByText('Dev build')).toBeVisible()
    expect(screen.getByText(words.cliMcpDevHint)).toBeVisible()
    expect(screen.queryByText(words.cliMcpBrowserHint)).toBeNull()
    expectPrimary()
  })

  it('keeps setup details and the starter prompt copyable without a desktop bridge', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    render(<CliMcpOnboardingPanel />)
    expect(screen.getByText(/Browser preview/)).toBeVisible()
    expect(screen.getByText('Desktop app required')).toBeVisible()
    expect(screen.getByText(words.cliMcpBrowserHint)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Install eido' })).toBeNull()
    expect(button('Test connection')).toBeDisabled()
    expectPrimary()
    await user.click(button('Copy command'))
    expect(write).toHaveBeenLastCalledWith('claude mcp add --scope user eido -- eido mcp')
    expect(button('Copied')).toBeVisible()
    await user.click(button('Copy prompt'))
    expect(write).toHaveBeenLastCalledWith('Look at my open Eido board and map the main ideas left to right.')
  })

  it.each([
    ['claude-code', 'Claude Code', formatClaudeCodeConnectCommand],
    ['codex', 'Codex', formatCodexConnectCommand],
    ['antigravity', 'Antigravity', formatAntigravityConnectCommand],
  ] as const)('connects and reconnects %s, with its own copyable command', async (id, name, format) => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    const bridge = setupBridge()
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    await user.click(await screen.findByRole('radio', { name }))
    expect(screen.getByText(format(command, 'darwin'))).toBeVisible()
    expectPrimary(`Connect ${name}`)
    await user.click(button(`Connect ${name}`))
    expect(bridge.connectClient).toHaveBeenCalledWith(id)
    expect(screen.getByText(`Ready for ${name} · Live board sync active`)).toBeVisible()
    expect(screen.getByText('Connected')).toBeVisible()
    expect(screen.getByText('Restart your AI tool.').closest('[aria-live="polite"]')).toBeTruthy()
    expectPrimary('Test connection')
    await user.click(button('Reconnect'))
    expect(bridge.connectClient.mock.calls).toEqual([[id], [id]])
    expectPrimary('Test connection')
    await user.click(button('Copy command'))
    expect(write).toHaveBeenCalledWith(format(command, 'darwin'))
    expect(button('Copied')).toHaveClass('e-button--ghost')
    await user.click(screen.getByRole('radio', { name: id === 'codex' ? 'Claude Code' : 'Codex' }))
    expect(screen.queryByText('Connected')).toBeNull()
    expect(screen.queryByText('Restart your AI tool.')).toBeNull()
    expect(button('Copy command')).toBeEnabled()
    expectPrimary(id === 'codex' ? 'Connect Claude Code' : 'Connect Codex')
  })

  it('copies the full path for Antigravity, because its app may not share the PATH of the terminal', async () => {
    const user = userEvent.setup()
    render(<CliMcpOnboardingPanel cliMcpBridge={setupBridge(desktop({ cliInvokeCommand: 'eido' }))} />)
    await user.click(await screen.findByRole('radio', { name: 'Antigravity' }))
    expect(screen.getByText(formatAntigravityConnectCommand(command, 'darwin'))).toBeVisible()
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    expect(screen.getByText(formatCodexConnectCommand('eido', 'darwin'))).toBeVisible()
  })

  it('does not copy the path of another program that uses the eido name', async () => {
    const user = userEvent.setup()
    const initial = desktop({ cliState: 'conflict', cliCommandPath: '/foreign/eido' })
    render(<CliMcpOnboardingPanel cliMcpBridge={setupBridge(initial)} />)
    await user.click(await screen.findByRole('radio', { name: 'Antigravity' }))
    expect(screen.getByText(formatAntigravityConnectCommand(command, 'darwin'))).toBeVisible()
  })

  it('warns what the Antigravity command replaces when an entry needs attention', async () => {
    const user = userEvent.setup()
    const bridge = setupBridge()
    bridge.connectClient.mockResolvedValue({ ok: false, message: 'Nothing was changed.', snapshot: desktop() })
    const { unmount } = render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    await user.click(await screen.findByRole('radio', { name: 'Antigravity' }))
    expect(screen.queryByText(words.cliMcpAntigravityReplaces)).toBeNull()
    await user.click(button('Connect Antigravity'))
    expect(screen.getByText(words.cliMcpAntigravityReplaces)).toBeVisible()
    unmount()

    const { clients } = desktop()
    const detail = 'Antigravity points to an old path.'
    render(<CliMcpOnboardingPanel cliMcpBridge={setupBridge(desktop({
      clients: { ...clients, codex: { ...clients.codex, detail }, antigravity: { ...clients.antigravity, detail } },
    }))} />)
    await user.click(await screen.findByRole('radio', { name: 'Codex' }))
    expect(screen.queryByText(words.cliMcpAntigravityReplaces)).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'Antigravity' }))
    expect(screen.getByText(words.cliMcpAntigravityReplaces)).toBeVisible()
  })

  it('warns what the Antigravity command replaces when Eido is already connected', async () => {
    const user = userEvent.setup()
    const { clients } = connected('antigravity')
    const initial = desktop({ clients: { ...clients, codex: { ...clients.codex, connected: true } } })
    render(<CliMcpOnboardingPanel cliMcpBridge={setupBridge(initial)} />)
    await user.click(await screen.findByRole('radio', { name: 'Codex' }))
    expect(screen.queryByRole('status')).toBeNull()
    await user.click(screen.getByRole('radio', { name: 'Antigravity' }))
    expect(screen.getByRole('status')).toHaveTextContent(words.cliMcpAntigravityReplaces)
  })

  it('quotes the command for PowerShell on Windows and says so', async () => {
    const user = userEvent.setup()
    const windowsCommand = "C:\\Users\\O'Test\\eido.exe"
    const initial = desktop({ platform: 'win32', cliCommandPath: windowsCommand, cliInvokeCommand: windowsCommand })
    const { unmount } = render(<CliMcpOnboardingPanel cliMcpBridge={setupBridge(initial)} />)
    for (const [name, format] of [
      ['Claude Code', formatClaudeCodeConnectCommand],
      ['Codex', formatCodexConnectCommand],
      ['Antigravity', formatAntigravityConnectCommand],
    ] as const) {
      await user.click(await screen.findByRole('radio', { name }))
      expect(screen.getByText(format(windowsCommand, 'win32'))).toBeVisible()
      expect(screen.getByText(words.cliMcpPowerShell)).toBeVisible()
    }
    await user.click(screen.getByRole('radio', { name: 'Cursor' }))
    expect(screen.queryByText(words.cliMcpPowerShell)).toBeNull()
    unmount()

    render(<CliMcpOnboardingPanel cliMcpBridge={setupBridge()} />)
    expect(await screen.findByText(formatClaudeCodeConnectCommand(command, 'darwin'))).toBeVisible()
    expect(screen.queryByText(words.cliMcpPowerShell)).toBeNull()
  })

  it('offers Terminal instructions for missing clients and supports keyboard selection', async () => {
    const user = userEvent.setup()
    const bridge = setupBridge(desktop({ clients: browser.clients }))
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    const claude = await screen.findByRole('radio', { name: 'Claude Code' })
    expect(screen.getByText(/Install Claude Code first/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Connect Claude Code' })).toBeNull()
    expectPrimary()
    claude.focus()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: 'Codex' })).toHaveFocus()
    expect(screen.getByText(/Install Codex first/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Connect Codex' })).toBeNull()
    expect(screen.getByText(formatCodexConnectCommand(command, 'darwin'))).toBeVisible()
    await user.keyboard('{ArrowRight}')
    expect(screen.getByRole('radio', { name: 'Antigravity' })).toHaveFocus()
    expect(screen.getByText(/Install the Antigravity CLI first/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Connect Antigravity' })).toBeNull()
    expect(screen.getByText(formatAntigravityConnectCommand(command, 'darwin'))).toBeVisible()
    expectPrimary()
  })

  it.each(['win32', 'darwin'] as const)('connects with the bundled command on %s without a PATH launcher', async platform => {
    const user = userEvent.setup()
    const initial = desktop({
      platform, cliCommandPath: null, cliState: 'not-installed', canInstallCommand: platform === 'darwin',
      cliInvokeCommand: platform === 'win32' ? 'C:/Program Files/Eido/eido.exe' : '/Applications/Eido.app/Contents/Resources/eido',
    })
    const bridge = setupBridge(initial)
    bridge.connectClient.mockResolvedValue({
      ok: true, message: 'Restart your AI tool.', snapshot: { ...initial, clients: connected().clients },
    })
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    await screen.findByRole('button', { name: 'Connect Claude Code' })
    expectPrimary(platform === 'win32' ? 'Connect Claude Code' : 'Install eido')
    await user.click(button('Connect Claude Code'))
    expect(screen.getByText('Included')).toBeVisible()
    expectPrimary('Test connection')
    await user.click(button('Test connection'))
    expect(screen.getByText('Ready for Claude Code · Live board sync active')).toBeVisible()
    expect(screen.getByText(/12 tools ready/)).toBeVisible()
    expect(document.querySelector('[aria-current="step"]')).toBeNull()
    expect(bridge.installCommand).not.toHaveBeenCalled()
  })

  it('copies JSON for both manual clients without claiming that copying connected them', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    const bridge = setupBridge()
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    const config = formatGenericMcpJsonConfig(command)
    for (const [name, hint] of [['Cursor', words.cliMcpCursorHint], ['Other MCP', words.cliMcpOtherHint]]) {
      await user.click(await screen.findByRole('radio', { name }))
      expect(screen.getByText(hint)).toBeVisible()
      expect(screen.getByText(config, { normalizer: text => text })).toBeVisible()
      await user.click(button('Copy JSON'))
      expect(write).toHaveBeenLastCalledWith(config)
      expect(screen.queryByText('Connected')).toBeNull()
      expectPrimary('Test connection')
    }
    expect(bridge.connectClient).not.toHaveBeenCalled()
  })

  it('keeps a test result with its client and distinguishes server readiness from a manual connection', async () => {
    const user = userEvent.setup()
    const bridge = setupBridge(connected())
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    await user.click(await screen.findByRole('button', { name: 'Test connection' }))
    expect(screen.getByText(/12 tools ready/)).toBeVisible()
    await user.click(screen.getByRole('radio', { name: 'Cursor' }))
    expect(screen.queryByText(/12 tools ready/)).toBeNull()
    expectPrimary('Test connection')
    await user.click(button('Test connection'))
    expect(screen.getByText(words.cliMcpServerReady)).toBeVisible()
    expect(screen.queryByText('Connected')).toBeNull()
    expectPrimary()
  })

  it('recovers from clipboard denial and resets the temporary copy confirmation', async () => {
    userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('Denied'))
    render(<CliMcpOnboardingPanel />)
    fireEvent.click(button('Copy command'))
    expect(await screen.findByText(words.cliMcpCopyFailed)).toBeVisible()
    expect(write).toHaveBeenCalledOnce()
    vi.useFakeTimers()
    await act(async () => { fireEvent.click(button('Copy command')) })
    expect(button('Copied')).toBeVisible()
    expect(screen.queryByText(words.cliMcpCopyFailed)).toBeNull()
    act(() => vi.advanceTimersByTime(2000))
    expect(button('Copy command')).toBeEnabled()
  })

  it.each([
    [success, 'Connected · 12 tools ready · Live sync · 28ms'],
    [{ ...success, route: 'exclusive-headless-owner', toolCount: 1 }, 'Connected · 1 tool ready · Local profile · 28ms'],
    [{ ...success, route: 'unknown' }, 'Connected · 12 tools ready · 28ms'],
  ] as const)('reports the verified server with tool count, route and latency', async (result, readout) => {
    const user = userEvent.setup()
    const bridge = setupBridge(connected())
    bridge.testConnection.mockResolvedValue(result)
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    expect(await screen.findByText('Ready for Claude Code · Live board sync active')).toBeVisible()
    expectPrimary('Test connection')
    await user.click(button('Test connection'))
    expect(bridge.testConnection).toHaveBeenCalledOnce()
    expect(screen.getByText(readout).closest('[aria-live="polite"]')).toBeTruthy()
    if (result.route !== 'active-owner') expect(screen.queryByText(/Live board sync active/)).toBeNull()
    expectPrimary()
    expect(button('Test connection')).toBeEnabled()
  })

  it('offers another test after a failure or a rejected request, without stale success', async () => {
    const user = userEvent.setup()
    const bridge = setupBridge({ ...connected(), liveGatewayReady: false })
    bridge.testConnection
      .mockResolvedValueOnce(success)
      .mockResolvedValueOnce({ ...success, ok: false, message: 'Open Eido and try again.' })
      .mockRejectedValueOnce(new Error('IPC failure'))
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    expect(await screen.findByText('Ready for Claude Code')).toBeVisible()
    await user.click(button('Test connection'))
    expectPrimary()
    await user.click(button('Test connection'))
    expect(screen.getByText('Open Eido and try again.').closest('[aria-live="polite"]')).toBeTruthy()
    expect(screen.queryByText(/tools ready/)).toBeNull()
    expect(screen.queryByText(/Ready for Claude Code/)).toBeNull()
    expectPrimary('Test connection')
    await user.click(button('Test connection'))
    expect(screen.getByText(words.cliMcpTestFailed)).toBeVisible()
    expectPrimary('Test connection')
  })

  it('refreshes detection, blocks overlapping requests and ignores late inspections after a bridge change', async () => {
    const user = userEvent.setup()
    const deferred = deferredSnapshot()
    const bridge = setupBridge()
    vi.stubGlobal('eidoCliMcp', bridge)
    const { rerender } = render(<CliMcpOnboardingPanel />)
    await screen.findByText('Installed')
    bridge.inspect.mockReturnValueOnce(deferred.promise)
    await user.click(button('Refresh'))
    expect(bridge.inspect).toHaveBeenCalledTimes(2)
    expect(button('Refresh')).toBeDisabled()
    expect(button('Refresh')).toHaveAttribute('aria-busy', 'true')
    expect(button('Connect Claude Code')).toBeDisabled()
    expectPrimary()

    const replacement = setupBridge(connected())
    rerender(<CliMcpOnboardingPanel cliMcpBridge={replacement} />)
    await screen.findByText(/Ready for Claude Code/)
    await act(async () => deferred.resolve(desktop()))
    expect(screen.getByText(/Ready for Claude Code/)).toBeVisible()
    expectPrimary('Test connection')
    replacement.inspect.mockResolvedValue(desktop())
    await user.click(button('Refresh'))
    expect(button('Refresh')).toBeEnabled()
    expectPrimary('Connect Claude Code')
  })

  it('recovers after inspection errors and uses the snapshot even when installation fails', async () => {
    const user = userEvent.setup()
    const bridge = setupBridge(desktop({ cliState: 'not-installed', canInstallCommand: true }))
    bridge.inspect.mockRejectedValueOnce(new Error('Unavailable'))
    bridge.installCommand.mockResolvedValueOnce({
      ok: false,
      message: 'The file already exists.',
      snapshot: desktop({ cliState: 'conflict' }),
    })
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} />)
    expect(await screen.findByText(words.cliMcpInspectFailed)).toBeVisible()
    await user.click(button('Refresh'))
    await user.click(button('Install eido'))
    expect(screen.getByText('The file already exists.')).toBeVisible()
    expect(screen.getByText('Needs attention')).toBeVisible()
    expectPrimary()
  })

  it('allows copying and refresh during profile review while keeping desktop actions disabled', async () => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    const bridge = setupBridge(desktop({ cliState: 'needs-update', canInstallCommand: true }))
    render(<CliMcpOnboardingPanel cliMcpBridge={bridge} profileReview />)
    expect(await screen.findByText('Update available')).toBeVisible()
    expect(screen.getByText(words.cliMcpReview)).toBeVisible()
    expect(button('Update eido')).toBeDisabled()
    expect(button('Connect Claude Code')).toBeDisabled()
    expect(button('Test connection')).toBeDisabled()
    expectPrimary()
    await user.click(screen.getByRole('radio', { name: 'Codex' }))
    expect(button('Connect Codex')).toBeDisabled()
    await user.click(button('Copy command'))
    expect(write).toHaveBeenCalledWith(formatCodexConnectCommand(command, 'darwin'))
    bridge.inspect.mockResolvedValue(connected('codex'))
    await user.click(button('Refresh'))
    expect(bridge.inspect).toHaveBeenCalledTimes(2)
    expect(button('Reconnect')).toBeDisabled()
    expect(button('Test connection')).toBeDisabled()
    expectPrimary()
    expect(bridge.installCommand).not.toHaveBeenCalled()
    expect(bridge.connectClient).not.toHaveBeenCalled()
    expect(bridge.testConnection).not.toHaveBeenCalled()
  })
})
