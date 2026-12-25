import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  createUnsignedInstallerConfig,
  createUnsignedManifest,
  requireCompiler,
  requireInstallerTarget,
  UNSIGNED_IDENTITY,
  UNSIGNED_NOTICE,
} from '../electron/build-installer.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const config = createUnsignedInstallerConfig({ version: '1.2.3', output: '/tmp/output' })

test('an unsigned installer says so and never takes the name of the official Eido', () => {
  assert.equal(config.appId, 'dev.eido.unofficial')
  assert.equal(config.productName, 'Eido Unofficial')
  assert.match(config.artifactName, /Unofficial.*unsigned/)
  assert.equal(config.nsis.shortcutName, 'Eido Unofficial')
  assert.equal(config.nsis.uninstallDisplayName, 'Eido Unofficial 1.2.3 (unsigned)')
  assert.match(UNSIGNED_NOTICE, /unsigned and is not the official Eido/)
  const manifest = createUnsignedManifest({ name: 'eido', main: 'dist-electron/main.cjs', license: 'GPL-3.0-only' }, '1.2.3')
  assert.equal(manifest.name, UNSIGNED_IDENTITY.packageName)
  assert.notEqual(manifest.name, 'eido')
  assert.match(manifest.description, /unsigned build/)
  assert.throws(() => createUnsignedManifest({}, 'v1'), /version such as 1\.0\.0/)
})

test('an unsigned installer never looks for a signing identity', () => {
  assert.equal(config.forceCodeSigning, false)
  assert.equal(config.mac.identity, null)
  assert.equal(config.mac.notarize, false)
  assert.equal(config.dmg.sign, false)
  assert.equal(config.win.cscLink, '')
  assert.equal(config.win.signExecutable, false)
  assert.equal(config.afterSign, undefined)
})

test('an installer carries the licence and the notices', () => {
  assert.deepEqual(config.extraResources.map(({ to }) => to), ['THIRD_PARTY_NOTICES.txt', 'LICENSE'])
  for (const { from } of config.extraResources) assert.ok(readFileSync(from, 'utf8').length > 0)
})

test('the PATH entry of an installer is recorded under its own name', () => {
  assert.equal(config.nsis.include, path.join(root, 'build', 'eido-path.nsh'))
  const script = readFileSync(config.nsis.include, 'utf8')
  assert.equal(script.match(/"Software\\\$\{PRODUCT_NAME\}" "CliPathEntryOwner"/g)?.length, 6)
  assert.doesNotMatch(script, /"Software\\Eido"/)
})

test('installers are built only on the systems that they are for', () => {
  requireInstallerTarget('win32', 'x64')
  requireInstallerTarget('darwin', 'arm64')
  for (const [platform, arch] of [['linux', 'x64'], ['win32', 'arm64'], ['darwin', 'x64']]) {
    assert.throws(() => requireInstallerTarget(platform, arch), /Windows x64/)
  }
})

test('a missing C compiler is named before the build starts', () => {
  const environment = { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ComSpec: 'C:\\Windows\\System32\\cmd.exe' }
  const missing = () => ({ status: 1, stdout: '' })
  const present = (command) => ({ status: 0, stdout: command.endsWith('vswhere.exe') ? 'C:\\Tools\r\n' : 'PATH=a\r\nINCLUDE=b\r\nLIB=c\r\nVCToolsInstallDir=d\r\n' })
  assert.throws(() => requireCompiler({ platform: 'win32', environment, run: missing }), /Install Visual Studio Build Tools with "Desktop development with C\+\+".*discovery failed/)
  requireCompiler({ platform: 'win32', environment, run: present })
  assert.throws(() => requireCompiler({ platform: 'darwin', run: missing }), /xcode-select --install/)
  requireCompiler({ platform: 'darwin', run: present })
})
