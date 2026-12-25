import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import vm from 'node:vm'

import { createWindowsProfileMcpRelaySource } from '../electron/profile-mcp-sea-after-pack.mjs'

const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')

test('the Windows relay gives Eido only the folders it needs, never keys or Node options', async () => {
  const require = createRequire(import.meta.url)
  let given
  const relayProcess = {
    argv: ['relay', 'relay', '--eido-profile-mcp'],
    execPath: 'C:\\Eido\\eido-profile-mcp.exe',
    env: {
      AppData: 'C:\\person\\roaming',
      TEMP: 'C:\\person\\temp',
      NODE_OPTIONS: '--require C:\\other.js',
      ELECTRON_RUN_AS_NODE: '1',
      OPENROUTER_API_KEY: 'synthetic-key',
    },
    stderr: { write() {} },
  }
  vm.runInNewContext(createWindowsProfileMcpRelaySource('Eido.exe'), {
    process: relayProcess,
    require: (name) => (name === 'node:child_process'
      ? {
          spawn(_file, _arguments, options) {
            given = { ...options.env }
            return { stdio: [], kill() {} }
          },
        }
      : require(name)),
  })
  await new Promise((resolve) => { setImmediate(resolve) })
  assert.deepEqual(given, { APPDATA: 'C:\\person\\roaming', TEMP: 'C:\\person\\temp' })
})

test('the packaged command line tools ignore Node options from the computer they run on', () => {
  const settings = read('scripts/electron/profile-mcp-sea-after-pack.mjs').match(/execArgvExtension:\s*'(\w+)'/g)
  assert.deepEqual(settings, ["execArgvExtension: 'none'"])
})

test('on a Mac both ends of the live connection refuse another user of the computer', () => {
  const source = read('native/profile-live-gateway/transport_macos.c')
  for (const [name, socket] of [
    ['eido_transport_connect_verified', 'socket_handle'],
    ['eido_transport_accept_verified', 'accepted'],
  ]) {
    const start = source.indexOf(`${name}(`)
    const body = source.slice(start, source.indexOf('\n}', start)).replace(/\s+/g, ' ')
    assert.ok(body.includes(
      `if (getpeereid(${socket}, &peer_user, &peer_group) != 0 || peer_user != geteuid()) `
      + `{ close(${socket}); return EIDO_TRANSPORT_PEER_REJECTED; }`,
    ), name)
  }
})
