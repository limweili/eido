// @vitest-environment jsdom

import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { $getRoot, type LexicalEditor } from 'lexical'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NoteCard } from '../src/canvas/cards/NoteCard'
import '../src/canvas/cards/RichMarkdownEditor'
import { TitleCard } from '../src/canvas/cards/TitleCard'
import {
  captureCurrentProfileRendererCommitState,
  profileRendererCheckpointPersistence,
  useGraph,
} from '../src/graph/store'
import { OverlayProvider } from '../src/ui/overlays'
import {
  agentAddsNote,
  agentEdits,
  agentEditEnds,
  backupFile,
  boardFile,
  onEachProfileMessage,
  restart,
  save,
  startAgainAfterRefusedSave,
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

let lastPause = Promise.resolve()
const pause = () => {
  lastPause = lastPause.then(() => act(async () => { await new Promise((resolve) => { setImmediate(resolve) }) }))
  return lastPause
}

let titleId: string
let titleField: HTMLTextAreaElement
let noteField: HTMLElement & { __lexicalEditor: LexicalEditor }

const textOf = (cardId: string) => (
  store().cards.find(({ id }) => id === cardId)?.blocks.map(({ text }) => text).join('')
)

beforeEach(async () => {
  lastPause = Promise.resolve()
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
  }, { timeout: 10_000 })
})

afterEach(async () => {
  await lastPause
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

const LETTERS_WHILE_WAITING = 20

async function typeWhile(request: () => Promise<unknown>, {
  leaves = false,
  during = async (): Promise<unknown> => undefined,
  stepsBefore = 0,
} = {}) {
  let requested: Promise<unknown> | undefined
  let besides: Promise<unknown> | undefined
  let typed = ''
  let typedInNote = ''
  let typedWhileWaiting = 0
  let agentEditRuns = true
  const type = () => {
    if (store().currentIdeaId !== 'first' || !titleField.isConnected) return
    const letter = String.fromCharCode(97 + typed.length % 26)
    const noteOpen = noteField.isConnected
    typeLetter(letter)
    typed += letter
    if (noteOpen) typedInNote += letter
    if (agentEditRuns) typedWhileWaiting += 1
    if (titleField.isConnected) expect(titleField.value).toBe(`Title${typed}`)
  }
  const typeInSmallSteps = async () => {
    for (let turn = 0; turn < 4; turn += 1) {
      await Promise.resolve()
      type()
    }
  }
  const failures: unknown[] = []
  const typing: Promise<void>[] = []
  let steps = 0
  let stepsAfterWait = 0
  const step = async () => {
    if (!requested) {
      agentEditEnds()!.then(() => { agentEditRuns = false }, (error) => failures.push(error))
      requested = request()
    }
    steps += 1
    try {
      type()
      await pause()
      type()
      if (leaves && steps === 3) await leaveFields()
      if (!agentEditRuns) {
        if (stepsAfterWait === stepsBefore) besides = during()
        stepsAfterWait += 1
      }
    } catch (error) {
      failures.push(error)
    }
    typing.push(typeInSmallSteps().catch((error) => { failures.push(error) }))
  }
  onEachProfileMessage(() => {
    const running = step()
    typing.push(running)
    return running
  })
  try {
    await agentAddsNote('first')
    await requested
    await besides
  } finally {
    onEachProfileMessage(() => undefined)
    for (const running of typing) await running
    await pause()
  }
  expect(typedWhileWaiting).toBeGreaterThan(LETTERS_WHILE_WAITING)
  return { typed, typedInNote, typedWhileWaiting, failures }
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
const openFirst = async () => { if (store().currentIdeaId !== 'first') await store().loadIdea('first') }

it.each(REQUESTS.flatMap(([name, request]) => (
  ['leaves', 'stays in'].map((end) => [name, end, request] as const)
)))(
  'keeps what the user types while the request to %s waits and runs, when the user %s the fields',
  async (name, end, request) => {
    const { typed, typedInNote, typedWhileWaiting, failures } = await typeWhile(request, { leaves: end === 'leaves' })
    const kept = { title: `Title${typed}`, note: `Synthetic first-note${typedInNote}` }

    expect(failures).toEqual([])
    expect(typed.length).toBeGreaterThan(typedWhileWaiting)
    expect(typedInNote.length === typed.length).toBe(end === 'stays in')
    await openFirst()
    expect(shown()).toEqual(kept)
    expect(store().waitingText).toEqual({})
    await save()
    await restart()
    await openFirst()
    expect(shown()).toEqual(kept)
    if (name === 'copy the open Board') {
      await store().loadIdea(boardNamed('Copy'))
      const copied = store().cards.map(({ blocks }) => blocks[0]?.text ?? '')
      expect(copied.some((text) => text.startsWith(`Title${typed.slice(0, typedWhileWaiting)}`))).toBe(true)
    }
    expect(refusedSaves).toEqual([])
  },
)

const closeCheckpoint = () => profileRendererCheckpointPersistence().runSerializedCheckpoint!(captureCurrentProfileRendererCommitState)

it.each(REQUESTS)('saves what the user types while the request to %s runs when Eido closes during it', async (_name, request) => {
  const { typed, failures } = await typeWhile(request, {
    during: closeCheckpoint,
  })
  await closeCheckpoint()

  expect(failures).toEqual([])
  await restart()
  await openFirst()
  expect(shown()).toEqual({ title: `Title${typed}`, note: `Synthetic first-note${typed}` })
  expect(refusedSaves).toEqual([])
})

it('keeps the text of the user and of an agent that changes the same Note while the open Board is copied', async () => {
  const heldText = () => store().waitingText['first-note']?.blocks?.[0]?.text
  let heldWhenAgentStarts: string | undefined
  const { typed } = await typeWhile(() => store().duplicateIdea('first', 'Copy'), {
    stepsBefore: 6,
    during: async () => {
      heldWhenAgentStarts = heldText()
      cleanup()
      await agentEdits('card', 'update', 'first-note', '--idea', 'first', '--body', 'Agent text')
    },
  })

  expect(heldWhenAgentStarts).toBe(`Synthetic first-note${typed}`)
  await openFirst()
  await store().flushBackgroundIdeaWrites()
  const both = `Agent text\n\nSynthetic first-note${typed}`
  expect(shown().note).toBe(both)
  await save()
  await restart()
  await openFirst()
  expect(shown().note).toBe(both)
  expect(refusedSaves).toEqual([])
})

it.each(REQUESTS)('loses at most the last letters when Eido crashes while the request to %s runs', async (_name, request) => {
  let crash!: () => void
  const crashes = new Promise<void>((resolve) => { crash = resolve })
  const run = typeWhile(request, { stepsBefore: 4, during: async () => { crash() } })
  await Promise.race([crashes, run.then(() => { throw new Error('The request ended before the crash') })])
  const typed = titleField.value.slice('Title'.length)
  cleanup()
  onEachProfileMessage(() => undefined)
  await startAgainAfterRefusedSave()
  const { failures } = await run

  expect(failures).toEqual([])
  await openFirst()
  const saved = shown().title!.slice('Title'.length)
  expect(saved.length).toBeGreaterThan(LETTERS_WHILE_WAITING)
  expect(typed.startsWith(saved)).toBe(true)
  expect(shown().note).toBe(`Synthetic first-note${saved}`)
  expect(store().waitingText).toEqual({})
})

it.each([
  ['restore a backup', () => store().restoreFullBackupFromNative(), 'first'],
  ['delete the open Board', () => store().deleteIdea('first'), 'second'],
] as const)('puts nothing that the user types while the request to %s waits or runs into the Board that opens', async (_name, request, opens) => {
  await typeWhile(request)

  const texts = () => store().cards.map(({ blocks }) => blocks[0]?.text)
  expect(store().currentIdeaId).toBe(opens)
  expect(texts()).toEqual([`Synthetic ${opens}-note`])
  expect(store().waitingText).toEqual({})
  await save()
  await restart()
  expect(texts()).toEqual([`Synthetic ${opens}-note`])
  expect(refusedSaves).toEqual([])
})
