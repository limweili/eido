import { hold, png, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { addAi, addCardAi, roomSeen, waitText } from '../lib/ai-runs-rooms.mjs'
import { claude, codex, localAis } from '../lib/ai-runs-local.mjs'
import { pickModel, typeKeys } from '../lib/ai-runs-settings.mjs'
import { setPayload } from '../lib/storage.mjs'
import { addFolder, nameCard, sizedThen, steadyIds } from '../lib/ai-gaps.mjs'
import { readdirSync, rmSync } from 'node:fs'
import path from 'node:path'

const area = 'ai-runs'
const key = seedKeys('openrouter')

export default [{
  id: 'ai-conversation-other-services', area, seedRoot: key,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    await addFolder(world, s, 'work')
    const c = await s.cards({ ada: { at: [380, 0], kind: 'askAi', body: 'You are the harbour master.' }, ben: { at: [380, 420], kind: 'askAi', body: 'You run the fleet.' }, short: { at: [0, 0], body: 'Fuel is dear.' }, talk: { at: [780, 100], kind: 'conversation', topic: 'When should boats leave?', conversationStyle: 'debate', conversationTurns: 1 } })
    await s.wire([c.short, c.talk], [c.ada, c.talk], [c.ben, c.talk])
    await pickModel(s, c.ben, 'Claude Code', 'Sonnet')
    const results = () => Object.entries(s.saved().card).filter(([, { payload }]) => payload.kind === 'result').map(([id]) => id)
    const look = async (name, from) => {
      await until(() => s.runs().every(({ status }) => status !== 'running'), 'the talk to end')
      await world.settle()
      const texts = []
      for (const id of results()) { await s.show(id); texts.push(await s.text(id)) }
      await s.show(c.talk)
      const dialogs = s.page.getByRole('dialog')
      record(name, { sent: s.sent(), local: local.runs(from), talk: await s.text(c.talk), texts, dialogs: await dialogs.count() ? await s.linesOf(dialogs.last()) : [], runs: s.runs().map(({ status, error }) => [status, error ?? null]) })
      s.provider.clear()
      await s.dismiss()
    }
    const start = async () => { await s.show(c.talk); await s.card(c.talk).getByRole('button', { name: 'Start', exact: true }).click(); await world.settle() }
    const goOn = async (words) => {
      const id = results()[0]
      await s.show(id)
      await s.card(id).getByPlaceholder('Add to the conversation…').fill(words)
      await s.card(id).getByRole('button', { name: 'Continue', exact: true }).click()
      await world.settle()
    }
    const names = (body) => body.temperature === 0.3
    s.provider.chatFor(names, say('Harbour Master'))
    s.provider.chatFor(names, say('Fleet Owner'))
    s.provider.chatFor((body) => !names(body), say(hold('first-size'), 'Ada says six.'))
    s.provider.chatAlways(say('Ada says six.'))
    local.turn('claude', ...claude.says('Ben says seven.'))
    await start()
    await sizedThen(s, 'first-size')
    await local.count(1)
    await look('two-services', 0)
    s.provider.chatAlways(say('Ada says eight.'))
    local.turn('claude', ...claude.says('Ben says nine.'))
    await goOn('And in winter?')
    await look('continued', 1)
    await pickModel(s, c.ben, 'Codex', /./)
    local.turn('codex', ...codex.says('Ben from the other AI.'))
    s.provider.chatAlways(say('Ada once more.'))
    await goOn('And with another AI?')
    record('draft-after-a-change', { draft: await s.card(results()[0]).getByPlaceholder('Add to the conversation…').inputValue(), text: await s.text(results()[0]), alerts: await s.page.getByRole('alert').allInnerTexts() })
    await look('continued-after-a-change', 2)
    s.provider.chatFor((body) => !names(body), say(hold('new-talk'), 'Ada starts anew.'))
    s.provider.chatAlways(say('Ada starts anew.'))
    await start()
    await sizedThen(s, 'new-talk')
    await local.count(3)
    await look('new-talk-after-a-change', 2)
    await typeKeys(s, { openrouter: '' })
    await s.closeSettings()
    await start()
    await look('without-a-key', 2)
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-quotes', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    const answer = 'The **first** boat leaves at *six*.\n\n- Größe 東京 counts\n- [The timetable](https://example.com/times) helps\n\n`Fuel` is dear & rare.\n\nEnd of the answer.'
    s.provider.chat(say(answer))
    await s.asked(ask, 'When do boats leave, and why?')
    const select = (from, to) => s.card(ask).evaluate((node, [first, last]) => {
      const walker = document.createTreeWalker(node.querySelector('.ask-thread') ?? node, NodeFilter.SHOW_TEXT)
      const range = document.createRange()
      let started = false
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (!started && text.data.includes(first)) { range.setStart(text, text.data.indexOf(first)); started = true }
        if (started && text.data.includes(last)) { range.setEnd(text, text.data.indexOf(last) + last.length); break }
      }
      const chosen = getSelection()
      chosen.removeAllRanges()
      chosen.addRange(range)
      const at = range.commonAncestorContainer
      ;(at instanceof Element ? at : at.parentElement).dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return chosen.toString()
    }, [from, to])
    const quote = s.card(ask).getByRole('button', { name: 'Quote' })
    const plans = { 'over-bold': ['first', 'leaves'], 'over-lines': ['six', 'Größe'], 'over-a-link': ['timetable', 'helps'], 'over-code': ['Fuel', 'dear'], question: ['boats leave', 'why'], 'whole-answer': ['The ', 'End of the answer.'], 'one-letter': ['&', '&'] }
    for (const [name, [from, to]] of Object.entries(plans)) {
      await s.show(ask)
      const chosen = await select(from, to)
      await world.settle()
      if (!await quote.count()) { record(name, { chosen, offered: false }); continue }
      await quote.click()
      const draft = await s.text(ask)
      s.provider.chat(say(`Reply to ${name}.`))
      await s.asked(ask, `About ${name}`)
      record(name, { chosen, draft, seen: await s.seen(ask) })
    }
    await select('first', 'leaves')
    await quote.click()
    await s.card(ask).getByRole('button', { name: 'Cancel reply' }).press('Enter')
    record('cancelled', await s.text(ask))
    await world.close()
    await s.open()
    await s.show(ask)
    record('reopened', await s.text(ask))
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-mention-list', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ judge: { at: [0, 0], body: 'Be strict.' }, ask: { at: [420, 0], kind: 'askAi' } })
    await s.wire([c.judge, c.ask])
    await nameCard(s, c.judge, 'Größe judge')
    await addAi(s, c.ask, 1)
    await addCardAi(s, c.ask, 'Größe judge')
    const list = s.page.getByRole('listbox')
    const look = async (name) => {
      await world.settle()
      record(name, { list: await list.count() ? await s.linesOf(list) : [], chosen: await list.getByRole('option', { selected: true }).allInnerTexts(), text: await s.box(c.ask).inputValue(), caret: await s.box(c.ask).evaluate((node) => node.selectionStart) })
    }
    const write = async (text, back = 0) => {
      await s.show(c.ask)
      await s.box(c.ask).fill('')
      await s.box(c.ask).pressSequentially(text)
      for (let step = 0; step < back; step++) await s.page.keyboard.press('ArrowLeft')
      await world.settle()
    }
    await write('@')
    await look('all')
    await s.page.keyboard.press('ArrowDown')
    await s.page.keyboard.press('ArrowDown')
    await look('two-down')
    await s.page.keyboard.press('Enter')
    await look('chosen')
    await write('Ask @ge about tides', 12)
    await look('in-the-middle')
    await s.page.keyboard.press('Tab')
    await look('in-the-middle-chosen')
    await write('Hello (@Grö')
    await look('other-letters')
    await list.getByRole('option').first().click()
    await look('other-letters-clicked')
    await write('@nobody')
    await look('nobody')
    await write('@a')
    await s.page.keyboard.press('Escape')
    await look('closed')
    await s.page.keyboard.type('l')
    await look('typed-on')
    await s.box(c.ask).evaluate((node) => {
      node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      for (const pressed of ['Enter', 'Escape', 'a']) node.dispatchEvent(new KeyboardEvent('keydown', { key: pressed, bubbles: true, cancelable: true, isComposing: true }))
    })
    await look('while-composing')
    await s.box(c.ask).evaluate((node) => node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
    await look('after-composing')
    s.provider.chatFor(({ model }) => model.startsWith('google/'), say(hold('second'), 'Second here.'))
    s.provider.chatFor(({ model }) => model.startsWith('anthropic/'), say(hold('third'), 'Third here.'))
    s.provider.chatAlways(say('First here.'))
    await write('Hello @all')
    await s.page.keyboard.press('Enter')
    await look('enter-chooses')
    await s.page.keyboard.press('Enter')
    await waitText(s, c.ask, 'First here.')
    for (const gate of ['second', 'third']) await s.provider.reached(gate)
    s.provider.release('second')
    await waitText(s, c.ask, 'Second here.')
    s.provider.release('third')
    await waitText(s, c.ask, 'Third here.')
    await s.idle(c.ask)
    await world.settle()
    const { requests, ...seen } = await roomSeen(s, c.ask)
    record('sent', { said: seen.text.filter((line) => line.includes('@')), requests: requests.map(({ body }) => JSON.stringify(body)).sort() })
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-damaged-inputs', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ one: { at: [0, 0], body: 'The first Note.' }, two: { at: [0, 400], body: 'The second Note.' }, three: { at: [0, 800], body: 'The third Note.' }, group: { at: [-700, 0], kind: 'group', groupTitle: 'Harbour' }, inside: { at: [-660, 80], body: 'Inside the Group.' }, ask: { at: [420, 0], kind: 'askAi' }, chat: { at: [1300, 0], kind: 'askAi' }, lost: { at: [900, 0], body: 'A red picture.' }, kept: { at: [900, 500], body: 'A blue picture.' } })
    const wires = await s.wire([c.one, c.ask], [c.two, c.ask], [c.three, c.ask], [c.group, c.ask])
    s.provider.chatAlways(say('Seen.'))
    await s.asked(c.ask, 'Read everything')
    record('whole', await s.seen(c.ask))
    await s.pasteFile(c.lost, 'lost.png', 'image/png', png(200, 30, 30))
    await s.pasteFile(c.kept, 'kept.png', 'image/png', png(20, 90, 200))
    await s.wire([c.lost, c.chat], [c.kept, c.chat])
    await s.asked(c.chat, 'What is in these pictures?')
    record('pictures', await s.seen(c.chat))
    const damage = async (name, edits) => {
      await world.close()
      for (const [id, edit] of edits) setPayload(world.root, id, edit)
      await s.open()
      await s.show(c.ask)
      const shown = await s.text(c.group)
      await s.asked(c.ask, `Read again: ${name}`)
      record(name, { shown, seen: await s.seen(c.ask) })
    }
    await damage('one-wire-damaged', [[wires[0], (wire) => ({ ...wire, from: 7 })]])
    await damage('two-wires-damaged', [[wires[1], () => `{"to":{"cardId":"${c.ask}"`]])
    await damage('group-damaged', [[c.group, (card) => ({ ...card, position: 'nowhere' })]])
    await damage('group-from-a-later-version', [[c.group, (card) => ({ ...card, kind: 'circle' })]])
    await damage('note-from-a-later-version', [[c.three, (card) => ({ ...card, kind: 'hologram' })]])
    await world.close()
    const lost = Object.values(s.saved()['logical-asset']).find(({ payload }) => payload.name === 'lost.png').payload.sha256
    for (const entry of readdirSync(world.root, { recursive: true, withFileTypes: true })) if (entry.isFile() && entry.name.includes(lost)) rmSync(path.join(entry.parentPath, entry.name))
    await s.open()
    await s.show(c.kept)
    await s.card(c.kept).locator('img').first().waitFor({ state: 'attached' })
    await world.settle()
    await s.asked(c.chat, 'And now?')
    record('picture-lost', await s.seen(c.chat))
    await s.rerun(c.chat)
    record('picture-lost-rerun', await s.seen(c.chat))
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}]
