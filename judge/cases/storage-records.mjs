import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  lane, DAY, blobsOf, boardAction, boardName, boardText, change, changes, cliJson, closeBoards, content, copies, copiesDialog, databaseOf, describeArchive, digestTree, head, ideaId, labels, look, missingFiles, moreAction, onBoard, openBoards, pick, records,
  restoreButtons, restoreCopy, status, saveBackup, saveTo, setPayload, sha256, startFrom, writeNote, goTo,
} from '../lib/storage.mjs'

const LATER = 4 * DAY
const first = (root, kind, wanted) => look(databaseOf(root), (database) => database.prepare('SELECT record_id AS id, payload_json AS payload FROM profile_records WHERE kind = ? ORDER BY record_id').all(kind)).map(({ id, payload }) => ({ id, value: JSON.parse(payload) })).find(({ value }) => wanted(value))
const raw = (world, kind, id) => look(databaseOf(world.root), (database) => database.prepare('SELECT payload_json AS payload FROM profile_records WHERE kind = ? AND record_id = ?').get(kind, id)?.payload)
const damagedText = async (page) => (await page.locator('body').innerText()).split('\n').filter((line) => /shown|convert|remove|damaged|missing/i.test(line))

export default lane([
  {
    id: 'storage-unreadable-cards', area: 'storage',
    seedRoot: startFrom('0.3.0', (root) => {
      const note = first(root, 'block', ({ text }) => text === 'First session note')
      setPayload(root, note.id, (block) => ({ ...block, text: { later: ['a shape', 7] } }))
      const other = first(root, 'card', ({ kind, assetIds }) => kind === 'note' && assetIds?.length)
      setPayload(root, other.id, (card) => ({ ...card, kind: 'hologram', beam: { width: 3 } }))
    }),
    async run(world, record) {
      world.advance(LATER)
      const before = content(world)
      const page = await world.open()
      await goTo(page, 'Main Idea')
      record('Main Idea', await boardText(world, page))
      record('message', await damagedText(page))
      await writeNote(world, page, 'Beside the damage')
      await goTo(page, 'Harbour')
      record('Harbour', await boardText(world, page))
      await goTo(page, 'Second session')
      await saveBackup(world, page, world.at('files', 'damaged.zip'))
      await world.close()
      record('changed', changes(before, content(world)))
      record('backup', describeArchive(world.at('files', 'damaged.zip')))
      const damaged = first(world.root, 'card', ({ meta }) => JSON.stringify(meta?.unreadable ?? '').includes('hologram'))
      record('unknown card kept', damaged)
      const listed = await cliJson(world, ['graph', 'query', '--idea', ideaId(world, 'Harbour'), '--kind', 'card', '--record', damaged.id])
      record('through the CLI', listed)

      setPayload(world.root, damaged.id, (card) => JSON.parse(JSON.stringify(card).replaceAll('hologram', 'note').replaceAll(/,?\\?"beam\\?":\{\\?"width\\?":3\}/g, '')))
      const readable = await world.open()
      await goTo(readable, 'Harbour')
      record('readable again', await boardText(world, readable))
      await world.close()
      record('readable record', first(world.root, 'card', () => true) && raw(world, 'card', damaged.id))
    },
  },
  {
    id: 'storage-unreadable-actions', area: 'storage',
    seedRoot: startFrom('0.3.0', (root) => {
      const note = first(root, 'block', ({ text }) => text === 'Fourth session note')
      setPayload(root, note.id, (block) => ({ ...block, text: 42 }))
      const other = first(root, 'block', ({ text }) => text === 'Second session note')
      setPayload(root, other.id, (block) => ({ ...block, text: 43 }))
    }),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Main Idea')
      await world.settle()
      const actions = page.getByRole('button', { name: /^(Convert to note|Remove card|Remove from Board)$/ })
      record('offered', await actions.allInnerTexts())
      record('screen', await boardText(world, page))
      await page.getByRole('button', { name: 'Convert to note' }).click()
      await world.advance()
      record('converted', await boardText(world, page))
      await goTo(page, 'Second session')
      await page.getByRole('button', { name: 'Remove card' }).click()
      await world.advance()
      record('removed', await boardText(world, page))
      await world.close()
      record('kept', { records: content(world), chain: head(world) })
    },
  },
  {
    id: 'storage-unknown-data-kept', area: 'storage',
    seedRoot: startFrom('0.3.0', (root) => {
      const future = { deep: [1, 'two', null, { three: true }] }
      const each = (kind, edit) => { for (const id of look(databaseOf(root), (database) => database.prepare('SELECT record_id AS id FROM profile_records WHERE kind = ? ORDER BY record_id').all(kind))) setPayload(root, id.id, edit) }
      each('card', (card) => ({ ...card, meta: { ...card.meta, future } }))
      each('board', (board) => ({ ...board, settings: { ...board.settings, future } }))
      const addField = (value) => ({ ...value, futureField: future })
      setPayload(root, first(root, 'connection', () => true).id, addField)
      setPayload(root, first(root, 'transcript-message', () => true).id, addField)
      setPayload(root, first(root, 'highlight', () => true).id, addField)
      setPayload(root, first(root, 'block', ({ text }) => text === 'Second session note').id, addField)
    }),
    async run(world, record) {
      world.advance(LATER)
      const before = content(world)
      const page = await world.open()
      await goTo(page, 'Main Idea')
      await writeNote(world, page, 'Next to unknown data')
      await goTo(page, 'Harbour')
      record('Harbour', await boardText(world, page))
      const symbol = page.getByRole('button', { name: "Some of this Board can't be shown" })
      await symbol.click()
      const panel = page.getByRole('dialog', { name: "Some of this Board can't be shown" })
      record('kept aside', await panel.innerText())
      await goTo(page, 'Second session')
      record('Second session', await boardText(world, page))
      await world.close()
      const after = content(world)
      record('changed', changes(before, after))
      record('records after', after)

      const again = await world.open()
      await goTo(again, 'Harbour')
      await again.getByRole('button', { name: "Some of this Board can't be shown" }).click()
      const kept = again.getByRole('dialog', { name: "Some of this Board can't be shown" })
      await kept.getByRole('button', { name: 'Remove from Board' }).first().click()
      const confirm = again.getByRole('dialog').or(again.getByRole('alertdialog')).filter({ has: again.getByRole('button', { name: 'Cancel' }) })
      record('asks first', await confirm.innerText())
      await confirm.getByRole('button', { name: 'Remove from Board' }).click()
      await world.advance()
      await world.close()
      record('after removing', changes(after, content(world)))
    },
  },
  {
    id: 'storage-pictures', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const files = Object.keys(digestTree(blobsOf(world.root))).sort()
      const from = files.map((file) => path.join(blobsOf(world.root), file))
      rmSync(from[0])
      const bytes = readFileSync(from[1])
      bytes[bytes.length - 3] ^= 255
      writeFileSync(from[1], bytes)
      const page = await world.open()
      for (const name of ['Main Idea', 'Harbour']) {
        await goTo(page, name)
        record(`damaged pictures on ${name}`, await boardText(world, page))
        record(`pictures shown on ${name}`, await page.locator('main img, [role=region] img').evaluateAll((images) => images.map((image) => image.complete && image.naturalWidth)).catch(() => 'none'))
      }
      await goTo(page, 'Main Idea')
      await writeNote(world, page, 'Pictures are damaged')
      await world.close()
      record('files after', digestTree(blobsOf(world.root)))
      record('copies', copies(world.root))
      record('through the CLI', await status(world))
    },
  },
  {
    id: 'storage-earlier-copies', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Main Idea')
      await writeNote(world, page, 'Only in the newest work')
      const dialog = await copiesDialog(page)
      await world.settle()
      record('offered', await dialog.innerText())
      record('screen', await dialog.ariaSnapshot())
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
      const before = await copiesDialog(page)
      const count = await restoreButtons(before).count()
      await page.keyboard.press('Escape')
      await before.waitFor({ state: 'hidden' })
      await closeBoards(page)
      await restoreCopy(world, page, count - 1)
      record('oldest copy', { name: await boardName(page), board: await boardText(world, page) })
      const again = await copiesDialog(page)
      record('offered after a restore', await labels(restoreButtons(again)))
      await page.keyboard.press('Escape')
      await again.waitFor({ state: 'hidden' })
      await closeBoards(page)
      await restoreCopy(world, page, 0)
      record('newest work back', await boardText(world, page))
      await world.close()
      record('copies', copies(world.root))
      record('records', content(world))

      for (const { id } of copies(world.root)) rmSync(path.join(`${databaseOf(world.root)}.recovery`, 'generations', id), { recursive: true })
      const empty = await world.open()
      record('no copies', await (await copiesDialog(empty)).innerText())
      await world.close()
      record('a copy made on close', copies(world.root))
    },
  },
])
