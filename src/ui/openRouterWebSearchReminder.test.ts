// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest'
import { DEVICE_SETTINGS_STORAGE_KEY } from './theme'
import {
  loadOpenRouterWebSearchReminderDismissed,
  OPENROUTER_WEB_SEARCH_REMINDER_FIELD,
  setOpenRouterWebSearchReminderDismissed,
} from './openRouterWebSearchReminder'

afterEach(() => {
  window.localStorage.clear()
})

describe('OpenRouter web search reminder preference', () => {
  it('defaults to false and round-trips beside other device settings', () => {
    window.localStorage.setItem(DEVICE_SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
    expect(loadOpenRouterWebSearchReminderDismissed()).toBe(false)

    expect(setOpenRouterWebSearchReminderDismissed(true)).toBe(true)
    expect(loadOpenRouterWebSearchReminderDismissed()).toBe(true)
    const saved = JSON.parse(
      window.localStorage.getItem(DEVICE_SETTINGS_STORAGE_KEY) ?? '{}',
    ) as Record<string, unknown>
    expect(saved).toMatchObject({
      theme: 'dark',
      [OPENROUTER_WEB_SEARCH_REMINDER_FIELD]: true,
    })

    expect(setOpenRouterWebSearchReminderDismissed(false)).toBe(true)
    expect(loadOpenRouterWebSearchReminderDismissed()).toBe(false)
  })

  it('normalizes invalid or corrupt stored values to false without throwing', () => {
    window.localStorage.setItem(DEVICE_SETTINGS_STORAGE_KEY, '{not-json')
    expect(loadOpenRouterWebSearchReminderDismissed()).toBe(false)

    window.localStorage.setItem(
      DEVICE_SETTINGS_STORAGE_KEY,
      JSON.stringify({ [OPENROUTER_WEB_SEARCH_REMINDER_FIELD]: 'yes' }),
    )
    expect(loadOpenRouterWebSearchReminderDismissed()).toBe(false)
  })
})
