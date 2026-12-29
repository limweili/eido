import { expect, it } from 'vitest'
import { researchJobOf } from '../src/brain/researchJobMeta'
import {
  captureCurrentProfileRendererCommitState,
  profileRendererCheckpointPersistence,
  useGraph,
} from '../src/graph/store'
import {
  backupFile,
  boardFile,
  save,
  startAgainAfterRefusedSave,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const EXPORTS: [string, () => Promise<unknown>, () => string][] = [
  ['a Board', () => store().exportIdea('second'), boardFile],
  ['a backup', () => store().exportFullBackup(), backupFile],
]

const message = (id: string, role: 'user' | 'assistant') => (
  { id, role, text: `Synthetic ${role}`, createdAt: new Date().toISOString(), status: 'complete' as const }
)

function ask() {
  const askId = store().addCard('askAi', { x: 900, y: 0 })
  return { askId, ...store().beginRun(askId, {
    text: 'Synthetic instruction',
    model: 'synthetic/model',
    usedCardIds: [askId],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
  })! }
}

type Asked = ReturnType<typeof ask>
const versionOf = (versionId: string) => (
  store().outputs.flatMap(({ versions }) => versions).find(({ id }) => id === versionId)
)
const letOthersRun = async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => { setImmediate(resolve) })
}

const OPEN_BOARD_SAVES: [string, (asked: Asked) => Promise<unknown>, (asked: Asked) => void][] = [
  [
    'Eido closes',
    () => profileRendererCheckpointPersistence().runSerializedCheckpoint!(captureCurrentProfileRendererCommitState),
    () => undefined,
  ],
  [
    'a paid research job starts',
    ({ askId }) => store().recordCardResearchJob(askId, 'job-7', 'first'),
    ({ askId }) => expect(researchJobOf(store().cards.find(({ id }) => id === askId))?.id).toBe('job-7'),
  ],
  [
    'the user asks a follow-up question',
    ({ versionId }) => store().beginFollowUpTurn(
      versionId,
      message('question', 'user'),
      message('reply', 'assistant'),
    ),
    ({ versionId }) => expect(versionOf(versionId)?.followUpThread?.messages.map(({ id }) => id))
      .toEqual(['question', 'reply']),
  ],
]

it.each(EXPORTS.flatMap(([name, start, file]) => (
  [true, false].flatMap((chosen) => OPEN_BOARD_SAVES.map(([action, act, expectKept]) => (
    { name, end: chosen ? 'done' : 'cancelled', action, start, file, chosen, act, expectKept }
  )))
)))('saves both when $action and an answer on a closed Board ends while the export of $name is $end', async ({
  start, file, chosen, act, expectKept,
}) => {
  const asked = ask()
  await store().finishRun(asked.runId, 'first', { finalText: 'Synthetic answer' })
  await save()
  await store().loadIdea('second')
  const closed = ask()
  await save()
  await store().loadIdea('first')
  await save()
  const states = new Set<string>()
  const stopWatching = useGraph.subscribe(({ saveState }) => { states.add(saveState) })
  const waiting: Promise<unknown>[] = []
  whenChoosingAnExportFile(async () => {
    store().setCardText('first-note', 'Typed during the export')
    waiting.push(act(asked))
    await letOthersRun()
    waiting.push(Promise.resolve(store().finishRun(closed.runId, 'second', { finalText: 'Late answer' })))
    await letOthersRun()
    return chosen ? file() : undefined
  })

  expect(await start()).toBe(chosen)
  expect((await Promise.allSettled(waiting)).map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled'])
  stopWatching()
  expect([...states]).not.toContain('failed')
  await startAgainAfterRefusedSave()

  expect(store().cards.find(({ id }) => id === 'first-note')?.blocks[0]?.text).toBe('Typed during the export')
  expectKept(asked)
  await store().loadIdea('second')
  expect(versionOf(closed.versionId)?.text).toBe('Late answer')
  expect(store().runs.find(({ id }) => id === closed.runId)?.status).toBe('done')
  expect(refusedSaves).toEqual([])
})
