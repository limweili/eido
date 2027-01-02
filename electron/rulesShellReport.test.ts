import { expect, it, vi } from 'vitest'
import { createLivePages } from './livePages'

it('runs a report where its scripts cannot show a message to the person', async () => {
  const pages = createLivePages({
    session: {
      on: vi.fn(), enableNetworkEmulation: vi.fn(), setProxy: async () => undefined, clearStorageData: async () => undefined, setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(), protocol: { handle: vi.fn() }, webRequest: { onBeforeRequest: vi.fn() },
    },
    confirmOpenLink: async () => false, openExternal: async () => undefined, processes: () => [],
  })
  const on = vi.fn()
  pages.guard({ on, sendInputEvent: vi.fn() })
  const src = await pages.show('<script>alert("Sign in again")</script>')
  const preferences = {}
  on.mock.calls.find(([event]) => event === 'will-attach-webview')![1]({ preventDefault: vi.fn() }, preferences, { partition: 'report-page', src })

  expect(preferences).toMatchObject({ disableDialogs: true })
})
