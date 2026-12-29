import { afterEach, expect, it, vi } from 'vitest'
import * as aiAccess from '../src/brain/aiAccess'
import { runConversation } from '../src/brain/conversationRunner'
import { closedBoard, useGraph } from '../src/graph/store'
import { aiSettingsOfBoard } from '../src/graph/store/leftBoardAiSettings'
import { agentEdits, agentInCard, backupFile, restart, save, store, useLiveEido, whenChoosingAnExportFile } from './fixtures/liveEido'

useLiveEido()

afterEach(() => { vi.restoreAllMocks() })

const open = async (ideaId: string) => {
  await store().loadIdea(ideaId)
  expect(store().currentIdeaId).toBe(ideaId)
}

const useModel = (model: string) => useGraph.setState(({ settings }) => ({
  settings: { ...settings, apiKey: 'synthetic-key', model, models: [model], compactionMode: 'eager' },
}))

async function agentMakesConversation(groups = 2) {
  const [conversation, speaker] = await agentInCard(
    ['card.create', { kind: 'conversation', topic: 'Topic', conversationStyle: 'debate', conversationTurns: 2, position: { x: 0, y: 500 } }],
    ['card.create', { kind: 'askAi', body: 'You are One', position: { x: 500, y: 500 } }],
  )
  await agentInCard(['connection.create', { from: { cardId: speaker! }, to: { cardId: conversation! } }])
  for (let made = 0; made < groups; made += 1) {
    const x = 900 + made * 2_000
    const [group] = await agentInCard(
      ['card.create', { kind: 'group', groupTitle: `Facts ${made}`, compressionPrompt: 'Keep the facts', position: { x, y: 500 } }],
      ['card.create', { kind: 'note', body: `SYNTHETIC-FACT ${made}`, position: { x: x + 20, y: 560 } }],
    )
    await agentInCard(['connection.create', { from: { cardId: group! }, to: { cardId: conversation! }, groupMode: 'compress' }])
  }
  return conversation!
}

function requests(during: (request: number) => void | Promise<void> = () => {}) {
  const models: string[] = []
  const answerTo = (kind: string) => async (_instruction: string, { model, onChunk }: { model: string; onChunk: (text: string) => void }) => {
    const request = models.push(`${kind} ${model}`)
    await during(request)
    onChunk(`Text ${request}`)
    return ''
  }
  return { models, options: { rounds: 2, stream: answerTo('answer'), compactionStream: answerTo('summary') } }
}

const holdAccess = (during: () => Promise<void>) => {
  const { resolveEngineAiAccess } = aiAccess
  vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementationOnce(async (...asked) => {
    await during()
    return resolveEngineAiAccess(...asked)
  })
}

it('asks the AI of each Board when two Boards without AI settings of their own prepare a Conversation at once', async () => {
  const onFirst = await agentMakesConversation()
  useModel('maker/first')
  await open('second')
  const onSecond = await agentMakesConversation()
  useModel('maker/second')
  const third = await store().createIdea('Third')
  await open('first')
  const first = requests()
  const second = requests()
  let ended: ReturnType<typeof runConversation>[] = []
  await new Promise<void>((resolve, reject) => {
    holdAccess(async () => {
      try {
        await open('second')
        expect(closedBoard('first')).not.toHaveProperty('aiSettings')
        ended = [...ended, runConversation(onSecond, second.options)]
        await open(third!)
        useModel('maker/third')
      } finally { resolve() }
    })
    ended = [runConversation(onFirst, first.options)]
    ended[0]!.catch(reject)
  })
  expect(await Promise.all(ended)).toMatchObject([{ ok: true, status: 'done' }, { ok: true, status: 'done' }])
  const asked = (model: string) => ['summary', 'summary', 'answer', 'answer'].map((kind) => `${kind} ${model}`)
  expect(first.models).toEqual(asked('maker/first'))
  expect(second.models).toEqual(asked('maker/second'))
})

it.each([
  ['the first summary', 1, ['summary maker/first', 'summary maker/second'], false],
  ['the first answer', 3, ['summary maker/first', 'summary maker/first', 'answer maker/first', 'answer maker/first'], true],
])('acts as on the open Board when the person leaves, comes back, picks another AI and leaves again during %s', async (_when, change, asked, isDone) => {
  const outcomes = []
  for (const isLeft of [false, true]) {
    if (isLeft) await open('second')
    const conversation = await agentMakesConversation()
    useModel('maker/first')
    const own = store().currentIdeaId!
    const other = own === 'first' ? 'second' : 'first'
    const { models, options } = requests(async (request) => {
      if (request !== change) return
      if (isLeft) {
        await open(other)
        await open(own)
      }
      store().setOpenRouterModel('maker/second')
      if (isLeft) await open(other)
    })
    const outcome = await runConversation(conversation, options)
    expect(outcome.ok).toBe(isDone)
    expect(models).toEqual(asked)
    outcomes.push(outcome.ok ? outcome.status : outcome.reason)
  }
  expect(outcomes[1]).toEqual(outcomes[0])
})

it.each([
  ['was not shown since Eido started', async () => {}],
  ['came back with a restore', async () => {
    whenChoosingAnExportFile(async () => backupFile())
    expect(await store().exportFullBackup()).toBe(true)
    await open('first')
    await open('second')
    expect(await store().restoreFullBackupFromNative()).toBe(true)
  }],
])('asks no AI for a closed Board that %s and has no AI settings of its own', async (_how, bringBack) => {
  const conversation = await agentMakesConversation(0)
  await open('second')
  useModel('maker/other')
  await save()
  await restart()
  expect(store().currentIdeaId).toBe('second')
  await bringBack()
  useModel('maker/other')
  expect(closedBoard('first')).not.toHaveProperty('aiSettings')
  const { models, options } = requests()
  expect(await runConversation(conversation, { ...options, ideaId: 'first' })).toMatchObject({ ok: false, reason: 'board-left' })
  expect(models).toEqual([])
})

it('forgets the AI that a Board showed when the Board is deleted', async () => {
  await agentMakesConversation(0)
  await open('second')
  const board = closedBoard('first')!
  expect(board).not.toHaveProperty('aiSettings')
  expect(aiSettingsOfBoard('first', board)).toBeDefined()
  await store().deleteIdea('first')
  expect(store().ideas.map(({ id }) => id)).not.toContain('first')
  expect(aiSettingsOfBoard('first', board)).toBeUndefined()
})

it.each([
  ['comes back', () => open('first')],
  ['deletes the other Board', () => store().deleteIdea('second')],
  ['has an agent open the Board again', () => agentEdits('idea', 'activate', 'first')],
])('asks only the AI that a Board showed when the person leaves at once and %s', async (_how, returnToFirst) => {
  const conversation = await agentMakesConversation()
  useModel('maker/first')
  await open('second')
  useModel('maker/other')
  store().setCardText('second-note', 'A change that saves the AI of this Board')
  await save()
  const third = await store().createIdea('Third')
  await open('first')
  const { models, options } = requests((request) => request === 1 ? returnToFirst() : undefined)
  const ended = runConversation(conversation, options)
  await open('second')
  expect(store().settings.model).toBe('maker/other')
  expect(await ended).toMatchObject({ ok: true, status: 'done' })
  expect(store()).toMatchObject({ currentIdeaId: 'first', settings: { model: 'maker/first' } })
  expect(models).toEqual(['summary', 'summary', 'answer', 'answer'].map((kind) => `${kind} maker/first`))
  await open(third!)
  expect(closedBoard('first')!.aiSettings?.model).toBe('maker/first')
})

it('shows a Board without AI settings of its own with the AI that was used last until it was shown once', async () => {
  await agentMakesConversation(0)
  await open('second')
  useModel('maker/first')
  await save()
  await restart()
  expect(store().currentIdeaId).toBe('second')
  useModel('maker/second')
  await open('first')
  expect(store().settings.model).toBe('maker/second')
  await open('second')
  useModel('maker/third')
  await open('first')
  expect(store().settings.model).toBe('maker/second')
  useModel('maker/other')
  await agentMakesConversation(0)
  expect(store().settings.model).toBe('maker/other')
})

it('forgets the AI that the open Board showed when that Board is deleted or a restore replaces it', async () => {
  whenChoosingAnExportFile(async () => backupFile())
  await open('second')
  useModel('maker/second')
  expect(await store().exportFullBackup()).toBe(true)
  await open('first')
  useModel('maker/other')
  const board = store().snapshot()
  const kept = () => aiSettingsOfBoard('first', { ...board, aiSettings: undefined })
  expect(await store().restoreFullBackupFromNative()).toBe(true)
  expect(store().currentIdeaId).toBe('second')
  expect(store().settings.model).toBe('maker/other')
  expect(kept()).toBeUndefined()
  await open('first')
  await store().deleteIdea('first')
  expect(store().currentIdeaId).toBe('second')
  expect(kept()).toBeUndefined()
})
