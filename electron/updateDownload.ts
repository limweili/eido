import { Data, Effect, Exit } from 'effect'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { callsFailingAs } from '../src/shared/promiseBoundary'
import type { AvailableUpdate } from './updateDiscovery'
import type { UpdateDownloadProgress, UpdateFeedFetcher } from './updateEndpoints'
import type { UpdateLog } from './updateLog'

export const UPDATE_DOWNLOAD_TIMEOUT_MS = 60 * 60 * 1000
export const UPDATE_STAGE_DIRECTORY_NAME = 'pending-update'
const OWNED_STAGE_NAME = /^pending-update(?:-dmg)?(?:[-.].*)?$/

class UpdateDownloadFailed extends Data.TaggedError('UpdateDownloadFailed')<{}> {}
export class UpdateFileRejected extends Data.TaggedError('UpdateFileRejected')<{}> {}
class UpdateFileNotStored extends Data.TaggedError('UpdateFileNotStored')<{ cause: unknown }> {}

export type StagedUpdate = Readonly<{ file: string; directory: string }>

export const downloadVerifiedUpdate = Effect.fnUntraced(function*(options: Readonly<{
  update: AvailableUpdate
  fetchFile: UpdateFeedFetcher
  userDataRoot: string
  onProgress: UpdateDownloadProgress
  onDownloaded: () => void
}>) {
  const { file } = options.update
  const downloaded = yield* Effect.promise(
    (signal) => options.fetchFile(file.artifactName, options.onProgress, signal),
  )
  if (!downloaded.ok) return yield* new UpdateDownloadFailed()
  options.onDownloaded()

  const directory = path.join(
    options.userDataRoot,
    `${UPDATE_STAGE_DIRECTORY_NAME}-${randomBytes(8).toString('hex')}`,
  )
  const staged: StagedUpdate = { file: path.join(directory, file.artifactName), directory }
  const partial = `${staged.file}.partial`
  return yield* Effect.gen(function*() {
    yield* storing(async (signal) => {
      await mkdir(directory, { mode: 0o700 })
      await writeFile(partial, downloaded.bytes, { flag: 'wx', mode: 0o600, signal })
    })
    const actual = yield* storing((signal) => digestFile(partial, signal))
    if (actual.sha256 !== file.sha256
      || ('sha512' in file && (actual.sha512 !== file.sha512 || actual.bytes !== file.bytes))) {
      return yield* new UpdateFileRejected()
    }
    yield* storing(() => rename(partial, staged.file))
    return staged
  }).pipe(
    Effect.onExit((exit) => Exit.isSuccess(exit) ? Effect.void : discardStagedUpdate(staged)),
  )
})

export const discardStagedUpdate = ({ directory }: StagedUpdate) =>
  Effect.promise(() => removeStage(directory))

export async function sweepStagedUpdates(userDataRoot: string, log: UpdateLog): Promise<void> {
  const entries = await readdir(userDataRoot).catch(() => [])
  const removed = await Promise.all(entries
    .filter((name) => OWNED_STAGE_NAME.test(name))
    .map((name) => removeStage(path.join(userDataRoot, name))))
  if (removed.includes(false)) log('EIDO_UPDATE_STAGE_LEFT_FOR_NEXT_LAUNCH')
}

const removeStage = (directory: string): Promise<boolean> =>
  rm(directory, { recursive: true, force: true, maxRetries: 3 }).then(() => true, () => false)

const storing = callsFailingAs(UpdateFileNotStored)

async function digestFile(file: string, signal: AbortSignal) {
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  let bytes = 0
  await pipeline(createReadStream(file), async (chunks) => {
    for await (const chunk of chunks as AsyncIterable<Buffer>) {
      sha256.update(chunk)
      sha512.update(chunk)
      bytes += chunk.byteLength
    }
  }, { signal })
  return { sha256: sha256.digest('hex'), sha512: sha512.digest('base64'), bytes }
}
