import { Data, Effect } from 'effect'
import type { UpdateDeviceState, UpdateRecall } from './updateDeviceState'
import {
  UPDATE_MANIFEST_ASSET_NAME,
  UPDATE_MANIFEST_CHECKSUM_ASSET_NAME,
  UPDATE_MANIFEST_SIGNATURE_ASSET_NAME,
  type UpdateFeedFetcher,
} from './updateEndpoints'
import {
  compareUpdateVersions,
  verifyUpdateFeed,
  type UpdateArchiveArtifact,
  type UpdateManifestArtifact,
  type UpdatePlatform,
} from './updateFeed'
import type { UpdateLog } from './updateLog'

export class UpdateNotConfirmed extends Data.TaggedError('UpdateNotConfirmed')<{
  outcome: UpdateCheck['outcome']
}> {}

export type AvailableUpdate = Readonly<{
  version: string
  downloadPageUrl: string
  file: UpdateManifestArtifact | UpdateArchiveArtifact
}>

export type UpdateCheck =
  | Readonly<{ outcome: 'available'; update: AvailableUpdate }>
  | Readonly<{ outcome: 'halted'; recall: UpdateRecall; hasNewerVersion: boolean }>
  | Readonly<{ outcome: 'nothing-to-install' }>
  | Readonly<{ outcome: 'unreachable' }>
  | Readonly<{ outcome: 'refused'; reason: string }>

export type UpdateDiscoveryOptions = Readonly<{
  fetchAsset: UpdateFeedFetcher
  currentVersion: string
  platform: UpdatePlatform
  publicKeyHex?: string
  state: UpdateDeviceState
  log: UpdateLog
}>

export const checkForUpdate = Effect.fnUntraced(function*(options: UpdateDiscoveryOptions) {
  const [manifest, signature, checksum] = yield* Effect.all([
    fetchFeedAsset(options.fetchAsset, UPDATE_MANIFEST_ASSET_NAME),
    fetchFeedAsset(options.fetchAsset, UPDATE_MANIFEST_SIGNATURE_ASSET_NAME),
    fetchFeedAsset(options.fetchAsset, UPDATE_MANIFEST_CHECKSUM_ASSET_NAME),
  ], { concurrency: 'unbounded' })
  const fetched = manifest.ok && signature.ok && checksum.ok
    ? { manifest: manifest.bytes, signature: signature.bytes, checksum: checksum.bytes }
    : undefined
  return decideUpdate(options, fetched)
})

const fetchFeedAsset = (fetchAsset: UpdateFeedFetcher, name: string) =>
  Effect.promise((signal) => fetchAsset(name, undefined, signal))

export function decideUpdate(
  { currentVersion, platform, publicKeyHex, state, log }: UpdateDiscoveryOptions,
  fetched: Readonly<{ manifest: Uint8Array; signature: Uint8Array; checksum: Uint8Array }> | undefined,
): UpdateCheck {
  const isNewer = (version: string | undefined) => version !== undefined
    && compareUpdateVersions(currentVersion, version) === 'upgrade'
  const halted = (recall: UpdateRecall): UpdateCheck => ({
    outcome: 'halted',
    recall,
    hasNewerVersion: isNewer(recall.latestVersion),
  })
  const unlessRecalled = (check: UpdateCheck): UpdateCheck => {
    const recall = state.readRecall(currentVersion)
    return recall ? halted(recall) : check
  }
  const refuse = (reason: string): UpdateCheck => {
    log(`EIDO_UPDATE_FEED_REFUSED: ${reason}`)
    return unlessRecalled({ outcome: 'refused', reason })
  }

  const nothingToInstall = (reason: string): UpdateCheck => {
    log(`EIDO_UPDATE_FEED_REFUSED: ${reason}`)
    return { outcome: 'nothing-to-install' }
  }

  if (!fetched) return unlessRecalled({ outcome: 'unreachable' })
  const verified = verifyUpdateFeed({
    manifestBytes: fetched.manifest,
    signatureText: new TextDecoder().decode(fetched.signature),
    checksumText: new TextDecoder().decode(fetched.checksum),
    publicKeyHex,
  })
  if (!verified.ok) return refuse(verified.reason)
  const { manifest } = verified
  if (!state.acceptPublishedAt(manifest.publishedAt)) return refuse('manifest-stale')

  const recalled = manifest.blockedVersions?.includes(currentVersion)
  if (recalled || isNewer(manifest.minSupportedVersion)) {
    const recall: UpdateRecall = {
      kind: recalled ? 'recalled' : 'unsupported-floor',
      runningVersion: currentVersion,
      latestVersion: manifest.version,
      downloadPageUrl: manifest.downloadPageUrl,
    }
    state.recordRecall(recall)
    log(`EIDO_UPDATE_FEED_HALTED: ${recall.kind} ${currentVersion}`)
    return halted(recall)
  }
  state.clearRecall()

  const comparison = compareUpdateVersions(currentVersion, manifest.version)
  if (comparison === 'same') return { outcome: 'nothing-to-install' }
  if (comparison !== 'upgrade') return nothingToInstall(`version-${comparison}`)
  if (manifest.blockedVersions?.includes(manifest.version)) return nothingToInstall('version-blocked')
  const target = manifest.platforms[platform]
  const file = platform === 'darwin-arm64' ? target.updateArtifact : target
  if (!file) return nothingToInstall('macos-update-archive-missing')
  return {
    outcome: 'available',
    update: { version: manifest.version, downloadPageUrl: manifest.downloadPageUrl, file },
  }
}
