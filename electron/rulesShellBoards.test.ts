import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { useProfile020, type OpenedProfile } from './fixtures/profile020'

const window = vi.hoisted(() => ({ canHold: undefined as number | undefined }))

vi.mock('../src/persistence/profileGuiSaveScheduler', async (original) => {
  const actual = await original<typeof import('../src/persistence/profileGuiSaveScheduler')>()
  return { ...actual, get PROFILE_GUI_CAPTURE_MAX_BYTES() { return window.canHold ?? actual.PROFILE_GUI_CAPTURE_MAX_BYTES } }
})

const { filesFrom020, open } = useProfile020()

async function addBoards(eido: OpenedProfile, root: string, expectedRevision: number) {
  await eido.ok('import-idea-closure', {
    request: {
      version: 1, operationId: 'add', idempotencyKey: 'add', expectedRevision,
    },
    sourcePath: path.join(root, 'backup.zip'),
  } as never)
}

it('adds every Board of a backup file and opens the one that was open in it', async () => {
  const root = filesFrom020()
  const eido = await open(root)
  const before = await eido.hydrate()
  await addBoards(eido, root, before.revision)

  const after = await eido.hydrate()
  const names = before.ideas.map(({ name }) => name)
  const opened = (snapshot: typeof after) => snapshot.ideas.find(({ id }) => id === snapshot.activeIdeaId)!
  expect(names.length).toBeGreaterThan(1)
  expect(opened(before).name).not.toBe(names.at(-1))
  expect(after.ideas.map(({ name }) => name).sort()).toEqual([...names, ...names].sort())
  expect(after.activeIdeaId).not.toBe(before.activeIdeaId)
  expect(opened(after).name).toBe(opened(before).name)
})

it('adds no Board at all when the result would be too large for the window to open', async () => {
  const root = filesFrom020()
  const eido = await open(root)
  const before = await eido.hydrate()
  window.canHold = Buffer.byteLength(JSON.stringify(before)) + 1_000
  try {
    await expect(addBoards(eido, root, before.revision)).rejects.toThrow('idea-remap-too-large')
  } finally { window.canHold = undefined }

  expect(await eido.hydrate()).toEqual(before)
})
