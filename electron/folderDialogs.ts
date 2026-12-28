import path from 'node:path'
import { dialog, type BaseWindow } from 'electron'

export async function confirmFolderEditing(window: BaseWindow, folder: string): Promise<boolean> {
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    buttons: ['Cancel', 'Allow file edits'],
    defaultId: 0,
    cancelId: 0,
    message: 'Allow agents on this Board to edit files in “' + path.basename(folder) + '”?',
    detail: 'All agents on this Board can then change and delete files in this folder.\n\n' + folder,
  })
  return response === 1
}
