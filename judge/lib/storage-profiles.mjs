import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import {
  DAY, RED, addNote, boardFile, boardAction, boardsPanel, chain, closeBoards, content, copies, databaseOf, goTo, ideaId, importFile, leaveCard, moreAction, newBoard, pick,
  pictureOn, richBoard, saveTo, write, writeInput, writeNote,
} from './storage.mjs'
import { listFiles } from './dump.mjs'
import { createWorld, until } from './world.mjs'

export const FAKE_KEY = 'sk-or-v1-judge-fake'
export async function placeFakeKey(root) {
  mkdirSync(path.join(root, 'credentials'), { recursive: true })
  writeFileSync(path.join(root, 'credentials', 'openrouter-api-key.v1.json'), JSON.stringify({ version: 1, apiKey: FAKE_KEY }))
}

const frame = (value) => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`
export function answerWith(world, text) {
  world.reply(({ url }) => /openrouter\.ai\/.*chat\/completions/.test(url), {
    headers: { 'content-type': 'text/event-stream' },
    body: [frame({ choices: [{ delta: { content: text } }] }), frame({ choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), frame('[DONE]')].join(''),
  })
}

export async function askFor(world, page, question, ...answers) {
  const run = page.getByRole('button', { name: 'Run', exact: true })
  const box = page.getByRole('textbox', { name: 'Ask AI', exact: true })
  await run.or(box).first().waitFor()
  const hasResults = await run.isVisible()
  if (hasResults) await page.getByText('Summarise the connected notes.').click()
  else await box.click()
  await page.keyboard.type(question)
  for (const answer of hasResults ? answers : answers.slice(0, 1)) {
    answerWith(world, answer)
    if (hasResults) await run.click()
    else await page.keyboard.press('Enter')
    await page.getByText(answer).first().waitFor()
    await world.advance()
  }
}

const hub = {
  import: importFile, create: newBoard, open: goTo,
  async save(world, page, folder) {
    const board = path.join(folder, 'board.zip')
    world.answerDialog(saveTo(board))
    await boardAction(page, 'Harbour', 'Export board')
    await until(() => existsSync(board), 'the exported Board')
    await world.settle()
    const backup = path.join(folder, 'backup.zip')
    world.answerDialog(saveTo(backup))
    await moreAction(page, 'Back up all boards')
    await until(() => existsSync(backup), 'the backup')
    await world.settle()
    await closeBoards(page)
    return ['board.zip', 'backup.zip']
  },
}

const oldHub = {
  async show(page) {
    if (!(await boardsPanel(page).isVisible())) await page.locator('header').getByTitle('Boards').click()
    await boardsPanel(page).waitFor()
    return boardsPanel(page)
  },
  async leave(page) {
    if (await boardsPanel(page).isVisible()) await boardsPanel(page).getByRole('button', { name: 'Close', exact: true }).last().click()
    await boardsPanel(page).waitFor({ state: 'hidden' })
  },
  on: (page, name) => page.locator('header').getByText(name, { exact: true }).waitFor(),
  async import(world, page, file, name) {
    world.answerDialog(pick(file))
    await (await oldHub.show(page)).getByRole('button', { name: 'Import', exact: true }).click()
    await oldHub.on(page, name)
    await oldHub.leave(page)
  },
  async create(page, name) {
    const panel = await oldHub.show(page)
    await panel.getByRole('textbox', { name: 'Board name' }).fill(name)
    await panel.getByRole('button', { name: 'Create', exact: true }).click()
    await oldHub.on(page, name)
    await oldHub.leave(page)
  },
  async open(page, name) {
    if (await page.locator('header').getByText(name, { exact: true }).count()) return
    await (await oldHub.show(page)).getByRole('button', { name: `Open "${name}"` }).click()
    await oldHub.on(page, name)
    await oldHub.leave(page)
  },
  async save(world, page, folder) {
    await oldHub.open(page, 'Harbour')
    const file = path.join(folder, 'backup.zip')
    world.answerDialog(saveTo(file))
    await (await oldHub.show(page)).getByRole('button', { name: 'Export', exact: true }).click()
    await until(() => existsSync(file), 'the exported file')
    await world.settle()
    await oldHub.leave(page)
    return ['backup.zip']
  },
}

export async function makeProfile({ target, helperFrom, firstStart = 1000 }) {
  const world = await createWorld({ target, helperFrom, seedRoot: placeFakeKey, firstStart })
  try {
    let page = await world.open({ width: 1500, height: 1200 })
    const boards = await page.getByTitle(/Ctrl\+K/).count() ? hub : oldHub
    await page.getByRole('button', { name: 'Ask AI', exact: true }).last().click()
    await askFor(world, page, 'Which berth is first?', 'The north berth is first.', 'The south berth is first.')
    await writeNote(world, page, 'First session note')
    await addNote(world, page, 'Note with a picture')
    await pictureOn(page, RED, 'berth.png')
    await page.getByRole('img', { name: 'berth.png' }).first().waitFor()
    await leaveCard(page)
    await world.advance()
    await world.close()

    world.advance(DAY)
    page = await world.open({ width: 1500, height: 1200 })
    await boards.import(world, page, writeInput(world, 'harbour.json', boardFile('Harbour', richBoard())), 'Harbour')
    await world.advance()
    await boards.create(page, 'Second session')
    await world.advance()
    await writeNote(world, page, 'Second session note')
    await world.settle()
    await write(world, ['card', 'create', '--idea', ideaId(world, 'Second session'), '--kind', 'note', '--x', '600', '--y', '40', '--body', 'Written by an agent'])
    await world.advance()
    const saved = await boards.save(world, page, world.at('files'))
    await world.close()

    for (const session of ['Third', 'Fourth']) {
      world.advance(DAY)
      page = await world.open({ width: 1500, height: 1200 })
      await boards.open(page, 'Main Idea')
      await writeNote(world, page, `${session} session note`)
      await world.close()
    }
    const folder = path.dirname(databaseOf(world.root))
    const files = Object.fromEntries(listFiles(folder).filter((name) => name.startsWith('eido-profile.sqlite'))
      .map((name) => [name.replace(/^eido-/, ''), readFileSync(path.join(folder, name))]))
    if (Object.keys(files).some((name) => /-(wal|shm|journal)$/.test(name))) throw new Error('The Profile did not close cleanly')
    for (const name of saved) files[name] = readFileSync(world.at('files', name))
    const kinds = {}
    for (const { kind } of content(world)) kinds[kind] = (kinds[kind] ?? 0) + 1
    return { files, about: { kinds, chain: chain(world), copies: copies(world.root), network: world.network.map(({ url }) => url) } }
  } catch (error) {
    if (process.env.EIDO_JUDGE_SHOT) await world.page?.screenshot({ path: process.env.EIDO_JUDGE_SHOT }).catch(() => undefined)
    throw error
  } finally { await world.dispose() }
}

export const pack = (files) => gzipSync(JSON.stringify(Object.fromEntries(Object.entries(files).sort().map(([name, bytes]) => [name, bytes.toString('base64')]))), { level: 9 })

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { app: { type: 'string' }, helper: { type: 'string' }, version: { type: 'string' } } })
  if (!values.app || !values.helper || !values.version) throw new Error('Usage: node judge/lib/storage-profiles.mjs --app <released app folder> --helper <folder with the .exe helper> --version <x.y.z>')
  const { files, about } = await makeProfile({ target: path.resolve(values.app), helperFrom: path.resolve(values.helper) })
  const folder = path.join(import.meta.dirname, '..', 'fixtures')
  mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(folder, `profile-${values.version}.json.gz`), pack(files))
  console.log(JSON.stringify(about, null, 1))
}
