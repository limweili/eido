import { expect, it } from 'vitest'
import {
  agentAddsNote,
  agentEdits,
  agentStampsMod,
  expectSavedAndKeptAfterRestart,
  hasCard,
  modInstances,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

it.each([
  ['a new Mod', () => store().addCard('mod', { x: 0, y: 900 })],
  ['a Mod from the library', () => store().addModFromLibrary('builtin-mod-slider', { x: 0, y: 900 })!],
])('saves %s that Undo brings back after an agent edits another Board', async (_name, add) => {
  const id = add()
  await save()
  const saved = await modInstances()
  expect(saved).toHaveLength(1)
  store().deleteCard(id)
  await save()
  expect(await modInstances()).toEqual([])
  await agentAddsNote('second')

  store().undo()

  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(await modInstances()).toEqual(saved)
})

it('saves an added Mod that Redo brings back after an agent edits another Board', async () => {
  const id = store().addCard('mod', { x: 0, y: 900 })
  await save()
  const saved = await modInstances()
  store().undo()
  await save()
  await agentAddsNote('second')

  store().redo()

  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(await modInstances()).toEqual(saved)
})

it.each([47, 165, 222])('saves every step of mixed Mod edits, Undo, Redo and agent edits, order %i', async (order) => {
  let state = order * 48_271
  const next = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647
    return state % limit
  }
  const instanceIds = new Map<string, string>()
  const seenModIds = new Set<string>()
  for (let step = 1; step <= 20; step += 1) {
    const position = { x: 0, y: step * 300 }
    store().cards
      .filter(({ modV2 }) => modV2)
      .sort((left, right) => left.position.y - right.position.y || left.position.x - right.position.x)
      .forEach(({ id }) => seenModIds.add(id))
    const modIds = [...seenModIds].filter(hasCard)
    const modId = modIds[next(Math.max(1, modIds.length))]
    const ideaId = store().currentIdeaId!
    const otherIdeaId = ideaId === 'first' ? 'second' : 'first'
    const choice = next(22)
    if (choice < 2) store().addCard('mod', position)
    else if (choice < 4) store().addModFromLibrary('builtin-mod-slider', position)
    else if (choice < 5 && modId) store().duplicateCard(modId)
    else if (choice < 9 && modId) store().deleteCard(modId)
    else if (choice < 14) store().undo()
    else if (choice < 16) store().redo()
    else if (choice < 18) await agentAddsNote(otherIdeaId)
    else if (choice < 19) await agentStampsMod(next(2) ? ideaId : otherIdeaId, position.y)
    else if (choice < 20 && modId) await agentEdits('mod', 'delete', modId, '--idea', ideaId)
    else if (choice < 21) store().setCardText(`${ideaId}-note`, `Typed ${step}`)
    else await store().loadIdea(otherIdeaId)
    await save().catch(() => undefined)
    expect(refusedSaves).toEqual([])
    if (step % 10 === 0) await expectSavedAndKeptAfterRestart()
    for (const { parentId, recordId } of await modInstances()) {
      expect(instanceIds.get(parentId) ?? recordId).toBe(recordId)
      instanceIds.set(parentId, recordId)
    }
  }
})
