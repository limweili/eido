import { callTools, json } from './ai-runs-server.mjs'

const reachButton = (s, id) => s.card(id).getByRole('button', { name: /^(Web|Web on|Research)$/ })

export async function chooseReach(s, id, name) {
  await s.show(id)
  for (let turn = 0; turn < 3 && await reachButton(s, id).getAttribute('aria-label') !== name; turn++) await reachButton(s, id).click()
}

export async function startResearch(s, id, job, { depth, answer } = {}) {
  await chooseReach(s, id, 'Research')
  const send = s.card(id).getByRole('button', { name: 'Send', exact: true })
  await s.box(id).fill(`Research ${job}`)
  await send.click()
  if (depth) await s.card(id).getByRole('radio', { name: depth, exact: true }).click({ force: true })
  s.provider.chat(callTools({ name: 'research', args: { query: job, mode: 'answer' } }), ...(answer ? [answer] : []))
  s.provider.linkup('POST /research', json({ id: job }))
  await send.click()
}

export const boards = (s) => s.page.getByRole('dialog', { name: 'Boards' })

export async function openBoards(s) {
  if (await boards(s).isVisible()) return
  await s.page.evaluate(() => document.activeElement?.blur())
  await s.page.keyboard.press('Control+k')
  await boards(s).waitFor()
}

export async function goTo(s, name) {
  await openBoards(s)
  await boards(s).getByRole('button', { name: `Open "${name}"`, exact: true }).first().click()
  await boards(s).waitFor({ state: 'hidden' })
  await s.page.locator('header').first().getByRole('button', { name }).first().waitFor()
}
