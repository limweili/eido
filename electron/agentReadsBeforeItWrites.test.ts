import { beforeEach, expect, it } from 'vitest'
import { onEachProfileMessage, save, startAgentInCard, store, useLiveEido } from './fixtures/liveEido'

useLiveEido()

const NOTE = 'first-note'
const text = () => store().cards.find(({ id }) => id === NOTE)!.blocks[0]!.text
const rewrite = (body: string) => ['card.update-content', { cardId: NOTE, body }] as const
const readAgain = { ok: false, code: 'conflict', message: expect.stringContaining(`Card ${NOTE}`) }

let agent: ReturnType<typeof startAgentInCard>
beforeEach(async () => {
  agent = startAgentInCard()
  await agent.readBoard()
})

it('keeps letters that wait to be saved when the agent sends its old text again and again', async () => {
  const typed = `${text()} typed`
  store().setCardText(NOTE, typed)

  expect(await agent.send(rewrite('Agent text'))).toMatchObject({ ok: false, code: 'conflict' })
  expect(await agent.send(rewrite('Agent text'))).toMatchObject(readAgain)
  expect(await agent.send(rewrite('Agent text'))).toMatchObject(readAgain)
  expect(text()).toBe(typed)

  await agent.readBoard()
  expect(await agent.send(rewrite(`${typed}\n\nAgent text`))).toMatchObject({ ok: true })
  expect(text()).toBe(`${typed}\n\nAgent text`)
})

it('does not write over a text that Undo brought back', async () => {
  const before = text()
  expect(await agent.send(rewrite('Agent text'))).toMatchObject({ ok: true })
  store().undo()
  expect(text()).toBe(before)
  await save()

  expect(await agent.send(rewrite('Agent text, longer'))).toMatchObject(readAgain)
  expect(text()).toBe(before)
})

it('does not write over letters that were typed during its last change', async () => {
  let typed = false
  onEachProfileMessage(() => {
    if (!typed) store().setCardText(NOTE, `${text()}x`)
    typed = true
  })
  expect(await agent.send(rewrite(`${text()}\n\nAgent text`))).toMatchObject({ ok: true })
  onEachProfileMessage(() => undefined)
  await save()
  const joined = text()
  expect(joined).toContain('x')
  expect(joined).toContain('Agent text')

  expect(await agent.send(rewrite('Agent text, longer'))).toMatchObject(readAgain)
  expect(text()).toBe(joined)
})

it('changes a Mod that it stamped and colored without another read, until the user changes it', async () => {
  const stamped = await agent.send(['mod-instance.stamp', { templateId: 'builtin-mod-slider', expectedTemplateVersion: 1, position: { x: 4000, y: 0 } }])
  if (!stamped.ok) throw new Error(stamped.message)
  const { cardId } = stamped.value.commandResults[0] as { cardId: string }
  const mod = () => store().cards.find(({ id }) => id === cardId)!.modV2!
  const configure = (title: string) => agent.send(['mod-instance.configure', { cardId, mod: { ...mod(), title } }])
  expect(await configure('Agent')).toMatchObject({ ok: true })
  expect(await agent.send(['card.set-identity', { card: { cardId }, identity: { preset: 'coral', fill: 'soft' } }])).toMatchObject({ ok: true })
  expect(await configure('Agent 2')).toMatchObject({ ok: true })

  store().undo()
  await save()
  expect(await configure('Agent 3')).toMatchObject({ ok: false, code: 'conflict', message: expect.stringContaining(`Card ${cardId}`) })
  expect(mod().title).toBe('Agent')
})
