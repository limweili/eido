import { isProfileReviewExecution } from '../shared/profileReviewPolicy'

export async function resolveBoardWorkspaceId(ideaId: string | null): Promise<string | undefined> {
  if (!ideaId || isProfileReviewExecution() || typeof window === 'undefined') return
  const folders = await window.eidoWorkspaces?.boardFolders?.(ideaId)
  if (folders?.folders.some(folder => folder.unavailable)) throw new Error('Board folder unavailable')
  return folders?.workspaceId
}
