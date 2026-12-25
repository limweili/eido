import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'
import {
  lane, asset, AGENT, BLUE, DAY, IMPORT_FAILED, RED, RESTORE_FAILED, copiesOf, addNote, askRestore, blobFile, blobsOf, boardAction, boardFile, boardName, boardText, card, cardAt, change, changes, cliJson, closeBoards, content, copies, databaseOf, describeArchive, digestTree, exportBoard, fixture,
  goTo, head, holdAutosave, ideaId, importFile, journalMode, look, moreAction, names, onBoard, openBoards, pasteOnBoard, pick, pictureOn, records, resetProfile, restoreBackup, restoreCopy, saveBackup, saveTo, savedTexts, setPayload, sha256, startFrom, status, tryOpen, untilSaved, writeInput, writeNote,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY
const WORKSPACE = '11111111-2222-4333-8444-555555555555'
const STAGE = '0a1b2c3d-1111-4222-8333-444455556666'
const LEFT_OUT = /no longer available, so/
const shownPictures = (page, board) => page.getByRole('region', { name: 'Board', exact: true }).locator('img').evaluateAll((images) => images.map((image) => image.naturalWidth)).then((widths) => [board, widths])
const kept = (world, text) => savedTexts(world).some((saved) => String(saved).includes(text))
const archiveSummary = (file) => describeArchive(file).entries.map(({ name, data }) => ({ name, ...(name === 'manifest.json' ? { manifest: data } : {}) }))
const spots = (world, text, archives) => ({
  rows: records(world).filter(({ payload_json: payload }) => JSON.stringify(payload).includes(text)).map(({ kind, owner_id: owner }) => [kind, owner]),
  archives: Object.fromEntries(archives.map((file) => [path.basename(file), JSON.stringify(describeArchive(file)).includes(text)])),
})

async function saysLeftOut(page) {
  await page.getByText(LEFT_OUT).first().waitFor()
  return page.getByText(LEFT_OUT).allInnerTexts()
}

async function goBack(page, name) {
  const panel = await openBoards(page)
  await panel.getByRole('button', { name: `Open "${name}"`, exact: true }).click()
  await onBoard(page, name)
}

const BROKEN = {
  'Board itself': { board: () => '{"version":' },
  'Board of another shape': { board: (value) => ({ ...value, version: 'ninety' }) },
  'Board name': { idea: (value) => ({ ...value, name: { later: 'Harbour' } }) },
  'answers, a picture and a Mod': { output: (value) => ({ ...value, chosenVersionId: { later: 1 } }), 'logical-asset': (value) => ({ ...value, sha256: 12 }), 'mod-instance': (value) => ({ ...value, mod: { kind: 'later' } }) },
  'one of each other kind': {
    connection: (value) => ({ ...value, from: 7 }), 'output-version': (value) => ({ ...value, text: ['later'] }), run: () => 'not json', 'board-settings': () => '[1', highlight: (value) => ({ ...value, occurrence: 'first' }),
    'transcript-message': (value) => ({ ...value, text: 9 }), 'compaction-summary': () => 'not json',
  },
}

export default lane([
  {
    id: 'storage-missing-pictures', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const red = blobFile(world.root, RED)
      const away = world.at('files', 'red-away')
      renameSync(red, away)
      let page = await world.open()
      await goTo(page, 'Harbour')
      record('shown while missing', await shownPictures(page, 'Harbour'))
      const board = world.at('files', 'harbour.zip')
      const backup = world.at('files', 'all.zip')
      await exportBoard(world, page, 'Harbour', board)
      record('Board export says', await saysLeftOut(page))
      record('Board export holds', archiveSummary(board))
      await closeBoards(page)
      world.answerDialog(saveTo(backup))
      await moreAction(page, 'Back up all boards')
      await until(() => existsSync(backup), 'the backup')
      record('backup says', await saysLeftOut(page))
      record('backup holds', archiveSummary(backup))
      await world.settle()
      await closeBoards(page)
      await page.locator('header').getByRole('button').filter({ has: page.getByRole('status') }).first().click()
      record('save status says', await page.getByRole('dialog', { name: 'Save status' }).innerText())
      await page.keyboard.press('Escape')
      await page.getByRole('dialog', { name: 'Save status' }).waitFor({ state: 'hidden' })

      const bringIn = async () => {
        const revision = head(world)
        const refused = page.getByText(/Couldn't/).first()
        world.answerDialog(pick(board))
        await moreAction(page, 'Import board')
        await until(async () => head(world) > revision || await refused.isVisible(), 'an answer to the Board file', 30_000)
        await world.settle()
        return await refused.isVisible() ? refused.innerText() : 'accepted'
      }
      const outcome = async (name, act) => {
        const before = { records: content(world), revision: head(world) }
        record(name, { said: await act(), revisions: head(world) - before.revision, changes: changes(before.records, content(world)) })
        await closeBoards(page)
      }
      await outcome('that Board brought in', bringIn)
      await outcome('that backup restored', () => askRestore(world, page, backup))
      await goTo(page, 'Harbour')
      record('Board after both', await boardText(world, page))
      await world.close()

      const again = readFileSync(away)
      writeFileSync(red, again)
      page = await world.open()
      await goTo(page, 'Harbour')
      await until(async () => (await shownPictures(page, 'Harbour'))[1].includes(48), 'the red picture', 8000).catch(() => undefined)
      record('file put back', await shownPictures(page, 'Harbour'))
      await world.close()
    },
  },
  {
    id: 'storage-picture-repair', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const whole = (bytes) => existsSync(blobFile(world.root, bytes)) && sha256(readFileSync(blobFile(world.root, bytes))) === sha256(bytes)
      const damage = {
        gone: (file) => rmSync(file),
        changed: (file) => { const bytes = readFileSync(file); bytes[bytes.length - 3] ^= 255; writeFileSync(file, bytes) },
        'cut short': (file) => writeFileSync(file, readFileSync(file).subarray(0, 20)),
      }
      const ways = {
        'old Board file': writeInput(world, 'red.json', boardFile('Red again', { cards: [card('red', 'note', 0, 0, 'Red', { assets: [asset('asset-red', 'red.png', RED, 48, 32)] })] })),
        'Board export': writeInput(world, 'harbour.zip', fixture('0.3.0')['board.zip']),
      }
      const page = await world.open()
      await goTo(page, 'Second session')
      for (const [way, file] of Object.entries(ways)) for (const [name, work] of Object.entries(damage)) {
        work(blobFile(world.root, RED))
        const before = { whole: whole(RED), revision: head(world) }
        world.answerDialog(pick(file))
        await moreAction(page, 'Import board')
        const refused = page.getByText(IMPORT_FAILED).first()
        await until(async () => head(world) > before.revision || await refused.isVisible(), `an answer to ${way}`, 30_000)
        await world.settle()
        record(`${name}, ${way}`, { before: before.whole, said: await refused.isVisible() ? await refused.innerText() : 'accepted', after: whole(RED), blue: whole(BLUE), files: Object.keys(digestTree(blobsOf(world.root))).length })
        await closeBoards(page)
        if (!whole(RED)) writeFileSync(blobFile(world.root, RED), RED)
      }
      await world.close()
      const again = await world.open()
      await goTo(again, 'Harbour')
      record('shown at the end', await shownPictures(again, 'Harbour'))
      await world.close()
    },
  },
  {
    id: 'storage-leftover-stages', area: 'storage', seedRoot: startFrom('0.3.0', (root) => {
      const folder = path.join(blobsOf(root), 'staging')
      mkdirSync(folder, { recursive: true })
      for (const name of [`${STAGE}.portable-stage`, `${STAGE}.stage`, 'notes.portable-stage', 'notes.txt']) writeFileSync(path.join(folder, name), 'left from before')
    }),
    async run(world, record) {
      world.advance(LATER)
      const staged = () => names(path.join(blobsOf(world.root), 'staging'))
      record('before', staged())
      record('status', (await status(world)).code)
      record('after a CLI read', staged())
      const page = await world.open()
      record('after opening', staged())
      await goTo(page, 'Second session')
      await addNote(world, page, 'Blue')
      await pictureOn(page, BLUE, 'fresh.png')
      await cardAt(page, 'Blue').getByRole('button', { name: 'fresh.png' }).waitFor()
      await world.settle()
      await world.close()
      record('after a picture', { staged: staged(), chain: Object.keys(digestTree(blobsOf(world.root))) })
    },
  },
  {
    id: 'storage-save-over-old-file', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const folder = path.join(world.at('files'), 'out')
      mkdirSync(folder)
      const backup = path.join(folder, 'all.zip')
      const board = path.join(folder, 'board.zip')
      const page = await world.open()
      await goTo(page, 'Main Idea')
      await world.settle()
      const over = async (name, file, action, known) => {
        const before = existsSync(file) ? sha256(readFileSync(file)) : 'none'
        world.answerDialog(saveTo(file))
        if (action === 'Export board') await boardAction(page, 'Main Idea', action)
        else await moreAction(page, action)
        const refused = page.getByText(/Couldn't/).first()
        await until(async () => await refused.isVisible() || (existsSync(file) && sha256(readFileSync(file)) !== before), `${name} to be written`, 15_000).catch(() => undefined)
        await world.settle()
        const now = readFileSync(file)
        record(name, { said: await refused.isVisible() ? await refused.innerText() : 'nothing', replaced: sha256(now) !== before, holds: now.includes(known), files: names(folder) })
        await closeBoards(page)
        return now
      }
      const first = await over('first backup', backup, 'Back up all boards', 'First session note')
      const twin = path.join(folder, 'twin.zip')
      const same = await over('second backup, nothing changed', twin, 'Back up all boards', 'First session note')
      record('both are equal', first.equals(same))
      await over('first Board file', board, 'Export board', 'First session note')
      await writeNote(world, page, 'Newer than both files')
      await over('backup over the old one', backup, 'Back up all boards', 'Newer than both files')
      await over('Board over the old one', board, 'Export board', 'Newer than both files')
      writeFileSync(board, 'something of mine')
      await over('Board over another file', board, 'Export board', 'Newer than both files')
      await importFile(world, page, board, 'Main Idea')
      await world.close()
      record('it can be brought in', content(world).filter(({ payload_json: block }) => block.text === 'Newer than both files').length)
    },
  },
  {
    id: 'storage-unsaved-text-included', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Main Idea')
      await holdAutosave(page)
      const type = async (word) => {
        await addNote(world, page, word)
        const waiting = !kept(world, word)
        await page.keyboard.press('Escape')
        await page.keyboard.press('Escape')
        return waiting
      }
      const step = async (name, word, work) => {
        const waiting = await type(word)
        record(name, { waiting, included: await work(), saved: kept(world, word) })
      }
      const file = (name) => world.at('files', name)
      const inFile = async (name) => { await until(() => existsSync(file(name)), name); return readZipText(file(name)) }
      await step('backup', 'papaya', async () => { world.answerDialog(saveTo(file('a.zip'))); await moreAction(page, 'Back up all boards'); const text = await inFile('a.zip'); await closeBoards(page); return text.includes('papaya') })
      await step('Board export', 'kumquat', async () => { world.answerDialog(saveTo(file('b.zip'))); await boardAction(page, 'Main Idea', 'Export board'); const text = await inFile('b.zip'); await closeBoards(page); return text.includes('kumquat') })
      await step('duplicate', 'lychee', async () => {
        await boardAction(page, 'Main Idea', 'Duplicate')
        await onBoard(page, 'Main Idea copy')
        const found = savedTexts(world).filter((text) => String(text).includes('lychee')).length
        await goBack(page, 'Main Idea')
        await closeBoards(page)
        return found
      })
      await step('another Board opened', 'mangosteen', async () => { await goBack(page, 'Second session'); await until(() => kept(world, 'mangosteen'), 'the text to be saved', 8000).catch(() => undefined); const found = kept(world, 'mangosteen'); await goBack(page, 'Main Idea'); return found })
      await step('CLI write', 'durian', async () => { const made = await cliJson(world, ['idea', 'create', 'From the CLI', '--expected-revision', String(head(world)), '--apply', ...AGENT]); return { code: made.code, error: made.json?.error?.code, kept: kept(world, 'durian') } })
      await step('backup restored', 'rambutan', async () => {
        await restoreBackup(world, page, file('a.zip'))
        return { now: kept(world, 'rambutan'), inCopy: copies(world.root).filter(({ id }) => JSON.stringify(content(world, `${databaseOf(world.root)}.recovery/generations/${id}/profile.sqlite`)).includes('rambutan')).length }
      })
      record('back to the copy', await restoreCopy(world, page, 0).then(() => kept(world, 'rambutan')))
      await world.close()
    },
  },
  {
    id: 'storage-close-with-unsaved-text', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      let page = await world.open()
      await goTo(page, 'Second session')
      await addNote(world, page, 'Held back')
      await world.settle()
      await holdAutosave(page)
      await page.keyboard.type(' until the end')
      record('waiting', !kept(world, 'until the end'))
      const closed = await world.closeNow()
      record('window closed', { code: closed.code, failures: closed.failures, kept: kept(world, 'Held back until the end') })
      page = await world.open()
      await goTo(page, 'Second session')
      await addNote(world, page, 'Left behind')
      await world.settle()
      await holdAutosave(page)
      await page.keyboard.type(' on the other Board')
      await goBack(page, 'Main Idea')
      record('Board changed, then closed', { code: (await world.closeNow()).code, kept: kept(world, 'Left behind on the other Board') })

      page = await world.open()
      await goTo(page, 'Second session')
      await addNote(world, page, 'Moving')
      await world.settle()
      await holdAutosave(page)
      await page.keyboard.type(' to the other Board')
      const panel = await openBoards(page)
      await panel.getByRole('button', { name: 'Open "Main Idea"', exact: true }).click()
      record('closed while the Board changes', { code: (await world.closeNow()).code, kept: kept(world, 'Moving to the other Board') })

      page = await world.open()
      await goTo(page, 'Second session')
      const way = path.join(path.dirname(databaseOf(world.root)), 'agent-gateway.json')
      rmSync(way)
      await writeNote(world, page, 'With no way in')
      const { code } = await world.closeNow()
      record('gateway file deleted', { code, left: existsSync(way), kept: kept(world, 'With no way in'), status: (await status(world)).code })
      const { shown } = await tryOpen(world)
      record('opens after that', { shown, wayBack: existsSync(way) })
      await world.close()
      record('gateway file after closing', existsSync(way))
      record('journal mode', journalMode(world.root))
    },
  },
  {
    id: 'storage-restore-needs-a-copy', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Main Idea')
      await writeNote(world, page, 'Must not be lost')
      const before = { records: content(world), revision: head(world) }
      const folder = copiesOf(world.root)
      const away = `${folder}.away`
      const access = (...change) => execFileSync('icacls', [folder, ...change], { windowsHide: true, stdio: 'ignore' })
      const backup = writeInput(world, 'backup.zip', fixture('0.2.0')['backup.zip'])
      const refuses = async (name) => {
        const refused = page.getByText(RESTORE_FAILED).first()
        await askRestore(world, page, backup)
        record(name, {
          said: await refused.isVisible() ? await refused.innerText() : 'accepted', revisions: head(world) - before.revision, changes: changes(before.records, content(world)),
          staged: names(path.join(blobsOf(world.root), 'staging')), temp: names(world.at('tmp', 'profile-portable-operations')),
        })
        await closeBoards(page)
      }
      access('/deny', `${userInfo().username}:(WD,AD)`)
      try { await refuses('copies cannot be written') } finally { access('/remove:d', userInfo().username) }
      renameSync(folder, away)
      writeFileSync(folder, 'a file in the way')
      await refuses('no copy can be made')
      rmSync(folder)
      renameSync(away, folder)
      await restoreBackup(world, page, backup)
      record('a copy can be made', { kept: kept(world, 'Must not be lost'), staged: names(path.join(blobsOf(world.root), 'staging')) })
      await restoreCopy(world, page, 0)
      record('back again', changes(before.records, content(world)))
      await world.close()
    },
  },
  {
    id: 'storage-folder-choice-stays-here', area: 'storage',
    seedRoot: startFrom('0.3.0', (root) => {
      const mark = (value) => ({ ...value, meta: { ...value.meta, cliWorkspaceId: WORKSPACE, planner: 'kept' } })
      const pickRows = (kind) => look(databaseOf(root), (database) => database.prepare('SELECT record_id AS id, payload_json AS payload FROM profile_records WHERE kind = ? ORDER BY record_id').all(kind)).map(({ id, payload }) => ({ id, value: JSON.parse(payload) }))
      setPayload(root, pickRows('card').find(({ value }) => value.kind === 'askAi' && value.model !== 'synthetic/model').id, mark)
      setPayload(root, pickRows('card').find(({ id, value }) => value.kind === 'askAi' && id.startsWith('card-')).id, mark)
      setPayload(root, pickRows('intent-event').find(({ value }) => value.type === 'card.created' && value.data?.card?.kind === 'askAi').id, (value) => ({ ...value, data: { ...value.data, card: mark(value.data.card) } }))
    }),
    async run(world, record) {
      world.advance(LATER)
      const files = ['main.zip', 'all.zip'].map((name) => world.at('files', name))
      const page = await world.open()
      await goTo(page, 'Main Idea')
      record('at first', spots(world, WORKSPACE, []))
      await exportBoard(world, page, 'Main Idea', files[0])
      await closeBoards(page)
      await saveBackup(world, page, files[1])
      record('exported', { place: spots(world, WORKSPACE, files), others: spots(world, 'planner', files) })
      await boardAction(page, 'Main Idea', 'Duplicate')
      await onBoard(page, 'Main Idea copy')
      await world.settle()
      await closeBoards(page)
      record('duplicated', { place: spots(world, WORKSPACE, []), others: spots(world, 'planner', []) })
      await importFile(world, page, files[0], 'Main Idea')
      await world.settle()
      record('brought in', { place: spots(world, WORKSPACE, []), others: spots(world, 'planner', []) })
      await restoreBackup(world, page, files[1])
      record('restored', { place: spots(world, WORKSPACE, []), others: spots(world, 'planner', []) })
      await restoreCopy(world, page, 0)
      record('earlier copy', spots(world, WORKSPACE, []))
      await world.close()
    },
  },
  {
    id: 'storage-text-on-unknown-card', area: 'storage',
    seedRoot: startFrom('0.3.0', (root) => {
      const [{ id }] = look(databaseOf(root), (database) => database.prepare("SELECT parent_id AS id FROM profile_records WHERE kind = 'block' AND payload_json LIKE '%Second session note%'").all())
      setPayload(root, id, (value) => ({ ...value, kind: 'hologram', beam: 3 }))
    }),
    async run(world, record) {
      world.advance(LATER)
      let page = await world.open()
      await goTo(page, 'Second session')
      record('stand-in', await boardText(world, page))
      await world.close()
      const standIn = records(world, ['card']).find(({ payload_json: value }) => JSON.stringify(value).includes('hologram'))
      record('stand-in record', standIn)
      change(databaseOf(world.root), (database) => {
        const sample = database.prepare("SELECT * FROM profile_records WHERE kind = 'block' AND owner_id = ? LIMIT 1").get(standIn.owner_id)
        const row = { ...sample, record_id: 'block-typed-later', parent_id: standIn.record_id, ordinal: 0, payload_json: JSON.stringify({ id: 'block-typed-later', text: 'Typed on it in an older app' }) }
        database.prepare(`INSERT INTO profile_records (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
      })
      const before = content(world)
      page = await world.open()
      await goTo(page, 'Second session')
      record('text has its own Note', await boardText(world, page))
      await world.close()
      const after = content(world)
      record('changed', changes(before, after))
      record('Note', after.filter(({ record_id: id, parent_id: parent }) => `${id}${parent}`.includes(':written')))
      await world.open()
      await world.close()
      record('no second Note', changes(after, content(world)))
    },
  },
  {
    id: 'storage-unreadable-kinds', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      const board = 'Harbour'
      for (const [name, edits] of Object.entries(BROKEN)) {
        await resetProfile(world, '0.3.0', (root) => {
          const find = (sql, ...args) => look(databaseOf(root), (database) => database.prepare(sql).get(...args)).id
          const idea = find("SELECT record_id AS id FROM profile_records WHERE kind = 'idea' AND payload_json LIKE '%Harbour%'")
          const rows = Object.entries(edits).map(([kind, edit]) => [find('SELECT record_id AS id FROM profile_records WHERE kind = ? AND (owner_id = ? OR owner_id = ? OR record_id = ?) ORDER BY record_id', kind, idea, `board:${idea}`, idea), edit])
          for (const [row, edit] of rows) setPayload(root, row, edit)
        })
        const before = content(world)
        const { shown, page } = await tryOpen(world)
        if (shown !== 'Board') { record(name, { shown }); await world.closeNow().catch(() => undefined); continue }
        const panel = await openBoards(page)
        const listed = await panel.getByRole('button', { name: /^Open "/ }).evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
        await closeBoards(page)
        const target = listed.find((label) => label === `Open "${board}"`) ? board : undefined
        const seen = { shown, listed }
        if (target) {
          await goTo(page, target)
          seen.board = await boardText(world, page)
          await boardAction(page, target, 'Duplicate')
          await onBoard(page, `${target} copy`)
          await world.settle()
          seen.copy = await boardText(world, page)
          await exportBoard(world, page, target, world.at('files', `${name}.zip`))
          seen.exported = archiveKept(world.at('files', `${name}.zip`))
          await closeBoards(page)
        } else await goTo(page, 'Second session')
        await writeNote(world, page, 'Beside it')
        await world.close()
        const after = content(world)
        record(name, { ...seen, changes: changes(before, after), set: after.filter(({ kind: type, payload_json: value }) => ['board', 'card'].includes(type) && JSON.stringify(value).includes('unreadable')) })
      }
    },
  },
  {
    id: 'storage-settings-after-update', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const settings = (page) => page.getByRole('dialog', { name: 'Settings' })
      const openSettings = async (page, part) => {
        await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
        await settings(page).waitFor()
        if (part) await settings(page).getByRole('navigation').getByRole('button', { name: part, exact: true }).click()
        await world.settle()
      }
      const done = async (page) => { await settings(page).getByRole('button', { name: 'Done', exact: true }).click(); await settings(page).waitFor({ state: 'hidden' }); await world.settle() }
      const outside = () => Object.fromEntries(['credentials', 'local-previews'].map((folder) => [folder, digestTree(path.join(world.root, folder))]))
      const describe = async (page) => {
        const seen = { theme: await page.evaluate(() => document.documentElement.dataset.theme ?? ''), stored: await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort())) }
        await openSettings(page, 'Ask AI')
        seen.ai = await settings(page).innerText()
        await settings(page).getByRole('navigation').getByRole('button', { name: 'Board', exact: true }).click()
        seen.guidance = await settings(page).getByRole('textbox', { name: 'Guidance for AI' }).inputValue()
        await done(page)
        return seen
      }

      world.useApp('released')
      let page = await world.open()
      await goTo(page, 'Second session')
      const web = world.at('files', 'kept-place.html')
      writeFileSync(web, '<title>Mine</title><p>One')
      utimesSync(web, new Date('2026-01-02T09:00:00.000Z'), new Date('2026-01-02T09:00:00.000Z'))
      const cards = records(world, ['card']).length
      await pasteOnBoard(page, web)
      await until(() => records(world, ['card']).length > cards, 'a Card for the page')
      await world.settle()
      record('places of the Cards', records(world, ['card']).map(({ payload_json: { position } }) => position))
      await openSettings(page)
      await settings(page).getByRole('radio', { name: 'Dark' }).click()
      await settings(page).getByRole('navigation').getByRole('button', { name: 'Board', exact: true }).click()
      await settings(page).getByRole('textbox', { name: 'Guidance for AI' }).fill('Answer in short lines.')
      await done(page)
      await openSettings(page, 'Ask AI')
      await settings(page).getByRole('button', { name: 'Add key' }).first().click()
      await settings(page).locator('input[type="password"]').first().fill('sk-or-v1-judge-fake')
      await done(page)
      const before = await describe(page)
      record('set in v0.3.0', before)
      await world.close()
      const kept030 = { files: outside(), records: content(world) }

      world.useApp('tested')
      page = await world.open()
      const after = await describe(page)
      record('after the update', after)
      record('all the same', JSON.stringify(after) === JSON.stringify(before))
      await goTo(page, 'Second session')
      record('Board after the update', await boardText(world, page))
      record('screen after the update', await world.screen())
      await openSettings(page)
      await settings(page).getByRole('radio', { name: 'Light' }).click()
      await done(page)
      await world.close()
      const now = outside()
      record('files outside the Profile', { gone: Object.keys(kept030.files.credentials).filter((name) => !now.credentials[name]), sameKeyFile: JSON.stringify(now.credentials) === JSON.stringify(kept030.files.credentials), names: Object.values(now).map((files) => Object.keys(files)) })
      record('places', look(path.join(world.root, 'local-previews', 'local-html-sources.sqlite'), (database) => database.prepare('SELECT * FROM local_html_sources').all().map((row) => ({ ...row, canonical_path: path.basename(row.canonical_path) }))))
      record('records', changes(kept030.records, content(world)))

      world.useApp('released')
      page = await world.open()
      record('back in v0.3.0', await describe(page))
      await world.close()
    },
  },
  {
    id: 'storage-old-file-limit', area: 'storage',
    async run(world, record) {
      const page = await world.open()
      const text = JSON.stringify(boardFile('Exactly', { cards: [card('one', 'note', 0, 0, 'At the limit')] }))
      const limit = 64 * 1024 * 1024
      await importFile(world, page, writeInput(world, 'exact.json', Buffer.concat([Buffer.from(text), Buffer.alloc(limit - Buffer.byteLength(text), ' ')])), 'Exactly')
      await world.settle()
      record('64 MiB', { name: await boardName(page), kept: kept(world, 'At the limit') })
      const revision = head(world)
      world.answerDialog(pick(writeInput(world, 'over.json', Buffer.concat([Buffer.from(text.replaceAll('Exactly', 'Too much')), Buffer.alloc(limit - Buffer.byteLength(text) + 1, ' ')]))))
      await moreAction(page, 'Import board')
      await until(async () => await page.getByText(IMPORT_FAILED).first().isVisible() || head(world) > revision, 'an answer', 30_000)
      record('64 MiB and more', { said: await page.getByText(IMPORT_FAILED).allInnerTexts(), revisions: head(world) - revision })
      await closeBoards(page)
      await world.close()
    },
  },
])

function archiveKept(file) {
  const closure = describeArchive(file).entries.find(({ name }) => name === 'idea-closure.json').data
  return JSON.stringify(closure).includes('unreadable') ? closure : 'nothing kept aside'
}

function readZipText(file) {
  return JSON.stringify(describeArchive(file))
}
