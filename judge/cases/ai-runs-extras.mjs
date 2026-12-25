import { existsSync, mkdirSync } from 'node:fs'
import { json, png, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { claude, localAis, sent } from '../lib/ai-runs-local.mjs'
import { select, waitText } from '../lib/ai-runs-rooms.mjs'
import { pickModel, typeKeys } from '../lib/ai-runs-settings.mjs'
import { startResearch } from '../lib/ai-runs-waits.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const agent = ['--agent-client', 'judge', '--agent-session', 'session-one']
const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean)
const lens = (title, words) => JSON.stringify({ version: 1, kind: 'switch', title, identity: 'mint', treatment: null, state: { items: [{ label: 'ON', on: true, frame: words }, { label: 'OFF', on: false, frame: 'Never sent.' }] } })
const report = json({ status: 'completed', output: { answer: 'The full report.', sources: [] } })

export default [{
  id: 'ai-result-extra-cards', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await world.open({ args: s.provider.args }).then(() => world.close())
    await s.open()
    const c = await s.cards({
      note: { at: [0, 0], body: 'Boats leave at six.' }, ask: { at: [0, 320], kind: 'askAi', body: 'Plan the morning' },
      extra: { at: [0, 700], body: 'The café opens at eight.' }, picture: { at: [300, 700], body: 'A map' }, blank: { at: [600, 700], body: '' },
    })
    await s.pasteFile(c.picture, 'map.png', 'image/png', png(20, 90, 200))
    await s.wire([c.note, c.ask])
    s.provider.chat(say('The plan.'))
    await s.eido('run', c.ask, '--idea', s.ideaId, ...agent)
    await s.delegated(1)
    s.sent()
    const result = await s.result()
    const card = s.card(result)
    const box = card.getByPlaceholder('Ask a follow-up…')
    const picker = s.page.getByRole('dialog', { name: 'Add Card' })
    const add = async (name, act = 'Add to next message') => {
      await card.getByRole('button', { name: 'Add Card' }).click()
      await picker.waitFor()
      await picker.getByRole('searchbox', { name: 'Search Cards' }).fill(name)
      await picker.getByRole('button', { name: new RegExp(name) }).first().click()
      const copy = s.page.getByRole('dialog').last()
      await copy.getByRole('button', { name: act }).waitFor()
      const shown = lines(await copy.innerText())
      await copy.getByRole('button', { name: act }).click()
      await copy.waitFor({ state: 'detached' })
      return shown
    }
    const send = async (name, text) => {
      s.provider.chat(say(`${name} answer.`))
      await box.fill(text)
      await box.press('Enter')
      await waitText(s, result, `${name} answer.`)
      await world.settle()
      await select(s, result)
      record(name, { sent: s.sent(), text: await s.text(result) })
    }
    await s.show(result)
    await select(s, result)
    await card.getByRole('button', { name: 'Follow up', exact: true }).click()
    await box.waitFor()
    await card.getByRole('button', { name: 'Add Card' }).click()
    await picker.waitFor()
    record('every-card', lines(await picker.innerText()))
    await s.dismiss()
    record('copy-of-the-note', await add('café'))
    record('copy-of-the-picture', await add('map'))
    record('draft', await s.text(result))
    await send('two-cards', 'Use these')
    await send('next-message', 'And without new Cards?')
    await s.edit([['card.update-content', { cardId: c.extra, body: 'The café opens at nine.' }]])
    await world.settle()
    record('changed-copy', await add('café', 'Use latest'))
    await card.getByRole('button', { name: /^Remove .*café/ }).click()
    await send('removed-again', 'Nothing added')
    await add('café', 'Use latest')
    await send('latest', 'Use the new time')
    await world.close()
    await s.open()
    await s.show(result)
    await select(s, result)
    record('reopened', await s.text(result))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-quote-and-thread', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    s.provider.chat(say('The harbour is old. The bridge is new.\n\nA second part follows.'))
    await s.asked(ask, 'Tell me about the harbour')
    s.sent()
    const quote = async (words) => {
      await s.show(ask)
      await s.card(ask).getByText(words).last().evaluate((node, wanted) => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
        let text = walker.nextNode()
        while (!text.data.includes(wanted)) text = walker.nextNode()
        const range = document.createRange()
        range.setStart(text, text.data.indexOf(wanted))
        range.setEnd(text, text.data.indexOf(wanted) + wanted.length)
        getSelection().removeAllRanges()
        getSelection().addRange(range)
        node.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      }, words)
      await s.card(ask).getByRole('button', { name: 'Quote' }).click()
    }
    await quote('The bridge is new.')
    record('quoted', await s.text(ask))
    s.provider.chat(say('Built last year.'))
    await s.asked(ask, 'How new?')
    record('quoted-answer', await s.seen(ask))
    await quote('A second part follows.')
    s.provider.chat(say('The second part is about boats.'))
    await s.asked(ask, 'Which part?')
    record('second-quote', await s.seen(ask))
    await s.card(ask).getByRole('button', { name: /^View thread/ }).first().click()
    const thread = s.page.getByRole('textbox', { name: 'Reply in thread' })
    await thread.waitFor()
    record('thread', lines(await s.page.getByRole('dialog').last().innerText()))
    s.provider.chat(say('Answered in the thread.'))
    const before = s.provider.chats().length
    await thread.fill('One more thing here')
    await thread.press('Enter')
    await s.provider.count(before + 1)
    await until(async () => (await s.page.locator('body').innerText()).includes('Answered in the thread.'), 'the answer in the thread')
    await world.settle()
    record('thread-answer', lines(await s.page.getByRole('dialog').last().innerText()))
    await s.dismiss()
    await s.idle(ask)
    record('after-the-thread', await s.seen(ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-conversation-guidance', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await world.open({ args: s.provider.args }).then(() => world.close())
    await s.open()
    const c = await s.cards({
      ada: { at: [380, 0], kind: 'askAi', body: 'You are the harbour master.' }, ben: { at: [380, 420], kind: 'askAi', body: 'You run the fleet.' }, note: { at: [0, 900], body: 'Tides turn at five.' },
      talk: { at: [780, 100], kind: 'conversation', topic: 'When should boats leave?', conversationStyle: 'debate', conversationTurns: 1 },
    })
    const mod = async (x, y, title, words) => (await s.apply('mod', 'create', '--x', String(x), '--y', String(y), '--spec', lens(title, words))).commandResults[0].cardId
    const [mine, everyone] = [await mod(0, 0, 'MINE', 'Only the harbour master doubts it.'), await mod(0, 420, 'EVERYONE', 'All speak in short lines.')]
    await s.wire([mine, c.ada], [everyone, c.talk], [c.ada, c.talk], [c.ben, c.talk])
    record('a-mod-cannot-guide-a-note', await s.wire([mine, c.note]).then(() => 'wired', (error) => error.message.split('\n')[0]))
    s.provider.chatFor((body) => body.temperature === 0.3, say('A Speaker'), true)
    s.provider.chat({ ...say('Ada speaks.'), before: 'first turn' }, say('Ben speaks.'))
    await s.show(c.talk)
    await s.card(c.talk).getByRole('button', { name: 'Start', exact: true }).click()
    await s.provider.reached('first turn')
    await until(() => Object.values(s.saved().card).some(({ payload }) => payload.kind === 'result' && payload.size), 'the size of the new Result')
    s.provider.release('first turn')
    await s.provider.count(2)
    await s.delegated(1)
    record('talk', { sent: s.sent(), text: await s.text(await s.result()) })
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-delegated-step-limit', area,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi', body: 'Question' } })
    const run = (count) => s.eido('run', ask, '--idea', s.ideaId, '--variations', String(count), ...agent)
    const codes = []
    for (let index = 0; index < 62; index++) codes.push((await run(8)).code)
    record('first-496', codes)
    record('one-too-many', await run(5))
    record('exactly-500', await run(4))
    record('501', await run(1))
    record('sent', s.sent())
    await s.finish()
  },
}, {
  id: 'ai-key-removed-and-draft-files', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    s.provider.chat(say('With a key.'))
    await s.asked(ask, 'First')
    s.sent()
    await s.card(ask).locator('input[type=file]').setInputFiles([{ name: 'private.png', mimeType: 'image/png', buffer: png(20, 90, 200) }, { name: 'shared.png', mimeType: 'image/png', buffer: png(200, 90, 20) }])
    await s.card(ask).getByRole('button', { name: /^Remove .*shared\.png/ }).waitFor()
    await s.card(ask).getByRole('button', { name: /^Remove .*private\.png/ }).click()
    await s.card(ask).getByRole('button', { name: /^Remove .*private\.png/ }).waitFor({ state: 'detached' })
    s.provider.chat(say('One file.'))
    await s.asked(ask, 'Only the second file')
    record('one-file-removed', await s.seen(ask))
    await typeKeys(s, { openrouter: '' })
    await s.closeSettings()
    await world.settle()
    await s.ask(ask, 'Without a key')
    await world.settle()
    record('no-key', await s.seen(ask))
    await s.dismiss()
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-kept-from-the-last-version', area, seedRoot: seedKeys('openrouter', 'linkup'),
  async run(world, record) {
    const local = localAis(world)
    world.useApp('released')
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ local: { at: [0, 0], kind: 'askAi' }, online: { at: [420, 0], kind: 'askAi' }, research: { at: [840, 0], kind: 'askAi' } })
    mkdirSync(world.at('files', 'work'))
    world.answerDialog({ canceled: false, filePaths: [world.at('files', 'work')] })
    await s.page.getByRole('button', { name: 'Add folder' }).click()
    await until(async () => /work/.test(await s.page.locator('header').innerText()), 'the folder')
    await pickModel(s, c.local, 'Claude Code', 'Sonnet')
    local.turn('claude', ...claude.says('Six, said the old app.'))
    await sent(s, local, c.local, 'When do boats leave?')
    s.provider.chat(say('Old online answer.'))
    await s.asked(c.online, 'An online question')
    await s.box(c.online).fill('A half written follow-up')
    s.provider.linkup('GET /research/old-job', { ...json({ status: 'pending' }), before: 'old-job' })
    await startResearch(s, c.research, 'old-job')
    await s.provider.reached('old-job')
    await until(() => s.saved().card[c.research].payload.meta?.researchJob?.id === 'old-job', 'the paid job to be saved')
    await world.close()
    s.provider.release('old-job')
    record('saved-by-the-old-version', s.saved())
    s.sent()
    world.useApp('tested')
    await s.open()
    await world.settle()
    record('opened', { local: await s.text(c.local), online: await s.seen(c.online), header: lines(await s.page.locator('header').innerText()), storage: await s.storage() })
    const from = local.runs().length
    local.turn('claude', ...claude.says('Still six.'))
    await sent(s, local, c.local, 'Same time?')
    record('local-goes-on', { seen: await s.seen(c.local), runs: local.runs(from), folders: await local.sessionFolders() })
    s.provider.chat(say('New online answer.'))
    await s.asked(c.online, 'Go on')
    record('online-goes-on', await s.seen(c.online))
    s.provider.linkup('GET /research/old-job', report)
    await s.show(c.research)
    await s.card(c.research).getByRole('button', { name: 'Resume' }).click()
    await until(() => !s.saved().card[c.research].payload.meta?.researchJob, 'the finished job to be saved', 60_000)
    await world.settle()
    record('research-goes-on', await s.seen(c.research))
    record('folder-there', existsSync(world.at('files', 'work')))
    await s.finish()
    record('saved', s.saved())
  },
}]
