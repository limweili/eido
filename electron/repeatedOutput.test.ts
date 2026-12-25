import { describe, expect, it } from 'vitest'
import { createRepeatGuard } from './repeatedOutput'

function stopsAt(text: string, size = 20) {
  const repeats = createRepeatGuard()
  for (let at = 0; at < text.length; at += size) if (repeats(text.slice(at, at + size))) return at
  return -1
}

describe('createRepeatGuard', () => {
  it('stops one fragment repeated without end, soon after it starts', () => {
    const answer = 'Fresh checks confirm the story. '.repeat(3) + 'https://example.com/'
    for (const unit of ['GWpTIt3VUogS3cXZybmuF_JzqmPLf5R4a', 'I will check that now.\n', 'a']) {
      const at = stopsAt(answer + unit.repeat(Math.ceil(400_000 / unit.length)))
      expect(at).toBeGreaterThan(38_000)
      expect(at).toBeLessThan(46_000)
    }
  })

  it('leaves long answers with similar lines alone', () => {
    const rows = Array.from({ length: 4000 }, (_, i) => `| Row ${i} | ${i * 7} | ok |`).join('\n')
    const code = Array.from({ length: 2000 }, (_, i) => `  expect(value[${i}]).toBe(0)`).join('\n')
    expect(stopsAt(rows)).toBe(-1)
    expect(stopsAt(code)).toBe(-1)
    expect(stopsAt('0, '.repeat(3000) + 'done.\n' + rows)).toBe(-1)
    expect(stopsAt('|  |  |  |\n'.repeat(1500))).toBe(-1)
    expect(stopsAt("INSERT INTO seats VALUES ('open', 0);\n".repeat(400))).toBe(-1)
  })
})
