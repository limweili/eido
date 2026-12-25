import { answers, begin, boardFile, button, card, chat, finish, note, poke, run, until, wire } from '../lib/screens.mjs'
import { AT, head, lines, seedKeys, view } from '../lib/screens-gaps.mjs'

const area = 'screens'
const ask = (id, x, y, text = '', more = {}) => ({ id, kind: 'askAi', title: id, model: 'openai/gpt-5', blocks: [{ id: `b-${id}`, text }], position: { x, y }, size: { width: 380, height: 360 }, ...more })
const result = (id, x, y, more = {}) => ({ id, kind: 'result', title: id, blocks: [], position: { x, y }, size: { width: 380, height: 360 }, ...more })
const version = (id, number, text, more = {}) => ({ id, number, text, createdAt: AT, fromRunId: `run-${id}`, ...more })
const said = (id, status = 'complete') => [{ id: `${id}-q`, role: 'user', text: `${id} question`, createdAt: AT, status: 'complete' }, { id: `${id}-a`, role: 'assistant', text: `${id} reply`, createdAt: AT, status, model: 'openai/gpt-5' }]
const bodies = (world) => world.network.filter(({ url }) => url.endsWith('/chat/completions')).map(({ body }) => (typeof body === 'string' ? JSON.parse(body) : body).messages)

export default [{
  id: 'screens-answers-follow-sources', area, seedRoot: seedKeys('openrouter'),
  async run(world, record) {
    const file = boardFile('web', 'Linked asks', {
      cards: [
        note('Facts', 0, 0, 'The facts', { title: 'Facts' }), result('Report', 0, 260), { id: 'Full', kind: 'group', title: 'Full', blocks: [], compressionPrompt: '', position: { x: 0, y: 700 }, size: { width: 420, height: 560 } }, note('Member', 20, 760, 'Member words', { title: 'Member', groupId: 'Full', size: { width: 380, height: 110 } }), result('Inner', 20, 880, { groupId: 'Full', size: { width: 380, height: 360 } }),
        { id: 'Short', kind: 'group', title: 'Short', blocks: [], compressionPrompt: 'Keep it short.', position: { x: 0, y: 1300 }, size: { width: 420, height: 240 } }, note('Shorted', 20, 1360, 'Words to shorten', { title: 'Shorted', groupId: 'Short', size: { width: 380, height: 160 } }), result('Inner two', 440, 1300, { groupId: 'Short', size: { width: 200, height: 240 } }),
        { id: 'Tone', kind: 'mod', blocks: [], position: { x: 480, y: 960 }, modV2: { kind: 'slider', title: 'TONE', accent: '#b45309', state: { steps: 0, stops: [], items: [{ id: 's1', label: 'WARMTH', v: 62, frame: '' }] }, treatOverride: null } },
        ask('First', 520, 0), ask('Second', 520, 420), ask('Third', 980, 0), ask('Fourth', 1440, 0), ask('Round', 980, 420), ask('About', 1440, 420), ask('After', 1900, 420),
        ask('Older', 980, 840, 'Old question'), result('Older answer', 1440, 840), ask('Down', 1900, 840), ask('Stopped', 980, 1240, 'Stopped question'), result('Stopped answer', 1440, 1240), ask('Under', 1900, 1240),
      ],
      connections: [
        wire('w-1', 'Facts', 'First'), wire('w-2', 'Report', 'First'), wire('w-3', 'Full', 'Second', { meta: { groupMode: 'full' } }), wire('w-4', 'Short', 'Second', { meta: { groupMode: 'compress' } }), wire('w-5', 'Tone', 'Second', { role: 'modifies' }),
        wire('w-6', 'First', 'Third'), wire('w-7', 'Second', 'Third'), wire('w-8', 'Third', 'Fourth'), wire('w-9', 'First', 'Fourth'), wire('w-10', 'Facts', 'Fourth', { polarity: 'pushesAgainst' }),
        wire('w-11', 'Round', 'About'), wire('w-12', 'About', 'Round'), wire('w-13', 'About', 'After'), wire('w-14', 'Older', 'Older answer'), wire('w-15', 'Older answer', 'Down'), wire('w-16', 'Older', 'Down'), wire('w-17', 'Stopped', 'Stopped answer'), wire('w-18', 'Stopped answer', 'Under'), wire('w-19', 'Report', 'Older'), wire('w-20', 'Full', 'Older', { meta: { groupMode: 'full' } }), wire('w-21', 'Short', 'Older', { meta: { groupMode: 'compress' } }),
      ],
      outputs: [
        { id: 'out-report', resultCardId: 'Report', chosenVersionId: 'r2', versions: [version('r1', 1, 'First report'), version('r2', 2, 'Second report', { followUpThread: { messages: [...said('one'), ...said('two', 'failed')] } })] },
        { id: 'out-inner', resultCardId: 'Inner', chosenVersionId: 'i1', versions: [version('i1', 1, 'Inner answer', { followUpThread: { messages: said('inner') } }), version('i2', 2, 'Inner answer two')] },
        { id: 'out-inner-two', resultCardId: 'Inner two', chosenVersionId: 'j1', versions: [version('j1', 1, 'Second inner')] },
        { id: 'out-short', resultCardId: 'Short', chosenVersionId: 'g1', versions: [version('g1', 1, 'Shortened words', { digestKey: 'old' })] },
        { id: 'out-older', resultCardId: 'Older answer', chosenVersionId: 'o2', versions: [version('o1', 1, 'Older one'), version('o2', 2, 'Older two', { sourceContext: { version: 1, sources: [{ cardId: 'Report', kind: 'result', label: 'Report', hash: 'older' }, { cardId: 'Full', kind: 'group', label: 'Full', groupMode: 'full', hash: 'older' }, { cardId: 'Short', kind: 'group', label: 'Short', groupMode: 'compress', hash: 'older' }, { cardId: 'gone', kind: 'note', label: 'Gone', hash: 'older' }] } })] },
        { id: 'out-stopped', resultCardId: 'Stopped answer', chosenVersionId: 's1', versions: [version('s1', 1, 'Half an ans', { provisional: true, provisionalReason: 'canceled' })] },
      ],
      runs: [['r1'], ['r2'], ['i1'], ['i2'], ['j1'], ['g1', { kind: 'groupDigest', askAiCardId: 'Short' }], ['o1', { askAiCardId: 'Older' }], ['o2', { askAiCardId: 'Older' }], ['s1', { askAiCardId: 'Stopped', status: 'canceled' }]].map(([id, more]) => run(`run-${id}`, id, { askAiCardId: 'none', usedCardIds: [], usedConnectionIds: [], ...more })),
    })
    const { page, snap, step, press } = await begin(world, record, { board: file, width: 1900, height: 1300 })
    const at = (name) => card(page, new RegExp(`^(Ask AI|Result|Note|Group|Mod)[^:]*: ${name}(,|$)`)).first()
    const names = ['First', 'Second', 'Third', 'Fourth', 'Round', 'About', 'After', 'Older', 'Down', 'Stopped', 'Under', 'Older answer', 'Report']
    const dialog = page.getByRole('dialog')
    const whole = () => view(page, 775, 450, 0.8)
    const states = async (name) => { await world.settle(); await whole(); record(name, Object.fromEntries(await Promise.all(names.map(async (one) => [one, await lines(at(one))])))) }
    await whole()
    await states('opened')
    await snap('opened-seen')
    const peeks = async (name, ...asks) => {
      for (const one of asks) {
        const chain = button(at(one), 'Chain')
        if (!await chain.count()) { record(`${name}-${one}`, 'no chain'); continue }
        await poke(chain)
        await dialog.waitFor()
        await world.settle()
        record(`${name}-${one}`, (await dialog.innerText()).split('\n'))
        await press('Escape')
        await until(async () => !await dialog.count(), 'the chain to close')
      }
    }
    const everything = ['Third', 'Fourth', 'About', 'After', 'Down', 'Under', 'Older']
    await peeks('chain', ...everything)
    world.reply((request) => chat(request) && /Tell more/.test(JSON.stringify(request.body)), answers('More ', 'about ', 'it.'))
    world.reply(chat, { ...answers('The same ', 'reply.'), repeat: true })
    let sends = 0
    const send = async (name, words, count) => {
      const before = bodies(world).length
      await at(name).getByRole('textbox', { name: 'Ask AI' }).fill(words)
      await button(at(name), 'Send').click()
      await until(async () => await dialog.count() || bodies(world).length > before, 'the question to leave or the gate to open')
      if (await dialog.count()) { record(`gate-${name}-${++sends}`, (await dialog.innerText()).split('\n')); await dialog.getByRole('button', { name: /^Run/ }).last().click() }
      await until(async () => bodies(world).length >= before + count && !await page.getByRole('button', { name: 'Stop', exact: true }).count(), `${count} answers`, 40_000)
      await world.settle()
    }
    await send('First', 'Question one', 1)
    await send('Second', 'Question two', 2)
    await send('Third', 'Question three', 1)
    await states('three-ran')
    await peeks('chain-ran', ...everything)
    await send('Fourth', 'Question four', 1)
    await states('four-ran')
    const edit = async (name, words, more) => {
      await at(name).click(head)
      await at(name).getByText(words).dblclick()
      const field = at(name).locator('[contenteditable="true"]')
      await until(() => field.evaluate((element) => element.contains(document.activeElement)), 'the note to take keys')
      await press('Control+End')
      await page.keyboard.type(more)
    }
    const changes = {
      'source-edited': async () => { await edit('Facts', 'The facts', ' changed'); await press('Escape') },
      'source-moved': async () => { await at('Facts').click(head); await press('ArrowRight', 'ArrowDown') },
      'result-version': async () => { await at('Report').click(head); await button(at('Report'), 'Version 1').click() },
      'result-version-back': async () => { await button(at('Report'), 'Version 2').click() },
      'result-follow-up': async () => { const field = at('Report').getByRole('textbox', { name: 'Ask a follow-up…' }); await field.fill('Tell more'); await field.press('Enter'); await at('Report').getByText('More about it.').waitFor() },
      'inner-version': async () => { await at('Inner').click(head); await button(at('Inner'), 'Version 2').click() },
      'member-edited': async () => { await edit('Shorted', 'Words to shorten', ' now'); await press('Escape') },
      'older-version': async () => { await at('Older answer').click(head); await button(at('Older answer'), 'Version 1').click() },
      'member-removed': async () => { await at('Member').click(head); await press('Delete') },
      'source-removed': async () => { await at('Facts').click(head); await press('Delete') },
    }
    for (const [name, change] of Object.entries(changes)) {
      await whole()
      await change()
      await press('Escape')
      await states(name)
      await peeks(`${name}-chain`, 'Fourth', 'Down')
    }
    await snap('changed-seen')
    for (const index of [1, 2, 3, 4]) { await press('Control+z'); await states(`undo-${index}`) }
    await press('Control+Shift+z')
    await states('redo')
    await step('round-chain', () => poke(button(at('About'), 'Chain')).then(() => dialog.waitFor()))
    await press('Escape')
    await until(async () => !await dialog.count(), 'the chain to close')
    await send('After', 'Question about the round', 3)
    await states('round-ran')
    record('asked', bodies(world))
    await finish(world, record)
  },
}]
