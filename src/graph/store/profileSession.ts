import { isProfileIntentActorId } from '../../persistence/profileIntentActor'
import type { Card, CardAuthorship, SavedBoard } from '../types'
import { getActorId } from '../commitFunnel'
import { withRunsLeftRunningEnded } from './endedRuns'
import type {
  ProfileRendererPersistence,
  ProfileRendererPersistenceSelection,
} from '../profileRendererPersistence'
import type { ProfileModOriginCompanion } from '../profileModOrigins'
import { sessionModOrigins, stagedModOrigins, shared } from './sharedState'

export function rendererRequestsPackagedProfile(): boolean {
  return typeof window !== 'undefined' && window.eidoDesktop === true
}

export function currentPersistenceKind(): ProfileRendererPersistenceSelection['kind'] {
  return shared.configuredPersistenceSelection?.kind
    ?? (rendererRequestsPackagedProfile() ? 'packaged-profile' : 'browser-development')
}

export function packagedProfilePersistence(): ProfileRendererPersistence | undefined {
  return shared.configuredPersistenceSelection?.kind === 'packaged-profile'
    ? shared.configuredPersistenceSelection.persistence
    : undefined
}

export function closedBoard(ideaId: string | null): SavedBoard | undefined {
  const board = ideaId === null ? undefined : packagedProfilePersistence()?.getCachedBoards?.()[ideaId]
  return board && withRunsLeftRunningEnded(board)
}

export function requirePackagedProfilePersistence(): ProfileRendererPersistence {
  const persistence = packagedProfilePersistence()
  if (!persistence) throw new Error('Packaged Profile persistence is not configured')
  return persistence
}

export function installPackagedIntentActorId(candidate: string): void {
  if (!isProfileIntentActorId(candidate)) {
    throw new Error('Packaged Profile Intent actor identity is invalid')
  }
  if (shared.packagedIntentActorId !== undefined && shared.packagedIntentActorId !== candidate) {
    throw new Error('Packaged Profile Intent actor identity changed')
  }
  shared.packagedIntentActorId ??= candidate
}

export function requirePackagedIntentActorId(): string {
  if (!shared.packagedIntentActorId) {
    throw new Error('Packaged Profile Intent actor identity is unavailable')
  }
  return shared.packagedIntentActorId
}

export function rendererUserCardAuthorship(): CardAuthorship {
  return {
    kind: 'user',
    client: currentPersistenceKind() === 'packaged-profile'
      ? 'eido-desktop'
      : 'eido-browser-development',
    sessionId: packagedProfilePersistence() ? requirePackagedIntentActorId() : getActorId(),
  }
}

export function stageProfileModOrigin(cardId: string, companion: ProfileModOriginCompanion): void {
  sessionModOrigins.set(cardId, companion.origin)
  stagedModOrigins.set(cardId, companion.origin)
}

export function stageKnownOriginsIntroducedBetween(before: readonly Card[], after: readonly Card[]): void {
  if (!packagedProfilePersistence()) return
  const beforeIds = new Set(before.flatMap((card) => card.modV2 ? [card.id] : []))
  for (const card of after) {
    if (!card.modV2 || beforeIds.has(card.id)) continue
    const origin = sessionModOrigins.get(card.id)
    if (origin) stagedModOrigins.set(card.id, origin)
  }
}
