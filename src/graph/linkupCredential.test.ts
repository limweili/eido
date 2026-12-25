// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hasLinkupKey, linkupKeyOf, useGraph } from './store'
import { loadLinkupCredential } from './apiCredential'
import { KEYCHAIN_CREDENTIALS } from '../../electron/keychainBridgeContract'

describe('asking whether reach can run through Linkup', () => {
  it('answers no for a Profile that has never held one', () => {
    expect(hasLinkupKey({})).toBe(false)
    expect(hasLinkupKey({ linkupKey: '' })).toBe(false)
    expect(linkupKeyOf({})).toBe('')
  })

  it('ignores a key that is only whitespace, because a user pasting badly is not a user with a key', () => {
    expect(hasLinkupKey({ linkupKey: '   ' })).toBe(false)
    expect(linkupKeyOf({ linkupKey: '  abc  ' })).toBe('abc')
  })

  it('answers yes once one is stored', () => {
    expect(hasLinkupKey({ linkupKey: 'lk-live' })).toBe(true)
  })
})

describe('where the key lives', () => {
  it('is addressable as its own slot, beside the provider key rather than instead of it', () => {
    expect(KEYCHAIN_CREDENTIALS).toContain('linkup')
    expect(KEYCHAIN_CREDENTIALS).toContain('openrouter')
  })

})

describe('loading it at startup', () => {
  it('is empty without a protected store, which is every non-packaged Profile', async () => {
    await expect(loadLinkupCredential({})).resolves.toEqual({ apiKey: '', locked: false })
  })

  it('reads its own slot and nothing else', async () => {
    const get = vi.fn().mockResolvedValue({ ok: true, value: { apiKey: 'lk-stored' } })
    const bridge = { get, set: vi.fn(), clear: vi.fn(), migrateLegacy: vi.fn() }

    await expect(loadLinkupCredential({ bridge: bridge as never })).resolves.toEqual({
      apiKey: 'lk-stored',
      locked: false,
    })
    expect(get).toHaveBeenCalledWith('linkup')
  })

  it('opens the Board anyway when the protected store will not answer', async () => {
    const bridge = {
      get: vi.fn().mockRejectedValue(new Error('keychain locked')),
      set: vi.fn(),
      clear: vi.fn(),
      migrateLegacy: vi.fn(),
    }

    await expect(loadLinkupCredential({ bridge: bridge as never })).resolves.toEqual({
      apiKey: '',
      locked: true,
    })
  })

  it('separates a key it cannot open from a Profile that never held one', async () => {
    const absent = {
      get: vi.fn().mockResolvedValue({ ok: true, value: { apiKey: '' } }),
      set: vi.fn(),
      clear: vi.fn(),
      migrateLegacy: vi.fn(),
    }
    await expect(loadLinkupCredential({ bridge: absent as never })).resolves.toEqual({
      apiKey: '',
      locked: false,
    })

    const locked = {
      get: vi.fn().mockResolvedValue({ ok: false, code: 'locked' }),
      set: vi.fn(),
      clear: vi.fn(),
      migrateLegacy: vi.fn(),
    }
    await expect(loadLinkupCredential({ bridge: locked as never })).resolves.toEqual({
      apiKey: '',
      locked: true,
    })
  })
})

describe('saving it', () => {
  beforeEach(() => {
    useGraph.setState((state) => ({ settings: { ...state.settings, linkupKey: '' } }))
  })

  it('writes through to the store at once, so a Card on screen changes without a restart', async () => {
    await useGraph.getState().setLinkupKey('lk-live')

    expect(hasLinkupKey(useGraph.getState().settings)).toBe(true)
  })

  it('clears back to the supported empty state', async () => {
    await useGraph.getState().setLinkupKey('lk-live')
    await useGraph.getState().setLinkupKey('')

    expect(hasLinkupKey(useGraph.getState().settings)).toBe(false)
  })

  it('leaves the provider key alone', async () => {
    useGraph.setState((state) => ({ settings: { ...state.settings, apiKey: 'sk-or-kept' } }))

    await useGraph.getState().setLinkupKey('lk-live')

    expect(useGraph.getState().settings.apiKey).toBe('sk-or-kept')
  })
})

describe('the depth menu learns the key exists', () => {
  beforeEach(() => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, linkupKey: '' },
      linkupKeyPresent: false,
    }))
  })

  it('is false with no key, and true the moment one is saved', async () => {
    expect(useGraph.getState().linkupKeyPresent).toBe(false)

    await useGraph.getState().setLinkupKey('lk_a_real_looking_key')

    expect(useGraph.getState().linkupKeyPresent).toBe(true)
  })

  it('goes false again when the key is cleared, so the menu leaves with it', async () => {
    await useGraph.getState().setLinkupKey('lk_a_real_looking_key')

    await useGraph.getState().setLinkupKey('')

    expect(useGraph.getState().linkupKeyPresent).toBe(false)
  })

  it('does not count whitespace as a key', async () => {
    await useGraph.getState().setLinkupKey('   ')

    expect(useGraph.getState().linkupKeyPresent).toBe(false)
  })
})
