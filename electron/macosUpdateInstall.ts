import { Effect } from 'effect'
import type { InstalledProfileHost } from './installedProfileHost'
import type { InstalledProfileShutdownReceipt } from './installedProfileRouter'
import {
  RendererProfileBarrierRollbackUncertainError,
  type InstalledProfileAgentMutationBarrier,
} from './profileRendererAgentBarrier'
import { serveUpdateToSquirrel, type SquirrelUpdateFeed } from './squirrelUpdateFeed'
import { discardStagedUpdate } from './updateDownload'
import {
  UpdateInstallRefused,
  UpdateQuitAlreadyStarted,
  UpdateSaveFailed,
  type InstallStagedUpdate,
  type UpdateWithdrawn,
} from './updateInstall'
import type { UpdateQuitClaim } from './updateQuitClaim'

export const MACOS_NATIVE_INSTALL_PATIENCE_MS = 120_000

export type NativeUpdaterPort = Readonly<{
  setFeedURL(feed: SquirrelUpdateFeed): void
  checkForUpdates(): void
  quitAndInstall(): void
  on(event: 'update-downloaded' | 'error', listener: (...args: any[]) => void): unknown
  off(event: 'update-downloaded' | 'error', listener: (...args: any[]) => void): unknown
}>

type Checkpoint = InstalledProfileAgentMutationBarrier['checkpoint']
export type MacosUpdateProfile = Readonly<{
  host(): Pick<InstalledProfileHost, 'pauseAgentAdmission' | 'flushForUpdate' | 'shutdownForMacosUpdate'>
  holdRendererChanges(): Promise<InstalledProfileAgentMutationBarrier>
  stopAgentWork(): Promise<void>
}>

export function createMacosUpdateInstall(options: Readonly<{
  quit: UpdateQuitClaim
  profile: MacosUpdateProfile
  nativeUpdater: NativeUpdaterPort
  refuseWithdrawn: Effect.Effect<void, UpdateWithdrawn>
  allowNativeInstall(): boolean
  onInstallUncertain(): void
  patienceMs?: number
}>): InstallStagedUpdate {
  const { quit, nativeUpdater } = options
  return (staged, report) => Effect.gen(function*() {
    if (!quit.take()) return yield* new UpdateQuitAlreadyStarted()
    report.show('saving')
    const stillPreparing = () => report.show('still-preparing')
    yield* Effect.scoped(Effect.gen(function*() {
      const feed = yield* serveUpdateToSquirrel(staged.file)
      yield* pointSquirrelAt(nativeUpdater, feed)
      yield* saveAndCloseProfile(options.profile)
      report.reached('drained')
      yield* options.refuseWithdrawn
      if (!options.allowNativeInstall()) {
        return yield* new UpdateSaveFailed({ cause: new Error('Eido was already closing') })
      }
      yield* Effect.sleep(options.patienceMs ?? MACOS_NATIVE_INSTALL_PATIENCE_MS).pipe(
        Effect.andThen(Effect.sync(stillPreparing)),
        Effect.forkScoped,
      )
      yield* prepareWithSquirrel(nativeUpdater, stillPreparing)
    }))
    report.reached('staged')
    report.reached('handoff_started')
    report.show('restarting')
    const refused = () => {
      stillPreparing()
      options.onInstallUncertain()
    }
    nativeUpdater.on('error', refused)
    try {
      nativeUpdater.quitAndInstall()
    } catch {
      refused()
    }
  }).pipe(
    Effect.onError(() => discardStagedUpdate(staged)),
    Effect.tapErrorTag('UpdateInstallRefused', () => Effect.sync(quit.release)),
  )
}

const saveAndCloseProfile = Effect.fnUntraced(function*(profile: MacosUpdateProfile) {
  const refused = (cause: unknown) => new UpdateInstallRefused({ cause })
  const failed = (cause: unknown) => new UpdateSaveFailed({ cause })

  const host = yield* Effect.try({ try: () => profile.host(), catch: refused })
  const resumeAgents = yield* Effect.tryPromise({ try: () => host.pauseAgentAdmission(), catch: refused })
  const renderer = yield* Effect.tryPromise({
    try: () => profile.holdRendererChanges(),
    catch: (cause) => cause instanceof RendererProfileBarrierRollbackUncertainError
      ? failed(cause)
      : refused(cause),
  }).pipe(Effect.tapErrorTag('UpdateInstallRefused', () => Effect.sync(resumeAgents)))

  yield* Effect.tryPromise({
    try: async () => {
      requireSaved(await host.flushForUpdate(nativeCheckpoint(renderer.checkpoint)), renderer.checkpoint)
      const last = await renderer.sealForTerminalDrain()
      await profile.stopAgentWork()
      requireSaved(await host.shutdownForMacosUpdate(nativeCheckpoint(last)), last)
    },
    catch: failed,
  })
})

const nativeCheckpoint = ({ nativeGeneration, revision }: Checkpoint) =>
  Object.freeze({ nativeGeneration, revision })

function requireSaved(receipt: InstalledProfileShutdownReceipt, checkpoint: Checkpoint): void {
  if (receipt.state !== 'flushed'
    || receipt.generation !== checkpoint.nativeGeneration
    || receipt.revision !== checkpoint.revision) {
    throw new Error('The saved Boards do not match the last change in the window')
  }
}

const pointSquirrelAt = (nativeUpdater: NativeUpdaterPort, feed: SquirrelUpdateFeed) => Effect.try({
  try: () => {
    let refusal: unknown
    const onError = (error: unknown) => { refusal ??= error }
    nativeUpdater.on('error', onError)
    try {
      nativeUpdater.setFeedURL(feed)
    } finally {
      nativeUpdater.off('error', onError)
    }
    if (refusal) throw refusal
  },
  catch: (cause) => new UpdateInstallRefused({ cause }),
})

const prepareWithSquirrel = (nativeUpdater: NativeUpdaterPort, stillPreparing: () => void) =>
  Effect.callback<void>((resume) => {
    const ready = () => {
      nativeUpdater.off('update-downloaded', ready)
      nativeUpdater.off('error', stillPreparing)
      resume(Effect.void)
    }
    nativeUpdater.on('update-downloaded', ready)
    nativeUpdater.on('error', stillPreparing)
    try {
      nativeUpdater.checkForUpdates()
    } catch {
      stillPreparing()
    }
  })
