import type { CardAsset } from '../../graph/types'
import {
  mergeGuiProfileProjectionFromLogical,
  type ProfileGuiProjectionDependencies,
} from '../profileGuiProjection'
import { hydrateProfileLogicalDocument, projectProfileSnapshot } from '../profileLogicalProjection'
import type { ProfileSnapshot } from '../profileServiceContract'

export function mergeGuiProfileSnapshot(
  current: ProfileSnapshot,
  candidate: unknown,
  dependencies: ProfileGuiProjectionDependencies,
) {
  const assets = new Map<string, CardAsset>()
  const projectAsset: ProfileGuiProjectionDependencies['projectAsset'] = (asset) => {
    assets.set(asset.id, asset)
    return dependencies.projectAsset(asset)
  }
  const { logicalDocument } = mergeGuiProfileProjectionFromLogical(
    projectProfileSnapshot({ ...current, recoveryPoints: [] }, projectAsset),
    candidate,
    { ...dependencies, projectAsset },
  )
  const snapshot = hydrateProfileLogicalDocument(logicalDocument, ({ id }) => assets.get(id)!)
  return { logicalDocument, snapshot: { ...snapshot, recoveryPoints: current.recoveryPoints } }
}
