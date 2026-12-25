import { Cause, Effect, Exit, Schedule, Semaphore, type Fiber } from 'effect'
import type { InstalledProfileShutdownReceipt } from './installedProfileRouter'
import {
  createMacosUpdateInstall,
  type MacosUpdateProfile,
  type NativeUpdaterPort,
} from './macosUpdateInstall'
import {
  UPDATE_BRIDGE_CHANNEL,
  type UpdateAction,
  type UpdateSurface,
  type UpdateSurfaceMessage,
} from './updateBridgeContract'
import {
  assertTrustedUpdateAction,
  type RendererBridgeEvent,
  type RendererBridgeWebContents,
} from './security'
import { createUpdateDeviceState } from './updateDeviceState'
import {
  checkForUpdate,
  UpdateNotConfirmed,
  type AvailableUpdate,
  type UpdateCheck,
} from './updateDiscovery'
import {
  discardStagedUpdate,
  downloadVerifiedUpdate,
  sweepStagedUpdates,
  UPDATE_DOWNLOAD_TIMEOUT_MS,
} from './updateDownload'
import { createUpdateFeedFetcher, UPDATE_INSTALLER_MAX_BYTES } from './updateEndpoints'
import { compareUpdateVersions, type UpdatePlatform } from './updateFeed'
import {
  createWindowsUpdateInstall,
  UpdateQuitAlreadyStarted,
  UpdateWithdrawn,
  type UpdateInstallerNotStarted,
} from './updateInstall'
import { createUpdateLog } from './updateLog'
import { createUpdateQuitClaim } from './updateQuitClaim'
import { startWindowsInstaller } from './windowsUpdateInstaller'

export const UPDATE_INITIAL_CHECK_DELAY_MS = 20_000
export const UPDATE_RECHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
export const UPDATE_PROGRESS_MIN_INTERVAL_MS = 150
export const UPDATE_FEED_TRUSTED_WITHOUT_NETWORK_MS = 10 * 60 * 1000
const WINDOW_ANSWERS_AT_ONCE_MS = 2_000
const LATE_RESTARTS_BEFORE_LETTING_GO = 3

type WindowAnswer = Extract<UpdateAction, 'restart' | 'ask-again'>
type AcceptedCheck = Exclude<UpdateCheck, { outcome: 'unreachable' | 'refused' }>
type RunningUpdate = {
  update: AvailableUpdate
  confirmedAt?: Clocks
  withdrawnBy?: AcceptedCheck
  fiber?: Fiber.Fiber<void>
}

export type InstalledUpdater = Readonly<{
  deferQuit(): boolean
  mustStayOpen(): boolean
  stop(): void
}>

export type InstalledUpdaterOptions = Readonly<{
  ipc: Readonly<{
    handle(channel: string, listener: (event: RendererBridgeEvent, ...args: unknown[]) => unknown): void
    removeHandler(channel: string): void
  }>
  contents: RendererBridgeWebContents & Readonly<{
    send(channel: string, message: UpdateSurfaceMessage): void
    isDestroyed(): boolean
  }>
  processPlatform: string
  currentVersion: string
  userDataRoot: string
  windowDecidesRestart?: boolean
  quitStarted(): boolean
  requestQuit(): void
  commitQuit(): void
  exitForInstaller(): void
  saveAndCloseProfile(): Promise<InstalledProfileShutdownReceipt>
  macosProfile: MacosUpdateProfile
  nativeUpdater: NativeUpdaterPort & Readonly<{
    on(event: 'before-quit-for-update', listener: () => void): unknown
  }>
  openDownloadPage(url: string): void
  tellInstallFailed(version: string): boolean
  tellNativeInstallUncertain(): void
  restartAfterFailure(error: Error): void
  fetchImpl?: typeof fetch
  publicKeyHex?: string
  startInstaller?: (file: string) => Effect.Effect<void, UpdateInstallerNotStarted>
  initialCheckDelayMs?: number
  recheckIntervalMs?: number
}>

export function startInstalledUpdater(options: InstalledUpdaterOptions): InstalledUpdater | undefined {
  const platform = updatePlatformFor(options.processPlatform)
  if (!platform) return undefined

  const log = createUpdateLog(options.userDataRoot)
  const state = createUpdateDeviceState({ userDataRoot: options.userDataRoot, log })
  const quit = createUpdateQuitClaim(options)
  const fetchImpl = options.fetchImpl ?? fetch
  const fetchAsset = createUpdateFeedFetcher({ fetchImpl })
  const fetchFile = createUpdateFeedFetcher({
    fetchImpl,
    maxBytes: UPDATE_INSTALLER_MAX_BYTES,
    timeoutMs: UPDATE_DOWNLOAD_TIMEOUT_MS,
  })

  const answeredVersions = new Set<string>()
  let revision = 0
  let surface: UpdateSurface = { kind: 'none' }
  let offered: AvailableUpdate | undefined
  let downloadPageUrl: string | undefined
  let halted = false
  let nativeInstallAllowed = false
  let running: RunningUpdate | undefined
  let hearWindow: ((action: WindowAnswer) => void) | undefined

  const show = (next: UpdateSurface): void => {
    surface = next
    revision += 1
    if (!options.contents.isDestroyed()) {
      options.contents.send(UPDATE_BRIDGE_CHANNEL, { revision, surface })
    }
  }

  const showOffer = (): void =>
    show(offered ? { kind: 'offer', version: offered.version } : { kind: 'none' })

  const setOffer = (update: AvailableUpdate | undefined): void => {
    offered = update
    if (update) downloadPageUrl = update.downloadPageUrl
  }

  const lookAtFeed = Effect.suspend(() => checkForUpdate({
    fetchAsset,
    currentVersion: options.currentVersion,
    platform,
    publicKeyHex: options.publicKeyHex,
    state,
    log,
  }))
  const oneCheckAtATime = Semaphore.makeUnsafe(1)
  const refuseWithdrawn = oneCheckAtATime.withPermits(1)(Effect.suspend(() =>
    running?.withdrawnBy ? Effect.fail(new UpdateWithdrawn()) : Effect.void))

  const installStaged = platform === 'win32-x64'
    ? createWindowsUpdateInstall({
        quit,
        saveAndCloseProfile: options.saveAndCloseProfile,
        refuseWithdrawn,
        startInstaller: options.startInstaller ?? startWindowsInstaller,
        exitForInstaller: options.exitForInstaller,
      })
    : createMacosUpdateInstall({
        quit,
        profile: options.macosProfile,
        nativeUpdater: options.nativeUpdater,
        refuseWithdrawn,
        allowNativeInstall() {
          nativeInstallAllowed = !options.quitStarted()
          return nativeInstallAllowed
        },
        onInstallUncertain: options.tellNativeInstallUncertain,
      })
  if (platform === 'darwin-arm64') {
    options.nativeUpdater.on('before-quit-for-update', () => {
      if (quit.isTaken()) options.commitQuit()
    })
  }

  const showDownload = (version: string) => {
    let shownAt = 0
    return (receivedBytes: number, totalBytes?: number): void => {
      const now = Date.now()
      if (receivedBytes !== totalBytes && now - shownAt < UPDATE_PROGRESS_MIN_INTERVAL_MS) return
      shownAt = now
      show({
        kind: 'working',
        version,
        stage: 'downloading',
        receivedBytes,
        ...(totalBytes === undefined ? {} : { totalBytes }),
      })
    }
  }

  const waitForWindow = (update: AvailableUpdate) => Effect.callback<WindowAnswer>((resume) => {
    hearWindow = (action) => {
      hearWindow = undefined
      resume(Effect.succeed(action))
    }
    show({ kind: 'ready', version: update.version })
    return Effect.sync(() => { hearWindow = undefined })
  })

  const waitUntilConfirmed = Effect.fnUntraced(function*(mine: RunningUpdate) {
    const { update } = mine
    state.clearAttempt()
    let checkedAt = mine.confirmedAt
    let lateRestarts = 0
    while (true) {
      if (elapsedSince(checkedAt) >= WINDOW_ANSWERS_AT_ONCE_MS) {
        show({ kind: 'working', version: update.version, stage: 'checking' })
        const check = yield* lookAtFeed
        if (options.quitStarted()) return yield* new UpdateQuitAlreadyStarted()
        checkedAt = readClocks()
        if (offersSame(check, update)) mine.confirmedAt = checkedAt
        else if (check.outcome !== 'unreachable'
          || elapsedSince(mine.confirmedAt) > UPDATE_FEED_TRUSTED_WITHOUT_NETWORK_MS) return check
      }
      const answered = yield* waitForWindow(update)
      if (answered === 'ask-again') lateRestarts = 0
      else if (elapsedSince(checkedAt) < WINDOW_ANSWERS_AT_ONCE_MS) return undefined
      else if (++lateRestarts === LATE_RESTARTS_BEFORE_LETTING_GO) return { outcome: 'window-too-slow' } as const
    }
  })

  const dropUpdate = Effect.fnUntraced(function*(
    version: string,
    check: UpdateCheck | Readonly<{ outcome: 'window-too-slow' }>,
  ) {
    state.clearAttempt()
    if (check.outcome === 'halted') return yield* Effect.promise(() => halt(check))
    answeredVersions.delete(version)
    setOffer(check.outcome === 'available' ? check.update : undefined)
    showOffer()
  })

  const install = Effect.fnUntraced(function*(mine: RunningUpdate) {
    const { version } = mine.update
    show({ kind: 'working', version, stage: 'starting' })
    const check = yield* lookAtFeed
    if (options.quitStarted()) return yield* new UpdateQuitAlreadyStarted()
    if (check.outcome === 'unreachable' || check.outcome === 'refused') {
      return yield* new UpdateNotConfirmed({ outcome: check.outcome })
    }
    if (check.outcome !== 'available' || check.update.version !== version) {
      return yield* dropUpdate(version, check)
    }
    const { update } = check
    mine.update = update
    mine.confirmedAt = readClocks()
    const report = {
      show: (stage: Extract<UpdateSurface, { kind: 'working' }>['stage']) =>
        show({ kind: 'working', version, stage }),
      reached: (stage: Parameters<typeof state.recordAttempt>[0]['stage']) =>
        state.recordAttempt({ version, stage, downloadPageUrl: update.downloadPageUrl }),
    }
    report.reached('accepted')
    const staged = yield* downloadVerifiedUpdate({
      update,
      fetchFile,
      userDataRoot: options.userDataRoot,
      onProgress: showDownload(version),
      onDownloaded() {
        report.reached('downloaded')
        report.show('checking')
      },
    })
    if (options.windowDecidesRestart && !options.quitStarted()) {
      const changed = yield* waitUntilConfirmed(mine).pipe(Effect.onExit((exit) =>
        Exit.isSuccess(exit) && !exit.value ? Effect.void : discardStagedUpdate(staged)))
      if (changed) {
        log(`EIDO_UPDATE_DROPPED_AFTER_WAIT: ${changed.outcome}`)
        return yield* dropUpdate(version, changed)
      }
    }
    report.reached('verified')
    yield* installStaged(staged, report)
  }, (work, mine) => work.pipe(Effect.catchCause((cause) => {
    if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
    if (mine.withdrawnBy && !quit.isTaken() && !options.quitStarted()) {
      return dropUpdate(mine.update.version, mine.withdrawnBy)
    }
    return Effect.sync(() => explainFailure(mine, Cause.squash(cause)))
  })))

  const explainFailure = ({ update: { version }, withdrawnBy }: RunningUpdate, error: unknown): void => {
    const name = error instanceof Error ? error.name : 'unknown'
    log(`EIDO_UPDATE_NOT_INSTALLED: ${name}`)
    state.clearAttempt()
    if (name === 'UpdateQuitAlreadyStarted') return
    if (!quit.isTaken()) {
      show({ kind: 'failed', version, rejected: name === 'UpdateFileRejected' })
      return
    }
    if (!withdrawnBy && options.tellInstallFailed(version) && downloadPageUrl) {
      options.openDownloadPage(downloadPageUrl)
    }
    options.restartAfterFailure(error instanceof Error ? error : new Error('The update could not be installed'))
  }

  const isBusy = () => halted || (running !== undefined && !hearWindow) || quit.isTaken() || options.quitStarted()

  const letGoOfRunningUpdate = (): void => {
    if (!running) return
    const { update, fiber } = running
    running = undefined
    answeredVersions.delete(update.version)
    state.clearAttempt()
    fiber?.interruptUnsafe()
  }

  const halt = async (check: Extract<UpdateCheck, { outcome: 'halted' }>): Promise<void> => {
    halted = true
    downloadPageUrl = check.recall.downloadPageUrl
    const recall = {
      kind: 'halted',
      reason: check.recall.kind,
      hasNewerVersion: check.hasNewerVersion,
    } as const
    show({ ...recall, saved: 'saving' })
    const saved = await options.saveAndCloseProfile().then(({ state }) => state === 'flushed', () => false)
    if (!saved) log('EIDO_UPDATE_RECALL_NOT_SAVED')
    show({ ...recall, saved })
  }

  const checkOnce = Effect.gen(function*() {
    if (isBusy()) return
    const check = yield* lookAtFeed
    if (halted || check.outcome === 'unreachable' || check.outcome === 'refused') return
    if (running && offersSame(check, running.update)) {
      running.confirmedAt = readClocks()
      return
    }
    if (running && quit.isTaken()) {
      running.withdrawnBy = check
      return
    }
    if (quit.isTaken() || options.quitStarted()) return
    const dropped = running !== undefined
    letGoOfRunningUpdate()
    if (check.outcome === 'halted') return yield* Effect.promise(() => halt(check))
    const update = check.outcome === 'available' ? check.update : undefined
    const before = offered?.version
    const mayOffer = update && !answeredVersions.has(update.version) && state.mayOffer(update.version)
    setOffer(mayOffer ? update : undefined)
    if ((dropped || offered?.version !== before) && surface.kind !== 'failed') showOffer()
  }).pipe(oneCheckAtATime.withPermits(1), Effect.catchDefect((defect) => Effect.sync(() => {
    log(`EIDO_UPDATE_CHECK_FAILED: ${defect instanceof Error ? defect.name : 'unknown'}`)
  })))

  const answer = (action: UpdateAction): void => {
    if (action === 'restart' || action === 'ask-again') return hearWindow?.(action)
    if (action === 'download' && (surface.kind === 'failed' || surface.kind === 'halted')) {
      if (downloadPageUrl) options.openDownloadPage(downloadPageUrl)
      if (surface.kind === 'halted') return
      if (offered) answeredVersions.add(offered.version)
      offered = undefined
      state.clearAttempt()
      show({ kind: 'none' })
    } else if (action === 'dismiss' && surface.kind === 'failed') {
      state.clearAttempt()
      showOffer()
    } else if ((action === 'later' || action === 'install') && surface.kind === 'offer' && offered && !isBusy()) {
      const update = offered
      offered = undefined
      answeredVersions.add(update.version)
      if (action === 'later') {
        state.deferOffer(update.version)
        show({ kind: 'none' })
        return
      }
      const mine: RunningUpdate = { update }
      running = mine
      mine.fiber = Effect.runFork(install(mine))
      mine.fiber.addObserver(() => { if (running === mine) running = undefined })
    }
  }

  const previous = state.readAttempt()
  if (previous && compareUpdateVersions(options.currentVersion, previous.version) === 'upgrade') {
    log(`EIDO_UPDATE_DID_NOT_COMPLETE: stopped at ${previous.stage} for ${previous.version}`)
    downloadPageUrl = previous.downloadPageUrl
    show({ kind: 'failed', version: previous.version, rejected: false })
  } else if (previous) {
    log(`EIDO_UPDATE_COMPLETED: now running ${options.currentVersion}`)
    state.clearAttempt()
  }
  void sweepStagedUpdates(options.userDataRoot, log)

  options.ipc.handle(UPDATE_BRIDGE_CHANNEL, (event, ...args): UpdateSurfaceMessage => {
    answer(assertTrustedUpdateAction(event, options.contents, args))
    return { revision, surface }
  })
  const checking = Effect.runFork(
    Effect.sleep(options.initialCheckDelayMs ?? UPDATE_INITIAL_CHECK_DELAY_MS).pipe(
      Effect.andThen(checkOnce.pipe(Effect.repeat(Schedule.spaced(
        options.recheckIntervalMs ?? UPDATE_RECHECK_INTERVAL_MS,
      )))),
    ),
  )

  return Object.freeze({
    deferQuit: quit.deferQuit,
    mustStayOpen: () => nativeInstallAllowed,
    stop() {
      checking.interruptUnsafe()
      if (!quit.isTaken()) letGoOfRunningUpdate()
      options.ipc.removeHandler(UPDATE_BRIDGE_CHANNEL)
    },
  })
}

function offersSame(check: UpdateCheck, { version, file }: AvailableUpdate): boolean {
  return check.outcome === 'available'
    && check.update.version === version
    && check.update.file.sha256 === file.sha256
}

type Clocks = Readonly<{ wall: number; steady: number }>
const readClocks = (): Clocks => ({ wall: Date.now(), steady: performance.now() })

function elapsedSince(at: Clocks | undefined): number {
  if (!at) return Infinity
  const now = readClocks()
  return Math.max(now.wall - at.wall, now.steady - at.steady)
}

function updatePlatformFor(processPlatform: string): UpdatePlatform | undefined {
  if (processPlatform === 'win32') return 'win32-x64'
  return processPlatform === 'darwin' ? 'darwin-arm64' : undefined
}
