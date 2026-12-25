import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import {
  DAY, askRestore, boardAction, boardFile, boardName, boardRows, boardText, card, changes, closeBoards, content, databaseOf, deleteCard, describeArchive, editNote, exportBoard, fixture, goTo, head, importFile, lane, leaveCard, look, moreAction, newBoard, onBoard, pick, records, rename, restoreBackup, saveBackup, savedTexts, setPayload, startFrom, writeInput, writeNote,
} from '../lib/storage.mjs'
import { WORKSPACE, answerLate, dismissNotice, fullBoard, importBoard, notices, wire } from '../lib/saving-gaps.mjs'
import { placeFakeKey } from '../lib/storage-profiles.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY
const area = 'storage'
const places = (world, text, files) => ({
  rows: records(world).filter(({ payload_json: payload }) => JSON.stringify(payload).includes(text)).map(({ kind, record_id: id }) => [kind, id]),
  files: Object.fromEntries(files.map((file) => [path.basename(file), JSON.stringify(describeArchive(file)).includes(text)])),
})
const rowsOf = (world, name) => {
  const idea = records(world, ['idea']).findLast(({ payload_json: payload }) => payload.name === name).record_id
  const own = new Set([idea, `board:${idea}`])
  const all = content(world)
  for (let size = 0; size !== own.size;) { size = own.size; for (const row of all) if (own.has(row.owner_id) || own.has(row.parent_id)) own.add(row.record_id) }
  return all.filter(({ record_id: id }) => own.has(id))
}

async function duplicate(world, page, name) {
  await boardAction(page, name, 'Duplicate')
  await onBoard(page, `${name} copy`)
  await world.settle()
  await closeBoards(page)
}

async function renameBoard(world, page, from, to) {
  await boardAction(page, from, 'Rename')
  await rename(page, to)
  await world.settle()
  await closeBoards(page)
}

async function bringIn(world, page, record, name, file) {
  const revision = head(world)
  world.answerDialog(pick(writeInput(world, `${name}.json`, file)))
  await moreAction(page, 'Import board')
  await until(async () => head(world) !== revision || await page.getByText(/Couldn't/).first().isVisible(), `${name} to end`)
  await world.settle()
  record(name, { said: await page.getByText(/Couldn't/).allInnerTexts(), revisions: head(world) - revision, boards: boardRows(world).boards.map(({ name: board }) => board), shown: await boardName(page) })
  await closeBoards(page)
}

export default lane([
  {
    id: 'saving-deleted-card-device-state', area,
    seedRoot: startFrom('0.3.0', (root) => {
      const mark = (value) => ({ ...value, meta: { ...value.meta, cliWorkspaceId: WORKSPACE, planner: 'kept' } })
      const rows = look(databaseOf(root), (database) => database.prepare("SELECT record_id AS id, payload_json AS payload FROM profile_records WHERE kind = 'card' ORDER BY record_id").all()).map(({ id, payload }) => ({ id, value: JSON.parse(payload) }))
      for (const { id, value } of rows) if (['askAi', 'group'].includes(value.kind) || value.assetIds) setPayload(root, id, mark)
    }),
    async run(world, record) {
      world.advance(LATER)
      const files = ['harbour.zip', 'all.zip', 'harbour-again.zip'].map((name) => world.at('files', name))
      const page = await world.open()
      await goTo(page, 'Harbour')
      const known = content(world)
      record('at first', places(world, WORKSPACE, []))
      await deleteCard(page, 'Ferry')
      await world.settle()
      await deleteCard(page, 'What should we build first?')
      await world.settle()
      record('deleted', { changes: changes(known, content(world)), place: places(world, WORKSPACE, []), events: records(world, ['intent-event']).slice(-2) })
      await exportBoard(world, page, 'Harbour', files[0])
      await closeBoards(page)
      const backup = await saveBackup(world, page, files[1])
      record('exported', { place: places(world, WORKSPACE, files.slice(0, 2)), others: places(world, 'planner', files.slice(0, 2)), board: describeArchive(files[0]), backup })
      await duplicate(world, page, 'Harbour')
      record('duplicated', { place: places(world, WORKSPACE, []), rows: rowsOf(world, 'Harbour copy') })
      await exportBoard(world, page, 'Harbour copy', files[2])
      await closeBoards(page)
      record('copy exported', places(world, WORKSPACE, files))
      await importFile(world, page, files[0], 'Harbour')
      await world.settle()
      record('brought in', { place: places(world, WORKSPACE, []), others: places(world, 'planner', []) })
      await restoreBackup(world, page, files[1])
      record('restored', { place: places(world, WORKSPACE, []), others: places(world, 'planner', []) })
      await world.close()
    },
  },
  {
    id: 'saving-dismissed-source-change', area,
    async run(world, record) {
      const page = await world.open({ width: 1600, height: 1000 })
      const board = fullBoard()
      board.outputs[0].chosenVersionId = 'version-3'
      board.outputs[0].versions[1].sourceContext.sources.push({ cardId: 'lost-card', kind: 'note', label: 'Gone', hash: 'other-hash' })
      board.outputs[2].versions[0].sourceContext = { version: 1, sources: [{ cardId: 'note', kind: 'note', label: 'Ferry', hash: 'digest-hash' }, { cardId: 'second', kind: 'note', label: 'Second', hash: 'second-hash' }] }
      board.outputs[1].chosenVersionId = 'version-spoken'
      board.outputs[1].versions[0].sourceContext = { version: 1, sources: [{ cardId: 'ask', kind: 'askAi', label: 'Ask', hash: 'ask-hash' }] }
      await importBoard(world, page, 'Dismissals', board)
      const versions = (name) => rowsOf(world, name).filter(({ kind }) => kind === 'output-version')
        .map(({ record_id: id, payload_json: version }) => [id, version.number, version.sourceContext?.sources, version.sourceChangeDismissedSignature])
      const state = async (name) => ({ notices: await notices(page).count(), versions: versions(name) })
      record('at first', await state('Dismissals'))
      record('first dismissed', { text: await dismissNotice(world, page, 0), ...await state('Dismissals') })
      await duplicate(world, page, 'Dismissals')
      record('one in the copy', await state('Dismissals copy'))
      await goTo(page, 'Dismissals')
      record('second dismissed', { text: await dismissNotice(world, page, 0), ...await state('Dismissals') })
      await exportBoard(world, page, 'Dismissals', world.at('files', 'dismissed.zip'))
      record('exported', describeArchive(world.at('files', 'dismissed.zip')).entries.find(({ name }) => /closure/.test(name))?.data.records.filter(({ kind }) => kind === 'output-version').map(({ payload }) => [payload.number, payload.sourceChangeDismissedSignature]))
      await closeBoards(page)
      await renameBoard(world, page, 'Dismissals', 'Original')
      await duplicate(world, page, 'Original')
      record('none in the copy', await state('Original copy'))
      await importFile(world, page, world.at('files', 'dismissed.zip'), 'Dismissals')
      await world.settle()
      record('none in the import', await state('Dismissals'))
      await editNote(page, 'Ferry')
      await page.keyboard.press('Control+End')
      await page.keyboard.insertText(' And autumn.')
      await leaveCard(page)
      await world.settle()
      record('changed again', await state('Dismissals'))
      await renameBoard(world, page, 'Dismissals', 'Imported')
      await duplicate(world, page, 'Imported')
      record('changed again in the copy', await state('Imported copy'))
      await deleteCard(page, 'Ferry')
      await world.settle()
      record('source deleted', { ...await state('Imported copy'), text: await dismissNotice(world, page, 0) })
      await duplicate(world, page, 'Imported copy')
      record('deleted source in the copy', await state('Imported copy copy'))
      await world.close()
    },
  },
  {
    id: 'saving-full-history-copies', area,
    async run(world, record) {
      let page = await world.open({ width: 1600, height: 1000 })
      await importBoard(world, page, 'History', fullBoard())
      record('from an old file', rowsOf(world, 'History'))
      record('shown', await boardText(world, page))
      await exportBoard(world, page, 'History', world.at('files', 'history.zip'))
      record('exported', describeArchive(world.at('files', 'history.zip')))
      await closeBoards(page)
      await duplicate(world, page, 'History')
      record('duplicated', rowsOf(world, 'History copy'))
      const backup = await saveBackup(world, page, world.at('files', 'all.zip'))
      record('backup', backup.entries.map(({ name, full }) => [name, full]))
      const known = content(world)
      await renameBoard(world, page, 'History', 'Original')
      await importFile(world, page, world.at('files', 'history.zip'), 'History')
      await world.settle()
      record('brought in', rowsOf(world, 'History'))
      await restoreBackup(world, page, world.at('files', 'all.zip'))
      record('restored', changes(known, content(world)))
      await goTo(page, 'History')
      record('shown after', await boardText(world, page))
      await importBoard(world, page, 'Bare', { ...fullBoard(), intentLog: undefined, settings: undefined }, 'bare.json')
      record('without a history', rowsOf(world, 'Bare').map(({ kind, record_id: id }) => [kind, id]))
      await world.close()
      page = await world.open()
      record('opened again', { name: await boardName(page), changes: changes(known, content(world)).gone })
      await world.close()
    },
  },
  {
    id: 'saving-mod-answers', area, seedRoot: startFrom('0.3.0', placeFakeKey),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open({ width: 1600, height: 1000 })
      const ask = card('ask', 'askAi', 0, 0, 'Which berth is first?', { model: 'synthetic/model', title: 'Planner' })
      const slider = fullBoard().cards.find(({ id }) => id === 'mod-slider')
      await importBoard(world, page, 'With a Mod', {
        cards: [ask, card('talk', 'conversation', 420, 0, 'Berths or crane first', { conversationStyle: 'critique', conversationTurns: 1 }), card('spoken', 'result', 840, 0), { ...slider, position: { x: 0, y: 400 } }],
        connections: [wire('wire-mod', 'mod-slider', 'talk', { role: 'modifies' }), wire('wire-own', 'mod-slider', 'ask', { role: 'modifies' }), wire('wire-speaker', 'ask', 'talk'), wire('wire-spoken', 'talk', 'spoken')],
      })
      const copyWorks = async (name, from) => {
        const revision = head(world)
        await boardAction(page, from, 'Duplicate')
        await until(async () => head(world) !== revision || await page.getByText(/Couldn't/).first().isVisible(), 'the copy to end')
        await world.settle()
        const said = await page.getByText(/Couldn't/).allInnerTexts()
        record(name, { said, revisions: head(world) - revision, boards: boardRows(world).boards.map(({ name: board }) => board), shown: await boardName(page) })
        for (const button of await page.getByRole('button', { name: 'Dismiss', exact: true }).all()) await button.click().catch(() => undefined)
        await closeBoards(page).catch(() => undefined)
      }
      await copyWorks('duplicate before an answer', 'With a Mod')
      await goTo(page, 'With a Mod')
      answerLate(world, 'The north berth is first.')
      await page.getByRole('button', { name: 'Start', exact: true }).click()
      await page.getByText('The north berth is first.').first().waitFor()
      await world.settle()
      record('talked', { runs: records(world, ['run']).filter(({ payload_json: run }) => run.appliedMods.some((use) => use.modVersion === 2)), rows: rowsOf(world, 'With a Mod') })
      await copyWorks('duplicate after the answer', 'With a Mod')
      await copyWorks('duplicate another Board', 'Second session')
      await exportBoard(world, page, 'With a Mod', world.at('files', 'mod.zip')).catch(() => undefined)
      await closeBoards(page)
      const saved = existsSync(world.at('files', 'mod.zip')) && describeArchive(world.at('files', 'mod.zip'))
      record('export', saved)
      for (const [name, file] of [['bring in another Board', fixture('0.3.0')['board.zip']], ['bring in an old file', boardFile('Old file', { cards: [card('one', 'note', 0, 0, 'One Note')] })]]) await bringIn(world, page, record, name, file)
      if (saved) await bringIn(world, page, record, 'bring in the same Board', readFileSync(world.at('files', 'mod.zip')))
      await newBoard(page, 'Made by hand')
      await writeNote(world, page, 'Still saving')
      record('new Board', { boards: boardRows(world).boards.map(({ name }) => name), saved: savedTexts(world).includes('Still saving') })
      record('backup', (await saveBackup(world, page, world.at('files', 'all.zip'))).entries.map(({ name, full }) => [name, full]))
      const known = content(world)
      record('restore', { said: await askRestore(world, page, world.at('files', 'all.zip')), changes: changes(known, content(world)) })
      await closeBoards(page)
      record('shown', await boardText(world, page))
      await world.close()
    },
  },
])
