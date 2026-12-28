import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import type { SavedBoard } from '../src/graph/types'
import type { GuiOrdinaryNewIdeaAuthorization } from '../src/persistence/profileGuiProjection'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { createInstalledProfileRouter } from './installedProfileRouter'
import {
  createInstalledProfileBridge,
  type InstalledProfileBridge,
  type ProfileBridgeRequest,
} from './profileBridgeContract'
import type { ProfileUtilityClient } from './profileUtilityClient'
import { createProfileUtilityHost } from './profileUtilityHost'
import { createProfileUtilityRequest, type ProfileUtilityOperation } from './profileUtilityProtocol'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'

const AT = '2026-07-19T00:00:00.000Z'
const ACTOR = 'actor-trusted-owner'
const roots: string[] = []
const owners: SqliteProfileOwnerCoordinator[] = []

beforeEach(resetGraphPersistenceForTests)

afterEach(async () => {
  resetGraphPersistenceForTests()
  for (const owner of owners.splice(0)) await owner.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const emptyBoard = (updatedAt: string): SavedBoard => (
  { version: 1, cards: [], connections: [], outputs: [], runs: [], updatedAt }
)

const boardWithRun = {
  ...emptyBoard(AT),
  cards: [
    { id: 'ask', kind: 'askAi', blocks: [{ id: 'ask-block', text: 'Question' }], position: { x: 0, y: 0 } },
    { id: 'result', kind: 'result', blocks: [], position: { x: 400, y: 0 } },
  ],
  outputs: [{
    id: 'output',
    resultCardId: 'result',
    versions: [{ id: 'version', number: 1, text: 'Start', createdAt: AT, fromRunId: 'run' }],
  }],
  runs: [{
    id: 'run', kind: 'ask', startedAt: AT, askAiCardId: 'ask', model: 'synthetic-model', usedCardIds: ['ask'],
    usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'Synthetic', status: 'running',
    producedVersionId: 'version',
  }],
} as unknown as SavedBoard

const seed: ProfileSnapshot = {
  profileId: 'profile-synthetic',
  revision: 1,
  versions: PROFILE_CONTRACT_VERSIONS,
  activeIdeaId: 'open',
  ideas: ['open', 'closed'].map((id) => ({ id, name: id, createdAt: AT, updatedAt: AT, lastOpenedAt: AT })),
  boards: { open: emptyBoard(AT), closed: boardWithRun },
  modTemplates: [],
  modInstances: [],
  profileSettings: [],
  migrationLedger: [],
  recoveryPoints: [],
  compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
}

function newRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-create-board-'))
  roots.push(root)
  return root
}

async function openProfile(root = newRoot(), now = Date.now, backupPath = path.join(root, 'backup.zip')) {
  const isoNow = () => new Date(now()).toISOString()
  let owner!: SqliteProfileOwnerCoordinator
  const host = createProfileUtilityHost({
    acquireProfileOwner: (options) => {
      const acquired = acquireSqliteProfileOwner({ ...options, seed, automaticRecoveryPoints: false, now: isoNow })
      if (acquired.ok) owners.push(owner = acquired.value)
      return acquired
    },
  })
  const databasePath = path.join(root, 'profile.sqlite')
  const ready = await host.initialize({
    route: 'active-owner', databasePath, portableTempRoot: path.join(root, 'portable'),
  })
  if (ready.kind !== 'ready') throw new Error('Synthetic Profile did not open')
  let count = 0
  const nextId = (kind: string) => `${kind}-${root.slice(-6)}-${now()}-${count += 1}`
  const router = await createInstalledProfileRouter({
    client: {
      ready: async () => ready,
      request: async (operation: ProfileUtilityOperation, payload: never) => (
        (await host.handle(createProfileUtilityRequest(nextId('request'), operation, payload))).result
      ),
      onTerminalLoss: () => () => {},
    } as unknown as ProfileUtilityClient,
    trustedActorId: ACTOR,
    createHydrationEpoch: () => nextId('epoch'),
    createIdentity: () => ({ clientTxnId: nextId('txn'), idempotencyKey: nextId('key'), committedAt: isoNow() }),
    choosePortableExportPath: async () => backupPath,
    choosePortableRestorePath: async () => backupPath,
  })
  const bridge = createInstalledProfileBridge((_channel, request) => router.route(request as ProfileBridgeRequest))
  const window = await bridge.hydrate()
  if (!window.ok) throw new Error(window.message)
  const { epoch, revision } = window.value.acknowledgement
  expect(await bridge.ackHydration(epoch, revision)).toMatchObject({ ok: true })
  return {
    owner,
    bridge,
    root,
    backupPath,
    readSnapshot: async () => {
      const snapshot = await owner.snapshot()
      if (!snapshot.ok) throw new Error(snapshot.message)
      return snapshot.value
    },
    authorizations: () => {
      const database = new DatabaseSync(databasePath, { readOnly: true })
      try {
        return database.prepare(`
SELECT idea_id, base_revision, created_at, expires_at, consumed_revision FROM profile_gui_idea_authorizations
`).all() as Record<string, unknown>[]
      } finally {
        database.close()
      }
    },
  }
}

async function openEido(bridge: InstalledProfileBridge) {
  const persistence = createProfileRendererPersistence(bridge)
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await useGraph.getState().hydrate()
  expect(useGraph.getState().profileStartupState).toBe('ready')
  return persistence
}

type Profile = Awaited<ReturnType<typeof openProfile>>
type Granted = Readonly<{
  earlier: GuiOrdinaryNewIdeaAuthorization
  other: GuiOrdinaryNewIdeaAuthorization
  revision: number
  renew: () => Promise<GuiOrdinaryNewIdeaAuthorization>
}>
type Attempt = readonly [authorization?: GuiOrdinaryNewIdeaAuthorization, createdAt?: string]

const store = () => useGraph.getState()

async function authorize(profile: Profile, ideaId: string): Promise<GuiOrdinaryNewIdeaAuthorization> {
  const authorized = await profile.owner.authorizeOrdinaryIdeaCreate(ideaId)
  if (!authorized.ok) throw new Error(authorized.message)
  return authorized.value
}

async function projectionWith(profile: Profile, ideaId?: string, createdAt = AT) {
  const { ideas, activeIdeaId } = await profile.readSnapshot()
  const added = ideaId === undefined ? [] : [
    { id: ideaId, name: ideaId, createdAt, updatedAt: createdAt, lastOpenedAt: createdAt },
  ]
  return {
    projectionVersion: 2 as const,
    activeIdeaId,
    ideas: [...ideas, ...added],
    boardReplacements: ideaId === undefined ? { closed: boardWithRun } : { [ideaId]: emptyBoard(createdAt) },
    userModTemplates: [],
    newModOrigins: {},
  }
}

async function saveClosedBoard(profile: Profile) {
  expect(await profile.bridge.commitGuiProjection(await projectionWith(profile))).toMatchObject({ ok: true })
}

async function createDuringSave(profile: Profile, ideaId: string) {
  const authorized = await profile.bridge.createOrdinaryIdea(ideaId)
  if (!authorized.ok) throw new Error(authorized.message)
  await saveClosedBoard(profile)
  expect(await profile.bridge.commitGuiProjection(
    await projectionWith(profile, ideaId, authorized.value.createdAt),
  )).toMatchObject({ ok: true })
}

it('creates a Board while the Run of a closed Board saves its answer', async () => {
  const profile = await openProfile()
  const persistence = await openEido({
    ...profile.bridge,
    createOrdinaryIdea: async (ideaId) => {
      const authorized = await profile.bridge.createOrdinaryIdea(ideaId)
      store().appendVersionText('version', ' and more', 'closed')
      void store().flushBackgroundIdeaWrites('closed')
      return authorized
    },
  })

  const created = await store().createIdea('New')

  expect(store()).toMatchObject({ saveState: 'saved', profileStartupState: 'ready', currentIdeaId: created })
  const kept = store().addCard('note', { x: 0, y: 0 })
  store().addCard('note', { x: 0, y: 200 })
  store().undo()
  store().appendVersionText('version', ' at the end', 'closed')
  await store().flushBackgroundIdeaWrites('closed')
  await persistence.flush()

  const saved = await profile.readSnapshot()
  const { createdAt } = saved.ideas.find(({ id }) => id === created)!
  expect(saved.boards[created!]!.cards.map(({ id }) => id)).toEqual([kept])
  expect(saved.boards.closed!.outputs[0]!.versions[0]!.text).toBe('Start and more at the end')
  expect(store().ideas.find(({ id }) => id === created)!.createdAt).toBe(createdAt)
  expect(profile.authorizations()).toMatchObject([
    { idea_id: created, base_revision: 2, created_at: createdAt, consumed_revision: 3 },
  ])
})

it('keeps the creation time of the new Board after a reload and in a Portable Export', async () => {
  const profile = await openProfile()
  await createDuringSave(profile, 'new')
  const { createdAt } = (await profile.readSnapshot()).ideas.find(({ id }) => id === 'new')!
  const exported = await profile.bridge.exportPortable({ version: 1, operationId: 'export', expectedRevision: 3 })
  expect(exported).toMatchObject({ ok: true, value: { verified: true } })
  await owners.pop()!.close()

  const reopened = await openProfile(profile.root)
  expect((await reopened.readSnapshot()).ideas.find(({ id }) => id === 'new')!.createdAt).toBe(createdAt)
  expect(reopened.authorizations()).toMatchObject([{ idea_id: 'new', created_at: createdAt }])

  const other = await openProfile(newRoot(), Date.now, profile.backupPath)
  expect(await other.bridge.restorePortableBackup!({ version: 1, operationId: 'restore', idempotencyKey: 'restore' }))
    .toMatchObject({ ok: true })
  expect((await other.readSnapshot()).ideas.find(({ id }) => id === 'new')!.createdAt).toBe(createdAt)
})

it('renews the authorization of a new Board without more time, and never after it expired', async () => {
  let now = Date.parse('2026-08-01T00:00:00.000Z')
  const profile = await openProfile(undefined, () => now)
  const first = await authorize(profile, 'new')
  await saveClosedBoard(profile)
  now = Date.parse(first.expiresAt) - 1
  const renewed = await authorize(profile, 'new')
  expect(renewed).toEqual({ ...first, authorizationId: expect.any(String), baseRevision: first.baseRevision + 1 })
  expect(renewed.authorizationId).not.toBe(first.authorizationId)

  await saveClosedBoard(profile)
  now += 1
  expect(await authorize(profile, 'new')).toMatchObject({
    baseRevision: first.baseRevision + 2,
    createdAt: first.expiresAt,
    expiresAt: new Date(now + 5 * 60_000).toISOString(),
  })
})

it('does not create a Board through the app when its authorization expired before the save', async () => {
  let now = Date.parse('2026-08-01T00:00:00.000Z')
  const profile = await openProfile(undefined, () => now)
  const authorized = await profile.bridge.createOrdinaryIdea('new')
  if (!authorized.ok) throw new Error(authorized.message)
  await saveClosedBoard(profile)
  now += 5 * 60_000
  const saved = await profile.bridge.commitGuiProjection(
    await projectionWith(profile, 'new', authorized.value.createdAt),
  )
  expect(saved).toMatchObject({ ok: false, code: 'invalid' })
  expect(Object.keys((await profile.readSnapshot()).boards)).toEqual(['open', 'closed'])
})

it.each<[string, (granted: Granted) => Attempt | Promise<Attempt>]>([
  ['no authorization', () => []],
  ['the authorization of an earlier revision', ({ earlier }) => [earlier]],
  ['the authorization of an earlier revision under this revision', ({ earlier, revision }) => (
    [{ ...earlier, baseRevision: revision }]
  )],
  ['an authorization that was replaced', async ({ earlier, revision, renew }) => {
    await renew()
    return [{ ...earlier, baseRevision: revision }]
  }],
  ['the authorization of another Board', ({ other }) => [other]],
  ['the authorization of another Board under this name', ({ other }) => (
    [{ ...other, ideaId: 'new', boardId: 'board:new' }]
  )],
  ['the authorization of another Profile', async ({ renew }) => [{ ...await renew(), profileId: 'profile-other' }]],
  ['a longer authorization than the Profile gave', async ({ renew }) => (
    [{ ...await renew(), expiresAt: '2099-01-01T00:00:00.000Z' }]
  )],
  ['a creation time that the Profile did not give', async ({ renew }) => [await renew(), new Date().toISOString()]],
])('refuses a new Board with %s', async (_name, choose) => {
  const profile = await openProfile()
  const earlier = await authorize(profile, 'new')
  await saveClosedBoard(profile)
  const other = await authorize(profile, 'other')
  const { revision } = await profile.readSnapshot()
  const renew = () => authorize(profile, 'new')
  const commit = async ([authorization, createdAt = earlier.createdAt]: Attempt, key: string) => (
    profile.owner.commitGuiProjection({
      generation: 9,
      expectedRevision: revision,
      clientTxnId: key,
      idempotencyKey: key,
      committedAt: new Date().toISOString(),
      context: { trustedActorId: ACTOR, ordinaryNewIdeas: authorization ? [authorization] : [] },
      projection: {
        ...await projectionWith(profile, 'new', createdAt),
        profileId: seed.profileId,
        profileSettings: [],
      },
    })
  )
  expect(await commit(await choose({ earlier, other, revision, renew }), 'refused'))
    .toMatchObject({ ok: false, code: 'invalid' })
  expect((await profile.readSnapshot()).revision).toBe(revision)
  expect(await commit([await renew()], 'accepted')).toMatchObject({ ok: true })
})
