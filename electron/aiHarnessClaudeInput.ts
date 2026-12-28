import { randomUUID } from 'node:crypto'
import { permissionForTool, type AskHarnessPermission } from './aiHarnessPermissions'
import type { AcknowledgeInput, WriteInput } from './aiHarnessSteering'

export function createClaudeInput(write: (message: unknown) => void, onMissingResult: () => void, sessionId?: string) {
  const inputs = new Map<string, AcknowledgeInput | undefined>()
  const answered = new Set<string>()
  let timeout: ReturnType<typeof setTimeout> | undefined
  let initialId = ''

  function send(text: string, acknowledge?: AcknowledgeInput) {
    const uuid = randomUUID()
    if (!initialId) initialId = uuid
    inputs.set(uuid, acknowledge)
    write({
      type: 'user', uuid, parent_tool_use_id: null,
      message: { role: 'user', content: text },
      ...(acknowledge ? { priority: 'next' } : {}),
    })
  }

  const steer: WriteInput = (text, acknowledge) => {
    if (inputs.size >= 64) return acknowledge('next-turn')
    send(text, acknowledge)
  }

  function observe(event: Record<string, unknown>) {
    if (typeof event.session_id === 'string' && event.session_id) {
      if (sessionId && sessionId !== event.session_id) return 'error'
      sessionId = event.session_id
    }
    if (event.type === 'user' && event.isReplay === true && typeof event.uuid === 'string' && inputs.has(event.uuid)) {
      inputs.get(event.uuid)?.('accepted')
      inputs.set(event.uuid, undefined)
    }
    if (event.type === 'assistant' || event.type === 'stream_event') clearTimeout(timeout)
    if (event.type !== 'result' || event.is_error || event.subtype !== 'success') return
    const ids = Array.isArray(event.user_message_uuids) ? event.user_message_uuids : undefined
    const singleId = typeof event.user_message_uuid === 'string' ? event.user_message_uuid : undefined
    if (!ids && singleId && !inputs.has(singleId)) return 'error'
    for (const [id, acknowledge] of inputs) {
      const matches = ids ? ids.includes(id) : id === initialId || id === singleId || !acknowledge
      if (matches) {
        answered.add(id)
        acknowledge?.('accepted')
      }
    }
    if (answered.size === inputs.size) return
    if (answered.size === 0) return 'error'
    clearTimeout(timeout)
    timeout = setTimeout(onMissingResult, 30_000)
    timeout.unref()
    return 'waiting'
  }

  return { start: (prompt: string) => send(prompt), steer, observe, close: () => clearTimeout(timeout) }
}

export function createClaudePermissions(write: (message: unknown) => void, ask: AskHarnessPermission) {
  const waiting = new Map<string, AbortController>()
  const askAboutTool = async (request: Record<string, unknown>, withdrawn: AbortSignal) => {
    try { return await ask(permissionForTool(request.tool_name, request.input), withdrawn) } catch { return false }
  }

  return (line: string): boolean => {
    if (!line.includes('"control_')) return false
    let event: Record<string, unknown>
    try { event = JSON.parse(line) as Record<string, unknown> } catch { return false }
    const id = event.request_id
    if (event.type === 'control_cancel_request') {
      if (typeof id === 'string') waiting.get(id)?.abort()
      return true
    }
    if (event.type !== 'control_request' || typeof id !== 'string') return false
    const request = event.request as Record<string, unknown> | undefined
    if (request?.subtype !== 'can_use_tool') {
      write({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'Request unavailable' } })
      return true
    }
    const withdrawn = new AbortController()
    waiting.set(id, withdrawn)
    void askAboutTool(request, withdrawn.signal).then((allowed) => {
      waiting.delete(id)
      if (withdrawn.signal.aborted) return
      write({ type: 'control_response', response: { subtype: 'success', request_id: id, response: allowed
        ? { behavior: 'allow', updatedInput: request.input ?? {} }
        : { behavior: 'deny', message: 'Eido did not allow this: the person said no, or could not be asked. Continue without it.' } } })
    })
    return true
  }
}
