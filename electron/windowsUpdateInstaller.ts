import { Effect } from 'effect'
import { spawn } from 'node:child_process'
import { UpdateInstallerNotStarted } from './updateInstall'

export const startWindowsInstaller = (file: string) =>
  Effect.callback<void, UpdateInstallerNotStarted>((resume) => {
    const refused = (cause: unknown) => resume(Effect.fail(new UpdateInstallerNotStarted({ cause })))
    try {
      const installer = spawn(file, ['/S', '--updated', '--force-run'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      installer.once('error', refused)
      installer.once('spawn', () => {
        installer.unref()
        resume(Effect.void)
      })
    } catch (cause) {
      refused(cause)
    }
  })
