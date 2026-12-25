import { until } from './world.mjs'

const systemOf = (body) => body?.messages?.find?.(({ role }) => role === 'system')?.content ?? ''
export const speaks = (name) => (body) => new RegExp(`You are @${name.replace(/[^\w-]/g, '')}(?![\\w-])`).test(systemOf(body))

export const inOrder = (requests) => requests.map((request) => [JSON.stringify([request.body?.model, request.body?.messages]), request]).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)).map(([, request]) => request)

const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean)

export async function roomSeen(s, id) {
  const { requests, ...seen } = await s.seen(id)
  return { ...seen, requests: inOrder(requests) }
}

export async function openAddMenu(s, id) {
  await s.show(id)
  await s.card(id).getByRole('button', { name: 'Add files or AI' }).press('Enter')
  const menu = s.page.getByRole('menu', { name: 'Add files or AI' })
  await menu.waitFor()
  return menu
}

export async function addAi(s, id, position) {
  const menu = await openAddMenu(s, id)
  await menu.getByRole('menuitem').nth(position + 1).press('Enter')
  await menu.waitFor({ state: 'detached' })
}

export async function addCardAi(s, id, name) {
  const menu = await openAddMenu(s, id)
  await menu.getByRole('menuitem', { name }).press('Enter')
  await menu.waitFor({ state: 'detached' })
}

export async function removeAi(s, id, name) {
  await s.show(id)
  const direct = s.card(id).getByRole('button', { name })
  if (await direct.count()) return void await direct.press('Enter')
  await s.card(id).getByRole('button', { name: 'More AIs' }).press('Enter')
  await s.page.getByRole('dialog', { name: 'AIs' }).getByRole('button', { name }).press('Enter')
  await s.dismiss()
}

let rounds = 0
const times = (text, part) => text.split(part).length - 1

export async function round(s, id, text, replies, send = () => s.ask(id, text)) {
  const gates = replies.map((_, index) => `round-${++rounds}-${index}`)
  for (const [index, [name, script]] of [...replies.entries()].reverse()) s.provider.chatFor(speaks(name), { ...script, before: gates[index] })
  await s.show(id)
  await send()
  for (const [index, [, , shown]] of replies.entries()) {
    await s.provider.reached(gates[index])
    const before = times(await s.card(id).innerText(), shown)
    s.provider.release(gates[index])
    await until(async () => times(await s.card(id).innerText(), shown) > before, `"${shown}" from ${replies[index][0]}`)
  }
  await s.idle(id)
}

export async function title(s, id, name) {
  await s.show(id)
  await s.card(id).click({ position: { x: 200, y: 14 } })
  const field = s.card(id).getByRole('textbox', { name: 'Note title' })
  await until(async () => {
    if (await field.count()) return true
    await s.card(id).getByRole('button', { name: 'Note title' }).click()
    await field.waitFor({ timeout: 1500 }).catch(() => undefined)
    return await field.count() > 0
  }, 'the title field')
  await field.fill(name)
  await s.page.keyboard.press('Enter')
}

export async function select(s, id) {
  const chosen = () => s.card(id).evaluate((node) => node.classList.contains('selected'))
  await until(async () => {
    if (await chosen()) return true
    await s.card(id).click({ position: { x: 60, y: 14 } })
    return chosen()
  }, 'the selected Card')
  let last
  let since = performance.now()
  await until(async () => {
    const text = await s.card(id).innerText()
    if (text !== last) { last = text; since = performance.now() }
    return performance.now() - since > 400
  }, 'the selected Card to be still')
}

export const waitText = (s, id, ...texts) => until(async () => { const shown = await s.card(id).innerText(); return texts.every((text) => shown.includes(text)) }, texts.join(' and '))

export async function context(s, id) {
  await s.show(id)
  await s.card(id).getByRole('button', { name: 'Context', exact: true }).press('Enter')
  const dialog = s.page.getByRole('dialog').last()
  await dialog.waitFor()
  const overview = lines(await dialog.innerText())
  await dialog.getByRole('radio', { name: 'Prompt', exact: true }).click()
  const box = dialog.getByRole('region', { name: 'Instruction text' })
  await box.waitFor()
  const prompts = {}
  const speakers = box.getByRole('radio')
  for (let index = 0; index < await speakers.count(); index++) {
    await speakers.nth(index).click()
    prompts[await speakers.nth(index).innerText()] = await box.innerText()
  }
  prompts.shown = await box.innerText()
  await s.dismiss()
  return { overview, prompts }
}
