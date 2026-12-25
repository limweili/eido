import { existsSync } from 'node:fs'
import {
  lane, killed, DAY, addNote, boardAction, boardRows, boardText, boardsButton, boardsPanel, cardAt, chain, change, changes, cliJson, closeBoards, content, copies, databaseOf, deleteCard, digestTree, dragCard, editNote, goTo, head, holdWrites, 

  kinds, leaveCard, look, moreAction, newBoard, onBoard, openBoards, ownFiles, pictureOn, rename, resetProfile, revisions, saveState, saveTo, savedTexts, sidecar, startFrom, status, untilSaved, writeNote, RED, quarantineOf,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY
const authorisations = (world) => look(databaseOf(world.root), (database) => database.prepare('SELECT * FROM profile_gui_idea_authorizations').all())
const undo = (page) => boardsPanel(page).getByRole('button', { name: 'Undo', exact: true })
const deleteBoard = async (page, name) => {
  await boardAction(page, name, 'Delete')
  await page.getByRole('dialog', { name: `Delete "${name}"?` }).getByRole('button', { name: 'Delete', exact: true }).click()
}

export default lane([
  {
    id: 'storage-first-start', area: 'storage',
    async run(world, record) {
      record('status with no Profile', await status(world))
      record('write with no Profile', await cliJson(world, ['idea', 'create', 'Early', '--expected-revision', '0', '--apply', '--agent-client', 'judge', '--agent-session', 'one']))
      record('files made by the CLI', ownFiles(world.root))
      const page = await world.open()
      record('empty Board', await world.screen())
      record('empty text', await page.locator('body').innerText())
      await world.close()
      record('seeded Profile', world.dump())
      const first = { sidecar: sidecar(world.root), chain: chain(world), records: content(world), copies: copies(world.root) }
      record('first start', first)
      await world.open()
      await world.close()
      record('second start', { sidecar: sidecar(world.root), changes: changes(first.records, content(world)), revision: head(world), copies: copies(world.root), quarantine: digestTree(quarantineOf(world.root)) })
      const edited = await world.open()
      await edited.getByRole('button', { name: 'Add note' }).last().click()
      await leaveCard(edited)
      await world.settle()
      record('first note', { board: await boardText(world, edited), changes: changes(first.records, content(world)) })
      await world.close()
    },
  },
  {
    id: 'storage-edits-saved', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Second session')
      await world.settle()
      let known = content(world)
      const step = async (name, work) => {
        const revision = head(world)
        await work()
        await world.advance()
        const now = content(world)
        record(name, { changes: changes(known, now), revisions: revisions(world, revision) })
        known = now
      }
      await step('a Note', () => writeNote(world, page, 'Alpha'))
      await step('more text', async () => { await editNote(page, 'Alpha'); await page.keyboard.press('End'); await page.keyboard.insertText(' and more'); await world.settle(); await leaveCard(page) })
      await step('a move', () => dragCard(page, 'Alpha and more', 60, 90))
      await step('a picture', async () => { await editNote(page, 'Alpha and more'); await pictureOn(page, RED, 'red.png'); await cardAt(page, 'Alpha and more').getByRole('button', { name: 'red.png' }).waitFor(); await world.settle(); await leaveCard(page) })
      await step('a deletion', () => deleteCard(page, 'Alpha and more'))
      await step('undo', () => page.getByRole('button', { name: 'Undo', exact: true }).click())
      await step('redo', () => page.getByRole('button', { name: 'Redo', exact: true }).click())
      await step('undo again', () => page.getByRole('button', { name: 'Undo', exact: true }).click())
      const shown = await boardText(world, page)
      await world.close()
      const again = await world.open()
      const revision = head(world)
      record('the same after a restart', { same: await boardText(world, again) === shown, board: shown })
      await world.close()
      record('nothing written by looking', { revisions: head(world) - revision, chain: chain(world), changes: changes(known, content(world)) })
      record('Profile', world.dump())
    },
  },
  {
    id: 'storage-save-timing', area: 'storage',
    async run(world, record) {
      const page = await world.open()
      await addNote(world, page, 'x')
      await untilSaved(world, 'x')
      record('saved after a pause', savedTexts(world).includes('x'))
      await page.keyboard.type(' ')
      const started = performance.now()
      let savedAt
      let typed = 0
      while (performance.now() - started < 6500) {
        await page.keyboard.type('word ')
        typed++
        await new Promise((done) => setTimeout(done, 100))
        if (savedAt === undefined && savedTexts(world).some((text) => text.includes('word'))) savedAt = performance.now() - started
      }
      record('saved while typing goes on', savedAt !== undefined && savedAt < 6500)
      await page.keyboard.type('last words')
      const { code } = await world.closeNow()
      record('closed right after typing', { code, typedKept: savedTexts(world).some((text) => text.includes('word word')), lastKept: savedTexts(world).some((text) => text.includes('last words')), chain: chain(world).unbroken })
      const again = await world.open()
      await again.getByText('last words').first().waitFor({ timeout: 5000 }).catch(() => undefined)
      record('shown after a restart', await again.getByText('last words').count() > 0)
      await world.closeNow('quit')
      const third = await world.open()
      await addNote(world, third, 'typed then quit')
      record('quit', { code: (await world.closeNow('quit')).code, kept: savedTexts(world).includes('typed then quit') })
      if (typed < 10) throw new Error('Too little was typed')
    },
  },
  {
    id: 'storage-board-steps', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      let known = content(world)
      const step = async (name, extra = {}) => {
        await world.settle()
        const now = content(world)
        record(name, { ...boardRows(world), changes: changes(known, now), authorisations: authorisations(world), ...extra })
        known = now
      }
      await goTo(page, 'Second session')
      const panel = await openBoards(page)
      await panel.getByRole('button', { name: 'New', exact: true }).click()
      await onBoard(page, 'Untitled board').catch(() => undefined)
      await step('new Board')
      await openBoards(page)
      record('ready to name', await boardsPanel(page).getByRole('textbox', { name: 'Board name', exact: true }).inputValue())
      await rename(page, 'Quay')
      await step('renamed')
      await boardAction(page, 'Quay', 'Rename')
      const field = boardsPanel(page).getByRole('textbox', { name: 'Board name', exact: true })
      await field.fill('Not kept')
      await field.press('Escape')
      await step('rename dropped')
      await boardAction(page, 'Quay', 'Rename')
      await rename(page, '   ')
      await step('blank name')
      await closeBoards(page)
      await newBoard(page, 'Second made at once')
      await step('found nothing, then made')
      await boardAction(page, 'Harbour', 'Duplicate')
      await step('closed Board duplicated')
      await closeBoards(page)
      await goTo(page, 'Main Idea')
      await step('looked at Main Idea')
      await boardAction(page, 'Main Idea', 'Duplicate')
      await step('open Board duplicated')
      await openBoards(page)
      await goTo(page, 'Main Idea')
      await world.settle()
      known = content(world)
      await boardAction(page, 'Quay', 'Delete')
      const question = page.getByRole('dialog', { name: 'Delete "Quay"?' })
      record('asks before deleting', await question.innerText())
      await question.getByRole('button', { name: 'Cancel' }).click()
      await step('deletion cancelled')
      await deleteBoard(page, 'Quay')
      await undo(page).waitFor()
      record('while Undo is offered', { listed: await boardsPanel(page).innerText(), changes: changes(known, content(world)) })
      await undo(page).click()
      await undo(page).waitFor({ state: 'hidden' })
      await step('deletion undone', { listed: await boardsPanel(page).innerText() })
      await deleteBoard(page, 'Quay')
      await undo(page).waitFor()
      await new Promise((done) => setTimeout(done, 2500))
      record('Undo after 2.5 seconds', await undo(page).isVisible())
      await undo(page).waitFor({ state: 'hidden', timeout: 15_000 })
      await step('deletion left alone')
      await deleteBoard(page, 'Second made at once')
      await undo(page).waitFor()
      await boardsButton(page).click()
      await boardsPanel(page).waitFor({ state: 'hidden' })
      await step('panel closed while Undo is offered')
      await deleteBoard(page, 'Main Idea')
      await step('open Board deleted')
      for (const name of ['Main Idea copy', 'Harbour copy', 'Harbour']) await deleteBoard(page, name)
      await step('one Board left')
      const last = await openBoards(page)
      await last.getByRole('button', { name: /^Board actions / }).click()
      record('actions on the last Board', await page.getByRole('menuitem').allInnerTexts())
      await page.keyboard.press('Escape')
      await closeBoards(page)
      await world.close()
      record('pictures', digestTree(`${databaseOf(world.root)}.blobs`))
      record('Profile', world.dump())
    },
  },
  {
    id: 'storage-delete-then-quit', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      for (const [name, stop] of [['window closed', () => world.closeNow()], ['app quit', () => world.closeNow('quit')], ['process killed', () => killed(world)]]) {
        await resetProfile(world, '0.3.0')
        const page = await world.open()
        await goTo(page, 'Main Idea')
        await world.settle()
        await deleteBoard(page, 'Second session')
        await stop()
        const again = await world.open()
        await world.settle()
        const panel = await openBoards(again)
        record(name, { listed: await panel.getByRole('button', { name: 'Open "Second session"', exact: true }).count(), ...boardRows(world), chain: chain(world) })
        await world.close()
      }
      await resetProfile(world, '0.3.0')
      change(databaseOf(world.root), (database) => {
        const columns = database.prepare('PRAGMA table_info(profile_gui_idea_authorizations)').all()
        const row = (id, made, expires) => columns.map(({ name, type }) => ({ created_at: made, expires_at: expires })[name] ?? (/consumed/.test(name) ? null : /revision/.test(name) ? 30 : /digest/.test(name) ? 'a'.repeat(64) : /profile_id/.test(name) ? database.prepare('SELECT profile_id AS id FROM profile_meta').get().id : `${name}-${id}`))
        const add = database.prepare(`INSERT INTO profile_gui_idea_authorizations VALUES (${columns.map(() => '?').join(', ')})`)
        add.run(...row('old', '2026-01-01T00:00:00.000Z', '2026-01-01T00:05:00.000Z'))
        add.run(...row('fresh', '2026-01-09T09:00:00.000Z', '2026-01-09T09:05:00.000Z'))
      })
      const page = await world.open()
      await newBoard(page, 'With leftovers')
      await world.close()
      record('leftover permissions', { rows: authorisations(world), ...boardRows(world) })
    },
  },
  {
    id: 'storage-save-failure', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Second session')
      await world.settle()
      const popover = page.getByRole('dialog', { name: 'Save status' })
      const openStatus = () => page.locator('header').getByRole('button').filter({ has: page.getByRole('status') }).first().click()
      await openStatus()
      record('healthy', await popover.innerText())
      record('healthy screen', await popover.ariaSnapshot())
      world.answerDialog(saveTo(world.at('files', 'from-status.zip')))
      await popover.getByRole('button', { name: 'Back up all' }).click()
      await until(() => existsSync(world.at('files', 'from-status.zip')), 'the backup')
      await page.keyboard.press('Escape')
      await popover.waitFor({ state: 'hidden' })
      const before = { revision: head(world), records: content(world) }
      await addNote(world, page, 'Typed before the block')
      await untilSaved(world, 'Typed before the block')
      const release = holdWrites(world)
      const lost = page.getByText("Eido couldn't open your Ideas.")
      try {
        await page.keyboard.insertText(' and while blocked')
        await lost.or(page.getByText("Couldn't save")).first().waitFor()
        record('blocked', { text: await page.locator('body').innerText(), revision: head(world) - before.revision })
        record('blocked screen', await world.screen())
      } finally { release() }
      record('closed while blocked', (await world.closeNow()).code)
      record('saved', { changes: changes(before.records, content(world)), chain: chain(world), kept: savedTexts(world).some((text) => text.includes('while blocked')) })

      const again = await world.open()
      await goTo(again, 'Second session')
      await writeNote(world, again, 'Saves again')
      await world.close()
      record('after opening again', { kept: savedTexts(world).includes('Saves again'), chain: chain(world).unbroken })
    },
  },
  {
    id: 'storage-settings-kept', area: 'storage',
    seedRoot: startFrom('0.3.0', (root) => {
      change(databaseOf(root), (database) => {
        const sample = database.prepare("SELECT * FROM profile_records WHERE kind = 'profile-setting' LIMIT 1").get()
        const value = JSON.parse(sample.payload_json)
        const row = { ...sample, record_id: 'setting:from-the-future', ordinal: 99, payload_json: JSON.stringify({ ...value, id: 'setting:from-the-future', key: 'from-the-future', value: { deep: [1, 2, { three: 3 }] } }) }
        database.prepare(`INSERT INTO profile_records (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
      })
    }),
    async run(world, record) {
      world.advance(LATER)
      const settings = () => content(world).filter(({ kind }) => ['profile-setting', 'compatibility-state', 'board-settings'].includes(kind))
      const before = settings()
      record('before', before)
      const page = await world.open()
      await goTo(page, 'Second session')
      await writeNote(world, page, 'Beside an unknown setting')
      await boardAction(page, 'Second session', 'Duplicate')
      await world.settle()
      await closeBoards(page)
      world.answerDialog(saveTo(world.at('files', 'settings.zip')))
      await moreAction(page, 'Back up all boards')
      await until(() => existsSync(world.at('files', 'settings.zip')), 'the backup')
      await world.close()
      record('after', { settings: settings(), changes: changes(before, settings()) })
      await world.open({ args: ['--lang=de-DE'] })
      await world.close()
      record('another language', changes(before, settings()))
    },
  },
])
