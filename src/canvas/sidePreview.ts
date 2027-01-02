import { useSyncExternalStore } from 'react'
import { locateCliWorkFile, previewCliWorkFile, type CliWorkFileReference } from '../brain/cliWork'
import { cliWorkFileName, type CliWorkDocument } from './cliWorkDocuments'

export type PreviewChoice = Readonly<{ id: string; name: string; document: CliWorkDocument }>
  | Readonly<{ id: string; name: string; reference: CliWorkFileReference }>

export type PreviewSource = Readonly<{
  owner: string
  ideaId?: string | null
  choices: readonly PreviewChoice[]
}>

export type SidePreview = Readonly<{
  source: PreviewSource
  opener: HTMLElement | null
  choiceId: string
  name: string
  loading: boolean
  document?: CliWorkDocument
  reference?: CliWorkFileReference
}>

type State = Readonly<{ preview?: SidePreview; kept: boolean }>

const KEPT_KEY = 'eido-side-preview-kept'

function loadKept(): boolean {
  try {
    return window.localStorage.getItem(KEPT_KEY) === 'true'
  } catch {
    return false
  }
}

let state: State = { kept: loadKept() }
let request = 0
const listeners = new Set<() => void>()

function change(next: Partial<State>) {
  state = { ...state, ...next }
  for (const listener of listeners) listener()
}

function begin(source: PreviewSource, opener: HTMLElement | null | undefined, shown: Omit<SidePreview, 'source' | 'opener'>): number {
  const before = state.preview
  change({ preview: { ...shown, source, opener: opener ?? (before?.source.owner === source.owner ? before.opener : null) } })
  return ++request
}

function finish(id: number, found: Partial<SidePreview>) {
  if (request === id && state.preview) change({ preview: { ...state.preview, ...found, loading: false } })
}

export function useSidePreview(): State {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function closeSidePreview() {
  request += 1
  if (state.preview) change({ preview: undefined })
}

export function keepSidePreview(kept: boolean) {
  try {
    if (kept) window.localStorage.setItem(KEPT_KEY, 'true')
    else window.localStorage.removeItem(KEPT_KEY)
  } catch {
  }
  change({ kept })
}

export function updatePreviewSource(source: PreviewSource) {
  const { preview } = state
  if (preview && preview.source.owner === source.owner && preview.source !== source) change({ preview: { ...preview, source } })
}

export function releaseSidePreview(owner: string) {
  if (!state.kept && state.preview?.source.owner === owner) closeSidePreview()
}

export async function openPreviewFile(source: PreviewSource, reference: CliWorkFileReference, choiceId: string, opener?: HTMLElement | null) {
  const id = begin(source, opener, { choiceId, name: cliWorkFileName(reference.path), reference, loading: true })
  const document = await previewCliWorkFile(source.ideaId, reference).catch(() => null)
  finish(id, document ? { name: document.name, document } : {})
}

export function openPreviewChoice(source: PreviewSource, choice: PreviewChoice, opener?: HTMLElement | null) {
  if ('reference' in choice) void openPreviewFile(source, choice.reference, choice.id, opener)
  else begin(source, opener, { choiceId: choice.id, name: choice.name, document: choice.document, loading: false })
}

export async function openPreviewLink(source: PreviewSource, target: string, opener: HTMLElement) {
  const id = begin(source, opener, { choiceId: 'link', name: cliWorkFileName(target), loading: true })
  const reference = await locateCliWorkFile(source.ideaId, target).catch(() => null)
  if (request !== id) return
  if (!reference) return finish(id, {})
  const current = state.preview?.source ?? source
  const listed = current.choices.find(choice => 'reference' in choice
    && choice.reference.folderId === reference.folderId && choice.reference.path === reference.path)
  await openPreviewFile(current, reference, listed?.id ?? 'link')
}
