import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  createProfileRendererPersistence,
  registerProfileRendererCheckpointHandler,
  type ProfileRendererPersistence,
} from '../src/graph/profileRendererPersistence'
import {
  captureCurrentProfileRendererCommitState,
  configureGraphPersistence,
  profileRendererCheckpointPersistence,
  resetGraphPersistenceForTests,
  useGraph,
} from '../src/graph/store'
import { rememberRunsLeftRunning } from '../src/graph/store/endedRuns'
import type { Card, SavedBoard } from '../src/graph/types'
import { createSeedMod } from '../src/mods'
import type { GuiOrdinaryNewIdeaAuthorization } from '../src/persistence/profileGuiProjection'
import { createDirectProfileModInstance } from '../src/persistence/profileModRecords'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { createInstalledProfileRouter } from './installedProfileRouter'
import {
  createInstalledProfileBridge,
  PROFILE_RENDERER_CHECKPOINT_ACK_EVENT,
  PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT,
  type InstalledProfileBridge,
  type ProfileBridgeRequest,
  type RendererProfileProjection,
} from './profileBridgeContract'
import type { ProfileUtilityClient } from './profileUtilityClient'
import { createProfileUtilityHost } from './profileUtilityHost'
import { createProfileUtilityRequest, type ProfileUtilityGuiCommitPayload } from './profileUtilityProtocol'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'

const AT = '2026-07-19T00:00:00.000Z'
const NOW = Date.parse('2026-08-01T00:00:00.000Z')
const ACTOR = 'actor-trusted-owner'
const agent = { kind: 'agent', client: 'synthetic', sessionId: '00000000-0000-4000-8000-000000000001' } as const

const roots: string[] = []
const openOwners: SqliteProfileOwnerCoordinator[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  resetGraphPersistenceForTests()
})

afterEach(async () => {
  resetGraphPersistenceForTests()
  vi.useRealTimers()
  for (const owner of openOwners.splice(0)) await owner.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function cardOf(name: string, id: string, card: Partial<Card> & Pick<Card, 'kind'>, index: number): Card {
  return {
    id: `${name}-${id}`,
    blocks: [{ id: `${name}-${id}-block`, text: `Synthetic ${id}` }],
    position: { x: index * 300, y: 0 },
    ...card,
  } as Card
}

function boardOf(name: string, noteCount: number): SavedBoard {
  const run = (id: string, kind: 'ask' | 'groupDigest' | 'conversation', card: string, version: string) => ({
    id: `${name}-run-${id}`,
    kind,
    startedAt: AT,
    askAiCardId: `${name}-${card}`,
    model: 'synthetic-model',
    usedCardIds: [`${name}-ask`],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: 'Synthetic instruction',
    status: 'running' as const,
    producedVersionId: `${name}-version-${version}`,
  })
  const version = (id: string, number: number, text: string, extra: object = {}) => ({
    id: `${name}-version-${id}`, number, text, createdAt: AT, fromRunId: `${name}-run-${id}`, ...extra,
  })
  return {
    version: 1,
    cards: [
      cardOf(name, 'ask', {
        kind: 'askAi', lastModifiedBy: agent,
        meta: { researchJob: { id: 'job-standing', submittedAt: AT } },
      }, 0),
      cardOf(name, 'result', { kind: 'result', lastModifiedBy: agent }, 1),
      cardOf(name, 'lonely', { kind: 'result' }, 2),
      cardOf(name, 'group', { kind: 'group', size: { width: 500, height: 300 } }, 3),
      cardOf(name, 'talk', { kind: 'conversation' }, 4),
      cardOf(name, 'mod', { kind: 'mod', modV2: modFor(name) }, 5),
      ...Array.from({ length: noteCount }, (_, index) => (
        cardOf(name, `note-${index}`, { kind: 'note', lastModifiedBy: agent }, index + 6)
      )),
    ],
    connections: ['result', 'lonely'].map((target) => ({
      id: `${name}-to-${target}`,
      from: { cardId: `${name}-ask` },
      to: { cardId: `${name}-${target}` },
      strength: 'strong' as const,
      polarity: 'helps' as const,
      role: 'feeds' as const,
    })),
    outputs: [
      {
        id: `${name}-output`,
        resultCardId: `${name}-result`,
        chosenVersionId: `${name}-version-main`,
        versions: [
          version('old', 1, 'Older answer', {
            followUpThread: {
              messages: [
                { id: `${name}-question`, role: 'user', text: 'Why?', createdAt: AT, status: 'complete' },
                { id: `${name}-reply`, role: 'assistant', text: 'Because', createdAt: AT, status: 'streaming' },
              ],
            },
          }),
          version('main', 2, 'Start.'),
        ],
      },
      { id: `${name}-output-lonely`, resultCardId: `${name}-lonely`, versions: [version('lonely', 1, '')] },
      { id: `${name}-output-group`, resultCardId: `${name}-group`, versions: [version('digest', 1, 'Digest:')] },
      {
        id: `${name}-output-talk`,
        resultCardId: `${name}-talk`,
        versions: [version('talk', 1, '', {
          transcript: [{
            id: `${name}-line`, speakerKind: 'participant', speakerName: 'One', text: 'Hello', turnNumber: 1, streaming: true,
          }],
        })],
      },
    ],
    runs: [
      { ...run('old', 'ask', 'ask', 'old'), status: 'done', finishedAt: AT },
      run('main', 'ask', 'ask', 'main'),
      run('lonely', 'ask', 'ask', 'lonely'),
      run('digest', 'groupDigest', 'group', 'digest'),
      run('talk', 'conversation', 'talk', 'talk'),
    ],
    intentLog: ['result', 'lonely', 'group'].map((id, index) => ({
      id: `${name}-event-${index}`,
      type: 'card.created' as const,
      at: AT,
      cardId: `${name}-${id}`,
      data: { card: cardOf(name, id, { kind: id === 'group' ? 'group' : 'result' }, index) },
    })),
    updatedAt: AT,
  } as unknown as SavedBoard
}

function modFor(name: string) {
  return createSeedMod('slider', { title: 'Synthetic Mod', createId: (role, ordinal) => `${name}-${role}-${ordinal}` })
}

function profileOf(sizes: Readonly<Record<string, number>>): ProfileSnapshot {
  const names = Object.keys(sizes)
  return JSON.parse(JSON.stringify({
    profileId: 'profile-background',
    revision: 1,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: names[0]!,
    ideas: names.map((name) => ({ id: name, name, createdAt: AT, updatedAt: AT, lastOpenedAt: AT })),
    boards: Object.fromEntries(names.map((name) => [name, boardOf(name, sizes[name]!)])),
    modTemplates: [],
    modInstances: names.map((name) => {
      const created = createDirectProfileModInstance({
        boardRecordId: `board:${name}`,
        cardId: `${name}-mod`,
        instanceId: `${name}-mod-instance`,
        createdAt: AT,
        mod: modFor(name),
      })
      if (!created.ok) throw new Error('Synthetic Mod is invalid')
      return created.value
    }),
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  })) as ProfileSnapshot
}

async function openRouterBridge(
  owner: SqliteProfileOwnerCoordinator,
  root: string,
  beforeCommit: (projection: RendererProfileProjection) => RendererProfileProjection,
): Promise<InstalledProfileBridge> {
  const host = createProfileUtilityHost({ acquireProfileOwner: () => ({ ok: true, value: owner }) })
  const ready = await host.initialize({
    route: 'active-owner', databasePath: path.join(root, 'profile.sqlite'), portableTempRoot: path.join(root, 'portable'),
  })
  if (ready.kind !== 'ready') throw new Error('Synthetic Profile did not open')
  let count = 0
  const client = {
    ready: async () => ready,
    request: async (operation: 'commit-gui-projection', payload: ProfileUtilityGuiCommitPayload) => {
      const sent = operation === 'commit-gui-projection'
        ? { ...payload, rendererProjection: beforeCommit(payload.rendererProjection) }
        : payload
      return (await host.handle(createProfileUtilityRequest(`utility-${count += 1}`, operation, sent))).result
    },
    onTerminalLoss: () => () => {},
  } as unknown as ProfileUtilityClient
  const router = await createInstalledProfileRouter({
    client,
    trustedActorId: ACTOR,
    createHydrationEpoch: () => `epoch-${count += 1}`,
    createIdentity: () => ({
      clientTxnId: `txn-${count += 1}`, idempotencyKey: `key-${count}`, committedAt: new Date(Date.now()).toISOString(),
    }),
  })
  return createInstalledProfileBridge((_channel, request) => router.route(request as ProfileBridgeRequest))
}

async function openProfile(
  sizes: Readonly<Record<string, number>> = { open: 40, away: 40, other: 40 },
  { wholeBoards = false, throughRouter = false }: Readonly<{ wholeBoards?: boolean; throughRouter?: boolean }> = {},
) {
  resetGraphPersistenceForTests()
  const root = mkdtempSync(path.join(tmpdir(), 'eido-background-saves-'))
  roots.push(root)
  const databasePath = path.join(root, 'profile.sqlite')
  const acquired = acquireSqliteProfileOwner({
    databasePath, seed: profileOf(sizes), automaticRecoveryPoints: false, route: 'active-owner',
  })
  if (!acquired.ok) throw new Error(acquired.message)
  const owner = acquired.value
  openOwners.push(owner)

  const sent: RendererProfileProjection[] = []
  const authorizations = new Map<string, GuiOrdinaryNewIdeaAuthorization>()
  let revision = 1
  let generation = 0
  let gate: Promise<void> | undefined
  let refusesDelta: (id: string, activeIdeaId: string) => boolean = () => false
  let beforeNewBoard: (() => void) | undefined
  const withRefusals = (projection: RendererProfileProjection): RendererProfileProjection => ({
    ...projection,
    ...(projection.boardDeltas ? { boardDeltas: Object.fromEntries(Object.entries(projection.boardDeltas).map(([id, delta]) => (
      [id, refusesDelta(id, projection.activeIdeaId) ? { ...delta, baseIntentLogLength: (delta.baseIntentLogLength ?? 0) + 1 } : delta]
    ))) } : {}),
  })
  const readSnapshot = async () => {
    const snapshot = await owner.snapshot()
    if (!snapshot.ok) throw new Error(snapshot.message)
    return snapshot.value
  }
  const unused = async () => { throw new Error('not used') }
  const bridge = {
    hydrate: async () => {
      const snapshot = await readSnapshot()
      revision = snapshot.revision
      return { ok: true, value: {
        intentActorId: ACTOR, snapshot, acknowledgement: { epoch: `epoch-${revision}`, revision },
      } }
    },
    ackHydration: async (epoch: string, acknowledged: number) => (
      { ok: true, value: { acknowledged: true, epoch, revision: acknowledged } }
    ),
    createOrdinaryIdea: async (ideaId: string) => {
      const authorized = await owner.authorizeOrdinaryIdeaCreate(ideaId)
      if (!authorized.ok) return authorized
      authorizations.set(ideaId, authorized.value)
      return { ok: true, value: { ideaId, authorized: true, createdAt: authorized.value.createdAt } }
    },
    commitGuiProjection: async (projection: RendererProfileProjection) => {
      sent.push(projection)
      await gate
      generation += 1
      const committed = await owner.commitGuiProjection(JSON.parse(JSON.stringify({
        generation,
        expectedRevision: revision,
        clientTxnId: `txn-${generation}`,
        idempotencyKey: `key-${generation}`,
        committedAt: new Date(Date.now()).toISOString(),
        context: {
          trustedActorId: ACTOR,
          ordinaryNewIdeas: projection.ideas.flatMap(({ id }) => authorizations.get(id) ?? []),
        },
        projection: {
          ...withRefusals(projection),
          profileId: 'profile-background',
          profileSettings: [],
        },
      })))
      if (!committed.ok) return committed
      authorizations.clear()
      revision = committed.value.revision
      return { ok: true, value: { generation, revision, durable: true, dirty: false } }
    },
    flush: async () => ({ ok: true, value: { generation, revision } }),
    duplicateIdea: async (request: Parameters<InstalledProfileBridge['duplicateIdea']>[0]) => {
      const duplicated = await owner.duplicateIdea(request)
      if (duplicated.ok) revision = duplicated.value.revision
      return duplicated
    },
    runtimeProbe: unused, status: unused, capabilities: unused, query: unused, exportPortable: unused,
    importIdeaClosure: unused, inspectRecovery: unused, restoreRecovery: unused, startFresh: unused,
  } as unknown as InstalledProfileBridge

  const routed = throughRouter ? await openRouterBridge(owner, root, withRefusals) : undefined
  const real = createProfileRendererPersistence(routed ? {
    ...routed,
    commitGuiProjection: async (projection) => {
      sent.push(projection)
      await gate
      return routed.commitGuiProjection(projection)
    },
    createOrdinaryIdea: async (ideaId) => {
      const authorized = await routed.createOrdinaryIdea(ideaId)
      if (!authorized.ok) return authorized
      let reads = 0
      return { ok: true, value: { ideaId, authorized: true, get createdAt() {
        if ((reads += 1) === 2) beforeNewBoard?.()
        return authorized.value.createdAt
      } } }
    },
  } : bridge)
  const persistence: ProfileRendererPersistence = wholeBoards
    ? {
        ...real,
        updateIdeaBoard: (id, mutate, staged) => real.updateIdeaBoard!(id, (board) => {
          const edited = mutate(board)
          return edited && { ...edited }
        }, staged),
      }
    : real
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  rememberRunsLeftRunning([])
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await useGraph.getState().hydrate()
  expect(useGraph.getState().profileStartupState).toBe('ready')
  return {
    owner,
    persistence,
    sent,
    databasePath,
    readSnapshot,
    readBoard: async (name: string) => (await readSnapshot()).boards[name]!,
    setRevision: (next: number) => { revision = next },
    beforeNewBoard: (action: () => void) => { beforeNewBoard = action },
    refuseDeltas: (rule: typeof refusesDelta) => { refusesDelta = rule },
    hold: () => {
      let release!: () => void
      gate = new Promise((resolve) => { release = () => { gate = undefined; resolve() } })
      return release
    },
  }
}

const store = () => useGraph.getState()
const versionText = (board: SavedBoard, id: string) => (
  board.outputs.flatMap(({ versions }) => versions).find((version) => version.id === id)?.text
)
const stream = (name: string, ...chunks: string[]) => {
  for (const chunk of chunks) store().appendVersionText(`${name}-version-main`, chunk, name)
}
const withoutRandomIds = (value: unknown) => JSON.parse(
  JSON.stringify(value).replace(/"(evt|commit|txn)_[\w-]{8}"/g, '"$1"'),
) as unknown

const withoutServiceFields = (boards: Readonly<Record<string, SavedBoard>>) => JSON.parse(
  JSON.stringify(boards, (key, value: unknown) => (
    key === 'createdBy' || key === 'lastModifiedBy' || (Array.isArray(value) && value.length === 0) ? undefined : value
  )),
) as unknown

const mutations: Readonly<Record<string, () => Promise<unknown> | void>> = {
  'streamed text': () => stream('away', ' one', ' two'),
  'text for two Versions': () => {
    stream('away', ' one')
    store().appendVersionText('away-version-digest', ' short', 'away')
  },
  'a restarted answer': () => store().resetVersionText('away-version-main', 'away'),
  'a tool step': () => store().recordRunToolStep('away-run-main', { kind: 'search', detail: 'synthetic' }, 'away'),
  'a stopped follow-up': () => store().stopFollowUpMessageDurably('away-version-old', 'away-reply', 'away'),
}

const wholeBoardMutations: typeof mutations = {
  'a finished Run': () => {
    stream('away', ' partial')
    return store().finishRun('away-run-main', 'away', {
      finalText: 'Whole answer', appendToolSteps: [{ kind: 'search', detail: 'synthetic' }],
    })
  },
  'a finished Group compression': () => store().finishRun('away-run-digest', 'away', { finalText: 'Digest: done' }),
  'a canceled Run': () => store().cancelRun('away-run-main', 'away', { finalText: 'Kept part' }),
  'a canceled conversation': () => store().cancelRun('away-run-talk', 'away'),
  'a failed Run': () => store().failRun('away-run-main', 'errGeneric', 'away'),
  'a failed Run with an empty Result Card': () => (
    store().failRun('away-run-lonely', 'errGeneric', 'away', { cleanupEmptyResult: true })
  ),
  'a cleared research job': () => store().clearCardResearchJob('away-ask', 'job-standing', 'away'),
  'finished research': () => store().finishRun('away-run-main', 'away', {
    finalText: 'Research answer', clearResearchJob: { cardId: 'away-ask', expectedJobId: 'job-standing' },
  }),
}

async function profileAfter(mutate: () => Promise<unknown> | void, wholeBoards: boolean) {
  const profile = await openProfile(undefined, { wholeBoards })
  const before = await profile.readBoard('away')
  const cached = profile.persistence.getCachedBoards().away!
  await mutate()
  await store().flushBackgroundIdeaWrites('away')
  await profile.persistence.flush()
  const saved = await profile.readSnapshot()
  expect(saved.boards.away).not.toEqual(before)
  expect(cached).toEqual(before)
  expect(withoutServiceFields(profile.persistence.getCachedBoards())).toEqual(withoutServiceFields(saved.boards))
  expect(store().saveState).toBe('saved')
  return { ...profile, saved }
}

it.each(Object.keys(mutations))('saves %s of a closed Board as a change, equal to saving the whole Board', async (kind) => {
  const whole = await profileAfter(mutations[kind]!, true)
  expect(whole.sent.every(({ boardDeltas }) => boardDeltas === undefined)).toBe(true)
  const changed = await profileAfter(mutations[kind]!, false)

  expect(withoutRandomIds(changed.saved)).toEqual(withoutRandomIds(whole.saved))
  expect(changed.sent).toHaveLength(whole.sent.length)
  for (const { boardDeltas, boardReplacements } of changed.sent) {
    expect(boardReplacements).toEqual({})
    expect(Object.keys(boardDeltas!)).toEqual(['away'])
  }
})

it.each(Object.keys(wholeBoardMutations))('still saves %s of a closed Board as a whole Board', async (kind) => {
  const whole = await profileAfter(wholeBoardMutations[kind]!, true)
  const changed = await profileAfter(wholeBoardMutations[kind]!, false)

  expect(withoutRandomIds(changed.saved)).toEqual(withoutRandomIds(whole.saved))
  expect(Object.keys(changed.sent.at(-1)!.boardReplacements)).toEqual(['away'])
  expect(changed.sent.at(-1)!.boardDeltas).toBeUndefined()
})

it('sends only the text of a closed Board and keeps the parts that did not change', async () => {
  const profile = await openProfile()
  const before = profile.persistence.getCachedBoards().away!
  stream('away', ' more')
  await store().flushBackgroundIdeaWrites('away')

  const delta = profile.sent.at(-1)!.boardDeltas!.away!
  expect(Object.keys(delta).sort()).toEqual(['baseIntentLogLength', 'outputs', 'updatedAt', 'version'])
  const after = profile.persistence.getCachedBoards().away!
  for (const part of ['cards', 'connections', 'intentLog'] as const) expect(after[part]).toBe(before[part])
})

it('sends only what a Conversation of a closed Board adds, once its Cards have their names', async () => {
  const profile = await openProfile()
  const titles = new Map([['away-ask', 'Critic']])
  const saveText = (text: string) => store().saveConversationProgress('away-run-talk', () => ({
    messages: [{ id: 'away-line', speakerKind: 'participant', speakerName: 'One', text, turnNumber: 1, streaming: true }],
    turns: [], turnsBefore: 0, titles,
  }), 'away')

  expect(await saveText('Hello all')).toBe('saved')
  expect(profile.persistence.getCachedBoards().away!.cards.find(({ id }) => id === 'away-ask')?.title).toBe('Critic')
  const before = profile.persistence.getCachedBoards().away!
  const sent = profile.sent.length
  expect(await saveText('Hello all of you')).toBe('saved')

  expect(profile.sent).toHaveLength(sent + 1)
  expect(profile.sent.at(-1)!.boardReplacements).toEqual({})
  const delta = profile.sent.at(-1)!.boardDeltas!.away!
  expect(delta).toHaveProperty('outputs')
  for (const part of ['cards', 'connections', 'intentLog'] as const) {
    expect(delta).not.toHaveProperty(part)
    expect(profile.persistence.getCachedBoards().away![part]).toBe(before[part])
  }
  expect(JSON.stringify((await profile.readBoard('away')).outputs)).toContain('Hello all of you')
})

it('keeps its own copy of a closed Board that the caller cannot change later', async () => {
  const profile = await openProfile()
  let kept!: SavedBoard
  await profile.persistence.updateIdeaBoard!('away', (board) => {
    kept = board
    return addText(' saved')(board)
  })
  kept.outputs[0]!.versions[1]!.text = 'Changed after the save'
  expect(versionText(profile.persistence.getCachedBoards().away!, 'away-version-main')).toBe('Start. saved')
})

const inPlaceChanges: Readonly<Record<string, (board: SavedBoard) => void>> = {
  'a Card title': (board) => { board.cards[1]!.title = 'Changed' },
  'a new Card': (board) => { board.cards.push({ ...board.cards.at(-1)!, id: 'away-new', blocks: [{ id: 'away-new-block', text: 'New' }] }) },
  'a removed Card': (board) => { board.cards.pop() },
  'the Card order': (board) => { board.cards.reverse() },
  'a Connection': (board) => { board.connections[0]!.strength = 'weak' },
  'a Highlight': (board) => {
    board.highlightTags = [{ id: 'away-tag', name: 'Synthetic', color: 'yellow', createdAt: AT }]
    board.highlights = [{
      id: 'away-highlight', cardId: 'away-note-1', tagId: 'away-tag', text: 'Synthetic', occurrence: 0, createdAt: AT,
    }]
  },
  'a new history event': (board) => {
    board.intentLog!.push({ ...board.intentLog!.at(-1)!, id: 'away-event-new', actorId: ACTOR })
  },
}

it.each(Object.keys(inPlaceChanges))('sends the whole closed Board when %s changes together with text', async (kind) => {
  const profile = await openProfile()
  const cached = profile.persistence.getCachedBoards().away!
  const before = JSON.stringify(cached)
  await profile.persistence.updateIdeaBoard!('away', (board) => {
    addText(' text')(board)
    inPlaceChanges[kind]!(board)
    return board
  })

  expect(JSON.stringify(cached)).toBe(before)
  expect(profile.sent).toHaveLength(1)
  expect(profile.sent[0]!.boardDeltas).toBeUndefined()
  expect(Object.keys(profile.sent[0]!.boardReplacements)).toEqual(['away'])
  const saved = await profile.readBoard('away')
  expect(versionText(saved, 'away-version-main')).toBe('Start. text')
  const { cards: _before, ...rest } = JSON.parse(before) as SavedBoard
  expect(withoutServiceFields({ away: { ...saved, updatedAt: rest.updatedAt } as SavedBoard })).not.toEqual(
    withoutServiceFields({ away: { ...JSON.parse(before) as SavedBoard, outputs: saved.outputs } }),
  )
  expect(withoutServiceFields(profile.persistence.getCachedBoards())).toEqual(withoutServiceFields((await profile.readSnapshot()).boards))
})

it('loses nothing when two closed Boards stream while the open Board is edited', async () => {
  const profile = await openProfile()
  const release = profile.hold()
  stream('away', ' away-1')
  const firstFlush = store().flushBackgroundIdeaWrites('away')
  await vi.waitFor(() => expect(profile.sent).toHaveLength(1))
  stream('other', ' other-1')
  const secondFlush = store().flushBackgroundIdeaWrites('other')
  store().setCardText('open-note-1', 'typed while both stream')
  profile.persistence.schedule(captureCurrentProfileRendererCommitState())
  stream('away', ' away-2')
  release()
  await Promise.all([firstFlush, secondFlush])
  await store().flushBackgroundIdeaWrites()
  await profile.persistence.flush()

  const queued = profile.sent[1]!
  expect(queued.boardReplacements).toEqual({})
  expect(Object.keys(queued.boardDeltas!).sort()).toEqual(['open', 'other'])
  const { boards } = await profile.readSnapshot()
  expect(versionText(boards.away!, 'away-version-main')).toBe('Start. away-1 away-2')
  expect(versionText(boards.other!, 'other-version-main')).toBe('Start. other-1')
  expect(boards.open!.cards.find(({ id }) => id === 'open-note-1')!.blocks[0]!.text).toBe('typed while both stream')
  expect(withoutServiceFields(profile.persistence.getCachedBoards())).toEqual(withoutServiceFields(boards))
})

const addText = (text: string) => (board: SavedBoard) => {
  board.outputs[0]!.versions[1]!.text += text
  return board
}
const retitle = (title: string) => (board: SavedBoard) => {
  board.cards[1]!.title = title
  return board
}

it.each([
  ['a whole Board, then text', [retitle('Renamed'), addText(' text')], 'boardReplacements', 'Renamed'],
  ['text, then a whole Board', [addText(' text'), retitle('Renamed')], 'boardReplacements', 'Renamed'],
  ['text, then more text', [addText(' te'), addText('xt')], 'boardDeltas', undefined],
] as const)('keeps every change when %s wait behind another save', async (_name, changes, form, title) => {
  const profile = await openProfile()
  const release = profile.hold()
  const saves = [profile.persistence.updateIdeaBoard!('other', addText(' first'))]
  for (const change of changes) saves.push(profile.persistence.updateIdeaBoard!('away', change))
  release()
  await Promise.all(saves)

  expect(profile.sent).toHaveLength(2)
  expect(Object.keys(profile.sent[1]![form]!)).toEqual(['away'])
  const { boards } = await profile.readSnapshot()
  expect(versionText(boards.away!, 'away-version-main')).toBe('Start. text')
  expect(boards.away!.cards[1]!.title).toBe(title)
  expect(versionText(boards.other!, 'other-version-main')).toBe('Start. first')
  expect(withoutServiceFields(profile.persistence.getCachedBoards())).toEqual(withoutServiceFields(boards))
})

it.each([true, false])('keeps text that waits behind a save when a later save is for another Board (typing: %s)', async (typing) => {
  const profile = await openProfile()
  const release = profile.hold()
  const saves = [
    profile.persistence.updateIdeaBoard!('away', addText(' one')),
    profile.persistence.updateIdeaBoard!('away', addText(' two')),
    profile.persistence.updateIdeaBoard!('other', addText(' three')),
  ]
  if (typing) {
    store().setCardText('open-note-2', 'typed last')
    profile.persistence.schedule(captureCurrentProfileRendererCommitState())
  }
  release()
  await Promise.all(saves)

  expect(profile.sent).toHaveLength(2)
  const { boards } = await profile.readSnapshot()
  expect(versionText(boards.away!, 'away-version-main')).toBe('Start. one two')
  expect(versionText(boards.other!, 'other-version-main')).toBe('Start. three')
  expect(boards.open!.cards.find(({ id }) => id === 'open-note-2')!.blocks[0]!.text)
    .toBe(typing ? 'typed last' : 'Synthetic note-2')
})

it('keeps a whole Board that waits behind a save when a later save is for another Board', async () => {
  const profile = await openProfile()
  const release = profile.hold()
  const saves = [
    profile.persistence.updateIdeaBoard!('other', addText(' one')),
    profile.persistence.updateIdeaBoard!('away', retitle('Renamed')),
    profile.persistence.updateIdeaBoard!('other', addText(' two')),
  ]
  release()
  await Promise.all(saves)

  expect(profile.sent).toHaveLength(2)
  const { boards } = await profile.readSnapshot()
  expect(boards.away!.cards[1]!.title).toBe('Renamed')
  expect(versionText(boards.other!, 'other-version-main')).toBe('Start. one two')
})

it('does not send a closed Board again while its save is on the way', async () => {
  const profile = await openProfile()
  const release = profile.hold()
  const save = profile.persistence.updateIdeaBoard!('away', addText(' once'))
  store().setCardText('open-note-1', 'typed')
  profile.persistence.schedule(captureCurrentProfileRendererCommitState())
  release()
  await save
  await profile.persistence.flush()

  expect(profile.sent).toHaveLength(2)
  expect(profile.sent[1]!.boardReplacements).toEqual({})
  expect(Object.keys(profile.sent[1]!.boardDeltas!)).toEqual(['open'])
  expect(versionText(await profile.readBoard('away'), 'away-version-main')).toBe('Start. once')
})

it('saves a small closed Board whole, and only once', async () => {
  const profile = await openProfile({ open: 40, away: 2 })
  stream('away', ' small')
  await store().flushBackgroundIdeaWrites('away')
  await profile.persistence.flush()

  expect(Object.keys(profile.sent.at(-1)!.boardReplacements)).toEqual(['away'])
  expect(profile.sent.at(-1)!.boardDeltas).toBeUndefined()
  expect(versionText(await profile.readBoard('away'), 'away-version-main')).toBe('Start. small')
  store().setCardText('open-note-1', 'typed later')
  profile.persistence.schedule(captureCurrentProfileRendererCommitState())
  await profile.persistence.flush()
  expect(profile.sent.at(-1)!.boardReplacements).toEqual({})
  expect(Object.keys(profile.sent.at(-1)!.boardDeltas!)).toEqual(['open'])
})

it.each([
  ['done', () => store().finishRun('away-run-main', 'away', { finalText: 'Whole answer' })],
  ['canceled', () => store().cancelRun('away-run-main', 'away')],
  ['failed', () => store().failRun('away-run-main', 'errGeneric', 'away')],
] as const)('keeps who changed each Card of a closed Board when its Run ends as %s', async (status, settle) => {
  const profile = await openProfile()
  const before = await profile.readBoard('away')
  stream('away', ' text')
  await store().flushBackgroundIdeaWrites('away')
  await settle()
  await profile.persistence.flush()

  const after = await profile.readBoard('away')
  expect(after.cards).toEqual(before.cards)
  expect(after.cards.filter(({ lastModifiedBy }) => lastModifiedBy?.kind === 'agent')).toHaveLength(42)
  expect(after.runs.map((run) => [run.id, run.status])).toEqual(before.runs.map((run) => (
    [run.id, run.id === 'away-run-main' ? status : run.status]
  )))
})

it('saves the whole closed Board when the Profile refuses its change, and goes on', async () => {
  const profile = await openProfile()
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  profile.refuseDeltas((id) => id === 'away')
  const release = profile.hold()
  const saves = [
    profile.persistence.updateIdeaBoard!('away', addText(' one')),
    profile.persistence.updateIdeaBoard!('away', addText(' two')),
    profile.persistence.updateIdeaBoard!('other', addText(' three')),
  ]
  store().setCardText('open-note-1', 'typed')
  profile.persistence.schedule(captureCurrentProfileRendererCommitState())
  release()
  await Promise.all(saves)
  await profile.persistence.flush()

  expect(profile.sent.map(({ boardReplacements, boardDeltas = {} }) => (
    [Object.keys(boardReplacements).sort(), Object.keys(boardDeltas).sort()]
  ))).toEqual([
    [[], ['away']],
    [['away'], []],
    [[], ['away', 'open', 'other']],
    [['away', 'other'], ['open']],
  ])
  expect(versionText(profile.sent[1]!.boardReplacements.away!, 'away-version-main')).toBe('Start. one')
  expect(warned).toHaveBeenCalledTimes(2)
  warned.mockRestore()
  profile.refuseDeltas(() => false)
  await profile.persistence.updateIdeaBoard!('away', addText(' four'))
  expect(profile.sent).toHaveLength(5)
  expect(Object.keys(profile.sent[4]!.boardDeltas!)).toEqual(['away'])
  expect(store()).toMatchObject({ saveState: 'saved', profileStartupState: 'ready' })
  const { boards } = await profile.readSnapshot()
  expect(versionText(boards.away!, 'away-version-main')).toBe('Start. one two four')
  expect(versionText(boards.other!, 'other-version-main')).toBe('Start. three')
  expect(boards.open!.cards.find(({ id }) => id === 'open-note-1')!.blocks[0]!.text).toBe('typed')
})

async function saveWithNewBoard(order: 'new Board first' | 'closed Board first', wholeBoards: boolean) {
  const profile = await openProfile(undefined, { throughRouter: true, wholeBoards })
  profile.refuseDeltas((id) => id === 'away')
  const release = profile.hold()
  const saves: Promise<unknown>[] = []
  profile.beforeNewBoard(() => {
    saves.push(profile.persistence.updateIdeaBoard!('other', addText(' one')))
    if (order === 'closed Board first') saves.push(profile.persistence.updateIdeaBoard!('away', addText(' two')))
  })
  saves.push(profile.persistence.createOrdinaryIdea('New'))
  while (Object.keys(profile.persistence.getCachedBoards()).length < 4) await new Promise((resolve) => setTimeout(resolve, 1))
  if (order === 'new Board first') saves.push(profile.persistence.updateIdeaBoard!('away', addText(' two')))
  release()
  const outcomes = (await Promise.allSettled(saves)).map(({ status }) => status)
  const { ideas, boards } = await profile.readSnapshot()
  return {
    outcomes,
    sent: profile.sent.map(({ boardReplacements, boardDeltas = {} }) => (
      [Object.keys(boardReplacements), Object.keys(boardDeltas)].map((ids) => ids.map((id) => (boards[id] ? ideas.find((idea) => idea.id === id)!.name : 'not saved')).sort())
    )),
    boards: withoutRandomIds(ideas.map(({ id, name }) => [name, boards[id]])),
  }
}

it.each(['new Board first', 'closed Board first'] as const)('saves a new Board and text of a closed Board together, as whole-Board saves do (%s)', async (order) => {
  const changed = await saveWithNewBoard(order, false)
  const whole = await saveWithNewBoard(order, true)
  expect(changed.outcomes).toEqual(['fulfilled', 'fulfilled', 'fulfilled'])
  expect(changed.sent).toEqual([[[], ['other']], [['New', 'away'], []]])
  expect(whole.sent).toEqual([[['other'], []], [['New', 'away'], []]])
  expect(changed.outcomes).toEqual(whole.outcomes)
  expect(changed.boards).toEqual(whole.boards)
  expect(JSON.stringify(changed.boards)).toContain('Start. two')
})

it.each([
  ['deletes and sets', (board: SavedBoard, cards: SavedBoard['cards']) => {
    delete (board as Partial<SavedBoard>).cards
    board.cards = cards
  }],
  ['defines', (board: SavedBoard, cards: SavedBoard['cards']) => { Object.defineProperty(board, 'cards', { value: cards }) }],
  ['computes', (board: SavedBoard, cards: SavedBoard['cards']) => { Object.defineProperty(board, 'cards', { get: () => cards }) }],
] as const)('saves a part of a closed Board that the edit %s again', async (_name, replace) => {
  const profile = await openProfile()
  const cards = structuredClone(profile.persistence.getCachedBoards().away!.cards)
  cards[1]!.title = 'Replaced'
  await profile.persistence.updateIdeaBoard!('away', (board) => {
    replace(board, cards)
    return addText(' text')(board)
  })
  expect(Object.keys(profile.sent[0]!.boardReplacements)).toEqual(['away'])
  const saved = await profile.readBoard('away')
  expect(saved.cards[1]!.title).toBe('Replaced')
  expect(versionText(saved, 'away-version-main')).toBe('Start. text')
})

it('does not send an edit of the open Board a second time when the Profile refuses it', async () => {
  const profile = await openProfile()
  profile.refuseDeltas((id) => id === 'open')
  store().setCardText('open-note-1', 'typed')
  profile.persistence.schedule(captureCurrentProfileRendererCommitState())
  await expect(profile.persistence.flush()).rejects.toThrow()
  expect(profile.sent).toHaveLength(1)
})

it.each([true, false])('stops all saves after a conflict and keeps what the Profile holds (whole Boards: %s)', async (wholeBoards) => {
  const profile = await openProfile(undefined, { wholeBoards })
  stream('away', ' saved')
  await store().flushBackgroundIdeaWrites('away')
  profile.setRevision(1)
  const release = profile.hold()
  const failing = profile.persistence.updateIdeaBoard!('away', addText(' refused'))
  const waiting = profile.persistence.updateIdeaBoard!('other', addText(' never sent'))
  release()

  await expect(failing).rejects.toThrow()
  await expect(waiting).rejects.toThrow()
  await expect(profile.persistence.updateIdeaBoard!('away', addText(' late'))).rejects.toThrow()
  expect(profile.sent).toHaveLength(2)
  expect(store()).toMatchObject({ saveState: 'failed', profileStartupState: 'failed' })
  const { boards } = await profile.readSnapshot()
  expect(versionText(boards.away!, 'away-version-main')).toBe('Start. saved')
  expect(versionText(boards.other!, 'other-version-main')).toBe('Start.')
})

it('builds the next change on the Boards that another program saved', async () => {
  const profile = await openProfile()
  stream('away', ' mine')
  await store().flushBackgroundIdeaWrites('away')
  await profile.persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
  const waiting = profile.persistence.updateIdeaBoard!('away', addText(' after'))
  const { boardDeltas: _sent, ...earlier } = profile.sent.at(-1)!
  const mine = profile.persistence.getCachedBoards().away!
  const byAgent = await profile.owner.commitGuiProjection(JSON.parse(JSON.stringify({
    generation: 100,
    expectedRevision: (await profile.readSnapshot()).revision,
    clientTxnId: 'txn-agent',
    idempotencyKey: 'key-agent',
    committedAt: new Date(NOW).toISOString(),
    context: { trustedActorId: ACTOR, ordinaryNewIdeas: [] },
    projection: {
      ...earlier,
      profileId: 'profile-background',
      profileSettings: [],
      boardReplacements: { away: {
        ...mine,
        outputs: (await profile.readBoard('away')).outputs,
        cards: mine.cards.map((card) => (card.id === 'away-note-3' ? { ...card, title: 'By another program' } : card)),
        intentLog: [...mine.intentLog!, { ...mine.intentLog!.at(-1)!, id: 'agent-event', actorId: ACTOR, at: new Date(NOW).toISOString() }],
      } },
    },
  })))
  if (!byAgent.ok) throw new Error(byAgent.message)
  profile.setRevision(byAgent.value.revision)
  expect(profile.persistence.applyAuthoritativeSnapshot(await profile.readSnapshot()).status).toBe('applied')
  await profile.persistence.finishAuthoritativeMutation()
  await waiting

  expect(Object.keys(profile.sent.at(-1)!.boardReplacements)).toEqual(['away'])
  await profile.persistence.updateIdeaBoard!('away', addText(' more'))
  expect(profile.sent.at(-1)!.boardDeltas!.away!.baseIntentLogLength).toBe(4)
  const saved = await profile.readBoard('away')
  expect(versionText(saved, 'away-version-main')).toBe('Start. mine after more')
  expect(saved.cards.find(({ id }) => id === 'away-note-3')!.title).toBe('By another program')
  expect(saved.intentLog).toHaveLength(4)
})

it('reports saving until the text is in the Profile', async () => {
  const profile = await openProfile()
  const release = profile.hold()
  stream('away', ' held')
  const written = store().flushBackgroundIdeaWrites('away')
  await vi.waitFor(() => expect(profile.sent).toHaveLength(1))
  let durable = false
  const flushed = profile.persistence.flush().then((receipt) => { durable = true; return receipt })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(store().saveState).toBe('saving')
  expect(durable).toBe(false)
  expect(versionText(await profile.readBoard('away'), 'away-version-main')).toBe('Start.')

  release()
  expect(await flushed).toMatchObject({ generation: 1, nativeGeneration: 1, revision: 2 })
  await written
  expect(store().saveState).toBe('saved')
  expect(profile.persistence.getCommittedGeneration!()).toBe(1)
  expect(versionText(await profile.readBoard('away'), 'away-version-main')).toBe('Start. held')
})

it('keeps all text when the Board is opened and left again while it streams', async () => {
  const profile = await openProfile()
  stream('away', ' closed-1')
  await store().flushBackgroundIdeaWrites('away')
  stream('away', ' closed-2')
  const opening = store().loadIdea('away')
  stream('away', ' opening')
  const flushedWhileOpening = store().flushBackgroundIdeaWrites('away')
  await opening
  await flushedWhileOpening
  expect(store().currentIdeaId).toBe('away')
  await store().flushBackgroundIdeaWrites('away')
  stream('away', ' live')
  expect(versionText(store().snapshot(), 'away-version-main')).toBe('Start. closed-1 closed-2 opening live')
  const leaving = store().loadIdea('open')
  stream('away', ' leaving')
  const flushedWhileLeaving = store().flushBackgroundIdeaWrites('away')
  await leaving
  await flushedWhileLeaving
  stream('away', ' closed-3')
  await store().finishRun('away-run-main', 'away')
  await profile.persistence.flush()

  const { boards } = await profile.readSnapshot()
  expect(versionText(boards.away!, 'away-version-main'))
    .toBe('Start. closed-1 closed-2 opening live leaving closed-3')
  expect(boards.away!.runs.find(({ id }) => id === 'away-run-main')!.status).toBe('done')
  expect(withoutServiceFields(profile.persistence.getCachedBoards())).toEqual(withoutServiceFields(boards))
})

it('keeps text that arrives for the open Board while another Board replaces it', async () => {
  const profile = await openProfile()
  const release = profile.hold()
  const saving = profile.persistence.updateIdeaBoard!('other', addText(' first'))
  const opening = store().loadIdea('away')
  await new Promise((resolve) => setTimeout(resolve, 20))
  stream('open', ' while', ' opening')
  await new Promise((resolve) => setTimeout(resolve, 300))
  expect(store().currentIdeaId).toBe('open')
  release()
  await Promise.all([saving, opening])
  await store().flushBackgroundIdeaWrites('open')
  await profile.persistence.flush()

  expect(store().currentIdeaId).toBe('away')
  expect(versionText(await profile.readBoard('open'), 'open-version-main')).toBe('Start. while opening')
})

it('keeps all text when the Board is renamed and duplicated while it streams', async () => {
  const profile = await openProfile()
  stream('away', ' one')
  const renaming = store().renameIdea('away', 'New name')
  stream('away', ' two')
  await renaming
  await store().flushBackgroundIdeaWrites('away')
  const duplicating = profile.persistence.duplicateIdea('away', 'Copy')
  const during = profile.persistence.updateIdeaBoard!('away', addText(' three'))
  const { receipt } = await duplicating
  await during
  await profile.persistence.flush()

  const saved = await profile.readSnapshot()
  expect(saved.ideas.find(({ id }) => id === 'away')!.name).toBe('New name')
  expect(versionText(saved.boards.away!, 'away-version-main')).toBe('Start. one two three')
  const copy = saved.boards[receipt.targetIdeaId]!
  expect(copy.outputs[0]!.versions[1]!.text).toBe('Start. one two')
  expect(copy.cards).toHaveLength(saved.boards.away!.cards.length)
})

it('drops the text of a deleted Board and nothing else', async () => {
  const profile = await openProfile()
  stream('away', ' gone')
  stream('other', ' kept-1')
  const deleting = store().deleteIdea('away')
  stream('away', ' later')
  stream('other', ' kept-2')
  await deleting
  await store().flushBackgroundIdeaWrites()
  await profile.persistence.flush()

  expect(store()).toMatchObject({ saveState: 'saved', profileStartupState: 'ready' })
  const saved = await profile.readSnapshot()
  expect(saved.ideas.map(({ id }) => id)).toEqual(['open', 'other'])
  expect(versionText(saved.boards.other!, 'other-version-main')).toBe('Start. kept-1 kept-2')
})

it('has all text in the Profile file when the app quits while a closed Board streams', async () => {
  const profile = await openProfile()
  const target = new EventTarget()
  const acknowledged = new Promise<{ ok: boolean }>((resolve) => {
    target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, (event) => (
      resolve((event as CustomEvent<{ ok: boolean }>).detail)
    ))
  })
  const dispose = registerProfileRendererCheckpointHandler(
    target, profileRendererCheckpointPersistence(), captureCurrentProfileRendererCommitState,
  )
  const release = profile.hold()
  stream('away', ' first')
  const written = store().flushBackgroundIdeaWrites('away')
  await vi.waitFor(() => expect(profile.sent).toHaveLength(1))
  stream('away', ' last words')
  target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, { detail: { token: 'quit' } }))
  release()
  expect(await acknowledged).toMatchObject({ ok: true })
  await written
  dispose()
  await profile.owner.close()

  const reopened = acquireSqliteProfileOwner({ databasePath: profile.databasePath, automaticRecoveryPoints: false })
  if (!reopened.ok) throw new Error(reopened.message)
  openOwners.push(reopened.value)
  const saved = await reopened.value.snapshot()
  if (!saved.ok) throw new Error(saved.message)
  expect(versionText(saved.value.boards.away!, 'away-version-main')).toBe('Start. first last words')
})

function randomSteps(seed: number, count: number) {
  let state = seed
  const next = (limit: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state / 2 ** 32 * limit)
  }
  return Array.from({ length: count }, (_, index) => ({
    kind: next(16), board: ['open', 'away', 'other'][next(3)]!, version: ['main', 'digest'][next(2)]!, index,
  }))
}

const withoutAttemptNumbers = (saved: unknown) => JSON.parse(
  JSON.stringify(saved).replaceAll(new RegExp(`"${ACTOR}:\\d+"`, 'g'), `"${ACTOR}"`),
) as unknown

async function profileAfterRandomSteps(seed: number, route: 'whole Boards' | 'changes' | 'refused changes') {
  const profile = await openProfile(undefined, { wholeBoards: route === 'whole Boards' })
  if (route === 'refused changes') profile.refuseDeltas((id, activeIdeaId) => id !== activeIdeaId)
  const outcomes: string[] = []
  const settled = (work: Promise<unknown>) => work.then(() => 'done', () => 'refused').then((outcome) => outcomes.push(outcome))
  const waiting: Promise<unknown>[] = []
  let release: (() => void) | undefined
  const letGo = async () => {
    release?.()
    release = undefined
    await Promise.all(waiting.splice(0))
  }
  for (const { kind, board, version, index } of randomSteps(seed, 60)) {
    const run = `${board}-run-${version}`
    if (kind < 6) store().appendVersionText(`${board}-version-${version}`, ` w${index}`, board)
    else if (kind === 6) store().recordRunToolStep(run, { kind: 'search', detail: `step ${index}` }, board)
    else if (kind === 7) store().resetVersionText(`${board}-version-${version}`, board)
    else if (kind === 8) store().setCardText(`${store().currentIdeaId}-note-${index % 40}`, `typed ${index}`)
    else if (kind === 9) waiting.push(profile.persistence.updateIdeaBoard!(board, retitle(`Title ${index}`)))
    else if (kind === 10) waiting.push(store().flushBackgroundIdeaWrites())
    else if (kind === 11 && !release) release = profile.hold()
    else if (kind === 12) await letGo()
    else if (kind === 13) {
      await letGo()
      await store().loadIdea(board)
    } else if (kind === 14 && index > 20) {
      await letGo()
      const settle = [store().finishRun, store().cancelRun][index % 2]!
      await settled(settle(run, board, { finalText: `Final ${index}` }))
    } else if (kind === 15) {
      await letGo()
      await settled(store().renameIdea(board, `Name ${index}`))
    }
  }
  await letGo()
  await store().flushBackgroundIdeaWrites()
  profile.persistence.schedule(captureCurrentProfileRendererCommitState())
  await profile.persistence.flush()
  expect(store()).toMatchObject({ saveState: 'saved', profileStartupState: 'ready' })
  const { revision: _revision, ...saved } = await profile.readSnapshot()
  expect(withoutServiceFields(profile.persistence.getCachedBoards())).toEqual(withoutServiceFields(saved.boards))
  const closedChanges = profile.sent.filter(({ activeIdeaId, boardDeltas = {} }) => (
    Object.keys(boardDeltas).some((id) => id !== activeIdeaId)
  )).length
  return {
    closedChanges,
    outcomes,
    saved: JSON.parse(JSON.stringify(withoutRandomIds(saved)).replace(/"2026-08-01T00:0\d:[\d.]+Z"/g, '"now"')) as unknown,
  }
}

it.each([1, 2, 3, 4, 5, 6, 7, 8])('ends in the same Profile as whole-Board saves after 60 random steps (seed %i)', async (seed) => {
  const whole = await profileAfterRandomSteps(seed, 'whole Boards')
  expect(whole.closedChanges).toBe(0)
  for (const route of ['changes', 'refused changes'] as const) {
    const changed = await profileAfterRandomSteps(seed, route)
    expect(changed.closedChanges).toBeGreaterThan(0)
    expect(changed.outcomes).toEqual(whole.outcomes)
    const comparable = route === 'refused changes' ? withoutAttemptNumbers : (saved: unknown) => saved
    expect(comparable(changed.saved)).toEqual(comparable(whole.saved))
  }
})
