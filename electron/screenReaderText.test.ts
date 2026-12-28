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

  const selector = insertCSS.mock.calls[0][0].split(' {')[0]
  expect(readFileSync(path.resolve('src/styles/128-cli-preview.css'), 'utf8')).toContain(selector + ' { content-visibility: auto; }')
})
