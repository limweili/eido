export const EIDO_CLI_MCP_BRIDGE_CHANNEL = 'eido:cli-mcp-setup'
export const EIDO_BOARD_RUN_VARIABLE = 'EIDO_BOARD_RUN'
export const EIDO_CLI_MCP_BRIDGE_VERSION = 1 as const

export type EidoCliInstallState =
  | 'installed'
  | 'needs-update'
  | 'not-installed'
  | 'conflict'
  | 'dev-unavailable'

export type ConnectableExternalClientId = 'claude-code' | 'codex' | 'antigravity'

export type ExternalAiClientId = ConnectableExternalClientId | 'cursor' | 'other-mcp'

export type DetectedExternalClient = Readonly<{
  id: ConnectableExternalClientId
  installed: boolean
  connected: boolean
  commandPath: string | null
  detail: string | null
}>

export type EidoCliMcpSetupSnapshot = Readonly<{
  environment: 'packaged-desktop' | 'dev-desktop' | 'browser'
  platform: 'darwin' | 'win32' | 'linux' | 'unknown'
  canInstallCommand: boolean
  cliState: EidoCliInstallState
  cliCommandPath: string | null
  cliInvokeCommand: string
  liveGatewayReady: boolean
  clients: Readonly<{
    'claude-code': DetectedExternalClient
    codex: DetectedExternalClient
    antigravity: DetectedExternalClient
  }>
}>

export type EidoCliMcpActionResult = Readonly<{
  ok: boolean
  message: string
  snapshot: EidoCliMcpSetupSnapshot
}>

export type EidoCliMcpTestResult = Readonly<{
  ok: boolean
  toolCount: number
  route: 'active-owner' | 'exclusive-headless-owner' | 'unknown'
  latencyMs: number
  message: string
}>

export type EidoCliMcpWireRequest =
  | Readonly<{ version: typeof EIDO_CLI_MCP_BRIDGE_VERSION; kind: 'inspect' }>
  | Readonly<{ version: typeof EIDO_CLI_MCP_BRIDGE_VERSION; kind: 'install-command' }>
  | Readonly<{
      version: typeof EIDO_CLI_MCP_BRIDGE_VERSION
      kind: 'connect-client'
      client: ConnectableExternalClientId
    }>
  | Readonly<{ version: typeof EIDO_CLI_MCP_BRIDGE_VERSION; kind: 'test-connection' }>

export type EidoCliMcpBridge = Readonly<{
  inspect: () => Promise<EidoCliMcpSetupSnapshot>
  installCommand: () => Promise<EidoCliMcpActionResult>
  connectClient: (client: ConnectableExternalClientId) => Promise<EidoCliMcpActionResult>
  testConnection: () => Promise<EidoCliMcpTestResult>
}>

export function createBrowserFallbackCliMcpSnapshot(): EidoCliMcpSetupSnapshot {
  return Object.freeze({
    environment: 'browser' as const,
    platform: 'unknown' as const,
    canInstallCommand: false,
    cliState: 'dev-unavailable' as const,
    cliCommandPath: null,
    cliInvokeCommand: 'eido',
    liveGatewayReady: false,
    clients: Object.freeze({
      'claude-code': Object.freeze({
        id: 'claude-code' as const,
        installed: false,
        connected: false,
        commandPath: null,
        detail: null,
      }),
      codex: Object.freeze({
        id: 'codex' as const,
        installed: false,
        connected: false,
        commandPath: null,
        detail: null,
      }),
      antigravity: Object.freeze({
        id: 'antigravity' as const,
        installed: false,
        connected: false,
        commandPath: null,
        detail: null,
      }),
    }),
  })
}

export function getEidoCliMcpBridge(): EidoCliMcpBridge | null {
  if (typeof window === 'undefined') return null
  const candidate = (window as unknown as { eidoCliMcp?: unknown }).eidoCliMcp
  if (!candidate || typeof candidate !== 'object') return null
  const bridge = candidate as Partial<EidoCliMcpBridge>
  if (
    typeof bridge.inspect !== 'function'
    || typeof bridge.installCommand !== 'function'
    || typeof bridge.connectClient !== 'function'
    || typeof bridge.testConnection !== 'function'
  ) {
    return null
  }
  return bridge as EidoCliMcpBridge
}

function shellCommand(cliInvokeCommand: string): string {
  const command = cliInvokeCommand.trim() ? cliInvokeCommand : 'eido'
  return /^[A-Za-z0-9_./:@+-]+$/.test(command) ? command : `'${command.replace(/'/g, "'\\''")}'`
}

export function formatClaudeCodeConnectCommand(cliInvokeCommand: string): string {
  const command = shellCommand(cliInvokeCommand)
  return `claude mcp add --scope user eido -- ${command} mcp`
}

export function formatCodexConnectCommand(cliInvokeCommand: string): string {
  const command = shellCommand(cliInvokeCommand)
  return `codex mcp add eido -- ${command} mcp`
}

export function formatAntigravityConnectCommand(cliInvokeCommand: string): string {
  const command = shellCommand(cliInvokeCommand)
  return `agy mcp add eido -- ${command} mcp`
}

export function formatGenericMcpJsonConfig(cliInvokeCommand: string): string {
  const command = cliInvokeCommand.trim() || 'eido'
  return JSON.stringify(
    {
      mcpServers: {
        eido: {
          command,
          args: ['mcp'],
        },
      },
    },
    null,
    2,
  )
}
