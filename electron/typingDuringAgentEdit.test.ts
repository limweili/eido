import { expect, it } from 'vitest'
import {
  agentEdits,
  agentInCard,
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  restart,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const STEPS = Array.from({ length: 8 }, (_, step) => step)
const note = () => {
  const card = store().cards.find(({ id }) => id === 'first-note')
  return { title: card?.title, text: card?.blocks.map(({ text }) => text).join('') }
}

async function agentWrites(cardId: string, field: string, text: string, edit: () => void, at: number, times = 1) {
  let step = 0
  onEachProfileMessage(() => {
    if (step >= at && step < at + times) edit()
    step += 1
  })
  await agentEdits('card', 'update', cardId, '--idea', 'first', field, text)
  onEachProfileMessage(() => undefined)
  expect(step).toBeGreaterThan(at)
}

const cardOf = (id: string) => store().cards.find((card) => card.id === id)!

it.each(STEPS)('keeps the text of the agent and of the user when the user types at message %s of the agent edit', async (at) => {
  await agentWrites('first-note', '--body', 'Agent text', () => store().setCardText('first-note', `${note().text}x`), at)

  const { text } = note()
  expect(text!.split('Agent text')).toHaveLength(2)
  expect(text).toContain('x')
  await save()
  await restart()
  expect(note().text).toBe(text)
  expect(refusedSaves).toEqual([])
})

it.each(STEPS)('keeps both names of a Group when the user types at message %s of the agent edit', async (at) => {
  const groupId = store().addCard('group', { x: 900, y: 0 })
  store().setCardTitle(groupId, 'Name')
  await save()
  await agentWrites(groupId, '--group-title', 'Agent text', () => store().setCardTitle(groupId, `${cardOf(groupId).title}x`), at)

  expect(cardOf(groupId).title!.split('Agent text')).toHaveLength(2)
  expect(cardOf(groupId).title).toContain('x')
  await expectSavedAndKeptAfterRestart()
})

it.each(STEPS)('keeps both prompts of a Group when the user types at message %s of the agent edit', async (at) => {
  const groupId = store().addCard('group', { x: 900, y: 0 })
  await save()
  await agentWrites(groupId, '--compression-prompt', 'Agent text', () => (
    store().setGroupCompressionPrompt(groupId, `${cardOf(groupId).compressionPrompt ?? ''}x`)
  ), at)

  expect(cardOf(groupId).compressionPrompt!.split('Agent text')).toHaveLength(2)
  expect(cardOf(groupId).compressionPrompt).toContain('x')
  await expectSavedAndKeptAfterRestart()
})

it('keeps the text of the agent once when the user types without a pause during the agent edit', async () => {
  let typed = 0
  await agentWrites('first-note', '--body', 'Agent text', () => store().setCardText('first-note', `${note().text}${typed++}`), 0, 8)

  expect(note().text!.split('Agent text')).toHaveLength(2)
  expect(note().text!.replace(/\D/g, '')).toBe('01234567'.slice(0, typed))
  await expectSavedAndKeptAfterRestart()
})

it('keeps only the text of the agent in a field that the user does not change', async () => {
  await agentWrites('first-note', '--body', 'Agent text', () => store().setCardTitle('first-note', 'Typed name'), 1)

  expect(note()).toEqual({ title: 'Typed name', text: 'Agent text' })
  await expectSavedAndKeptAfterRestart()
})

it('puts a line of the agent and letters of the user in one text over many agent edits', async () => {
  for (const line of ['A', 'B', 'C', 'D']) {
    await agentWrites('first-note', '--body', `${note().text}\n\n${line}`, () => (
      store().setCardText('first-note', note().text!.replace('first', 'first-x'))
    ), 1)
  }

  expect(note().text).toBe('Synthetic first-x-x-x-x-note\n\nA\n\nB\n\nC\n\nD')
  await expectSavedAndKeptAfterRestart()
})

it('keeps the joined text when the agent edit is undone and done again', async () => {
  const otherId = store().addCard('note', { x: 900, y: 0 })
  store().setCardText(otherId, 'Other')
  await save()
  let typed = false
  onEachProfileMessage(() => {
    if (!typed) store().setCardText('first-note', 'Synthetic x first-note')
    typed = true
  })
  await agentInCard(
    ['card.update-content', { cardId: 'first-note', body: 'Synthetic first-note\n\nAgent line' }],
    ['card.update-content', { cardId: otherId, body: 'Agent other' }],
  )
  onEachProfileMessage(() => undefined)
  const joined = 'Synthetic x first-note\n\nAgent line'
  const texts = () => [note().text, cardOf(otherId).blocks[0]!.text]
  expect(texts()).toEqual([joined, 'Agent other'])

  store().undo()
  expect(texts()).toEqual([joined, 'Other'])
  store().redo()
  expect(texts()).toEqual([joined, 'Agent other'])
  await expectSavedAndKeptAfterRestart()
})

it.each(STEPS)('takes the shorter text of the agent when the user adds another Note at message %s of the agent edit', async (at) => {
  await agentWrites('first-note', '--body', 'Synthetic', () => store().addCard('note', { x: 900, y: 0 }), at)
  expect(note().text).toBe('Synthetic')
  await agentWrites('first-note', '--body', '', () => store().addCard('note', { x: 1800, y: 0 }), at)
  expect(note().text).toBe('')
  await expectSavedAndKeptAfterRestart()
})

it.each([
  ['at the end', (text: string) => `${text}x`, (turn: number) => `Status ${turn} of ten`],
  ['inside', (text: string) => text.replace('t', 'tx'), (turn: number) => `Status ${turn} of ten`],
  ['in the words that the agent replaces', (text: string) => text.replace(/^../, '$&x'), (turn: number) => 'ABCDEFGHIJK'.charAt(turn).repeat(12)],
])('does not grow when an agent rewrites a status again and again and the user types %s', async (_name, type, status) => {
  store().setCardText('first-note', status(0))
  await save()
  for (let turn = 1; turn <= 10; turn += 1) {
    await agentWrites('first-note', '--body', status(turn), () => store().setCardText('first-note', type(note().text!)), 1)
    expect(note().text).toContain(status(turn).slice(-6))
    expect(note().text).toContain('x')
    expect(note().text!.length).toBeLessThan(45)
  }
})
