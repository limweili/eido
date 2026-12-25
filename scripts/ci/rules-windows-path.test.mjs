import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const installer = readFileSync(new URL('../../build/eido-path.nsh', import.meta.url), 'utf8')
const install = readMacro('customInstall')
const uninstall = readMacro('customUnInstall')
const home = 'C:\\Users\\name\\AppData\\Local\\Programs\\Eido'
const eidoEntry = `${home}\\resources\\bin`
const otherEntries = 'C:\\Tools;%USERPROFILE%\\scripts'

function readMacro(name) {
  const body = installer.replaceAll('\r\n', '\n').match(new RegExp(`!macro ${name}\\n([\\s\\S]*?)!macroend`))?.[1]
  assert.ok(body, `the installer has no ${name} macro`)
  return body.replaceAll('${PRODUCT_NAME}', 'Eido').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith(';'))
}

function run(lines, computer, instdir = home) {
  const next = structuredClone(computer)
  const memory = { $INSTDIR: instdir, '${PRODUCT_NAME}': 'Eido' }
  const registry = (word, name) => {
    const key = read(word)
    if (key === 'Environment' && name === 'Path') return 'path'
    if (key === 'Software\\Eido' && name === 'CliPathEntryOwner') return 'owner'
    throw new Error(`the installer touches an unexpected registry value: ${key} ${name}`)
  }
  const steps = lines.map((line) => line.match(/"[^"]*"|\S+/g).map((word) => word.replace(/^"|"$/g, '')))
  const read = (word) => word.replace(/\$(?:INSTDIR|\d|\{PRODUCT_NAME\})/g, (name) => memory[name] ?? '')
  const labels = new Map(steps.flatMap(([word], index) => (word.endsWith(':') ? [[word.slice(0, -1), index]] : [])))
  const jump = (target, index) => {
    if (target === undefined || target === '0') return index + 1
    if (/^\+\d+$/.test(target)) return index + Number(target)
    assert.ok(labels.has(target), `the installer jumps to a missing label: ${target}`)
    return labels.get(target)
  }
  let index = 0
  for (let count = 0; index < steps.length; count += 1) {
    assert.ok(count < 200, 'the installer macro never ends')
    const [command, ...words] = steps[index]
    const current = index
    index += 1
    if (command.endsWith(':') || command === 'SendMessage') continue
    if (command === 'StrCpy') {
      const text = read(words[1])
      const length = words[2] ? Number(read(words[2])) : text.length
      memory[words[0]] = text.slice(Number(words[3] ?? 0)).slice(0, length)
    } else if (command === 'StrLen') memory[words[0]] = String(read(words[1]).length)
    else if (command === 'IntOp') memory[words[0]] = String(Number(read(words[1])) - Number(words[3]))
    else if (command === '${StrRep}' || command === '${UnStrRep}') {
      memory[words[0]] = read(words[1]).split(read(words[2])).join(read(words[3]))
    } else if (command === '${StrStr}') {
      const text = read(words[1])
      const at = text.toLowerCase().indexOf(read(words[2]).toLowerCase())
      memory[words[0]] = at < 0 ? '' : text.slice(at)
    } else if (command === 'ReadRegStr') memory[words[0]] = next[registry(words[2], words[3])]
    else if (command === 'WriteRegStr' || command === 'WriteRegExpandStr') {
      next[registry(words[1], words[2])] = read(words[3])
    } else if (command === 'DeleteRegValue') next[registry(words[1], words[2])] = ''
    else if (command === 'Goto') index = jump(words[0], current)
    else if (command === 'StrCmp') {
      const same = read(words[0]).toLowerCase() === read(words[1]).toLowerCase()
      index = jump(words[same ? 2 : 3], current)
    } else throw new Error(`this test does not know the installer command ${command}`)
  }
  return next
}

test('install adds the Eido command to PATH and uninstall takes back only that entry', () => {
  for (const path of ['', otherEntries]) {
    const installed = run(install, { path, owner: '' })
    assert.deepEqual(installed, { path: path ? `${path};${eidoEntry}` : eidoEntry, owner: eidoEntry })
    assert.deepEqual(run(uninstall, installed), { path, owner: '' })
  }
})

test('a PATH entry the person added survives install and uninstall', () => {
  const own = { path: `${eidoEntry};${otherEntries}`, owner: '' }
  const installed = run(install, own)
  assert.deepEqual(installed, own)
  assert.deepEqual(run(uninstall, installed), own)
})

test('an upgrade keeps ownership, so a later uninstall still cleans up', () => {
  const installed = run(install, { path: otherEntries, owner: '' })
  const upgraded = run(install, installed)
  assert.deepEqual(upgraded, installed)
  assert.deepEqual(run(uninstall, upgraded), { path: otherEntries, owner: '' })
})

test('install in a new folder retires only the entry Eido owned in the old one', () => {
  const oldEntry = 'D:\\Eido\\resources\\bin'
  assert.deepEqual(
    run(install, { path: `C:\\Tools;${oldEntry};D:\\Eido\\mine`, owner: oldEntry }),
    { path: `C:\\Tools;D:\\Eido\\mine;${eidoEntry}`, owner: eidoEntry },
  )
})
