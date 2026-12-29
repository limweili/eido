import { expect, it } from 'vitest'
import { commitV2Mod } from '../src/mods/commit'
import { moveModPart } from '../src/mods/faces/settingsReorder'
import { growMod } from '../src/mods/growth'
import type { Mod } from '../src/mods/model'
import {
  agentAddsNote,
  agentEdits,
  expectSavedAndKeptAfterRestart,
  hasCard,
  modInstances,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const POSITION = { x: 0, y: 900 }

const templateSpec = (label: string) => JSON.stringify({
  version: 1,
  kind: 'switch',
  title: 'SYNTHETIC LENS',
  identity: 'mint',
  treatment: null,
  state: { items: [{ label, on: true, frame: 'Challenge every claim.' }] },
})

const agentCreatesTemplate = (id = 'template-1') => agentEdits(
  'mod', 'template', 'create', id, '--spec', templateSpec('SKEPTICAL'),
)
const agentChangesTemplate = (id = 'template-1', version = 1) => agentEdits(
  'mod', 'template', 'configure', id,
  '--template-version', String(version), '--spec', templateSpec(`CURIOUS ${version}`),
)
const agentDeletesTemplate = (id = 'template-1', version = 1) => agentEdits(
  'mod', 'template', 'delete', id, '--template-version', String(version),
)

function editMod(id: string, edit: (mod: Mod<'switch'>) => void) {
  const mod = structuredClone(store().cards.find((card) => card.id === id)?.modV2)
  if (mod?.kind !== 'switch') throw new Error('The synthetic Mod must be a switch')
  edit(mod)
  expect(commitV2Mod(store(), id, mod, 'Edit Mod')).toBe(true)
}

const ITEM_EDITS: [string, (mod: Mod<'switch'>) => void][] = [
  ['gets an item', (mod) => { growMod(mod) }],
  ['loses its first item', (mod) => { mod.state.items.shift() }],
  ['has its items in another order', (mod) => { mod.state.items.reverse() }],
]

it.each(ITEM_EDITS)('saves a library Mod that is added and %s while another save runs', async (_name, edit) => {
  store().addCard('note', { x: 0, y: 300 })
  editMod(store().addModFromLibrary('builtin-mod-switch', POSITION)!, edit)

  await expectSavedAndKeptAfterRestart()

  expect(await modInstances()).toMatchObject([{ source: { templateId: 'builtin-mod-switch' } }])
})

it.each(ITEM_EDITS)('saves a deleted library Mod that %s and that Undo brings back', async (_name, edit) => {
  const id = store().addModFromLibrary('builtin-mod-switch', POSITION)!
  await save()
  editMod(id, edit)
  await save()
  const saved = await modInstances()
  store().deleteCard(id)
  await save()

  store().undo()

  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(await modInstances()).toEqual(saved)
})

function swapPadAxes(id: string) {
  const mod = structuredClone(store().cards.find((card) => card.id === id)?.modV2)
  if (mod?.kind !== 'pad') throw new Error('The synthetic Mod must be a Pad')
  expect(moveModPart(mod, 'parts', mod.state.axes.x.id, 1)).toBe(true)
  expect(commitV2Mod(store(), id, mod, 'Swap Pad axes')).toBe(true)
}

it('saves a library Pad whose axes are swapped before its first save', async () => {
  store().addCard('note', { x: 0, y: 300 })
  swapPadAxes(store().addModFromLibrary('builtin-mod-pad', POSITION)!)

  await expectSavedAndKeptAfterRestart()
})

it('saves a library Pad with swapped axes after an agent styles it and Undo brings it back', async () => {
  const id = store().addModFromLibrary('builtin-mod-pad', POSITION)!
  await save()
  swapPadAxes(id)
  await save()
  await agentEdits('card', 'identity', id, '--idea', 'first', '--identity', 'mint', '--fill', 'soft')
  const saved = await modInstances()
  store().deleteCard(id)
  await save()

  store().undo()

  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(await modInstances()).toEqual(saved)
})

it.each([
  ['changes', agentChangesTemplate],
  ['deletes', agentDeletesTemplate],
])('saves a Mod that Undo brings back after an agent %s its template', async (_name, editTemplate) => {
  await agentCreatesTemplate()
  const id = store().addModFromLibrary('template-1', POSITION)!
  await save()
  const saved = await modInstances()
  store().deleteCard(id)
  await save()
  await editTemplate()

  store().undo()

  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(await modInstances()).toEqual(saved)
})

it.each([22, 24, 72])('saves every step of mixed library Mod edits, template edits and Undo, order %i', async (order) => {
  let state = order * 48_271
  const next = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647
    return state % limit
  }
  const instanceIds = new Map<string, string>()
  const seenModIds = new Set<string>()
  let templateId = ''
  let templateVersion = 0
  for (let step = 1; step <= 20; step += 1) {
    const position = { x: 0, y: step * 300 }
    store().cards
      .filter(({ modV2 }) => modV2)
      .sort((left, right) => left.position.y - right.position.y || left.position.x - right.position.x)
      .forEach(({ id }) => seenModIds.add(id))
    const modIds = [...seenModIds].filter(hasCard)
    const modId = modIds[next(Math.max(1, modIds.length))]
    const choice = next(20)
    if (choice >= 16) await save()
    if (choice < 2) store().addModFromLibrary('builtin-mod-switch', position)
    else if (choice < 4 && templateVersion) store().addModFromLibrary(templateId, position)
    else if (choice < 5 && modId) store().duplicateCard(modId)
    else if (choice < 8 && modId) store().deleteCard(modId)
    else if (choice < 11 && modId) editMod(modId, (mod) => { if (!growMod(mod)) mod.state.items.splice(1) })
    else if (choice < 15) store().undo()
    else if (choice < 16) store().redo()
    else if (choice < 18 && !templateVersion) {
      templateId = `template-${step}`
      await agentCreatesTemplate(templateId)
      templateVersion = 1
    } else if (choice < 18) {
      await agentChangesTemplate(templateId, templateVersion)
      templateVersion += 1
    } else if (choice < 19 && templateVersion) {
      await agentDeletesTemplate(templateId, templateVersion)
      templateVersion = 0
    } else await agentAddsNote('second')
    if (next(3)) await save().catch(() => undefined)
    expect(refusedSaves).toEqual([])
    if (step % 10 === 0) await expectSavedAndKeptAfterRestart()
    for (const { parentId, recordId } of await modInstances()) {
      expect(instanceIds.get(parentId) ?? recordId).toBe(recordId)
      instanceIds.set(parentId, recordId)
    }
  }
})

it.each([
  ['with the same version', 'first', 1],
  ['with an earlier version', 'first', 2],
  ['with the same version', 'second', 1],
])('brings a Mod back after an agent made its library Mod again %s, on the %s Board', async (_name, board, version) => {
  await store().loadIdea(board)
  await agentCreatesTemplate()
  if (version === 2) await agentChangesTemplate()
  const id = store().addModFromLibrary('template-1', POSITION)!
  await save()
  const { recordId } = (await modInstances())[0]!
  const mod = structuredClone(store().cards.find((card) => card.id === id)!.modV2)
  store().deleteCard(id)
  await save()
  await agentDeletesTemplate('template-1', version)
  await agentCreatesTemplate()

  store().addCard('note', { x: 0, y: 300 })
  store().undo()
  store().undo()
  const other = store().addModFromLibrary('template-1', { x: 0, y: 1_800 })!
  await save()

  expect(refusedSaves).toEqual([])
  expect(store().cards.find((card) => card.id === id)!.modV2).toEqual(mod)
  const saved = await modInstances()
  expect(saved.find((instance) => instance.parentId === id)).toMatchObject({ recordId, source: { kind: 'direct' } })
  expect(saved.find((instance) => instance.parentId === other)).toMatchObject({
    source: { templateId: 'template-1', templateVersion: 1 },
  })
  store().deleteCard(id)
  await save()
  store().undo()
  await expectSavedAndKeptAfterRestart()
})
