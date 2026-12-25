import { readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { begin, boardFile, both, button, card, centreOn, changeSaved, drag, finish, focused, mixedBoard, mod, modKinds, nodeOf, note, pasteText, picture, placeOf, poke, run, savedRows, toolsFor, until, wire, writeIn, zoomTo, reopen, fit } from '../lib/screens.mjs'

const area = 'screens'
const head = { position: { x: 130, y: 14 } }
const body = (scope) => scope.getByRole('textbox', { name: 'Note body' })
const view = async (page, x, y, zoom = 1) => { await zoomTo(page, zoom); await centreOn(page, x, y) }

export default [{
  id: 'screens-unreadable', area,
  async run(world, record) {
    const file = boardFile('broken', 'Broken board', {
      cards: [
        note('good', 0, 0, 'Still fine', { title: 'Good' }), note('later', 340, 0, 'Words from a later version', { title: 'Later' }), note('hurt', 680, 0, 'Words that were hurt', { title: 'Hurt' }),
        { id: 'pile', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: '', position: { x: 0, y: 260 }, size: { width: 460, height: 280 } }, note('in', 40, 330, 'Inside', { title: 'Inside', groupId: 'pile' }),
        { id: 'answer', kind: 'result', title: 'Answer', blocks: [], position: { x: 560, y: 260 }, size: { width: 360, height: 280 } },
      ],
      connections: [wire('w-good', 'good', 'later'), wire('w-hurt', 'later', 'hurt')],
      outputs: [{ id: 'out', resultCardId: 'answer', chosenVersionId: 'v1', versions: [{ id: 'v1', number: 1, text: 'An answer', createdAt: '2026-01-04T08:00:00.000Z', fromRunId: 'run-1' }] }],
      runs: [run('run-1', 'v1', { askAiCardId: 'good', usedCardIds: ['good'], usedConnectionIds: [] })],
      highlightTags: [{ id: 'tag', name: 'Important', color: 'yellow', createdAt: '2026-01-04T08:00:00.000Z' }],
      highlights: [{ id: 'hl', cardId: 'good', tagId: 'tag', text: 'fine', occurrence: 0, createdAt: '2026-01-04T08:00:00.000Z' }],
    })
    await begin(world, record, { board: file, dark: true })
    await world.advance()
    const rows = savedRows(world, 'card', 'connection', 'highlight', 'output')
    const cards = Object.fromEntries(rows.filter(({ kind }) => kind === 'card').map(({ id, saved }) => [saved.title, id]))
    await world.close()
    changeSaved(world, ({ kind, id, saved }) => {
      if (kind === 'card' && id === cards.Later) return { ...saved, kind: 'hologram' }
      if (kind === 'card' && id === cards.Hurt) return `${JSON.stringify(saved).slice(0, -9)}`
      if (kind === 'card' && id === cards.Pile) return { ...saved, title: 5, blocks: 'none' }
      if (kind === 'connection' && saved.to?.cardId === cards.Hurt) return { ...saved, polarity: 'sideways' }
      if (kind === 'highlight') return { ...saved, occurrence: 'many' }
      if (kind === 'output') return { ...saved, chosenVersionId: 7 }
      return undefined
    })
    let page = await reopen(world)
    let { snap, step, press } = toolsFor(world, record)
    const all = (name) => { record(`${name}-saved`, savedRows(world, 'idea', 'card', 'block', 'connection', 'highlight', 'highlight-tag', 'output', 'output-version', 'board-settings')) }
    await snap('opened', both)
    all('opened')
    const words = "Some of this Board can't be shown"
    const mark = () => page.getByRole('button', { name: words })
    const panel = () => page.getByRole('dialog', { name: words })
    record('mark', await mark().count())
    await step('mark-open', () => mark().click(), both)
    await step('keep', () => button(panel(), 'Remove from Board').click().then(() => button(page.getByRole('dialog', { name: 'Remove what Eido couldn\'t read?' }), 'Cancel').click()))
    await writeIn(page, body(card(page, /^Note: Good/)), ' and edited')
    await press('Escape')
    await world.advance()
    all('edited')
    await world.close()
    page = await reopen(world)
    ;({ snap, step, press } = toolsFor(world, record))
    await snap('opened-again')
    record('exported', (() => { const row = savedRows(world, 'card').filter(({ saved }) => JSON.stringify(saved).includes('hologram')); return row })())
    const convert = page.getByRole('button', { name: 'Convert to note' })
    const remove = page.getByRole('button', { name: 'Remove card' })
    record('stand-ins', [await convert.count(), await remove.count()])
    await step('converted', () => poke(button(page.getByRole('group', { name: /Later/ }), 'Convert to note')).then(() => page.getByRole('group', { name: 'Note: Later, Selected' }).waitFor()).then(() => fit(page)))
    await world.advance()
    all('converted')
    await step('undo-convert', () => press('Control+z'))
    const groupCard = nodeOf(page, cards.Pile)
    await step('ask-remove-group', () => poke(button(groupCard, 'Remove card')), both)
    await step('removed-group', () => button(page.getByRole('dialog'), 'Delete group').click())
    await step('removed-card', () => poke(remove.first()))
    await step('removed-rest', () => mark().click().then(() => button(panel(), 'Remove from Board').click()).then(() => button(page.getByRole('dialog', { name: 'Remove what Eido couldn\'t read?' }), 'Remove from Board').click()))
    await world.advance()
    all('removed')
    await finish(world, record)
  },
}, {
  id: 'screens-note-editor', area,
  async run(world, record) {
    const { page, snap, step, press, hit } = await begin(world, record, { dark: true, board: boardFile('write', 'Writing', { cards: [note('text', 0, 0, '', { title: 'Draft', size: { width: 460, height: 560 } }), note('side', 520, 0, 'Beside', { title: 'Side' })] }) })
    const card1 = card(page, /^Note: Draft/).first()
    const field = body(card1)
    const text = async (name) => { await world.advance(); record(`${name}-text`, savedRows(world, 'block').map(({ saved }) => saved.text)) }
    await snap('empty')
    await writeIn(page, field, '# Launch')
    await press('Enter')
    await page.keyboard.type('Some **bold** and *soft* and `code` words')
    await press('Enter', 'Enter')
    await page.keyboard.type('- first')
    await press('Enter')
    await page.keyboard.type('second')
    await press('Tab')
    await press('Enter')
    await page.keyboard.type('third')
    await press('Enter', 'Enter', 'Enter')
    await page.keyboard.type('1. one')
    await press('Enter')
    await page.keyboard.type('two')
    await press('Enter', 'Enter')
    await page.keyboard.type('> quoted')
    await press('Enter', 'Enter')
    await page.keyboard.type('```js ')
    await page.keyboard.type('const ready = true')
    await snap('typed', { dark: true, hover: true })
    await text('typed')
    await press('Escape')
    await snap('typed-read', both)
    await step('reopened', async () => { await field.click(); await page.waitForFunction(() => document.activeElement?.isContentEditable) })
    await press('Control+a', 'Delete')
    await page.keyboard.insertText('日本語のメモ 한국어 🙂')
    await press('Enter')
    await page.keyboard.type('- [ ] a task')
    await press('Enter', 'Enter')
    await page.keyboard.type('  spaced  ')
    await text('other-letters')
    await snap('other-letters')
    await press('Control+a', 'Delete')
    await text('emptied')
    await page.keyboard.type('See ')
    await pasteText(world, '[the page](https://example.com/a)')
    await page.keyboard.type(' now')
    await text('link')
    const dialog = page.getByRole('dialog', { name: 'Link' })
    await step('link-dialog', () => field.getByRole('link', { name: 'the page' }).click().then(() => dialog.waitFor()), both)
    await step('link-edit', () => button(dialog, 'Edit link').click())
    record('link-edit-focus', await focused(page))
    await dialog.getByRole('textbox', { name: 'Title' }).fill('our page')
    await dialog.getByRole('textbox', { name: 'URL' }).fill('https://example.com/b')
    await text('link-changed')
    await step('link-refused', () => dialog.getByRole('textbox', { name: 'URL' }).fill('javascript:alert(1)'), both)
    await text('link-refused')
    await press('Escape')
    record('link-closed', [await dialog.count(), await focused(page)])
    await field.getByRole('link', { name: 'our page' }).click()
    await dialog.waitFor()
    await step('link-removed', () => button(dialog, 'Remove link').click())
    await text('link-removed')
    await press('Escape')
    await hit('Undo')
    await snap('undone')
    await step('title', async () => { await card1.click({ position: { x: 300, y: 14 } }); await card1.getByRole('button', { name: 'Note title' }).click(); await card1.getByRole('textbox', { name: 'Note title' }).fill('A new title'); await press('Enter') })
    await text('title')
    await finish(world, record)
  },
}, {
  id: 'screens-card-shell', area,
  async run(world, record) {
    const { page, snap, step, press } = await begin(world, record, { board: mixedBoard(), dark: true })
    const kinds = [['note', /^Note: Risk/, 520, 74], ['ask', /^Ask AI/, 1000, 280], ['result', /^Result: Summary/, 1510, 230], ['conversation', /^Conversation/, 1960, 170], ['group', /^Group/, -420, 160], ['title', /^Title/, 210, -105], ['mod', /^Mod: DIAL/, 1120, 980]]
    for (const [kind, name, x, y] of kinds) {
      await view(page, x, y, 1)
      const it = card(page, name).first()
      if (kind === 'title') { const place = await placeOf(page, x - 205, y - 50); await page.mouse.click(place.x, place.y) } else await it.click(head)
      const colour = it.getByRole('button', { name: /^(Card|Mod) colour$/ })
      if (await colour.count()) {
        await step(`${kind}-colours`, () => colour.click(), { dark: kind === 'note', replace: true })
        for (const [fill, tint] of { note: [['Body fill', 'Mint'], ['Pattern fill', 'Orchid'], ['No fill', 'Charcoal'], ['Soft fill', 'Coral']] }[kind] ?? [['Body fill', 'Amber']]) {
          await page.getByRole('radio', { name: new RegExp(`colour ${tint}$`, 'i') }).click()
          const filling = page.getByRole('radio', { name: fill })
          if (await filling.count()) await filling.click()
          await snap(`${kind}-${tint}`)
        }
        await press('Escape')
      }
      const corner = it.getByRole('button', { name: 'Resize card from bottom right' })
      record(`${kind}-corners`, await corner.count())
      if (!await corner.count()) continue
      await corner.focus()
      const says = () => corner.getAttribute('aria-description')
      const sizes = [await says()]
      for (const key of ['ArrowRight', 'ArrowDown', 'Shift+ArrowRight', 'ArrowLeft', 'ArrowUp']) { await press(key); sizes.push(await says()) }
      record(`${kind}-key-sizes`, sizes)
      for (const share of kind === 'group' ? [0.55] : [0.55, 0.05]) {
        const from = await corner.boundingBox()
        const whole = await it.boundingBox()
        const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 }
        await drag(page, start, { x: whole.x + whole.width * share, y: whole.y + whole.height * share })
        await snap(`${kind}-size-${share}`)
        record(`${kind}-size-${share}-says`, await says())
      }
      await press('Escape', 'Escape')
    }
    await finish(world, record)
  },
}, {
  id: 'screens-assets', area,
  async run(world, record) {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF')
    const at = '2026-01-04T08:00:00.000Z'
    const many = [[220, 60, 50], [40, 90, 210], [30, 150, 80], [200, 160, 30], [120, 60, 180]].map((colour, index) => picture(`many-${index}`, `photo-${index}.png`, colour, 240 + index * 20, 200))
    const file = boardFile('files', 'Files board', { cards: [
      note('one', 0, 0, 'One picture', { title: 'One', size: { width: 300, height: 340 }, assets: [picture('one-a', 'only.png', [90, 90, 90])] }),
      note('many', 340, 0, 'Many pictures', { title: 'Many', size: { width: 420, height: 520 }, assets: many }),
      note('paper', 0, 380, 'A paper', { title: 'Paper', size: { width: 300, height: 260 }, assets: [{ id: 'paper-a', kind: 'file', name: 'paper.pdf', mimeType: 'application/pdf', dataUrl: `data:application/pdf;base64,${pdf.toString('base64')}`, size: pdf.length, createdAt: at }] }),
      note('ready', 800, 0, 'https://example.com/ready', { title: 'Ready', size: { width: 320, height: 260 }, linkPreview: { url: 'https://example.com/ready', status: 'ready', title: 'Example page', description: 'Saved words.', siteName: 'Example' } }),
      note('gone', 800, 300, 'https://example.com/gone', { title: 'Gone', size: { width: 320, height: 260 }, linkPreview: { url: 'https://example.com/gone', status: 'fallback' } }),
    ] })
    let { page, snap, step, press } = await begin(world, record, { board: file, dark: true })
    const gallery = page.getByRole('dialog', { name: 'Images' })
    await snap('board', both)
    await step('gallery', () => poke(button(page, 'photo-1.png')), both)
    record('gallery-focus', await focused(page))
    await step('gallery-right', () => press('ArrowRight'))
    await step('gallery-left', () => press('ArrowLeft', 'ArrowLeft'))
    await step('gallery-button', () => button(gallery, 'Next').click())
    await step('gallery-remove', () => button(gallery, 'Remove').click())
    await step('gallery-remove-kept', () => button(gallery, 'Cancel').click())
    await button(gallery, 'Remove').click()
    await step('gallery-removed', () => button(gallery, 'Confirm remove').click())
    await press('Escape')
    record('gallery-closed', [await gallery.count(), await focused(page)])
    await step('single', () => poke(button(page, 'only.png')))
    await press('Escape')
    await step('asset-removed', () => poke(button(card(page, /^Note: Many/), 'Remove asset').first()))
    await step('asset-undo', () => press('Control+z'))
    const paper = card(page, /^Note: Paper/)
    record('paper-roles', (await paper.ariaSnapshot()).split('\n'))
    await step('refresh', () => poke(button(card(page, /^Note: Ready/), 'Refresh preview')).then(() => world.settle()))
    await step('retry', () => poke(button(card(page, /^Note: Gone/), 'Retry preview')).then(() => world.settle()))
    await step('preview-removed', () => poke(button(card(page, /^Note: Gone/), 'Remove preview')))
    const lost = savedRows(world, 'logical-asset').filter(({ saved }) => /only|photo-0/.test(saved.name)).map(({ saved }) => saved.sha256)
    await world.advance()
    await world.close()
    const files = path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite.blobs')
    const found = readdirSync(files, { recursive: true }).filter((name) => lost.some((digest) => path.basename(name).startsWith(digest)))
    record('bytes-removed', found.length)
    for (const name of found) rmSync(path.join(files, name))
    page = await reopen(world)
    ;({ snap, step, press } = toolsFor(world, record))
    await snap('bytes-missing', both)
    record('bytes-missing-rows', savedRows(world, 'logical-asset').map(({ saved }) => saved))
    await finish(world, record)
  },
}, {
  id: 'screens-mods', area,
  async run(world, record) {
    const { page, snap, step, press } = await begin(world, record, { dark: true, board: boardFile('mods', 'Mods board', { cards: modKinds.map((kind, index) => mod(kind, (index % 4) * 340, Math.floor(index / 4) * 340)) }) })
    const saved = async (name) => { await world.advance(); record(`${name}-saved`, savedRows(world, 'mod-instance', 'card').map(({ saved: row }) => row)) }
    const of = (kind) => card(page, new RegExp(`^Mod: ${kind.toUpperCase()}`)).first()
    const place = (kind) => [(modKinds.indexOf(kind) % 4) * 340 + 130, Math.floor(modKinds.indexOf(kind) / 4) * 340 + 110]
    await snap('all', both)
    const keys = { mixer: ['slider', 0], filter: ['slider', 0], slider: ['slider', 0], dial: ['slider', 1], count: ['button', /^Increase/], switch: ['switch', 1], pad: ['slider', 0], select: ['radio', 1], order: ['listitem', 0], radar: ['slider', 2], matrix: ['button', /DETAIL on CLOSE/] }
    for (const kind of modKinds) {
      await view(page, ...place(kind), 1)
      const it = of(kind)
      await it.click(head)
      const [role, which] = keys[kind]
      const control = typeof which === 'number' ? it.getByRole(role).nth(which) : it.getByRole(role, { name: which })
      await until(async () => role === 'listitem' || await control.isEnabled(), `${kind} to be ready`)
      if (role === 'slider') { await control.focus(); await press('ArrowRight', 'ArrowUp', 'PageUp') } else if (role === 'listitem') { await it.getByRole('textbox').first().click() } else await control.click()
      await snap(`${kind}-operated`)
      if (role === 'slider') {
        const box = await control.boundingBox()
        if (box.width > 10) { await page.mouse.click(box.x + box.width * 0.25, box.y + box.height / 2); await snap(`${kind}-pointer`) }
      }
      const add = it.getByRole('button', { name: /^Add an? / }).first()
      if (await add.count()) await step(`${kind}-grown`, () => add.click())
      await press('Escape')
      if (['mixer', 'filter', 'select', 'matrix'].includes(kind)) {
        if (!await it.getByRole('button', { name: 'Mod settings' }).isVisible()) await it.click(head)
        await step(`${kind}-settings`, () => button(it, 'Mod settings').click(), both)
        await press('Escape')
      }
      await press('Escape')
    }
    await saved('operated')
    await view(page, ...place('slider'), 1)
    const it = of('slider')
    await it.click(head)
    await step('context', () => button(it, 'Mod context').click(), both)
    await press('Escape')
    await button(it, 'Mod settings').click()
    const settings = page.getByRole('dialog').last()
    record('settings-roles', (await settings.ariaSnapshot()).split('\n'))
    const first = settings.getByRole('textbox').first()
    await first.fill('Tone')
    await press('Control+z')
    record('settings-undo-text', await first.inputValue())
    await first.fill('Tone')
    await press('Escape')
    await press('Escape')
    await saved('settings')
    await snap('settings-kept')
    await step('undo', () => press('Control+z'))
    await finish(world, record)
  },
}]
