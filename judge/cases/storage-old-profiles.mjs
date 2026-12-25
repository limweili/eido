import { readFileSync, writeFileSync } from 'node:fs'
import {
  lane, DAY, blobsOf, change, changes, content, copies, copiesOf, databaseOf, deleteCard, digestTree, dragCard, goTo, head, ideaId, missingFiles, restoreButtons, restoreCopy, copiesDialog,
  boardText, saveBackup, sidecar, sidecarOf, startFrom, status, write, writeNote, chain,
} from '../lib/storage.mjs'

const BOARDS = ['Main Idea', 'Second session', 'Harbour']

async function keepOld(world, record, { days, boards, oldNotes, first = 'Main Idea' }) {
  world.advance(days * DAY)
  const before = content(world)
  const files = { ...digestTree(blobsOf(world.root)) }
  const oldCopies = digestTree(copiesOf(world.root))
  record('old Profile', { records: before.length, copies: copies(world.root), sidecar: sidecar(world.root) })

  let page = await world.open()
  record('changed by opening', { ...changes(before, content(world)), revision: head(world) })
  for (const name of boards) {
    await goTo(page, name)
    record(`Board ${name}`, await boardText(world, page))
  }
  await world.settle()
  record('changed by looking', changes(before, content(world)))
  if (boards.includes('Harbour')) {
    await dragCard(page, 'Ferry', 10, 60)
    await world.advance()
    await deleteCard(page, 'PAD')
    await world.advance()
  }
  await goTo(page, first)
  await writeNote(world, page, 'Added by the later app')
  await write(world, ['card', 'create', '--idea', ideaId(world, first), '--kind', 'note', '--x', '900', '--y', '900', '--body', 'Added through the command'])
  await world.close()
  const edited = content(world)
  record('changed by editing', changes(before, edited))
  record('old files gone', { pictures: missingFiles(files, digestTree(blobsOf(world.root))), copies: missingFiles(oldCopies, digestTree(copiesOf(world.root))) })
  record('after editing', world.dump())
  record('status when closed', await status(world))

  await world.advance()
  page = await world.open()
  await world.settle()
  record('changed by a second opening', { ...changes(edited, content(world)), revision: head(world) })
  record('exported', await saveBackup(world, page, world.at('files', 'later.zip')))
  const dialog = await copiesDialog(page)
  const count = await restoreButtons(dialog).count()
  record('copies offered', await dialog.innerText())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await restoreCopy(world, page, count - 1)
  record('restored Board', await boardText(world, page))
  await world.close()
  const restored = content(world)
  const text = JSON.stringify(restored)
  record('restored Boards', { changes: changes(before, restored), old: oldNotes.map((note) => [note, text.includes(note)]), chain: chain(world), sidecar: sidecar(world.root), copies: copies(world.root) })
  record('pictures gone after restore', missingFiles(files, digestTree(blobsOf(world.root))))
}

const madeHere = (version) => ({
  id: `storage-old-profile-${version}`, area: 'storage', seedRoot: startFrom(version),
  run: (world, record) => keepOld(world, record, { days: 4, boards: BOARDS, oldNotes: ['First session note', 'Second session note', 'Third session note', 'Fourth session note', 'Harbour opens in spring'] }),
})

export default lane([
  madeHere('0.1.23'), madeHere('0.2.0'), madeHere('0.3.0'),
  {
    id: 'storage-old-profile-0.2.0-released', area: 'storage', seedRoot: startFrom('0.2.0-released'),
    run: (world, record) => keepOld(world, record, { days: 60, first: 'Synthetic Main', boards: ['Synthetic Second', 'Synthetic Main'], oldNotes: ['old session 0', 'old session 1', 'old session 2'] }),
  },
  {
    id: 'storage-released-app-opens-candidate-profile', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(4 * DAY)
      const before = content(world)
      let page = await world.open()
      await goTo(page, 'Harbour')
      await dragCard(page, 'Ferry', 10, 60)
      await world.advance()
      await goTo(page, 'Main Idea')
      await writeNote(world, page, 'Written by the tested app')
      await restoreCopy(world, page, 1)
      await goTo(page, 'Main Idea')
      await writeNote(world, page, 'Written after a restore')
      await world.close()
      const written = content(world)
      record('written by the tested app', { changes: changes(before, written), sidecar: sidecar(world.root) })
      const files = digestTree(blobsOf(world.root))

      world.useApp('released')
      await world.advance(DAY)
      page = await world.open()
      await world.settle()
      record('changed when v0.3.0 opens it', { ...changes(written, content(world)), revision: head(world) })
      for (const name of BOARDS) { await goTo(page, name); record(`v0.3.0 shows ${name}`, await boardText(world, page)) }
      await goTo(page, 'Main Idea')
      await writeNote(world, page, 'Written by v0.3.0 on the first Board')
      await world.close()
      const back = content(world)
      record('changed by v0.3.0', changes(written, back))
      record('v0.3.0 status', await status(world))

      world.useApp('tested')
      await world.advance(DAY)
      page = await world.open()
      await world.settle()
      record('changed when the tested app returns', { ...changes(back, content(world)), revision: head(world) })
      await world.close()
      record('pictures gone', missingFiles(files, digestTree(blobsOf(world.root))))
      record('at the end', world.dump())
    },
  },
  {
    id: 'storage-old-pending-import', area: 'storage', seedRoot: startFrom('0.2.0'),
    async run(world, record) {
      world.advance(4 * DAY)
      const stage = `${databaseOf(world.root)}.portable-import-second.stage`
      writeFileSync(stage, 'an unfinished import')
      change(sidecarOf(world.root), (database) => {
        const add = database.prepare(`INSERT INTO profile_portable_import_operations VALUES (?, ?, ?, ?, ?, 'profile:synthetic', 3, ?, ?, 20, '[]', '{}', ?, '2026-01-07T09:00:00.000Z', ?)`)
        const digest = 'a'.repeat(64)
        for (const [name, state, done] of [['first', 'completed', '2026-01-07T09:00:01.000Z'], ['second', 'reserved', null], ['third', 'profile-published', null]]) add.run(name, `key-${name}`, digest, digest, digest, stage, digest, state, done)
      })
      record('sidecar before', sidecar(world.root))
      const before = content(world)
      const page = await world.open()
      await world.settle()
      record('changed by opening', changes(before, content(world)))
      await writeNote(world, page, 'Still works')
      await world.close()
      record('sidecar after', sidecar(world.root))
      record('stage file', readFileSync(stage, 'utf8'))
      record('changed by editing', changes(before, content(world)))
    },
  },
])
