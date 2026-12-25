import { dialog } from 'electron'
import { updateNotInstalledLabel, updateWords } from '../src/shared/updateWords'

export function showUpdateNotInstalled(version: string): boolean {
  try {
    return dialog.showMessageBoxSync({
      type: 'warning',
      buttons: [updateWords.download, updateWords.failedDismiss],
      defaultId: 0,
      cancelId: 1,
      title: updateWords.failedTitle,
      message: updateWords.failedTitle,
      detail: `${updateNotInstalledLabel(version)} ${updateWords.failedHint}`,
    }) === 0
  } catch (error) {
    console.error('EIDO_UPDATE_DIALOG_UNAVAILABLE:', error)
    return false
  }
}

export function showNativeUpdateUncertain(): void {
  dialog.showMessageBox({
    type: 'warning',
    buttons: [updateWords.nativeUncertainKeepOpen],
    message: updateWords.nativeUncertainTitle,
    detail: updateWords.nativeUncertainHint,
  }).catch((error: unknown) => console.error('EIDO_UPDATE_DIALOG_UNAVAILABLE:', error))
}
