import { expect, it } from 'vitest'
import { save, store, useLiveEido } from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const NOTE = 'first-note'

const summarize = (groupId: string, by?: 'agent') => store().beginGroupDigestRun(groupId, {
  text: 'Made-up summary', model: 'made-up/model', provider: 'openrouter',
  usedCardIds: [NOTE], usedConnectionIds: [], digestKey: `made-up-key-${store().runs.length}`,
  ...(by ? { triggeredBy: { kind: 'agent' as const, client: 'eido-cli', sessionId: 'made-up' } } : {}),
})

const group = () => store().createGroupFromSelection([NOTE, store().addCard('note', { x: 0, y: 900 })])!

async function expectSavable() {
  const cardIds = store().cards.map(({ id }) => id)
  for (const { resultCardId, chosenVersionId, versions } of store().outputs) {
    expect(cardIds).toContain(resultCardId)
    if (chosenVersionId !== undefined) expect(versions.map(({ id }) => id)).toContain(chosenVersionId)
  }
  await save()
  expect(refusedSaves).toEqual([])
}

async function undoAndRedoEverything() {
  for (const [stack, replay] of [['undoStack', 'undo'], ['redoStack', 'redo'], ['undoStack', 'undo']] as const) {
    while (store()[stack].length) {
      store()[replay]()
      await expectSavable()
    }
  }
}

it('can save the Board at each Undo and Redo after an agent summarized a new Group', async () => {
  const { runId } = summarize(group(), 'agent')
  await store().finishRun(runId, 'first', { finalText: 'Fruit' })
  store().setCardText(NOTE, 'Typed later')
  await undoAndRedoEverything()
})

it.each(['agent', undefined] as const)('can save the Board at each Undo and Redo after a new summary failed while an older one was chosen, started by: %s', async (by) => {
  const groupId = group()
  const first = summarize(groupId)
  await store().finishRun(first.runId, 'first', { finalText: 'Fruit' })
  const second = summarize(groupId, by)
  store().chooseVersion(second.outputId, first.versionId)
  await store().failRun(second.runId, 'errConnectionLost', 'first')
  expect(store().outputs[0]!.versions.map(({ text }) => text)).toEqual(['Fruit'])
  await undoAndRedoEverything()
})
