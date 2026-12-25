import { fail, hold, png, say, scene, seedKeys } from '../lib/ai-runs.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const MODS = ['mixer', 'filter', 'slider', 'dial', 'count', 'switch', 'pad', 'select', 'order', 'radar', 'matrix']
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'

export default [{
  id: 'ai-chain', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({
      note: { at: [0, 0], body: 'Fact: water boils at 100 C.' },
      one: { at: [320, 0], kind: 'askAi', body: 'Step one question' }, two: { at: [640, 0], kind: 'askAi', body: 'Step two question' },
      three: { at: [960, 0], kind: 'askAi', body: 'Step three question' }, four: { at: [1280, 0], kind: 'askAi', body: 'Step four question' },
    })
    const wires = await s.wire([c.note, c.one], [c.one, c.two], [c.two, c.three], [c.three, c.four])
    const plan = () => s.page.getByRole('dialog', { name: 'What will run' })
    const planned = async () => { await plan().waitFor(); return (await plan().innerText()).split('\n').filter(Boolean) }
    const peek = async () => {
      await s.show(c.four)
      await s.card(c.four).getByRole('button', { name: 'Chain' }).click()
      const seen = await planned()
      await plan().getByRole('button', { name: 'Close' }).click()
      await plan().waitFor({ state: 'detached' })
      return seen
    }
    const steps = (...names) => names.forEach((name) => s.provider.chat(say(`${name} answer.`)))
    const texts = async () => Object.fromEntries(await Promise.all(['one', 'two', 'three', 'four'].map(async (name) => [name, await s.text(c[name])])))
    await s.ask(c.four, '')
    record('asks-before-running', { plan: await planned(), sent: s.sent() })
    steps('One', 'Two', 'Three', 'Four')
    await plan().getByRole('button', { name: 'Run 4' }).click()
    await s.provider.count(4)
    await s.idle(c.four)
    record('whole-chain', { sent: s.sent(), texts: await texts() })
    record('fresh', await peek())
    steps('Rerun four')
    await s.rerun(c.four)
    record('rerun-only-the-last', { sent: s.sent(), texts: await texts() })
    const changes = {
      position: [['cards.arrange', { frames: [{ card: { cardId: c.note }, position: { x: 0, y: 60 } }] }]],
      strength: [['connection.update-meaning', { connectionId: wires[1], strength: 'weak' }]],
      model: [['ask.set-model', { card: { cardId: c.two }, model: 'anthropic/claude-sonnet-5' }]],
      note: [['card.update-content', { cardId: c.note, body: 'Fact: water boils at 95 C up here.' }]],
    }
    for (const [name, commands] of Object.entries(changes)) {
      await s.edit(commands)
      await world.settle()
      record(`after-${name}`, await peek())
    }
    s.provider.chat(say('One again.'), fail(500, 'boom'))
    await s.show(c.four)
    await s.card(c.four).getByRole('button', { name: 'Rerun' }).click()
    await planned()
    await plan().getByRole('button', { name: /^Run \d/ }).click()
    await s.provider.count(2)
    await s.idle(c.four)
    record('step-two-fails', { sent: s.sent(), texts: await texts() })
    s.provider.chat(say('Two in ', hold('two'), 'full'))
    await s.show(c.four)
    await s.card(c.four).getByRole('button', { name: 'Rerun' }).click()
    await s.card(c.two).getByText('Two in').waitFor()
    await s.card(c.four).getByRole('button', { name: 'Stop', exact: true }).click()
    await s.idle(c.four)
    await s.provider.releaseAbandoned('two')
    record('stopped-in-step-two', { sent: s.sent(), texts: await texts() })
    const settings = await s.openSettings('Board')
    for (let turn = 0; turn < 3; turn++) await settings.getByRole('button', { name: 'More cards before confirming' }).click()
    record('confirm-words', await settings.getByRole('group', { name: 'Confirm before running' }).locator('..').innerText())
    await s.closeSettings()
    steps('Two', 'Three', 'Four')
    await s.show(c.four)
    await s.card(c.four).getByRole('button', { name: 'Rerun' }).click()
    await s.provider.count(3)
    await s.idle(c.four)
    record('no-question-at-five', { sent: s.sent(), texts: await texts() })
    await s.show(c.four)
    await s.card(c.four).getByRole('button', { name: 'Chain' }).click()
    steps('One', 'Two', 'Three', 'Four')
    await plan().getByRole('button', { name: 'Run all 4' }).click()
    await s.provider.count(4)
    await s.idle(c.four)
    record('run-all', { sent: s.sent(), texts: await texts() })
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-group', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({
      group: { at: [0, 0], kind: 'group', groupTitle: 'Harbour plans' },
      note: { at: [40, 80], body: 'The harbour opens at dawn.' }, other: { at: [40, 320], body: 'Fog closes it.' },
      title: { at: [40, 560], kind: 'title', body: 'Timetable' }, inner: { at: [340, 80], kind: 'askAi', body: 'Inner question' },
      ask: { at: [900, 100], kind: 'askAi' },
    })
    await s.edit([['group.membership.set', { card: { cardId: c.inner }, group: { cardId: c.group } }]])
    const wires = await s.wire([c.note, c.other, { strength: 'weak', reason: 'weather' }], [c.note, c.inner], [c.group, c.ask, { groupMode: 'full' }])
    s.provider.chat(say('Inner answer.'))
    await s.asked(c.inner, '')
    s.sent()
    s.provider.chat(say('From the full Group.'))
    await s.asked(c.ask, 'What does the Group say?')
    record('full', await s.seen(c.ask))
    await s.edit([['connection.update-meaning', { connectionId: wires[2], groupMode: 'compress' }]])
    await world.settle()
    s.provider.chat(fail(500, 'boom'))
    await s.rerun(c.ask)
    record('summary-fails', await s.seen(c.ask))
    s.provider.chat(say('Summary: opens at dawn, fog closes.'), say('From the summary.'))
    await s.rerun(c.ask)
    await s.provider.count(2)
    await s.idle(c.ask)
    record('compacted', await s.seen(c.ask))
    s.provider.chat(say('Same summary used.'))
    await s.rerun(c.ask)
    record('summary-reused', await s.seen(c.ask))
    await s.edit([['card.update-content', { cardId: c.note, body: 'The harbour opens at noon.' }]])
    await world.settle()
    s.provider.chat(say('Summary two: noon fog.'), say('From summary two.'))
    await s.rerun(c.ask)
    await world.settle()
    await s.idle(c.ask)
    record('summary-after-an-edit', await s.seen(c.ask))
    await s.show(c.group)
    await s.card(c.group).getByRole('button', { name: 'Details' }).click()
    const dialog = s.page.getByRole('dialog')
    await dialog.waitFor()
    record('details', (await dialog.innerText()).split('\n').filter(Boolean))
    await dialog.getByRole('button', { name: 'View compaction prompt' }).click()
    record('prompt', (await dialog.innerText()).split('\n').filter(Boolean))
    s.provider.chat(say('Stopped ', hold('group'), 'summary'))
    await dialog.getByRole('button', { name: 'Compact', exact: true }).click()
    await dialog.getByText('Stopped').waitFor()
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await dialog.getByRole('button', { name: 'Compact', exact: true }).waitFor()
    await s.provider.releaseAbandoned('group')
    record('canceled', { sent: s.sent(), text: (await dialog.innerText()).split('\n').filter(Boolean) })
    s.provider.chat({ stream: [] })
    await dialog.getByRole('button', { name: 'Compact', exact: true }).click()
    await s.provider.count(1)
    await dialog.getByRole('button', { name: 'Compact', exact: true }).waitFor()
    record('empty-summary', { sent: s.sent(), text: (await dialog.innerText()).split('\n').filter(Boolean) })
    await dialog.getByRole('button', { name: 'Keep this', exact: true }).first().click()
    await s.dismiss()
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-context-budget', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    await s.page.evaluate((now) => localStorage.setItem('eido-v3-model-windows', JSON.stringify({ fetchedAt: now, attemptedAt: now, windows: { 'openai/gpt-5.6-luna': 16384 }, corrections: {} })), Date.UTC(2026, 0, 5, 9))
    const long = (name) => Array.from({ length: 420 }, (_, index) => `${name} sentence ${index} says that part ${index * 7} moves.`).join(' ')
    const c = await s.cards({
      strong: { at: [0, 0], body: long('Strong') }, weak: { at: [0, 260], body: long('Weak') }, third: { at: [0, 520], body: long('Third') },
      ask: { at: [520, 200], kind: 'askAi' },
    })
    await s.wire([c.strong, c.ask], [c.weak, c.ask, { strength: 'weak' }], [c.third, c.ask, { strength: 'weak' }])
    const shorten = (body) => /Shorten|roughly a third/i.test(JSON.stringify(body))
    const mode = async (name) => {
      const settings = await s.openSettings('Board')
      await settings.getByRole('radio', { name: new RegExp(`^${name}`) }).click({ force: true })
      await s.closeSettings()
    }
    s.provider.chatFor(shorten, say('SHORT TEXT'), true)
    s.provider.chatAlways(say('Final answer.'))
    const run = async (name, act) => {
      await act()
      await s.idle(c.ask)
      record(name, await s.seen(c.ask))
    }
    await mode('Off')
    await run('off', () => s.asked(c.ask, 'Sum it up'))
    await mode('Auto')
    await run('auto', () => s.rerun(c.ask))
    await run('auto-again', () => s.rerun(c.ask))
    await s.edit([['card.update-content', { cardId: c.weak, body: `${long('Weak')} One more sentence.` }]])
    await world.settle()
    await run('auto-after-an-edit', () => s.rerun(c.ask))
    await mode('Early')
    await run('early', () => s.rerun(c.ask))
    s.provider.clear()
    await s.edit([['card.update-content', { cardId: c.third, body: `${long('Third')} Changed end.` }], ['card.update-content', { cardId: c.weak, body: `${long('Weak')} Changed end.` }]])
    await world.settle()
    s.provider.chatAlways(fail(500, 'boom'))
    await run('summary-fails', () => s.rerun(c.ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-guidance-model-effort', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { used, fresh } = await s.cards({ used: { at: [0, 0], kind: 'askAi' }, fresh: { at: [420, 0], kind: 'askAi' } })
    s.provider.chatAlways(say('Fine.'))
    const settings = await s.openSettings('Board')
    await settings.getByRole('textbox', { name: 'Guidance for AI' }).fill('  Speak like a pirate.\nBe brief.  ')
    await s.closeSettings()
    await s.asked(used, 'With guidance')
    record('guidance', await s.seen(used))
    for (const effort of ['Off', 'Min', 'Low', 'Medium', 'High', 'Max']) {
      const dialog = await s.openSettings('Ask AI')
      const models = dialog.getByRole('group').filter({ hasText: 'Models & reasoning' }).last()
      const picker = dialog.getByRole('radiogroup', { name: 'Reasoning' })
      if (!await picker.isVisible()) await models.getByText('Models & reasoning', { exact: true }).click()
      await picker.waitFor()
      if (effort === 'Off') record('efforts', await picker.innerText())
      await picker.getByRole('radio', { name: effort, exact: true }).click({ force: true })
      await s.closeSettings()
      await s.asked(used, `Effort ${effort}`)
      record(`effort-${effort}`, await s.seen(used))
    }
    await s.edit([['ask.set-model', { card: { cardId: used }, model: 'anthropic/claude-sonnet-5' }]])
    await world.settle()
    await s.asked(used, 'Own model')
    record('own-model', await s.seen(used))
    await s.asked(fresh, 'New Card')
    record('default-model', await s.seen(fresh))
    const board = await s.openSettings('Board')
    await board.getByRole('textbox', { name: 'Guidance for AI' }).fill('')
    await s.closeSettings()
    await s.asked(fresh, 'Without guidance')
    record('no-guidance', await s.seen(fresh))
    record('storage', await s.storage())
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-attachments', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { note, ask } = await s.cards({ note: { at: [0, 0], body: 'A Note with a picture.' }, ask: { at: [420, 0], kind: 'askAi' } })
    await s.wire([note, ask])
    await s.pasteFile(note, 'harbour.png', 'image/png', png(200, 30, 30))
    record('note', await s.text(note))
    s.provider.chatAlways(say('Seen.'))
    const files = [{ name: 'dot.png', mimeType: 'image/png', buffer: png(20, 90, 200) }, { name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from(PDF) }]
    await s.show(ask)
    await s.card(ask).locator('input[type=file]').setInputFiles(files)
    await s.card(ask).getByText('plan.pdf').waitFor()
    record('draft', await s.text(ask))
    await s.asked(ask, 'What is in the files?')
    record('sent', await s.seen(ask))
    await s.asked(ask, 'And now without files?')
    record('follow-up', await s.seen(ask))
    await s.card(ask).locator('input[type=file]').setInputFiles([files[0]])
    await s.card(ask).getByText('dot.png').last().waitFor()
    await s.asked(ask, '')
    record('file-only', await s.seen(ask))
    await s.rerun(ask)
    record('rerun', await s.seen(ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-mods', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { note, ask } = await s.cards({ note: { at: [0, 0], body: 'Write about tides.' }, ask: { at: [420, 0], kind: 'askAi' } })
    const stamped = (await s.edit(MODS.map((name, index) => ['mod-instance.stamp', { templateId: `builtin-mod-${name}`, expectedTemplateVersion: 1, position: { x: (index % 6) * 300, y: 420 + Math.floor(index / 6) * 320 } }]))).map((result) => result.cardId)
    const lens = (skeptical) => JSON.stringify({ version: 1, kind: 'switch', title: 'LENS', identity: 'mint', treatment: null, state: { items: [{ label: 'SKEPTICAL', on: skeptical, frame: 'Challenge every claim.' }, { label: 'PLAYFUL', on: !skeptical, frame: 'Make jokes.' }] } })
    const custom = (await s.apply('mod', 'create', '--x', '1000', '--y', '0', '--spec', lens(true))).commandResults[0].cardId
    await s.wire([note, ask], ...stamped.map((id) => [id, ask]), [custom, ask])
    s.provider.chatAlways(say('Modded.'))
    await s.asked(ask, 'Go')
    record('every-kind', await s.seen(ask))
    await s.apply('mod', 'configure', custom, '--spec', lens(false))
    await world.settle()
    await s.rerun(ask)
    record('changed', await s.seen(ask))
    await s.finish()
    record('saved', s.saved())
  },
}]
