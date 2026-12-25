import { Data, Effect } from 'effect'
import type { InstalledProfileShutdownReceipt } from './installedProfileRouter'
import type { UpdateStage } from './updateBridgeContract'
import type { UpdateAttemptStage } from './updateDeviceState'
import { discardStagedUpdate, type StagedUpdate } from './updateDownload'
import type { UpdateQuitClaim } from './updateQuitClaim'

export class UpdateQuitAlreadyStarted extends Data.TaggedError('UpdateQuitAlreadyStarted')<{}> {}
export class UpdateInstallRefused extends Data.TaggedError('UpdateInstallRefused')<{ cause: unknown }> {}
export class UpdateSaveFailed extends Data.TaggedError('UpdateSaveFailed')<{ cause: unknown }> {}
export class UpdateWithdrawn extends Data.TaggedError('UpdateWithdrawn')<{}> {}
export class UpdateInstallerNotStarted extends Data.TaggedError('UpdateInstallerNotStarted')<{
  cause: unknown
}> {}

export type UpdateInstallReport = Readonly<{
  show(stage: UpdateStage): void
  reached(stage: UpdateAttemptStage): void
}>

export type UpdateInstallFailure =
  | UpdateQuitAlreadyStarted
  | UpdateInstallRefused
  | UpdateSaveFailed
  | UpdateWithdrawn
  | UpdateInstallerNotStarted

export type InstallStagedUpdate = (
  staged: StagedUpdate,
  report: UpdateInstallReport,
) => Effect.Effect<void, UpdateInstallFailure>

export function createWindowsUpdateInstall(options: Readonly<{
  quit: UpdateQuitClaim
  saveAndCloseProfile(): Promise<InstalledProfileShutdownReceipt>
  refuseWithdrawn: Effect.Effect<void, UpdateWithdrawn>
  startInstaller(file: string): Effect.Effect<void, UpdateInstallerNotStarted>
  exitForInstaller(): void
}>): InstallStagedUpdate {
  return (staged, report) => Effect.gen(function*() {
    if (!options.quit.take()) return yield* new UpdateQuitAlreadyStarted()
    report.show('saving')
    const receipt = yield* Effect.tryPromise({
      try: () => options.saveAndCloseProfile(),
      catch: (cause) => new UpdateSaveFailed({ cause }),
    })
    if (receipt.state !== 'flushed') {
      return yield* new UpdateSaveFailed({ cause: new Error('The Boards were not saved') })
    }
    report.reached('drained')
    yield* options.refuseWithdrawn
    report.show('restarting')
    yield* options.startInstaller(staged.file)
    report.reached('handoff_started')
    options.exitForInstaller()
  }).pipe(Effect.onError(() => discardStagedUpdate(staged)))
}
