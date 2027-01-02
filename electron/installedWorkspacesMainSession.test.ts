import { describe, expect, it, vi } from 'vitest'
import { createInstalledWorkspacesMainSession } from './installedWorkspacesMainSession'
import { assertWorkspaceRequest, createInstalledWorkspacesBridge } from './workspaceBridgeContract'

const id = '00000000-0000-4000-8000-000000000000'
const pageAddress = 'report://page-' + '0'.repeat(32) + '/'

describe('installed workspace bridge', () => {
  function fixture() {
    const target = { mainFrame: { url: 'eido://app/' } }
    const event = { sender: target, senderFrame: target.mainFrame }
    const service = {
      describe: vi.fn(async () => ({ id, name: 'Project' })),
      resolveWorkspaceRoots: vi.fn(async () => ({ editable: ['/unused'], readOnly: [] })),
      boardFolders: vi.fn(async () => ({ workspaceId: id, folders: [{ id, name: 'Project' }] })),
      addBoardFolder: vi.fn(async () => ({ workspaceId: id, folders: [{ id, name: 'Project' }] })),
      forgetBoardFolders: vi.fn(async () => ({ folders: [] })),
      removeBoardFolder: vi.fn(async () => ({ folders: [] })),
      setBoardFolderAccess: vi.fn(async () => ({ workspaceId: id, folders: [{ id, name: 'Project' }] })),
      preview: vi.fn(async () => ({ kind: 'text' as const, content: 'Preview', name: 'file.txt' })),
      boardFilesDirectory: vi.fn(async () => '/unused'),
      previewBoardFile: vi.fn(async () => ({ kind: 'text' as const, content: 'Private', name: 'report.txt' })),
      showPage: vi.fn(async () => pageAddress),
      locate: vi.fn(async () => ({ folderId: id, path: 'file.txt' })),
      openFile: vi.fn(async () => true),
      skills: vi.fn(async () => [{ name: 'review', description: 'Review work' }]),
      close: vi.fn(),
    }
    const session = createInstalledWorkspacesMainSession({ service, target })
    return { service, session, event, target }
  }

  it('routes the exact trusted bridge without returning native paths', async () => {
    const { service, session, event } = fixture()
    const bridge = createInstalledWorkspacesBridge((request) => session.route(event, [request]))
    await expect(bridge.describe(id)).resolves.toEqual({ id, name: 'Project' })
    await expect(bridge.preview(id, 'file.txt', id)).resolves.toMatchObject({ content: 'Preview' })
    await expect(bridge.skills('codex', id)).resolves.toHaveLength(1)
    expect(service.preview).toHaveBeenCalledWith(id, 'file.txt', id)
    await expect(bridge.previewBoardFile('board-a', 'report.txt')).resolves.toMatchObject({ content: 'Private' })
    expect(service.previewBoardFile).toHaveBeenCalledWith('board-a', 'report.txt')
    await expect(bridge.showPage('<h1>A</h1>')).resolves.toBe(pageAddress)
    expect(service.showPage).toHaveBeenCalledWith('<h1>A</h1>')
    await expect(bridge.locate('board-a', 'file.txt:3')).resolves.toEqual({ folderId: id, path: 'file.txt' })
    await expect(bridge.openFile('board-a', { folderId: id, path: 'report.html' }, 'browser')).resolves.toBe(true)
    expect(service.openFile).toHaveBeenCalledWith('board-a', { folderId: id, path: 'report.html' }, 'browser')
    expect('choose' in bridge).toBe(false)
    await expect(bridge.boardFolders!('board-a')).resolves.toEqual({ workspaceId: id, folders: [{ id, name: 'Project' }] })
    await expect(bridge.addBoardFolder!('board-a')).resolves.toMatchObject({ workspaceId: id })
    expect(service.addBoardFolder).toHaveBeenLastCalledWith('board-a')
    await expect(bridge.addReadOnlyBoardFolder('board-a')).resolves.toMatchObject({ workspaceId: id })
    expect(service.addBoardFolder).toHaveBeenLastCalledWith('board-a', true)
    const folder = { id, name: 'Project', readOnly: true as const }
    service.boardFolders.mockResolvedValueOnce({ workspaceId: id, folders: [folder], refused: 'overlap' } as never)
    await expect(bridge.boardFolders('board-a')).resolves.toEqual({ workspaceId: id, folders: [folder], refused: 'overlap' })
    service.boardFolders.mockResolvedValueOnce({ workspaceId: id, folders: [{ ...folder, readOnly: 'no' }] } as never)
    await expect(bridge.boardFolders('board-a')).rejects.toThrow('denied')
    service.boardFolders.mockResolvedValueOnce({ workspaceId: id, folders: [folder], refused: 'other' } as never)
    await expect(bridge.boardFolders('board-a')).rejects.toThrow('denied')
    service.describe.mockResolvedValueOnce(folder)
    await expect(bridge.describe(id)).resolves.toEqual(folder)
    service.describe.mockResolvedValueOnce({ ...folder, readOnly: 'no' } as never)
    await expect(bridge.describe(id)).rejects.toThrow('denied')
    await expect(bridge.removeBoardFolder!('board-a', id)).resolves.toEqual({ folders: [] })
    expect(service.removeBoardFolder).toHaveBeenCalledWith('board-a', id)
    await expect(bridge.setBoardFolderAccess('board-a', id, true)).resolves.toMatchObject({ workspaceId: id })
    expect(service.setBoardFolderAccess).toHaveBeenCalledWith('board-a', id, true)
    await expect(bridge.forgetBoardFolders('board-a')).resolves.toEqual({ folders: [] })
    expect(service.forgetBoardFolders).toHaveBeenCalledWith('board-a')
  })

  it('rejects foreign frames, unknown operations, raw paths and closed sessions', async () => {
    const { service, session, event, target } = fixture()
    const allowed = [{ version: 1, operation: 'boardFolders', ideaId: 'board-a' }]
    await expect(session.route(event, allowed)).resolves.toMatchObject({ workspaceId: id })
    service.boardFolders.mockClear()
    await expect(session.route({ ...event, senderFrame: { url: 'eido://app/' } }, allowed)).rejects.toThrow('denied')
    await expect(session.route({ ...event, sender: { ...target } }, allowed)).rejects.toThrow('denied')
    target.mainFrame.url = 'https://example.com/'
    await expect(session.route(event, allowed)).rejects.toThrow('denied')
    target.mainFrame.url = 'eido://app/'
    for (const request of [
      { version: 1, operation: 'exec', command: 'tool' },
      { version: 1, operation: 'choose' },
      { version: 1, operation: 'choose', path: '/injected' },
      { version: 1, operation: 'describe', id: '/injected' },
      { version: 1, operation: 'skills', provider: 'unknown' },
      { version: 1, operation: 'addBoardFolder', ideaId: 'board-a', path: '/injected' },
      { version: 1, operation: 'removeBoardFolder', ideaId: 'board-a', folderId: '/injected' },
      { version: 1, operation: 'addReadOnlyBoardFolder', ideaId: 'board-a', readOnly: false },
      { version: 1, operation: 'setBoardFolderAccess', ideaId: 'board-a', folderId: id },
      { version: 1, operation: 'setBoardFolderAccess', ideaId: 'board-a', folderId: id, readOnly: 'no' },
      { version: 1, operation: 'setBoardFolderAccess', ideaId: 'board-a', folderId: '/injected', readOnly: true },
      { version: 1, operation: 'setBoardFolderAccess', ideaId: 'board-a', folderId: id, readOnly: false, confirmed: true },
      { version: 1, operation: 'boardFolders', ideaId: '' },
      { version: 1, operation: 'preview', id, path: 'file.txt' },
      { version: 1, operation: 'previewBoardFile', path: 'report.txt' },
      { version: 1, operation: 'locate', ideaId: 'board-a' },
      { version: 1, operation: 'locate', ideaId: 'board-a', target: 'a.md', root: '/injected' },
      { version: 1, operation: 'preview', id, path: 'file.txt', folderId: '/injected' },
      { version: 1, operation: 'openFile', ideaId: 'board-a', folderId: id, path: 'a.html' },
      { version: 1, operation: 'openFile', ideaId: 'board-a', folderId: id, path: 'a.html', mode: 'app' },
      { version: 1, operation: 'openFile', ideaId: 'board-a', folderId: '/injected', path: 'a.html', mode: 'folder' },
      { version: 1, operation: 'openFile', ideaId: 'board-a', folderId: id, path: 'a.html', mode: 'folder', root: '/injected' },
    ]) expect(() => assertWorkspaceRequest(request)).toThrow('denied')
    session.close()
    await expect(session.route(event, allowed)).rejects.toThrow('denied')
    expect(service.boardFolders).not.toHaveBeenCalled()
  })

  it('accepts only a yes or no after opening a file', async () => {
    const bridge = createInstalledWorkspacesBridge(async () => '/private/report.html')
    await expect(bridge.openFile('board-a', { folderId: id, path: 'report.html' }, 'folder')).rejects.toThrow('denied')
  })

  it('validates folder-set responses and preserves unavailable folders for removal', async () => {
    const bridge = createInstalledWorkspacesBridge(async () => ({ workspaceId: id, folders: [{ id, name: 'Missing', unavailable: true }] }))
    await expect(bridge.boardFolders!('board-a')).resolves.toMatchObject({ folders: [{ unavailable: true }] })
    const silent = { workspaceId: id, folders: [{ id, name: 'Away', unavailable: true, silent: true }] }
    await expect(createInstalledWorkspacesBridge(async () => silent).boardFolders!('board-a')).resolves.toEqual(silent)
    const unchecked = { ...silent, refused: 'unchecked', folders: [{ ...silent.folders[0], unchecked: true }] }
    await expect(createInstalledWorkspacesBridge(async () => unchecked).boardFolders!('board-a')).resolves.toEqual(unchecked)
    for (const value of [
      { folders: [{ id, name: 'Project' }] },
      { workspaceId: id, folders: [] },
      { workspaceId: id, folders: [{ id, name: 'Project', path: '/private' }] },
      { workspaceId: id, folders: [{ id, name: 'Project', silent: true }] },
      { workspaceId: id, folders: [{ id, name: 'Project', unavailable: true, silent: 'yes' }] },
      { workspaceId: id, folders: [{ id, name: 'Project', unavailable: true, unchecked: true }] },
      { workspaceId: id, folders: [{ id, name: 'Project', unavailable: true, silent: true, unchecked: 'yes' }] },
    ]) {
      const invalid = createInstalledWorkspacesBridge(async () => value)
      await expect(invalid.boardFolders!('board-a')).rejects.toThrow('denied')
    }
  })

  it('accepts only the address of a page that Eido opened, and only for HTML', async () => {
    const page = { kind: 'html', name: 'report.html', content: '<h1>A</h1>' }
    const bridge = (value: unknown) => createInstalledWorkspacesBridge(async () => value).previewBoardFile!('board-a', 'report.html')
    await expect(bridge({ ...page, address: pageAddress })).resolves.toEqual({ ...page, address: pageAddress })
    const wrong = [1, '', 'https://example.test/', 'report://page-1/', ' ' + pageAddress, pageAddress + 'a'.repeat(16_384)]
    for (const value of [{ ...page, kind: 'markdown', address: pageAddress }, ...wrong.map(address => ({ ...page, address }))]) {
      await expect(bridge(value)).rejects.toThrow('denied')
    }
    const show = (value: unknown, content = page.content) => createInstalledWorkspacesBridge(async () => value).showPage(content)
    await expect(show(null)).resolves.toBeNull()
    for (const value of wrong) await expect(show(value)).rejects.toThrow('denied')
    await expect(show(pageAddress, 'a'.repeat(1024 * 1024 + 1))).rejects.toThrow('denied')
  })
})
