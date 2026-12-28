import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import {
  createProfileGatewayFailureResponse,
  INSTALLED_PROFILE_GATEWAY_OPERATION_DESCRIPTORS,
  type ProfileGatewayOperationName,
  type ProfileGatewayRequest,
  type ProfileGatewayResponse,
  type ProfileGatewaySession,
  type ProfileGatewaySessionOptions,
} from '../src/persistence/profileAgentGateway'
import { PROFILE_GATEWAY_PROTOCOL_VERSION, profileServiceFailure } from '../src/persistence/profileServiceContract'
import { createLocalProfileMcpGateway, type ProfileMcpGateway } from './profileMcpLiveBridge'

const MCP_TOOLS = [
  ['profile.status', 'Check Profile readiness, owner and revision.'],
  ['profile.capabilities', 'List installed queries, commands and limits.'],
  ['idea.list', 'List Ideas.'],
  ['graph.query', 'Find records by kind, ID, owner, parent or Card creator.'],
  ['record.get', 'Read one record by ID.'],
  ['mod-template.list', 'List installed Mod templates.'],
  ['command.batch', 'Preview or apply an atomic batch at a revision.'],
  ['agent.capabilities', 'Inspect Agent permissions and limits.'],
  ['graph.neighbors', 'Explore connected Cards by ID or deep link.'],
  ['graph.bounds', 'Read Card boxes and their combined bounds.'],
  ['changes.list', 'List Agent changes since a revision, newest first.'],
  ['result.inspect', 'Inspect Result versions and provenance at one revision.'],
] as const satisfies readonly (readonly [ProfileGatewayOperationName, string])[]

export const PROFILE_MCP_LIMITS = Object.freeze({
  maxInputLineBytes: 512 * 1024,
  maxGatewayResponseBytes: 512 * 1024,
  maxToolResultBytes: 2 * 1024 * 1024,
  maxDiagnosticBytes: 256,
})

export type ProfileMcpServerOptions = Readonly<{
  gateway: ProfileMcpGateway
  createRequestId(): string
  handlerTracker?: ProfileMcpHandlerTracker
}>

export type ProfileMcpHandlerTracker = Readonly<{
  track<Result>(work: Promise<Result>): Promise<Result>
  drain(): Promise<void>
}>

export type ProfileMcpOperationOptions = ProfileMcpServerOptions & Readonly<{
  name: string
  params: Readonly<Record<string, unknown>>
  signal: AbortSignal
}>

type ProfileMcpServerInput = Omit<ProfileMcpServerOptions, 'gateway'> & Readonly<{
  operations?: readonly ProfileGatewayOperationName[]
  plainToolNames?: boolean
  describeTool?: (tool: Tool) => Tool
}> & (
  | Pick<ProfileMcpServerOptions, 'gateway'>
  | Readonly<{ session: ProfileGatewaySession }>
  | ProfileGatewaySessionOptions
)

const ANTIGRAVITY_MCP_CLIENT = 'antigravity-client'

function plainToolName(name: string): string {
  return name.replaceAll('.', '_')
}

export function createProfileMcpServer(options: ProfileMcpServerInput): Server {
  const gateway = 'gateway' in options ? options.gateway
    : 'session' in options ? options.session
    : createLocalProfileMcpGateway(options)
  const server = new Server(
    { name: 'eido-profile', version: String(PROFILE_GATEWAY_PROTOCOL_VERSION) },
    { capabilities: { tools: {} } },
  )
  const offered = MCP_TOOLS.filter(([name]) => options.operations?.includes(name) ?? true)
  const tools: Tool[] = offered.map(([name, description]) => {
    const operation = INSTALLED_PROFILE_GATEWAY_OPERATION_DESCRIPTORS[name]
    const tool: Tool = {
      name,
      description,
      inputSchema: operation.schema.input as Tool['inputSchema'],
      annotations: {
        readOnlyHint: !operation.mutating,
        destructiveHint: operation.mutating,
        idempotentHint: true,
        openWorldHint: false,
      },
    }
    return options.describeTool?.(tool) ?? tool
  })
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: options.plainToolNames || server.getClientVersion()?.name === ANTIGRAVITY_MCP_CLIENT
      ? tools.map(tool => ({ ...tool, name: plainToolName(tool.name) }))
      : tools,
  }))
  const callToolMethodSchema = CallToolRequestSchema.pick({ method: true }).loose()
  server.setRequestHandler(callToolMethodSchema, (candidate, extra) => {
    const request = CallToolRequestSchema.parse(candidate)
    const called = request.params.name
    const operation = offered.find(([name]) => name === called || plainToolName(name) === called)
    if (!operation) throw new McpError(ErrorCode.InvalidParams, 'Unknown Eido Profile tool')
    const handled = invokeProfileMcpOperation({
      gateway,
      createRequestId: options.createRequestId,
      name: operation[0],
      params: request.params.arguments ?? {},
      signal: extra.signal,
    })
    return options.handlerTracker?.track(handled) ?? handled
  })
  return server
}

export function createProfileMcpHandlerTracker(): ProfileMcpHandlerTracker {
  const active = new Set<Promise<unknown>>()
  return Object.freeze({
    track<Result>(work: Promise<Result>): Promise<Result> {
      active.add(work)
      void work.then(
        () => active.delete(work),
        () => active.delete(work),
      )
      return work
    },
    async drain(): Promise<void> {
      while (active.size > 0) await Promise.allSettled([...active])
    },
  })
}

export async function invokeProfileMcpOperation(
  options: ProfileMcpOperationOptions,
): Promise<CallToolResult> {
  const operation = MCP_TOOLS.find(([name]) => name === options.name)
  if (!operation) throw new McpError(ErrorCode.InvalidParams, 'Unknown Eido Profile tool')

  const requestId = options.createRequestId()
  if (options.signal.aborted) {
    throw new McpError(ErrorCode.ConnectionClosed, 'Request was cancelled')
  }
  let response: ProfileGatewayResponse
  try {
    response = await options.gateway.invoke({
      version: PROFILE_GATEWAY_PROTOCOL_VERSION,
      requestId,
      operation: operation[0],
      params: options.params as ProfileGatewayRequest['params'],
    })
  } catch {
    response = createProfileGatewayFailureResponse(
      requestId,
      profileServiceFailure('internal'),
    )
  }
  return profileGatewayResponseToMcp(response)
}

function profileGatewayResponseToMcp(candidate: ProfileGatewayResponse): CallToolResult {
  let response = candidate
  let text = JSON.stringify(response)
  if (utf8ByteLength(text) > PROFILE_MCP_LIMITS.maxGatewayResponseBytes) {
    response = createProfileGatewayFailureResponse(
      response.requestId,
      profileServiceFailure('internal'),
    )
    text = JSON.stringify(response)
  }
  let result: CallToolResult = {
    content: [{ type: 'text', text }],
    structuredContent: response as unknown as Record<string, unknown>,
    ...(response.ok ? {} : { isError: true }),
  }
  if (utf8ByteLength(JSON.stringify(result)) > PROFILE_MCP_LIMITS.maxToolResultBytes) {
    response = createProfileGatewayFailureResponse(
      response.requestId,
      profileServiceFailure('internal'),
    )
    text = JSON.stringify(response)
    result = {
      content: [{ type: 'text', text }],
      structuredContent: response as unknown as Record<string, unknown>,
      isError: true,
    }
  }
  if (utf8ByteLength(JSON.stringify(result)) > PROFILE_MCP_LIMITS.maxToolResultBytes) {
    throw new McpError(ErrorCode.InternalError, 'Eido Profile result was unavailable')
  }
  return result
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}
