import { scene, seedKeys } from './ai-runs.mjs'
import { goTo } from './ai-runs-waits.mjs'
import { card, clearSelection, closedState, fitView, importBoard, readRows, shot, stillCamera, topbar, tracker, until } from './board.mjs'

export const small = { size: { width: 220, height: 120 } }
export const group = (id, title, x, y, width, height, more = {}) => card('group', id, title, x, y, { size: { width, height }, compressionPrompt: 'Short', ...more })
export const ask = (id, title, x, y, more = {}) => card('askAi', id, title, x, y, { size: { width: 380, height: 300 }, ...more })
export const talk = (id, title, x, y, more = {}) => card('conversation', id, title, x, y, { size: { width: 380, height: 300 }, ...more })
export const ideaOf = (world, name) => [...readRows(world)].find(([key, { payload }]) => key.startsWith('idea ') && payload.name === name)[1].payload.id
export const signed = (ideaId) => ['--idea', ideaId, '--agent-client', 'judge', '--agent-session', 'session-1']

export async function look(world, words) {
  const reply = await world.cli(words)
  const said = JSON.parse(reply.stdout || '{}')
  return { code: reply.code, result: said.result ?? null, problem: said.error ?? null }
}

export async function change(world, ideaId, words) {
  await world.settle()
  const { revision } = JSON.parse((await world.cli(['status'])).stdout).result
  const reply = await world.cli([...words, ...signed(ideaId), '--expected-revision', String(revision), '--apply'])
  const problem = JSON.parse(reply.stdout || '{}').error
  return [reply.code, problem?.code ?? '', problem?.message ?? '']
}

export const cards = (page) => page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => [node.getAttribute('aria-label'), node.className.replace(/\s+/g, ' '), node.style.transform, node.offsetWidth, node.offsetHeight, (node.innerText || '').replace(/\s+/g, ' ').trim()]).sort((left, right) => (JSON.stringify(left) < JSON.stringify(right) ? -1 : 1)))
export const wires = (page) => page.locator('.react-flow__edge').evaluateAll((edges) => edges.map((edge) => [edge.getAttribute('aria-label'), edge.getAttribute('class'), edge.querySelector('path')?.getAttribute('d'), (edge.textContent || '').trim()]).sort())

const rowsNow = (world) => JSON.stringify([...readRows(world)])

export async function playback(world, record, name, { pictures = () => false } = {}) {
  const page = world.page
  await clearSelection(page)
  await fitView(page)
  const saved = rowsNow(world)
  await topbar(page).getByRole('button', { name: 'Playback' }).click()
  const panel = page.getByRole('group', { name: 'Playback' })
  const place = panel.getByRole('progressbar')
  await place.waitFor()
  const total = Number(await place.getAttribute('aria-valuemax'))
  const scenery = async (step) => {
    await page.waitForTimeout(350)
    record(`${name}-${step}`, { at: await place.getAttribute('aria-label'), cards: await cards(page), wires: await wires(page) })
    if (pictures(step)) record(`${name}-${step}-screen`, await shot(world))
  }
  await scenery('start')
  for (let index = 2; index <= total; index++) {
    await page.keyboard.press('ArrowRight')
    await scenery(`on-${index}`)
  }
  record(`${name}-end-screen`, await shot(world))
  for (let index = total - 1; index > 0; index--) {
    await page.keyboard.press('ArrowLeft')
    await scenery(`back-${index}`)
  }
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
  await world.settle()
  record(`${name}-nothing-saved`, rowsNow(world) === saved)
  return total
}

export async function finish(world, record) {
  await world.settle()
  await world.close()
  record('closed', closedState(world))
}

export const keyed = { seedRoot: seedKeys('openrouter', 'linkup') }

export async function asking(world, record, options = {}) {
  const s = await scene(world, options)
  await s.open()
  s.page.setDefaultTimeout(30_000)
  await s.page.emulateMedia({ reducedMotion: 'reduce' })
  s.show = async (id) => { await s.card(id).waitFor(); return s.card(id) }
  const save = tracker(world, record)
  return { s, page: s.page, save }
}

export async function boardOf(world, page, name, content) {
  await importBoard(world, page, name, content)
  await fitView(page)
  return ideaOf(world, name)
}

export const named = (world, ideaId) => (title) => [...readRows(world)].find(([key, { payload }]) => key.startsWith('card ') && key.split(' ')[1] === `board:${ideaId}` && payload.title === title)?.[1].payload.id
export const said = (requests) => requests.map(({ method, url, body }) => ({ method, url, body }))
export { until }

export const rowsOf = (world, kind) => [...readRows(world)].filter(([key]) => key.startsWith(`${kind} `)).map(([, { payload }]) => payload)
export const conversationRun = (first, second, more = {}) => ({
  settings: { topic: 'Friday or Monday?', style: 'debate', turnsPerParticipant: 2 },
  participants: [
    { cardId: first, name: 'Growth', model: 'openai/gpt-5', role: 'Speak for growth.', participantMods: [{ cardId: 'mod-1', label: 'Tone', instructions: ['Stay calm.', 'Kurze Sätze.'] }] },
    { cardId: second, name: 'Quality', model: 'openai/gpt-5-mini', role: 'Speak for quality.' },
  ],
  sharedContext: [{ cardId: first, label: 'Plan', text: 'One plan\nfor both' }],
  topLevelMods: [{ cardId: 'mod-3', label: 'Length', instructions: ['Keep it brief.'] }],
  turns: [
    { speakerName: 'Growth', participantCardId: first, currentTurn: 1, totalTurns: 2, instruction: 'Open the talk.' },
    { speakerName: 'Quality', participantCardId: second, currentTurn: 1, totalTurns: 2, instruction: 'Answer Growth.' },
  ],
  ...more,
})

export async function choose(s, id) {
  await s.page.evaluate(([idea, card]) => {
    history.pushState(null, '', `?idea=${encodeURIComponent(idea)}&card=${encodeURIComponent(card)}`)
    dispatchEvent(new PopStateEvent('popstate'))
  }, [s.ideaId, id])
  await s.card(id).and(s.page.locator('.selected')).waitFor()
  await stillCamera(s.page)
}

export async function away(world, record) {
  const s = await scene(world)
  await s.open()
  s.page.setDefaultTimeout(30_000)
  await s.applyTo(undefined, 'idea', 'create', 'Second Board')
  s.agent = ['--agent-client', 'judge', '--agent-session', 'session-one']
  const start = async (id) => {
    const { code, stdout } = await s.eido('run', id, '--idea', s.ideaId, ...s.agent)
    if (code !== 0) throw new Error(`The run did not start: ${JSON.stringify(stdout)}`)
    return stdout.result?.runId ?? stdout.result?.receipt?.runId
  }
  const saved = (name) => {
    const { run, output, 'output-version': version, 'transcript-message': spoken, 'follow-up-message': follow, card, 'intent-event': event } = s.saved()
    record(name, { run, output, version, spoken, follow, card, event })
  }
  const back = async (id) => {
    await goTo(s, 'Main Idea')
    await world.settle()
    await choose(s, id)
    await world.settle()
    let [last, since] = ['', performance.now()]
    await until(async () => {
      const next = JSON.stringify(await s.text(id))
      if (next !== last) [last, since] = [next, performance.now()]
      return performance.now() - since > 800
    }, 'the words of the Card to be still')
    return JSON.parse(last)
  }
  return { s, start, saved, back, other: async () => { await goTo(s, 'Second Board'); await world.settle() } }
}
