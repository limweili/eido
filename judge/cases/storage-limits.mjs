import { existsSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  lane, DAY, IMPORT_FAILED, RED, asset, card, blobsOf, boardAction, boardFile, changes, cliJson, closeBoards, content, databaseOf, digestTree, exportBoard, goTo, head, ideaId, importFile, look, moreAction, pick, onBoard, pasteOnBoard, records, sha256, startFrom, writeNote,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY
const MEGABYTE = 1024 * 1024

function bigPicture(size, seed) {
  const noise = Buffer.alloc(size)
  let value = seed
  for (let index = 0; index + 4 <= size; index += 4) { value = (Math.imul(value, 1664525) + 1013904223) >>> 0; noise.writeUInt32LE((value ^ (value >>> 13)) >>> 0, index) }
  return Buffer.concat([RED, noise])
}

export default lane([
  {
    id: 'storage-big-board', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Second session')
      await world.settle()
      const source = (count) => {
        const file = world.at('files', `${count}.json`)
        writeFileSync(file, JSON.stringify(boardFile('Heavy', { cards: Array.from({ length: count }, (_, index) => card(`heavy-${index}`, 'note', index * 400, 0, `Note ${index}`, { assets: [asset(`asset-${index}`, `${index}.png`, bigPicture(6 * MEGABYTE, index + 1), 48, 32)] })) })))
        return file
      }
      const start = content(world)
      world.answerDialog(pick(source(3)))
      await moreAction(page, 'Import board')
      await page.getByText(IMPORT_FAILED).first().waitFor({ timeout: 60_000 })
      record('18 MB of pictures refused', changes(start, content(world)))
      await closeBoards(page)
      await importFile(world, page, source(2), 'Heavy')
      await world.settle()
      const heavy = () => Object.entries(digestTree(blobsOf(world.root))).filter(([file]) => statSync(path.join(blobsOf(world.root), file)).size > MEGABYTE)
      record('pictures', heavy())
      const before = content(world)
      await boardAction(page, 'Heavy', 'Duplicate')
      await onBoard(page, 'Heavy copy')
      await world.settle()
      await closeBoards(page)
      record('duplicated', { changes: changes(before, content(world)), shared: heavy().length })
      const file = world.at('files', 'heavy.zip')
      await exportBoard(world, page, 'Heavy', file)
      record('exported', { over12: statSync(file).size > 12 * MEGABYTE })
      await closeBoards(page)
      const known = content(world)
      await importFile(world, page, file, 'Heavy')
      await world.settle()
      record('imported', { changes: changes(known, content(world)), stored: heavy().length })
      record('shown', await page.getByRole('region', { name: 'Board' }).locator('img').evaluateAll((images) => images.map((image) => [image.naturalWidth, image.naturalHeight])))
      await world.close()
    },
  },
  {
    id: 'storage-text-limits', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const start = content(world)
      const batch = (key, text) => JSON.stringify({ version: 1, requestId: key, operation: 'command.batch', params: { version: 1, schemaVersion: 1, expectedRevision: head(world), idempotencyKey: key, dryRun: false, commands: [{ version: 1, id: key, name: 'card.create', payload: { ideaId: ideaId(world, 'Second session'), kind: 'note', position: { x: 0, y: 0 }, body: text } }] } })
      const send = async (name, input) => {
        const { code, stderr, json } = await cliJson(world, ['batch'], { input })
        record(name, { code, stderr, error: json?.error, size: input.length, saved: records(world, ['block']).filter(({ payload_json: block }) => block.text?.startsWith(`${name}:`)).map(({ payload_json: block }) => [block.text.length, sha256(Buffer.from(block.text))]) })
      }
      for (const [name, size] of [['128 KiB', 131_072], ['128 KiB and 1', 131_073]]) await send(name, batch(name, `${name}:`.padEnd(size, 'a')))
      for (const [name, size] of [['512 KiB', 524_288], ['512 KiB and 1', 524_289]]) await send(name, batch(name, `${name}:short`).padEnd(size, ' '))
      record('changes', changes(start, content(world)))
      const page = await world.open()
      await goTo(page, 'Second session')
      await writeNote(world, page, `Long ${'word '.repeat(60_000)}end`)
      record('a long Note in the window', records(world, ['block']).filter(({ payload_json: block }) => block.text?.startsWith('Long ')).map(({ payload_json: block }) => [block.text.length, block.text.endsWith('end')]))
      await world.close()
    },
  },
  {
    id: 'storage-local-pages', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const database = path.join(world.root, 'local-previews', 'local-html-sources.sqlite')
      const rows = () => (existsSync(database) ? look(database, (open) => open.prepare('SELECT * FROM local_html_sources ORDER BY created_at, canonical_path').all().map((row) => ({ ...row, canonical_path: path.basename(row.canonical_path) }))) : 'no file')
      const place = (name, text, day) => { const file = world.at('files', name); writeFileSync(file, text); utimesSync(file, new Date(day), new Date(day)); return file }
      const cards = () => records(world, ['card']).length
      const put = async (page, text) => { const before = cards(); await pasteOnBoard(page, text); await until(() => cards() > before, `a Card for ${path.basename(text)}`); await world.settle() }
      const file = place('private-place.html', '<title>Mine</title><p>One', '2026-01-02T09:00:00.000Z')
      let page = await world.open()
      await goTo(page, 'Second session')
      record('at first', rows())
      await put(page, file)
      record('pasted', rows())
      await world.advance(60)
      place('private-place.html', '<title>Mine</title><p>One and two', '2026-01-03T09:00:00.000Z')
      await put(page, file)
      record('changed and pasted again', rows())
      const large = place('large.html', Buffer.alloc(20_000_001, 97), '2026-01-02T09:00:00.000Z')
      await put(page, large)
      await put(page, place('notes.txt', 'plain', '2026-01-02T09:00:00.000Z'))
      record('too large, and not a page', { rows: rows().length, texts: records(world, ['block']).map(({ payload_json: block }) => block.text ?? '').filter((text) => /large\.html|notes\.txt/.test(text)).map((text) => path.win32.basename(text)).sort() })
      await world.close()
      renameSync(file, world.at('files', 'moved.html'))
      page = await world.open()
      await goTo(page, 'Second session')
      await world.settle()
      record('file moved', { rows: rows().length, cards: await page.getByRole('group', { name: /private-place/ }).count() })
      const out = world.at('files', 'with-pages.zip')
      await exportBoard(world, page, 'Second session', out)
      await world.close()
      const tellsPlace = (text) => text.includes('private-place.html') && /files[\\/]+private-place\.html/.test(text)
      record('place kept out of', { records: !tellsPlace(JSON.stringify(content(world))), database: !tellsPlace(readFileSync(databaseOf(world.root), 'latin1')), cli: !tellsPlace((await world.cli(['graph', 'query', '--idea', ideaId(world, 'Second session')])).stdout), export: !tellsPlace(readFileSync(out, 'latin1')) })
    },
  },
])
