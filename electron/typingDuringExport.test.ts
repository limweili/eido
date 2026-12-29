import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { researchJobOf } from '../src/brain/researchJobMeta'
import {
  captureCurrentProfileRendererCommitState,
  profileRendererCheckpointPersistence,
  useGraph,
} from '../src/graph/store'
import {
  backupFile,
  boardFile,
  onEachProfileMessage,
  restart,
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

it.each(EXPORTS.flatMap(([name, start, file]) => (
  ['done', 'cancelled'].map((end) => [name, end, start, file] as const)
)))('shows no failed save when the user types while the export of %s is %s', async (_name, end, start, file) => {
  whenChoosingAnExportFile(async () => (end === 'done' ? file() : undefined))
  const states = new Set<string>()
  const stopWatching = useGraph.subscribe(({ saveState }) => { states.add(saveState) })
  let typed = 'Typed'
  onEachProfileMessage(() => {
    typed += '.'
    store().setCardText('first-note', typed)
  })

  expect(await start()).toBe(end === 'done')
  onEachProfileMessage(() => undefined)
  expect(store().saveState).toBe('saving')
  expect([...states]).not.toContain('failed')
  await vi.waitFor(() => expect(store().saveState).toBe('saved'), 3_000)

  expect([...states]).not.toContain('failed')
  expect(store().saveState).toBe('saved')
  stopWatching()
  await restart()
  expect(store().cards[0]?.blocks[0]?.text).toBe(typed)
  expect(refusedSaves).toEqual([])
})

it.each(EXPORTS)('saves text typed during the export of %s when the file dialog stays open for longer than a save waits', async (_name, start) => {
  whenChoosingAnExportFile(async () => {
    store().setCardText('first-note', 'Typed early')
    await new Promise((resolve) => { setTimeout(resolve, 1_000) })
    store().setCardText('first-note', 'Typed late')
    return undefined
  })

  expect(await start()).toBe(false)
  expect(store().saveState).toBe('saving')
  await vi.waitFor(() => expect(store().saveState).toBe('saved'), 3_000)
  await startAgainAfterRefusedSave()

  expect(store().cards.find(({ id }) => id === 'first-note')?.blocks[0]?.text).toBe('Typed late')
  expect(refusedSaves).toEqual([])
})

const EXPORT_ENDS = {
  done: (file: string) => file,
  cancelled: () => undefined,
  failed: (file: string) => path.join(path.dirname(file), 'missing', 'folder', path.basename(file)),
}

const message = (id: string, role: 'user' | 'assistant', status: 'complete' | 'streaming') => (
  { id, role, text: `Synthetic ${role}`, createdAt: new Date().toISOString(), status }
)

function answeredAsk() {
  const askId = store().addCard('askAi', { x: 900, y: 0 })
  const { runId, versionId } = store().beginRun(askId, {
    text: 'Synthetic instruction',
    model: 'synthetic/model',
    usedCardIds: [askId],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
  })!
  store().appendVersionText(versionId, 'Synthetic answer', 'first')
  return { askId, versionId, answered: store().finishRun(runId, 'first') }
}

type Asked = ReturnType<typeof answeredAsk>
const followUpOf = (versionId: string) => (
  store().outputs.flatMap(({ versions }) => versions).find(({ id }) => id === versionId)?.followUpThread?.messages
)

const CLOSES = 'closes Eido'

const WAITING_SAVES: [string, (asked: Asked) => Promise<unknown>, (asked: Asked) => void][] = [
  [
    CLOSES,
    () => profileRendererCheckpointPersistence().runSerializedCheckpoint!(captureCurrentProfileRendererCommitState),
    () => undefined,
  ],
  [
    'starts a paid research job',
    ({ askId }) => store().recordCardResearchJob(askId, 'job-7', 'first'),
    ({ askId }) => expect(researchJobOf(store().cards.find(({ id }) => id === askId))?.id).toBe('job-7'),
  ],
  [
    'asks a follow-up question',
    ({ versionId }) => store().beginFollowUpTurn(
      versionId,
      message('question', 'user', 'complete'),
      message('reply', 'assistant', 'complete'),
    ),
    ({ versionId }) => expect(followUpOf(versionId)?.map(({ id }) => id)).toEqual(['question', 'reply']),
  ],
]

it.each(EXPORTS.flatMap(([name, start, file]) => (
  (['done', 'cancelled', 'failed'] as const).flatMap((end) => (
    WAITING_SAVES.map(([action, act, expectKept]) => ({ name, end, action, start, file, act, expectKept }))
  ))
)))('ends the waiting save when the user types and $action while the export of $name is $end', async ({ end, action, start, file, act, expectKept }) => {
  const asked = answeredAsk()
  await asked.answered
  await save()
  let waiting: Promise<unknown> | undefined
  whenChoosingAnExportFile(async () => {
    store().setCardText('first-note', 'Typed before')
    waiting = act(asked)
    waiting.catch(() => undefined)
    await new Promise((resolve) => { setImmediate(resolve) })
    store().setCardText('first-note', 'Typed after')
    return EXPORT_ENDS[end](file())
  })

  expect(await start()).toBe(end === 'done')
  await expect(waiting).resolves.not.toThrow()
  if (action !== CLOSES) await vi.waitFor(() => expect(store().saveState).toBe('saved'), 3_000)
  await startAgainAfterRefusedSave()

  const text = store().cards.find(({ id }) => id === 'first-note')?.blocks[0]?.text
  if (action === CLOSES) expect(['Typed before', 'Typed after']).toContain(text)
  else expect(text).toBe('Typed after')
  expectKept(asked)
  expect(refusedSaves).toEqual([])
})
