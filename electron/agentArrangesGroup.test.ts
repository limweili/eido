import { beforeEach, expect, it, vi } from 'vitest'
import { agentAddsNote, agentEdits, agentRunsBatch, agentStampsMod, expectSavedAndKeptAfterRestart, restart, save, store, useLiveEido } from './fixtures/liveEido'
import { createSeedMod } from '../src/mods'
import type { GroupReconciliation } from '../src/graph/cardOrganization'
import { planProfileAgentCommandBatch } from '../src/persistence/profileAgentCommandPlan'
import { attachAgentClaimedTransitionEvidence } from './sqliteProfileAgentCommandAudit'

vi.mock('./sqliteProfileAgentCommandAudit', { spy: true })
vi.mock('../src/persistence/profileAgentCommandPlan', { spy: true })

const { refusedSaves } = useLiveEido()

let ids: Record<'group' | 'inside' | 'alsoInside' | 'outside' | 'otherInside' | 'alsoOtherInside', string>

const addNote = (x: number, y: number) => store().addCard('note', { x, y }) as string
const card = (id: string) => store().cards.find((candidate) => candidate.id === id)!
const near = (name: keyof typeof ids, dx: number, dy: number) => (
  { x: card(ids[name]).position.x + dx, y: card(ids[name]).position.y + dy }
)

beforeEach(async () => {
  const inside = addNote(0, 1_000)
  const alsoInside = addNote(400, 1_000)
  const outside = addNote(4_000, 1_000)
  const otherInside = addNote(8_000, 1_000)
  const alsoOtherInside = addNote(8_400, 1_000)
  ids = {
    group: store().createGroupFromSelection([inside, alsoInside])!,
    inside,
    alsoInside,
    outside,
    otherInside,
    alsoOtherInside,
  }
  store().createGroupFromSelection([otherInside, alsoOtherInside])
  await save()
})

const moves: [string, () => { card: string; x: number; y: number }[], (keyof typeof ids)[]][] = [
  ['a Group away from its Cards', () => [{ card: ids.group, x: 0, y: 9_000 }], []],
  ['a Group onto a Card outside it', () => [{ card: ids.group, ...near('outside', -80, -120) }], ['outside']],
  ['a Card out of a Group', () => [{ card: ids.inside, x: 0, y: 9_000 }], ['alsoInside']],
  ['a Card into a Group', () => [{ card: ids.outside, ...near('inside', 20, 20) }], ['inside', 'alsoInside', 'outside']],
  ['a Card from one Group to another', () => [{ card: ids.otherInside, ...near('inside', 20, 20) }], ['inside', 'alsoInside', 'otherInside']],
  ['a Group together with one of its Cards', () => [
    { card: ids.group, x: 0, y: 9_000 },
    { card: ids.inside, x: 80, y: 9_120 },
  ], ['inside']],
  ['a Group onto the Cards of another Group', () => [{ card: ids.group, ...near('otherInside', -80, -120) }], ['otherInside', 'alsoOtherInside']],
]

it.each(moves)('saves when an agent moves %s', async (_name, frames, members) => {
  await agentEdits('card', 'arrange', '--idea', 'first', '--frames', JSON.stringify(frames()))

  const inGroup = store().cards.filter((candidate) => candidate.groupId === ids.group).map(({ id }) => id)
  expect(inGroup.sort()).toEqual(members.map((name) => ids[name]).sort())
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})

it.each([
  ['an agent', () => agentEdits('group', 'remove', ids.inside, '--idea', 'first')],
  ['the user', async () => store().removeCardFromGroup(ids.inside)],
])('saves when an agent moves a Group from a Card that %s took out of it, above another Group', async (_name, takeOut) => {
  const { position, size } = card(ids.group)
  const below = store().addCard('group', { x: position.x - 400, y: position.y - 400 }) as string
  store().setCardSize(below, { width: size!.width + 800, height: size!.height + 800 })
  await save()
  await takeOut()
  await save()
  expect(card(ids.inside).groupId).toBeUndefined()

  await agentEdits('card', 'arrange', '--idea', 'first', '--frames', JSON.stringify([
    { card: ids.group, x: 0, y: 9_000 },
  ]))

  expect(card(ids.inside).groupId).toBeUndefined()
  expect(card(ids.alsoInside).groupId).toBe(below)
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})

const addsToGroup = (group: string, ...cards: string[]) => (
  agentEdits('group', 'add', group, ...cards, '--idea', 'first')
)

const largeGroupBelow = async () => {
  const { position, size } = card(ids.group)
  const large = store().addCard('group', { x: position.x - 400, y: position.y - 400 }) as string
  store().setCardSize(large, { width: size!.width + 800, height: size!.height + 800 })
  await save()
  expect(card(ids.inside).groupId).toBe(ids.group)
  return large
}

it.each([
  ['the agent', (large: string) => addsToGroup(large, ids.inside, ids.alsoInside)],
  ['the user', async (large: string) => {
    store().addCardToGroup(ids.inside, large)
    store().addCardToGroup(ids.alsoInside, large)
  }],
])('lets Cards join the Group that %s names, also when they lie on a smaller Group', async (_name, add) => {
  const large = await largeGroupBelow()

  await add(large)
  await save()

  expect(card(ids.inside).groupId).toBe(large)
  expect(card(ids.alsoInside).groupId).toBe(large)
  await expectSavedAndKeptAfterRestart()
  expect(card(ids.inside).groupId).toBe(large)

  await agentEdits('card', 'arrange', '--idea', 'first', '--frames', JSON.stringify([
    { card: large, x: 0, y: 9_000 },
  ]))
  expect(card(ids.inside).groupId).toBe(ids.group)
  await expectSavedAndKeptAfterRestart()
})

it('keeps a Card in the Group that the user chose when that Group moves with its Cards', async () => {
  const large = await largeGroupBelow()
  store().addCardToGroup(ids.inside, large)
  store().addCardToGroup(ids.alsoInside, large)
  const { x, y } = card(large).position

  store().moveCard(large, { x: x + 10, y })
  expect(card(ids.inside)).toMatchObject({ groupId: large, position: { x: 10, y: 1_000 } })

  store().moveCards([
    { id: large, position: { x: x - 90, y } },
    { id: ids.inside, position: card(ids.inside).position },
    { id: ids.alsoInside, position: card(ids.alsoInside).position },
  ])
  expect(card(ids.inside).groupId).toBe(large)

  for (let step = 1; step <= 20; step += 1) store().moveCard(large, { x: x + step * 100, y })
  expect(card(ids.inside).groupId).toBe(large)

  const otherGroup = card(ids.otherInside).groupId
  store().moveCard(large, { x: x + 8_000, y })
  expect(card(ids.inside)).toMatchObject({ groupId: large, position: { x: 8_100, y: 1_000 } })
  expect(card(ids.otherInside).groupId).toBe(otherGroup)
  await expectSavedAndKeptAfterRestart()
})

it.each([
  ['up', { x: 0, y: -40 }],
  ['down', { x: 0, y: 40 }],
])('keeps a Note that grew just past the edge of its Group when the user drags the Group %s', async (_name, step) => {
  const group = card(ids.group)
  const size = { width: 260, height: 900 }
  const centerY = card(ids.inside).position.y + size.height / 2
  store().setCardSize(ids.group, { ...group.size!, height: centerY - 2 - group.position.y })
  store().adoptRenderedCardSizes([{ id: ids.inside, size }])
  await save()

  for (let count = 1; count <= 5; count += 1) {
    const { x, y } = card(ids.group).position
    store().moveCards([
      { id: ids.group, position: { x: x + step.x, y: y + step.y } },
      { id: ids.outside, position: card(ids.outside).position },
    ])
  }

  expect(card(ids.inside)).toMatchObject({ groupId: ids.group, position: { x: 0, y: 1_000 + 5 * step.y } })
  await expectSavedAndKeptAfterRestart()
})

it('moves a Card to a smaller Group that an agent puts under it, also when the agent moves the larger Group too', async () => {
  const large = await largeGroupBelow()
  store().addCardToGroup(ids.inside, large)
  store().addCardToGroup(ids.outside, large)
  store().moveCard(ids.group, { x: 0, y: 9_000 })
  await save()
  expect(card(ids.inside).groupId).toBe(large)
  const { x, y } = card(large).position

  await agentEdits('card', 'arrange', '--idea', 'first', '--frames', JSON.stringify([
    { card: large, x: x - 10, y },
    { card: ids.group, x: -28, y: 954 },
  ]))

  expect(card(ids.inside).groupId).toBe(ids.group)
  await expectSavedAndKeptAfterRestart()
})

it('leaves a Card in its smaller Group when the user pulls the top left corner of another Group over it', async () => {
  const other = store().addCard('group', { x: 2_000, y: 3_000 }) as string
  const { size } = card(ids.group)
  expect(card(other).groupId).toBeUndefined()

  store().moveCard(other, { x: -100, y: 900 }, { recordHistory: false })
  store().setCardSize(other, { width: size!.width + 2_460, height: size!.height + 2_460 }, { recordHistory: false })

  expect(card(ids.inside).groupId).toBe(ids.group)
})

it('keeps a Card in the larger Group when the user drags both Groups under it together', async () => {
  const size = { width: 260, height: 200 }
  store().setCardSize(ids.inside, size)
  const large = await largeGroupBelow()
  store().addCardToGroup(ids.inside, large)
  store().addCardToGroup(ids.outside, large)
  expect(card(ids.inside).groupId).toBe(large)
  store().moveCard(ids.group, { x: card(ids.inside).position.x + size.width / 2 - 2, y: card(ids.group).position.y })
  expect(card(ids.inside).groupId).toBe(large)

  for (let count = 1; count <= 5; count += 1) {
    store().moveCards([large, ids.group].map((id) => {
      const { x, y } = card(id).position
      return { id, position: { x: x - 40, y } }
    }))
  }

  expect(card(ids.inside)).toMatchObject({ groupId: large, position: { x: -200, y: 1_000 } })
  await expectSavedAndKeptAfterRestart()
})

it.each([
  ['the user makes the Group wider', async () => {
    const { width, height } = card(ids.group).size!
    store().setCardSize(ids.group, { width: width + 1, height })
  }],
  ['the user moves the Group', async () => {
    const { x, y } = card(ids.group).position
    store().moveCard(ids.group, { x: x + 10, y })
  }],
  ['an agent moves the Group', async () => {
    const { x, y } = card(ids.group).position
    await agentEdits('card', 'arrange', '--idea', 'first', '--frames', JSON.stringify([{ card: ids.group, x: x + 10, y }]))
  }],
])('keeps a Note that grew past the edge of its Group when %s', async (_name, change) => {
  store().setCardSize(ids.group, { ...card(ids.group).size!, height: 160 })
  store().adoptRenderedCardSizes([{ id: ids.inside, size: { width: 260, height: 900 } }])
  await save()
  expect(card(ids.inside).groupId).toBe(ids.group)

  await change()

  expect(card(ids.inside).groupId).toBe(ids.group)
})

it('saves when an agent adds a Card of one Group to another Group', async () => {
  await addsToGroup(ids.group, ids.otherInside)

  expect(card(ids.otherInside).groupId).toBe(ids.group)
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})

it('saves when an agent creates a Group on a Card that is in a Group of the user', async () => {
  const { x, y } = card(ids.inside).position
  await agentEdits(
    'card', 'create', '--idea', 'first', '--kind', 'group', '--group-title', 'Synthetic Group',
    '--x', String(x - 20), '--y', String(y - 20),
  )

  const created = store().cards.at(-1)!
  expect(created.kind).toBe('group')
  expect(card(ids.inside).groupId).toBe(created.id)
  expect(card(ids.alsoInside).groupId).toBe(ids.group)
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})

it.each([
  ['creates a Mod', () => ({
    name: 'mod-instance.create',
    payload: { ideaId: 'first', position: { x: 4_000, y: 9_000 }, mod: createSeedMod('switch') },
  })],
  ['stamps a Mod template', () => ({
    name: 'mod-instance.stamp',
    payload: {
      ideaId: 'first', position: { x: 4_000, y: 9_000 }, templateId: 'builtin-mod-slider', expectedTemplateVersion: 1,
    },
  })],
])('saves when an agent %s and then creates a Group on a Card that is in a Group of the user', async (_name, mod) => {
  const { x, y } = card(ids.inside).position
  await agentRunsBatch([
    { version: 1, id: 'mod', ...mod() },
    {
      version: 1,
      id: 'group',
      name: 'card.create',
      payload: { ideaId: 'first', kind: 'group', position: { x: x - 20, y: y - 20 } },
    },
  ])

  expect(card(ids.inside).groupId).toBe(store().cards.at(-1)!.id)
  await expectSavedAndKeptAfterRestart()
})

async function withEarlierRules(rules: GroupReconciliation, edit: () => Promise<unknown>) {
  const plan = vi.mocked(planProfileAgentCommandBatch)
  const { planProfileAgentCommandBatch: actual } = await vi.importActual<
    typeof import('../src/persistence/profileAgentCommandPlan')
  >('../src/persistence/profileAgentCommandPlan')
  plan.mockImplementation((document, candidate, context, version) => (
    actual(document, candidate, context, version, rules)
  ))
  await edit()
  plan.mockImplementation(actual)
}

it('opens a Profile in which a Group that grew lost its Cards to a smaller Group', async () => {
  const large = await largeGroupBelow()
  const bystander = addNote(-200, 1_000)
  await save()
  expect(card(bystander).groupId).toBe(large)
  await agentEdits('group', 'remove', bystander, '--idea', 'first')
  const far = addNote(0, 12_000)
  await save()

  await withEarlierRules('legacy-affected', () => addsToGroup(ids.group, far))

  expect(card(far).groupId).toBe(ids.group)
  expect(card(ids.inside).groupId).toBe(large)
  expect(card(bystander).groupId).toBeUndefined()
  await restart()
  expect(card(ids.inside).groupId).toBe(large)
  await expectSavedAndKeptAfterRestart()
})

it.each([
  ['Mod', () => agentStampsMod('first', 20_000)],
  ['note', () => agentAddsNote('first')],
])('opens a Profile in which a new %s sorted every Card into its Group', async (_name, create) => {
  await agentEdits('group', 'remove', ids.inside, '--idea', 'first')
  expect(card(ids.inside).groupId).toBeUndefined()

  await withEarlierRules('all', create)

  expect(card(ids.inside).groupId).toBe(ids.group)
  await restart()
  expect(card(ids.inside).groupId).toBe(ids.group)
  await expectSavedAndKeptAfterRestart()
})

it('opens a Profile in which the last edit followed the earlier Group rules', async () => {
  const large = await largeGroupBelow()
  const bystander = addNote(400, 1_500)
  store().setCardSize(large, { width: 2_000, height: 2_000 })
  await save()
  await agentEdits('group', 'remove', ids.inside, ids.alsoInside, bystander, '--idea', 'first')
  const far = addNote(0, 12_000)
  await save()
  await withEarlierRules('legacy-affected', () => addsToGroup(ids.group, far))

  expect(card(ids.inside).groupId).toBe(large)
  expect(card(bystander).groupId).toBeUndefined()
  await restart()
  expect(card(ids.inside).groupId).toBe(large)
  await expectSavedAndKeptAfterRestart()
})

type Arranged = { cardId: string; before: { groupId?: string }; after: { groupId?: string; position: object } }

const forgeries: [string, (change: Arranged) => void, boolean][] = [
  ['left the moved Group', () => undefined, false],
  ['also moved', ({ after }) => { after.position = { x: 1, y: 1 } }, true],
  ['stayed in its Group', ({ before, after }) => { after.groupId = before.groupId! }, true],
  ['changed between Groups that did not move', ({ before, after }) => {
    before.groupId = 'other-group'
    after.groupId = 'another-group'
  }, true],
]

it.each(forgeries)('checks an agent move in whose record another Card %s', async (_name, forge, refused) => {
  await agentEdits('card', 'arrange', '--idea', 'first', '--frames', JSON.stringify([
    { card: ids.outside, x: 4_000, y: 9_000 },
    { card: ids.group, x: 0, y: 9_000 },
  ]))
  const [request, plan, ...context] = vi.mocked(attachAgentClaimedTransitionEvidence).mock.lastCall!
  const recorded = structuredClone(plan)
  const { data } = recorded.intentEventDrafts[0]!.event as unknown as { data: { changes: Arranged[] } }
  forge(data.changes.find(({ cardId }) => cardId === ids.inside)!)

  expect(attachAgentClaimedTransitionEvidence(request, recorded, ...context) === undefined).toBe(refused)
})
