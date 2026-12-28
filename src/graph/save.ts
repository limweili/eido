import { newId } from '../shared/ids'
import { createStarterDemoBoard } from './starterDemoBoard'
import {
  diskCreateIdea,
  diskDeleteIdea,
  diskImportBrowserStore,
  diskListAllBoardsReadOnly,
  diskListIdeas,
  diskLoadIdea,
  diskLoadInitialIdea,
  diskReadIdeaBoard,
  diskRenameIdea,
  diskSaveExistingIdeaBoard,
  diskSaveExistingIdeaBoardWithRevision,
  diskSaveIdeaBoard,
  diskStorageStatus,
  type BrowserStoreSnapshot,
} from './diskApi'
import type { Card, IdeaSummary, IntentLogEvent, RunRecord, SavedBoard } from './types'

const DB_NAME = 'eido-v3'
const LEGACY_STORE = 'board'
const LEGACY_KEY = 'current'
const IDEA_STORE = 'ideas'
const BOARD_STORE = 'ideaBoards'
const META_STORE = 'meta'
const ACTIVE_IDEA_KEY = 'activeIdeaId'

export type IdeaWithBoard = {
  idea: IdeaSummary
  board: SavedBoard
}

export type StorageBackend = 'disk' | 'browser'

export type StorageStatus =
  | {
      backend: 'disk'
      dataFile: string
      warning?: undefined
    }
  | {
      backend: 'browser'
      dataFile?: undefined
      warning: string
    }

const BROWSER_STORAGE_WARNING =
  'Saved in this browser for this address only. Use the same host and port to see this work.'

type RetiredCard = Card & {
  intentSignal?: unknown
  intentSignalSetAt?: unknown
  mod?: unknown
  searchWeb?: unknown
}
type RetiredRun = RunRecord & { intent?: unknown; webSources?: unknown }

function stripRetiredCardFields(card: Card): Card {
  const {
    intentSignal: _intentSignal,
    intentSignalSetAt: _intentSignalSetAt,
    mod: _legacyMod,
    searchWeb: _searchWeb,
    ...clean
  } = card as RetiredCard
  return clean
}

function stripRetiredRunFields(run: RunRecord): RunRecord {
  const { intent: _intent, webSources: _webSources, ...clean } = run as RetiredRun
  if (!clean.conversation) return clean

  const { intent: _conversationIntent, ...conversation } = clean.conversation as typeof clean.conversation & {
    intent?: unknown
  }
  return {
    ...clean,
    conversation: {
      ...conversation,
      participants: conversation.participants.map((participant) => {
        const { intent: _participantIntent, ...rest } = participant as typeof participant & { intent?: unknown }
        return rest
      }),
      sharedContext: conversation.sharedContext.map((entry) => {
        const { intent: _entryIntent, ...rest } = entry as typeof entry & { intent?: unknown }
        return rest
      }),
    },
  }
}

function stripRetiredFieldsFromEvent(event: IntentLogEvent): IntentLogEvent | null {
  if ((event as { type: string }).type === 'intent.changed') return null

  if (event.type === 'card.created' || event.type === 'group.created' || event.type === 'card.deleted') {
    const data = { ...event.data, card: stripRetiredCardFields(event.data.card) }
    if ('memberChanges' in data && data.memberChanges === undefined) delete data.memberChanges
    return { ...event, data } as IntentLogEvent
  }

  if (
    event.type === 'run.started' ||
    event.type === 'run.continued' ||
    event.type === 'run.completed' ||
    event.type === 'run.failed' ||
    event.type === 'run.canceled' ||
    event.type === 'group.compression.started' ||
    event.type === 'group.compression.completed' ||
    event.type === 'group.compression.failed' ||
    event.type === 'group.compression.canceled'
  ) {
    return { ...event, data: { ...event.data, run: stripRetiredRunFields(event.data.run) } }
  }

  return event
}

let selectedStorage: StorageStatus | null = null

export function makeSavedBoard(partial: Partial<SavedBoard> = {}): SavedBoard {
  return {
    version: 1,
    cards: (partial.cards ?? []).map(stripRetiredCardFields),
    connections: partial.connections ?? [],
    outputs: partial.outputs ?? [],
    runs: (partial.runs ?? []).map(stripRetiredRunFields),
    highlights: Array.isArray(partial.highlights) ? partial.highlights : [],
    highlightTags: Array.isArray(partial.highlightTags) ? partial.highlightTags : [],
    intentLog: Array.isArray(partial.intentLog)
      ? partial.intentLog.flatMap((event) => stripRetiredFieldsFromEvent(event) ?? [])
      : [],
    compactionSummaries: Array.isArray(partial.compactionSummaries) ? partial.compactionSummaries : [],
    ...(partial.aiSettings !== undefined ? { aiSettings: partial.aiSettings } : {}),
    ...(partial.settings !== undefined ? { settings: partial.settings } : {}),
    updatedAt: partial.updatedAt ?? new Date().toISOString(),
  }
}

export function emptyBoard(): SavedBoard {
  return makeSavedBoard({ updatedAt: new Date().toISOString() })
}

export function currentStorageStatus(): StorageStatus | null {
  return selectedStorage
}

export function resetStorageBackendForTests() {
  selectedStorage = null
}

async function chooseStorage(): Promise<StorageStatus> {
  if (selectedStorage) return selectedStorage
  const status = await diskStorageStatus()
  selectedStorage = status
    ? { backend: 'disk', dataFile: status.dataFile }
    : { backend: 'browser', warning: BROWSER_STORAGE_WARNING }
  return selectedStorage
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(LEGACY_STORE)) db.createObjectStore(LEGACY_STORE)
      if (!db.objectStoreNames.contains(IDEA_STORE)) db.createObjectStore(IDEA_STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(BOARD_STORE)) db.createObjectStore(BOARD_STORE)
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

function ideaNameFromBoard(board: SavedBoard): string {
  const firstNamedCard = board.cards.find((card) => card.title?.trim() || card.blocks.some((b) => b.text.trim()))
  const raw = firstNamedCard?.title?.trim() || firstNamedCard?.blocks.find((b) => b.text.trim())?.text.trim()
  return raw ? raw.slice(0, 48) : 'Untitled idea'
}

function sortIdeas(ideas: IdeaSummary[]): IdeaSummary[] {
  return [...ideas].sort((a, b) => b.lastOpenedAt.localeCompare(a.lastOpenedAt) || b.updatedAt.localeCompare(a.updatedAt))
}

async function loadLegacyBoard(db: IDBDatabase): Promise<SavedBoard | null> {
  if (!db.objectStoreNames.contains(LEGACY_STORE)) return null
  try {
    const tx = db.transaction(LEGACY_STORE, 'readonly')
    const board = await reqToPromise(tx.objectStore(LEGACY_STORE).get(LEGACY_KEY))
    return (board as SavedBoard) ?? null
  } catch {
    return null
  }
}

async function browserListIdeas(): Promise<IdeaSummary[]> {
  const db = await openDb()
  try {
    const tx = db.transaction(IDEA_STORE, 'readonly')
    const ideas = await reqToPromise(tx.objectStore(IDEA_STORE).getAll())
    return sortIdeas(ideas as IdeaSummary[])
  } finally {
    db.close()
  }
}

async function browserReadIdeaBoard(id: string): Promise<SavedBoard | null> {
  const db = await openDb()
  try {
    const readTx = db.transaction([IDEA_STORE, BOARD_STORE], 'readonly')
    const [idea, board] = (await Promise.all([
      reqToPromise(readTx.objectStore(IDEA_STORE).get(id)),
      reqToPromise(readTx.objectStore(BOARD_STORE).get(id)),
    ])) as [IdeaSummary | undefined, SavedBoard | undefined]
    if (!idea || !board) return null
    return board
  } finally {
    db.close()
  }
}

async function browserLoadIdea(id: string): Promise<IdeaWithBoard | null> {
  const db = await openDb()
  try {
    const readTx = db.transaction([IDEA_STORE, BOARD_STORE], 'readonly')
    const ideaReq = readTx.objectStore(IDEA_STORE).get(id)
    const boardReq = readTx.objectStore(BOARD_STORE).get(id)
    const [idea, board] = (await Promise.all([reqToPromise(ideaReq), reqToPromise(boardReq)])) as [
      IdeaSummary | undefined,
      SavedBoard | undefined,
    ]
    if (!idea || !board) return null

    const opened: IdeaSummary = { ...idea, lastOpenedAt: new Date().toISOString() }
    const writeTx = db.transaction([IDEA_STORE, META_STORE], 'readwrite')
    writeTx.objectStore(IDEA_STORE).put(opened)
    writeTx.objectStore(META_STORE).put(id, ACTIVE_IDEA_KEY)
    await txDone(writeTx)
    return { idea: opened, board }
  } finally {
    db.close()
  }
}

async function browserLoadInitialIdea(): Promise<IdeaWithBoard & { ideas: IdeaSummary[] }> {
  const db = await openDb()
  try {
    const ideasTx = db.transaction([IDEA_STORE, META_STORE], 'readonly')
    const ideasReq = ideasTx.objectStore(IDEA_STORE).getAll()
    const activeReq = ideasTx.objectStore(META_STORE).get(ACTIVE_IDEA_KEY)
    const [rawIdeas, activeId] = (await Promise.all([reqToPromise(ideasReq), reqToPromise(activeReq)])) as [
      IdeaSummary[],
      string | undefined,
    ]
    const ideas = sortIdeas(rawIdeas)

    if (ideas.length > 0) {
      const preferred = activeId && ideas.some((idea) => idea.id === activeId) ? activeId : ideas[0].id
      const loaded = await browserLoadIdea(preferred)
      if (loaded) {
        const latestIdeas = await browserListIdeas()
        return { ...loaded, ideas: latestIdeas }
      }
    }

    const legacyBoard = await loadLegacyBoard(db)
    const initialBoard = legacyBoard ?? createStarterDemoBoard()
    const initialName = legacyBoard ? ideaNameFromBoard(legacyBoard) : 'Launch decision'
    const created = await browserCreateIdea(initialName, initialBoard)
    return { ...created, ideas: [created.idea] }
  } finally {
    db.close()
  }
}

async function browserCreateIdea(name: string, board: SavedBoard = emptyBoard()): Promise<IdeaWithBoard> {
  const db = await openDb()
  const now = new Date().toISOString()
  const id = newId('idea')
  const idea: IdeaSummary = {
    id,
    name: name.trim() || 'Untitled idea',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
  }
  const savedBoard: SavedBoard = { ...board, updatedAt: now }
  try {
    const tx = db.transaction([IDEA_STORE, BOARD_STORE, META_STORE], 'readwrite')
    tx.objectStore(IDEA_STORE).put(idea)
    tx.objectStore(BOARD_STORE).put(savedBoard, id)
    tx.objectStore(META_STORE).put(id, ACTIVE_IDEA_KEY)
    await txDone(tx)
    return { idea, board: savedBoard }
  } finally {
    db.close()
  }
}

async function browserSaveIdeaBoard(id: string, board: SavedBoard): Promise<IdeaSummary> {
  const db = await openDb()
  const now = new Date().toISOString()
  const savedBoard: SavedBoard = { ...board, updatedAt: now }
  try {
    const readTx = db.transaction(IDEA_STORE, 'readonly')
    const existing = (await reqToPromise(readTx.objectStore(IDEA_STORE).get(id))) as IdeaSummary | undefined
    const idea: IdeaSummary = {
      id,
      name: existing?.name ?? ideaNameFromBoard(savedBoard),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastOpenedAt: existing?.lastOpenedAt ?? now,
    }
    const writeTx = db.transaction([IDEA_STORE, BOARD_STORE], 'readwrite')
    writeTx.objectStore(IDEA_STORE).put(idea)
    writeTx.objectStore(BOARD_STORE).put(savedBoard, id)
    await txDone(writeTx)
    return idea
  } finally {
    db.close()
  }
}

function monotonicIsoTimestamp(...existing: (string | undefined)[]): string {
  let bestMs = Date.now()
  for (const value of existing) {
    if (!value) continue
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed) && parsed > bestMs) {
      bestMs = parsed
    }
  }
  return new Date(bestMs).toISOString()
}

async function browserSaveExistingIdeaBoard(
  id: string,
  board: SavedBoard,
): Promise<IdeaSummary | null> {
  const db = await openDb()
  try {
    const tx = db.transaction([IDEA_STORE, BOARD_STORE], 'readwrite')
    const existing = (await reqToPromise(tx.objectStore(IDEA_STORE).get(id))) as IdeaSummary | undefined
    if (!existing) {
      await txDone(tx)
      return null
    }
    const updatedAt = monotonicIsoTimestamp(existing.updatedAt, board.updatedAt)
    const savedBoard: SavedBoard = { ...board, updatedAt }
    const idea: IdeaSummary = {
      ...existing,
      updatedAt,
    }
    tx.objectStore(IDEA_STORE).put(idea)
    tx.objectStore(BOARD_STORE).put(savedBoard, id)
    await txDone(tx)
    return idea
  } finally {
    db.close()
  }
}

async function browserUpdateExistingIdeaBoard(
  id: string,
  transform: (board: SavedBoard) => SavedBoard | null,
): Promise<IdeaSummary | null> {
  const db = await openDb()
  try {
    const tx = db.transaction([IDEA_STORE, BOARD_STORE], 'readwrite')
    const ideaStore = tx.objectStore(IDEA_STORE)
    const boardStore = tx.objectStore(BOARD_STORE)
    const [existingIdea, existingBoard] = (await Promise.all([
      reqToPromise(ideaStore.get(id)),
      reqToPromise(boardStore.get(id)),
    ])) as [IdeaSummary | undefined, SavedBoard | undefined]
    if (!existingIdea || !existingBoard) {
      await txDone(tx)
      return null
    }
    let mutated: SavedBoard | null
    try {
      mutated = transform(structuredClone(existingBoard))
    } catch (error) {
      try {
        if (typeof tx.abort === 'function') tx.abort()
      } catch {
      }
      throw error
    }
    if (!mutated) {
      await txDone(tx)
      return null
    }
    const updatedAt = monotonicIsoTimestamp(
      existingIdea.updatedAt,
      existingBoard.updatedAt,
      mutated.updatedAt,
    )
    const savedBoard: SavedBoard = { ...mutated, updatedAt }
    const idea: IdeaSummary = {
      ...existingIdea,
      updatedAt,
    }
    ideaStore.put(idea)
    boardStore.put(savedBoard, id)
    await txDone(tx)
    return idea
  } finally {
    db.close()
  }
}

const MAX_DISK_BOARD_UPDATE_RETRIES = 5

async function diskUpdateExistingIdeaBoard(
  id: string,
  transform: (board: SavedBoard) => SavedBoard | null,
): Promise<IdeaSummary | null> {
  for (let attempt = 0; attempt <= MAX_DISK_BOARD_UPDATE_RETRIES; attempt += 1) {
    const existing = await diskReadIdeaBoard(id)
    if (!existing) return null
    const expectedUpdatedAt = existing.updatedAt
    const mutated = transform(structuredClone(existing))
    if (!mutated) return null
    const result = await diskSaveExistingIdeaBoardWithRevision(id, mutated, expectedUpdatedAt)
    if (result.status === 'saved') return result.idea
    if (result.status === 'not-found') return null
  }
  throw new Error(`Eido storage conflict persisted after ${MAX_DISK_BOARD_UPDATE_RETRIES + 1} attempts`)
}

async function browserRenameIdea(id: string, name: string): Promise<IdeaSummary | null> {
  const db = await openDb()
  try {
    const readTx = db.transaction(IDEA_STORE, 'readonly')
    const existing = (await reqToPromise(readTx.objectStore(IDEA_STORE).get(id))) as IdeaSummary | undefined
    if (!existing) return null
    const idea: IdeaSummary = {
      ...existing,
      name: name.trim() || existing.name,
      updatedAt: new Date().toISOString(),
    }
    const writeTx = db.transaction(IDEA_STORE, 'readwrite')
    writeTx.objectStore(IDEA_STORE).put(idea)
    await txDone(writeTx)
    return idea
  } finally {
    db.close()
  }
}

async function browserDeleteIdea(id: string): Promise<string | null> {
  let activeId: string | undefined
  const db = await openDb()
  try {
    const readTx = db.transaction(META_STORE, 'readonly')
    activeId = (await reqToPromise(readTx.objectStore(META_STORE).get(ACTIVE_IDEA_KEY))) as string | undefined
    const writeTx = db.transaction([IDEA_STORE, BOARD_STORE, META_STORE], 'readwrite')
    writeTx.objectStore(IDEA_STORE).delete(id)
    writeTx.objectStore(BOARD_STORE).delete(id)
    if (activeId === id) writeTx.objectStore(META_STORE).delete(ACTIVE_IDEA_KEY)
    await txDone(writeTx)
  } finally {
    db.close()
  }

  const remaining = await browserListIdeas()
  if (activeId && activeId !== id && remaining.some((idea) => idea.id === activeId)) return activeId
  if (remaining.length === 0) {
    const created = await browserCreateIdea('Untitled idea')
    return created.idea.id
  }
  const nextId = remaining[0].id
  await browserLoadIdea(nextId)
  return nextId
}

async function browserGetActiveIdeaId(): Promise<string | null> {
  const db = await openDb()
  try {
    const tx = db.transaction(META_STORE, 'readonly')
    return ((await reqToPromise(tx.objectStore(META_STORE).get(ACTIVE_IDEA_KEY))) as string | undefined) ?? null
  } finally {
    db.close()
  }
}

export interface IdeaStore {
  listIdeas(): Promise<IdeaSummary[]>
  loadIdea(id: string): Promise<IdeaWithBoard | null>
  readIdeaBoard(id: string): Promise<SavedBoard | null>
  loadInitialIdea(): Promise<IdeaWithBoard & { ideas: IdeaSummary[] }>
  createIdea(name: string, board: SavedBoard): Promise<IdeaWithBoard>
  saveIdeaBoard(id: string, board: SavedBoard): Promise<IdeaSummary>
  saveExistingIdeaBoard(id: string, board: SavedBoard): Promise<IdeaSummary | null>
  updateExistingIdeaBoard(
    id: string,
    transform: (board: SavedBoard) => SavedBoard | null,
  ): Promise<IdeaSummary | null>
  renameIdea(id: string, name: string): Promise<IdeaSummary | null>
  deleteIdea(id: string): Promise<string | null>
  getActiveIdeaId(): Promise<string | null>
}

const diskIdeaStore: IdeaStore = {
  listIdeas: diskListIdeas,
  loadIdea: diskLoadIdea,
  readIdeaBoard: diskReadIdeaBoard,
  async loadInitialIdea() {
    try {
      const browserStore = await readMeaningfulBrowserStore()
      if (browserStore) await diskImportBrowserStore(browserStore)
    } catch {
    }
    return diskLoadInitialIdea()
  },
  createIdea: diskCreateIdea,
  saveIdeaBoard: diskSaveIdeaBoard,
  saveExistingIdeaBoard: diskSaveExistingIdeaBoard,
  updateExistingIdeaBoard: diskUpdateExistingIdeaBoard,
  renameIdea: diskRenameIdea,
  deleteIdea: diskDeleteIdea,
  async getActiveIdeaId() {
    return (await diskLoadInitialIdea()).idea.id
  },
}

const browserIdeaStore: IdeaStore = {
  listIdeas: browserListIdeas,
  loadIdea: browserLoadIdea,
  readIdeaBoard: browserReadIdeaBoard,
  loadInitialIdea: browserLoadInitialIdea,
  createIdea: browserCreateIdea,
  saveIdeaBoard: browserSaveIdeaBoard,
  saveExistingIdeaBoard: browserSaveExistingIdeaBoard,
  updateExistingIdeaBoard: browserUpdateExistingIdeaBoard,
  renameIdea: browserRenameIdea,
  deleteIdea: browserDeleteIdea,
  getActiveIdeaId: browserGetActiveIdeaId,
}

async function resolveStore(): Promise<IdeaStore> {
  return (await chooseStorage()).backend === 'disk' ? diskIdeaStore : browserIdeaStore
}

export async function listIdeas(): Promise<IdeaSummary[]> {
  return (await resolveStore()).listIdeas()
}

export async function loadIdea(id: string): Promise<IdeaWithBoard | null> {
  return (await resolveStore()).loadIdea(id)
}

export async function readIdeaBoard(id: string): Promise<SavedBoard | null> {
  return (await resolveStore()).readIdeaBoard(id)
}

export async function loadInitialIdea(): Promise<IdeaWithBoard & { ideas: IdeaSummary[] }> {
  return (await resolveStore()).loadInitialIdea()
}

export async function createIdea(name: string, board: SavedBoard = emptyBoard()): Promise<IdeaWithBoard> {
  return (await resolveStore()).createIdea(name, board)
}

export async function saveIdeaBoard(id: string, board: SavedBoard): Promise<IdeaSummary> {
  return (await resolveStore()).saveIdeaBoard(id, board)
}

export async function saveExistingIdeaBoard(
  id: string,
  board: SavedBoard,
): Promise<IdeaSummary | null> {
  return (await resolveStore()).saveExistingIdeaBoard(id, board)
}

export async function updateExistingIdeaBoard(
  id: string,
  transform: (board: SavedBoard) => SavedBoard | null,
): Promise<IdeaSummary | null> {
  return (await resolveStore()).updateExistingIdeaBoard(id, transform)
}

export async function renameIdea(id: string, name: string): Promise<IdeaSummary | null> {
  return (await resolveStore()).renameIdea(id, name)
}

export async function deleteIdea(id: string): Promise<string | null> {
  return (await resolveStore()).deleteIdea(id)
}

export async function getActiveIdeaId(): Promise<string | null> {
  return (await resolveStore()).getActiveIdeaId()
}

export async function readIdeaBoardReadOnly(id: string): Promise<SavedBoard | null> {
  const storage = await chooseStorage()
  if (storage.backend === 'browser') {
    const db = await openDb()
    try {
      const tx = db.transaction(BOARD_STORE, 'readonly')
      const board = (await reqToPromise(tx.objectStore(BOARD_STORE).get(id))) as SavedBoard | undefined
      return board ?? null
    } finally {
      db.close()
    }
  }
  const loaded = await diskLoadIdea(id)
  return loaded?.board ?? null
}

export async function listAllSavedBoardsReadOnly(): Promise<Record<string, SavedBoard>> {
  const storage = await chooseStorage()
  if (storage.backend === 'disk') {
    return diskListAllBoardsReadOnly()
  }
  const db = await openDb()
  try {
    const tx = db.transaction([IDEA_STORE, BOARD_STORE], 'readonly')
    const ideas = (await reqToPromise(tx.objectStore(IDEA_STORE).getAll())) as IdeaSummary[]
    const boards: Record<string, SavedBoard> = {}
    const boardStore = tx.objectStore(BOARD_STORE)
    await Promise.all(
      ideas.map(async (idea) => {
        const board = (await reqToPromise(boardStore.get(idea.id))) as SavedBoard | undefined
        if (board) boards[idea.id] = board
      }),
    )
    return boards
  } finally {
    db.close()
  }
}

async function readMeaningfulBrowserStore(): Promise<BrowserStoreSnapshot | null> {
  const db = await openDb()
  try {
    const tx = db.transaction([IDEA_STORE, BOARD_STORE, META_STORE], 'readonly')
    const ideasReq = tx.objectStore(IDEA_STORE).getAll()
    const activeReq = tx.objectStore(META_STORE).get(ACTIVE_IDEA_KEY)
    const [rawIdeas, activeId] = (await Promise.all([reqToPromise(ideasReq), reqToPromise(activeReq)])) as [
      IdeaSummary[],
      string | undefined,
    ]
    const boards: Record<string, SavedBoard> = {}
    if (rawIdeas.length > 0) {
      const boardTx = db.transaction(BOARD_STORE, 'readonly')
      const boardStore = boardTx.objectStore(BOARD_STORE)
      await Promise.all(
        rawIdeas.map(async (idea) => {
          const board = (await reqToPromise(boardStore.get(idea.id))) as SavedBoard | undefined
          if (board) boards[idea.id] = board
        }),
      )
    }

    const meaningfulIdeas = rawIdeas.filter((idea) => isMeaningfulIdea(idea, boards[idea.id]))
    if (meaningfulIdeas.length > 0) {
      return {
        version: 1,
        ideas: meaningfulIdeas,
        boards: Object.fromEntries(meaningfulIdeas.map((idea) => [idea.id, boards[idea.id]])),
        activeIdeaId: activeId && meaningfulIdeas.some((idea) => idea.id === activeId) ? activeId : meaningfulIdeas[0].id,
      }
    }

    const legacyBoard = await loadLegacyBoard(db)
    if (legacyBoard && boardHasContent(legacyBoard)) {
      const now = new Date().toISOString()
      const idea: IdeaSummary = {
        id: newId('idea'),
        name: ideaNameFromBoard(legacyBoard),
        createdAt: now,
        updatedAt: legacyBoard.updatedAt || now,
        lastOpenedAt: now,
      }
      return {
        version: 1,
        ideas: [idea],
        boards: { [idea.id]: legacyBoard },
        activeIdeaId: idea.id,
      }
    }

    return null
  } finally {
    db.close()
  }
}

function isMeaningfulIdea(idea: IdeaSummary, board?: SavedBoard): boolean {
  if (!board) return false
  if (idea.name.trim() && idea.name.trim() !== 'Untitled idea') return true
  return boardHasContent(board)
}

function boardHasContent(board: SavedBoard): boolean {
  return board.cards.length > 0 || board.connections.length > 0 || board.outputs.length > 0 || board.runs.length > 0
}

export type DebouncedSaveSource<T = SavedBoard> = T | (() => T)

export type DebouncedSaver<T = SavedBoard> = ((source: DebouncedSaveSource<T>) => void) & {
  flush: () => Promise<void>
}

export function makeDebouncedSaver<T>(
  delayMs: number,
  onState: (s: 'saving' | 'saved' | 'failed') => void,
  save: (value: T) => Promise<void>,
): DebouncedSaver<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  let latest: DebouncedSaveSource<T> | null = null
  let failedSource: DebouncedSaveSource<T> | null = null
  let lastError: unknown = null
  let drainPromise: Promise<void> | null = null
  let flushActive = false

  const drain = async () => {
    while (latest && (!timer || flushActive)) {
      const source = latest
      latest = null

      let toSave: T
      try {
        toSave = typeof source === 'function' ? (source as () => T)() : source
      } catch (error) {
        if (!latest) failedSource = source
        lastError = error
        onState('failed')
        return
      }

      onState('saving')
      try {
        await save(toSave)
        failedSource = null
        lastError = null
        if (!latest) onState('saved')
      } catch (error) {
        if (!latest) failedSource = source
        lastError = error
        onState('failed')
        return
      }
    }
  }

  const startDrain = () => {
    if (!drainPromise) {
      const promise = drain()
      const tracked = promise.finally(() => {
        if (drainPromise === tracked) drainPromise = null
      })
      drainPromise = tracked
    }
    return drainPromise
  }

  const schedule = ((source: DebouncedSaveSource<T>) => {
    latest = source
    failedSource = null
    if (timer) clearTimeout(timer)
    timer = null
    if (flushActive) {
      void startDrain()
      return
    }
    timer = setTimeout(() => {
      timer = null
      void startDrain()
    }, delayMs)
  }) as DebouncedSaver<T>

  schedule.flush = async () => {
    flushActive = true
    if (timer) clearTimeout(timer)
    timer = null
    try {
      if (!latest && failedSource) {
        latest = failedSource
        failedSource = null
      }
      while (latest || drainPromise) await startDrain()
      if (lastError) throw lastError
    } finally {
      flushActive = false
    }
  }

  return schedule
}
