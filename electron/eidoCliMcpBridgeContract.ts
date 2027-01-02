import {
  EIDO_CLI_MCP_BRIDGE_CHANNEL,
  EIDO_CLI_MCP_BRIDGE_VERSION,
  type ConnectableExternalClientId,
  type DetectedExternalClient,
  type EidoCliMcpActionResult,
  type EidoCliMcpBridge,
  type EidoCliMcpSetupSnapshot,
  type EidoCliMcpTestResult,
  type EidoCliMcpWireRequest,
} from '../src/shared/eidoCliMcpContract'

type Invoke = (
  channel: typeof EIDO_CLI_MCP_BRIDGE_CHANNEL,
  request: EidoCliMcpWireRequest,
) => Promise<unknown>

export function createInstalledEidoCliMcpBridge(invoke: Invoke): EidoCliMcpBridge {
  const version = EIDO_CLI_MCP_BRIDGE_VERSION
  const call = async (request: EidoCliMcpWireRequest) =>
    invoke(EIDO_CLI_MCP_BRIDGE_CHANNEL, parseEidoCliMcpWireRequest(request))

  return Object.freeze({
    async inspect() {
      return parseEidoCliMcpSetupSnapshot(await call({ version, kind: 'inspect' }))
    },
    async installCommand() {
      return parseEidoCliMcpActionResult(await call({ version, kind: 'install-command' }))
    },
    async connectClient(client: ConnectableExternalClientId) {
      return parseEidoCliMcpActionResult(await call({ version, kind: 'connect-client', client }))
    },
    async testConnection() {
      return parseEidoCliMcpTestResult(await call({ version, kind: 'test-connection' }))
    },
  })
}

export function isConnectableExternalClientId(value: unknown): value is ConnectableExternalClientId {
  return value === 'claude-code' || value === 'codex' || value === 'antigravity'
}

export function isEidoCliMcpWireRequest(value: unknown): value is EidoCliMcpWireRequest {
  if (exactRecord(value, ['version', 'kind', 'client'])) {
    return value.version === EIDO_CLI_MCP_BRIDGE_VERSION
      && value.kind === 'connect-client'
      && isConnectableExternalClientId(value.client)
  }
  return exactRecord(value, ['version', 'kind'])
    && value.version === EIDO_CLI_MCP_BRIDGE_VERSION
    && (value.kind === 'inspect' || value.kind === 'install-command' || value.kind === 'test-connection')
}

export function parseEidoCliMcpWireRequest(value: unknown): EidoCliMcpWireRequest {
  if (!isEidoCliMcpWireRequest(value)) throw new Error('Eido CLI setup request was denied')
  return Object.freeze({ ...value })
}

export function parseEidoCliMcpSetupSnapshot(value: unknown): EidoCliMcpSetupSnapshot {
  if (!exactRecord(value, [
    'environment', 'platform', 'canInstallCommand', 'cliState', 'cliCommandPath',
    'cliInvokeCommand', 'liveGatewayReady', 'clients',
  ])
    || !oneOf(value.environment, ['packaged-desktop', 'dev-desktop', 'browser'])
    || !oneOf(value.platform, ['darwin', 'win32', 'linux', 'unknown'])
    || typeof value.canInstallCommand !== 'boolean'
    || !oneOf(value.cliState, ['installed', 'needs-update', 'not-installed', 'conflict', 'dev-unavailable'])
    || !nullableString(value.cliCommandPath)
    || !boundedString(value.cliInvokeCommand)
    || typeof value.liveGatewayReady !== 'boolean'
    || !exactRecord(value.clients, ['claude-code', 'codex', 'antigravity'])) {
    return deniedResponse()
  }
  return Object.freeze({
    environment: value.environment,
    platform: value.platform,
    canInstallCommand: value.canInstallCommand,
    cliState: value.cliState,
    cliCommandPath: value.cliCommandPath,
    cliInvokeCommand: value.cliInvokeCommand,
    liveGatewayReady: value.liveGatewayReady,
    clients: Object.freeze({
      'claude-code': parseClient(value.clients['claude-code'], 'claude-code'),
      codex: parseClient(value.clients.codex, 'codex'),
      antigravity: parseClient(value.clients.antigravity, 'antigravity'),
    }),
  })
}

function parseClient(value: unknown, id: ConnectableExternalClientId): DetectedExternalClient {
  if (!exactRecord(value, ['id', 'installed', 'connected', 'commandPath', 'detail'])
    || value.id !== id
    || typeof value.installed !== 'boolean'
    || typeof value.connected !== 'boolean'
    || !nullableString(value.commandPath)
    || !nullableString(value.detail)
    || value.installed !== (value.commandPath !== null)
    || (value.connected && !value.installed)) {
    return deniedResponse()
  }
  return Object.freeze({
    id,
    installed: value.installed,
    connected: value.connected,
    commandPath: value.commandPath,
    detail: value.detail,
  })
}

export function parseEidoCliMcpActionResult(value: unknown): EidoCliMcpActionResult {
  if (!exactRecord(value, ['ok', 'message', 'snapshot'])
    || typeof value.ok !== 'boolean'
    || !boundedString(value.message)) {
    return deniedResponse()
  }
  return Object.freeze({
    ok: value.ok,
    message: value.message,
    snapshot: parseEidoCliMcpSetupSnapshot(value.snapshot),
  })
}

export function parseEidoCliMcpTestResult(value: unknown): EidoCliMcpTestResult {
  if (!exactRecord(value, ['ok', 'message', 'toolCount', 'route', 'latencyMs'])
    || typeof value.ok !== 'boolean'
    || !boundedString(value.message)
    || typeof value.toolCount !== 'number' || !Number.isSafeInteger(value.toolCount) || value.toolCount < 0
    || !oneOf(value.route, ['active-owner', 'exclusive-headless-owner', 'unknown'])
    || typeof value.latencyMs !== 'number' || !Number.isFinite(value.latencyMs) || value.latencyMs < 0
    || (!value.ok && (value.toolCount !== 0 || value.route !== 'unknown'))) {
    return deniedResponse()
  }
  return Object.freeze({
    ok: value.ok,
    message: value.message,
    toolCount: value.toolCount,
    route: value.route,
    latencyMs: value.latencyMs,
  })
}

function exactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return (prototype === null || prototype === Object.prototype)
    && Reflect.ownKeys(value).length === keys.length
    && keys.every((key) => {
      const field = Object.getOwnPropertyDescriptor(value, key)
      return field?.enumerable === true && 'value' in field
    })
}

function oneOf<const T extends string>(value: unknown, options: readonly T[]): value is T {
  return options.some(option => option === value)
}

function boundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32_768 && value.trim() !== '' && !/[\0\r\n]/.test(value)
}

function nullableString(value: unknown): value is string | null {
  return value === null || boundedString(value)
}

function deniedResponse(): never {
  throw new Error('Eido CLI setup response was denied')
}
