import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { findNoticeProblems } from '../release/third-party-notices.mjs'

const read = (file) => readFileSync(path.join(import.meta.dirname, '..', '..', file), 'utf8')
const lock = JSON.parse(read('package-lock.json'))
const notices = read('release/packaged/THIRD_PARTY_NOTICES.txt')

test('the notices list each package that ships with the app', () => {
  assert.deepEqual(findNoticeProblems(lock, notices), [], 'Run npm ci, then node scripts/release/generate-third-party-notices.mjs')
})

test('a new package, a new version and a missing file are found', () => {
  const line = '='.repeat(72)
  const listed = ['same 1.0.0 - MIT', 'changed 1.0.0 \u2014 MIT', 'Letters (font) - SIL Open Font License 1.1']
    .map((heading) => `${line}\n${heading}\n${line}\ntext\n`).join('\n')
  const packages = {
    '': { version: '0.0.0' },
    'node_modules/same': { version: '1.0.0' },
    'node_modules/changed': { version: '2.0.0' },
    'node_modules/same/node_modules/@scope/inner': { version: '3.0.0' },
    'node_modules/tool': { version: '4.0.0', dev: true },
  }
  const missing = ['changed 2.0.0 has no notice', '@scope/inner 3.0.0 has no notice']
  assert.deepEqual(findNoticeProblems({ packages }, listed), [...missing, 'changed 1.0.0 has a notice but is not in the lockfile'])
  assert.deepEqual(findNoticeProblems({ packages }, ''), ['same 1.0.0 has no notice', ...missing])
})
