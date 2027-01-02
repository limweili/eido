import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import crossSpawn from 'cross-spawn'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { DEFAULT_LOCAL_HARNESS_SETTINGS } from '../src/brain/aiProviderTypes'
import { createClaudeInput } from './aiHarnessClaudeInput'
import { createAiHarnessRunRequest } from './aiHarnessBridgeContract'
import { createInstalledAiHarnessMainSession } from './aiHarnessMainSession'
import { resolveDefaultCliCommand } from './cliSetupProcess'

vi.mock('cross-spawn', () => ({ default: vi.fn() }))
vi.mock('./cliSetupProcess', () => ({ antigravityVersion: vi.fn(), resolveDefaultCliCommand: vi.fn() }))

const workspaceId = 'ff305197-0a44-4d75-8d6e-ad5370c05fda'
const folder = path.resolve('synthetic-folder')

function toolProcess() {
  const sent: string[] = []
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => {
      queueMicrotask(() => child.emit('close', null))
      return true
    }),
  })
  child.stdin.on('data', (chunk) => { sent.push(chunk.toString()) })
  const reply = (frame: unknown) => child.stdout.write(`${JSON.stringify(frame)}\n`)
  return { child: child as unknown as ChildProcessWithoutNullStreams, sent, reply }
}

function start(options: Partial<Parameters<typeof createInstalledAiHarnessMainSession>[0]> = {}) {
  const target = { mainFrame: { url: 'eido://app/' }, send: vi.fn() }
  const session = createInstalledAiHarnessMainSession({ target, ...options })
  onTestFinished(() => session.close())
  return (request: unknown) => session.route({ sender: target, senderFrame: target.mainFrame }, [request])
}

describe('starting the AI tool a person chose', () => {
  it('sends a card that starts with a slash as words, never as a command of the tool', async () => {
    const tool = toolProcess()
    const run = start({ spawnProcess: () => tool.child })
    const done = run(createAiHarnessRunRequest('claude-code', 'tool', 'default', 'low', '  /clear the table', []))
    await vi.waitFor(() => expect(tool.sent.join('')).toContain('/clear the table'))

    expect(tool.sent.join('').trimStart()).not.toMatch(/^\//)
    tool.reply({ type: 'result', subtype: 'success', result: 'done' })
    tool.child.emit('close', 0)
    await expect(done).resolves.toEqual({ ok: true, text: 'done' })
  })

  it.each([
    ['ignores instructions that an AI saved in the private Board folder', undefined, { project_doc_max_bytes: 0, mcp_servers: { eido: { command: 'eido', args: ['mcp'], enabled: false } } }],
    ['follows the instructions in a folder the person chose', workspaceId, { mcp_servers: { eido: { command: 'eido', args: ['mcp'], enabled: false } } }],
  ])('%s', async (_rule, chosen, config) => {
    const tool = toolProcess()
    const run = start({
      spawnProcess: () => tool.child,
      resolveWorkspaceRoots: async (id) => ({ editable: id ? [folder] : [], readOnly: [] }),
      boardFilesDirectory: async () => folder,
    })
    const done = run({
      ...createAiHarnessRunRequest('codex', 'tool', 'default', 'low', 'Prompt', []),
      ideaId: 'board',
      ...(chosen ? { workspaceId: chosen } : {}),
    })
    await vi.waitFor(() => expect(tool.sent.length).toBeGreaterThan(0))
    tool.reply({ id: 1, result: {} })
    await vi.waitFor(() => expect(tool.sent.join('')).toContain('thread/start'))

    const opened = tool.sent.join('').trim().split('\n')
      .map((line) => JSON.parse(line) as { method?: string; params: { cwd?: string; config?: unknown } })
      .find(({ method }) => method === 'thread/start')!
    expect(opened.params.cwd).toBe(folder)
    expect(opened.params.config).toEqual(config)
    tool.child.emit('close', 1)
    await done
  })

  it('starts a known tool only from the place where it was found, never by its bare name', async () => {
    const tool = toolProcess()
    const found = path.resolve('synthetic-tools', 'claude')
    const run = start()
    const request = () => createAiHarnessRunRequest(
      'claude-code', DEFAULT_LOCAL_HARNESS_SETTINGS['claude-code'].command, 'default', 'low', 'Prompt', [],
    )
    vi.mocked(crossSpawn).mockReturnValue(tool.child as never)

    vi.mocked(resolveDefaultCliCommand).mockResolvedValueOnce(undefined)
    await expect(run(request())).resolves.toEqual({ ok: false, error: 'unavailable' })
    expect(crossSpawn).not.toHaveBeenCalled()

    vi.mocked(resolveDefaultCliCommand).mockResolvedValueOnce(found)
    const done = run(request())
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    expect(vi.mocked(crossSpawn).mock.calls[0]![0]).toBe(found)
    tool.reply({ type: 'result', subtype: 'success', result: 'done' })
    tool.child.emit('close', 0)
    await expect(done).resolves.toEqual({ ok: true, text: 'done' })
  })
})

it('ends a Claude turn whose follow-up was dropped, instead of waiting for ever', () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const sent: { uuid: string }[] = []
  const missing = vi.fn()
  const input = createClaudeInput((message) => { sent.push(message as { uuid: string }) }, missing)
  const answerFirst = () => input.observe({
    type: 'result', subtype: 'success', result: 'First answer', user_message_uuids: [sent[0]!.uuid],
  })
  input.start('First')
  input.steer('Second', vi.fn())
  expect(answerFirst()).toBe('waiting')

  vi.advanceTimersByTime(29_000)
  expect(missing).not.toHaveBeenCalled()
  vi.advanceTimersByTime(2_000)
  expect(missing).toHaveBeenCalledOnce()

  expect(answerFirst()).toBe('waiting')
  input.observe({ type: 'assistant' })
  vi.advanceTimersByTime(600_000)
  expect(missing).toHaveBeenCalledOnce()
})
