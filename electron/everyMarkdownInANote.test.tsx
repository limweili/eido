// @vitest-environment jsdom

import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { $createTextNode, $getRoot, type LexicalEditor } from 'lexical'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NoteCard } from '../src/canvas/cards/NoteCard'
import '../src/canvas/cards/RichMarkdownEditor'
import { OverlayProvider } from '../src/ui/overlays'
import { agentEdits, restart, save, store, useLiveEido } from './fixtures/liveEido'
import { markdownKinds } from './fixtures/markdownKinds'

vi.hoisted(() => {
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
})
vi.mock('prismjs', () => ({ default: {} }))

const { refusedSaves } = useLiveEido()

const image = '![alt](https://example.com/a.png)'
const lettersOf = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '')
const textOf = (cardId: string) => store().cards.find(({ id }) => id === cardId)!.blocks[0].text
const pause = (ms = 0) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms) }) })

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
})

afterEach(cleanup)

async function openNote(id: string) {
  const props = { id, selected: true, data: { selectedCardCount: 1 } } as unknown as NodeProps
  const { container } = render(<OverlayProvider><ReactFlowProvider><NoteCard {...props} /></ReactFlowProvider></OverlayProvider>)
  const note = container.querySelector<HTMLElement>('.note-render.markdown')!
  fireEvent.pointerDown(note, { pointerId: 1, button: 0, clientX: 24, clientY: 24 })
  fireEvent.pointerUp(window, { pointerId: 1, button: 0, clientX: 24, clientY: 24 })
  fireEvent.click(note, { clientX: 24, clientY: 24 })
  await vi.waitFor(async () => {
    await pause()
    expect(container.querySelector('[data-editor-ready="true"]')).toBeTruthy()
  }, { timeout: 10_000 })
  const plainField = () => container.querySelector('textarea')
  const formattedField = () => container.querySelector<HTMLElement & { __lexicalEditor: LexicalEditor }>('.markdown-card-editor-content')!
  return {
    plainField,
    type: async (letters: string) => {
      const field = plainField()
      if (field) {
        field.setRangeText(letters, 0, 0, 'end')
        fireEvent.input(field)
      } else {
        act(() => formattedField().__lexicalEditor.update(() => {
          $getRoot().getFirstDescendant()!.insertBefore($createTextNode(letters))
        }, { discrete: true }))
      }
      await pause()
    },
    leave: async () => {
      fireEvent.blur(plainField() ?? formattedField(), { relatedTarget: document.body })
      await pause()
      cleanup()
    },
  }
}

it('saves the letters typed into a Note with any kind of Markdown', async () => {
  const notes = Object.entries(markdownKinds).map(([kind, part], index) => {
    const id = store().addCard('note', { x: 0, y: 500 * (index + 1) })
    const text = `One\n\n${part}\n\nEnd`
    store().setCardText(id, text)
    return { id, kind, part, text }
  })
  await save()

  const afterTyping = new Map<string, string>()
  for (const { id, kind, part, text } of notes) {
    const note = await openNote(id)
    expect(textOf(id), `${kind}, only opened`).toBe(text)
    await note.type('My')
    await note.leave()
    const saved = textOf(id)
    expect(saved, kind).toMatch(/^MyOne/)
    expect(saved.includes(part) || lettersOf(saved) === `My${lettersOf(text)}`, `${kind}: ${saved}`).toBe(true)
    afterTyping.set(id, saved)
  }

  await restart()
  expect(new Map(notes.map(({ id }) => [id, textOf(id)]))).toEqual(afterTyping)
  expect(refusedSaves).toEqual([])
}, 90_000)

it('saves the letters typed before and after an agent adds an image to the open Note', async () => {
  const note = await openNote('first-note')
  await note.type('My ')
  await save()
  await act(() => agentEdits(
    'card', 'update', 'first-note', '--idea', 'first', '--body', `My Synthetic first\n\n${image}`,
  ))
  await pause()

  expect(note.plainField()!.value).toBe(`My Synthetic first\n\n${image}`)
  await note.type('Oh ')
  await note.leave()
  await restart()
  expect(textOf('first-note')).toBe(`Oh My Synthetic first\n\n${image}`)
  expect(refusedSaves).toEqual([])
})
