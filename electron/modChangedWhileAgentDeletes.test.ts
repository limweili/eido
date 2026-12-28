import { expect, it } from 'vitest'
import { commitV2Mod } from '../src/mods/commit'
import { growMod } from '../src/mods/growth'
import {
  agentEditsWhile,
  expectSavedAndKeptAfterRestart,
  hasCard,
  modInstances,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

useLiveEido()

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
