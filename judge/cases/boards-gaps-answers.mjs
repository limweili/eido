import { fail, hold, say } from '../lib/ai-runs.mjs'
import { claude, localAis } from '../lib/ai-runs-local.mjs'
import { addCardAi, removeAi, roomSeen, round, waitText } from '../lib/ai-runs-rooms.mjs'
import { STAMP, card, clearSelection, fitView, idOf, note, shot, topbar, wire } from '../lib/board.mjs'
import { ask, asking, away, boardOf, conversationRun, finish, keyed, named, playback, rowsOf, talk, until } from '../lib/boards-gaps.mjs'

const area = 'board'

export default [{
  id: 'boards-playback-answers', area, ...keyed,
  async run(world, record) {
    const { s, start } = await away(world, record)
    const page = s.page
    const c = await s.cards({
      note: { at: [0, 0], body: 'Boats leave at six.' }, ask: { at: [400, 0], kind: 'askAi', body: 'Plan the morning' },
      group: { at: [0, 700], kind: 'group', groupTitle: 'Harbour' }, inside: { at: [40, 780], body: 'The harbour opens at dawn.' }, reader: { at: [500, 700], kind: 'askAi', body: 'Read the harbour' },
    })
    await s.wire([c.note, c.ask], [c.group, c.reader, { groupMode: 'compress' }])
    let runs = 0
    const answered = async (id, ...scripts) => {
      await world.advance()
      s.provider.chat(...scripts)
      await start(id)
      runs++
      await until(() => s.runs().filter(({ kind }) => kind === 'ask').length >= runs && s.runs().every(({ status }) => status !== 'running'), 'the answer', 40_000)
      await world.settle()
    }
    await answered(c.ask, say('First answer.'))
    const result = await s.result()
    await answered(c.ask, say('Second answer.'))
    const versions = () => Object.values(s.saved()['output-version']).map(({ payload }) => payload).sort((left, right) => left.number - right.number)
    const output = () => Object.values(s.saved().output).find(({ payload }) => payload.resultCardId === result).payload
    await world.advance()
    await s.apply('result', 'choose', output().id, '--version', versions().find(({ text }) => text === 'First answer.').id)
    await world.settle()
    record('chosen', await s.text(result))
    await answered(c.ask, fail(500, 'boom'))
    record('failed', await s.text(result))
    await world.advance()
    await s.show(result)
    await s.card(result).getByRole('button', { name: 'Version 2', exact: true }).last().press('Enter')
    await world.settle()
    record('picked', [await s.text(result), output().chosenVersionId])
    await answered(c.reader, say('A short harbour.'), say('Read it.'))
    await world.advance()
    await s.edit([['card.update-content', { cardId: c.inside, body: 'The harbour opens at nine.' }]])
    await world.settle()
    s.provider.chat(fail(500, 'boom'))
    await start(c.reader)
    await until(() => s.runs().some(({ kind, status }) => kind === 'groupDigest' && status === 'failed'), 'the failed summary', 40_000)
    await world.settle()
    await world.advance()
    s.provider.chat(say('Half ', hold('summary'), 'summary'))
    await start(c.reader)
    await s.provider.reached('summary')
    await world.settle()
    await s.show(c.group)
    record('summary-running', await s.text(c.group))
    s.provider.release('summary')
    await until(() => s.runs().every(({ status }) => status !== 'running'), 'the summary to end', 40_000)
    await world.settle()
    await world.advance()
    await s.edit([['card.delete', { cardId: result }]])
    await world.settle()
    const saved = s.saved()
    record('events', Object.values(saved['intent-event']).map(({ payload }) => [payload.seq, payload.type, payload.at]).sort(([left], [right]) => left - right))
    record('runs', s.runs().map(({ kind, status, startedAt }) => [kind, status, startedAt]))
    await playback(world, record, 'answers', { pictures: (step) => step === 'on-6' })
    await topbar(page).getByRole('button', { name: 'Playback' }).click()
    const panel = page.getByRole('group', { name: 'Playback' })
    const track = panel.locator('.timeline-scrub')
    await track.waitFor()
    const { x, y, width, height } = await track.boundingBox()
    for (const part of [0, 0.33, 0.5, 0.77, 1]) {
      await page.mouse.click(x + Math.min(width - 1, width * part + 0.5), y + height / 2)
      await page.waitForTimeout(350)
      record(`scrub-${part}`, [await panel.getByRole('progressbar').getAttribute('aria-label'), await page.locator('.react-flow__node').allInnerTexts()])
    }
    await page.keyboard.press('Escape')
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'boards-old-answers-played', area, ...keyed,
  async run(world, record) {
    const { s, page, save } = await asking(world, record)
    const version = (id, number, text, day, more = {}) => ({ id, number, text, createdAt: `2026-01-0${day}T08:00:00.000Z`, fromRunId: 'run-1', ...more })
    const old = {
      cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), ask('a1', 'Asker', 400, 0), card('result', 'r1', 'Report', 900, 0, { size: { width: 360, height: 260 } }), card('result', 'r2', 'Undated', 900, 320, { size: { width: 360, height: 260 } })],
      connections: [wire('w1', 'n1', 'a1'), wire('w2', 'a1', 'r1'), wire('w3', 'a1', 'r2')],
      outputs: [
        { id: 'o1', resultCardId: 'r1', chosenVersionId: 'v1', versions: [version('v2', 2, 'Second words', 3), version('v1', 1, 'First words', 2)] },
        { id: 'o2', resultCardId: 'r2', chosenVersionId: 'u2', versions: [version('u1', 1, 'Dated words', 2), version('u2', 2, 'Later words', 3)] },
      ],
    }
    await boardOf(world, page, 'Old answers', old)
    await save('start')
    await page.getByRole('group', { name: /: Report/ }).first().waitFor()
    await topbar(page).getByRole('button', { name: 'Playback' }).click()
    record('untouched', await page.getByRole('group', { name: 'Playback' }).ariaSnapshot())
    record('untouched-screen', await shot(world))
    await page.keyboard.press('Escape')
    await clearSelection(page)
    await page.locator('.react-flow__node').filter({ hasText: 'Alpha body' }).first().click({ position: { x: 60, y: 10 } })
    await page.keyboard.press('Delete')
    await save('one-change')
    await playback(world, record, 'one-change')
    await finish(world, record)
    await s.provider.stop()
  },
}, {
  id: 'boards-card-ais', area, ...keyed,
  async run(world, record) {
    const { s, page, save } = await asking(world, record)
    await boardOf(world, page, 'Room', {
      cards: [note('n1', 'Alpha', 'You are the harbour master.', 0, 0), note('n2', 'Beta', 'You run the boats.', 0, 220), ask('a1', 'Asker', 420, 0)],
      connections: [wire('w1', 'n1', 'a1'), wire('w2', 'n2', 'a1', { polarity: 'pushesAgainst' })],
    })
    await save('start')
    const id = idOf(save, 'Asker')
    await addCardAi(s, id, /Alpha/)
    await save('alpha-joins')
    await addCardAi(s, id, /Beta/)
    await save('beta-joins')
    record('names', await s.card(id).getByRole('button').evaluateAll((items) => items.map((item) => item.getAttribute('aria-label') ?? item.textContent)))
    const more = s.card(id).getByRole('button', { name: 'More AIs' })
    const roster = async () => {
      if (await more.count()) { await more.press('Enter'); const dialog = page.getByRole('dialog', { name: 'AIs' }); await dialog.waitFor(); return dialog }
      return s.card(id)
    }
    const choose = async (name, provider, model) => {
      const faces = await roster()
      if (name === 'alpha-other') record('roster', await faces.ariaSnapshot())
      await faces.getByRole('combobox', { name: 'Model for Alpha' }).press('Enter')
      const tabs = page.getByRole('radiogroup', { name: 'Provider' })
      await tabs.waitFor()
      await tabs.getByRole('radio', { name: provider }).click()
      record(`${name}-models`, (await page.getByRole('option').allInnerTexts()).map((text) => text.split('\n')[0]))
      await page.getByRole('option', { name: model }).first().click()
      await save(name)
      for (let press = 0; press < 3 && await page.getByRole('dialog').or(tabs).count(); press++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200) }
    }
    await choose('alpha-other', 'OpenRouter', /Luna/)
    await choose('alpha-same-again', 'OpenRouter', /Luna/)
    await choose('alpha-back', 'OpenRouter', /Gemini/)
    await round(s, id, '@Alpha When do boats leave?', [['Alpha', say('At six.'), 'At six.']])
    record('answers', await roomSeen(s, id))
    await save('answered')
    await removeAi(s, id, 'Remove Beta')
    await save('beta-leaves')
    await removeAi(s, id, 'Remove Alpha')
    await save('alpha-leaves')
    record('after', await s.text(id))
    await fitView(page)
    record('screen', await shot(world))
    await finish(world, record)
    await s.provider.stop()
  },
}, {
  id: 'boards-talk-two-ais', area, ...keyed,
  async run(world, record) {
    const local = localAis(world, { install: ['claude'] })
    const { s, page, save } = await asking(world, record)
    const harbour = (id, title, y, more) => ask(id, title, 0, y, { blocks: [{ id: `b-${id}`, text: `Speak for ${title}.` }], ...more })
    await boardOf(world, page, 'Two AIs', {
      cards: [harbour('a1', 'Growth', 0, { model: 'opus', meta: { aiProvider: 'claude-code' } }), harbour('a2', 'Quality', 340), talk('c1', 'Talk', 460, 0, { blocks: [{ id: 'b3', text: 'Friday or Monday?' }], conversationStyle: 'debate', conversationTurns: 1 })],
      connections: [wire('w1', 'a1', 'c1'), wire('w2', 'a2', 'c1')],
    })
    await save('start')
    const id = idOf(save, 'Talk')
    s.provider.chatFor((body) => body.temperature === 0.3, say('Name'), true)
    const over = async (name) => {
      await until(() => rowsOf(world, 'run').length > 0 && rowsOf(world, 'run').every(({ status }) => status !== 'running'), 'the talk', 60_000)
      await save(name)
      const said = rowsOf(world, 'card').filter(({ kind }) => kind === 'result').map((one) => one.id)
      record(`${name}-words`, await Promise.all(said.map((one) => s.text(one))))
      record(`${name}-sent`, s.sent().map(({ body }) => [body?.model, body?.messages]))
      return said[0]
    }
    const start = async (name, first, second) => {
      local.turn('claude', { gate: name }, ...claude.says(first))
      s.provider.chat(say(second))
      const before = rowsOf(world, 'run').length
      await s.card(id).getByRole('button', { name: 'Start', exact: true }).click()
      await until(() => rowsOf(world, 'run').length > before, 'the talk to start', 60_000)
      await local.reached(name)
      await until(() => rowsOf(world, 'card').some(({ kind, size }) => kind === 'result' && size), 'the size of the new Result')
      local.release(name)
      return over(name)
    }
    await start('first', 'Growth says Friday.', 'Quality says Monday.')
    const result = await start('second', 'Growth says noon.', 'Quality says dusk.')
    await clearSelection(page)
    await fitView(page)
    record('screen', await shot(world))
    const go = async (name, first, second) => {
      local.turn('claude', ...claude.says(first))
      s.provider.chat(say(second))
      await s.card(result).getByPlaceholder('Add to the conversation…').fill(`Me: ${name}`)
      await s.card(result).getByRole('button', { name: 'Continue', exact: true }).click()
      await waitText(s, result, second)
      return over(name)
    }
    await go('goes-on', 'Growth goes on.', 'Quality goes on.')
    record('claude', local.runs().length)
    await world.close()
    await s.open()
    await s.card(result).waitFor()
    await go('after-restart', 'Growth is back.', 'Quality is back.')
    await finish(world, record)
    await s.provider.stop()
  },
}, {
  id: 'boards-continue-old-talks', area, ...keyed,
  async run(world, record) {
    const { s, page, save } = await asking(world, record)
    const line = (id, speaker, cardId, text) => ({ id, speakerKind: 'participant', speakerName: speaker, participantCardId: cardId, text, turnNumber: 1 })
    const talked = (model, second = model) => { const { participants, ...rest } = conversationRun('a1', 'a2'); return { ...rest, participants: participants.map((one, index) => ({ ...one, model: index ? second : model })) } }
    const board = (run, second) => ({
      cards: [
        ask('a1', 'Growth', 0, 0, { blocks: [{ id: 'b1', text: 'Speak for growth.' }] }), ask('a2', 'Quality', 0, 340, { blocks: [{ id: 'b2', text: 'Speak for quality.' }] }),
        talk('c1', 'Talk', 460, 0, { blocks: [{ id: 'b3', text: 'Friday or Monday?' }], conversationStyle: 'debate', conversationTurns: 1 }), card('result', 'r1', 'Said', 920, 0, { size: { width: 380, height: 420 } }),
      ],
      connections: [wire('w1', 'a1', 'c1'), wire('w2', 'a2', 'c1'), wire('w3', 'c1', 'r1')],
      outputs: [{ id: 'o1', resultCardId: 'r1', chosenVersionId: 'v1', versions: [{ id: 'v1', number: 1, text: 'Growth: Friday.\n\nQuality: Monday.', createdAt: STAMP, fromRunId: 'run-1', transcript: [line('m1', 'Growth', 'a1', 'Friday.'), line('m2', 'Quality', 'a2', 'Monday.')] }] }],
      runs: run ? [{ id: 'run-1', askAiCardId: 'c1', kind: 'conversation', status: 'done', model: run, provider: 'openrouter', startedAt: STAMP, finishedAt: STAMP, usedCardIds: [], usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'Talk', producedVersionId: 'v1', conversation: talked(run, second) }] : [],
    })
    for (const [name, run, second] of [['No run', undefined], ['Same model', 'openai/gpt-5.6-luna'], ['Other model', 'openai/gpt-4.1'], ['Other speaker', 'openai/gpt-5.6-luna', 'openai/gpt-4.1']]) {
      const ideaId = await boardOf(world, page, name, board(run, second))
      await save(`${name}-start`)
      const said = named(world, ideaId)('Said')
      const box = s.card(said).getByPlaceholder('Add to the conversation…')
      record(`${name}-offered`, [await box.count(), await s.text(said)])
      s.provider.chatFor((body) => body.temperature === 0.3, (entry) => say(/growth/.test(JSON.stringify(entry.body)) ? 'Growth' : 'Quality'), true)
      s.provider.chat(say(`${name} one.`), say(`${name} two.`))
      if (await box.count()) {
        await box.fill('What about Tuesday?')
        await box.press('Enter')
        await waitText(s, said, 'What about Tuesday?').catch(() => {})
        await s.idle(said)
      }
      await page.waitForTimeout(1500)
      await save(`${name}-continued`)
      record(`${name}-words`, [await s.text(said), await box.inputValue().catch(() => null), await page.getByRole('alert').allInnerTexts()])
      record(`${name}-sent`, s.sent().map(({ body }) => [body?.model, body?.messages]))
      record(`${name}-screen`, await shot(world))
    }
    await finish(world, record)
    await s.provider.stop()
  },
}]
