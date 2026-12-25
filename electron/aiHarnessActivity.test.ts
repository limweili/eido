import { describe, expect, it } from 'vitest'
import { AI_HARNESS_DETAIL_MAX, assertAiHarnessEvent } from './aiHarnessBridgeContract'
import { activityDetail, activityForTool, progressActivity, relativeHarnessPath } from './aiHarnessActivity'

describe('native CLI activity boundary', () => {
  it('shows what a step is about, without its other inputs or its output', () => {
    expect(activityForTool('Bash', { command: 'npm test', token: 'private' }, '/project')).toEqual({ kind: 'command', label: 'Running a command', detail: 'npm test' })
    expect(activityForTool('WebSearch', { query: 'launch news', result: 'private' }, '/project')).toEqual({ kind: 'search', label: 'Searching the web', detail: 'launch news' })
    expect(activityForTool('WebFetch', { url: 'https://user:pass@example.com/news/?key=private' })).toEqual({ kind: 'search', label: 'Reading a web page', detail: 'example.com/news' })
    expect(activityForTool('mcp__calendar__list_events', { result: 'private' }, '/project')).toEqual({ kind: 'tool', label: 'Using a tool', detail: 'calendar · list events' })
  })

  it('shows only the first line of a script, which can hold a whole file', () => {
    expect(activityForTool('Bash', { command: 'cat > page.html <<EOF\n<p>private</p>\nEOF' }).detail).toBe('cat > page.html <<EOF …')
  })

  it.each([
    'curl -H "Authorization: Bearer abcdef123456" https://example.com', 'API_KEY=hidden-value npm test',
    'tool --token hidden-value run', 'export OPENAI_API_KEY="hidden-value"', 'git clone https://me:hidden-value@example.com/x.git',
    'echo sk-abcdefghijklmnop', 'echo ghp_abcdefghijklmnop',
  ])('hides keys in %s', (command) => {
    const { detail } = activityForTool('Bash', { command })
    expect(detail).toContain('•••')
    expect(detail).not.toMatch(/hidden-value|abcdef/)
  })

  it('bounds long text, and keeps the newest part of what an AI is writing', () => {
    expect(activityDetail('a'.repeat(9000))).toHaveLength(500)
    const { detail } = progressActivity('old ' + 'x'.repeat(50_000) + ' newest')!
    expect(Buffer.byteLength(detail!)).toBeLessThanOrEqual(AI_HARNESS_DETAIL_MAX)
    expect(detail).toMatch(/^….* newest$/)
    for (const letter of ['x', 'é', '報', '😀']) for (const lead of ['', 'a', 'ab']) {
      const activity = progressActivity(letter.repeat(9000) + lead)!
      expect(activity.detail).not.toContain('\ufffd')
      expect(assertAiHarnessEvent({ version: 1, requestId: 'r1', kind: 'activity', activity })).toMatchObject({ activity })
    }
    expect(progressActivity(' \n ')).toBeUndefined()
    expect(activityDetail('one\u202etwo\u0007')).toBe('onetwo')
  })

  it('shortens progress text that has few letters but too many bytes', () => {
    const activity = progressActivity('報'.repeat(4000) + ' newest')!
    expect(Buffer.byteLength(activity.detail!)).toBeLessThanOrEqual(AI_HARNESS_DETAIL_MAX)
    expect(activity.detail).toMatch(/^…報+ newest$/)
    expect(assertAiHarnessEvent({ version: 1, requestId: 'r1', kind: 'activity', activity })).toMatchObject({ activity })
  })

  it('adds only a workspace-relative file reference for file operations', () => {
    expect(activityForTool('Edit', { file_path: '/project/report.md', old_string: 'private old text', new_string: 'private new text' }, '/project')).toEqual({ kind: 'edit', label: 'Editing a file', path: 'report.md' })
    expect(activityForTool('Read', { file_path: '/outside/private.txt' }, '/project')).toEqual({ kind: 'file', label: 'Reading a file' })
    expect(activityForTool('write_file', { Path: '/project/report.md', contents: 'private report' }, '/project')).toEqual({ kind: 'file', label: 'Writing a file', path: 'report.md' })
    expect(activityForTool('Read', { file_path: '/project/report.md' })).toEqual({ kind: 'file', label: 'Reading a file' })
  })

  it('uses the same byte bound as the renderer contract for Unicode paths', () => {
    expect(relativeHarnessPath('報'.repeat(180) + '.md', '/project')).toBeUndefined()
  })

  it('names extra-root files using only the run root index and a relative path', () => {
    const roots = ['/primary', '/private/extra root']
    expect(activityForTool('Edit', { path: '/private/extra root/report.md' }, roots)).toEqual({ kind: 'edit', label: 'Editing a file', path: 'report.md', rootIndex: 1 })
    expect(activityForTool('Read', { path: 'report.md' }, roots)).toEqual({ kind: 'file', label: 'Reading a file', path: 'report.md' })
    expect(activityForTool('Read', { path: '../extra root/report.md' }, roots)).toEqual({ kind: 'file', label: 'Reading a file' })
    expect(activityForTool('Read', { path: '/private/unselected/report.md' }, roots)).toEqual({ kind: 'file', label: 'Reading a file' })
  })

  it.each(['../private', '/outside/private', 'https://example.test/?token=secret', 'file:///outside/private', 'report\nsecret', 'report\u202esecret'])('refuses unsafe path %s', (candidate) => {
    expect(relativeHarnessPath(candidate, '/project')).toBeUndefined()
  })
})
