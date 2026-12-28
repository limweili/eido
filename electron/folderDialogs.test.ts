import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { BaseWindow, MessageBoxOptions } from 'electron'
import { confirmFolderEditing } from './folderDialogs'

const { showMessageBox } = vi.hoisted(() => ({ showMessageBox: vi.fn() }))
vi.mock('electron', () => ({ dialog: { showMessageBox } }))

it('allows edits only from its own button, and names the exact folder', async () => {
  const window = {} as BaseWindow
  const folder = path.resolve('synthetic', 'Notes')
  let shown!: MessageBoxOptions
  const press = (choose: (options: MessageBoxOptions) => number) => {
    showMessageBox.mockImplementationOnce(async (_window, options: MessageBoxOptions) => {
      shown = options
      return { response: choose(options), checkboxChecked: false }
    })
    return confirmFolderEditing(window, folder)
  }
  await expect(press(({ buttons }) => buttons!.indexOf('Allow file edits'))).resolves.toBe(true)
  await expect(press(({ buttons }) => buttons!.indexOf('Cancel'))).resolves.toBe(false)
  await expect(press(({ defaultId }) => defaultId!)).resolves.toBe(false)
  await expect(press(({ cancelId }) => cancelId!)).resolves.toBe(false)
  expect(showMessageBox).toHaveBeenLastCalledWith(window, shown)
  expect(shown.message).toContain('“Notes”')
  expect(shown.detail).toContain(folder)
})
