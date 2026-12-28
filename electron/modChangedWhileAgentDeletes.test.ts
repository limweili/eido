import { expect, it } from 'vitest'
import { commitV2Mod } from '../src/mods/commit'
import { growMod } from '../src/mods/growth'
import {
  agentAddsNote,
  agentEditsWhile,
  expectSavedAndKeptAfterRestart,
  hasCard,
  modInstances,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves, submittedSaves } = useLiveEido()

const EDITS: [string, (id: string) => void][] = [
  ['moved', (id) => store().moveCard(id, { x: 100, y: 2500 })],
  ['given another item', (id) => {
    const mod = structuredClone(store().cards.find((card) => card.id === id)!.modV2!)
    growMod(mod)
    expect(commitV2Mod(store(), id, mod, 'Edit Mod')).toBe(true)
  }],
]

const ADDS: [string, () => string][] = [
  ['library', () => store().addModFromLibrary('builtin-mod-switch', { x: 0, y: 900 })!],
  ['new', () => store().addCard('mod', { x: 0, y: 900 })],
]

it.each(ADDS.flatMap(([kind, add]) => EDITS.map(([name, edit]) => [kind, name, add, edit] as const)))(
  'keeps a %s Mod that is %s while an agent deletes it',
  async (_kind, _name, add, edit) => {
    const id = add()
    await save()
    const [{ recordId, source }] = await modInstances() as [Awaited<ReturnType<typeof modInstances>>[number]]
    let addedId = ''

    await agentEditsWhile(() => {
      edit(id)
      addedId = add()
    }, 'mod', 'delete', id, '--idea', 'first')

    const { position } = store().cards.find((card) => card.id === id)!
    expect(hasCard(addedId)).toBe(true)
    await expectSavedAndKeptAfterRestart()
    expect(store().cards.find((card) => card.id === id)!.position).toEqual(position)
    const saved = await modInstances()
    expect(saved).toHaveLength(2)
    expect(saved.find(({ parentId }) => parentId === id)).toMatchObject({ recordId, source })
  },
)

const UNDOS: [string, (id: string) => void, boolean][] = [
  ['deleted and brought back', (id) => {
    store().deleteCard(id)
    store().undo()
    expect(hasCard(id)).toBe(true)
  }, false],
  ['deleted, brought back and deleted again', (id) => {
    store().deleteCard(id)
    store().undo()
    store().redo()
    expect(hasCard(id)).toBe(false)
  }, false],
  ['taken away with Undo and brought back with Redo', (id) => {
    store().undo()
    expect(hasCard(id)).toBe(false)
    store().redo()
    expect(hasCard(id)).toBe(true)
  }, false],
  ['deleted, brought back and moved', (id) => {
    store().deleteCard(id)
    store().undo()
    store().moveCard(id, { x: 100, y: 2500 })
  }, true],
]

it.each(ADDS.flatMap(([kind, add]) => UNDOS.map(([name, edit, kept]) => [kind, name, add, edit, kept] as const)))(
  'keeps saving when a %s Mod is %s while an agent deletes it',
  async (_kind, _name, add, edit, kept) => {
    const id = add()
    await save()

    await agentEditsWhile(() => edit(id), 'mod', 'delete', id, '--idea', 'first')
    await save().catch(() => undefined)

    expect(refusedSaves).toEqual([])
    expect(hasCard(id)).toBe(kept)
    await expectSavedAndKeptAfterRestart()
    expect(await modInstances()).toHaveLength(kept ? 1 : 0)
  },
)

it('does not save again after an agent edit when the user changed nothing', async () => {
  store().addModFromLibrary('builtin-mod-switch', { x: 0, y: 900 })
  await save()
  await save()
  const saves = submittedSaves.length

  await agentAddsNote('first')
  await save()

  expect(submittedSaves).toHaveLength(saves)
})
