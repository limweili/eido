import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PROFILE_ROOM_BYTES } from '../src/persistence/profileRoom'
import {
  agentAddsNote,
  agentEditsWhile,
  boardFile,
  agentEdits,
  eido,
  onEachProfileMessage,
  save,
  startAgainAfterRefusedSave,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

vi.mock('../src/persistence/profileRoom', async (original) => {
  const room = await original<typeof import('../src/persistence/profileRoom')>()
  return { ...room, PROFILE_ROOM_BYTES: { ...room.PROFILE_ROOM_BYTES } }
})

const { reasonsToClose } = useLiveEido()
const limits = PROFILE_ROOM_BYTES as { largeSave: number, anySave: number, opens: number }
const roomy = { ...limits }

const typeInFullProfile = () => {
  Object.assign(limits, { largeSave: 1, anySave: 1, opens: 1 })
  store().setCardText('first-note', 'Refused '.repeat(500))
}

beforeEach(() => { whenChoosingAnExportFile(async () => boardFile()) })
afterEach(() => { Object.assign(limits, roomy) })

const agentAddsNoteWhileTheUserTypes = () => agentEditsWhile(
  typeInFullProfile,
  'card', 'create', '--idea', 'first', '--kind', 'note', '--x', '4000', '--y', '0', '--body', 'Synthetic agent Note',
)

const expectRoomCanBeMade = async () => {
  expect(store()).toMatchObject({ profileStartupState: 'failed', profileStartupErrorKind: 'too-large' })
  expect(reasonsToClose).toEqual([])
  expect(store().boardsToDeleteForRoom().map(({ id }) => id).sort()).toEqual(['first', 'second'])
  expect(await store().backUpAfterRefusedSave()).toEqual({ missingFiles: 0 })
  expect(await store().deleteBoardAfterRefusedSave('second')).toBe(true)

  Object.assign(limits, roomy)
  await startAgainAfterRefusedSave()
  expect(store()).toMatchObject({ profileStartupState: 'ready', profileStartupErrorKind: null })
  expect(store().ideas.map(({ id }) => id)).toEqual(['first'])
  expect(JSON.stringify(store().cards)).not.toContain('Refused')
}

it('lets the user make room when a full Profile refuses an edit made during an agent edit', async () => {
  await agentAddsNoteWhileTheUserTypes()

  await expectRoomCanBeMade()
  expect(JSON.stringify(store().cards)).toContain('Synthetic agent Note')
})

it('lets the user make room when a full Profile refuses an edit made during a refused agent edit', async () => {
  onEachProfileMessage(() => {
    onEachProfileMessage(() => undefined)
    typeInFullProfile()
    void save().catch(() => undefined)
  })
  await expect(agentEdits('card', 'delete', 'unknown-card', '--idea', 'first')).rejects.toThrow('not-found')

  await expectRoomCanBeMade()
})

it('lets the user make room when a full Profile refuses an edit just before an agent edit', async () => {
  typeInFullProfile()
  await expect(agentAddsNote('first')).rejects.toThrow('busy')

  await expectRoomCanBeMade()
})

it('refuses the next agent edit without closing Eido after a full Profile refused an edit', async () => {
  await agentAddsNoteWhileTheUserTypes()
  await expect(eido('status')).rejects.toThrow('idea-remap-too-large')
  await expect(agentAddsNote('first')).rejects.toThrow('idea-remap-too-large')
  await expectRoomCanBeMade()
})
