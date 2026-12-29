// @vitest-environment jsdom

import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { $getRoot, type LexicalEditor } from 'lexical'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NoteCard } from '../src/canvas/cards/NoteCard'
import '../src/canvas/cards/RichMarkdownEditor'
import { TitleCard } from '../src/canvas/cards/TitleCard'
import { useGraph } from '../src/graph/store'
import { OverlayProvider } from '../src/ui/overlays'
import {
  agentAddsNote,
  backupFile,
  boardFile,
  onEachProfileMessage,
  restart,
  save,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

vi.hoisted(() => {
  globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor
})
vi.mock('prismjs', () => ({ default: {} }))

const { refusedSaves } = useLiveEido()

function OpenBoard() {
  const cards = useGraph((state) => state.cards)
  return (
    <OverlayProvider>
      <ReactFlowProvider>
        {cards.map(({ id, kind }) => {
          const props = { id, selected: true, data: { selectedCardCount: 1 } } as unknown as NodeProps
          return kind === 'title' ? <TitleCard key={id} {...props} /> : <NoteCard key={id} {...props} />
        })}
      </ReactFlowProvider>
    </OverlayProvider>
  )
}

const pause = () => act(async () => { await new Promise((resolve) => { setImmediate(resolve) }) })

let titleId: string
let titleField: HTMLTextAreaElement
let noteField: HTMLElement & { __lexicalEditor: LexicalEditor }

const textOf = (cardId: string) => (
  store().cards.find(({ id }) => id === cardId)?.blocks.map(({ text }) => text).join('')
)

beforeEach(async () => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  whenChoosingAnExportFile(async () => boardFile())
  expect(await store().exportIdea('second')).toBe(true)
  whenChoosingAnExportFile(async () => backupFile())
  expect(await store().exportFullBackup()).toBe(true)
  titleId = store().addCard('title', { x: 400, y: 0 })
  store().setCardText(titleId, 'Title')
  await save()

  const page = document.createElement('div')
  page.id = 'root'
  document.body.append(page)
  render(<OpenBoard />, { container: page })
  titleField = page.querySelector('textarea')!
  const note = page.querySelector<HTMLElement>('.note-render.markdown')!
  fireEvent.pointerDown(note, { pointerId: 1, button: 0, clientX: 24, clientY: 24 })
  fireEvent.pointerUp(window, { pointerId: 1, button: 0, clientX: 24, clientY: 24 })
  fireEvent.click(note, { clientX: 24, clientY: 24 })
  await vi.waitFor(async () => {
    await pause()
    noteField = page.querySelector('.markdown-card-editor-content')!
    expect(noteField.textContent).toContain('Synthetic')
  })
})

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

function typeLetter(letter: string) {
  act(() => {
    if (titleField.isConnected) fireEvent.change(titleField, { target: { value: titleField.value + letter } })
    if (!noteField.isConnected) return
    noteField.__lexicalEditor.update(
      () => { $getRoot().selectEnd().insertText(letter) },
      { discrete: true, tag: 'skip-scroll-into-view' },
    )
  })
}

async function leaveFields() {
  fireEvent.blur(titleField)
  fireEvent.blur(noteField, { relatedTarget: document.body })
  await pause()
  expect(noteField.isConnected).toBe(false)
}

const boardNamed = (name: string) => store().ideas.find((idea) => idea.name === name)!.id

async function typeWhile(request: () => Promise<unknown>, leaves = false) {
  let requested: Promise<unknown> | undefined
  let typed = ''
  let kept = { title: '', note: '' }
  let refused = 0
  const type = () => {
    if (store().currentIdeaId !== 'first' || !titleField.isConnected) return
    const letter = String.fromCharCode(97 + typed.length % 26)
    const before = textOf(titleId)
    typeLetter(letter)
    if (textOf(titleId) === before) {
      refused += 1
      return
    }
    expect(refused, 'letters refused before a letter was taken').toBe(0)
    typed += letter
    kept = { title: textOf(titleId)!, note: textOf('first-note')! }
  }
  const typeInSmallSteps = async () => {
    for (let turn = 0; turn < 4; turn += 1) {
      await Promise.resolve()
      type()
    }
  }
  const failures: unknown[] = []
  let steps = 0
  onEachProfileMessage(async () => {
    requested ??= request()
    steps += 1
    try {
      type()
      await pause()
      type()
      if (leaves && steps === 3) await leaveFields()
    } catch (error) {
      failures.push(error)
    }
    typeInSmallSteps().catch((error) => failures.push(error))
  })
  await agentAddsNote('first')
  await requested
  onEachProfileMessage(() => undefined)
  await pause()
  expect(failures).toEqual([])
  return { typed, kept }
}

const REQUESTS: [string, () => Promise<unknown>][] = [
  ['copy the open Board', () => store().duplicateIdea('first', 'Copy')],
  ['copy another Board', () => store().duplicateIdea('second', 'Copy')],
  ['import a Board', () => store().importIdeaFromNative()],
  ['create a Board', () => store().createIdea('New')],
  ['open another Board', () => store().loadIdea('second')],
  ['delete another Board', () => store().deleteIdea('second')],
]

const shown = () => ({ title: textOf(titleId), note: textOf('first-note') })

it.each(REQUESTS.flatMap(([name, request]) => (
  ['leaves', 'stays in'].map((end) => [name, end, request] as const)
)))(
  'keeps what the user types while the request to %s waits for an agent edit, when the user %s the fields',
  async (name, end, request) => {
    const { typed, kept } = await typeWhile(request, end === 'leaves')

    expect(typed.length).toBeGreaterThan(20)
    if (store().currentIdeaId !== 'first') await store().loadIdea('first')
    expect(shown()).toEqual(kept)
    expect(kept.title).toBe(`Title${typed}`)
    if (end === 'stays in') expect(kept.note).toBe(`Synthetic first-note${typed}`)
    await save()
    await restart()
    expect(shown()).toEqual(kept)
    if (name === 'copy the open Board') {
      await store().loadIdea(boardNamed('Copy'))
      expect(store().cards.map(({ blocks }) => blocks[0]?.text)).toEqual(expect.arrayContaining(Object.values(kept)))
    }
    expect(refusedSaves).toEqual([])
  },
)

it.each([
  ['restore a backup', () => store().restoreFullBackupFromNative(), 'first'],
  ['delete the open Board', () => store().deleteIdea('first'), 'second'],
] as const)('puts nothing that the user types while the request to %s waits into the Board that opens', async (_name, request, opens) => {
  const { typed } = await typeWhile(request)
  if (opens === 'first') expect(typed.length).toBeGreaterThan(20)

  const texts = () => store().cards.map(({ blocks }) => blocks[0]?.text)
  expect(store().currentIdeaId).toBe(opens)
  expect(texts()).toEqual([`Synthetic ${opens}-note`])
  await save()
  await restart()
  expect(texts()).toEqual([`Synthetic ${opens}-note`])
  expect(refusedSaves).toEqual([])
})
