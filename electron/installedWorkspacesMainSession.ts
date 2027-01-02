import { assertWorkspaceRequest } from './workspaceBridgeContract'
import type { WorkspaceService } from './workspaceService'
import { isTrustedAppUrl, type RendererBridgeEvent, type RendererBridgeWebContents } from './security'

export type InstalledWorkspacesMainSession = Readonly<{
  route(event: RendererBridgeEvent, args: readonly unknown[]): Promise<unknown>
  close(): void
}>

export function createInstalledWorkspacesMainSession({ service, target }: Readonly<{
  service: WorkspaceService
  target: RendererBridgeWebContents
}>): InstalledWorkspacesMainSession {
  let closed = false
  return Object.freeze({
    async route(event, args) {
      if (closed || event.sender !== target || event.senderFrame !== target.mainFrame
        || !event.senderFrame || !isTrustedAppUrl(event.senderFrame.url) || args.length !== 1) {
        throw new Error('Workspace bridge request was denied')
      }
      const request = assertWorkspaceRequest(args[0])
      switch (request.operation) {
        case 'boardFolders': return service.boardFolders(request.ideaId)
        case 'forgetBoardFolders': return service.forgetBoardFolders(request.ideaId)
        case 'addBoardFolder': return service.addBoardFolder(request.ideaId)
        case 'addReadOnlyBoardFolder': return service.addBoardFolder(request.ideaId, true)
        case 'removeBoardFolder': return service.removeBoardFolder(request.ideaId, request.folderId)
        case 'setBoardFolderAccess': return service.setBoardFolderAccess(request.ideaId, request.folderId, request.readOnly)
        case 'describe': return service.describe(request.id)
        case 'preview': return service.preview(request.id, request.path, request.folderId)
        case 'previewBoardFile': return service.previewBoardFile(request.ideaId, request.path)
        case 'showPage': return service.showPage(request.content)
        case 'locate': return service.locate(request.ideaId, request.target)
        case 'openFile': return service.openFile(request.ideaId, { folderId: request.folderId, path: request.path }, request.mode)
        case 'skills': return service.skills(request.provider, request.workspaceId)
      }
    },
    close() { closed = true; service.close() },
  })
}
