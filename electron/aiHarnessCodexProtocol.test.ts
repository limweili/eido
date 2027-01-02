import { describe, expect, it, vi } from 'vitest'
import { createCodexHarnessProtocol } from './aiHarnessCodexProtocol'
import { progressActivity } from './aiHarnessActivity'

function harness(overrides: Partial<Parameters<typeof createCodexHarnessProtocol>[0]> = {}) {
  const write = vi.fn()
  const onDelta = vi.fn()
  const onActivity = vi.fn()
  const onComplete = vi.fn()
  const onError = vi.fn()
  const protocol = createCodexHarnessProtocol({
    model: 'default', reasoningEffort: 'medium', cwd: '/synthetic',
    prompt: 'A synthetic prompt', imagePaths: [], persistSession: false,
    write, onDelta, onActivity, onComplete, onError,
    onProgress: (text, id) => onActivity(progressActivity(text), id), ...overrides,
  })
  const notify = (method: string, params: Record<string, unknown>) => protocol.receive({ method, params: { threadId: 'thread-1', turnId: 'turn-1', ...params } })
  const open = () => {
    protocol.start()
    protocol.receive({ id: 1, result: {} })
    protocol.receive({ id: 2, result: { thread: { id: 'thread-1' } } })
    protocol.receive({ id: 3, result: { turn: { id: 'turn-1', status: 'inProgress' } } })
  }
  const startItem = (id = 'answer-1', phase: string | null = 'final_answer') => notify('item/started', { item: { id, type: 'agentMessage', text: '', phase } })
  const complete = (items: unknown[] = []) => notify('turn/completed', { turn: { id: 'turn-1', status: 'completed', items } })
  return { protocol, notify, open, startItem, complete, write, onDelta, onActivity, onComplete, onError }
}

describe('Codex app-server protocol', () => {
  it.each([['veryHigh', 'xhigh'], ['xhigh', 'xhigh'], ['high', 'high']] as const)('sends reasoning %s as %s', (reasoningEffort, effort) => {
    const h = harness({ reasoningEffort })
    h.open()
    expect(h.write.mock.calls[3]![0]).toMatchObject({ method: 'turn/start', params: { effort } })
  })

  it('negotiates one ephemeral read-only turn with model, effort and image inputs', () => {
    const h = harness({ model: 'gpt-test', imagePaths: ['/synthetic/picture.png'] })
    h.open()
    expect(h.write.mock.calls.map(([message]) => message.method)).toEqual(['initialize', 'initialized', 'thread/start', 'turn/start'])
    expect(h.write.mock.calls[2]![0]).toEqual({ id: 2, method: 'thread/start', params: {
      model: 'gpt-test', cwd: '/synthetic', approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true,
      config: { mcp_servers: { eido: { command: 'eido', args: ['mcp'], enabled: false } } },
    } })
    expect(h.write.mock.calls[3]![0]).toEqual({ id: 3, method: 'turn/start', params: {
      threadId: 'thread-1', model: 'gpt-test', cwd: '/synthetic', approvalPolicy: 'never',
      sandboxPolicy: { type: 'readOnly', networkAccess: false }, effort: 'medium',
      input: [{ type: 'text', text: 'A synthetic prompt', text_elements: [] }, { type: 'localImage', path: '/synthetic/picture.png' }],
    } })
  })

  it.each([undefined, 'thread-1'])('never takes a file another AI saved as instructions (thread: %s)', (threadId) => {
    const h = harness({ threadId, ignoreProjectInstructions: true })
    h.open()
    expect(h.write.mock.calls[2]![0].params.config).toEqual({ project_doc_max_bytes: 0, mcp_servers: { eido: { command: 'eido', args: ['mcp'], enabled: false } } })
  })

  it.each([undefined, 'thread-1'])('turns off the Eido server that opens every Board, also without Board tools (thread: %s)', (threadId) => {
    const h = harness({ threadId })
    h.open()
    expect(h.write.mock.calls[2]![0].params.config).toEqual({ mcp_servers: { eido: { command: 'eido', args: ['mcp'], enabled: false } } })
  })

  it('resumes only the exact thread and avoids receiving its transcript', () => {
    const h = harness({ threadId: 'thread-1', persistSession: true })
    h.open()
    expect(h.write.mock.calls[2]![0]).toEqual({ id: 2, method: 'thread/resume', params: {
      threadId: 'thread-1', excludeTurns: true, cwd: '/synthetic', approvalPolicy: 'never', sandbox: 'read-only',
      config: { mcp_servers: { eido: { command: 'eido', args: ['mcp'], enabled: false } } },
    } })
    const wrong = harness({ threadId: 'different-thread', persistSession: true })
    wrong.open()
    expect(wrong.onError).toHaveBeenCalledOnce()
    expect(wrong.write.mock.calls.some(([message]) => message.method === 'turn/start')).toBe(false)
  })

  it('reports every written piece once, whether it streams or arrives whole', () => {
    const onWriting = vi.fn()
    const h = harness({ onWriting })
    h.open()
    h.startItem()
    h.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: 'ha' })
    h.notify('item/completed', { item: { id: 'answer-1', type: 'agentMessage', text: 'haha!', phase: 'final_answer' } })
    h.notify('item/completed', { item: { id: 'whole', type: 'agentMessage', text: 'All at once.', phase: 'final_answer' } })
    h.complete()
    expect(onWriting.mock.calls.flat()).toEqual(['ha', 'ha!', 'All at once.'])
  })

  it('streams literal repeated token deltas before completion and appends only a missing final suffix', () => {
    const h = harness()
    h.open()
    h.startItem()
    h.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: 'ha' })
    h.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: 'ha' })
    expect(h.onDelta.mock.calls.flat()).toEqual(['ha', 'ha'])
    expect(h.onComplete).not.toHaveBeenCalled()
    h.notify('item/completed', { item: { id: 'answer-1', type: 'agentMessage', text: 'haha!', phase: 'final_answer' } })
    h.complete([{ id: 'answer-1', type: 'agentMessage', text: 'haha!', phase: 'final_answer' }])
    expect(h.onDelta.mock.calls.flat().join('')).toBe('haha!')
    expect(h.onComplete).toHaveBeenCalledWith({ threadId: 'thread-1', text: 'haha!' })
    h.complete()
    expect(h.onComplete).toHaveBeenCalledOnce()
  })

  it('keeps commentary and tool output out of the answer while supporting a legacy null phase', () => {
    const h = harness()
    h.open()
    h.startItem('comment', 'commentary')
    h.notify('item/agentMessage/delta', { itemId: 'comment', delta: 'Working note' })
    h.notify('item/commandExecution/outputDelta', { itemId: 'tool', delta: 'tool transcript' })
    h.startItem('answer', null)
    h.notify('item/agentMessage/delta', { itemId: 'answer', delta: 'Visible answer' })
    expect(h.onDelta).not.toHaveBeenCalled()
    h.complete()
    expect(h.onDelta.mock.calls.flat()).toEqual(['Visible answer'])
    expect(h.onComplete).toHaveBeenCalledWith({ threadId: 'thread-1', text: 'Visible answer' })
  })

  it('ignores output and completion from other threads or turns', () => {
    const h = harness()
    h.open()
    h.startItem()
    h.notify('item/agentMessage/delta', { threadId: 'other', itemId: 'answer-1', delta: 'wrong' })
    h.notify('item/agentMessage/delta', { turnId: 'other', itemId: 'answer-1', delta: 'wrong' })
    h.notify('turn/completed', { turn: { id: 'other', status: 'completed' } })
    expect(h.onDelta).not.toHaveBeenCalled()
    expect(h.onComplete).not.toHaveBeenCalled()
    expect(h.onError).not.toHaveBeenCalled()
  })

  it('accepts turn-start notifications before the corresponding response', () => {
    const h = harness()
    h.protocol.start()
    h.protocol.receive({ id: 1, result: {} })
    h.protocol.receive({ id: 2, result: { thread: { id: 'thread-1' } } })
    h.notify('turn/started', { turn: { id: 'turn-1' } })
    h.startItem()
    h.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: 'Early text' })
    h.protocol.receive({ id: 3, result: { turn: { id: 'turn-1' } } })
    h.complete()
    expect(h.onComplete).toHaveBeenCalledWith({ threadId: 'thread-1', text: 'Early text' })
  })

  it('denies all approval and input requests without waiting for UI', () => {
    const h = harness()
    h.open()
    for (const [method, result] of [
      ['item/commandExecution/requestApproval', { decision: 'decline' }],
      ['item/fileChange/requestApproval', { decision: 'decline' }],
      ['item/permissions/requestApproval', { permissions: {}, scope: 'turn' }],
      ['item/tool/requestUserInput', { answers: {} }],
      ['mcpServer/elicitation/request', { action: 'decline', content: null, _meta: null }],
      ['item/tool/call', { success: false, contentItems: [] }],
    ] as const) {
      h.protocol.receive({ id: 'server-request', method, params: {} })
      expect(h.write).toHaveBeenLastCalledWith({ id: 'server-request', result })
    }
    h.protocol.receive({ id: 'unknown', method: 'future/permission', params: {} })
    expect(h.write).toHaveBeenLastCalledWith({ id: 'unknown', error: { code: -32601, message: 'Request unavailable' } })
  })

  it.each(['failed', 'interrupted'])('fails a %s turn, preserving already emitted chunks', (status) => {
    const h = harness()
    h.open()
    h.startItem()
    h.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: 'Partial' })
    h.notify('turn/completed', { turn: { id: 'turn-1', status } })
    h.complete()
    expect(h.onError).toHaveBeenCalledOnce()
    expect(h.onComplete).not.toHaveBeenCalled()
    expect(h.onDelta.mock.calls.flat()).toEqual(['Partial'])
  })

  it('rejects malformed handshake responses and changed completion text', () => {
    const malformed = harness()
    malformed.protocol.start()
    malformed.protocol.receive({ id: 1, error: { message: 'unsupported' } })
    expect(malformed.onError).toHaveBeenCalledOnce()
    const changed = harness()
    changed.open()
    changed.startItem()
    changed.notify('item/agentMessage/delta', { itemId: 'answer-1', delta: 'Answer' })
    changed.notify('item/completed', { item: { id: 'answer-1', type: 'agentMessage', text: 'Different' } })
    expect(changed.onError).toHaveBeenCalledOnce()
    expect(changed.onComplete).not.toHaveBeenCalled()
  })

  it('uses completed item text when a server did not send deltas and separates explicit answer messages', () => {
    const h = harness()
    h.open()
    h.complete([
      { id: 'first', type: 'agentMessage', text: 'First', phase: 'final_answer' },
      { id: 'second', type: 'agentMessage', text: 'Second', phase: 'final_answer' },
    ])
    expect(h.onDelta.mock.calls.flat().join('')).toBe('First\n\nSecond')
    expect(h.onComplete).toHaveBeenCalledWith({ threadId: 'thread-1', text: 'First\n\nSecond' })
  })

  it('buffers messages without a phase until the successful turn terminal and selects only the last one', () => {
    const h = harness()
    h.open()
    for (const [id, text] of [['preamble', 'I will inspect the material.'], ['answer', 'The finished answer.']]) {
      h.notify('item/started', { item: { id, type: 'agentMessage', text: '' } })
      h.notify('item/agentMessage/delta', { itemId: id, delta: text })
      h.notify('item/completed', { item: { id, type: 'agentMessage', text } })
      expect(h.onDelta).not.toHaveBeenCalled()
    }
    h.complete([
      { id: 'preamble', type: 'agentMessage', text: 'I will inspect the material.' },
      { id: 'answer', type: 'agentMessage', text: 'The finished answer.' },
    ])
    expect(h.onDelta.mock.calls.flat()).toEqual(['The finished answer.'])
    expect(h.onComplete).toHaveBeenCalledWith({ threadId: 'thread-1', text: 'The finished answer.' })
  })

  it.each(['before', 'after'])('prefers an explicitly phased answer over ambiguous text %s it', (order) => {
    const h = harness()
    h.open()
    const ambiguous = () => {
      h.startItem('ambiguous', null)
      h.notify('item/agentMessage/delta', { itemId: 'ambiguous', delta: 'Unclassified text' })
    }
    if (order === 'before') ambiguous()
    h.startItem('answer', 'final_answer')
    h.notify('item/agentMessage/delta', { itemId: 'answer', delta: 'Visible ' })
    h.notify('item/agentMessage/delta', { itemId: 'answer', delta: 'answer' })
    expect(h.onDelta.mock.calls.flat()).toEqual(['Visible ', 'answer'])
    if (order === 'after') ambiguous()
    h.complete()
    expect(h.onDelta.mock.calls.flat()).toEqual(['Visible ', 'answer'])
    expect(h.onComplete).toHaveBeenCalledWith({ threadId: 'thread-1', text: 'Visible answer' })
  })

  it('publishes buffered text once a completed item explicitly identifies it as the answer', () => {
    const h = harness()
    h.open()
    h.startItem('answer', null)
    h.notify('item/agentMessage/delta', { itemId: 'answer', delta: 'Buffered' })
    expect(h.onDelta).not.toHaveBeenCalled()
    h.notify('item/completed', { item: { id: 'answer', type: 'agentMessage', text: 'Buffered answer', phase: 'final_answer' } })
    expect(h.onDelta.mock.calls.flat()).toEqual(['Buffered answer'])
    h.complete([{ id: 'answer', type: 'agentMessage', text: 'Buffered answer' }])
    expect(h.onDelta.mock.calls.flat()).toEqual(['Buffered answer'])
    expect(h.onComplete).toHaveBeenCalledWith({ threadId: 'thread-1', text: 'Buffered answer' })
  })

  it('drops buffered text identified as commentary and never substitutes it for an empty final answer', () => {
    const h = harness()
    h.open()
    h.startItem('preamble', null)
    h.notify('item/agentMessage/delta', { itemId: 'preamble', delta: 'Working note' })
    h.notify('item/completed', { item: { id: 'preamble', type: 'agentMessage', text: 'Working note', phase: 'commentary' } })
    h.complete([{ id: 'answer', type: 'agentMessage', text: '', phase: 'final_answer' }])
    expect(h.onDelta).not.toHaveBeenCalled()
    expect(h.onComplete).not.toHaveBeenCalled()
    expect(h.onError).toHaveBeenCalledOnce()
  })

  it.each(['failed', 'interrupted'])('never publishes an ambiguous message from a %s turn', (status) => {
    const h = harness()
    h.open()
    h.startItem('preamble', null)
    h.notify('item/agentMessage/delta', { itemId: 'preamble', delta: 'Unfinished working text' })
    h.notify('turn/completed', { turn: { id: 'turn-1', status } })
    expect(h.onDelta).not.toHaveBeenCalled()
    expect(h.onComplete).not.toHaveBeenCalled()
    expect(h.onError).toHaveBeenCalledOnce()
  })

  it('bounds ambiguous text before it can reach the renderer stream budget', () => {
    const h = harness()
    h.open()
    h.startItem('preamble', null)
    h.notify('item/agentMessage/delta', { itemId: 'preamble', delta: 'x'.repeat(16 * 1024 * 1024 + 1) })
    expect(h.onError).toHaveBeenCalledOnce()
    expect(h.onDelta).not.toHaveBeenCalled()
    expect(h.onComplete).not.toHaveBeenCalled()
  })

  it('permits native workspace writes only when the caller selected that directory', () => {
    const h = harness({ workspaceRoots: ['/synthetic'] })
    h.open()
    expect(h.write.mock.calls[2]![0].params).toMatchObject({ cwd: '/synthetic', sandbox: 'workspace-write', approvalPolicy: 'never' })
    expect(h.write.mock.calls[3]![0].params).toMatchObject({
      cwd: '/synthetic', approvalPolicy: 'never',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/synthetic'], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true },
    })
    h.protocol.receive({ id: 'approval', method: 'item/commandExecution/requestApproval', params: {} })
    expect(h.write).toHaveBeenLastCalledWith({ id: 'approval', result: { decision: 'decline' } })
  })

  it.each([undefined, 'thread-1'])('keeps every selected root in the restricted Codex turn when resuming %s', (threadId) => {
    const roots = ['/synthetic', '/another project', '/shared material']
    const h = harness({ workspaceRoots: roots, threadId, persistSession: true })
    h.open()
    expect(h.write.mock.calls[2]![0]).toMatchObject({
      method: threadId ? 'thread/resume' : 'thread/start',
      params: { cwd: roots[0], sandbox: 'workspace-write', approvalPolicy: 'never' },
    })
    expect(h.write.mock.calls[3]![0].params.sandboxPolicy).toEqual({
      type: 'workspaceWrite', writableRoots: roots,
      networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true,
    })
  })

  it('resolves a native skill before opening the thread and sends it alongside untouched context and arguments', () => {
    const h = harness({ skill: { name: 'writing:revise', args: 'Make the ending shorter.' } })
    h.protocol.start()
    h.protocol.receive({ id: 1, result: {} })
    expect(h.write).toHaveBeenLastCalledWith({ id: 4, method: 'skills/list', params: { cwds: ['/synthetic'] } })
    expect(h.write.mock.calls.some(([message]) => message.method === 'thread/start')).toBe(false)
    h.protocol.receive({ id: 4, result: { data: [{ cwd: '/synthetic', skills: [
      { name: 'writing:revise', path: '/native/skills/revise/SKILL.md', enabled: true },
    ] }] } })
    h.protocol.receive({ id: 2, result: { thread: { id: 'thread-1' } } })
    expect(h.write).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'turn/start', params: expect.objectContaining({ input: [
      { type: 'skill', name: 'writing:revise', path: '/native/skills/revise/SKILL.md' },
      { type: 'text', text: 'A synthetic prompt', text_elements: [] },
      { type: 'text', text: 'Make the ending shorter.', text_elements: [] },
    ] }) }))
    expect(h.onError).not.toHaveBeenCalled()
  })

  it.each([false, true])('discovers skills across every selected root and preserves root precedence (primary match: %s)', (primaryMatch) => {
    const roots = ['/synthetic', '/second project']
    const h = harness({ workspaceRoots: roots, skill: { name: 'revise', args: '' } })
    h.protocol.start()
    h.protocol.receive({ id: 1, result: {} })
    expect(h.write).toHaveBeenLastCalledWith({ id: 4, method: 'skills/list', params: { cwds: roots } })
    h.protocol.receive({ id: 4, result: { data: [
      { cwd: roots[1], skills: [{ name: 'revise', path: '/second project/.agents/skills/revise/SKILL.md', enabled: true }] },
      { cwd: roots[0], skills: primaryMatch ? [{ name: 'revise', path: '/synthetic/.agents/skills/revise/SKILL.md', enabled: true }] : [] },
    ] } })
    h.protocol.receive({ id: 2, result: { thread: { id: 'thread-1' } } })
    expect(h.write).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'turn/start', params: expect.objectContaining({ input: expect.arrayContaining([
      { type: 'skill', name: 'revise', path: `${roots[primaryMatch ? 0 : 1]}/.agents/skills/revise/SKILL.md` },
    ]) }) }))
    expect(h.onError).not.toHaveBeenCalled()
  })

  it('keeps extra-root activity paths relative and identifies only the selected root index', () => {
    const h = harness({ workspaceRoots: ['/synthetic', '/private/second root'] })
    h.open()
    h.notify('item/started', { item: { type: 'fileChange', changes: [{ path: '/private/second root/report.md' }] } })
    expect(h.onActivity).toHaveBeenCalledWith({ kind: 'edit', label: 'Editing file', path: 'report.md', rootIndex: 1 }, undefined)
    expect(JSON.stringify(h.onActivity.mock.calls)).not.toContain('/private')
  })

  it.each([
    ['missing', [{ cwd: '/synthetic', skills: [] }]],
    ['disabled', [{ cwd: '/synthetic', skills: [{ name: 'revise', path: '/native/revise/SKILL.md', enabled: false }] }]],
    ['ambiguous', [{ cwd: '/synthetic', skills: [
      { name: 'revise', path: '/native/revise/SKILL.md', enabled: true },
      { name: 'revise', path: '/another/revise/SKILL.md', enabled: true },
    ] }]],
    ['other workspace', [{ cwd: '/other', skills: [{ name: 'revise', path: '/native/revise/SKILL.md', enabled: true }] }]],
    ['invalid path', [{ cwd: '/synthetic', skills: [{ name: 'revise', path: '../SKILL.md', enabled: true }] }]],
  ])('rejects a %s skill without simulating it or dispatching a turn', (_description, data) => {
    const h = harness({ skill: { name: 'revise', args: 'a task' } })
    h.protocol.start()
    h.protocol.receive({ id: 1, result: {} })
    h.protocol.receive({ id: 4, result: { data } })
    expect(h.onError).toHaveBeenCalledOnce()
    expect(h.write.mock.calls.some(([message]) => ['thread/start', 'turn/start'].includes(message.method))).toBe(false)
  })

  it('shows what each step is about without file contents, results or hidden reasoning', () => {
    const h = harness()
    h.open()
    const secret = 'PRIVATE-CONTENT-MUST-NOT-APPEAR'
    for (const item of [
      { type: 'commandExecution', command: secret, commandActions: [{ type: 'read', path: '/synthetic/docs/readme.md', command: secret }] },
      { type: 'commandExecution', command: secret, commandActions: [{ type: 'listFiles', path: '/synthetic/docs', command: secret }] },
      { type: 'commandExecution', command: secret, commandActions: [{ type: 'search', path: '/synthetic/docs', query: 'opening hours' }] },
      { type: 'commandExecution', command: "/bin/zsh -lc 'npm test'", commandActions: [{ type: 'unknown', command: 'npm test' }], aggregatedOutput: secret },
      { type: 'fileChange', changes: [{ path: '/synthetic/docs/readme.md', diff: secret }] },
      { type: 'imageView', path: '/synthetic/image.png' },
      { type: 'mcpToolCall', server: 'calendar', tool: 'list', arguments: { token: secret }, result: secret },
      { type: 'dynamicToolCall', tool: 'lookup', arguments: secret },
      { type: 'webSearch', query: 'launch news', results: [secret] },
      { type: 'webSearch', query: '', action: { type: 'openPage', url: 'https://example.com/news?key=' + secret } },
      { type: 'contextCompaction' },
      { type: 'reasoning', summary: [secret], content: [secret] },
    ]) h.notify('item/started', { item })
    h.startItem('note', 'commentary')
    h.notify('item/agentMessage/delta', { itemId: 'note', delta: 'Checking ' })
    h.notify('item/agentMessage/delta', { itemId: 'note', delta: 'the hours.' })
    h.notify('turn/plan/updated', { explanation: secret, plan: [{ step: secret }] })
    h.notify('item/reasoning/textDelta', { delta: secret })
    expect(h.onActivity.mock.calls.map(([activity]) => activity)).toEqual([
      { kind: 'file', label: 'Reading file', path: 'docs/readme.md' },
      { kind: 'file', label: 'Listing files', path: 'docs' },
      { kind: 'search', label: 'Searching files', path: 'docs', detail: 'opening hours' },
      { kind: 'command', label: 'Running command', detail: 'npm test' },
      { kind: 'edit', label: 'Editing file', path: 'docs/readme.md' },
      { kind: 'file', label: 'Viewing image', path: 'image.png' },
      { kind: 'tool', label: 'Using tool', detail: 'calendar · list' },
      { kind: 'tool', label: 'Using tool', detail: 'lookup' },
      { kind: 'search', label: 'Searching web', detail: 'launch news' },
      { kind: 'search', label: 'Reading a web page', detail: 'example.com/news' },
      { kind: 'compaction', label: 'Compacting session' },
      { kind: 'progress', label: 'Working', detail: 'Checking' },
      { kind: 'progress', label: 'Working', detail: 'Checking the hours.' },
      { kind: 'progress', label: 'Updating plan' },
    ])
    expect(h.onActivity.mock.calls.filter(([, id]) => id === 'note')).toHaveLength(2)
    expect(JSON.stringify(h.onActivity.mock.calls)).not.toContain(secret)
    expect(h.onDelta).not.toHaveBeenCalled()
  })

  it('omits outside-workspace paths and ignores other-turn activity', () => {
    const h = harness()
    h.open()
    h.notify('item/started', { item: { type: 'imageView', path: '/private/user/image.png' } })
    h.notify('item/started', { turnId: 'other-turn', item: { type: 'webSearch', query: 'not this turn' } })
    expect(h.onActivity.mock.calls.map(([activity]) => activity)).toEqual([{ kind: 'file', label: 'Viewing image' }])
  })
})
