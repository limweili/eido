// @vitest-environment jsdom

import { within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSeedMod } from '../mods/seeds'
import { mountModSettings } from '../mods/faces/settings'
import { runBoardHistory } from '../mods/faces/settingsHistory'

const mounts: Array<{ dispose: () => void }> = []

afterEach(() => {
  for (const mounted of mounts.splice(0)) mounted.dispose()
  document.body.replaceChildren()
})

function openSheet(accept: () => boolean = () => true) {
  const root = document.createElement('div')
  root.className = 'mod-settings-body'
  root.dataset.modSettingsOpen = 'true'
  document.body.append(root)
  const tried: string[] = []
  mounts.push(mountModSettings<'slider'>({
    root,
    mod: createSeedMod('slider', { createId: (role, ordinal) => `${role}-${ordinal}` }),
    interactive: true,
    commit: (_next, label) => {
      tried.push(label)
      return accept()
    },
  }))
  const press = (name: string) => within(root).getByRole('button', { name }).click()
  const typePrompt = (text: string) => {
    const field = within(root).getByRole('textbox', { name: 'Warmth prompt' })
    field.focus()
    field.prepend(text)
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return field
  }
  return { root, tried, press, typePrompt }
}

describe('unsaved Mod changes', () => {
  it('never saves a later change before an earlier one that is still refused', () => {
    let accepted = false
    const sheet = openSheet(() => accepted)
    sheet.press('More stops')
    sheet.typePrompt('Keep ').blur()
    expect(sheet.tried).toEqual(['Set Mod stops', 'Edit Mod prompt'])

    sheet.tried.length = 0
    sheet.press('Retry')
    expect(sheet.tried).toEqual(['Set Mod stops'])

    sheet.tried.length = 0
    accepted = true
    sheet.press('Retry')
    expect(sheet.tried).toEqual(['Set Mod stops', 'Edit Mod prompt'])
  })

  it('leaves the Board alone on Undo or Redo while two open sheets make the target unclear', () => {
    const [, second] = [openSheet(), openSheet()]
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const actions = { undo: vi.fn(), redo: vi.fn() }
    runBoardHistory('undo', actions)
    runBoardHistory('redo', actions)
    expect(actions.undo).not.toHaveBeenCalled()
    expect(actions.redo).not.toHaveBeenCalled()

    within(second.root).getByRole('button', { name: 'More stops' }).focus()
    runBoardHistory('undo', actions)
    expect(actions.undo).toHaveBeenCalledOnce()
  })
})
