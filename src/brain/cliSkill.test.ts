import { describe, expect, it } from 'vitest'
import { cliSkillQuery, completeCliSkill, parseCliSkill, searchCliSkills } from './cliSkill'

describe('explicit CLI skill commands', () => {
  it('reads a leading command while keeping multiline arguments as one task', () => {
    expect(parseCliSkill('  /review:changes Inspect the patch.\nKeep the API stable.  ')).toEqual({
      name: 'review:changes',
      args: 'Inspect the patch.\nKeep the API stable.',
    })
    expect(parseCliSkill('/build-ui')).toEqual({ name: 'build-ui', args: '' })
    expect(parseCliSkill('/team.review')).toEqual({ name: 'team.review', args: '' })
  })

  it.each([
    '',
    '/',
    'Use /review on these changes.',
    '/tmp/file.md',
    '/_private',
    `/a${'b'.repeat(128)}`,
  ])('leaves ordinary prose and invalid command tokens untouched: %s', (text) => {
    expect(parseCliSkill(text)).toBeUndefined()
  })

  it('completes a command token without losing existing task arguments', () => {
    expect(completeCliSkill('/rev Keep this instruction.\nAnd this one.', 'review')).toBe(
      '/review Keep this instruction.\nAnd this one.',
    )
    expect(completeCliSkill('Explain these results.', 'review')).toBe('/review Explain these results.')
    expect(completeCliSkill('/', 'review')).toBe('/review ')
    expect(completeCliSkill('', 'review')).toBe('/review ')
    expect(completeCliSkill('  /rev  Keep this.\n', 'review')).toBe('  /review  Keep this.\n')
  })

  it('does not insert an invalid installed skill name into the draft', () => {
    expect(completeCliSkill('Keep my task.', '../review')).toBe('Keep my task.')
  })
})


describe('inline skill search', () => {
  it('only offers the leading token at the caret and preserves argument text', () => {
    expect(cliSkillQuery('/rev')).toBe('rev')
    expect(cliSkillQuery('/rev Keep this', 4)).toBe('rev')
    expect(cliSkillQuery('/rev Keep this')).toBeUndefined()
    expect(cliSkillQuery('A /review')).toBeUndefined()
    expect(cliSkillQuery('/tmp/file')).toBeUndefined()
    expect(cliSkillQuery(' /', 0)).toBeUndefined()
  })

  it('ranks exact, prefix, boundary, description and fuzzy matches deterministically', () => {
    const names = ['preview', 'review-ui', 'review', 'code-review', 'other', 'revise-work']
    const rows = names.map((name) => ({ name, description: name === 'other' ? 'review the document' : '' }))
    expect(searchCliSkills(rows, 'review').map(({ name }) => name)).toEqual([
      'review', 'review-ui', 'code-review', 'preview', 'other', 'revise-work',
    ])
    expect(searchCliSkills(rows, '')).toEqual(rows)
    expect(searchCliSkills(rows, '/skills')).toEqual(rows)
  })
})
