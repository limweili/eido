import { describe, expect, it } from 'vitest'
import { resolveWorkspaceAssetPath, resolveWorkspacePreviewPath, sameWorkspacePath } from './workspacePaths'

describe('workspace path portability', () => {
  const root = 'C:\\Users\\Friend\\My Project'
  it.each([
    'Generated Files\\Report.md',
    'Generated Files/Report.md',
    'c:/users/friend/my project/Generated Files/Report.md',
    'C:\\USERS\\FRIEND\\MY PROJECT\\Generated Files\\Report.md',
  ])('accepts an in-workspace Windows CLI path: %s', (input) => {
    expect(resolveWorkspacePreviewPath(root, input, 'win32')).toEqual({
      absolute: `${root}\\Generated Files\\Report.md`, parts: ['Generated Files', 'Report.md'],
    })
  })

  it('supports Windows network-share folders without changing shares', () => {
    expect(resolveWorkspacePreviewPath('\\\\server\\share\\Project', '\\\\SERVER\\SHARE\\project\\Report.md', 'win32')).toEqual({
      absolute: '\\\\server\\share\\Project\\Report.md', parts: ['Report.md'],
    })
    expect(resolveWorkspacePreviewPath('\\\\server\\share\\Project', '\\\\server\\other\\Report.md', 'win32')).toBeNull()
  })

  it.each([
    '..\\outside.txt', 'C:outside.txt', 'D:\\outside.txt', 'C:\\Users\\Friend\\My Project Elsewhere\\file.txt',
    'file.txt:secret.json', 'CON.txt', 'nested\\NUL.md', 'credentials.json', '.env', 'nested\\.git\\config.json',
    'file.txt.', 'file.txt ', '\\\\?\\C:\\Users\\Friend\\My Project\\file.txt',
  ])('rejects nonordinary or out-of-scope Windows paths: %s', (input) => {
    expect(resolveWorkspacePreviewPath(root, input, 'win32')).toBeNull()
  })

  it('lets a page use design files with secret-sounding names, but never code or hidden files', () => {
    for (const file of ['tokens.css', 'auth\\logo.png']) {
      expect(resolveWorkspacePreviewPath(root, file, 'win32')).toBeNull()
      expect(resolveWorkspaceAssetPath(root, file, 'win32')).toBe(`${root}\\${file}`)
    }
    for (const file of ['tokens.js', 'credentials.json', '.git\\logo.png', '..\\logo.png', 'D:\\logo.png', '\\\\server\\share\\logo.png']) {
      expect(resolveWorkspaceAssetPath(root, file, 'win32'), file).toBeNull()
    }
  })

  it('compares Windows canonical casing and separators without weakening POSIX identity', () => {
    expect(sameWorkspacePath('C:/Project/Report.md', 'c:\\project\\report.md', 'win32')).toBe(true)
    expect(sameWorkspacePath('/project/Report.md', '/project/report.md', 'darwin')).toBe(false)
    expect(resolveWorkspacePreviewPath('/project', '/project-other/file.txt', 'darwin')).toBeNull()
    expect(resolveWorkspacePreviewPath('/project', 'files/report.md', 'darwin')).toEqual({
      absolute: '/project/files/report.md', parts: ['files', 'report.md'],
    })
  })
})
