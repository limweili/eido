import { activityDetail, activityForTool } from './aiHarnessActivity'
import { permissionForTool, type AskHarnessPermission } from './aiHarnessPermissions'
import { BOARD_TOOLS_SERVER_NAME, BOARD_TOOLS_SERVER_TYPE, type BoardTools } from './boardToolsServer'
import type { AiHarnessActivity } from './aiHarnessBridgeContract'
import type { AcknowledgeInput, WriteInput } from './aiHarnessSteering'

type Frame = Readonly<Record<string, unknown>>
type State = 'new' | 'initializing' | 'opening' | 'configuring' | 'running' | 'done'

function record(value: unknown): Frame | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Frame : undefined
}

export function supportsInteractiveAgy(version: unknown): boolean {
  const parts = typeof version === 'string' ? /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim()) : null
  if (!parts) return false
  const [, major, minor, patch] = parts.map(Number)
  return major > 1 || (major === 1 && (minor > 6 || (minor === 6 && patch >= 1)))
}

export function createAntigravityProtocol(options: Readonly<{
  cwd: string
  workspaceRoots: readonly string[]
  prompt: string
  threadId?: string
  model: string
  maxAnswerChars: number
  ask?: AskHarnessPermission
  boardTools?: BoardTools
  onWriting?(text: string): void
  write(message: Frame): void
  onActivity(activity: AiHarnessActivity, identity?: string): void
  onProgress(text: string, identity: string): void
  onComplete(result: Readonly<{ threadId: string; text: string }>): void
  onError(): void
}>) {
  let state: State = 'new'
  let sessionId: string | undefined
  let id = 0
  let text = ''
  let held = ''
  let messageId: string | undefined
  let previousMessage: string | undefined
  let boundary = false
  let characters = 0
  let denied = false
  const prompts = new Map<number, AcknowledgeInput | undefined>()
  const settings: Array<{ method: string; params: Frame }> = []

  function notify(method: string, params: Frame) {
    options.write({ jsonrpc: '2.0', method, params })
  }

  function request(method: string, params: Frame) {
    options.write({ jsonrpc: '2.0', id: ++id, method, params })
  }

  function fail() {
    state = 'done'
    options.onError()
  }

  function prompt(input: string, acknowledge?: AcknowledgeInput) {
    previousMessage = messageId
    held = text
    text = ''
    messageId = undefined
    boundary = false
    prompts.set(id + 1, acknowledge)
    request('session/prompt', { sessionId, prompt: [{ type: 'text', text: input }] })
  }

  function configure() {
    const setting = settings.shift()
    if (setting) {
      state = 'configuring'
      request(setting.method, { sessionId, ...setting.params })
      return
    }
    state = 'running'
    prompt(options.prompt)
  }

  let writing = ''
  let writingId: string | undefined
  let writingPart = 0
  function nextWriting() {
    if (writing) writingPart++
    writing = ''
    writingId = undefined
  }

  function update(event: Frame) {
    switch (event.sessionUpdate) {
      case 'agent_message_chunk': {
        const content = record(event.content)
        if (content?.type !== 'text' || typeof content.text !== 'string' || !content.text) return
        characters += content.text.length
        if (characters > options.maxAnswerChars) return fail()
        options.onWriting?.(content.text)
        const current = typeof event.messageId === 'string' ? event.messageId : undefined
        if (boundary || (current && writingId && current !== writingId)) nextWriting()
        writingId = current
        writing += content.text
        options.onProgress(writing, `writing-${writingPart}`)
        if (previousMessage && current === previousMessage) {
          held += content.text
          return
        }
        if (boundary || (current && messageId && current !== messageId)) text = ''
        boundary = false
        messageId = current
        text += content.text
        return
      }
      case 'agent_thought_chunk':
      case 'tool_call_update':
      case 'tool_call':
        text = ''
        held = ''
        nextWriting()
        if (event.sessionUpdate === 'tool_call') {
          const board = record(event.rawInput)?.ServerName === BOARD_TOOLS_SERVER_NAME
          const tool = event.kind === 'execute' ? 'bash' : event.kind === 'search' ? 'grep' : event.kind
          const activity: AiHarnessActivity = board ? { kind: 'tool', label: 'Using a tool', detail: 'Board tools' }
            : activityForTool(tool, event.rawInput, options.workspaceRoots)
          const detail = activity.detail ?? (activity.kind === 'file' || activity.kind === 'edit' ? undefined : activityDetail(event.title))
          options.onActivity(detail ? { ...activity, detail } : activity,
            typeof event.toolCallId === 'string' ? event.toolCallId : undefined)
        }
        return
      case 'usage_update':
        boundary = true
        return
    }
  }

  function decide(frameId: string | number, params: Frame | undefined) {
    const choices = Array.isArray(params?.options) ? params.options.map(record) : []
    const reply = (allowed: boolean) => {
      if (state === 'done') return
      const optionId = choices.find(option => option?.kind === (allowed ? 'allow_once' : 'reject_once'))?.optionId
      options.write({ jsonrpc: '2.0', id: frameId, result: { outcome: typeof optionId === 'string'
        ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } })
    }
    const call = record(params?.toolCall)
    const input = record(call?.rawInput) ?? record(call?.args)
    if (!options.ask || !call || params?.sessionId !== sessionId) return reply(false)
    if (options.boardTools && call.name === 'call_mcp_tool' && input?.ServerName === BOARD_TOOLS_SERVER_NAME) return reply(true)
    const question = permissionForTool(call.name ?? call.title ?? call.kind, input)
    void options.ask(question).then((allowed) => {
      if (!allowed) denied = true
      reply(allowed)
    })
  }

  function receive(candidate: unknown) {
    if (state === 'new' || state === 'done') return
    const frame = record(candidate)
    if (!frame || frame.jsonrpc !== '2.0') return fail()
    if (typeof frame.method === 'string') {
      if (typeof frame.id === 'number' || typeof frame.id === 'string') {
        if (frame.method === 'session/request_permission') return decide(frame.id, record(frame.params))
        options.write({ jsonrpc: '2.0', id: frame.id, error: { code: -32601, message: 'Request unavailable' } })
        return
      }
      const params = record(frame.params)
      const event = record(params?.update)
      if (frame.method === 'session/update' && state === 'running' && params?.sessionId === sessionId && event) update(event)
      return
    }
    if (typeof frame.id !== 'number' || (state === 'running' ? !prompts.has(frame.id) : id !== frame.id)) return
    if ('error' in frame && state === 'running' && frame.id === id && prompts.size > 1) {
      prompts.get(frame.id)?.('next-turn')
      prompts.delete(frame.id)
      if (!text) {
        text = held
        messageId = previousMessage
      }
      previousMessage = undefined
      return
    }
    const result = record(frame.result)
    if (!result || 'error' in frame) return fail()
    if (state === 'initializing') {
      if (result.protocolVersion !== 1 || !supportsInteractiveAgy(record(result.agentInfo)?.version)) return fail()
      const capabilities = record(result.agentCapabilities)
      const canResume = record(record(capabilities?.sessionCapabilities)?.resume)
      if (options.threadId && !canResume && capabilities?.loadSession !== true) return fail()
      state = 'opening'
      request(!options.threadId ? 'session/new' : canResume ? 'session/resume' : 'session/load', {
        cwd: options.cwd, mcpServers: options.boardTools ? [{
          type: BOARD_TOOLS_SERVER_TYPE, name: BOARD_TOOLS_SERVER_NAME, url: options.boardTools.url,
          headers: [{ name: 'Authorization', value: `Bearer ${options.boardTools.key}` }],
        }] : [], ...(options.threadId ? { sessionId: options.threadId } : {}),
      })
      return
    }
    if (state === 'opening') {
      const session = result.sessionId ?? options.threadId
      if (typeof session !== 'string' || !session || session.length > 1024 || /[\u0000-\u001f\u007f]/.test(session)
        || (options.threadId && session !== options.threadId)) return fail()
      sessionId = session
      const modeId = options.workspaceRoots.length ? 'accept-edits' : 'default'
      if (record(result.modes)?.currentModeId !== modeId) settings.push({ method: 'session/set_mode', params: { modeId } })
      if (options.model && options.model !== 'default') {
        settings.push({ method: 'session/set_config_option', params: { configId: 'model', value: options.model } })
      }
      configure()
      return
    }
    if (state === 'configuring') return configure()
    if (result.stopReason !== 'end_turn') return fail()
    const acknowledge = prompts.get(frame.id)
    prompts.delete(frame.id)
    acknowledge?.('accepted')
    if (prompts.size) {
      const [next, received] = prompts.entries().next().value!
      received?.('accepted')
      prompts.set(next, undefined)
      boundary = true
      return
    }
    if (denied && !text.trim()) {
      denied = false
      return prompt('The person using Eido did not allow that. Continue without it, or say what you could not do.')
    }
    if (!sessionId || !text.trim()) return fail()
    state = 'done'
    options.onComplete({ threadId: sessionId, text })
  }

  const steer: WriteInput = (input, acknowledge) => {
    if (state !== 'running' || (text && !boundary && !messageId)) return acknowledge('next-turn')
    prompt(input, acknowledge)
  }

  return {
    start() {
      if (state !== 'new') return
      state = 'initializing'
      request('initialize', {
        protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'eido', version: '1' },
      })
    },
    receive,
    steer,
    cancel() {
      if (state !== 'running') return
      state = 'done'
      notify('session/cancel', { sessionId })
    },
  }
}
