import { expect, it, vi } from 'vitest'
import { createReportPageRenderer } from './reportPageRenderer'

vi.mock('electron', () => ({ BrowserWindow: class {} }))

it('draws a report where its scripts cannot show a message to the person', async () => {
  const createWindow = vi.fn((_options: unknown): never => { throw new Error('No window in this test') })
  await createReportPageRenderer({ createWindow })('<script>alert("Sign in again")</script>')

  expect(createWindow.mock.calls[0]![0]).toMatchObject({ show: false, webPreferences: { disableDialogs: true } })
})
