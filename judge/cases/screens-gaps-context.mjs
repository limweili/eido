import { begin, boardFile, both, button, card, changeSaved, finish, mod, note, picture, reopen, savedRows, toolsFor, wire } from '../lib/screens.mjs'
import { dragRow } from '../lib/board.mjs'
import { AT, lines, scrollAll, seedKeys, view } from '../lib/screens-gaps.mjs'

const area = 'screens'
const many = (word, count) => Array.from({ length: count }, (_, index) => `${word} ${index + 1} has its own words here.`).join('\n')
const ask = (id, title, x, y, more = {}) => ({ id, kind: 'askAi', title, blocks: [{ id: `b-${id}`, text: '' }], position: { x, y }, size: { width: 480, height: 460 }, ...more })
const group = (id, title, x, y, more = {}) => ({ id, kind: 'group', title, blocks: [], compressionPrompt: '', position: { x, y }, size: { width: 340, height: 260 }, ...more })

export default [{
  id: 'screens-context-kinds', area, seedRoot: seedKeys('openrouter'),
  async run(world, record) {
    const chain = Array.from({ length: 10 }, (_, index) => `link-${index + 1}`)
    const file = boardFile('context', 'Context kinds', {
      aiSettings: { model: 'openai/gpt-5', models: ['openai/gpt-5'], reasoningEffort: 'medium', systemPrompt: '**Always** answer in English.\n\n- be brief', compactionMode: 'when-needed' },
      cards: [
        ask('many', 'Many kinds', 0, 0), ask('chat', 'Chatted', 700, 0, { model: 'openai/gpt-5', meta: { askV3: { standaloneParticipants: [], activeVersionId: 'c1', versions: [{ id: 'c1', number: 1, createdAt: AT, messages: [
          { id: 'm1', role: 'user', text: 'First **question**', createdAt: AT }, { id: 'm2', role: 'assistant', text: 'First answer', createdAt: AT, model: 'openai/gpt-5' }, { id: 'm3', role: 'user', text: 'Second question', createdAt: AT }, { id: 'm4', role: 'assistant', text: '', createdAt: AT, model: 'openai/gpt-5', error: 'The provider said no.' },
        ] }] } } }),
        ask('room', 'Room', 1400, 0, { meta: { askV3: { standaloneParticipants: [{ id: 'extra', model: 'google/gemini-3.7-flash' }], activeVersionId: 'r1', versions: [{ id: 'r1', number: 1, createdAt: AT, messages: [{ id: 'rm1', role: 'user', text: 'Everyone?', createdAt: AT }, { id: 'rm2', role: 'assistant', text: 'Extra speaks.', createdAt: AT, model: 'google/gemini-3.7-flash', participantId: 'extra' }] }] } } }),
        ask('alone', 'Alone', 2100, 0),
        ...chain.map((id, index) => note(id, -400 - index * 320, 0, index === 4 ? '' : `Link ${index + 1}`, { title: index % 3 ? `Link ${index + 1}` : undefined })),
        note('strong-a', -400, 300, many('Strong a', 3), { title: 'Strong a' }), note('strong-b', -400, 520, 'Strong b', { title: 'Strong b' }), note('strong-c', -400, 740, 'Strong c', { title: 'Strong c' }),
        note('light', -720, 300, 'Light one'), note('pictured', -720, 520, 'With files', { title: 'Pictured', assets: [picture('as-red', 'red.png', [220, 60, 50]), { id: 'as-text', kind: 'file', name: 'words.txt', mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,V29yZHM=', size: 5, createdAt: AT }] }),
        note('empty', -720, 740, '', { title: 'Nothing here' }), note('against', -1040, 300, 'Avoid this', { title: 'Against' }), note('hurt', -1040, 520, 'Hurt words', { title: 'Hurt' }), note('hurt-partly', -1040, 740, 'Kept words', { title: 'Partly', assets: [picture('as-lost', 'lost.png', [10, 200, 90])] }),
        group('full', 'Full pack', -400, 1000), note('full-a', -380, 1060, 'In the pack', { title: 'Pack a', groupId: 'full', size: { width: 280, height: 90 }, assets: [picture('as-blue', 'blue.png', [40, 90, 210])] }), note('full-b', -380, 1160, 'Second in pack', { groupId: 'full', size: { width: 280, height: 80 } }),
        group('compact', 'Compact pack', -800, 1000), note('compact-a', -780, 1060, 'Compacted words', { groupId: 'compact', size: { width: 280, height: 90 } }), group('hollow', '', -1200, 1000), group('avoid-pack', 'Avoid pack', -1600, 1000), note('avoid-a', -1580, 1060, 'Inside avoided', { groupId: 'avoid-pack', size: { width: 280, height: 90 } }),
        note('feeds-group', -400, 1320, 'Feeds the pack', { title: 'Feeder' }), mod('slider', 0, 600), mod('switch', 340, 600), mod('dial', 1400, 600),
        note('seat', 1000, 700, 'Speak as the **lead**.', { title: 'Lead' }), note('seat-two', 1000, 920, 'No title seat'), note('private-a', 680, 700, 'Private words', { title: 'Private a' }), note('private-b', 360, 900, 'Deeper private words'), note('shared-strong', 1000, 1140, 'Shared strongly', { title: 'Shared strong' }), note('shared-light', 1000, 1360, 'Shared lightly', { title: 'Shared light' }), note('shared-avoid', 1000, 1580, 'Never say this'),
      ],
      connections: [
        wire('c-1', chain[0], 'many'), ...chain.slice(1).map((id, index) => wire(`c-${index + 2}`, id, chain[index])),
        wire('w-a', 'strong-a', 'many', { meta: { contextOrder: 2 } }), wire('w-b', 'strong-b', 'many', { meta: { contextOrder: 1 } }), wire('w-c', 'strong-c', 'many', { meta: { contextOrder: 3 } }),
        wire('w-light', 'light', 'many', { strength: 'weak' }), wire('w-pictured', 'pictured', 'many', { strength: 'weak', reason: 'It shows the page' }), wire('w-empty', 'empty', 'many'), wire('w-against', 'against', 'many', { polarity: 'pushesAgainst', reason: 'It was wrong before' }),
        wire('w-hurt', 'hurt', 'many'), wire('w-partly', 'hurt-partly', 'many'), wire('w-full', 'full', 'many', { meta: { groupMode: 'full' } }), wire('w-compact', 'compact', 'many', { meta: { groupMode: 'compress' } }), wire('w-hollow', 'hollow', 'many', { meta: { groupMode: 'compress' } }), wire('w-avoid-pack', 'avoid-pack', 'many', { polarity: 'pushesAgainst', strength: 'weak', meta: { groupMode: 'full' } }),
        wire('w-feeder', 'feeds-group', 'full'), wire('w-slider', 'mod-slider', 'many', { role: 'modifies' }), wire('w-switch', 'mod-switch', 'many', { role: 'modifies' }),
        wire('w-seat', 'seat', 'room', { meta: { aiParticipant: { model: 'openai/gpt-5' } } }), wire('w-seat-two', 'seat-two', 'room', { meta: { aiParticipant: { provider: 'openrouter', model: 'judge/unknown-model' } } }), wire('w-private', 'private-a', 'seat'), wire('w-private-b', 'private-b', 'private-a'), wire('w-loop', 'private-a', 'private-b'), wire('w-dial', 'mod-dial', 'seat', { role: 'modifies' }),
        wire('w-shared', 'shared-strong', 'room'), wire('w-shared-light', 'shared-light', 'room', { strength: 'weak' }), wire('w-shared-avoid', 'shared-avoid', 'room', { polarity: 'pushesAgainst' }), wire('w-chat', 'strong-a', 'chat'),
      ],
    })
    await begin(world, record, { board: file, dark: true })
    await world.advance()
    const saved = Object.fromEntries(savedRows(world, 'card').map(({ id, saved: { title } }) => [title, id]))
    await world.close()
    changeSaved(world, ({ kind, id, saved: row }) => (kind === 'card' && id === saved.Hurt ? { ...row, title: 5 } : undefined))
    const page = await reopen(world)
    const { snap, step, press } = toolsFor(world, record)
    const dialog = page.getByRole('dialog', { name: 'Context' })
    const openContext = async (name, x) => {
      await view(page, x + 240, 230)
      const it = card(page, new RegExp(`^Ask AI: ${name}`))
      await button(it, 'Context').click()
      await dialog.waitFor()
      await world.settle()
      return it
    }
    const show = async (name, options) => {
      await scrollAll(dialog)
      await snap(name, options)
      await scrollAll(dialog, 1e6)
      await snap(`${name}-end`)
      record(`${name}-words`, await lines(dialog))
    }
    const openRows = async () => {
      const rows = dialog.locator('.context-item__disclosure[aria-expanded=false]')
      for (let left = await rows.count(); left > 0; left--) await rows.first().click()
      await world.settle()
    }
    const close = async () => { await press('Escape'); await dialog.waitFor({ state: 'hidden' }) }
    const it = card(page, /^Ask AI: Many kinds/)
    await view(page, 240, 230)
    await it.getByRole('textbox', { name: 'Ask AI' }).fill(many('Long task line', 9))
    await openContext('Many kinds', 0)
    await show('many', both)
    await button(dialog, 'Show more').click()
    await scrollAll(dialog)
    await snap('task-open')
    await button(dialog, 'Show less').click()
    await openRows()
    await show('many-open')
    await dialog.getByRole('radio', { name: 'Prompt' }).click()
    await show('many-prompt')
    await button(dialog, 'Copy').first().click()
    record('many-copied', await world.clipboard())
    await dialog.getByRole('radio', { name: 'Overview' }).click()
    await close()
    await openContext('Many kinds', 0)
    const strong = dialog.getByRole('list', { name: 'Strong', exact: true })
    const order = async () => (await strong.locator(':scope > li').evaluateAll((all) => all.map((one) => one.innerText.split('\n').slice(0, 2).join(' '))))
    record('order', await order())
    const grips = strong.getByRole('button', { name: 'Drag to rearrange' })
    const rowsShown = () => strong.locator(':scope > li').nth(2).evaluate((row) => row.scrollIntoView({ block: 'center' }))
    await rowsShown()
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await dragRow(page, grips.nth(1), strong.locator(':scope > li').nth(3), { drop: false })
    record('order-held', await order())
    await page.mouse.up()
    await world.settle()
    record('order-dragged', await order())
    await rowsShown()
    await dragRow(page, grips.nth(1), strong.locator(':scope > li').nth(3), { key: 'Escape' })
    record('order-cancelled', [await order(), await dialog.count()])
    await dialog.getByRole('list', { name: 'Avoid' }).evaluate((list) => list.scrollIntoView({ block: 'end' }))
    await dragRow(page, grips.last(), dialog.getByRole('list', { name: 'Avoid' }).locator(':scope > li').first())
    record('order-other-list', await order())
    await grips.nth(0).focus()
    await press('ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowLeft')
    record('order-keys', await order())
    const strength = dialog.locator('.context-item__strength').first()
    await strength.click()
    await world.settle()
    record('strength-order', [await order(), await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))])
    await show('strength')
    const remove = dialog.getByRole('button', { name: /^Remove connection/ })
    record('removable', await remove.count())
    await remove.last().click()
    await world.settle()
    record('removed', [await order(), await page.evaluate(() => document.activeElement?.textContent)])
    await show('removed-row')
    await dialog.getByRole('button', { name: /^Go to card: Link 2/ }).click()
    await dialog.waitFor({ state: 'hidden' })
    await world.settle()
    const went = card(page, /Link 2, Selected/)
    await went.waitFor()
    record('went-to-card', (await lines(went)).filter((line) => !line.includes('Resize card from')))
    await press('Escape')
    await went.waitFor({ state: 'hidden' })
    await snap('went-to-link', { scope: card(page, /Link 2/) })
    await openContext('Chatted', 700)
    await openRows()
    await show('chat', both)
    await dialog.getByRole('radio', { name: 'Prompt' }).click()
    await show('chat-prompt')
    await close()
    await openContext('Room', 1400)
    await show('room', both)
    await openRows()
    await show('room-open')
    await dialog.getByRole('radio', { name: 'Prompt' }).click()
    await show('room-prompt')
    const speakers = dialog.locator('.room-speaker-tabs').getByRole('radio')
    for (let index = 0; index < await speakers.count(); index++) { await speakers.nth(index).click(); record(`room-prompt-${index}`, await lines(dialog)) }
    await close()
    const room = card(page, /^Ask AI: Room/)
    await room.getByRole('textbox', { name: 'Ask AI' }).fill('@lead what now?')
    await openContext('Room', 1400)
    await openRows()
    await show('room-mention')
    await dialog.getByRole('radio', { name: 'Prompt' }).click()
    for (let index = 0; index < await speakers.count(); index++) { await speakers.nth(index).click(); record(`room-mention-prompt-${index}`, await lines(dialog)) }
    await close()
    await room.getByRole('textbox', { name: 'Ask AI' }).fill('')
    const alone = await openContext('Alone', 2100)
    await show('alone')
    await dialog.getByRole('radio', { name: 'Prompt' }).click()
    await show('alone-prompt')
    await close()
    await button(alone, 'Context').focus()
    await finish(world, record)
  },
}]
