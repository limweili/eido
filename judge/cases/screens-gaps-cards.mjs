import { answers, begin, boardFile, both, button, card, chat, finish, mod, note, picture, poke, run, savedRows, stillView, until, wire } from '../lib/screens.mjs'
import { AT, head, lines, scrollAll, seedKeys, steadyNames, view } from '../lib/screens-gaps.mjs'

const area = 'screens'
const version = (id, number, text, more = {}) => ({ id, number, text, createdAt: AT, fromRunId: `run-${id}`, ...more })
const sources = (...ids) => ({ version: 1, sources: ids.map(([cardId, label]) => ({ cardId, label, kind: 'note', hash: 'older' })) })
const slow = (...parts) => ({ ...answers(...parts), delay: 60_000 })

export default [{
  id: 'screens-group-members', area, seedRoot: seedKeys('openrouter'),
  async run(world, record) {
    const inside = (index) => ({ x: 40 + (index % 4) * 330, y: 80 + Math.floor(index / 4) * 260 })
    const place = (index, more = {}) => ({ position: inside(index), groupId: 'pack', ...more })
    const file = boardFile('members', 'Members', {
      cards: [
        { id: 'pack', kind: 'group', title: 'Pack', blocks: [], compressionPrompt: 'Keep the numbers.', position: { x: 0, y: 0 }, size: { width: 1380, height: 880 } },
        note('plain', 0, 0, '# Plain\n\nWith **bold** and [a link](https://example.com/inside)', { title: 'Plain', ...place(0), assets: [picture('as-red', 'red.png', [220, 60, 50]), { id: 'as-text', kind: 'file', name: 'words.txt', mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,V29yZHM=', size: 5, createdAt: AT }] }),
        note('bare', 0, 0, '', place(1)),
        { ...mod('slider', 0, 0), ...place(2) },
        { id: 'answers', kind: 'result', title: 'Answers', blocks: [], size: { width: 300, height: 240 }, ...place(3) },
        { id: 'no-answer', kind: 'result', title: 'No answer', blocks: [], size: { width: 300, height: 200 }, ...place(4) },
        { id: 'new-ask', kind: 'askAi', title: 'New ask', blocks: [{ id: 'b-new', text: 'Not asked yet' }], size: { width: 300, height: 240 }, ...place(5) },
        { id: 'chat-ask', kind: 'askAi', title: 'Chat ask', blocks: [{ id: 'b-chat', text: '' }], size: { width: 300, height: 240 }, ...place(6), meta: { askV3: { standaloneParticipants: [], activeVersionId: 'c1', versions: [{ id: 'c1', number: 1, createdAt: AT, messages: [{ id: 'm1', role: 'user', text: 'Asked?', createdAt: AT }, { id: 'm2', role: 'assistant', text: 'Answered.', createdAt: AT, model: 'openai/gpt-5' }] }] } } },
        { id: 'old-ask', kind: 'askAi', title: 'Old ask', blocks: [{ id: 'b-old', text: 'Old question' }], size: { width: 300, height: 240 }, ...place(7), meta: { askV3: { mode: 'answer', standaloneParticipants: [], answerVersions: [{ id: 'o1', number: 1, text: 'Old one', createdAt: AT }, { id: 'o2', number: 2, text: 'Old two', createdAt: AT, accepted: true }], chosenAnswerVersionId: 'o1' } } },
        { id: 'talk', kind: 'conversation', blocks: [{ id: 'b-talk', text: 'A topic inside' }], size: { width: 300, height: 260 }, ...place(8), conversationStyle: 'debate', conversationTurns: 1 },
        note('outside', 1480, 0, 'Outside', { title: 'Outside' }), { id: 'lonely', kind: 'group', title: '', blocks: [], compressionPrompt: '', position: { x: 1480, y: 260 }, size: { width: 400, height: 300 } },
        { id: 'asker', kind: 'askAi', title: 'Asker', blocks: [{ id: 'b-asker', text: '' }], position: { x: 2000, y: 0 }, size: { width: 440, height: 440 } },
      ],
      connections: [wire('w-in', 'plain', 'answers', { reason: 'It proves it' }), wire('w-against', 'bare', 'answers', { polarity: 'pushesAgainst', strength: 'weak' }), wire('w-mod', 'mod-slider', 'new-ask', { role: 'modifies' }), wire('w-out', 'outside', 'plain'), wire('w-pack', 'pack', 'asker', { meta: { groupMode: 'full' } })],
      outputs: [
        { id: 'out-answers', resultCardId: 'answers', chosenVersionId: 'a2', versions: [version('a1', 1, 'First answer'), version('a2', 2, 'Second **answer**', { accepted: true, followUpThread: { messages: [{ id: 'f1', role: 'user', text: 'Why?', createdAt: AT, status: 'complete' }, { id: 'f2', role: 'assistant', text: 'Because.', createdAt: AT, status: 'complete', model: 'openai/gpt-5' }] } }), version('a3', 3, '')] },
        { id: 'out-pack', resultCardId: 'pack', chosenVersionId: 'p2', versions: [version('p1', 1, 'First summary', { digestKey: 'old' }), version('p2', 2, 'Second summary with [a link](https://example.com/summary)', { digestKey: 'older', sourceContext: sources(['plain', 'Plain'], ['gone', 'Lost']) }), version('p3', 3, 'Stopped summ', { provisional: true, provisionalReason: 'canceled' }), version('p4', 4, '', { provisional: true, provisionalReason: 'failed', provisionalMessage: 'It failed.' })] },
      ],
      runs: [run('run-a1', 'a1'), run('run-a2', 'a2'), ...['p1', 'p2', 'p3', 'p4'].map((id) => run(`run-${id}`, id, { kind: 'groupDigest', askAiCardId: 'pack', status: { p3: 'canceled', p4: 'failed' }[id] ?? 'done', usedCardIds: ['plain'], usedConnectionIds: [] }))],
    })
    const { page, snap, step, press } = await begin(world, record, { board: file, dark: true })
    await view(page, 1200, 200)
    const pack = card(page, /^Group: Pack|^Group.*Pack/).first()
    await button(pack, 'Details').click()
    const dialog = page.getByRole('dialog').first()
    await dialog.waitFor()
    const show = async (name, options) => { await scrollAll(dialog); await snap(name, options); await scrollAll(dialog, 1e6); await snap(`${name}-end`); record(`${name}-words`, await lines(dialog)) }
    await show('details', both)
    const rows = dialog.locator('.context-item__disclosure[aria-expanded=false]')
    for (let left = await rows.count(); left > 0; left--) await rows.first().click()
    await world.settle()
    await show('members-open', both)
    for (const number of [1, 3, 4, 2]) {
      const pick = dialog.getByRole('button', { name: new RegExp(`^Version ${number}`) })
      await pick.first().click()
      await world.settle()
      record(`summary-${number}`, await lines(dialog.locator('.group-compaction-card')))
      await scrollAll(dialog)
      await snap(`summary-${number}-seen`)
    }
    const summary = dialog.locator('.group-compaction-card')
    await button(summary, 'Copy').click()
    record('summary-copied', [await world.clipboard(), await summary.getByRole('button', { name: 'Copied' }).count()])
    await button(summary, 'Keep this').click()
    await summary.getByRole('link').first().click()
    await button(dialog, 'Context').first().click()
    const used = page.getByRole('dialog').last()
    await until(async () => await page.getByRole('dialog', { name: /What AI used/ }).count() === 1, 'what the summary used')
    await step('summary-used', () => world.settle())
    await button(used, 'Copy').click()
    record('used-copied', await world.clipboard())
    await press('Escape')
    await until(async () => await page.getByRole('dialog', { name: /What AI used/ }).count() === 0, 'the used panel to close')
    await button(dialog, 'View compaction prompt').click()
    const raw = dialog.getByRole('region', { name: 'Compaction prompt' })
    await button(raw, 'Copy').click()
    record('prompt-copied', [await world.clipboard(), await raw.getByRole('button', { name: 'Copied' }).count()])
    const prompt = dialog.getByRole('textbox', { name: 'Compaction prompt' })
    await prompt.click()
    await press('Control+End', 'Shift+Enter')
    await page.keyboard.type('And the names.')
    world.reply(chat, answers('Third summary.'))
    await press('Enter')
    await summary.getByText('Third summary.').waitFor()
    await world.settle()
    await show('summarised-by-key')
    world.reply(chat, slow('Never seen'))
    await button(summary, 'Compact now').or(button(dialog, 'Compact now')).or(button(dialog, 'Compact')).first().click()
    await button(dialog, 'Cancel').first().waitFor()
    await press('Escape')
    await step('running-behind', () => world.settle())
    await button(pack, 'Details').click()
    await button(dialog, 'Cancel').first().click()
    await world.settle()
    await show('cancelled')
    await press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await view(page, 2220, 220)
    await button(card(page, /^Ask AI: Asker/), 'Context').click()
    const context = page.getByRole('dialog', { name: 'Context' })
    await context.waitFor()
    await context.locator('.context-item__disclosure').first().click()
    await world.settle()
    await snap('group-in-context', both)
    record('group-in-context-words', await lines(context))
    await button(context, 'Go to card: Pack').click()
    await context.waitFor({ state: 'hidden' })
    await stillView(page)
    await view(page, 1680, 400)
    await stillView(page)
    await button(card(page, /^Group/).last(), 'Details').click()
    await show('empty-group')
    await finish(world, record)
  },
}, {
  id: 'screens-conversation-card', area, seedRoot: seedKeys('openrouter'),
  async run(world, record) {
    const talk = (id, x, text, more = {}) => ({ id, kind: 'conversation', title: id, blocks: [{ id: `b-${id}`, text }], position: { x, y: 0 }, size: { width: 380, height: 380 }, conversationStyle: 'debate', conversationTurns: 1, ...more })
    const ask = (id, x, y, text) => ({ id, kind: 'askAi', title: id, blocks: [{ id: `b-${id}`, text }], model: 'openai/gpt-5', position: { x, y }, size: { width: 380, height: 320 } })
    const file = boardFile('talks', 'Talks', {
      cards: [ask('Growth', 0, 460, 'Speak for growth.'), ask('Quality', 420, 460, 'Speak for quality.'), talk('Talk', 0, 'Should we **ship**? See [the page](https://example.com/topic)'), talk('Bare', 420, ''), talk('Alone', 840, 'Nobody here'), note('fact', 840, 460, 'A shared fact', { title: 'Fact' })],
      connections: [wire('w-g', 'Growth', 'Talk'), wire('w-q', 'Quality', 'Talk'), wire('w-f', 'fact', 'Talk'), wire('w-bg', 'Growth', 'Bare'), wire('w-bq', 'Quality', 'Bare')],
    })
    const { page, snap, step, press } = await begin(world, record, { board: file, dark: true, width: 1400, height: 900 })
    const at = (name) => card(page, new RegExp(`^Conversation: ${name}|^Conversation.*${name}`)).first()
    const rests = async () => { await world.settle(); await until(async () => !await page.getByRole('button', { name: 'Stop', exact: true }).count(), 'the talk to end') }
    await view(page, 620, 380)
    await at('Bare').click(head)
    const topic = (it) => it.getByRole('textbox', { name: 'What should they talk about?' })
    await topic(at('Bare')).click()
    await until(() => page.evaluate(() => document.activeElement?.isContentEditable), 'the topic to take keys')
    await page.keyboard.type('Typed topic')
    await press('Escape')
    await step('typed', () => world.settle(), both)
    await at('Bare').click(head)
    await topic(at('Bare')).focus()
    await until(() => page.evaluate(() => document.activeElement?.isContentEditable), 'the topic to take keys again')
    await press('Control+End')
    await page.keyboard.type(' with more')
    await page.mouse.click(1300, 860)
    await step('typed-more', () => world.settle())
    record('topics', steadyNames()(savedRows(world, 'block', 'card')))
    await at('Talk').click(head)
    await topic(at('Talk')).getByRole('link').click()
    await at('Talk').getByText('Should we').click({ position: { x: 20, y: 8 } })
    await until(() => page.evaluate(() => document.activeElement?.isContentEditable), 'the topic to open where it was pressed')
    await page.keyboard.type('XX')
    await press('Escape', 'Control+z')
    await step('pressed-topic', () => world.settle())
    await step('steps', async () => { await at('Talk').click(head); for (const name of ['Increase turns', 'Increase turns', 'Decrease turns']) await button(at('Talk'), name).click() })
    await step('alone', () => button(at('Alone'), 'Start').click())
    world.reply(chat, { ...answers('Growth says **yes**.'), delay: 4_000 })
    for (const words of ['Quality says no.', 'Growth again.', 'Quality again.']) world.reply(chat, answers(words))
    await at('Talk').click(head)
    await button(at('Talk'), 'Start').click()
    const result = page.getByRole('group', { name: /^Result|^Transcript/ }).last()
    await result.getByText('Quality again.').waitFor()
    await rests()
    await button(page, 'Fit View').click()
    await snap('talked', both)
    await result.click(head)
    await poke(button(result, 'Copy'))
    record('copied', await world.clipboard())
    await step('note', () => poke(button(result, 'Create note')))
    const say = result.getByPlaceholder('Add to the conversation…')
    for (const words of ['Growth hears you.', 'Quality hears you.']) world.reply(chat, answers(words))
    await say.fill('What about support?')
    await press('Shift+Enter', 'Enter')
    await result.getByText('Quality hears you.').waitFor()
    await rests()
    await snap('continued')
    for (let index = 1; index <= 12; index++) world.reply(chat, answers(`Varied ${index}.`))
    await poke(button(result, 'Make variations'))
    await until(() => world.network.filter(chat).length === 18, 'three more talks')
    await rests()
    await snap('varied')
    await result.click(head)
    world.reply(chat, slow('Never'))
    await say.fill('One more round')
    await button(result, 'Continue').click()
    await button(result, 'Cancel').or(button(result, 'Stop')).first().waitFor()
    await say.fill('Said while it runs')
    await press('Enter')
    record('while-running', (await result.innerText()).split('\n'))
    await button(result, 'More actions').click()
    record('more-while-running', await lines(page.getByRole('menu')))
    await page.getByRole('menuitem', { name: 'Context' }).click()
    await page.getByRole('dialog').waitFor()
    record('used-while-running', await lines(page.getByRole('dialog')))
    await press('Escape')
    await until(async () => !await page.getByRole('dialog').count(), 'the used panel to close')
    await button(result, 'Cancel').or(button(result, 'Stop')).first().click()
    await rests()
    await snap('cancelled')
    world.reply(chat, { status: 429, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { message: 'Slow down', code: 429 } }), repeat: true })
    await say.fill('This one fails')
    await press('Enter')
    await rests()
    await snap('failed')
    await finish(world, record)
  },
}, {
  id: 'screens-conversation-no-key', area,
  async run(world, record) {
    const file = boardFile('keyless', 'Keyless talk', {
      cards: [
        { id: 'one', kind: 'askAi', title: 'One', blocks: [{ id: 'b-one', text: 'Speak.' }], position: { x: 0, y: 440 }, size: { width: 380, height: 320 } }, { id: 'two', kind: 'askAi', title: 'Two', blocks: [{ id: 'b-two', text: 'Speak.' }], position: { x: 420, y: 440 }, size: { width: 380, height: 320 } },
        { id: 'talk', kind: 'conversation', title: 'Talk', blocks: [{ id: 'b-talk', text: 'Topic' }], position: { x: 0, y: 0 }, size: { width: 380, height: 380 }, conversationStyle: 'debate', conversationTurns: 1 },
        { id: 'said', kind: 'result', title: 'Said', blocks: [], position: { x: 420, y: 0 }, size: { width: 240, height: 380 } },
      ],
      connections: [wire('w-1', 'one', 'talk'), wire('w-2', 'two', 'talk'), wire('w-3', 'talk', 'said')],
      outputs: [{ id: 'out-said', resultCardId: 'said', chosenVersionId: 's1', versions: [version('s1', 1, '', { transcript: [{ id: 'l1', speakerKind: 'participant', speakerName: 'One', participantCardId: 'one', text: 'See [this](https://example.com/said).', turnNumber: 1 }, { id: 'l2', speakerKind: 'participant', speakerName: 'Two', participantCardId: 'two', text: '', turnNumber: 1 }] })] }],
      runs: [run('run-s1', 's1', { kind: 'conversation', askAiCardId: 'talk' })],
    })
    const { page, snap, step, press } = await begin(world, record, { board: file })
    await view(page, 400, 380)
    const keyed = async (name, act) => { await act(); await page.getByRole('dialog').last().waitFor(); await snap(name); await press('Escape'); await until(async () => !await page.getByRole('dialog').count(), 'the key panel to close') }
    const talk = card(page, /^Conversation/).first()
    const said = card(page, /^Result: Said/)
    await talk.click(head)
    await keyed('start-no-key', () => button(talk, 'Start').click())
    await said.click(head)
    await said.getByRole('link').click()
    await button(said, 'Context').click()
    await page.getByRole('dialog').waitFor()
    await press('Escape')
    await until(async () => !await page.getByRole('dialog').count(), 'the used panel to close')
    await keyed('variations-no-key', () => button(said, 'Make variations').click())
    await said.getByPlaceholder('Add to the conversation…').fill('Go on')
    await keyed('continue-no-key', () => press('Enter'))
    await snap('after')
    await finish(world, record)
  },
}]
