import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOARD_FILES_ID } from '../../electron/workspaceBridgeContract'
import { CLI_WORK_LIMITS, captureCliWorkFiles, previewCliWorkFile, validCliWorkFileReferences, cliWorkActivity, cliWorkActivityLabel, cliWorkStep, cliWorkDuration, cliWorkWritesFile, getCliWork, startCliWork, subscribeCliWork, workingInFolder } from './cliWork'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('native work presentation cache', () => {
  it.each([false, true])('fills in a step as more becomes known and keeps the answer out of the finished trail (tool still running: %s)', (stillRunning) => {
    const run = startCliWork('steps', 'codex')
    run.activity({ kind: 'search', label: 'Searching the web', step: 1 })
    run.activity({ kind: 'search', label: 'Searching the web', detail: 'claude 5.6 reviews', step: 1 })
    run.activity({ kind: 'progress', label: 'Writing', detail: 'I will check', step: 2 })
    run.activity({ kind: 'progress', label: 'Writing', detail: 'I will check two sources.', step: 2 })
    run.activity({ kind: 'command', label: 'Run tests', detail: 'npm test', step: 3 })
    run.activity({ kind: 'progress', label: 'Writing', detail: 'The answer', step: 4 })
    expect(getCliWork('steps')!.entries.map(entry => entry.detail))
      .toEqual(['claude 5.6 reviews', 'I will check two sources.', 'npm test', 'The answer'])
    run.finish('done', stillRunning)
    expect(getCliWork('steps')!.entries.map(entry => entry.detail))
      .toEqual(['claude 5.6 reviews', 'I will check two sources.', 'npm test'])
    expect(getCliWork('steps')!.status).toBe(stillRunning ? 'still-running' : 'done')
  })

  it('separates reads, writes and searches in the same activity stream', () => {
    const run = startCliWork('meaningful-groups', 'codex')
    run.activity({ kind: 'file', label: 'Reading a file', path: 'private/source.md' })
    run.activity({ kind: 'file', label: 'Writing a file', path: 'private/draft.md' })
    run.activity({ kind: 'edit', label: 'Editing a file', path: 'private/draft.md' })
    run.activity({ kind: 'search', label: 'Searching files' })
    run.activity({ kind: 'search', label: 'Searching the web' })
    run.activity({ kind: 'search', label: 'Reading a web page' })
    run.activity({ kind: 'tool', label: 'Running a skill' })
    run.activity({ kind: 'tool', label: 'Delegating a task' })
    run.activity({ kind: 'compaction', label: 'Compacting session' })
    run.activity({ kind: 'progress', label: 'Updating plan' })
    const entries = getCliWork('meaningful-groups')!.entries
    expect(entries.map(cliWorkActivity)).toEqual([
      'read', 'write', 'edit', 'search-files', 'search-web', 'read-web', 'skill', 'delegate', 'compaction', 'plan',
    ])
    expect(entries.filter(cliWorkWritesFile)).toHaveLength(2)
    expect(cliWorkActivityLabel(entries[0], true)).toBe('Reading source.md')
    expect(cliWorkActivityLabel(entries[1])).toBe('Wrote draft.md')
    expect(cliWorkActivityLabel({ kind: 'command', label: 'private command with secret input' })).toBe('Ran a command')
  })

  it('names what a step worked on apart from what it did', () => {
    expect(cliWorkStep({ kind: 'file', label: 'Reading a file', path: 'private/report.html' })).toEqual({ action: 'Read', subject: 'report.html' })
    expect(cliWorkStep({ kind: 'search', label: 'Searching the web', detail: 'news' }, true)).toEqual({ action: 'Searching the web', subject: 'news' })
    expect(cliWorkStep({ kind: 'search', label: 'Searching files', detail: '*' })).toEqual({ action: 'Searched files' })
    expect(cliWorkStep({ kind: 'command', label: 'Running a command', detail: '…' })).toEqual({ action: 'Ran a command' })
  })

  it('caps retained work and reports omitted steps accurately', () => {
    const run = startCliWork('bounded', 'codex')
    run.activity({ kind: 'tool', label: 'Repeated' })
    run.activity({ kind: 'tool', label: 'Repeated' })
    for (let i = 0; i < CLI_WORK_LIMITS.entries; i += 1) run.activity({ kind: 'tool', label: `Tool ${i}` })
    const snapshot = getCliWork('bounded')!
    expect(snapshot.entries).toHaveLength(CLI_WORK_LIMITS.entries)
    expect(snapshot.omitted).toBe(2)
    expect(snapshot.total).toBe(CLI_WORK_LIMITS.entries + 2)
    run.activity({ kind: 'file', label: 'x'.repeat(5000), path: 'p'.repeat(5000) })
    const entries = getCliWork('bounded')!.entries
    const last = entries[entries.length - 1]
    expect(last.label).toHaveLength(CLI_WORK_LIMITS.label)
    expect(last.path).toHaveLength(CLI_WORK_LIMITS.path)
  })

  it('ignores stale callbacks after the same Result starts another run', () => {
    const old = startCliWork('replaced', 'codex')
    const current = startCliWork('replaced', 'claude-code')
    old.activity({ kind: 'progress', label: 'Old update' })
    old.finish('failed')
    current.activity({ kind: 'command', label: 'New step' })
    current.finish('done')
    current.activity({ kind: 'progress', label: 'Late update' })
    expect(getCliWork('replaced')).toMatchObject({ provider: 'claude-code', status: 'done', total: 1 })
    expect(getCliWork('replaced')!.entries.map(entry => entry.label)).toEqual(['New step'])
  })

  it('evicts old sessions and does not allow an evicted writer to revive them', () => {
    const old = startCliWork('evicted', 'codex')
    old.finish('done')
    const active = Array.from({ length: CLI_WORK_LIMITS.runs + 1 }, (_, i) =>
      startCliWork(`capacity-${i}`, 'codex', 'same-folder'))
    expect(workingInFolder('same-folder')).toBe(active.length)
    expect(getCliWork('evicted')).toBeDefined()
    for (const run of active) run.finish('done')
    expect(workingInFolder('same-folder')).toBe(0)
    old.activity({ kind: 'progress', label: 'Late work' })
    expect(getCliWork('evicted')).toBeUndefined()
  })

  it('notifies only the affected Result and freezes elapsed time on finish', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1000)
    const listener = vi.fn()
    const unsubscribe = subscribeCliWork('watched', listener)
    const run = startCliWork('watched', 'codex')
    startCliWork('unrelated', 'codex')
    run.activity({ kind: 'command', label: 'Check' })
    vi.setSystemTime(64000)
    run.finish('done')
    unsubscribe()
    expect(listener).toHaveBeenCalledTimes(3)
    const snapshot = getCliWork('watched')!
    expect(cliWorkDuration(snapshot.finishedAt! - snapshot.startedAt)).toBe('1m 3s')
    expect(cliWorkDuration(-100)).toBe('0s')
  })
})


describe('durable file references', () => {
  const primary = '11111111-1111-4111-8111-111111111111'
  const extra = '22222222-2222-4222-8222-222222222222'
  it('captures only safe writes and keeps extra-root identity', async () => {
    const run = startCliWork('durable-files', 'codex', 'original-set')
    run.activity({ kind: 'file', label: 'Reading a file', path: 'source.md' })
    run.activity({ kind: 'edit', label: 'Editing a file', path: 'report.md' })
    run.activity({ kind: 'file', label: 'Writing a file', path: 'report.md', ...{ rootIndex: 1 } })
    run.activity({ kind: 'edit', label: 'Editing a file', path: '../outside.md' })
    run.finish('done')
    const boardFolders = vi.fn().mockResolvedValue({ workspaceId: 'original-set', folders: [{ id: primary }, { id: extra }] })
    vi.stubGlobal('window', { eidoWorkspaces: { boardFolders } })
    expect(await captureCliWorkFiles('durable-files', 'board')).toEqual([{ folderId: primary, path: 'report.md' }, { folderId: extra, path: 'report.md' }])
    boardFolders.mockResolvedValue({ workspaceId: 'changed-set', folders: [{ id: primary }, { id: extra }] })
    expect(await captureCliWorkFiles('durable-files', 'board')).toEqual([])
  })

  it('never reports a file in a read-only folder as made, and files work without an editable folder under the Board', async () => {
    const run = startCliWork('read-only-files', 'codex', 'set')
    run.activity({ kind: 'edit', label: 'Editing a file', path: 'report.md' })
    run.activity({ kind: 'edit', label: 'Editing a file', path: 'refused.md', rootIndex: 1 })
    run.finish('done')
    const boardFolders = vi.fn().mockResolvedValue({ workspaceId: 'set', folders: [{ id: primary }, { id: extra, readOnly: true }] })
    vi.stubGlobal('window', { eidoWorkspaces: { boardFolders } })
    expect(await captureCliWorkFiles('read-only-files', 'board')).toEqual([{ folderId: primary, path: 'report.md' }])
    boardFolders.mockResolvedValue({ workspaceId: 'set', folders: [{ id: extra, readOnly: true }] })
    expect(await captureCliWorkFiles('read-only-files', 'board')).toEqual([{ folderId: BOARD_FILES_ID, path: 'report.md' }])
  })

  it('uses stable folder identity after promotion and rejects removed or copied Board grants', async () => {
    const preview = vi.fn().mockResolvedValue({ kind: 'text', name: 'report.md', content: 'correct root' })
    const boardFolders = vi.fn().mockResolvedValue({ workspaceId: 'promoted-set', folders: [{ id: extra }] })
    vi.stubGlobal('window', { eidoWorkspaces: { preview, boardFolders } })
    const reference = { folderId: extra, path: 'report.md' }
    await previewCliWorkFile('board', reference)
    expect(preview).toHaveBeenCalledWith('promoted-set', 'report.md', extra)
    preview.mockClear()
    expect(await previewCliWorkFile('board', { folderId: primary, path: 'report.md' })).toBeNull()
    boardFolders.mockResolvedValue({ folders: [] })
    expect(await previewCliWorkFile('copied-board', reference)).toBeNull()
    expect(preview).not.toHaveBeenCalled()
  })

  it('rejects injected absolute paths, traversal, invalid folder IDs and control text', () => {
    const invalid = ['/tmp/report.md', '../report.md', 'dir/../report.md', 'C:/report.md', 'dir\\report.md', 'report\n.md']
    expect(validCliWorkFileReferences(invalid.map(path => ({ folderId: primary, path })))).toEqual([])
    expect(validCliWorkFileReferences([{ folderId: 'a-folder-path', path: 'report.md' }])).toEqual([])
  })
})
