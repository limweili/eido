import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { until } from './world.mjs'

export function filesHolding(folder, ...texts) {
  const wanted = texts.flatMap((text) => [Buffer.from(text), Buffer.from(text, 'utf16le')])
  const found = []
  const walk = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, entry.name)
      if (entry.isDirectory()) { walk(file); continue }
      let bytes
      try { bytes = readFileSync(file) } catch { found.push(`unreadable ${entry.name}`); continue }
      if (wanted.some((text) => bytes.includes(text))) found.push(path.relative(folder, file).replaceAll('\\', '/'))
    }
  }
  walk(folder)
  return found.sort()
}

export function keyFiles(root) {
  const folder = path.join(root, 'credentials')
  if (!existsSync(folder)) return {}
  return Object.fromEntries(readdirSync(folder).sort().map((name) => {
    const text = readFileSync(path.join(folder, name), 'utf8')
    let shape
    try { shape = Object.fromEntries(Object.entries(JSON.parse(text)).map(([field, value]) => [field, field === 'version' ? value : typeof value])) } catch { shape = 'not JSON' }
    return [name, shape]
  }))
}

export async function openDisclosure(dialog, name) {
  const summary = dialog.getByText(name, { exact: true }).first()
  await summary.click()
}

export async function typeKeys(s, { openrouter, linkup }) {
  const dialog = await s.openSettings('Ask AI')
  if (openrouter !== undefined) {
    const field = dialog.getByLabel('OpenRouter key')
    if (!await field.count()) await dialog.getByRole('button', { name: /^(Add|Edit|Check) key$/ }).press('Enter')
    await field.fill(openrouter)
  }
  if (linkup !== undefined) {
    const field = dialog.getByLabel('Linkup key')
    if (!await field.isVisible().catch(() => false)) await openDisclosure(dialog, 'Web Search')
    await field.fill(linkup)
  }
  return dialog
}

export async function openPicker(s, id) {
  await s.show(id)
  await s.card(id).getByRole('combobox', { name: 'Model' }).press('Enter')
  const tabs = s.page.getByRole('radiogroup', { name: 'Provider' })
  await tabs.waitFor()
  return tabs
}

export async function pickModel(s, id, provider, model) {
  const tabs = await openPicker(s, id)
  await tabs.getByRole('radio', { name: provider }).click()
  await s.page.getByRole('option', { name: model }).first().click()
  if (await tabs.count()) await s.page.keyboard.press('Escape')
  await until(async () => await tabs.count() === 0, 'the model list to close')
}
