import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { drawAllTextForScreenReaders } from './screenReaderText'

it('draws all of a long text while a screen reader is on, also after a reload', () => {
  const state = { on: false, destroyed: false }
  const app = Object.assign(new EventEmitter(), { isAccessibilitySupportEnabled: () => state.on })
  const insertCSS = vi.fn(async (_css: string) => 'key')
  const page = Object.assign(new EventEmitter(), { insertCSS, isDestroyed: () => state.destroyed })
  drawAllTextForScreenReaders(app as never, page as never)

  page.emit('dom-ready')
  expect(insertCSS).not.toHaveBeenCalled()
  state.on = true
  app.emit('accessibility-support-changed')
  expect(insertCSS).toHaveBeenCalledTimes(1)
  page.emit('dom-ready')
  expect(insertCSS).toHaveBeenCalledTimes(2)
  state.destroyed = true
  app.emit('accessibility-support-changed')
  expect(insertCSS).toHaveBeenCalledTimes(2)

  const [selector, rule] = insertCSS.mock.calls[0][0].split(' {')
  expect(rule).toBe(' content-visibility: visible !important; }')
  expect(readFileSync(path.resolve('src/styles/128-cli-preview.css'), 'utf8')).toContain(selector + ' { content-visibility: auto; }')
})

it('starts where Electron cannot tell whether a screen reader is on', () => {
  const page = Object.assign(new EventEmitter(), { insertCSS: vi.fn(), isDestroyed: () => false })
  drawAllTextForScreenReaders(new EventEmitter() as never, page as never)
  expect(() => page.emit('dom-ready')).not.toThrow()
  expect(page.insertCSS).not.toHaveBeenCalled()
})

it('is on for the window of Eido', () => {
  const main = readFileSync(path.resolve('electron/main.ts'), 'utf8')
  expect(main).toMatch(/mainWindow = window\r?\n +drawAllTextForScreenReaders\(app, window\.webContents\)/)
})
