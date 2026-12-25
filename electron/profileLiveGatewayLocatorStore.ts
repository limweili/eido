import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  unlink,
} from 'node:fs/promises'
import { Data, Effect, Exit } from 'effect'
import { callsFailingAs } from '../src/shared/promiseBoundary'
import type { ProfileInstallation } from './profileInstallation'
import {
  PROFILE_LIVE_GATEWAY_DIRECTORY_MODE,
  PROFILE_LIVE_GATEWAY_LOCATOR_MODE,
  parseProfileLiveGatewayLocator,
  resolveProfileLiveGatewayPaths,
  type ProfileLiveGatewayLocator,
  type ProfileLiveGatewayPlatform,
} from './profileLiveGatewayLocator'

const PROFILE_LIVE_GATEWAY_LOCATOR_MAX_BYTES = 4 * 1024

export type ProfileLiveGatewayLocatorReadResult =
  | Readonly<{ state: 'found'; locator: ProfileLiveGatewayLocator }>
  | Readonly<{
      state: 'absent'
      reason: 'locator-not-found' | 'endpoint-not-found'
    }>
  | Readonly<{ state: 'rejected'; reason: 'locator-rejected' }>

class LiveGatewayLocatorInvalid extends Data.TaggedError('LiveGatewayLocatorInvalid')<{
  cause: unknown
}> {}

class LiveGatewayPermissionsRejected
  extends Data.TaggedError('LiveGatewayPermissionsRejected')<{ cause: Error }> {}

class LiveGatewayPathUnusable extends Data.TaggedError('LiveGatewayPathUnusable')<{
  cause: unknown
}> {}

class LiveGatewayFileFailed extends Data.TaggedError('LiveGatewayFileFailed')<{
  cause: unknown
}> {}

const fileWork = callsFailingAs(LiveGatewayFileFailed)

const resolvePaths = (
  installation: ProfileInstallation,
  platform: ProfileLiveGatewayPlatform,
  generation = '0'.repeat(32),
) => Effect.try({
  try: () => resolveProfileLiveGatewayPaths(installation, platform, generation),
  catch: (cause) => new LiveGatewayPathUnusable({ cause }),
})

const requireOwnerOnlyPath = Effect.fnUntraced(function* (
  candidate: string,
  kind: 'directory' | 'file',
) {
  const status = yield* fileWork(() => lstat(candidate))
  const expectedKind = kind === 'directory' ? status.isDirectory() : status.isFile()
  const effectiveUserId = process.geteuid?.()
  if (!expectedKind
    || effectiveUserId === undefined
    || status.uid !== effectiveUserId
    || (status.mode & 0o077) !== 0
    || (kind === 'directory' && (status.mode & 0o700) !== 0o700)
    || (kind === 'file' && (status.mode & 0o600) !== 0o600)) {
    return yield* new LiveGatewayPermissionsRejected({
      cause: new Error(`Profile Live Gateway ${kind} permissions were rejected`),
    })
  }
})

export const prepareProfileLiveGatewayDirectory = Effect.fnUntraced(function* (
  installation: ProfileInstallation,
  platform: ProfileLiveGatewayPlatform,
) {
  const { profileRoot } = yield* resolvePaths(installation, platform)
  yield* fileWork(() => mkdir(profileRoot, {
    recursive: true,
    mode: PROFILE_LIVE_GATEWAY_DIRECTORY_MODE,
  }))
  if (platform === 'darwin') {
    yield* fileWork(() => chmod(profileRoot, PROFILE_LIVE_GATEWAY_DIRECTORY_MODE))
    yield* requireOwnerOnlyPath(profileRoot, 'directory')
  }
})

const writeNewFile = (filePath: string, text: string) => Effect.acquireUseRelease(
  fileWork(() => open(filePath, 'wx', PROFILE_LIVE_GATEWAY_LOCATOR_MODE)),
  (handle) => Effect.andThen(
    fileWork(() => handle.writeFile(text, 'utf8')),
    fileWork(() => handle.sync()),
  ),
  (handle, exit) => {
    const close = fileWork(() => handle.close())
    return Exit.isSuccess(exit) ? close : Effect.ignore(close)
  },
)

export const publishProfileLiveGatewayLocator = Effect.fnUntraced(function* (
  installation: ProfileInstallation,
  platform: ProfileLiveGatewayPlatform,
  locator: ProfileLiveGatewayLocator,
) {
  const paths = yield* resolvePaths(installation, platform, locator.generation)
  const parsed = parseProfileLiveGatewayLocator(installation, platform, locator)
  if (!parsed) {
    return yield* new LiveGatewayLocatorInvalid({
      cause: new Error('Profile Live Gateway locator is invalid'),
    })
  }
  const checkOwner = platform === 'darwin' ? requireOwnerOnlyPath : () => Effect.void
  yield* checkOwner(paths.profileRoot, 'directory')
  const temporaryPath = `${paths.locatorPath}.${locator.generation}.tmp`
  yield* writeNewFile(temporaryPath, `${JSON.stringify(parsed)}\n`).pipe(
    Effect.andThen(fileWork(() => chmod(temporaryPath, PROFILE_LIVE_GATEWAY_LOCATOR_MODE))),
    Effect.andThen(checkOwner(temporaryPath, 'file')),
    Effect.andThen(fileWork(() => rename(temporaryPath, paths.locatorPath))),
    Effect.andThen(checkOwner(paths.locatorPath, 'file')),
    Effect.onError(() => Effect.ignore(fileWork(() => unlink(temporaryPath)))),
  )
})

const readLocatorFile = Effect.fnUntraced(function* (
  installation: ProfileInstallation,
  platform: ProfileLiveGatewayPlatform,
) {
  const paths = yield* resolvePaths(installation, platform)
  if (platform === 'darwin') {
    yield* requireOwnerOnlyPath(paths.profileRoot, 'directory')
    yield* requireOwnerOnlyPath(paths.locatorPath, 'file')
  }
  const status = yield* fileWork(() => lstat(paths.locatorPath))
  if (!status.isFile() || status.size <= 0 || status.size > PROFILE_LIVE_GATEWAY_LOCATOR_MAX_BYTES) {
    return rejected()
  }
  const json = yield* fileWork(() => readFile(paths.locatorPath, 'utf8'))
  const locator = yield* Effect.try({
    try: () => parseProfileLiveGatewayLocator(installation, platform, JSON.parse(json)),
    catch: (cause) => new LiveGatewayLocatorInvalid({ cause }),
  })
  return locator ? Object.freeze({ state: 'found' as const, locator }) : rejected()
})

export const readProfileLiveGatewayLocator = (
  installation: ProfileInstallation,
  platform: ProfileLiveGatewayPlatform,
): Effect.Effect<ProfileLiveGatewayLocatorReadResult> => (
  readLocatorFile(installation, platform).pipe(
    Effect.catchTags({
      LiveGatewayPathUnusable: () => Effect.succeed(
        platform === 'darwin' ? absent('endpoint-not-found') : rejected(),
      ),
      LiveGatewayFileFailed: ({ cause }) => Effect.succeed(
        isMissingFile(cause) ? absent('locator-not-found') : rejected(),
      ),
      LiveGatewayPermissionsRejected: () => Effect.succeed(rejected()),
      LiveGatewayLocatorInvalid: () => Effect.succeed(rejected()),
    }),
  )
)

export const removeProfileLiveGatewayLocator = Effect.fnUntraced(function* (
  installation: ProfileInstallation,
  platform: ProfileLiveGatewayPlatform,
  generation: string,
) {
  const current = yield* readProfileLiveGatewayLocator(installation, platform)
  if (current.state !== 'found' || current.locator.generation !== generation) return
  const { locatorPath } = yield* resolvePaths(installation, platform, generation)
  yield* fileWork(() => unlink(locatorPath)).pipe(
    Effect.catchIf(({ cause }) => isMissingFile(cause), () => Effect.void),
  )
})

function rejected(): ProfileLiveGatewayLocatorReadResult {
  return Object.freeze({ state: 'rejected' as const, reason: 'locator-rejected' as const })
}

function absent(
  reason: 'locator-not-found' | 'endpoint-not-found',
): ProfileLiveGatewayLocatorReadResult {
  return Object.freeze({ state: 'absent' as const, reason })
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && String(error.code) === 'ENOENT'
}
