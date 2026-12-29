import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import * as aiAccess from '../src/brain/aiAccess'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, isProfileMutationAdmitted, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import {
  cancelConversation,
  makeConversationVariations,
  runConversation,
  type ConversationRunOptions,
  type ConversationStream,
} from '../src/brain/conversationRunner'
import { runCard } from '../src/brain/runEngine'
import { userMessage } from '../src/brain/transcript'
import { rememberRunsLeftRunning } from '../src/graph/store/endedRuns'
import type { ConversationProvenance, SavedBoard, TranscriptMessage } from '../src/graph/types'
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
const roots: string[] = []
const owners: SqliteProfileOwnerCoordinator[] = []

beforeEach(resetGraphPersistenceForTests)

afterEach(async () => {
  resetGraphPersistenceForTests()
  for (const owner of owners.splice(0)) await owner.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const message = (id: string, text: string, streaming: boolean): TranscriptMessage => (
  { id, speakerKind: 'participant', speakerName: 'One', text, turnNumber: 1, streaming } as TranscriptMessage
)

const run = (id: string, kind: 'ask' | 'conversation') => ({
  id: `run-${id}`, kind, startedAt: AT, askAiCardId: id, model: 'synthetic-model', usedCardIds: [id],
  usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'Synthetic', status: 'running',
  producedVersionId: `version-${id}`,
})

const conversation: ConversationProvenance = {
  settings: { topic: 'Topic', style: 'debate', turnsPerParticipant: 1 },
  participants: [],
  sharedContext: [],
  topLevelMods: [],
  turns: [],
}

const conversationBoard = (speaker: string) => ({
  version: 1,
  cards: [
    { id: 'talk', kind: 'conversation', blocks: [{ id: 'talk-block', text: 'Topic' }], position: { x: 0, y: 0 } },
    { id: 'speaker', kind: 'askAi', title: speaker, blocks: [{ id: 'speaker-block', text: 'For' }], position: { x: -400, y: 0 } },
  ],
  connections: [{
    id: 'speaks', from: { cardId: 'speaker' }, to: { cardId: 'talk' }, strength: 'strong', polarity: 'helps', role: 'feeds',
  }],
  outputs: [],
  runs: [],
  updatedAt: AT,
} as unknown as SavedBoard)

const boardWithRuns = {
  version: 1,
  cards: [
    { id: 'ask', kind: 'askAi', blocks: [{ id: 'ask-block', text: 'Question' }], position: { x: 0, y: 0 } },
    { id: 'result', kind: 'result', blocks: [], position: { x: 400, y: 0 } },
    { id: 'talk', kind: 'conversation', blocks: [], position: { x: 0, y: 400 } },
  ],
  connections: [],
  outputs: [
    {
      id: 'output-ask', resultCardId: 'result',
      versions: [{ id: 'version-ask', number: 1, text: 'Copy', createdAt: AT, fromRunId: 'run-ask' }],
    },
    {
      id: 'output-talk', resultCardId: 'talk',
      versions: [{
        id: 'version-talk', number: 1, text: '', createdAt: AT, fromRunId: 'run-talk',
        transcript: [message('line', 'Copy', true)],
      }],
    },
  ],
  runs: [run('ask', 'ask'), { ...run('talk', 'conversation'), conversation }],
  updatedAt: AT,
} as unknown as SavedBoard

const seedWith = (activeIdeaId: string, running: SavedBoard): ProfileSnapshot => ({
  profileId: 'profile-synthetic',
  revision: 1,
  versions: PROFILE_CONTRACT_VERSIONS,
  activeIdeaId,
  ideas: ['other', 'running'].map((id) => ({ id, name: id, createdAt: AT, updatedAt: AT, lastOpenedAt: AT })),
  boards: {
    other: { version: 1, cards: [], connections: [], outputs: [], runs: [], updatedAt: AT },
    running,
  },
  modTemplates: [],
  modInstances: [],
  profileSettings: [],
  migrationLedger: [],
  recoveryPoints: [],
  compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
})

const store = () => useGraph.getState()

function streamAnswer(text: string) {
  store().appendVersionText('version-ask', text, 'running')
  void store().flushBackgroundIdeaWrites('running')
}

async function openEido(activeIdeaId = 'other', running = boardWithRuns) {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-transfer-'))
  roots.push(root)
  const picked: { path?: string; whileOpen?: () => void } = {}
  let owner!: SqliteProfileOwnerCoordinator
  const host = createProfileUtilityHost({
    acquireProfileOwner: (options) => {
      const acquired = acquireSqliteProfileOwner({
        ...options, seed: seedWith(activeIdeaId, running), automaticRecoveryPoints: false,
      })
      if (acquired.ok) owners.push(owner = acquired.value)
      return acquired
    },
  })
  const ready = await host.initialize({
    route: 'active-owner', databasePath: path.join(root, 'profile.sqlite'), portableTempRoot: path.join(root, 'portable'),
  })
  if (ready.kind !== 'ready') throw new Error('Synthetic Profile did not open')
  let count = 0
  const nextId = (kind: string) => `${kind}-${root.slice(-6)}-${count += 1}`
  const pickWhileStreaming = async () => {
    streamAnswer(' and more')
    picked.whileOpen?.()
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    return picked.path
  }
  const router = await createInstalledProfileRouter({
    client: {
      ready: async () => ready,
      request: async (operation: ProfileUtilityOperation, payload: never) => (
        (await host.handle(createProfileUtilityRequest(nextId('request'), operation, payload))).result
      ),
      onTerminalLoss: () => () => {},
    } as unknown as ProfileUtilityClient,
    trustedActorId: 'actor-trusted-owner',
    createHydrationEpoch: () => nextId('epoch'),
    createIdentity: () => ({
      clientTxnId: nextId('txn'), idempotencyKey: nextId('key'), committedAt: new Date().toISOString(),
    }),
    choosePortableExportPath: async () => path.join(root, 'backup.zip'),
    chooseIdeaExportPath: async () => path.join(root, 'board.zip'),
    choosePortableRestorePath: pickWhileStreaming,
    choosePortableImportPath: pickWhileStreaming,
  })
  const routed = createInstalledProfileBridge((_channel, request) => router.route(request as ProfileBridgeRequest))
  const bridge: InstalledProfileBridge = {
    ...routed,
    restoreRecovery: (copyId) => {
      const restored = routed.restoreRecovery(copyId)
      streamAnswer(' and more')
      return restored
    },
  }
  const persistence = createProfileRendererPersistence(bridge)
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  rememberRunsLeftRunning([])
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()
  return {
    pick: (name?: string, whileOpen?: () => void) => {
      picked.path = name && path.join(root, name)
      picked.whileOpen = whileOpen
    },
    makeEarlierCopy: async () => {
      expect(await owner.createRecoveryPoint()).toMatchObject({ ok: true })
      return (await store().listEarlierCopies())[0]!.id
    },
    savedBoard: async (id: string) => {
      await store().flushBackgroundIdeaWrites()
      await persistence.flush()
      const snapshot = await owner.snapshot()
      if (!snapshot.ok) throw new Error(snapshot.message)
      return snapshot.value.boards[id]!
    },
  }
}

type Eido = Awaited<ReturnType<typeof openEido>>

const restoreFrom: Record<string, (eido: Eido) => Promise<() => Promise<unknown>>> = {
  'a full backup': async (eido) => {
    expect(await store().exportFullBackup()).toBe(true)
    eido.pick('backup.zip')
    return () => store().restoreFullBackupFromNative()
  },
  'an earlier copy': async (eido) => {
    const copyId = await eido.makeEarlierCopy()
    return () => store().restoreEarlierCopy(copyId)
  },
}

async function expectSavingGoesOn(eido: Eido) {
  const kept = store().addCard('note', { x: 0, y: 800 })
  expect((await eido.savedBoard(store().currentIdeaId!)).cards.map(({ id }) => id)).toContain(kept)
  expect(store()).toMatchObject({ profileStartupState: 'ready', saveState: 'saved' })
}

const versionText = (board: SavedBoard, id = 'version-ask') => (
  board.outputs.flatMap(({ versions }) => versions).find((version) => version.id === id)!.text
)

it.each(Object.keys(restoreFrom))('restores %s while the Run of a closed Board saves its answer', async (source) => {
  const eido = await openEido()
  const restore = await restoreFrom[source]!(eido)

  expect(await restore()).toBe(true)
  await expectSavingGoesOn(eido)

  streamAnswer(' at the end')
  store().recordRunToolStep('run-ask', { tool: 'web_search', query: 'late', at: AT } as never, 'running')
  store().resetVersionText('version-ask', 'running')
  const untouched = await eido.savedBoard('running')
  expect(versionText(untouched)).toBe('Copy')
  expect(untouched.runs[0]).toEqual(boardWithRuns.runs[0])

  await expect(store().finishRun('run-ask', 'running', { finalText: 'Late answer' })).rejects.toThrow('restored')
  const ended = await eido.savedBoard('running')
  expect(versionText(ended)).toBe('Copy')
  expect(ended.runs[0]).toMatchObject({ status: 'canceled' })
  await expectSavingGoesOn(eido)
})

const refusedTransfers: [string, string | undefined, () => Promise<unknown>][] = [
  ['a cancelled import', undefined, () => store().importIdeaFromNative()],
  ['an import of a file that cannot be read', 'missing.zip', () => store().importIdeaFromNative()],
  ['a cancelled restore', undefined, () => store().restoreFullBackupFromNative()],
  ['a restore of a file that cannot be read', 'missing.zip', () => store().restoreFullBackupFromNative()],
]

it.each(refusedTransfers)('keeps the answer of a closed Board after %s', async (_name, file, transfer) => {
  const eido = await openEido()
  eido.pick(file)

  expect(await transfer()).toBe(false)
  streamAnswer(' at the end')
  await expectSavingGoesOn(eido)
  expect(versionText(await eido.savedBoard('running'))).toBe('Copy and more at the end')
  await store().finishRun('run-ask', 'running', { finalText: 'Full answer' })
  expect(versionText(await eido.savedBoard('running'))).toBe('Full answer')
})

it('imports a Board while the Run of a closed Board saves its answer', async () => {
  const eido = await openEido()
  expect(await store().exportIdea('other')).toBe(true)
  eido.pick('board.zip')

  expect(await store().importIdeaFromNative()).toBe(true)
  await expectSavingGoesOn(eido)
  expect(store().ideas).toHaveLength(3)
  expect(versionText(await eido.savedBoard('running'))).toBe('Copy and more')
})

it('duplicates a closed Board while its Run saves its answer', async () => {
  const eido = await openEido()
  streamAnswer(' and')
  streamAnswer(' more')
  const duplicated = store().duplicateIdea('running', 'Twin')
  streamAnswer(' at the end')
  await duplicated

  await expectSavingGoesOn(eido)
  expect(store().ideas).toHaveLength(3)
  expect(versionText(await eido.savedBoard('running'))).toBe('Copy and more at the end')
})

it('keeps the restored text of the open Board when an earlier Run goes on, stops or fails', async () => {
  const eido = await openEido('running')
  const restore = await restoreFrom['a full backup']!(eido)
  expect(await restore()).toBe(true)

  store().resetVersionText('version-ask', 'running')
  streamAnswer(' at the end')
  await expectSavingGoesOn(eido)
  store().appendVersionText('version-ask', ' late', 'running')
  store().recordRunToolStep('run-ask', { tool: 'web_search', query: 'late', at: AT } as never, 'running')
  await expectSavingGoesOn(eido)
  const restored = await eido.savedBoard('running')
  expect(restored.runs.map(({ status }) => status)).toEqual(['canceled', 'canceled'])
  expect(versionText(restored)).toBe('Copy')

  await store().failRun('run-ask', 'errGeneric', 'running', { cleanupEmptyResult: true })
  await store().cancelRun('run-talk', 'running', { finalText: 'Late' })
  const ended = await eido.savedBoard('running')
  expect(ended.runs.map(({ status }) => status)).toEqual(['canceled', 'canceled'])
  expect(versionText(ended)).toBe('Copy')
  expect(ended.outputs[1]!.versions[0]!.transcript).toEqual([message('line', 'Copy', false)])
})

it('lets a Run that starts after the restore write its answer', async () => {
  const eido = await openEido('running')
  expect(await (await restoreFrom['a full backup']!(eido))()).toBe(true)

  const { runId, versionId } = store().beginRun('ask', {
    text: 'Synthetic', model: 'synthetic-model', usedCardIds: ['ask'], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  store().appendVersionText(versionId, 'New', 'running')
  await store().finishRun(runId, 'running', { finalText: 'New answer' })
  store().finishConversationRun('run-talk')
  expect((await eido.savedBoard('running')).runs[1]).toMatchObject({ id: 'run-talk', status: 'canceled' })
  useGraph.setState(({ settings }) => ({ settings: { ...settings, model: 'synthetic-model' } }))
  store().continueConversationRun('talk', 'version-talk', conversation)
  store().appendTranscriptMessage('version-talk', message('next', 'Next', false))
  store().finishConversationRun('run-talk')

  const board = await eido.savedBoard('running')
  expect(versionText(board, versionId)).toBe('New answer')
  expect(board.runs.find(({ id }) => id === runId)).toMatchObject({ status: 'done' })
  expect(board.runs.find(({ id }) => id === 'run-talk')).toMatchObject({ status: 'done' })
  expect(board.outputs[1]!.versions[0]!.transcript!.map(({ id }) => id)).toEqual(['line', 'next'])
})

it('keeps the restored text when an earlier Run is stopped', async () => {
  const eido = await openEido('running')
  expect(await (await restoreFrom['a full backup']!(eido))()).toBe(true)

  await store().cancelRun('run-ask', 'running', { finalText: 'Late answer' })
  const ended = await eido.savedBoard('running')
  expect(ended.runs[0]).toMatchObject({ status: 'canceled' })
  expect(versionText(ended)).toBe('Copy')
})

it('ends a Run that finishes while the restore goes on', async () => {
  const eido = await openEido()
  const restoring = (await restoreFrom['a full backup']!(eido))()
  const finished = expect(store().finishRun('run-ask', 'running', { finalText: 'Late answer' })).rejects.toThrow('restored')

  expect(await restoring).toBe(true)
  await finished
  const ended = await eido.savedBoard('running')
  expect(ended.runs[0]).toMatchObject({ status: 'canceled' })
  expect(versionText(ended)).toBe('Copy')
})

it('keeps a message typed into a conversation that was running in the backup', async () => {
  const eido = await openEido('running')
  expect(await (await restoreFrom['a full backup']!(eido))()).toBe(true)

  store().appendTranscriptMessage('version-talk', userMessage('My question'))
  expect((await eido.savedBoard('running')).outputs[1]!.versions[0]!.transcript!.map(({ text }) => text))
    .toEqual(['Copy', 'My question'])
})

function heldAnswer() {
  let start!: () => void
  let end!: () => void
  let write!: (chunk: string) => void
  let restart!: () => void
  let signal!: AbortSignal
  const started = new Promise<void>((resolve) => { start = resolve })
  const ended = new Promise<void>((resolve) => { end = resolve })
  const stream: ConversationStream = async (_instruction, options) => {
    write = options.onChunk
    restart = options.onAnswerRestart!
    signal = options.signal!
    start()
    await ended
    return 'Done'
  }
  return {
    stream, started, end,
    write: (chunk: string) => write(chunk),
    restart: () => restart(),
    stopped: () => signal.aborted,
  }
}

const answerWith = (text: string): ConversationStream => async (_instruction, { onChunk }) => {
  onChunk(text)
  return text
}

async function openConversation(speaker = 'One') {
  const eido = await openEido('running', conversationBoard(speaker))
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic-key', model: 'synthetic-model', models: ['synthetic-model'] },
  }))
  return eido
}

async function talk(options: ConversationRunOptions) {
  const outcome = await runConversation('talk', { rounds: 1, ...options })
  if (!outcome.ok || !outcome.versionId) throw new Error('Synthetic conversation did not run')
  return { status: outcome.status, versionId: outcome.versionId }
}

const conversationOn = ({ outputs, runs }: Pick<SavedBoard, 'outputs' | 'runs'>) => ({
  lines: outputs[0]!.versions[0]!.transcript!.map(({ text }) => text),
  status: runs[0]!.status,
})

it.each(Object.keys(restoreFrom))('keeps a finished conversation as it was in %s when it was continued later', async (source) => {
  const eido = await openConversation()
  const { versionId } = await talk({ stream: answerWith('First answer') })
  await expectSavingGoesOn(eido)
  const restore = await restoreFrom[source]!(eido)
  const old = heldAnswer()
  const continued = talk({
    stream: old.stream, continueInVersionId: versionId, leadingUserMessage: 'Old question', rounds: 2,
  })
  await old.started
  old.write('Old answer')

  expect(await restore()).toBe(true)
  old.write(' late')
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['First answer'], status: 'done' })

  const next = heldAnswer()
  const asked = talk({ stream: next.stream, continueInVersionId: versionId, leadingUserMessage: 'New question' })
  await next.started
  old.end()
  expect(await continued).toMatchObject({ status: 'canceled' })
  expect(conversationOn(store())).toMatchObject({ status: 'running' })
  next.write('New answer')
  next.end()
  expect(await asked).toMatchObject({ status: 'done' })
  expect(conversationOn(await eido.savedBoard('running')))
    .toEqual({ lines: ['First answer', 'New question', 'New answer'], status: 'done' })
})

it.each(['running', 'other'])('ends a conversation that was running in the backup while the %s Board is open', async (open) => {
  const eido = await openConversation()
  const old = heldAnswer()
  const running = talk({ stream: old.stream })
  await old.started
  old.write('Half')
  await expectSavingGoesOn(eido)
  if (open === 'other') await store().loadIdea('other')
  const restore = await restoreFrom['an earlier copy']!(eido)
  old.write(' and more')

  expect(await restore()).toBe(true)
  old.write(' late')
  await store().flushBackgroundIdeaWrites()
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['Half'], status: 'canceled' })
  old.end()
  await running
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['Half'], status: 'canceled' })
})

it.each(Object.keys(restoreFrom))('writes no answer into %s when it ends during the restore', async (source) => {
  const eido = await openConversation()
  const old = heldAnswer()
  let requests = 0
  const running = talk({ stream: (...asked) => { requests += 1; return old.stream(...asked) }, rounds: 3 })
  await old.started
  old.write('Half')
  await expectSavingGoesOn(eido)
  await store().loadIdea('other')
  const restore = await restoreFrom[source]!(eido)
  const before = conversationOn(await eido.savedBoard('running'))

  const restoring = restore()
  old.write(' and more')
  old.end()
  expect(await restoring).toBe(true)
  await running.catch(() => undefined)
  await expectSavingGoesOn(eido)
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['Half'], status: 'canceled' })
  expect(before.lines[0]).toContain('Half')
  expect(requests).toBeLessThanOrEqual(2)
  expect(old.stopped()).toBe(true)
})

it.each([
  ['a full backup is cancelled', async (eido: Eido) => {
    eido.pick(undefined)
    return store().restoreFullBackupFromNative()
  }],
  ['a full backup fails', async (eido: Eido) => {
    writeFileSync(path.join(roots.at(-1)!, 'broken.zip'), 'Not a backup')
    eido.pick('broken.zip')
    return store().restoreFullBackupFromNative()
  }],
  ['an earlier copy fails', () => store().restoreEarlierCopy('missing-copy')],
].flatMap(([name, restore]) => ['running', 'other'].map((open) => ({ name, restore, open }) as {
  name: string; restore: (eido: Eido) => Promise<unknown>; open: string
})))('goes on with a conversation when the restore of $name while the $open Board is open', async ({ restore, open }) => {
  const eido = await openConversation()
  const answer = heldAnswer()
  let requests = 0
  const talking = talk({
    stream: (...asked) => (requests++ ? answerWith('Second answer') : answer.stream)(...asked), rounds: 2,
  })
  await answer.started
  answer.write('First')
  if (open === 'other') await store().loadIdea('other')

  expect(await restore(eido).catch(() => false)).toBe(false)
  expect(answer.stopped()).toBe(false)
  answer.write(' answer')
  answer.end()
  expect(await talking).toMatchObject({ status: 'done' })
  expect(requests).toBe(2)
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['First answer', 'Second answer'], status: 'done' })
  await expectSavingGoesOn(eido)
})

it('starts the conversation that is asked for during an import when the import is cancelled', async () => {
  const eido = await openConversation()
  let starting!: ReturnType<typeof talk>
  eido.pick(undefined, () => { starting = talk({ stream: answerWith('Late') }) })
  expect(await store().importIdeaFromNative()).toBe(false)
  expect(await starting).toMatchObject({ status: 'done' })
  await store().flushBackgroundIdeaWrites()
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['Late'], status: 'done' })
  await expectSavingGoesOn(eido)
})

it.each([
  ['a cancelled import', () => store().importIdeaFromNative()],
  ['a cancelled restore', () => store().restoreFullBackupFromNative()],
])('keeps a paid summary and goes on after %s', async (_name, transfer) => {
  const eido = await openConversation()
  const note = store().addCard('note', { x: -800, y: 0 })
  store().setCardText(note, 'LONG-NOTE '.repeat(2_000))
  useGraph.setState(({ connections, settings }) => ({
    settings: { ...settings, compactionMode: 'eager' },
    connections: [...connections, {
      id: 'long', from: { cardId: note }, to: { cardId: 'speaker' }, strength: 'weak', polarity: 'helps', role: 'feeds',
    }],
  }))
  let summaries = 0
  let instruction = ''
  const options: ConversationRunOptions = {
    compactionStream: async (_instruction, { onChunk }) => {
      summaries += 1
      await new Promise<void>((resolve) => {
        eido.pick(undefined, resolve)
        void transfer()
      })
      expect(isProfileMutationAdmitted()).toBe(false)
      onChunk('PAID SUMMARY')
      return ''
    },
    stream: async (sent, { onChunk }) => { instruction = sent; onChunk('Answer'); return '' },
  }
  expect(await talk(options)).toMatchObject({ status: 'done' })
  expect(instruction).toContain('PAID SUMMARY')
  expect(await talk(options)).toMatchObject({ status: 'done' })
  expect(summaries).toBe(1)
  await expectSavingGoesOn(eido)
})

it('continues an old conversation with its own AI when the person leaves for a Board with another AI', async () => {
  const { versionId } = await openConversation().then(() => talk({ stream: answerWith('Old answer') }))
  const { aiSettings, ...boardWithoutAiSettings } = store().snapshot()
  expect(aiSettings).toBeDefined()
  resetGraphPersistenceForTests()
  const eido = await openEido('running', boardWithoutAiSettings)
  const useModel = (model: string) => useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic-key', model, models: [model] },
  }))
  useModel('synthetic-model')
  const { resolveEngineAiAccess } = aiAccess
  const access = vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementationOnce(async (...asked) => {
    await store().loadIdea('other')
    useModel('other-model')
    return resolveEngineAiAccess(...asked)
  })
  onTestFinished(() => access.mockRestore())
  const models: string[] = []
  expect(await runConversation('talk', {
    rounds: 1, continueInVersionId: versionId,
    stream: async (instruction, options) => { models.push(options.model); return answerWith('Next')(instruction, options) },
  })).toMatchObject({ status: 'done' })
  expect(store().currentIdeaId).toBe('other')
  expect(models).toEqual(['synthetic-model'])
  expect((await eido.savedBoard('running')).runs[0]).toMatchObject({ status: 'done', model: 'synthetic-model' })
})

it.each([
  { gone: 'the first one', isNewCard: false },
  { gone: 'the Conversation Card', isNewCard: true },
])('makes no further variation when a restore takes away $gone', async ({ isNewCard }) => {
  const eido = await openConversation()
  const restore = await restoreFrom['a full backup']!(eido)
  const conversationCard = isNewCard ? store().addCard('conversation', { x: 0, y: 900 }) : 'talk'
  if (isNewCard) {
    useGraph.setState(({ connections }) => ({
      connections: [...connections, {
        id: 'speaks-too', from: { cardId: 'speaker' }, to: { cardId: conversationCard },
        strength: 'strong', polarity: 'helps', role: 'feeds',
      }],
    }))
  }
  const { finishConversationRun } = store()
  onTestFinished(() => useGraph.setState({ finishConversationRun }))
  let requests = 0
  let requestsForOne = 0
  let restoring: Promise<unknown> = Promise.resolve()
  useGraph.setState({
    finishConversationRun: (runId) => {
      finishConversationRun(runId)
      requestsForOne = requests
      restoring = restore()
    },
  })
  const outcome = await makeConversationVariations(conversationCard, 2, {
    stream: async (...asked) => { requests += 1; return answerWith(`Answer ${requests}`)(...asked) },
  })
  expect(await restoring).toBe(true)
  expect(outcome).toMatchObject({ ok: true, status: 'canceled' })
  expect(requests).toBe(requestsForOne)
  expect(await eido.savedBoard('running')).toMatchObject({ outputs: [], runs: [] })
})

it('compacts no further Group for a single AI answer when a restore starts after the first summary', async () => {
  const eido = await openConversation()
  for (const id of ['one', 'two']) {
    const group = store().addCard('group', { x: -800, y: id === 'one' ? 0 : 900 })
    store().setCardTitle(group, `Facts ${id}`)
    const fact = store().addCard('note', { x: -800, y: id === 'one' ? 20 : 920 })
    store().setCardText(fact, `SYNTHETIC-FACT ${id}`)
    useGraph.setState(({ cards, connections }) => ({
      cards: cards.map((card) => card.id === fact ? { ...card, groupId: group } : card),
      connections: [...connections, {
        id: `facts-${id}`, from: { cardId: group }, to: { cardId: 'speaker' }, strength: 'strong', polarity: 'helps', role: 'feeds',
        meta: { groupMode: 'compress' },
      }],
    }))
  }
  await expectSavingGoesOn(eido)
  const restore = await restoreFrom['a full backup']!(eido)
  const { finishRun } = store()
  onTestFinished(() => useGraph.setState({ finishRun }))
  let restoring: Promise<unknown> = Promise.resolve()
  useGraph.setState({
    finishRun: async (...asked) => {
      await finishRun(...asked)
      restoring = restore()
    },
  })
  let requests = 0
  const outcome = await runCard('speaker', {
    stream: async (_instruction, { onChunk }) => { requests += 1; onChunk('SUMMARY'); return '' },
  })
  expect(await restoring).toBe(true)
  expect(outcome).toMatchObject({ ok: false, reason: 'plan-changed' })
  expect(requests).toBe(1)
  expect(await eido.savedBoard('running')).toMatchObject({ outputs: [], runs: [] })
})

it.each([1, 2])('compacts a Group and goes on when an import is cancelled at step %i of the preparation', async (step) => {
  const eido = await openConversation()
  const group = store().addCard('group', { x: -800, y: 0 })
  store().setCardTitle(group, 'Facts')
  const fact = store().addCard('note', { x: -800, y: 20 })
  store().setCardText(fact, 'SYNTHETIC-FACT')
  useGraph.setState(({ cards, connections }) => ({
    cards: cards.map((card) => card.id === fact ? { ...card, groupId: group } : card),
    connections: [...connections, {
      id: 'facts', from: { cardId: group }, to: { cardId: 'talk' }, strength: 'strong', polarity: 'helps', role: 'feeds',
      meta: { groupMode: 'compress' },
    }],
  }))
  const { resolveEngineAiAccess } = aiAccess
  let calls = 0
  const access = vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementation(async (...asked) => {
    const granted = await resolveEngineAiAccess(...asked)
    calls += 1
    if (calls === step) {
      await new Promise<void>((resolve) => {
        eido.pick(undefined, resolve)
        void store().importIdeaFromNative()
      })
      expect(isProfileMutationAdmitted()).toBe(false)
    }
    return granted
  })
  onTestFinished(() => access.mockRestore())
  let summaries = 0
  let instruction = ''
  expect(await talk({
    compactionStream: async (_instruction, { onChunk }) => { summaries += 1; onChunk('SUMMARY'); return '' },
    stream: async (sent, { onChunk }) => { instruction = sent; onChunk('Answer'); return '' },
  })).toMatchObject({ status: 'done' })
  expect(summaries).toBe(1)
  expect(instruction).toContain('SUMMARY')
  await expectSavingGoesOn(eido)
})

it('goes on with a conversation that a restore ended when the person leaves before the next answer', async () => {
  const eido = await openConversation()
  const old = heldAnswer()
  const running = talk({ stream: old.stream })
  await old.started
  old.write('Half')
  await expectSavingGoesOn(eido)
  const restore = await restoreFrom['an earlier copy']!(eido)
  expect(await restore()).toBe(true)
  old.end()
  await running
  const versionId = store().outputs[0]!.versions[0]!.id
  const continued = talk({ stream: answerWith('Next'), continueInVersionId: versionId })
  await store().loadIdea('other')
  expect(await continued).toMatchObject({ status: 'done' })
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['Half', 'Next'], status: 'done' })
})

it('sends nothing for a conversation that a closed Board prepares when a restore replaces that Board', async () => {
  const eido = await openConversation()
  const restore = await restoreFrom['a full backup']!(eido)
  let requests = 0
  const { beginConversationRunOnBoard } = store()
  const starting = runConversation('talk', {
    rounds: 1, stream: async (...asked) => { requests += 1; return answerWith('Late')(...asked) },
  })
  useGraph.setState({
    beginConversationRunOnBoard: async (...asked) => {
      useGraph.setState({ beginConversationRunOnBoard })
      expect(store().currentIdeaId).toBe('other')
      expect(await restore()).toBe(true)
      return beginConversationRunOnBoard(...asked)
    },
  })
  await store().loadIdea('other')
  expect(await starting).toMatchObject({ ok: true, status: 'canceled' })
  expect(requests).toBe(0)
  expect(await eido.savedBoard('running')).toMatchObject({ outputs: [], runs: [] })
  await expectSavingGoesOn(eido)
})

it.each([
  { what: 'a cancelled import', file: undefined, transfer: () => store().importIdeaFromNative(), stop: true },
  { what: 'a restore', file: 'backup.zip', transfer: () => store().restoreFullBackupFromNative(), stop: false },
])('starts no conversation from old text when it is asked for during $what (stopped by the person: $stop)', async ({ file, transfer, stop }) => {
  const eido = await openConversation()
  if (file) expect(await store().exportFullBackup()).toBe(true)
  const before = await eido.savedBoard('running')
  let requests = 0
  let starting!: ReturnType<typeof runConversation>
  eido.pick(file, () => {
    starting = runConversation('talk', {
      rounds: 1, stream: async (...asked) => { requests += 1; return answerWith('Late')(...asked) },
    })
    if (stop) setTimeout(() => cancelConversation('talk'), 5)
  })

  expect(await transfer()).toBe(Boolean(file))
  expect(await starting).toMatchObject({ ok: true, status: 'canceled' })
  expect(requests).toBe(0)
  const after = await eido.savedBoard('running')
  expect(after.cards.map(({ id }) => id)).toEqual(before.cards.map(({ id }) => id))
  expect(after).toMatchObject({ outputs: [], runs: [] })
  await expectSavingGoesOn(eido)
})

it('shows all the text when an answer goes on after a dialog, and saves nothing while the dialog is open', async () => {
  const eido = await openConversation()
  const answer = heldAnswer()
  const talking = talk({ stream: answer.stream })
  await answer.started
  answer.write('Seen')
  const { saveConversationProgress } = store()
  let saves = 0
  useGraph.setState({ saveConversationProgress: (...asked) => { saves += 1; return saveConversationProgress(...asked) } })
  onTestFinished(() => useGraph.setState({ saveConversationProgress }))
  eido.pick(undefined, () => answer.write(' and hidden'))
  expect(await store().importIdeaFromNative()).toBe(false)
  answer.write(' and later')
  await expect.poll(() => conversationOn(store()).lines).toEqual(['Seen and hidden and later'])
  expect(saves).toBe(0)
  answer.end()
  expect(await talking).toMatchObject({ status: 'done' })
})

it('keeps text that arrived behind a dialog when the person then stops the conversation', async () => {
  const eido = await openConversation()
  const answer = heldAnswer()
  const talking = talk({ stream: answer.stream })
  await answer.started
  answer.write('Seen')
  eido.pick(undefined, () => answer.write(' and hidden'))
  expect(await store().importIdeaFromNative()).toBe(false)
  await new Promise((resolve) => { setTimeout(resolve, 30) })
  cancelConversation('talk')
  await expect.poll(() => conversationOn(store()).status).toBe('canceled')
  answer.end()

  expect(await talking).toMatchObject({ status: 'canceled' })
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['Seen and hidden'], status: 'canceled' })
})

it('does not name a restored Card for a conversation that began before the restore', async () => {
  const eido = await openConversation('')
  const restore = await restoreFrom['a full backup']!(eido)
  let named!: (name: string) => void
  const naming = new Promise<void>((begun) => {
    void talk({
      stream: answerWith('Late'),
      generateSpeakerName: () => new Promise((resolve) => { named = resolve; begun() }),
    })
  })
  await naming

  expect(await restore()).toBe(true)
  named('Late name')
  await new Promise((resolve) => { setTimeout(resolve, 20) })
  const board = await eido.savedBoard('running')
  expect(board.cards.map(({ title }) => title)).toEqual(conversationBoard('').cards.map(({ title }) => title))
  expect(board.runs).toEqual([])
})

it.each(refusedTransfers.flatMap(([name, file, transfer]) => [
  { name, file, transfer, ends: 'while the dialog is open' },
  { name, file, transfer, ends: 'later' },
]))('keeps the whole conversation of the open Board after $name when the answer ends $ends', async ({ file, transfer, ends }) => {
  const eido = await openConversation()
  const answer = heldAnswer()
  let turns = 0
  const talking = talk({
    stream: (...asked) => (turns++ ? answerWith('Second answer') : answer.stream)(...asked), rounds: 2,
  })
  await answer.started
  answer.write('First')
  eido.pick(file, () => {
    answer.write(' answer')
    if (ends !== 'later') answer.end()
  })

  expect(await transfer()).toBe(false)
  if (ends === 'later') {
    answer.write(' goes on')
    answer.end()
  }
  expect(await talking).toMatchObject({ status: 'done' })
  const board = await eido.savedBoard('running')
  expect(conversationOn(board)).toEqual({
    lines: [ends === 'later' ? 'First answer goes on' : 'First answer', 'Second answer'], status: 'done',
  })
  expect(board.outputs[0]!.versions[0]!.transcript!.map(({ streaming }) => streaming)).toEqual([false, false])
  expect(board.runs[0]!.conversation!.turns).toHaveLength(2)
  await expectSavingGoesOn(eido)
})

it('keeps only the new text of an answer that starts again while the import dialog is open', async () => {
  const eido = await openConversation()
  const answer = heldAnswer()
  const talking = talk({ stream: answer.stream })
  await answer.started
  answer.write('Old')
  eido.pick(undefined, () => {
    answer.write(' text')
    answer.restart()
    answer.write('New')
  })

  expect(await store().importIdeaFromNative()).toBe(false)
  answer.write(' text')
  answer.end()
  expect(await talking).toMatchObject({ status: 'done' })
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({ lines: ['New text'], status: 'done' })
})

it('names a speaker when the name arrives while the import dialog is open', async () => {
  const eido = await openConversation('')
  let named!: (name: string) => void
  let talking!: ReturnType<typeof talk>
  await new Promise<void>((begun) => {
    talking = talk({
      stream: answerWith('Answer'),
      generateSpeakerName: () => new Promise((resolve) => { named = resolve; begun() }),
    })
  })
  eido.pick(undefined, () => named('Ada'))

  expect(await store().importIdeaFromNative()).toBe(false)
  expect(await talking).toMatchObject({ status: 'done' })
  const board = await eido.savedBoard('running')
  expect(board.cards.find(({ id }) => id === 'speaker')).toMatchObject({ title: 'Ada' })
  expect(board.runs[0]!.conversation!.participants).toMatchObject([{ name: 'Ada' }])
  expect(conversationOn(board)).toEqual({ lines: ['Answer'], status: 'done' })
})

it('goes on with a conversation in its own Board when a Board is imported during an answer', async () => {
  const eido = await openConversation()
  expect(await store().exportIdea('other')).toBe(true)
  const answer = heldAnswer()
  let turns = 0
  const talking = talk({
    stream: (...asked) => (turns++ ? answerWith('Second answer') : answer.stream)(...asked), rounds: 2,
  })
  await answer.started
  answer.write('Half')
  eido.pick('board.zip', () => {
    answer.write(' and more')
    answer.end()
  })

  expect(await store().importIdeaFromNative()).toBe(true)
  expect(await talking).toMatchObject({ status: 'done' })
  expect(conversationOn(await eido.savedBoard('running'))).toEqual({
    lines: ['Half and more', 'Second answer'], status: 'done',
  })
  await expectSavingGoesOn(eido)
})

it('leaves a finished conversation alone at a restore', async () => {
  const eido = await openConversation()
  const answer = heldAnswer()
  const talking = talk({ stream: answer.stream })
  await answer.started
  answer.end()
  expect(await talking).toMatchObject({ status: 'done' })

  expect(await (await restoreFrom['a full backup']!(eido))()).toBe(true)
  expect(answer.stopped()).toBe(false)
})
