// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { closeSidePreview, openPreviewFile, openPreviewLink, updatePreviewSource, useSidePreview, type PreviewSource } from './sidePreview'

const work = vi.hoisted(() => ({ previewCliWorkFile: vi.fn(), locateCliWorkFile: vi.fn() }))
vi.mock('../brain/cliWork', () => work)

const source: PreviewSource = { owner: 'answer', ideaId: 'board', choices: [] }
const file = (path: string) => ({ folderId: 'folder', path })
const shown = () => renderHook(useSidePreview).result.current.preview
const later = <T,>() => {
  let finish: (value: T) => void = () => undefined
  return { promise: new Promise<T>(resolve => { finish = resolve }), finish: (value: T) => finish(value) }
}
const document = (name: string) => ({ kind: 'text', name, content: name })

afterEach(closeSidePreview)

it('shows the file that was chosen last, whichever arrives last', async () => {
  const slow = later<object>()
  work.previewCliWorkFile.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(document('second.txt'))
  const first = openPreviewFile(source, file('first.txt'), 'file:0')
  await openPreviewFile(source, file('second.txt'), 'file:1')
  slow.finish(document('first.txt'))
  await first
  expect(shown()).toMatchObject({ name: 'second.txt', choiceId: 'file:1', loading: false, document: { name: 'second.txt' } })
})

it('stays closed when a file arrives after the panel was closed', async () => {
  const slow = later<object>()
  work.previewCliWorkFile.mockReturnValueOnce(slow.promise)
  const opening = openPreviewFile(source, file('first.txt'), 'file:0')
  closeSidePreview()
  slow.finish(document('first.txt'))
  await opening
  expect(shown()).toBeUndefined()
})

it('stays closed when a link is found after the panel was closed', async () => {
  const slow = later<object>()
  work.locateCliWorkFile.mockReturnValueOnce(slow.promise)
  work.previewCliWorkFile.mockReset().mockResolvedValue(document('first.txt'))
  const link = openPreviewLink(source, 'first.txt', window.document.body)
  closeSidePreview()
  slow.finish(file('first.txt'))
  await link
  expect(work.previewCliWorkFile).not.toHaveBeenCalled()
  expect(shown()).toBeUndefined()
})

it('lists the new files of its own answer only', async () => {
  work.previewCliWorkFile.mockReset().mockResolvedValue(document('first.txt'))
  await openPreviewFile(source, file('first.txt'), 'file:0')
  const newer = { ...source, choices: [{ id: 'file:0', name: 'first.txt', reference: file('first.txt') }] }
  updatePreviewSource({ ...newer, owner: 'other answer' })
  expect(shown()?.source).toBe(source)
  updatePreviewSource(newer)
  expect(shown()).toMatchObject({ source: newer, name: 'first.txt' })
})

it('drops a link that is found after another file was opened', async () => {
  const slow = later<object>()
  work.locateCliWorkFile.mockReturnValueOnce(slow.promise)
  work.previewCliWorkFile.mockReset().mockResolvedValue(document('second.txt'))
  const link = openPreviewLink(source, 'first.txt', window.document.body)
  await openPreviewFile(source, file('second.txt'), 'file:1')
  slow.finish(file('first.txt'))
  await link
  expect(work.previewCliWorkFile).toHaveBeenCalledOnce()
  expect(shown()).toMatchObject({ name: 'second.txt' })
})
