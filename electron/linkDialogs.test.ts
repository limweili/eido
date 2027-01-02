import type { BaseWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { confirmOpenLink } from './linkDialogs'

const ask = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ dialog: { showMessageBox: ask } }))

const question = (url: string) => confirmOpenLink({} as BaseWindow, url)

it('names the site in full and opens it only when the person chooses to', async () => {
  ask.mockResolvedValueOnce({ response: 1 }).mockResolvedValueOnce({ response: 0 })
  await expect(question('https://example.test/report?id=1')).resolves.toBe(true)
  await expect(question('https://example.test/')).resolves.toBe(false)
  const [, options] = ask.mock.calls[0]!
  expect(options).toMatchObject({ buttons: ['Cancel', 'Open in browser'], defaultId: 0, cancelId: 0, message: 'Open example.test in your browser?' })
  expect(options.detail).toContain('https://example.test/report?id=1')
})

it('says so when an address is too long to show', async () => {
  ask.mockResolvedValueOnce({ response: 0 })
  const url = 'https://example.test/?' + 'a'.repeat(5_000)
  await question(url)
  const { detail } = ask.mock.lastCall![1]
  expect(detail.length).toBeLessThan(700)
  expect(detail).toContain(url.length + ' characters')
})

it('refuses a site name that is longer than a real one can be', async () => {
  ask.mockClear()
  await expect(question('https://' + 'a.'.repeat(5_000) + 'test/')).resolves.toBe(false)
  expect(ask).not.toHaveBeenCalled()
})
