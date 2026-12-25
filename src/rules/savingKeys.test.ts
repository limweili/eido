import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetGraphPersistenceForTests, useGraph } from '../graph/store'

const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

beforeEach(() => {
  resetGraphPersistenceForTests()
  vi.stubGlobal('localStorage', storage)
  useGraph.setState({ apiKeyLocked: false, linkupKeyLocked: false })
})

afterEach(() => {
  resetGraphPersistenceForTests()
  vi.unstubAllGlobals()
})

it('keeps saying that the other key is locked after one key is saved', async () => {
  useGraph.setState({ apiKeyLocked: true, linkupKeyLocked: true })
  await useGraph.getState().setApiKey('synthetic-openrouter-key')
  expect(useGraph.getState()).toMatchObject({ apiKeyLocked: false, linkupKeyLocked: true })

  useGraph.setState({ apiKeyLocked: true, linkupKeyLocked: true })
  await useGraph.getState().setLinkupKey('synthetic-linkup-key')
  expect(useGraph.getState()).toMatchObject({ apiKeyLocked: true, linkupKeyLocked: false })
})
