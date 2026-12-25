import {
  AGENT, DAY, addNote, boardAction, boardFile, changes, content, goTo, head, ideaId, lane, moreAction, names, openBoards, pick, richBoard, savedTexts, startFrom, writeInput, writeNote,
} from '../lib/storage.mjs'
import { cliJson, refuseWrites, status } from '../lib/saving-gaps.mjs'
import { until } from '../lib/world.mjs'

const area = 'storage'
const LATER = 4 * DAY
const NEW_CARD = (world, body) => ['card', 'create', '--idea', ideaId(world, 'Second session'), '--kind', 'note', '--x', '600', '--y', '900', '--body', body, '--expected-revision', String(head(world)), '--apply', ...AGENT]
const FAILED = /Couldn't|couldn't/

async function answer(page) {
  try {
    await page.getByText(FAILED).first().waitFor()
    return (await page.locator('body').innerText()).split('\n').filter((line) => line.trim())
  } catch (error) {
    if (!/closed/i.test(String(error))) throw error
    return 'the window went away'
  }
}

const windowGone = (page) => until(() => page.isClosed(), 'the window to go away', 30_000).then(() => true, () => false)

async function start(world) {
  const page = await world.open()
  await goTo(page, 'Second session')
  await world.settle()
  return page
}

async function end(world, app) {
  if (app && world.page.isClosed()) {
    await until(() => app.exitCode !== null, 'the app to stop', 30_000)
    await world.closeNow().catch(() => undefined)
    return { stopped: true, code: app.exitCode }
  }
  const { code, failures } = await world.closeNow()
  return { code, failures }
}

export default lane([
  {
    id: 'saving-refused-writes', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      let page = await start(world)
      await addNote(world, page, 'Typed before')
      await world.settle()
      const rows = content(world)
      let allow = refuseWrites(world, 'profile_gui_projection_events')
      await page.keyboard.insertText(' and while refused')
      record('typed while refused', { said: await answer(page), changes: changes(rows, content(world)) })
      allow()
      record('closed after it was allowed again', { ...await end(world), changes: changes(rows, content(world)) })
      page = await start(world)
      await addNote(world, page, 'Works again')
      await world.settle()
      allow = refuseWrites(world, 'profile_gui_projection_events')
      await page.keyboard.insertText(' Never saved')
      record('refused again', await answer(page))
      record('closed while refused', { ...await end(world), changes: changes(rows, content(world)) })
      allow()
      page = await start(world)
      record('texts', savedTexts(world).filter((text) => /Typed|Works|Never/.test(text)))
      await world.close()
      record('status', await status(world))
    },
  },
  {
    id: 'saving-refused-actions', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const attempt = async (name, table, work) => {
        const page = await start(world)
        const app = world.electron.process()
        const rows = content(world)
        const allow = refuseWrites(world, table)
        const said = await work(page)
        const during = changes(rows, content(world))
        allow()
        const reply = await cliJson(world, NEW_CARD(world, `After ${name}`))
        record(name, { said, during, reply, closed: await end(world, app), changes: changes(rows, content(world)) })
      }
      await attempt('a command', 'profile_agent_command_events', (page) => cliJson(world, NEW_CARD(world, 'Refused')).then(async (reply) => ({ reply, shown: await windowGone(page) ? 'the window went away' : await page.getByText(FAILED).allInnerTexts() })))
      await attempt('a copy of a Board', 'profile_lifecycle_events', async (page) => { await boardAction(page, 'Second session', 'Duplicate'); return answer(page) })
      await attempt('a Board file', 'profile_lifecycle_events', async (page) => {
        world.answerDialog(pick(writeInput(world, 'given.json', boardFile('Given', richBoard()))))
        await moreAction(page, 'Import board')
        return answer(page)
      })
      await attempt('a new Board', 'profile_gui_idea_authorizations', async (page) => { const field = (await openBoards(page)).getByRole('textbox', { name: 'Find a board' }); await field.fill('Refused Board'); await field.press('Enter'); return answer(page) })
      const page = await start(world)
      await writeNote(world, page, 'Still works')
      await world.close()
      record('status', await status(world))
      record('left in temp', names(world.at('tmp', 'profile-portable-operations')))
    },
  },
])
