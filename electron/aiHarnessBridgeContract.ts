import type { LocalHarnessId } from '../src/brain/aiProviderTypes'
import type { ReasoningEffort } from '../src/graph/types'
import { validWorkspaceBoardId } from './workspaceBridgeContract'

export const AI_HARNESS_BRIDGE_VERSION = 1 as const
export const AI_HARNESS_BRIDGE_CHANNEL = 'eido:ai-harness:v1' as const
export const AI_HARNESS_EVENT_CHANNEL = 'eido:ai-harness:event:v1' as const
export const AI_HARNESS_REQUEST_MAX_BYTES = 24 * 1024 * 1024
export const AI_HARNESS_MAX_ASSETS = 32
export const AI_HARNESS_ASSET_MAX_BYTES = 12 * 1024 * 1024

const AI_HARNESS_ERRORS = ['unavailable', 'failed', 'canceled', 'incompatible-output', 'busy', 'needs-history', 'workspace-unavailable', 'repeating', 'read-only-unsupported', 'still-running'] as const
export type AiHarnessError = typeof AI_HARNESS_ERRORS[number]

export type AiHarnessAsset = Readonly<{
  kind: 'image' | 'file'
  name: string
  mimeType: string
  dataUrl: string
}>

export type AiHarnessActivity = Readonly<{
  kind: 'command' | 'tool' | 'edit' | 'file' | 'search' | 'compaction' | 'progress'
  label: string
  path?: string
  rootIndex?: number
  detail?: string
  step?: number
}>

export const AI_HARNESS_DETAIL_MAX = 8000
export const AI_HARNESS_PERMISSION_DETAIL_MAX = 16_000

export type AiHarnessPermission = Readonly<{
  id: string
  title: string
  detail?: string
}>

export type AiHarnessConversation = Readonly<{
  key: string
  context: string
  history: readonly Readonly<{ role: 'user' | 'assistant'; text: string }>[]
  message: string
  checkpoint?: string
}>

export type AiHarnessRunRequest = Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  operation: 'run'
  harness: LocalHarnessId
  command: string
  model: string
  reasoningEffort: ReasoningEffort
  prompt: string
  assets: readonly AiHarnessAsset[]
  conversation?: AiHarnessConversation
  interactive?: true
  workspaceId?: string
  ideaId?: string
  cardId?: string
  skill?: Readonly<{ name: string; args: string }>
}>

export type AiHarnessCancelRequest = Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  operation: 'cancel'
}>

export type AiHarnessSteerRequest = Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  operation: 'steer'
  messageId: string
  text: string
}>

export type AiHarnessSteerResult = 'accepted' | 'next-turn' | 'uncertain'
export type AiHarnessAnswerRequest = Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  operation: 'answer'
  permissionId: string
  allow: boolean
}>

export type AiHarnessRequest = AiHarnessRunRequest | AiHarnessCancelRequest | AiHarnessSteerRequest | AiHarnessAnswerRequest

export type AiHarnessEvent = Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  kind: 'chunk'
  text: string
}> | Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  kind: 'reset'
}> | Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  kind: 'activity'
  activity: AiHarnessActivity
}> | Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  kind: 'permissions'
  permissions: readonly AiHarnessPermission[]
}> | Readonly<{
  version: typeof AI_HARNESS_BRIDGE_VERSION
  requestId: string
  kind: 'error'
  error: AiHarnessError
}>

export type AiHarnessRunResult = Readonly<{
  ok: true
  text: string
  stillRunning?: true
}> | Readonly<{
  ok: false
  error: AiHarnessError
}>

export type InstalledAiHarnessBridge = Readonly<{
  run(request: AiHarnessRunRequest, onChunk: (text: string) => void, onReset?: () => void, onActivity?: (activity: AiHarnessActivity) => void, onPermissions?: (permissions: readonly AiHarnessPermission[]) => void): Promise<AiHarnessRunResult>
  answer?(requestId: string, permissionId: string, allow: boolean): Promise<void>
  steer?(requestId: string, messageId: string, text: string): Promise<AiHarnessSteerResult>
  cancel(requestId: string): Promise<void>
}>

const nextAiHarnessRequestId = createSequentialRequestId()

export function createInstalledAiHarnessBridge(
  invoke: (request: AiHarnessRequest) => Promise<unknown>,
  subscribe: (listener: (candidate: unknown) => void) => void,
): InstalledAiHarnessBridge {
  const listeners = new Map<string, { chunk: (text: string) => void; reset?: () => void; activity?: (activity: AiHarnessActivity) => void; permissions?: (permissions: readonly AiHarnessPermission[]) => void }>()
  subscribe((candidate) => {
    const event = assertAiHarnessEvent(candidate)
    if (event.kind === 'chunk') listeners.get(event.requestId)?.chunk(event.text)
    if (event.kind === 'reset') listeners.get(event.requestId)?.reset?.()
    if (event.kind === 'activity') listeners.get(event.requestId)?.activity?.(event.activity)
    if (event.kind === 'permissions') listeners.get(event.requestId)?.permissions?.(event.permissions)
  })

  return Object.freeze({
    run: async (request, onChunk, onReset, onActivity, onPermissions) => {
      listeners.set(request.requestId, { chunk: onChunk, reset: onReset, activity: onActivity, permissions: onPermissions })
      try {
        const response = await invoke(request)
        return assertAiHarnessRunResult(response)
      } finally {
        listeners.delete(request.requestId)
      }
    },
    steer: async (requestId, messageId, text) => {
      const response = await invoke({ version: AI_HARNESS_BRIDGE_VERSION, operation: 'steer', requestId, messageId, text })
      if (isPlainRecord(response) && hasExactKeys(response, ['steer'])
        && (response.steer === 'accepted' || response.steer === 'next-turn')) return response.steer
      return 'uncertain'
    },
    answer: async (requestId, permissionId, allow) => {
      await invoke(Object.freeze({ version: AI_HARNESS_BRIDGE_VERSION, operation: 'answer', requestId, permissionId, allow }))
    },
    cancel: async (requestId) => {
      await invoke(Object.freeze({
        version: AI_HARNESS_BRIDGE_VERSION,
        requestId,
        operation: 'cancel',
      }))
    },
  })
}

export function createAiHarnessRunRequest(
  harness: LocalHarnessId,
  command: string,
  model: string,
  reasoningEffort: ReasoningEffort,
  prompt: string,
  assets: readonly AiHarnessAsset[],
  createRequestId: () => string = nextAiHarnessRequestId,
  conversation?: AiHarnessConversation,
): AiHarnessRunRequest {
  return Object.freeze({
    version: AI_HARNESS_BRIDGE_VERSION,
    requestId: createRequestId(),
    operation: 'run',
    harness,
    command,
    model,
    reasoningEffort,
    prompt,
    assets: Object.freeze([...assets]),
    ...(conversation ? { conversation } : {}),
  })
}

export function assertAiHarnessRequest(candidate: unknown): AiHarnessRequest {
  if (!isPlainRecord(candidate)
    || candidate.version !== AI_HARNESS_BRIDGE_VERSION
    || !boundedString(candidate.requestId, 256)
    || (candidate.operation !== 'run' && candidate.operation !== 'cancel' && candidate.operation !== 'steer' && candidate.operation !== 'answer')) {
    return deniedRequest()
  }
  if (candidate.operation === 'steer') {
    if (!hasExactKeys(candidate, ['operation', 'requestId', 'version', 'messageId', 'text'])
      || !boundedString(candidate.messageId, 256)
      || !boundedString(candidate.text, AI_HARNESS_REQUEST_MAX_BYTES)
      || !candidate.text.trim() || candidate.text.includes('\0') || candidate.text.trimStart().startsWith('/')) return deniedRequest()
    return Object.freeze(candidate) as AiHarnessSteerRequest
  }
  if (candidate.operation === 'answer') {
    if (!hasExactKeys(candidate, ['allow', 'operation', 'permissionId', 'requestId', 'version'])
      || !boundedString(candidate.permissionId, 64) || typeof candidate.allow !== 'boolean') return deniedRequest()
    return Object.freeze(candidate) as AiHarnessAnswerRequest
  }
  if (candidate.operation === 'cancel') {
    if (!hasExactKeys(candidate, ['operation', 'requestId', 'version'])) return deniedRequest()
    return Object.freeze(candidate) as AiHarnessCancelRequest
  }
  if (!hasExactKeys(candidate, [
    'assets', 'command', 'harness', 'model', 'operation', 'prompt', 'reasoningEffort', 'requestId', 'version',
    ...(candidate.conversation !== undefined ? ['conversation'] : []),
    ...(candidate.workspaceId !== undefined ? ['workspaceId'] : []),
    ...(candidate.ideaId !== undefined ? ['ideaId'] : []),
    ...(candidate.cardId !== undefined ? ['cardId'] : []),
    ...(candidate.skill !== undefined ? ['skill'] : []),
    ...(candidate.interactive === true ? ['interactive'] : []),
  ])
    || !['claude-code', 'codex', 'antigravity'].includes(candidate.harness as string)
    || !boundedString(candidate.command, 1024)
    || candidate.command.includes('\0')
    || !boundedString(candidate.model, 256)
    || !['xhigh', 'veryHigh', 'high', 'medium', 'low', 'minimal', 'none'].includes(candidate.reasoningEffort as string)
    || !boundedString(candidate.prompt, AI_HARNESS_REQUEST_MAX_BYTES)
    || !Array.isArray(candidate.assets)
    || !validAiHarnessAssets(candidate.assets)
    || (candidate.interactive === true && (!candidate.conversation || !candidate.ideaId || candidate.skill || candidate.assets.length !== 0))
    || (candidate.conversation !== undefined && !validConversation(candidate.conversation))
    || (candidate.workspaceId !== undefined && (typeof candidate.workspaceId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate.workspaceId)))
    || (candidate.ideaId !== undefined && !validWorkspaceBoardId(candidate.ideaId))
    || (candidate.workspaceId !== undefined && !validWorkspaceBoardId(candidate.ideaId))
    || (candidate.cardId !== undefined && (candidate.ideaId === undefined || !boundedString(candidate.cardId, 512)
      || /[\u0000-\u001f\u007f]/.test(candidate.cardId)))
    || (candidate.skill !== undefined && !validSkill(candidate.skill))) {
    return deniedRequest()
  }
  return Object.freeze(candidate) as AiHarnessRunRequest
}

function validConversation(candidate: unknown): candidate is AiHarnessConversation {
  if (!isPlainRecord(candidate)
    || !hasExactKeys(candidate, ['key', 'context', 'history', 'message',
      ...(candidate.checkpoint !== undefined ? ['checkpoint'] : []),
    ])
    || !boundedString(candidate.key, 1024)
    || typeof candidate.context !== 'string'
    || !boundedString(candidate.message, AI_HARNESS_REQUEST_MAX_BYTES)
    || (candidate.checkpoint !== undefined && (typeof candidate.checkpoint !== 'string' || !/^[a-f0-9]{64}$/.test(candidate.checkpoint)))
    || !Array.isArray(candidate.history)
    || (candidate.checkpoint !== undefined && candidate.history.length !== 0)
    || candidate.history.length > 10_000) return false
  let size = new TextEncoder().encode(candidate.context).byteLength
    + new TextEncoder().encode(candidate.message).byteLength
  for (const message of candidate.history) {
    if (!isPlainRecord(message) || !hasExactKeys(message, ['role', 'text'])
      || (message.role !== 'user' && message.role !== 'assistant')
      || typeof message.text !== 'string') return false
    size += new TextEncoder().encode(message.text).byteLength
    if (size > AI_HARNESS_REQUEST_MAX_BYTES) return false
  }
  return size <= AI_HARNESS_REQUEST_MAX_BYTES
}

export function assertAiHarnessEvent(candidate: unknown): AiHarnessEvent {
  if (!isPlainRecord(candidate)
    || candidate.version !== AI_HARNESS_BRIDGE_VERSION
    || !boundedString(candidate.requestId, 256)
    || (candidate.kind !== 'chunk' && candidate.kind !== 'error' && candidate.kind !== 'reset' && candidate.kind !== 'activity' && candidate.kind !== 'permissions')) {
    return deniedEvent()
  }
  if (candidate.kind === 'permissions') {
    if (!hasExactKeys(candidate, ['kind', 'permissions', 'requestId', 'version'])
      || !Array.isArray(candidate.permissions) || !candidate.permissions.every(validPermission)) return deniedEvent()
    return Object.freeze(candidate) as AiHarnessEvent
  }
  if (candidate.kind === 'activity') {
    if (!hasExactKeys(candidate, ['activity', 'kind', 'requestId', 'version']) || !validActivity(candidate.activity)) return deniedEvent()
    return Object.freeze(candidate) as AiHarnessEvent
  }
  if (candidate.kind === 'reset') {
    if (!hasExactKeys(candidate, ['kind', 'requestId', 'version'])) return deniedEvent()
    return Object.freeze(candidate) as AiHarnessEvent
  }
  if (candidate.kind === 'chunk') {
    if (!hasExactKeys(candidate, ['kind', 'requestId', 'text', 'version'])
      || typeof candidate.text !== 'string') return deniedEvent()
    return Object.freeze(candidate) as AiHarnessEvent
  }
  if (!hasExactKeys(candidate, ['error', 'kind', 'requestId', 'version'])
    || !AI_HARNESS_ERRORS.includes(candidate.error as AiHarnessError)) {
    return deniedEvent()
  }
  return Object.freeze(candidate) as AiHarnessEvent
}

export function assertAiHarnessRunResult(candidate: unknown): AiHarnessRunResult {
  if (!isPlainRecord(candidate) || typeof candidate.ok !== 'boolean') return deniedResult()
  if (candidate.ok) {
    if (!hasExactKeys(candidate, ['ok', 'text', ...(candidate.stillRunning === true ? ['stillRunning'] : [])])
      || typeof candidate.text !== 'string') return deniedResult()
    return Object.freeze(candidate) as AiHarnessRunResult
  }
  if (!hasExactKeys(candidate, ['error', 'ok'])
    || !AI_HARNESS_ERRORS.includes(candidate.error as AiHarnessError)) return deniedResult()
  return Object.freeze(candidate) as AiHarnessRunResult
}

function validSkill(candidate: unknown): boolean {
  return isPlainRecord(candidate) && hasExactKeys(candidate, ['args', 'name'])
    && typeof candidate.name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(candidate.name)
    && typeof candidate.args === 'string' && !candidate.args.includes('\0')
    && new TextEncoder().encode(candidate.args).byteLength <= 32_768
}

function validActivity(candidate: unknown): candidate is AiHarnessActivity {
  return isPlainRecord(candidate)
    && hasExactKeys(candidate, ['kind', 'label', ...(candidate.path !== undefined ? ['path'] : []), ...(candidate.rootIndex !== undefined ? ['rootIndex'] : []),
      ...(candidate.detail !== undefined ? ['detail'] : []), ...(candidate.step !== undefined ? ['step'] : [])])
    && ['command', 'tool', 'edit', 'file', 'search', 'compaction', 'progress'].includes(candidate.kind as string)
    && boundedString(candidate.label, 160) && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(candidate.label)
    && (candidate.detail === undefined || (boundedString(candidate.detail, AI_HARNESS_DETAIL_MAX)
      && !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(candidate.detail)))
    && (candidate.step === undefined || (Number.isSafeInteger(candidate.step) && (candidate.step as number) > 0))
    && (candidate.rootIndex === undefined || (candidate.path !== undefined && Number.isSafeInteger(candidate.rootIndex)
      && typeof candidate.rootIndex === 'number' && candidate.rootIndex >= 0))
    && (candidate.path === undefined || (boundedString(candidate.path, 512)
      && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\\]/.test(candidate.path)
      && !candidate.path.startsWith('/') && !/^[a-zA-Z]:/.test(candidate.path)
      && candidate.path.split('/').every((part) => part !== '..' && part !== '' && part !== '.')))
}

function validPermission(candidate: unknown): candidate is AiHarnessPermission {
  return isPlainRecord(candidate)
    && hasExactKeys(candidate, ['id', 'title', ...(candidate.detail !== undefined ? ['detail'] : [])])
    && boundedString(candidate.id, 64)
    && boundedString(candidate.title, 512)
    && (candidate.detail === undefined || (boundedString(candidate.detail, AI_HARNESS_PERMISSION_DETAIL_MAX)
      && !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(candidate.detail)))
}

function validAsset(candidate: unknown): candidate is AiHarnessAsset {
  if (!isPlainRecord(candidate) || !hasExactKeys(candidate, ['dataUrl', 'kind', 'mimeType', 'name'])) return false
  return (candidate.kind === 'image' || candidate.kind === 'file')
    && boundedString(candidate.name, 512)
    && boundedString(candidate.mimeType, 256)
    && boundedString(candidate.dataUrl, AI_HARNESS_ASSET_MAX_BYTES)
}

export function validAiHarnessAssets(candidates: readonly unknown[]): candidates is readonly AiHarnessAsset[] {
  if (candidates.length > AI_HARNESS_MAX_ASSETS) return false
  let totalBytes = 0
  for (const candidate of candidates) {
    if (!validAsset(candidate)) return false
    totalBytes += new TextEncoder().encode(candidate.dataUrl).byteLength
    if (totalBytes > AI_HARNESS_REQUEST_MAX_BYTES) return false
  }
  return true
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(candidate: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(candidate).sort()
  const wanted = [...expected].sort()
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index])
}

function boundedString(value: unknown, maxBytes: number): value is string {
  return typeof value === 'string' && value.length > 0 && new TextEncoder().encode(value).byteLength <= maxBytes
}

function createSequentialRequestId(): () => string {
  let sequence = 0
  return () => {
    sequence += 1
    return `ai-harness-renderer-${sequence}`
  }
}

function deniedRequest(): never {
  throw new Error('AI harness bridge request was denied')
}

function deniedEvent(): never {
  throw new Error('AI harness bridge event was denied')
}

function deniedResult(): never {
  throw new Error('AI harness bridge result was denied')
}
