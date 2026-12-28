export const updateWords = {
  offerLabel: 'Update available',
  offerTitle: 'A new Eido is ready',
  offerHint: 'Eido will save your board and restart to install the update.',
  install: 'Update now',
  later: 'Remind me later',
  download: 'Download update',
  recalledTitle: 'This version of Eido is recalled',
  unsupportedTitle: 'This version of Eido is no longer supported',
  recalledReason: 'This release contains critical issues.',
  unsupportedReason: 'This release has reached end-of-support.',
  workSaving: 'Eido is saving your work.',
  workSaved: 'Your work has been safely saved.',
  workMaybeNotSaved: 'Recent work may not be fully saved yet.',
  recalledNext: 'Please update to a safe release.',
  recalledNextWithoutNewer: 'Please visit the download page for a replacement release.',
  unsupportedNext: 'Please update to continue.',
  failedLabel: 'Update could not be completed',
  failedTitle: 'Eido could not update itself',
  failedHint: 'You are still on the version you had. Download it and install it yourself instead.',
  failedRejectedHint:
    'The download did not match the release Eido expected, so it was refused. Download it from the release page instead.',
  failedDismiss: 'Not now',
  workingLabel: 'Update in progress',
  workingTitle: 'Updating Eido',
  readyTitle: 'The update is ready',
  waitsForText: 'Eido will restart when you have sent, saved or cleared the text you typed.',
  unsentInThread: 'Look in a thread of an Ask AI Card.',
  unsentInConversation: 'Look in the Result of a Conversation.',
  waitsForFile: 'Eido will restart when your open file window, backup, restore, import or export has ended.',
  restartNow: 'Restart now',
  unsentTextLabel: 'You typed this but did not send it. Copy it to keep it.',
  nativeUncertainTitle: 'macOS has not finished the Eido update',
  nativeUncertainHint:
    'Keep Eido open. Do not quit or force-quit while the update is in an uncertain state.',
  nativeUncertainKeepOpen: 'Keep Eido open',
} as const

export const updateStageWords = {
  starting: 'Starting',
  downloading: 'Downloading',
  checking: 'Checking',
  saving: 'Saving your work',
  'still-preparing': 'Still preparing',
  restarting: 'Restarting',
} as const

export function updateOfferedLabel(version: string) {
  return `Version ${version} is out.`
}

export function unsentInVersion(number: number) {
  return `Look under v${number} of a Result.`
}

export function updateNotInstalledLabel(version: string) {
  return `Version ${version} was not installed.`
}

export function updateDownloadedLabel(receivedBytes: number, totalBytes?: number) {
  const megabytes = (value: number) => Math.round(value / 1_000_000)
  return totalBytes
    ? `${megabytes(receivedBytes)} MB of ${megabytes(totalBytes)} MB`
    : `${megabytes(receivedBytes)} MB so far`
}
