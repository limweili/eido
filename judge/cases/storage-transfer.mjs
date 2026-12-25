import { existsSync, readFileSync } from 'node:fs'
import {
  lane, CANCEL_OPEN, CANCEL_SAVE, DAY, IMPORT_FAILED, RESTORE_FAILED, askRestore, blobsOf, boardAction, boardFile, boardName, boardText, changes, closeBoards, content, copies, databaseOf, describeArchive, digestTree, exportBoard, fixture, goTo, head, importFile,
  look, moreAction, names, onBoard, pick, readZip, records, restoreBackup, restoreCopy, richBoard, saveBackup, sidecar, startFrom, status, writeInput, writeNote, writeZip,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY
const boards = (world) => records(world, ['idea']).map(({ payload_json: idea }) => idea.name).sort()
const lifecycle = (world) => look(databaseOf(world.root), (database) => database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE '%lifecycle%' ORDER BY name").all().map(({ name }) => [name, database.prepare(`SELECT * FROM ${name}`).all()]))
const dialogs = (world) => world.desktop().filter(({ call }) => /Dialog/.test(call))
const again = (archive, edit) => writeZip(edit(readZip(archive).map(({ name, data }) => ({ name, data: Buffer.from(data) }))))
const inManifest = (edit) => (entries) => entries.map((entry) => entry.name === 'manifest.json' ? { ...entry, data: Buffer.from(JSON.stringify(edit(JSON.parse(entry.data)))) } : entry)
const flip = (wanted) => (entries) => entries.map((entry) => { if (!wanted(entry.name)) return entry; const data = Buffer.from(entry.data); data[data.length >> 1] ^= 1; return { ...entry, data } })
const extra = (entry) => (entries) => [...entries, { data: Buffer.from('extra'), ...entry }]
const isBlob = (name) => name.startsWith('blobs/')

const BAD = {
  'cut short': (archive) => archive.subarray(0, archive.length - 200),
  'other magic': (archive) => Buffer.concat([Buffer.from('GIF89a'), archive.subarray(6)]),
  empty: () => Buffer.alloc(0),
  'data changed': (archive) => again(archive, flip((name) => name.endsWith('.json') && name !== 'manifest.json')),
  'picture changed': (archive) => again(archive, flip(isBlob)),
  'picture missing': (archive) => again(archive, (entries) => entries.filter((entry, index) => index !== entries.findIndex(({ name }) => isBlob(name)))),
  'extra entry': (archive) => again(archive, extra({ name: 'notes.txt' })),
  'entry twice': (archive) => again(archive, (entries) => [...entries, entries[1]]),
  'climbing name': (archive) => again(archive, extra({ name: '../../escaped.txt' })),
  'absolute name': (archive) => again(archive, extra({ name: 'C:/escaped.txt' })),
  'link entry': (archive) => again(archive, extra({ name: 'link', attributes: (0o120777 << 16) >>> 0 })),
  'huge size claimed': (archive) => again(archive, extra({ name: 'big.bin', size: 0xfffffff0 })),
  'other format': (archive) => again(archive, inManifest((manifest) => ({ ...manifest, format: 'someone-else' }))),
  'later format': (archive) => again(archive, inManifest((manifest) => ({ ...manifest, version: 99, formatVersion: 99 }))),
  'other digests': (archive) => again(archive, inManifest((manifest) => ({ ...manifest, ...(manifest.entries ? { entries: manifest.entries.map((entry) => ({ ...entry, sha256: '0'.repeat(64) })) } : { closureSha256: '0'.repeat(64) }) }))),
  'large manifest': (archive) => again(archive, (entries) => entries.map((entry) => entry.name === 'manifest.json' ? { ...entry, data: Buffer.concat([entry.data, Buffer.alloc(16 * 1024 * 1024 + 1, ' ')]) } : entry)),
  'many entries': (archive) => again(archive, (entries) => [...entries, ...Array.from({ length: 20_000 }, (_, index) => ({ name: `extra/${index}`, data: Buffer.alloc(0) }))]),
}
const deep = (levels) => `${'{"a":'.repeat(levels)}1${'}'.repeat(levels)}`
const BAD_JSON = {
  'no JSON': '{"idea": ', 'other JSON': '{"hello": "there"}', 'deep JSON': deep(200), 'a list': '[]',
  'card without a place': JSON.stringify(boardFile('Broken', { cards: [{ id: 'one', kind: 'note' }] })),
  'later version': JSON.stringify({ ...boardFile('Later'), version: 99 }),
}

async function tryFiles(world, record, action, files, text, good) {
  world.advance(LATER)
  const page = await world.open()
  await goTo(page, 'Second session')
  await world.settle()
  const start = content(world)
  for (const [name, bytes] of files) {
    const before = { revision: head(world) }
    const file = writeInput(world, 'bad.file', bytes())
    const refused = page.getByText(text).first()
    if (action === 'Restore from backup') await askRestore(world, page, file)
    else {
      world.answerDialog(pick(file))
      await moreAction(page, action)
      await until(async () => await refused.isVisible() || (await boardName(page)).trim() !== 'Second session', `an answer for ${name}`, 30_000)
      await world.settle()
    }
    const message = await refused.isVisible() ? text : 'accepted'
    record(name, { message, revision: head(world) - before.revision })
    await closeBoards(page)
    if (message === 'accepted') { await goTo(page, 'Second session'); await world.settle() }
  }
  record('changes', changes(start, content(world)))
  record('left in temp', names(world.at('tmp', 'profile-portable-operations')))
  record('escaped', [world.at('escaped.txt'), world.at('tmp', 'escaped.txt'), 'C:/escaped.txt'].filter(existsSync))
  await good(page)
  record('the same file packed again', changes(start, content(world)))
  await goTo(page, 'Main Idea')
  await writeNote(world, page, 'Still works')
  await world.close()
  record('pictures', digestTree(blobsOf(world.root)))
}
const bad = (archive) => Object.entries(BAD).map(([name, make]) => [name, () => make(archive)])

export default lane([
  {
    id: 'storage-restore-backup', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Main Idea')
      await saveBackup(world, page, world.at('files', 'before.zip'))
      record('backup', describeArchive(world.at('files', 'before.zip')))
      await writeNote(world, page, 'Written after the backup')
      const start = { revision: head(world), records: content(world) }
      await moreAction(page, 'Restore from backup')
      record('asks first', await page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: 'Restore from a backup?' }).last().innerText())
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      world.answerDialog(CANCEL_OPEN)
      await moreAction(page, 'Restore from backup')
      await page.getByRole('button', { name: 'Choose backup', exact: true }).click()
      await world.settle()
      record('after two cancels', { revision: head(world) - start.revision, changes: changes(start.records, content(world)) })
      await closeBoards(page)
      await restoreBackup(world, page, world.at('files', 'before.zip'))
      record('its own backup', { name: await boardName(page), board: await boardText(world, page), revision: head(world), changes: changes(start.records, content(world)) })
      await restoreCopy(world, page, 0)
      record('the copy made before it', { board: await boardText(world, page), changes: changes(start.records, content(world)) })
      for (const version of ['0.2.0', '0.1.23']) {
        await restoreBackup(world, page, writeInput(world, `${version}.zip`, fixture(version)['backup.zip']))
        record(`backup from ${version}`, { boards: boards(world), revision: head(world), board: await boardText(world, page), records: content(world) })
      }
      await writeNote(world, page, 'Still saves')
      record('dialogs', dialogs(world))
      await world.close()
      record('status', await status(world))
      record('pictures', digestTree(blobsOf(world.root)))
      record('copies', copies(world.root))
      record('sidecar', sidecar(world.root))
      record('left in temp', names(world.at('tmp', 'profile-portable-operations')))
    },
  },
  {
    id: 'storage-export-import', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Harbour')
      await world.settle()
      const before = content(world)
      await exportBoard(world, page, 'Harbour', world.at('files', 'harbour.zip'))
      await exportBoard(world, page, 'Main Idea', world.at('files', 'main.zip'))
      record('open Board', describeArchive(world.at('files', 'harbour.zip')))
      record('closed Board', describeArchive(world.at('files', 'main.zip')))
      world.answerDialog(CANCEL_SAVE)
      await boardAction(page, 'Harbour', 'Export board')
      await world.settle()
      await closeBoards(page)
      record('exporting changed', changes(before, content(world)))

      for (const turn of ['first', 'second']) {
        const known = content(world)
        const revision = head(world)
        world.answerDialog(pick(world.at('files', 'harbour.zip')))
        await moreAction(page, 'Import board')
        await world.settle()
        await closeBoards(page).catch(() => undefined)
        record(`${turn} import`, { name: await boardName(page), revisions: head(world) - revision, changes: changes(known, content(world)), board: await boardText(world, page) })
      }
      record('imported records', content(world))
      const known = content(world)
      world.answerDialog(pick(writeInput(world, 'old.zip', fixture('0.2.0')['board.zip'])))
      await moreAction(page, 'Import board')
      await world.settle()
      await closeBoards(page)
      record('Board from 0.2.0', { name: await boardName(page), changes: changes(known, content(world)), board: await boardText(world, page) })
      await world.close()
      record('lifecycle', lifecycle(world))
      record('dialogs', dialogs(world))
      record('left in temp', names(world.at('tmp', 'profile-portable-operations')))
    },
  },
  {
    id: 'storage-import-kinds', area: 'storage',
    async run(world, record) {
      const page = await world.open()
      await importFile(world, page, writeInput(world, 'legacy.json', boardFile('Harbour & quay / "north"', richBoard())), 'Harbour & quay / "north"')
      record('legacy file', { boards: boards(world), records: content(world) })
      world.answerDialog(CANCEL_SAVE)
      await boardAction(page, 'Harbour & quay / "north"', 'Export board')
      await world.settle()
      record('name offered', dialogs(world).at(-1))
      await closeBoards(page)
      world.answerDialog(pick(writeInput(world, 'bare.json', boardFile('Unused', richBoard()).board)))
      await moreAction(page, 'Import board')
      await world.settle()
      await closeBoards(page)
      record('bare Board', { name: await boardName(page), boards: boards(world) })
      const revision = head(world)
      const known = content(world)
      world.answerDialog(pick(writeInput(world, 'backup.zip', fixture('0.3.0')['backup.zip'])))
      await moreAction(page, 'Import board')
      await onBoard(page, 'Second session')
      await world.settle()
      await closeBoards(page)
      record('whole backup', { boards: boards(world), revisions: head(world) - revision, changes: changes(known, content(world)), board: await boardText(world, page) })
      world.answerDialog(CANCEL_OPEN)
      const same = head(world)
      await moreAction(page, 'Import board')
      await world.settle()
      record('cancelled', head(world) - same)
      await world.close()
      record('lifecycle', lifecycle(world))
      record('pictures', digestTree(blobsOf(world.root)))
    },
  },
  {
    id: 'storage-bad-board-files', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      const board = fixture('0.3.0')['board.zip']
      const files = [...bad(board), ...Object.entries(BAD_JSON).map(([name, text]) => [name, () => text]), ['over 64 MiB', () => Buffer.alloc(64 * 1024 * 1024 + 1, ' ')]]
      await tryFiles(world, record, 'Import board', files, IMPORT_FAILED, async (page) => {
        world.answerDialog(pick(writeInput(world, 'good.zip', again(board, (entries) => entries))))
        await moreAction(page, 'Import board')
        await onBoard(page, 'Harbour')
        await world.settle()
        await closeBoards(page)
      })
    },
  },
  {
    id: 'storage-bad-backups', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      const backup = fixture('0.3.0')['backup.zip']
      await tryFiles(world, record, 'Restore from backup', [...bad(backup), ['one Board', () => fixture('0.3.0')['board.zip']]], RESTORE_FAILED, (page) => restoreBackup(world, page, writeInput(world, 'good.zip', again(backup, (entries) => entries))))
    },
  },
])
