import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { isReservedForBoardRecord } from '../src/persistence/profileLogicalProjection'
import {
  agentAddsNote,
  agentEdits,
  eido,
  expectSavedAndKeptAfterRestart,
  restart,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'
import { createProductionProfileSeed, createProfileUtilityHost } from './profileUtilityHost'
import { createProfileUtilityRequest } from './profileUtilityProtocol'

vi.mock('../src/persistence/profileLogicalProjection', { spy: true })

const { refusedSaves } = useLiveEido()

const HALF_EMOJI = '\ud83d'
const MOD = JSON.stringify({
  version: 1,
  kind: 'switch',
  title: 'Synthetic Mod',
  identity: 'mint',
  treatment: null,
  state: { items: [{ label: 'A', on: true, frame: 'b' }] },
})

const createTemplate = (id: string) => agentEdits('mod', 'template', 'create', id, '--spec', MOD)

const createNoteWithKey = async (key: string) => {
  const { revision } = await eido('status')
  return eido(
    'card', 'create', '--idea', 'first', '--kind', 'note', '--x', '4000', '--y', '0', '--body', 'Synthetic',
    '--expected-revision', String(revision), '--idempotency-key', key, '--apply',
  )
}

it.each([
  ['a key with a null character', () => createNoteWithKey('a\0b')],
  ['a key with half an emoji', () => createNoteWithKey(`a${HALF_EMOJI}`)],
  ['a blank Mod template ID', () => createTemplate(' ')],
  ['a Mod template ID that is only a tab', () => createTemplate('\t')],
  ['a Mod template ID with a null character', () => createTemplate('a\0b')],
  ['a Mod template ID that Eido needs for the settings of a Board', () => createTemplate('board-settings:board:second')],
  ['a Mod template ID that Eido needs for a summary', () => createTemplate('compaction-summary:board:first:first-note')],
  ['a Mod template ID with half an emoji', () => createTemplate(`a${HALF_EMOJI}`)],
])('refuses %s and keeps saving', async (_name, command) => {
  const { revision } = await save()

  await expect(command()).rejects.toThrow(/invalid$/)

  store().addCard('note', { x: 9_000, y: 0 })
  expect(await save()).toMatchObject({ revision: revision + 1 })
  await agentAddsNote('first')
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})

it('accepts normal keys and Mod template IDs, also with spaces, a whole emoji or a colon', async () => {
  await createNoteWithKey(' key 😀')
  await createTemplate(' template 😀')
  await createTemplate('board:kanban')

  expect(store().cards).toHaveLength(2)
  await expectSavedAndKeptAfterRestart()
})

it('answers a repeated command that an earlier Eido saved with an ID that is refused now', async () => {
  const command = [
    'mod', 'template', 'create', 'board-settings:board:deleted', '--spec', MOD,
    '--expected-revision', '0', '--idempotency-key', 'saved-by-an-earlier-eido', '--apply',
  ]
  vi.mocked(isReservedForBoardRecord).mockReturnValueOnce(false)
  expect(await eido(...command)).toMatchObject({ revision: 1, replayed: false })

  expect(await eido(...command)).toMatchObject({ revision: 1, replayed: true })
})

it('notices in these tests when Eido rebuilds a damaged Profile at the start', async () => {
  await agentAddsNote('first')

  await expect(restart((databasePath) => {
    const database = new DatabaseSync(databasePath)
    database.exec(`UPDATE profile_agent_command_events SET receipt_digest = '${'0'.repeat(64)}'`)
    database.close()
  })).rejects.toThrow('Eido rebuilt the Profile when it started')
})

it('lets an agent delete a blank Mod template that was saved before, while Eido is closed', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-blank-template-'))
  const databasePath = path.join(root, 'profile.sqlite')
  const seed = createProductionProfileSeed()
  const blank = {
    ...seed.modTemplates[0]!,
    recordId: ' ',
    payload: { ...seed.modTemplates[0]!.payload, provenance: { kind: 'user' as const } },
  }
  const eidoWithBlankTemplate = createProfileUtilityHost({
    createInitialProfile: () => ({ ...seed, modTemplates: [...seed.modTemplates, blank] }),
  })
  const closedEido = createProfileUtilityHost()
  try {
    expect(await eidoWithBlankTemplate.initialize({
      route: 'active-owner',
      databasePath,
      portableTempRoot: path.join(root, 'portable'),
    })).toMatchObject({ kind: 'ready', state: 'ready' })
    await eidoWithBlankTemplate.handle(createProfileUtilityRequest('close-eido', 'close', {}))
    expect(await closedEido.initialize({
      route: 'exclusive-headless-owner',
      databasePath,
      transport: 'cli',
      actor: { client: 'eido-cli', sessionId: 'agent-session' },
    })).toMatchObject({ kind: 'ready', state: 'ready' })

    const { result } = await closedEido.handle(createProfileUtilityRequest('delete', 'apply-agent-command-batch', {
      request: {
        version: 1,
        schemaVersion: 1,
        expectedRevision: 0,
        idempotencyKey: 'delete-blank-template',
        dryRun: false,
        commands: [{
          version: 1,
          id: 'delete',
          name: 'mod-template.delete',
          payload: { templateId: ' ', expectedTemplateVersion: blank.payload.templateVersion },
        }],
      },
    }))

    expect(result).toMatchObject({ ok: true, value: { revision: 1 } })
  } finally {
    await closedEido.handle(createProfileUtilityRequest('close-agent', 'close', {}))
    rmSync(root, { recursive: true, force: true })
  }
})
