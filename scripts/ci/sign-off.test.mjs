import assert from 'node:assert/strict'
import test from 'node:test'
import { missingSignOff } from './sign-off.mjs'

const commit = (message, email = 'ada@example.com') => ({ id: 'a'.repeat(40), email, message })

test('a commit needs a sign-off with the address of its author', () => {
  assert.deepEqual(missingSignOff([commit('Fix it\n\nSigned-off-by: Ada <ada@example.com>\n')]), [])
  assert.deepEqual(missingSignOff([commit('Fix it\n\nSigned-off-by: Ada <Ada@Example.com>\n')]), [])
  assert.equal(missingSignOff([commit('Fix it')]).length, 1)
  assert.equal(missingSignOff([commit('Fix it\n\nSigned-off-by: Bob <bob@example.com>')]).length, 1)
  assert.equal(missingSignOff([commit('Fix it, Signed-off-by: Ada <ada@example.com>')]).length, 1)
})

test('Dependabot needs no matching sign-off for its own commits in its own pull request', () => {
  const address = '49699333+dependabot[bot]@users.noreply.github.com'
  const own = commit('Bump a package\n\nSigned-off-by: dependabot[bot] <support@example.com>', address)
  assert.deepEqual(missingSignOff([own], 'dependabot[bot]'), [])
  assert.equal(missingSignOff([own], 'someone').length, 1)
  assert.equal(missingSignOff([own]).length, 1)
  assert.equal(missingSignOff([own, commit('Add more')], 'dependabot[bot]').length, 1)
})
