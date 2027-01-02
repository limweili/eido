import { describe, expect, it, vi } from 'vitest'
import {
  createBrowserFallbackCliMcpSnapshot,
  EIDO_CLI_MCP_BRIDGE_CHANNEL,
  EIDO_CLI_MCP_BRIDGE_VERSION as version,
  formatAntigravityConnectCommand,
  formatClaudeCodeConnectCommand,
  formatCodexConnectCommand,
  type ConnectableExternalClientId,
} from '../src/shared/eidoCliMcpContract'
import {
  createInstalledEidoCliMcpBridge,
  isEidoCliMcpWireRequest,
  parseEidoCliMcpActionResult,
  parseEidoCliMcpSetupSnapshot,
  parseEidoCliMcpTestResult,
  parseEidoCliMcpWireRequest,
} from './eidoCliMcpBridgeContract'

const fallback = createBrowserFallbackCliMcpSnapshot()
const snapshot = {
  ...fallback,
  environment: 'packaged-desktop',
  platform: 'darwin',
  cliState: 'installed',
  cliCommandPath: '/usr/local/bin/eido',
  canInstallCommand: true,
  clients: {
    ...fallback.clients,
    codex: { id: 'codex', installed: true, connected: true, commandPath: '/bin/codex', detail: null },
  },
}
const action = { ok: true, message: 'Connected.', snapshot }
const testResult = { ok: true, message: 'Ready.', route: 'active-owner', toolCount: 12, latencyMs: 0.5 }

describe('copyable MCP commands', () => {
  const bundle = '/Applications/Eido Shell Proof.app/Contents/Resources/bin/eido'
  it.each([
    ['darwin', 'eido', 'eido'],
    ['darwin', '/usr/local/bin/eido', '/usr/local/bin/eido'],
    ['darwin', bundle, `'${bundle}'`],
    ['linux', '/tmp/$(app);&/eido', "'/tmp/$(app);&/eido'"],
    ['linux', "/tmp/Eido's $app (test);&/eido", "'/tmp/Eido'\\''s $app (test);&/eido'"],
    ['unknown', '  ', 'eido'],
    ['unknown', "/tmp/Eido's/eido", "'/tmp/Eido'\\''s/eido'"],
    ['win32', 'eido', 'eido'],
    ['win32', 'C:\\Program Files\\Eido\\eido.exe', "'C:\\Program Files\\Eido\\eido.exe'"],
    ['win32', "C:\\Users\\O'Test $app\\eido.exe", "'C:\\Users\\O''Test $app\\eido.exe'"],
    ['win32', 'C:\\\u2018\u2019\u201A\u201B\\eido.exe', "'C:\\\u2018\u2018\u2019\u2019\u201A\u201A\u201B\u201B\\eido.exe'"],
  ] as const)('on %s, passes %s as one shell argument', (platform, command, quoted) => {
    expect(formatClaudeCodeConnectCommand(command, platform)).toBe(`claude mcp add --scope user eido -- ${quoted} mcp`)
    expect(formatCodexConnectCommand(command, platform)).toBe(`codex mcp add eido -- ${quoted} mcp`)
    expect(formatAntigravityConnectCommand(command, platform)).toBe(`agy mcp add eido -- ${quoted} mcp`)
  })
})

describe('Eido CLI setup IPC', () => {
  it('sends only the four versioned requests and returns validated immutable copies', async () => {
    const invoke = vi.fn()
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(action)
      .mockResolvedValueOnce(action)
      .mockResolvedValueOnce(action)
      .mockResolvedValueOnce(action)
      .mockResolvedValueOnce(testResult)
    const bridge = createInstalledEidoCliMcpBridge(invoke)
    expect(Object.isFrozen(bridge)).toBe(true)
    const inspected = await bridge.inspect()
    const installed = await bridge.installCommand()
    const claude = await bridge.connectClient('claude-code')
    const codex = await bridge.connectClient('codex')
    const antigravity = await bridge.connectClient('antigravity')
    const tested = await bridge.testConnection()
    const requests = [
      { version, kind: 'inspect' },
      { version, kind: 'install-command' },
      { version, kind: 'connect-client', client: 'claude-code' },
      { version, kind: 'connect-client', client: 'codex' },
      { version, kind: 'connect-client', client: 'antigravity' },
      { version, kind: 'test-connection' },
    ]
    expect(invoke.mock.calls).toEqual(requests.map(request => [EIDO_CLI_MCP_BRIDGE_CHANNEL, request]))
    for (const [, request] of invoke.mock.calls) {
      expect(isEidoCliMcpWireRequest(request)).toBe(true)
      expect(Object.isFrozen(request)).toBe(true)
    }
    expect([inspected, installed, claude, codex, antigravity, tested])
      .toEqual([snapshot, action, action, action, action, testResult])
    expect(inspected).not.toBe(snapshot)
    expect(installed.snapshot.clients.codex).not.toBe(snapshot.clients.codex)
    for (const value of [installed, claude, codex, antigravity, tested, inspected, installed.snapshot,
      inspected.clients, inspected.clients.codex, inspected.clients['claude-code'],
      inspected.clients.antigravity]) {
      expect(Object.isFrozen(value)).toBe(true)
    }
    expect(parseEidoCliMcpSetupSnapshot(fallback)).toEqual(fallback)
    expect(parseEidoCliMcpTestResult({
      ...testResult, ok: false, route: 'unknown', toolCount: 0,
    }).ok).toBe(false)
  })

  it('rejects unknown clients before IPC', async () => {
    const invoke = vi.fn()
    const bridge = createInstalledEidoCliMcpBridge(invoke)
    await expect(bridge.connectClient('cursor' as ConnectableExternalClientId)).rejects.toThrow('request was denied')
    expect(invoke).not.toHaveBeenCalled()
  })

  it.each([
    null, false, 'inspect', [], {}, { version: 0, kind: 'inspect' }, { version, kind: 'install' },
    { version, kind: 'connect-client' }, { version, kind: 'connect-client', client: 'other-mcp' },
    { version, kind: 'connect-client', client: ['codex'] },
    { version, kind: 'connect-client', client: 'codex', command: 'other' },
    { version, kind: 'test-connection', proofRoot: '/tmp' },
    { version, kind: 'install-command', client: 'codex' },
    Object.create({ version, kind: 'inspect' }),
    Object.defineProperty({ version, kind: 'inspect' }, 'extra', { value: 1 }),
    { version, get kind() { throw new Error('accessor') } },
  ])('rejects invalid request %#', candidate => {
    expect(isEidoCliMcpWireRequest(candidate)).toBe(false)
    expect(() => parseEidoCliMcpWireRequest(candidate)).toThrow('request was denied')
  })

  it.each([
    { environment: 'desktop' }, { platform: 'osx' }, { canInstallCommand: 0 }, { cliState: 'ready' },
    { cliCommandPath: true }, { cliInvokeCommand: '' }, { cliInvokeCommand: 'eido\n' },
    { liveGatewayReady: null }, { extra: true }, { clients: null }, { clients: {} },
    { clients: { ...snapshot.clients, cursor: null } },
    { clients: { 'claude-code': snapshot.clients['claude-code'], codex: snapshot.clients.codex } },
    ...[
      { id: 'claude-code' }, { id: 'cursor' }, { installed: 'true' }, { connected: 1 },
      { installed: false, commandPath: null }, { commandPath: null }, { detail: {} }, { token: 'secret' },
    ].map(change => ({ clients: { ...snapshot.clients, codex: { ...snapshot.clients.codex, ...change } } })),
  ])('rejects malformed snapshots inside or outside actions %#', change => {
    const invalid = { ...snapshot, ...change }
    expect(() => parseEidoCliMcpSetupSnapshot(invalid)).toThrow('response was denied')
    expect(() => parseEidoCliMcpActionResult({ ...action, snapshot: invalid })).toThrow('response was denied')
  })

  it.each([{ ok: 1 }, { message: null }, { message: ' ' }, { stdout: 'private' }])(
    'rejects malformed action results %#', change => {
      expect(() => parseEidoCliMcpActionResult({ ...action, ...change })).toThrow('response was denied')
    },
  )

  it.each([
    { ok: 'yes' }, { ok: false }, { route: 'live' }, { toolCount: -1 }, { toolCount: 0.5 },
    { toolCount: Infinity }, { latencyMs: NaN }, { latencyMs: Infinity }, { latencyMs: -1 },
    { message: '' }, { message: 'a'.repeat(32_769) }, { stderr: 'private' },
  ])('rejects malformed probe results %#', change => {
    expect(() => parseEidoCliMcpTestResult({ ...testResult, ...change })).toThrow('response was denied')
  })

  it('rejects mismatched responses on every method', async () => {
    const bridge = createInstalledEidoCliMcpBridge(async () => ({ ok: true }))
    await expect(bridge.inspect()).rejects.toThrow('response was denied')
    await expect(bridge.installCommand()).rejects.toThrow('response was denied')
    await expect(bridge.connectClient('claude-code')).rejects.toThrow('response was denied')
    await expect(bridge.testConnection()).rejects.toThrow('response was denied')
  })
})
