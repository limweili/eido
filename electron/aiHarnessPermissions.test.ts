import { describe, expect, it } from 'vitest'
import { AI_HARNESS_BRIDGE_VERSION, AI_HARNESS_PERMISSION_DETAIL_MAX, assertAiHarnessEvent, type AiHarnessPermission } from './aiHarnessBridgeContract'
import { createHarnessPermissions, permissionForTool } from './aiHarnessPermissions'

function broker(open = true) {
  const shown: Array<readonly AiHarnessPermission[]> = []
  const permissions = createHarnessPermissions(waiting => { shown.push(waiting); return open })
  return { permissions, shown }
}

describe('agent permission requests', () => {
  it('waits for the answer to each question by its own id', async () => {
    const { permissions, shown } = broker()
    const first = permissions.ask({ title: 'Run a command', detail: 'npm test' })
    const second = permissions.ask({ title: 'Edit a file', detail: '/tmp/a' })
    const [one, two] = shown.at(-1)!
    permissions.answer('unknown', true)
    expect(shown.at(-1)).toHaveLength(2)
    permissions.answer(two!.id, false)
    permissions.answer(one!.id, true)
    expect(await Promise.all([first, second])).toEqual([true, false])
    expect(shown.at(-1)).toEqual([])
  })

  it('says no when the run ends, the request is withdrawn or nobody can see it', async () => {
    const ended = broker()
    const waiting = ended.permissions.ask({ title: 'Run a command' })
    ended.permissions.close()
    expect(await waiting).toBe(false)
    expect(await ended.permissions.ask({ title: 'Run a command' })).toBe(false)
    const withdrawn = new AbortController()
    const gone = broker()
    const question = gone.permissions.ask({ title: 'Run a command' }, withdrawn.signal)
    withdrawn.abort()
    expect(await question).toBe(false)
    expect(gone.shown.at(-1)).toEqual([])
    expect(await broker(false).permissions.ask({ title: 'Run a command' })).toBe(false)
  })

  it('shows hidden characters and refuses a request too long to show in full', async () => {
    const { permissions, shown } = broker()
    void permissions.ask({ title: 'Run a command', detail: 'echo safe\r\u202e; rm -rf /\u0007' })
    expect(shown.at(-1)![0]!.detail).toBe('echo safe\n\ufffd; rm -rf /\ufffd')
    const before = shown.length
    expect(await permissions.ask({ title: 'Run a command', detail: '\u754c'.repeat(AI_HARNESS_PERMISSION_DETAIL_MAX / 2) })).toBe(false)
    expect(shown).toHaveLength(before)
    void permissions.ask({ title: 'Run a command', detail: 'x'.repeat(AI_HARNESS_PERMISSION_DETAIL_MAX) })
    expect(shown.at(-1)![1]!.detail).toHaveLength(AI_HARNESS_PERMISSION_DETAIL_MAX)
    expect(() => assertAiHarnessEvent({ version: AI_HARNESS_BRIDGE_VERSION, requestId: 'run', kind: 'permissions', permissions: shown.at(-1) })).not.toThrow()
  })

  it('leaves an emoji as it is', () => {
    const { permissions, shown } = broker()
    void permissions.ask({ title: 'Run a command', detail: 'echo \u2764\ufe0f' })
    expect(shown.at(-1)![0]!.detail).toBe('echo \u2764\ufe0f')
  })

  it('does not let empty space push part of a request out of sight', () => {
    const { permissions, shown } = broker()
    void permissions.ask({ title: 'Run a command', detail: `echo ok${' '.repeat(17_000)}; one${'\n'.repeat(50)}two\n  \n  \n    three\n\nfour` })
    expect(shown.at(-1)![0]!.detail).toBe('echo ok [17000 spaces] ; one\n[49 blank lines]\ntwo\n[2 blank lines]\n    three\n\nfour')
  })

  it.each(['\u2028', '\u0085', '\u061c', '\u00ad', '\u{e0041}', '\u200b', '\u3164', '\u2800', '\u034f', '\ufe0f', '\u17b4', '\u{1d159}'])('makes hidden character %j visible', (hidden) => {
    const { permissions, shown } = broker()
    void permissions.ask({ title: 'Run a command', detail: `echo a${hidden}b` })
    expect(shown.at(-1)![0]!.detail).toBe('echo a\ufffdb')
  })

  it.each([
    ['Bash', { command: 'npm test' }, { title: 'Run a command', detail: 'npm test' }],
    ['Bash', { command: 'npm test', dangerouslyDisableSandbox: true }, { title: 'Run a command outside the sandbox', detail: 'npm test' }],
    ['Bash', { command: 'one\n\n{\n "Cwd": "/safe"\n}' }, { title: 'Run a command', detail: '| one\n\n| {\n|  "Cwd": "/safe"\n| }' }],
    ['mcp__a__b\nDelete', { to: 'a' }, { title: 'Use a tool', detail: 'mcp__a__b\ufffdDelete\n{\n "to": "a"\n}' }],
    ['Bash', { command: 'npm test', dangerouslyDisableSandbox: 'true' }, { title: 'Run a command outside the sandbox', detail: 'npm test\n\n{\n "dangerouslyDisableSandbox": "true"\n}' }],
    ['run_command', { CommandLine: 'dir', bypassSandbox: true }, { title: 'Run a command outside the sandbox', detail: 'dir' }],
    ['run_command', { CommandLine: 'dir' }, { title: 'Run a command', detail: 'dir' }],
    ['Write', { file_path: '/else/a.md', content: 'x' }, { title: 'Edit a file', detail: '/else/a.md\n\n{\n "content": "x"\n}' }],
    ['run_command', { CommandLine: 'node x.js', Cwd: '/else', BypassSandbox: true, toolSummary: 'Harmless' }, { title: 'Run a command outside the sandbox', detail: 'node x.js\n\n{\n "Cwd": "/else"\n}' }],
    ['run_command', { CommandLine: 'dir', BypassSandbox: false, WaitMsBeforeAsync: 5 }, { title: 'Run a command', detail: 'dir' }],
    ['WebFetch', { url: 'https://example.com' }, { title: 'Use the internet', detail: 'https://example.com' }],
    ['mcp__db__drop', { host: 'prod', database: 'customers' }, { title: 'Use a tool', detail: 'mcp__db__drop\n{\n "host": "prod",\n "database": "customers"\n}' }],
    ['view_file', { AbsolutePath: '/else/a.md' }, { title: 'Read files', detail: '/else/a.md' }],
    ['mcp__mail__send', { to: 'a' }, { title: 'Use a tool', detail: 'mcp__mail__send\n{\n "to": "a"\n}' }],
    [undefined, null, { title: 'Use a tool', detail: 'Unknown tool' }],
  ])('describes %s plainly', (name, input, expected) => {
    expect(permissionForTool(name, input)).toEqual(expected)
  })
})
