import type { ReasoningEffort } from '../src/graph/types'
import type { AcknowledgeInput, WriteInput } from './aiHarnessSteering'
import type { AiHarnessActivity } from './aiHarnessBridgeContract'
import { activityDetail, commandDetail, harnessFileReference, pageDetail } from './aiHarnessActivity'
import path from 'node:path'

type JsonRecord = Readonly<Record<string, unknown>>
type AnswerPhase = 'commentary' | 'final_answer' | 'ambiguous'
type AnswerItem = { text: string; phase: AnswerPhase; emitted: number }
const MAX_BUFFERED_ANSWER_CHARS = 16 * 1024 * 1024

export type CodexHarnessProtocol = Readonly<{
  start(): void
  steer: WriteInput
  receive(message: unknown): void
}>

export function createCodexHarnessProtocol(options: Readonly<{
  interactive?: true
  model: string
  reasoningEffort: ReasoningEffort
  cwd: string
  prompt: string
  imagePaths: readonly string[]
  threadId?: string
  persistSession: boolean
  ignoreProjectInstructions?: boolean
  workspaceRoots?: readonly string[]
  readableRoots?: readonly string[]
  skill?: Readonly<{ name: string; args: string }>
  needsStrictSandbox?: boolean
  write(message: JsonRecord): void
  onDelta(text: string): void
  onWriting?(text: string): void
  onActivity?(activity: AiHarnessActivity, identity?: string): void
  onProgress?(text: string, identity: string): void
  onComplete(result: Readonly<{ threadId: string; text: string }>): void
  onError(): void
}>): CodexHarnessProtocol {
  let state: 'new' | 'initializing' | 'discovering' | 'opening' | 'starting' | 'running' | 'done' = 'new'
  let inputId = 4
  let onInput: AcknowledgeInput | undefined
  let threadId: string | undefined
  let turnId: string | undefined
  let skillInput: JsonRecord | undefined
  const items = new Map<string, AnswerItem>()
  const writing = new Map<string, string>()
  const visibleItems: AnswerItem[] = []
  let bufferedAnswerChars = 0
  const model = options.model.trim()
  const selectedModel = model && model !== 'default' ? { model } : {}
  const skillDirectories = options.workspaceRoots?.length ? options.workspaceRoots : [options.cwd]

  function isDone(): boolean {
    return state === 'done'
  }

  function fail(): void {
    if (state === 'done') return
    state = 'done'
    options.onError()
  }

  function request(id: number, method: string, params: JsonRecord): void {
    options.write({ id, method, params })
  }

  function openThread(): void {
    state = 'opening'
    request(2, options.threadId ? 'thread/resume' : 'thread/start', {
      ...selectedModel,
      cwd: options.cwd,
      approvalPolicy: 'never',
      sandbox: options.workspaceRoots?.length ? 'workspace-write' : 'read-only',
      ...(options.ignoreProjectInstructions ? { config: { project_doc_max_bytes: 0 } } : {}),
      ...(options.threadId
        ? { threadId: options.threadId, excludeTurns: true }
        : { ephemeral: !options.persistSession }),
    })
  }

  function publishAnswer(item: AnswerItem): void {
    if (options.interactive || item.phase !== 'final_answer' || item.text.length === item.emitted) return
    if (item.emitted === 0) {
      if (visibleItems.length) options.onDelta('\n\n')
      visibleItems.push(item)
    }
    const delta = item.text.slice(item.emitted)
    item.emitted = item.text.length
    options.onDelta(delta)
  }

  function addText(item: AnswerItem, text: string): void {
    if (item.phase === 'commentary' || !text) return
    if (bufferedAnswerChars + text.length > MAX_BUFFERED_ANSWER_CHARS) return fail()
    bufferedAnswerChars += text.length
    item.text += text
    publishAnswer(item)
  }

  function readItem(candidate: unknown, completed: boolean): void {
    const item = record(candidate)
    if (item?.type !== 'agentMessage' || !identifier(item.id) || typeof item.text !== 'string') return
    const phase = answerPhase(item.phase)
    if (!phase) return fail()
    let current = items.get(item.id)
    if (!current) {
      if (items.size >= 256) return fail()
      current = { text: '', phase, emitted: 0 }
      items.set(item.id, current)
    } else if (phase !== 'ambiguous' && current.phase !== phase) {
      if (current.phase !== 'ambiguous') return fail()
      current.phase = phase
      if (phase === 'commentary') {
        bufferedAnswerChars -= current.text.length
        current.text = ''
      }
    }
    if (current.phase === 'commentary') return
    if (completed || !current.text) {
      if (!item.text.startsWith(current.text)) return fail()
      const unseen = item.text.slice(current.text.length)
      if (unseen) options.onWriting?.(unseen)
      if (isDone()) return
      addText(current, unseen)
    }
    if (!isDone()) publishAnswer(current)
  }

  function showWriting(id: string, text: string): void {
    const recent = text.slice(-16000)
    writing.set(id, recent)
    options.onProgress?.(recent, id)
  }

  function showItem(candidate: unknown): void {
    const item = record(candidate)
    const id = identifier(item?.id) ? item.id : undefined
    if (id && item?.type === 'agentMessage') {
      if (typeof item.text === 'string' && item.text) showWriting(id, item.text)
      return
    }
    const activity = activityForCodexItem(item, options.readableRoots?.length ? options.readableRoots : skillDirectories)
    if (activity) options.onActivity?.(activity, id)
  }

  function receive(message: unknown): void {
    if (state === 'done' || state === 'new') return
    const frame = record(message)
    if (!frame) return fail()
    if (typeof frame.method === 'string' && (typeof frame.id === 'string' || typeof frame.id === 'number')) {
      const result = deniedServerRequest(frame.method)
      options.write(result
        ? { id: frame.id, result }
        : { id: frame.id, error: { code: -32601, message: 'Request unavailable' } })
      return
    }
    if (onInput && frame.id === inputId) {
      const acknowledge = onInput
      onInput = undefined
      const code = record(frame.error)?.code
      if (code === -32601 || code === -32602) acknowledge('next-turn')
      else acknowledge(!('error' in frame) && record(frame.result)?.turnId === turnId ? 'accepted' : 'uncertain')
      return
    }
    const expectedId = state === 'initializing' ? 1 : state === 'discovering' ? 4 : state === 'opening' ? 2 : state === 'starting' ? 3 : undefined
    if (expectedId !== undefined && frame.id === expectedId) {
      if ('error' in frame) return fail()
      const result = record(frame.result)
      if (!result) return fail()
      if (state === 'initializing') {
        if (options.needsStrictSandbox && !supportsStrictSandbox(result.userAgent)) return fail()
        options.write({ method: 'initialized' })
        if (options.skill) {
          state = 'discovering'
          request(4, 'skills/list', { cwds: [...skillDirectories] })
        } else openThread()
        return
      }
      if (state === 'discovering') {
        skillInput = nativeSkillInput(result, skillDirectories, options.skill!.name)
        if (!skillInput) return fail()
        openThread()
        return
      }
      if (state === 'opening') {
        const thread = record(result.thread)
        if (!identifier(thread?.id) || (options.threadId && thread.id !== options.threadId)) return fail()
        threadId = thread.id
        state = 'starting'
        request(3, 'turn/start', {
          threadId,
          ...selectedModel,
          cwd: options.cwd,
          approvalPolicy: 'never',
          sandboxPolicy: options.workspaceRoots?.length
            ? { type: 'workspaceWrite', writableRoots: [...options.workspaceRoots], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
            : { type: 'readOnly', networkAccess: false },
          effort: options.reasoningEffort,
          input: [
            ...(skillInput ? [skillInput] : []),
            { type: 'text', text: options.prompt, text_elements: [] },
            ...(options.skill?.args ? [{ type: 'text', text: options.skill.args, text_elements: [] }] : []),
            ...options.imagePaths.map((path) => ({ type: 'localImage', path })),
          ],
        })
        return
      }
      const turn = record(result.turn)
      if (!identifier(turn?.id) || (turnId && turn.id !== turnId)) return fail()
      turnId = turn.id
      state = 'running'
      return
    }
    const params = record(frame.params)
    if (!params || !threadId || params.threadId !== threadId) return
    if (frame.method === 'turn/started' && state === 'starting') {
      const turn = record(params.turn)
      if (!identifier(turn?.id) || (turnId && turn.id !== turnId)) return fail()
      turnId = turn.id
      return
    }
    if (!turnId) return
    if (frame.method === 'turn/completed') {
      const turn = record(params.turn)
      if (turn?.id !== turnId) return
      if (turn.status !== 'completed') return fail()
      if (Array.isArray(turn.items)) {
        for (const item of turn.items) {
          readItem(item, true)
          if (isDone()) return
        }
      }
      if (![...items.values()].some((item) => item.phase === 'final_answer')) {
        let lastAmbiguous: AnswerItem | undefined
        for (const item of items.values()) if (item.phase === 'ambiguous') lastAmbiguous = item
        if (lastAmbiguous) {
          lastAmbiguous.phase = 'final_answer'
          publishAnswer(lastAmbiguous)
        }
      }
      const text = options.interactive
        ? [...items.values()].filter((item) => item.phase === 'final_answer').at(-1)?.text ?? ''
        : visibleItems.map((item) => item.text).join('\n\n')
      if (!text.trim()) return fail()
      state = 'done'
      options.onComplete({ threadId, text })
      return
    }
    if (params.turnId !== turnId) return
    switch (frame.method) {
      case 'item/started':
        showItem(params.item)
        readItem(params.item, false)
        break
      case 'item/completed':
        showItem(params.item)
        readItem(params.item, true)
        break
      case 'item/agentMessage/delta': {
        if (!identifier(params.itemId) || typeof params.delta !== 'string') return fail()
        const item = items.get(params.itemId)
        if (!item) return fail()
        options.onWriting?.(params.delta)
        if (isDone()) return
        showWriting(params.itemId, (writing.get(params.itemId) ?? '') + params.delta)
        addText(item, params.delta)
        break
      }
      case 'error':
        if (params.willRetry !== true) fail()
        break
      case 'turn/plan/updated':
        options.onActivity?.({ kind: 'progress', label: 'Updating plan' })
        break
      case 'thread/compacted':
        options.onActivity?.({ kind: 'compaction', label: 'Compacting session' })
        break
    }
  }

  return Object.freeze({
    start() {
      if (state !== 'new') return
      state = 'initializing'
      request(1, 'initialize', {
        clientInfo: { name: 'eido', title: 'Eido', version: '1' },
        capabilities: { experimentalApi: false, requestAttestation: false },
      })
    },
    steer(text, acknowledge) {
      if (!options.interactive || state !== 'running' || !turnId || onInput) return acknowledge('next-turn')
      onInput = acknowledge
      request(++inputId, 'turn/steer', {
        threadId,
        expectedTurnId: turnId,
        input: [{ type: 'text', text, text_elements: [] }],
      })
    },
    receive,
  })
}

function supportsStrictSandbox(userAgent: unknown): boolean {
  const version = typeof userAgent === 'string' ? /^[^/]+\/(\d+)\.(\d+)\.\d+/.exec(userAgent) : null
  return version !== null && (Number(version[1]) > 0 || Number(version[2]) >= 162)
}

function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonRecord
    : undefined
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256
}

function answerPhase(value: unknown): AnswerPhase | undefined {
  if (value === 'commentary' || value === 'final_answer') return value
  if (value === undefined || value === null) return 'ambiguous'
  return undefined
}

function nativeSkillInput(result: JsonRecord, directories: readonly string[], name: string): JsonRecord | undefined {
  if (!Array.isArray(result.data)) return undefined
  for (const directory of directories) {
    const matches = new Set<string>()
    for (const candidate of result.data) {
      const entry = record(candidate)
      if (entry?.cwd !== directory || !Array.isArray(entry.skills)) continue
      for (const candidateSkill of entry.skills) {
        const skill = record(candidateSkill)
        if (skill?.name !== name || skill.enabled !== true) continue
        if (typeof skill.path !== 'string' || skill.path.length > 8192
          || /[\u0000-\u001f\u007f]/.test(skill.path) || !path.isAbsolute(skill.path)) return undefined
        matches.add(skill.path)
      }
    }
    if (matches.size > 1) return undefined
    if (matches.size === 1) return { type: 'skill', name, path: [...matches][0]! }
  }
  return undefined
}

function activityForCodexItem(item: JsonRecord | undefined, roots: readonly string[]): AiHarnessActivity | undefined {
  if (!item) return undefined
  const withDetail = (kind: AiHarnessActivity['kind'], label: string, value?: unknown): AiHarnessActivity => {
    const detail = activityDetail(value)
    return { kind, label, ...(detail ? { detail } : {}) }
  }
  const withPath = (kind: AiHarnessActivity['kind'], label: string, candidatePath: unknown, value?: unknown): AiHarnessActivity => {
    const reference = harnessFileReference(candidatePath, roots)
    return { ...withDetail(kind, label, value), ...reference }
  }
  switch (item.type) {
    case 'commandExecution': {
      const action = Array.isArray(item.commandActions) && item.commandActions.length === 1
        ? record(item.commandActions[0])
        : undefined
      switch (action?.type) {
        case 'read': return withPath('file', 'Reading file', action.path)
        case 'listFiles': return withPath('file', 'Listing files', action.path)
        case 'search': return withPath('search', 'Searching files', action.path, action.query)
        default: return withDetail('command', 'Running command', commandDetail(action?.command ?? item.command))
      }
    }
    case 'fileChange': {
      const change = Array.isArray(item.changes) && item.changes.length === 1 ? record(item.changes[0]) : undefined
      return withPath('edit', change ? 'Editing file' : 'Editing files', change?.path)
    }
    case 'imageView': return withPath('file', 'Viewing image', item.path)
    case 'mcpToolCall':
    case 'dynamicToolCall': return withDetail('tool', 'Using tool', [item.server, item.tool].filter(part => typeof part === 'string').join(' · '))
    case 'collabAgentToolCall': return { kind: 'tool', label: 'Coordinating agents' }
    case 'imageGeneration': return { kind: 'tool', label: 'Generating image' }
    case 'webSearch': {
      const action = record(item.action)
      const query = action?.query ?? item.query
      if (query) return withDetail('search', 'Searching web', query)
      const page = pageDetail(action?.url ?? (Array.isArray(item.results) ? record(item.results[0])?.url : undefined))
      return page ? { kind: 'search', label: 'Reading a web page', detail: page } : { kind: 'search', label: 'Searching web' }
    }
    case 'contextCompaction': return { kind: 'compaction', label: 'Compacting session' }
    default: return undefined
  }
}

function deniedServerRequest(method: string): JsonRecord | undefined {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'decline' }
    case 'applyPatchApproval':
    case 'execCommandApproval':
      return { decision: 'denied' }
    case 'item/permissions/requestApproval':
      return { permissions: {}, scope: 'turn' }
    case 'item/tool/requestUserInput':
      return { answers: {} }
    case 'mcpServer/elicitation/request':
      return { action: 'decline', content: null, _meta: null }
    case 'item/tool/call':
      return { success: false, contentItems: [] }
    default:
      return undefined
  }
}
