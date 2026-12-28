import { describe, expect, it, vi } from 'vitest'
import {
  AI_HARNESS_BRIDGE_VERSION,
  AI_HARNESS_DETAIL_MAX,
  assertAiHarnessRequest,
  assertAiHarnessRunResult,
  assertAiHarnessEvent,
  createAiHarnessRunRequest,
  createInstalledAiHarnessBridge,
} from './aiHarnessBridgeContract'

describe('AI harness bridge contract', () => {
  it('routes bounded stream chunks to the matching renderer request', async () => {
    let receive: ((candidate: unknown) => void) | undefined
    const invoke = vi.fn(async (request: { requestId: string }) => {
      receive?.({
        version: AI_HARNESS_BRIDGE_VERSION,
        requestId: request.requestId,
        kind: 'chunk',
        text: 'partial',
      })
      return { ok: true, text: 'done' }
    })
    const bridge = createInstalledAiHarnessBridge(invoke, (listener) => {
      receive = listener
    })
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
    const chunks: string[] = []

    await expect(bridge.run(request, (chunk) => chunks.push(chunk))).resolves.toEqual({
      ok: true,
      text: 'done',
    })
    expect(chunks).toEqual(['partial'])
    expect(invoke).toHaveBeenCalledWith(request)
  })

  it('rejects credentials and arbitrary extra fields at the renderer seam', () => {
    const request = createAiHarnessRunRequest('codex', 'codex', 'default', 'medium', 'Prompt', [])
    expect(() => assertAiHarnessRequest({
      ...request,
      apiKey: 'must-not-cross-ipc',
    })).toThrow('AI harness bridge request was denied')
  })

  it('accepts visible turn history but no caller-supplied native session or directory', () => {
    const request = createAiHarnessRunRequest('codex', 'codex', 'default', 'medium', 'Full prompt', [], undefined, {
      key: 'version-1', context: '', history: [{ role: 'assistant', text: 'Answer' }], message: 'Follow up',
    })
    expect(assertAiHarnessRequest(request)).toEqual(request)
    for (const extra of [{ threadId: 'native-id' }, { directory: '/tmp/example' }]) {
      expect(() => assertAiHarnessRequest({ ...request, conversation: { ...request.conversation, ...extra } }))
        .toThrow('AI harness bridge request was denied')
    }
    expect(() => assertAiHarnessRequest({
      ...request, conversation: { ...request.conversation, history: [{ role: 'tool', text: 'Transcript' }] },
    })).toThrow('AI harness bridge request was denied')
  })

  it('accepts only an opaque workspace and bounded native skill selection', () => {
    const request = createAiHarnessRunRequest('codex', 'codex', 'default', 'medium', 'Prompt', [])
    expect(assertAiHarnessRequest({ ...request, workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board', skill: { name: 'plugin:review', args: 'Review the report' } }).operation).toBe('run')
    for (const extra of [
      { workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481' },
      { ideaId: '' }, { ideaId: 'board\ninvalid' }, { workspaceId: '/private/project' }, { workspaceId: 'not-a-uuid' },
      { skill: { name: '../escape', args: '' } }, { skill: { name: 'review', args: '', path: '/private/skill' } },
    ]) expect(() => assertAiHarnessRequest({ ...request, ...extra })).toThrow()
  })

  it('validates normalized work activity without permitting raw tool fields', () => {
    const frame = { version: 1, requestId: 'run', kind: 'activity', activity: { kind: 'edit', label: 'Editing a file', path: 'reports/brief.md' } }
    expect(assertAiHarnessEvent(frame)).toEqual(frame)
    expect(assertAiHarnessEvent({ ...frame, activity: { ...frame.activity, rootIndex: 1 } }).kind).toBe('activity')
    const writing = { ...frame, activity: { kind: 'progress', label: 'Working', detail: 'First line.\nSecond line.', step: 2 } }
    expect(assertAiHarnessEvent(writing)).toEqual(writing)
    for (const activity of [
      { ...frame.activity, command: 'secret' }, { ...frame.activity, path: '/private/secret' },
      { ...frame.activity, rootIndex: -1 }, { ...frame.activity, rootIndex: 1.5 },
      { ...frame.activity, rootIndex: Number.MAX_SAFE_INTEGER + 1 }, { kind: 'file', label: 'Reading a file', rootIndex: 1 },
      { ...frame.activity, detail: '' }, { ...frame.activity, detail: 'x'.repeat(AI_HARNESS_DETAIL_MAX + 1) }, { ...frame.activity, detail: 'bad\u0007' },
      { ...frame.activity, step: 0 }, { ...frame.activity, step: 1.5 }, { ...frame.activity, output: 'secret' },
      { ...frame.activity, path: '../secret' }, { ...frame.activity, label: 'bad\nlabel' },
    ]) expect(() => assertAiHarnessEvent({ ...frame, activity })).toThrow()
  })

  it('routes work activity only to its corresponding active request', async () => {
    let receive: ((candidate: unknown) => void) | undefined
    const activity = { kind: 'command', label: 'Running a command' }
    const bridge = createInstalledAiHarnessBridge(async (request) => {
      receive?.({ version: 1, requestId: 'another-run', kind: 'activity', activity })
      receive?.({ version: 1, requestId: request.requestId, kind: 'activity', activity })
      return { ok: true, text: 'done' }
    }, (listener) => { receive = listener })
    const onActivity = vi.fn()
    await bridge.run(createAiHarnessRunRequest('codex', 'codex', 'default', 'medium', 'Prompt', []), vi.fn(), undefined, onActivity)
    expect(onActivity).toHaveBeenCalledExactlyOnceWith(activity)
  })

  it('gives concurrent harness requests distinct correlation ids', () => {
    const first = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
    const second = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
    expect(second.requestId).not.toBe(first.requestId)
  })

  it.each(['incompatible-output', 'still-running'])('admits the bounded %s result without exposing raw CLI errors', (error) => {
    expect(assertAiHarnessRunResult({ ok: false, error })).toEqual({ ok: false, error })
  })

  it('admits a finished answer whose tool may still run', () => {
    const result = { ok: true, text: 'done', stillRunning: true }
    expect(assertAiHarnessRunResult(result)).toEqual(result)
    for (const stillRunning of [false, 'yes', undefined]) {
      expect(() => assertAiHarnessRunResult({ ...result, stillRunning })).toThrow()
    }
  })

  it('accepts only an exact yes or no to one permission', () => {
    const answer = { version: 1, operation: 'answer', requestId: 'run', permissionId: 'ask', allow: true }
    expect(assertAiHarnessRequest(answer)).toEqual(answer)
    expect(assertAiHarnessRequest({ ...answer, allow: false })).toMatchObject({ allow: false })
    for (const patch of [{ allow: 'false' }, { allow: 1 }, { allow: undefined }, { permissionId: '' }, { always: true }]) {
      expect(() => assertAiHarnessRequest({ ...answer, ...patch })).toThrow()
    }
  })

  it('refuses a permission request that could hide what is asked', () => {
    const frame = { version: 1, requestId: 'run', kind: 'permissions', permissions: [{ id: 'ask', title: 'Run a command', detail: 'npm test\nnext' }] }
    expect(assertAiHarnessEvent(frame)).toEqual(frame)
    for (const patch of [{ detail: 'safe\u202etxt' }, { detail: 'a\rb' }, { title: '' }, { id: undefined }, { extra: 1 }]) {
      expect(() => assertAiHarnessEvent({ ...frame, permissions: [{ ...frame.permissions[0], ...patch }] })).toThrow()
    }
  })
})
