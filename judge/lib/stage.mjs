import { cpSync, existsSync, linkSync, mkdirSync, copyFileSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const HELPER = process.platform === 'win32' ? 'eido-profile-live-gateway-helper.exe' : 'eido-profile-live-gateway-helper'
const NODE_ENTRIES = ['main.cjs', 'profile-utility.cjs', 'eido-cli-sea.cjs']

export const electronPath = require('electron')

function link(from, to) {
  try { linkSync(from, to) } catch { copyFileSync(from, to) }
}

export function stageApp(target, home, { state, helperFrom }) {
  const app = path.join(home, 'host', 'resources', 'app')
  mkdirSync(app, { recursive: true })
  for (const name of ['dist', 'dist-electron']) cpSync(path.join(target, name), path.join(app, name), { recursive: true, filter: (from) => !from.endsWith('.map') })
  const manifest = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8'))
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'eido', version: '0.3.0', main: 'dist-electron/main.cjs', license: manifest.license, dependencies: {} }))
  copyFileSync(path.join(import.meta.dirname, 'shim-node.cjs'), path.join(app, 'dist-electron', 'judge-shim.cjs'))
  writeFileSync(path.join(app, 'dist-electron', 'judge-state-path'), state)
  const helper = path.join(app, 'dist-electron', HELPER)
  if (!existsSync(helper) && helperFrom) copyFileSync(path.join(helperFrom, 'dist-electron', HELPER), helper)
  for (const name of NODE_ENTRIES) {
    const file = path.join(app, 'dist-electron', name)
    writeFileSync(file, `require('./judge-shim.cjs');${readFileSync(file, 'utf8')}`)
  }
  copyFileSync(path.join(import.meta.dirname, 'shim-renderer.js'), path.join(app, 'dist', 'judge-shim.js'))
  const index = path.join(app, 'dist', 'index.html')
  const html = readFileSync(index, 'utf8').replaceAll('\r\n', '\n')
  const staged = html.replace(/<head>/i, '<head><script src="/judge-state.js"></script><script src="/judge-shim.js"></script>')
  if (staged === html) throw new Error('The app page has no <head> to stage')
  writeFileSync(index, staged)
  return app
}

export function stageHeadlessHost(home) {
  const host = path.join(home, 'host')
  const dist = path.dirname(electronPath)
  if (process.platform !== 'win32') throw new Error('The headless host is staged on Windows only')
  for (const entry of readdirSync(dist, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === 'locales') cpSync(path.join(dist, entry.name), path.join(host, entry.name), { recursive: true })
    } else {
      const to = path.join(host, entry.name === 'electron.exe' ? 'Eido.exe' : entry.name)
      if (!existsSync(to)) link(path.join(dist, entry.name), to)
    }
  }
  const bin = path.join(host, 'resources', 'bin')
  mkdirSync(bin, { recursive: true })
  const helper = path.join(host, 'resources', 'app', 'dist-electron', HELPER)
  if (existsSync(helper)) copyFileSync(helper, path.join(bin, HELPER))
  return path.join(bin, 'eido.exe')
}
