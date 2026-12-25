import { scene } from '../lib/ai-runs.mjs'
import { localAis } from '../lib/ai-runs-local.mjs'
import { answers, begin, boardFile, both, button, card, chat, finish, focused, note, picture, run, savedRows, stillView, until, wire } from '../lib/screens.mjs'
import { AT, finishSteady, head, kept, lines, seedKeys, view } from '../lib/screens-gaps.mjs'

const area = 'screens'
const shared = { modifiers: ['Shift'], position: { x: 30, y: 12 } }
const version = (id, more = {}) => ({ id: `v-${id}`, number: 1, text: `The ${id} answer`, createdAt: AT, fromRunId: `run-${id}`, ...more })
const said = (id, role, text) => ({ id, role, text, createdAt: AT, status: 'complete', ...(role === 'assistant' ? { model: 'openai/gpt-5' } : {}) })
const pdf = { id: 'as-paper', kind: 'file', name: 'paper.pdf', mimeType: 'application/pdf', dataUrl: `data:application/pdf;base64,${Buffer.from('%PDF-1.4').toString('base64')}`, size: 8, createdAt: AT }

export default [{
  id: 'screens-pictures-and-links', area,
  async run(world, record) {
    const links = 'See [the page](https://example.com/a) and [**bold** and *soft* words](https://example.com/b) now.\n\n\\[not a link](javascript:alert(1)) and [bad](javascript:alert(2)) and \\<b> and <b>.\n\n[with \\* a star](https://example.com/c) and [`code`](https://example.com/d)\n\nLast [end](https://example.com/e)'
    const board = boardFile('details', 'Pictures and links', {
      cards: [
        note('photos', 0, 0, 'Four files', { title: 'Photos', size: { width: 340, height: 420 }, assets: [picture('as-one', 'one.png', [220, 60, 50]), picture('as-two', 'two.png', [40, 90, 210], 200, 320), picture('as-three', 'three.png', [40, 160, 90], 1600, 1200), pdf] }),
        note('links', 400, 0, links, { title: 'Links', size: { width: 420, height: 380 } }),
        note('other', 400, 420, 'Another note', { title: 'Other' }),
      ],
      connections: [],
    })
    const { page, snap, step, press } = await begin(world, record, { board, dark: true, width: 1400, height: 900 })
    const at = (name) => card(page, new RegExp(`^Note: ${name}(,|$)`)).first()
    await view(page, 420, 260, 1)
    const text = async (name) => { await world.settle(); record(`${name}-text`, savedRows(world, 'block').map(({ saved }) => saved.text)) }
    const files = async (name) => { await world.settle(); record(`${name}-files`, savedRows(world, 'logical-asset').map(({ saved }) => saved.name)) }
    await at('Photos').click(head)
    const gallery = page.getByRole('dialog', { name: 'Images', exact: true })
    const now = async (name) => { await world.settle(); record(name, [await gallery.locator('figcaption').innerText(), await gallery.locator('.gallery-grid .active').getAttribute('title'), await gallery.locator('figure img').first().evaluate((image) => [image.alt, image.naturalWidth, image.naturalHeight])]) }
    await button(at('Photos'), 'one.png').first().click()
    await gallery.waitFor()
    await snap('gallery', both)
    for (const [index, key] of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowLeft', 'Control+ArrowLeft', 'Alt+ArrowRight', 'ArrowUp', 'a'].entries()) { await press(key); await now(`gallery-key-${index}-${key}`) }
    for (const name of ['two.png', 'one.png']) { await gallery.getByTitle(name).hover(); await gallery.getByTitle(name).focus(); await now(`gallery-near-${name}`); await gallery.getByTitle(name).click(); await now(`gallery-at-${name}`) }
    await button(gallery, 'Next').click()
    await now('gallery-next')
    await button(gallery, 'Previous').click()
    await now('gallery-previous')
    await step('gallery-remove', () => button(gallery, 'Remove').click())
    await button(gallery, 'Cancel').click()
    await files('kept')
    await button(gallery, 'Remove').click()
    await press('ArrowRight')
    record('remove-asked-again', await gallery.locator('figcaption').innerText())
    await button(gallery, 'Remove').click()
    await button(gallery, 'Confirm remove').click()
    await now('gallery-removed')
    await files('removed')
    await button(gallery, 'Remove').click()
    await button(gallery, 'Confirm remove').click()
    await world.settle()
    await snap('gallery-single', both)
    await press('ArrowRight')
    record('gallery-single-key', await gallery.locator('figcaption').innerText())
    await press('Escape')
    await gallery.waitFor({ state: 'detached' })
    record('gallery-closed', await focused(page))
    await world.settle()
    await stillView(page)
    record('card-behind-moved', savedRows(world, 'card').map(({ saved }) => [saved.title, saved.position]))
    await press('Control+z')
    await until(async () => await button(page, 'Redo').isEnabled(), 'the undo to be done')
    record('card-behind-after-undo', savedRows(world, 'card').map(({ saved }) => [saved.title, saved.position]))
    await files('undone')
    await snap('pictures-back')

    const field = at('Links')
    const dialog = page.getByRole('dialog', { name: 'Link' })
    await snap('links-read')
    record('links-read-as', await lines(field))
    await field.click(head)
    await field.getByText('Last').click()
    await page.waitForFunction(() => document.activeElement?.isContentEditable)
    await snap('links-edited')
    const openLink = async (name) => { await field.getByRole('link', { name }).first().click(); await dialog.waitFor() }
    await openLink('the page')
    await button(dialog, 'Edit link').click()
    await dialog.getByRole('textbox', { name: 'Title' }).fill('our page')
    await dialog.getByRole('textbox', { name: 'Title' }).press('Enter')
    record('link-sent-by-enter', [await dialog.count(), await focused(page)])
    await text('link-sent-by-enter')
    await openLink(/bold/)
    await button(dialog, 'Edit link').click()
    record('styled-title', await dialog.getByRole('textbox', { name: 'Title' }).inputValue())
    await dialog.getByRole('textbox', { name: 'Title' }).fill('one style')
    await dialog.getByRole('textbox', { name: 'Title' }).fill('')
    await text('title-emptied')
    await dialog.getByRole('textbox', { name: 'URL' }).pressSequentially('/more')
    await text('address-typed')
    for (const bad of ['https://exa mple.com', 'data:text/html,x', '']) { await dialog.getByRole('textbox', { name: 'URL' }).fill(bad); record(`address-${bad || 'empty'}`, (await dialog.innerText()).split('\n')) }
    await button(dialog, 'Done').click()
    await text('address-refused')
    await openLink('end')
    await button(dialog, 'Edit link').click()
    await step('removed-while-editing', () => button(dialog, 'Remove link').click())
    await text('removed-while-editing')
    await openLink('code')
    await button(dialog, 'Edit link').click()
    await dialog.getByRole('textbox', { name: 'Title' }).fill('plain')
    await button(dialog, 'Done').click()
    await text('code-title')
    await press('Escape', 'Escape')
    await snap('links-changed')
    for (const name of ['one', 'two', 'three']) { await press('Control+z'); await text(`undo-${name}`) }
    await finish(world, record)
  },
}, {
  id: 'screens-copy-refused', area,
  async run(world, record) {
    const notes = ['Plan', 'Risk'].map((name, index) => note(name.toLowerCase(), 0, index * 260, `${name} words`, { title: name }))
    const board = boardFile('copies', 'Copies', {
      cards: [
        ...notes,
        { id: 'ask', kind: 'askAi', title: 'Ask', model: 'openai/gpt-5', blocks: [{ id: 'b-ask', text: 'Question' }], position: { x: 380, y: 0 }, size: { width: 380, height: 420 }, meta: { askV3: { standaloneParticipants: [], activeVersionId: 'a1', versions: [{ id: 'a1', number: 1, createdAt: AT, messages: [{ id: 'm1', role: 'user', text: 'Question', createdAt: AT }, { id: 'm2', role: 'assistant', text: 'The reply', createdAt: AT, model: 'openai/gpt-5' }] }] } } },
        { id: 'report', kind: 'result', title: 'Report', blocks: [], position: { x: 820, y: 0 }, size: { width: 420, height: 460 } },
        { id: 'lonely', kind: 'result', title: 'Lonely', blocks: [], position: { x: 1300, y: 0 }, size: { width: 360, height: 300 } },
        { id: 'talk', kind: 'conversation', blocks: [{ id: 'b-talk', text: 'Topic' }], position: { x: 820, y: 520 }, size: { width: 360, height: 300 }, conversationStyle: 'debate' },
        { id: 'script', kind: 'result', title: 'Script', blocks: [], position: { x: 1240, y: 520 }, size: { width: 420, height: 380 } },
      ],
      connections: [wire('w1', 'plan', 'ask'), wire('w2', 'risk', 'ask'), wire('w3', 'talk', 'script')],
      outputs: [
        { id: 'o-report', resultCardId: 'report', chosenVersionId: 'v-report', versions: [{ ...version('report'), followUpThread: { messages: [said('f1', 'user', 'Why so?'), said('f2', 'assistant', 'Because of the plan.')] } }] },
        { id: 'o-lonely', resultCardId: 'lonely', chosenVersionId: 'v-lonely', versions: [version('lonely', { fromRunId: 'lost' })] },
        { id: 'o-script', resultCardId: 'script', chosenVersionId: 'v-script', versions: [version('script', { transcript: [{ id: 't1', speakerKind: 'participant', speakerName: 'Growth', participantCardId: 'plan', text: 'Go now.', turnNumber: 1 }] })] },
      ],
      runs: [run('run-report', 'v-report', { askAiCardId: 'ask', usedCardIds: ['plan'], usedConnectionIds: ['w1'] }), run('run-script', 'v-script', { kind: 'conversation', askAiCardId: 'talk', usedCardIds: ['plan'], usedConnectionIds: ['w3'] })],
    })
    const { page, snap, press } = await begin(world, record, { board, dark: true, width: 1800, height: 1000 })
    await view(page, 620, 340, 1)
    const at = (name) => card(page, new RegExp(`^(Ask AI|Result|Note|Conversation): ${name}(,|$)`)).first()
    await page.evaluate(() => {
      window.judgeCopies = []
      navigator.clipboard.write = async () => { throw new Error('refused') }
      navigator.clipboard.writeText = async (text) => { window.judgeCopies.push(['refused', text]); throw new Error('refused') }
      document.execCommand = (name) => {
        const field = document.activeElement
        window.judgeCopies.push([name, field.tagName, field.value ?? '', field.selectionEnd - field.selectionStart])
        if (window.judgeOlder === 'throws') throw new Error('refused')
        return window.judgeOlder === 'works'
      }
    })
    const look = async (name) => { record(name, { copies: await page.evaluate(() => window.judgeCopies.splice(0)), left: await page.evaluate(() => document.querySelectorAll('body > textarea').length), focus: await focused(page) }) }
    const context = page.getByRole('dialog', { name: 'Context' })
    for (const older of ['works', 'fails', 'throws']) {
      await page.evaluate((value) => { window.judgeOlder = value }, older)
      for (const [name, scope, index] of [['report', at('Report'), 0], ['follow-up', at('Report').locator('.followup-thread'), 0], ['script', at('Script'), 0], ['answer', at('Ask'), 0]]) {
        await scope.scrollIntoViewIfNeeded()
        if (name === 'report') await at('Report').click(head)
        if (name === 'script') await at('Script').click(head)
        if (name === 'answer') await at('Ask').click(head)
        const copy = scope.getByRole('button', { name: /^Copy/ }).nth(index)
        await copy.evaluate((element) => element.click())
        await until(() => page.evaluate(() => window.judgeCopies.length >= 2), 'the copy to be tried')
        record(`${older}-${name}-label`, await scope.getByRole('button', { name: /^(Copy|Copied)/ }).evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? one.innerText)))
        await look(`${older}-${name}`)
      }
      await button(at('Ask'), 'Context').click()
      await context.waitFor()
      await context.getByRole('radio', { name: 'Prompt' }).click({ force: true })
      await context.getByRole('button', { name: /^Copy/ }).first().click()
      await until(() => page.evaluate(() => window.judgeCopies.length >= 2), 'the context copy to be tried')
      record(`${older}-context-words`, (await context.innerText()).split('\n').filter((line) => /cop/i.test(line)))
      await look(`${older}-context`)
      record(`${older}-context-buttons`, await context.getByRole('button').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? one.innerText)))
      await press('Escape')
      await context.waitFor({ state: 'detached' })
      await at('Plan').click(head)
      await press('Control+c')
      await world.settle()
      await look(`${older}-cards`)
      const link = page.getByRole('toolbar', { name: 'Selected card actions' }).getByRole('button', { name: /link/i })
      if (await link.count()) { await link.first().click(); await world.settle(); await look(`${older}-card-link`); record(`${older}-card-link-says`, (await lines(page.locator('body'))).filter((line) => /link|cop/i.test(line))) }
      await press('Escape', 'Escape')
    }
    await snap('after-copies')
    const follow = at('Report').getByRole('textbox', { name: /follow-up/ })
    await at('Plan').click(head)
    await at('Report').click({ ...head, modifiers: ['Shift'] })
    const chosen = () => page.locator('.react-flow__node.selected').evaluateAll((all) => all.length)
    record('two-chosen', await chosen())
    await follow.click()
    await page.keyboard.type('some words here')
    await follow.click(shared)
    record('range-taken', [await chosen(), await follow.evaluate((element) => element.selectionEnd > element.selectionStart)])
    const opened = page.getByRole('dialog')
    const used = async (name) => {
      await at(name).click(head)
      const show = at(name).getByRole('button', { name: /what AI used|Context/i })
      if (!await show.count()) return record(`${name}-used`, 'no button')
      await show.first().click()
      await opened.first().waitFor()
      await snap(`${name}-used`, both)
      record(`${name}-used-words`, await lines(opened.first()))
      await press('Escape')
      await opened.first().waitFor({ state: 'detached' })
    }
    for (const name of ['Report', 'Lonely', 'Script']) await used(name)
    await finish(world, record)
  },
}, {
  id: 'screens-result-web-questions', area, seedRoot: seedKeys('openrouter'),
  async run(world, record) {
    const ask = (id, y, more) => ({ id, kind: 'askAi', title: id, model: 'openai/gpt-5', agentic: true, blocks: [{ id: `b-${id}`, text: `Question of ${id}` }], position: { x: 0, y }, size: { width: 320, height: 300 }, ...more })
    const result = (id, y) => ({ id, kind: 'result', title: id, blocks: [], position: { x: 400, y }, size: { width: 420, height: 380 } })
    const board = boardFile('web', 'Web questions', {
      cards: [ask('searches', 0), ask('researches', 440, { meta: { reachMode: 'research' } }), result('Found', 0), result('Studied', 440)],
      connections: [wire('w1', 'searches', 'Found'), wire('w2', 'researches', 'Studied')],
      outputs: ['Found', 'Studied'].map((id) => ({ id: `o-${id}`, resultCardId: id, chosenVersionId: `v-${id}`, versions: [version(id)] })),
      runs: [['Found', 'searches'], ['Studied', 'researches']].map(([id, from]) => run(`run-${id}`, `v-${id}`, { askAiCardId: from, agentic: true, usedCardIds: [], usedConnectionIds: [] })),
    })
    const { page, snap, press } = await begin(world, record, { board, dark: true, width: 1200, height: 1000 })
    await view(page, 640, 340, 1)
    const at = (name) => card(page, new RegExp(`^Result: ${name}(,|$)`)).first()
    const dialog = page.getByRole('dialog')
    const look = async (name, scope) => { await world.settle(); record(name, { card: await lines(at(scope)), asked: await dialog.allInnerTexts(), sent: world.network.filter(chat).length }) }
    const field = (name) => at(name).getByRole('textbox', { name: /follow-up/ })
    const leave = async () => { await press('Escape'); await until(async () => !await dialog.count(), 'the question to go') }
    const varied = async (name) => { await at(name).click(head); await button(at(name), 'Make variations').click(); await world.settle() }
    await varied('Studied')
    await look('variation-without-a-key', 'Studied')
    await field('Studied').fill('Tell more')
    await field('Studied').press('Enter')
    await look('follow-up-without-a-key', 'Studied')
    await varied('Found')
    await dialog.waitFor()
    await snap('variation-asked', both)
    await leave()
    await look('variation-left', 'Found')
    await field('Found').fill('Tell more')
    await field('Found').press('Enter')
    await dialog.waitFor()
    await snap('follow-up-asked')
    await button(dialog, 'Open Settings').click()
    await until(async () => /Settings/.test((await dialog.allInnerTexts()).join()), 'the settings')
    await world.settle()
    record('settings-opened', (await dialog.last().innerText()).split('\n').slice(0, 12))
    await leave()
    await look('settings-left', 'Found')
    world.reply(chat, answers('More ', 'words.'))
    await field('Found').press('Enter')
    await dialog.waitFor()
    await button(dialog, 'Continue').click()
    await until(() => world.network.filter(chat).length === 1, 'the follow-up to leave')
    await until(async () => /More words/.test(await at('Found').innerText()), 'the reply')
    await look('follow-up-answered', 'Found')
    await varied('Found')
    await dialog.getByRole('checkbox').check({ force: true })
    world.reply(chat, answers('Another version.'))
    await button(dialog, 'Continue').click()
    await until(async () => await button(at('Found'), /^Version/).count() > 1 || /Another version/.test(await at('Found').innerText()), 'the variations', 30_000)
    await until(async () => !await page.getByRole('button', { name: 'Stop', exact: true }).count(), 'the runs to end')
    await look('variations-made', 'Found')
    await field('Found').fill('Once more')
    world.reply(chat, answers('No question now.'))
    await field('Found').press('Enter')
    await until(async () => /No question now/.test(await at('Found').innerText()), 'the last reply')
    await look('never-asked-again', 'Found')
    record('asked', world.network.filter(chat).map(({ body }) => JSON.stringify(body)))
    record('kept-choice', Object.fromEntries(Object.entries(await kept(page)).filter(([key]) => /remind|settings/i.test(key))))
    await finishSteady(world, record)
  },
}, {
  id: 'screens-ai-list-keys', area, seedRoot: seedKeys('openrouter'),
  async run(world, record) {
    const models = [{ id: 'gpt-fast', displayName: 'GPT Fast' }, { id: 'gpt-slow', displayName: 'GPT Slow' }, { id: 'gpt-mid', displayName: 'GPT Mid' }]
    const agyModels = 'gemini-3-pro-high\tGemini 3 Pro High\ngemini-3-pro-low\tGemini 3 Pro Low\ngemini-3-pro-medium\tGemini 3 Pro Medium\ngemini-3-flash\tGemini 3 Flash\n'
    const local = localAis(world, { install: ['codex', 'agy'], answers: { codex: { status: { out: 'Logged in\n' }, models: { data: models }, skills: [] }, agy: { status: {}, version: { out: '1.6.1\n' }, models: { out: agyModels } } } })
    const s = await scene(world, { width: 1200, height: 1000 })
    await s.open()
    const { page } = s
    const c = await s.cards({ ask: { at: [0, 0], kind: 'askAi' }, other: { at: [420, 0], kind: 'askAi' } })
    const picker = page.locator('.e-model-picker__popover')
    const list = picker.getByRole('listbox')
    const trigger = (id) => s.card(id).getByRole('combobox', { name: /^Model/ }).first()
    const saved = (id) => { const { model, reasoningEffort, meta, aiSettings } = s.saved().card[id].payload; return { model, reasoningEffort, meta, aiSettings } }
    const ready = async () => {
      await world.settle()
      await until(async () => !/aria-busy|Loading|Checking/i.test(await picker.innerHTML()), 'the list of the AI')
      await world.settle()
    }
    const gone = () => until(async () => !await picker.count(), 'the list to close')
    const open = async (id) => { await s.show(id); await trigger(id).focus(); await page.keyboard.press('Enter'); await picker.waitFor(); await ready() }
    const keys = async (name, ...all) => { const seen = []; for (const key of all) { await page.keyboard.press(key); seen.push([key, await focused(page), await picker.count()]) } record(name, seen) }
    const look = async (name, id) => { await world.settle(); record(name, { picker: await picker.count() ? await lines(picker) : 'closed', trigger: await trigger(id).innerText(), saved: saved(id) }) }
    const provider = async (name) => { await picker.getByRole('radio', { name }).click({ force: true }); await ready() }
    await open(c.ask)
    await look('openrouter-list', c.ask)
    record('providers', await picker.getByRole('radio').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? one.innerText)))
    await provider(/Codex/)
    await look('codex-list', c.ask)
    await list.getByRole('option').first().focus()
    await keys('codex-keys', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'End', 'ArrowDown', 'Home', 'ArrowUp', 'a', 'Tab', 'Shift+Tab')
    await list.getByRole('option').nth(1).focus()
    await page.keyboard.press('Enter')
    await gone()
    await look('codex-chosen', c.ask)
    await open(c.ask)
    await look('codex-reopened', c.ask)
    await page.keyboard.press('Escape')
    await gone()
    record('codex-left', await focused(page))
    await trigger(c.ask).focus()
    await page.keyboard.press('ArrowDown')
    await picker.waitFor()
    await trigger(c.ask).evaluate((element) => element.focus())
    await page.keyboard.press('Escape')
    await gone()
    record('trigger-escape', await focused(page))
    await open(c.other)
    await provider(/Antigravity/)
    await look('antigravity-list', c.other)
    await list.getByRole('option').nth(1).click()
    await gone()
    await look('antigravity-chosen', c.other)
    await open(c.other)
    await look('antigravity-efforts', c.other)
    const efforts = picker.getByRole('radiogroup', { name: /reason|effort/i })
    for (const name of await efforts.getByRole('radio').allInnerTexts()) { await efforts.getByRole('radio', { name, exact: true }).click({ force: true }); await look(`antigravity-${name}`, c.other) }
    if (!await picker.count()) await open(c.other)
    await provider(/Claude/)
    await look('claude-not-here', c.other)
    const connect = picker.getByRole('dialog').getByRole('button')
    if (await connect.count()) {
      await connect.click()
      await until(async () => await page.getByRole('dialog').count() && !/Checking/.test(await page.getByRole('dialog').last().innerText()), 'the set up window')
      record('set-up-window', (await page.getByRole('dialog').last().innerText()).split('\n'))
      await s.dismiss()
    }
    await page.keyboard.press('Escape')
    await gone()
    await s.show(c.ask)
    await s.card(c.ask).getByRole('button', { name: 'Add files or AI' }).evaluate((element) => element.click())
    record('add-menu', await page.getByRole('menuitem').allInnerTexts())
    await page.getByRole('menuitem', { name: 'Codex · gpt-5.6-sol' }).click()
    await world.settle()
    record('room-made', (await s.card(c.ask).ariaSnapshot()).split('\n'))
    const second = s.card(c.ask).getByRole('combobox', { name: /^Model/ }).last()
    await second.focus()
    await page.keyboard.press('Enter')
    await picker.waitFor()
    await ready()
    await provider(/Claude/)
    await list.getByRole('option', { name: 'Opus' }).click()
    await gone()
    await world.settle()
    record('second-seat', { roles: (await s.card(c.ask).ariaSnapshot()).split('\n'), saved: saved(c.ask) })
    await s.box(c.ask).fill('@all Say hello')
    await page.keyboard.press('Escape')
    await s.box(c.ask).press('Enter')
    await until(async () => await page.getByRole('dialog').count() && !/Checking/.test(await page.getByRole('dialog').last().innerText()), 'the set up window')
    record('second-not-set-up', { words: (await page.getByRole('dialog').last().innerText()).split('\n'), card: await s.text(c.ask) })
    await s.dismiss()
    record('draft-kept', await s.box(c.ask).inputValue())
    record('runs', local.runs().length)
    await s.finish()
  },
}]
