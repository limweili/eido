import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'

const directory = new URL('../../.github/workflows/', import.meta.url)
const workflows = readdirSync(directory)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, source: readFileSync(new URL(name, directory), 'utf8').replaceAll('\r\n', '\n') }))

function shellLines(source) {
  const found = []
  let blockIndent = null
  for (const line of source.split('\n')) {
    const indent = line.length - line.trimStart().length
    if (blockIndent !== null && line.trim() && indent <= blockIndent) blockIndent = null
    if (blockIndent !== null) {
      found.push(line.trim())
      continue
    }
    const command = line.match(/^(\s*(?:- )?)run:\s*(.*)$/)
    if (!command) continue
    blockIndent = command[1].length
    found.push(command[2])
  }
  return found
}

test('no workflow pastes a value that others can write into a shell command', () => {
  assert.ok(workflows.length > 0)
  for (const { name, source } of workflows) {
    const lines = shellLines(source)
    assert.ok(lines.length > 0, `${name} has no shell line that this test can read`)
    for (const line of lines) {
      for (const [, value] of line.matchAll(/\$\{\{\s*(.*?)\s*\}\}/g)) {
        assert.match(value, /^(?:runner|matrix)\.\w+$/, `${name} must pass ${value} through env: ${line}`)
      }
    }
  }
})
