// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { Profiler } from 'react'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import * as groupDigest from '../../brain/groupDigestFreshness'
import { DEFAULT_COMPRESSION_PROMPT, groupPromptForEditing } from '../../brain/groupDigestFreshness'
import { modelLabel } from '../../brain/models'
import {
  resetOpenRouterCatalogForTests,
  seedOpenRouterCatalogForTests,
  type OpenRouterCatalogModel,
} from '../../brain/openRouterCatalog'
import * as runEngine from '../../brain/runEngine'
import type { RunOutcome } from '../../brain/runEngine'
import { useGraph } from '../../graph/store'
import type { Card, Connection, Output, OutputVersion, RunRecord } from '../../graph/types'
import { readModContext, sentSentences } from '../../mods/prompt'
import { createSeedMod } from '../../mods/seeds'
import * as clipboard from '../../shared/clipboardText'
import { contextGoToCardLabel, contextMovedAnnouncement, words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { boardSnapshotNow } from '../graphSelectors'
import {
  GroupCard,
  GroupContentsReading,
  groupMemberDetailsProjectionCountForTests,
  resetGroupMemberDetailsProjectionCountForTests,
} from './GroupCard'

vi.mock('../../brain/openRouterCatalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../brain/openRouterCatalog')>()
  return {
    ...actual,
    ensureOpenRouterCatalogFresh: vi.fn(async () => {}),
  }
})

type GraphState = ReturnType<typeof useGraph.getState>

const GROUP = 'group'
const ALPHA_MODEL = 'test/alpha-model'
const BETA_MODEL = 'test/beta-model'
const LEGACY_DEFAULT =
  'Compress these cards into a short, useful version. Keep the useful distinctions, preserve constraints, and do not add new ideas.'

const NOW_SEC = Math.floor(Date.now() / 1000)
const CATALOG: OpenRouterCatalogModel[] = [ALPHA_MODEL, BETA_MODEL].map((id, index) => ({
  id,
  name: index === 0 ? 'Alpha Model' : 'Beta Model',
  vendor: 'test',
  created: NOW_SEC - (index + 2) * 86_400,
  contextLength: 128_000,
  promptPerMillion: 1,
  completionPerMillion: 2,
  supportsTools: true,
  supportsReasoning: true,
  supportsVision: false,
  isFree: false,
  isVariant: false,
  weeklyRank: index + 1,
  intelligenceIndex: 40,
}))

const ACTION_KEYS = [
  'setGroupCompressionPrompt',
  'recordCardContentEdited',
  'reorderGroupMembers',
  'setCardAiModel',
  'setCardTitle',
  'chooseVersion',
  'setVersionAccepted',
  'setActiveTool',
  'requestCardFocus',
  'deleteCard',
  'setKeyPromptOpen',
  'dismissSourceChanges',
] as const
type ActionKey = typeof ACTION_KEYS[number]

const originalActions = Object.fromEntries(
  ACTION_KEYS.map((key) => [key, useGraph.getState()[key]]),
) as Pick<GraphState, ActionKey>

function wrapAction<K extends ActionKey>(key: K) {
  const original = originalActions[key] as (...args: unknown[]) => unknown
  const spy = vi.fn((...args: unknown[]) => original(...args))
  useGraph.setState({ [key]: spy } as unknown as Partial<GraphState>)
  return spy
}

function note(id: string, title: string, text: string, y = 0, extra: Partial<Card> = {}): Card {
  return {
    id,
    kind: 'note',
    title,
    blocks: [{ id: `${id}-body`, text }],
    position: { x: -300, y },
    groupId: GROUP,
    ...extra,
  }
}

const alpha = note('alpha', 'Alpha', 'Alpha fact.', 0)
const bravo = note('bravo', 'Bravo', 'Bravo fact.', 120)
const charlie = note('charlie', 'Charlie', 'Charlie fact.', 240)

function groupCard(extra: Partial<Card> = {}): Card {
  return {
    id: GROUP,
    kind: 'group',
    title: 'Launch group',
    blocks: [{ id: 'group-body', text: '' }],
    position: { x: 500, y: 100 },
    model: ALPHA_MODEL,
    ...extra,
  }
}

function version(id: string, number: number, text: string, extra: Partial<OutputVersion> = {}): OutputVersion {
  return {
    id,
    number,
    text,
    fromRunId: `run-${id}`,
    createdAt: `2026-07-18T00:00:0${number}.000Z`,
    ...extra,
  }
}

function groupOutput(versions: OutputVersion[], chosenVersionId?: string): Output {
  return { id: 'group-output', resultCardId: GROUP, chosenVersionId, versions }
}

function doneRun(versionId: string, model = ALPHA_MODEL): RunRecord {
  return {
    id: `run-${versionId}`,
    askAiCardId: GROUP,
    producedVersionId: versionId,
    kind: 'groupDigest',
    startedAt: '2026-07-18T00:00:00.000Z',
    finishedAt: '2026-07-18T00:00:01.000Z',
    model,
    usedCardIds: ['alpha'],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: 'Frozen group instruction',
    status: 'done',
  }
}

const done = (versionId = 'new-version'): RunOutcome => ({
  ok: true,
  status: 'done',
  versionId,
  artifacts: Object.freeze([]),
})
const canceled = (): RunOutcome => ({ ok: true, status: 'canceled', artifacts: Object.freeze([]) })
const failed = (reason: 'failed' | 'no-key'): RunOutcome => ({
  ok: false,
  reason,
  message: reason === 'no-key' ? 'noKey' : 'Provider unavailable',
  artifacts: Object.freeze([]),
})

function reset({
  cards,
  connections = [],
  outputs = [],
  runs = [],
}: {
  cards: Card[]
  connections?: Connection[]
  outputs?: Output[]
  runs?: RunRecord[]
}) {
  useGraph.setState((state) => ({
    cards,
    connections,
    outputs,
    runs,
    intentLog: [],
    undoStack: [],
    redoStack: [],
    selection: null,
    selectedCardIds: [],
    activeTool: 'select',
    hydrated: false,
    keyPromptOpen: false,
    cardFocusRequest: null,
    settings: {
      ...state.settings,
      provider: 'openrouter',
      apiKey: 'test-key',
      model: ALPHA_MODEL,
      models: [ALPHA_MODEL, BETA_MODEL],
      recommendedModelCatalog: [ALPHA_MODEL, BETA_MODEL],
      reasoningEffort: 'medium',
      systemPrompt: '',
    },
    ...originalActions,
  }))
}

function props(): NodeProps {
  return { id: GROUP, selected: true, data: { selectedCardCount: 1 } } as unknown as NodeProps
}

function renderGroup() {
  return render(
    <OverlayProvider>
      <ReactFlowProvider>
        <GroupCard {...props()} />
      </ReactFlowProvider>
    </OverlayProvider>,
  )
}

type User = ReturnType<typeof userEvent.setup>

async function openDetails(user: User) {
  await user.click(screen.getByRole('button', { name: words.groupDetails }))
  return screen.findByRole('dialog', { name: words.groupDetailsTitle })
}

function storeGroup() {
  return useGraph.getState().cards.find((card) => card.id === GROUP)
}

function memberIds() {
  return useGraph.getState().cards.filter((card) => card.groupId === GROUP).map((card) => card.id)
}

function memberRow(dialog: HTMLElement, cardId: string) {
  return dialog.querySelector<HTMLElement>(`.group-context .context-item[data-card-id="${cardId}"]`)!
}

function memberDisclosure(dialog: HTMLElement, cardId: string) {
  return memberRow(dialog, cardId).querySelector<HTMLButtonElement>(':scope > .context-item__head > .context-item__disclosure')!
}

function memberBody(dialog: HTMLElement, cardId: string) {
  return memberRow(dialog, cardId).querySelector<HTMLElement>(':scope > .context-item__body')!
}

function renderedMemberOrder(dialog: HTMLElement) {
  return Array.from(
    dialog.querySelectorAll<HTMLElement>('.group-context .context-list > .context-surface__row-slot > .context-item'),
    (row) => row.dataset.cardId,
  )
}

function composerBar(dialog: HTMLElement) {
  return dialog.querySelector<HTMLElement>('.group-compaction-composer > .ask-composer-bar')!
}

function compactButton(dialog: HTMLElement) {
  return within(composerBar(dialog)).getByRole('button', { name: /^(Compact|Cancel)$/ })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

async function finishExit(element: HTMLElement) {
  const backdrop = element.closest<HTMLElement>('.e-overlay-backdrop')!
  await waitFor(() => expect(backdrop).toHaveAttribute('data-state', 'exiting'))
  fireEvent.transitionEnd(backdrop, { propertyName: 'opacity' })
}

let runSpy: MockInstance<typeof runEngine.runGroupCompression>
let cancelSpy: MockInstance<typeof runEngine.cancelAiRun>
const fetchSpy = vi.fn(async () => {
  throw new Error('No network in Group Details tests')
})

beforeEach(() => {
  HTMLElement.prototype.scrollTo = () => undefined
  localStorage.clear()
  resetOpenRouterCatalogForTests()
  seedOpenRouterCatalogForTests(CATALOG)
  vi.stubGlobal('fetch', fetchSpy)
  fetchSpy.mockClear()
  resetGroupMemberDetailsProjectionCountForTests()
  runSpy = vi.spyOn(runEngine, 'runGroupCompression').mockResolvedValue(done())
  cancelSpy = vi.spyOn(runEngine, 'cancelAiRun').mockImplementation(() => undefined)
  reset({ cards: [alpha, bravo, groupCard()] })
})

afterEach(() => {
  cleanup()
  document.getElementById('eido-overlay-root')?.remove()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetOpenRouterCatalogForTests()
  useGraph.setState({ ...originalActions })
})

describe('Group contents reading', () => {
  function relationships() {
    return document.querySelector('.group-contents-reading__relationships')
  }

  function setWire(update: (wire: Connection) => Connection) {
    act(() => useGraph.setState(({ connections }) => ({
      connections: connections.map((wire) => (wire.id === 'alpha-bravo' ? update(wire) : wire)),
    })))
  }

  it('re-renders relationships at once when a wire between members is added, changed or removed', () => {
    reset({ cards: [groupCard(), alpha, bravo, note('outside', 'Outside', 'Not a member.', 0, { groupId: undefined })] })
    render(<GroupContentsReading groupId={GROUP} />)
    expect(relationships()).toBeNull()

    act(() => useGraph.setState(({ connections }) => ({
      connections: [
        ...connections,
        {
          id: 'alpha-bravo',
          from: { cardId: 'alpha' },
          to: { cardId: 'bravo' },
          strength: 'strong',
          polarity: 'helps',
          role: 'feeds',
        },
      ],
    })))
    expect(relationships()).toHaveTextContent(/^Alpha supports Bravo as primary context\.$/)

    setWire((wire) => ({ ...wire, strength: 'weak' }))
    expect(relationships()).toHaveTextContent(/^Alpha supports Bravo as secondary context\.$/)

    setWire((wire) => ({ ...wire, polarity: 'pushesAgainst' }))
    expect(relationships()).toHaveTextContent(/^Alpha creates a light constraint or tension for Bravo\.$/)

    setWire((wire) => ({ ...wire, role: 'modifies' }))
    expect(relationships()).toHaveTextContent(/^Alpha modifies how Bravo should be interpreted\.$/)

    act(() => useGraph.setState(({ cards }) => ({
      cards: cards.map((card) => (card.id === 'alpha' ? { ...card, title: 'Alpha prime' } : card)),
    })))
    expect(relationships()).toHaveTextContent(/^Alpha prime modifies how Bravo should be interpreted\.$/)
    expect(screen.getByRole('heading', { name: 'Alpha prime' })).toBeVisible()

    act(() => useGraph.setState(({ connections }) => ({
      connections: [
        ...connections,
        { id: 'bravo-outside', from: { cardId: 'bravo' }, to: { cardId: 'outside' }, strength: 'strong', polarity: 'helps', role: 'feeds' },
      ],
    })))
    expect(relationships()).not.toHaveTextContent('Outside')

    act(() => useGraph.setState(({ connections }) => ({
      connections: connections.filter((wire) => wire.id !== 'alpha-bravo'),
    })))
    expect(relationships()).toBeNull()
  })

  it('reads only its members and their wires, so an edit elsewhere never scans the Board or re-renders', () => {
    const reads = { outsideCard: 0, outsideWire: 0 }
    const outsideCard = new Proxy(note('outside', 'Outside', 'Not a member.', 0, { groupId: undefined }), {
      get(target, key, receiver) {
        reads.outsideCard += 1
        return Reflect.get(target, key, receiver)
      },
    })
    const outsideWire = new Proxy<Connection>({
      id: 'outside-elsewhere',
      from: { cardId: 'outside' },
      to: { cardId: 'elsewhere' },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    }, {
      get(target, key, receiver) {
        reads.outsideWire += 1
        return Reflect.get(target, key, receiver)
      },
    })
    const memberWire: Connection = {
      id: 'alpha-bravo', from: { cardId: 'alpha' }, to: { cardId: 'bravo' }, strength: 'strong', polarity: 'helps', role: 'feeds',
    }
    const other = note('other', 'Other', 'Elsewhere on the Board.', 0, { groupId: undefined })
    reset({ cards: [outsideCard, groupCard(), alpha, bravo, other], connections: [outsideWire, memberWire] })
    let commits = 0
    render(
      <Profiler id="reading" onRender={() => { commits += 1 }}>
        <GroupContentsReading groupId={GROUP} />
      </Profiler>,
    )
    expect(relationships()).toHaveTextContent(/^Alpha supports Bravo as primary context\.$/)
    const settledCommits = commits

    reads.outsideCard = 0
    act(() => useGraph.setState(({ connections }) => ({
      connections: [...connections, { ...memberWire, id: 'other-elsewhere', from: { cardId: 'other' }, to: { cardId: 'elsewhere' } }],
    })))
    expect(reads.outsideCard).toBe(0)

    reads.outsideWire = 0
    act(() => useGraph.setState(({ cards }) => ({
      cards: cards.map((card) => (card.id === 'other' ? { ...card, title: 'Other renamed' } : card)),
    })))
    expect(reads.outsideWire).toBe(0)

    expect(commits).toBe(settledCommits)
    expect(relationships()).toHaveTextContent(/^Alpha supports Bravo as primary context\.$/)

    act(() => useGraph.setState(({ connections }) => ({
      connections: connections.map((wire) => (wire.id === 'alpha-bravo' ? { ...wire, strength: 'weak' } : wire)),
    })))
    expect(relationships()).toHaveTextContent(/^Alpha supports Bravo as secondary context\.$/)
    expect(commits).toBeGreaterThan(settledCommits)
  })

  it('renders each member attachment once and states an empty Group plainly', () => {
    const chart = {
      id: 'chart',
      kind: 'image' as const,
      name: 'chart.png',
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AAAA',
      size: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    reset({ cards: [groupCard(), { ...alpha, assets: [chart] }, bravo] })
    const view = render(<GroupContentsReading groupId={GROUP} />)
    expect(screen.getAllByText('image: chart.png')).toHaveLength(1)
    view.unmount()

    reset({ cards: [groupCard()] })
    render(<GroupContentsReading groupId={GROUP} />)
    expect(screen.getByText('No cards in this group.')).toBeVisible()
    expect(screen.queryByText(/drag/i)).toBeNull()
  })
})

describe('Group Details membership', () => {
  it('shows an empty Group with nothing to compact', async () => {
    const user = userEvent.setup()
    reset({ cards: [groupCard()] })
    const view = renderGroup()
    expect(view.container.querySelector('.group-head-meta')).toHaveTextContent(`0 ${words.groupItemPlural}`)
    const dialog = await openDetails(user)

    const context = within(dialog).getByRole('region', { name: words.peekTitle })
    expect(context.querySelector('.group-context__heading .e-badge')).toHaveTextContent(/^0$/)
    expect(within(context).getByText(words.groupNoMembers)).toHaveClass('group-empty')
    expect(within(context).getByText('No cards in this group.')).toBeVisible()
    expect(within(context).queryByText(/drag/i)).toBeNull()
    expect(context.querySelector('.context-list')).toBeNull()

    const compact = compactButton(dialog)
    expect(compact).toHaveAccessibleName(words.groupCompress)
    expect(compact).toBeDisabled()
    fireEvent.click(compact)
    expect(runSpy).not.toHaveBeenCalled()
    expect(dialog.querySelector('.group-version-review')).toBeNull()
  })

  it('lists one member without a grip and several members in Board order with grips', async () => {
    const user = userEvent.setup()
    reset({ cards: [alpha, groupCard()] })
    const view = renderGroup()
    const headMeta = view.container.querySelector('.group-head-meta')!
    expect(headMeta).toHaveTextContent(`1 ${words.groupItemSingular}`)
    const dialog = await openDetails(user)
    const context = within(dialog).getByRole('region', { name: words.peekTitle })
    const list = within(context).getByRole('list', { name: words.peekTitle })

    expect(context.querySelector('.e-badge')).toHaveTextContent(/^1$/)
    expect(renderedMemberOrder(dialog)).toEqual(['alpha'])
    expect(memberRow(dialog, 'alpha')).toHaveAttribute('data-kind', 'member')
    expect(memberDisclosure(dialog, 'alpha')).toHaveTextContent('Alpha')
    expect(within(list).queryByRole('button', { name: words.dragToRearrange })).toBeNull()
    expect(compactButton(dialog)).toBeEnabled()

    act(() => {
      useGraph.setState(({ cards }) => ({ cards: [...cards.filter((card) => card.id !== GROUP), bravo, charlie, groupCard()] }))
    })
    expect(renderedMemberOrder(dialog)).toEqual(['alpha', 'bravo', 'charlie'])
    expect(context.querySelector('.e-badge')).toHaveTextContent(/^3$/)
    expect(headMeta).toHaveTextContent(`3 ${words.groupItemPlural}`)
    const grips = within(list).getAllByRole('button', { name: words.dragToRearrange })
    expect(grips).toHaveLength(3)
    for (const handle of grips) expect(handle).toHaveAttribute('draggable', 'true')
    for (const slot of list.querySelectorAll(':scope > .context-surface__row-slot')) {
      expect(slot).toHaveAttribute('data-band', 'members')
    }
  })
})

describe('Group Details compaction composer', () => {
  it('shows the informational Auto pill and the exact cue', async () => {
    const user = userEvent.setup()
    renderGroup()
    const dialog = await openDetails(user)
    const compaction = within(dialog).getByRole('region', { name: words.settingsCompactionTitle })
    expect(within(compaction).getByRole('heading', { name: words.settingsCompactionTitle })).toHaveClass('t-title')

    const auto = compaction.querySelector<HTMLElement>('.group-compaction__heading > .e-chip')!
    expect(auto.textContent).toBe(words.compactionWhenNeeded)
    expect(auto.textContent).toBe('Auto')
    expect(auto.tagName).toBe('SPAN')
    expect(auto).toHaveClass('e-chip--scope')
    expect(auto).not.toHaveAttribute('tabindex')
    for (const role of ['button', 'switch', 'checkbox', 'menu'] as const) {
      expect(within(compaction).queryByRole(role, { name: 'Auto' })).toBeNull()
    }

    const cue = compaction.querySelector('.group-compaction__cue')!
    expect(cue.textContent).toBe('Compacts automatically when used. Run now to preview.')
    expect(cue).toBeVisible()
  })

  it('labels the Compaction prompt for assistive technology', async () => {
    const user = userEvent.setup()
    renderGroup()
    const dialog = await openDetails(user)
    const prompts = within(dialog).getAllByRole('textbox', { name: words.groupPrompt })
    expect(prompts).toHaveLength(1)
    const prompt = prompts[0]!
    expect(words.groupPrompt).toBe('Compaction prompt')
    expect(prompt.tagName).toBe('TEXTAREA')
    expect(prompt).toHaveAttribute('id', `group-prompt-${GROUP}`)
    expect(prompt).toHaveAttribute('placeholder', words.groupPromptPlaceholder)
    expect(prompt).toHaveClass('ask-composer-input', 'group-compaction-input')
    expect(prompt).toHaveValue(DEFAULT_COMPRESSION_PROMPT)
    expect(prompt.closest('.group-compaction-composer')).toHaveClass('ask-composer')
    expect(within(dialog).getByRole('textbox', { name: words.groupName })).toHaveAttribute('id', `group-name-${GROUP}`)
  })

  it('shows Reset only for a changed prompt and records one edit per pointer Reset session', async () => {
    const user = userEvent.setup()
    const record = wrapAction('recordCardContentEdited')
    const setPrompt = wrapAction('setGroupCompressionPrompt')
    renderGroup()
    const dialog = await openDetails(user)
    const prompt = within(dialog).getByRole('textbox', { name: words.groupPrompt })
    expect(within(dialog).queryByRole('button', { name: words.groupReset })).toBeNull()

    await user.clear(prompt)
    expect(prompt).toHaveValue('')
    expect(storeGroup()?.compressionPrompt).toBe('')
    expect(within(dialog).getByRole('button', { name: words.groupReset })).toBeVisible()
    await user.type(prompt, 'Keep decisions only.')
    expect(prompt).toHaveValue('Keep decisions only.')
    expect(storeGroup()?.compressionPrompt).toBe('Keep decisions only.')
    expect(setPrompt).toHaveBeenLastCalledWith(GROUP, 'Keep decisions only.')
    expect(record).not.toHaveBeenCalled()

    await user.tab()
    expect(record).toHaveBeenCalledExactlyOnceWith(GROUP, 'groupPrompt')

    await user.click(prompt)
    await user.keyboard(' Now.')
    expect(storeGroup()?.compressionPrompt).toBe('Keep decisions only. Now.')
    await user.click(within(dialog).getByRole('button', { name: words.groupReset }))
    expect(prompt).toHaveFocus()
    expect(prompt).toHaveValue(DEFAULT_COMPRESSION_PROMPT)
    expect(storeGroup()?.compressionPrompt).toBe(DEFAULT_COMPRESSION_PROMPT)
    expect(within(dialog).queryByRole('button', { name: words.groupReset })).toBeNull()
    expect(record).toHaveBeenCalledTimes(2)
    expect(record).toHaveBeenLastCalledWith(GROUP, 'groupPrompt')

    await user.tab()
    expect(record).toHaveBeenCalledTimes(2)
    expect(runSpy).not.toHaveBeenCalled()
    expect(storeGroup()?.model).toBe(ALPHA_MODEL)
  })

  it('records a keyboard Reset once after the edit was already committed', async () => {
    const user = userEvent.setup()
    const record = wrapAction('recordCardContentEdited')
    renderGroup()
    const dialog = await openDetails(user)
    const prompt = within(dialog).getByRole('textbox', { name: words.groupPrompt })

    await user.click(prompt)
    await user.keyboard(' Extra.')
    expect(prompt).toHaveValue(`${DEFAULT_COMPRESSION_PROMPT} Extra.`)
    await user.tab()
    await user.tab()
    const reset = within(dialog).getByRole('button', { name: words.groupReset })
    expect(reset).toHaveFocus()
    expect(record).toHaveBeenCalledTimes(1)

    await user.keyboard('{Enter}')
    expect(prompt).toHaveValue(DEFAULT_COMPRESSION_PROMPT)
    expect(record).toHaveBeenCalledTimes(2)
    expect(prompt).toHaveFocus()

    await user.tab()
    expect(record).toHaveBeenCalledTimes(2)
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('normalizes only the exact legacy default and keeps any other text verbatim', async () => {
    const user = userEvent.setup()
    const setPrompt = wrapAction('setGroupCompressionPrompt')
    reset({ cards: [alpha, groupCard({ compressionPrompt: LEGACY_DEFAULT })] })
    useGraph.setState({ setGroupCompressionPrompt: setPrompt as unknown as GraphState['setGroupCompressionPrompt'] })
    renderGroup()
    const dialog = await openDetails(user)
    const prompt = within(dialog).getByRole('textbox', { name: words.groupPrompt })

    expect(prompt).toHaveValue(DEFAULT_COMPRESSION_PROMPT)
    expect(within(dialog).queryByRole('button', { name: words.groupReset })).toBeNull()
    expect(storeGroup()?.compressionPrompt).toBe(LEGACY_DEFAULT)
    expect(setPrompt).not.toHaveBeenCalled()

    const setStored = (compressionPrompt: string | undefined) => act(() => {
      useGraph.setState(({ cards }) => ({
        cards: cards.map((card) => card.id === GROUP ? { ...card, compressionPrompt } : card),
      }))
    })

    setStored(`${LEGACY_DEFAULT} `)
    expect(prompt).toHaveValue(`${LEGACY_DEFAULT} `)
    expect(within(dialog).getByRole('button', { name: words.groupReset })).toBeVisible()

    setStored('   ')
    expect(prompt).toHaveValue('   ')
    expect(within(dialog).getByRole('button', { name: words.groupReset })).toBeVisible()
    await user.click(within(composerBar(dialog)).getByRole('button', { name: words.groupRawPrompt }))
    const raw = dialog.querySelector('.context-surface__raw-text')!
    expect(raw.textContent!.startsWith(`${DEFAULT_COMPRESSION_PROMPT}\n\n`)).toBe(true)

    setStored(undefined)
    expect(prompt).toHaveValue(DEFAULT_COMPRESSION_PROMPT)
    expect(within(dialog).queryByRole('button', { name: words.groupReset })).toBeNull()
    setStored(DEFAULT_COMPRESSION_PROMPT)
    expect(within(dialog).queryByRole('button', { name: words.groupReset })).toBeNull()

    expect(groupPromptForEditing({ compressionPrompt: undefined })).toBe(DEFAULT_COMPRESSION_PROMPT)
    expect(groupPromptForEditing({ compressionPrompt: LEGACY_DEFAULT })).toBe(DEFAULT_COMPRESSION_PROMPT)
    expect(groupPromptForEditing({ compressionPrompt: 'Keep it short.' })).toBe('Keep it short.')
    expect(setPrompt).not.toHaveBeenCalled()
  })

  it('configures a ghost ModelPicker with no standalone Model label', async () => {
    const user = userEvent.setup()
    renderGroup()
    const dialog = await openDetails(user)
    const bar = composerBar(dialog)
    const picker = within(bar).getByRole('combobox', { name: words.modelLabel })
    expect(picker).toHaveClass('e-picker', 'e-picker--ghost', 'ask-composer-model', 'group-compaction-model')
    expect(picker.closest('.ask-composer-bar__left')).not.toBeNull()
    expect(picker).toHaveTextContent('Alpha Model')
    expect(picker).toBeEnabled()
    expect(picker).toHaveAttribute('aria-expanded', 'false')
    expect(within(dialog).queryByText(words.modelLabel)).toBeNull()
    expect(dialog.querySelectorAll('label')).toHaveLength(1)

    const right = bar.querySelector('.ask-composer-bar__right')!
    expect(Array.from(right.querySelectorAll('button'), (button) => button.getAttribute('aria-label') ?? button.textContent))
      .toEqual([words.groupRawPrompt, words.groupCompress])

    act(() => {
      useGraph.setState(({ cards, settings }) => ({
        cards: cards.map((card) => card.id === GROUP ? { ...card, model: undefined } : card),
        settings: { ...settings, model: BETA_MODEL },
      }))
    })
    expect(within(composerBar(dialog)).getByRole('combobox', { name: words.modelLabel })).toHaveTextContent('Beta Model')
  })

  it('writes the chosen compaction model to the Group without starting a run', async () => {
    const user = userEvent.setup()
    const setCardAiModel = wrapAction('setCardAiModel')
    renderGroup()
    const dialog = await openDetails(user)
    const picker = within(composerBar(dialog)).getByRole('combobox', { name: words.modelLabel })

    await user.click(picker)
    expect(picker).toHaveAttribute('aria-expanded', 'true')
    await user.click(await screen.findByRole('option', { name: 'Beta Model' }))
    expect(setCardAiModel).toHaveBeenCalledExactlyOnceWith(GROUP, BETA_MODEL, 'openrouter', 'medium')
    expect(storeGroup()?.model).toBe(BETA_MODEL)
    await waitFor(() => expect(picker).toHaveTextContent('Beta Model'))
    expect(runSpy).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()

    await user.click(compactButton(dialog))
    expect(runSpy).toHaveBeenCalledExactlyOnceWith(GROUP)
  })
})

describe('Group Details version stage', () => {
  it('shows one version as a quiet chip instead of a switcher', async () => {
    const user = userEvent.setup()
    reset({
      cards: [alpha, groupCard()],
      outputs: [groupOutput([version('v1', 1, 'Only version')])],
      runs: [doneRun('v1', BETA_MODEL)],
    })
    renderGroup()
    const dialog = await openDetails(user)
    const review = dialog.querySelector<HTMLElement>('.group-compaction-card > .group-version-review')!
    const chip = review.querySelector<HTMLElement>('.group-version-single')!
    expect(chip.textContent).toBe('v1')
    expect(chip.tagName).toBe('SPAN')
    expect(chip).toHaveClass('e-chip')
    expect(review.querySelector('.version-switcher')).toBeNull()
    expect(within(review).queryByRole('button', { name: /^Version / })).toBeNull()
    expect(review.querySelector('.group-version-text')).toHaveTextContent('Only version')
    const meta = review.querySelector('.card-meta__model')!
    expect(meta).toHaveAttribute('title', BETA_MODEL)
    expect(meta).toHaveTextContent(modelLabel(BETA_MODEL))
    expect(within(composerBar(dialog)).getByRole('combobox', { name: words.modelLabel })).toHaveTextContent('Alpha Model')
  })

  it('switches between several versions and resets Copy feedback on the switch', async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    reset({
      cards: [alpha, groupCard()],
      outputs: [groupOutput([version('v1', 1, 'First take'), version('v2', 2, 'Second take')], 'v2')],
      runs: [doneRun('v1', BETA_MODEL), doneRun('v2', ALPHA_MODEL)],
    })
    const choose = wrapAction('chooseVersion')
    renderGroup()
    const dialog = await openDetails(user)
    const review = dialog.querySelector<HTMLElement>('.group-version-review')!
    const switcher = review.querySelector<HTMLElement>('.version-switcher')!
    expect(within(switcher).getAllByRole('button')).toHaveLength(2)
    expect(within(switcher).getByRole('button', { name: 'Version 2' })).toHaveAttribute('aria-current', 'true')
    expect(review.querySelector('.group-version-single')).toBeNull()
    expect(review.querySelector('.group-version-text')).toHaveTextContent('Second take')

    await user.click(within(review).getByRole('button', { name: words.copy }))
    expect(copy).toHaveBeenCalledExactlyOnceWith('Second take')
    expect(await within(review).findByRole('button', { name: words.copied })).toBeInTheDocument()

    await user.click(within(switcher).getByRole('button', { name: 'Version 1' }))
    expect(choose).toHaveBeenCalledExactlyOnceWith('group-output', 'v1')
    expect(within(switcher).getByRole('button', { name: 'Version 1' })).toHaveAttribute('aria-current', 'true')
    expect(review.querySelector('.group-version-text')).toHaveTextContent('First take')
    expect(review.querySelector('.card-meta__model')).toHaveAttribute('title', BETA_MODEL)
    expect(within(review).getByRole('button', { name: words.copy })).toBeInTheDocument()
    expect(within(review).queryByRole('button', { name: words.copied })).toBeNull()
  })

  it('survives a stale chosen version without dereferencing it', async () => {
    const user = userEvent.setup()
    const choose = wrapAction('chooseVersion')
    reset({
      cards: [alpha, groupCard()],
      outputs: [groupOutput([version('v1', 1, 'First take'), version('v2', 2, 'Second take')], 'gone')],
      runs: [doneRun('v1'), doneRun('v2')],
    })
    useGraph.setState({ chooseVersion: choose as unknown as GraphState['chooseVersion'] })
    renderGroup()
    const dialog = await openDetails(user)
    const review = dialog.querySelector<HTMLElement>('.group-version-review')!
    const switcher = review.querySelector<HTMLElement>('.version-switcher')!
    expect(within(switcher).getAllByRole('button')).toHaveLength(2)
    expect(review.querySelector('[aria-current="true"]')).toBeNull()
    expect(review.querySelector('.group-version-text')).toBeNull()
    expect(review.querySelector('.card-meta')).toBeNull()
    for (const name of [words.copy, words.keepThis, words.showWhatAiUsed]) {
      expect(within(review).queryByRole('button', { name })).toBeNull()
    }
    expect(compactButton(dialog)).toBeEnabled()

    await user.click(within(switcher).getByRole('button', { name: 'Version 2' }))
    expect(choose).toHaveBeenCalledExactlyOnceWith('group-output', 'v2')
    expect(review.querySelector('.group-version-text')).toHaveTextContent('Second take')
  })

  it('surfaces changed sources on the chosen version and dismisses them for that version', async () => {
    const user = userEvent.setup()
    const dismiss = wrapAction('dismissSourceChanges')
    reset({
      cards: [alpha, groupCard()],
      outputs: [groupOutput([version('v1', 1, 'Compacted decision', {
        sourceContext: {
          version: 1,
          sources: [{ cardId: 'alpha', kind: 'note', label: 'Alpha', hash: 'old-hash' }],
        },
      })])],
      runs: [doneRun('v1')],
    })
    useGraph.setState({ dismissSourceChanges: dismiss as unknown as GraphState['dismissSourceChanges'] })
    renderGroup()
    const dialog = await openDetails(user)
    const review = dialog.querySelector<HTMLElement>('.group-version-review')!
    const trigger = within(review).getByRole('button', { name: words.sourceChanged })
    expect(trigger.closest('.card-meta')).not.toBeNull()
    await user.click(trigger)
    const popover = await screen.findByRole('dialog', { name: words.sourceChanged })
    expect(popover).toHaveTextContent('Alpha')
    await user.click(within(popover).getByRole('button', { name: words.sourceChangedDismiss }))
    expect(dismiss).toHaveBeenCalledExactlyOnceWith('v1', expect.any(String))
  })

  it('renders the chosen version and expanded members as formatted Markdown', async () => {
    const user = userEvent.setup()
    const markdownNote = note('alpha', 'Alpha', '### Facts\n\n1. First\n2. Second\n   - nested\n\n| A | B |\n|---|---|\n| 1 | 2 |')
    reset({
      cards: [markdownNote, groupCard()],
      outputs: [groupOutput([version('v1', 1, '## Decision\n\n- Ship **Friday**\n- Keep scope small')])],
      runs: [doneRun('v1')],
    })
    renderGroup()
    const dialog = await openDetails(user)
    const text = dialog.querySelector<HTMLElement>('.group-version-text')!
    expect(text).toHaveClass('result-text', 'markdown', 'e-prose', 't-prose-s')
    expect(within(text).getByRole('heading', { level: 2, name: 'Decision' })).toBeInTheDocument()
    expect(within(text).getAllByRole('listitem')).toHaveLength(2)
    expect(text.querySelector('strong')).toHaveTextContent('Friday')
    expect(text.textContent).not.toContain('##')

    await user.click(memberDisclosure(dialog, 'alpha'))
    const body = memberBody(dialog, 'alpha')
    const markdown = body.querySelector<HTMLElement>('.context-surface__card-markdown')!
    expect(markdown).toHaveClass('markdown', 'e-prose', 't-prose-s')
    expect(within(markdown).getByRole('heading', { level: 3, name: 'Facts' })).toBeInTheDocument()
    expect(markdown.querySelectorAll('ol > li')).toHaveLength(2)
    expect(markdown.querySelector('ol li ul li')).toHaveTextContent('nested')
    expect(within(markdown).getByRole('table')).toBeInTheDocument()
    expect(body.textContent).not.toMatch(/Type: Note|Text:|###/)
  })

  it('reads a Result member as formatted versions that follow its chosen version', async () => {
    const user = userEvent.setup()
    const resultMember: Card = {
      id: 'pricing',
      kind: 'result',
      title: 'Pricing result',
      blocks: [{ id: 'pricing-body', text: 'Authored fallback' }],
      position: { x: -300, y: 0 },
      groupId: GROUP,
    }
    const bareResult: Card = {
      id: 'bare',
      kind: 'result',
      title: 'Bare result',
      blocks: [{ id: 'bare-body', text: 'Bare authored text' }],
      position: { x: -300, y: 200 },
      groupId: GROUP,
    }
    const memberOutput: Output = {
      id: 'pricing-output',
      resultCardId: 'pricing',
      chosenVersionId: 'p2',
      versions: [
        version('p1', 1, 'First **draft**', { accepted: true }),
        version('p2', 2, 'Second draft', {
          followUpThread: {
            messages: [
              { id: 'q', role: 'user', text: 'Why this price?', createdAt: '2026-07-18T00:00:03.000Z', status: 'complete' },
              { id: 'a', role: 'assistant', text: 'It covers support.', createdAt: '2026-07-18T00:00:04.000Z', status: 'complete' },
            ],
          },
        }),
      ],
    }
    reset({ cards: [resultMember, bareResult, groupCard()], outputs: [memberOutput] })
    renderGroup()
    const dialog = await openDetails(user)
    await user.click(memberDisclosure(dialog, 'pricing'))
    const body = memberBody(dialog, 'pricing')
    const sections = () => Array.from(body.querySelectorAll<HTMLElement>('.group-member-version'))

    expect(sections()).toHaveLength(2)
    const [first, second] = sections()
    expect(first!.querySelector('.group-member-version__number')).toHaveTextContent('v1')
    expect(within(first!).getByText(words.kept)).toHaveClass('e-chip')
    expect(within(first!).queryByText(words.groupChosenVersion)).toBeNull()
    expect(first!.querySelector('strong')).toHaveTextContent('draft')
    expect(second).toHaveAttribute('data-chosen', 'true')
    expect(within(second!).getByText(words.groupChosenVersion)).toBeInTheDocument()
    expect(body.querySelectorAll('.group-member-discussion')).toHaveLength(1)
    expect(body.querySelector('.group-member-discussion')).toHaveTextContent('Why this price?')
    expect(body).not.toHaveTextContent('Authored fallback')

    act(() => {
      useGraph.getState().chooseVersion('pricing-output', 'p1')
    })
    expect(sections()[0]).toHaveAttribute('data-chosen', 'true')
    expect(within(sections()[0]!).getByText(words.groupChosenVersion)).toBeInTheDocument()
    expect(sections()[1]).not.toHaveAttribute('data-chosen')
    expect(within(sections()[1]!).queryByText(words.groupChosenVersion)).toBeNull()
    expect(body.querySelector('.group-member-discussion')).toBeNull()

    await user.click(memberDisclosure(dialog, 'bare'))
    expect(memberBody(dialog, 'bare')).toHaveTextContent('Bare authored text')
    expect(memberBody(dialog, 'bare').querySelector('.group-member-version')).toBeNull()
  })

  it('marks only the cut-off version of a Result member as incomplete', async () => {
    const user = userEvent.setup()
    reset({
      cards: [{
        id: 'pricing', kind: 'result', title: 'Pricing result', blocks: [], position: { x: -300, y: 0 }, groupId: GROUP,
      }, groupCard()],
      outputs: [{
        id: 'pricing-output', resultCardId: 'pricing', chosenVersionId: 'p2',
        versions: [
          version('p1', 1, 'Whole draft'),
          version('p2', 2, 'Half a dr', { provisional: true, provisionalReason: 'failed' }),
        ],
      }],
    })
    renderGroup()
    const dialog = await openDetails(user)
    await user.click(memberDisclosure(dialog, 'pricing'))
    const [whole, cutOff] = Array.from(memberBody(dialog, 'pricing').querySelectorAll<HTMLElement>('.group-member-version'))
    expect(within(whole!).queryByText(words.groupIncompleteVersion)).toBeNull()
    expect(within(cutOff!).getByText(words.groupIncompleteVersion)).toBeInTheDocument()
  })

  it('reads a Mod member through its Mod context, not compiler labels', async () => {
    const user = userEvent.setup()
    const modV2 = createSeedMod('switch', { title: 'Tone switch' })
    const modMember: Card = {
      id: 'tone',
      kind: 'mod',
      title: 'Tone',
      blocks: [{ id: 'tone-body', text: '' }],
      position: { x: -300, y: 0 },
      groupId: GROUP,
      modV2,
    }
    reset({ cards: [modMember, groupCard()] })
    renderGroup()
    const dialog = await openDetails(user)
    await user.click(memberDisclosure(dialog, 'tone'))
    const expected = readModContext(modV2)
    const markdown = memberBody(dialog, 'tone').querySelector<HTMLElement>('.context-surface__card-markdown')!
    expect(within(markdown).getByRole('heading', { level: 3 })).toHaveTextContent(expected.title)
    expect(markdown).toHaveTextContent(`How to read it: ${expected.treatment}`)
    expect(expected.sentences.length).toBeGreaterThan(0)
    expect(Array.from(markdown.querySelectorAll('li'), (item) => item.textContent))
      .toEqual(sentSentences(expected).map((sentence) => sentence.text))
    expect(markdown.textContent).not.toMatch(/Type: Mod|Mod title:|Statements:/)
  })
})

describe('Group Details reading cost and raw prompt', () => {
  it('builds a member reading only for the row that is open', async () => {
    const user = userEvent.setup()
    reset({ cards: [alpha, bravo, charlie, groupCard()] })
    renderGroup()
    expect(groupMemberDetailsProjectionCountForTests()).toBe(0)
    const dialog = await openDetails(user)
    expect(groupMemberDetailsProjectionCountForTests()).toBe(0)
    expect(dialog.querySelector('.group-member-reading')).toBeNull()

    await user.click(memberDisclosure(dialog, 'bravo'))
    expect(groupMemberDetailsProjectionCountForTests()).toBe(1)
    expect(dialog.querySelectorAll('.group-member-reading')).toHaveLength(1)
    expect(memberBody(dialog, 'bravo')).toHaveTextContent('Bravo fact.')

    act(() => {
      useGraph.setState(({ cards }) => ({
        cards: cards.map((card) => card.id === 'charlie' ? { ...card, position: { x: -280, y: 260 } } : card),
      }))
    })
    expect(groupMemberDetailsProjectionCountForTests()).toBe(1)

    act(() => {
      useGraph.setState(({ cards }) => ({
        cards: cards.map((card) => card.id === 'bravo'
          ? { ...card, blocks: [{ id: 'bravo-body', text: 'Bravo revised.' }] }
          : card),
      }))
    })
    expect(groupMemberDetailsProjectionCountForTests()).toBe(2)
    expect(memberBody(dialog, 'bravo')).toHaveTextContent('Bravo revised.')

    await user.click(memberDisclosure(dialog, 'bravo'))
    expect(dialog.querySelector('.group-member-reading')).toBeNull()
    expect(groupMemberDetailsProjectionCountForTests()).toBe(2)
  })

  it('opens a large Group without constructing any collapsed member reading', async () => {
    const user = userEvent.setup()
    const many = Array.from({ length: 129 }, (_, index) => note(`m${index}`, `Member ${index}`, `Fact ${index}.`, index * 10))
    reset({ cards: [...many, groupCard()] })
    renderGroup()
    const dialog = await openDetails(user)
    expect(dialog.querySelectorAll('.group-context .context-item')).toHaveLength(129)
    expect(groupMemberDetailsProjectionCountForTests()).toBe(0)
    expect(dialog.querySelector('.group-member-reading')).toBeNull()
  })

  it('shows the exact compaction instruction only when asked and keeps it current', async () => {
    const user = userEvent.setup()
    const build = vi.spyOn(groupDigest, 'buildGroupDigestInstruction')
    const copy = vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    reset({ cards: [alpha, bravo, groupCard({ compressionPrompt: 'Keep only the decision.' })] })
    renderGroup()
    let dialog = await openDetails(user)
    expect(build).not.toHaveBeenCalled()
    expect(dialog.querySelector('.context-surface__raw-text')).toBeNull()

    const expected = () => {
      const board = boardSnapshotNow()
      const group = board.cards.find((card) => card.id === GROUP)!
      return groupDigest.buildGroupDigestInstruction(board, group, [...useGraph.getState().graph().membersOf(GROUP)])
    }

    const toggle = within(composerBar(dialog)).getByRole('button', { name: words.groupRawPrompt })
    await user.click(toggle)
    expect(build).toHaveBeenCalled()
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAccessibleName(words.groupHideRawPrompt)
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!
    expect(dialog.querySelector('.group-compaction-card')!.contains(panel)).toBe(true)
    expect(composerBar(dialog).compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const raw = panel.querySelector<HTMLElement>('pre.context-surface__raw-text')!
    expect(raw.textContent).toBe(expected())
    expect(raw.textContent!.startsWith('Keep only the decision.\n\nGroup: Launch group')).toBe(true)
    expect(raw.textContent).toContain('Type: Note')
    expect(raw.textContent!.indexOf('1. Alpha')).toBeLessThan(raw.textContent!.indexOf('2. Bravo'))

    const name = within(dialog).getByRole('textbox', { name: words.groupName })
    await user.clear(name)
    await user.type(name, 'Pricing group')
    expect(raw.textContent).toBe(expected())
    expect(raw.textContent).toContain('Group: Pricing group')

    const alphaGrip = within(memberRow(dialog, 'alpha')).getByRole('button', { name: words.dragToRearrange })
    fireEvent.keyDown(alphaGrip, { key: 'ArrowDown' })
    expect(memberIds()).toEqual(['bravo', 'alpha'])
    expect(raw.textContent).toBe(expected())
    expect(raw.textContent!.indexOf('1. Bravo')).toBeLessThan(raw.textContent!.indexOf('2. Alpha'))

    await user.click(within(panel).getByRole('button', { name: words.copy }))
    expect(copy).toHaveBeenCalledExactlyOnceWith(raw.textContent)

    await user.click(within(dialog).getByRole('button', { name: words.close }))
    await finishExit(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: words.groupDetailsTitle })).toBeNull())
    build.mockClear()
    dialog = await openDetails(user)
    expect(within(composerBar(dialog)).getByRole('button', { name: words.groupRawPrompt }))
      .toHaveAttribute('aria-expanded', 'false')
    expect(dialog.querySelector('.context-surface__raw-text')).toBeNull()
    expect(build).not.toHaveBeenCalled()
  })
})

describe('Group Details member rows', () => {
  it('rearranges members by keyboard and by drag through the real store', async () => {
    const user = userEvent.setup()
    const reorder = wrapAction('reorderGroupMembers')
    reset({ cards: [alpha, bravo, charlie, groupCard()] })
    useGraph.setState({ reorderGroupMembers: reorder as unknown as GraphState['reorderGroupMembers'] })
    renderGroup()
    const dialog = await openDetails(user)
    const gripOf = (cardId: string) => within(memberRow(dialog, cardId)).getByRole('button', { name: words.dragToRearrange })

    fireEvent.keyDown(gripOf('alpha'), { key: 'ArrowUp' })
    expect(reorder).not.toHaveBeenCalled()

    const alphaGrip = gripOf('alpha')
    alphaGrip.focus()
    fireEvent.keyDown(alphaGrip, { key: 'ArrowDown' })
    expect(reorder).toHaveBeenCalledExactlyOnceWith(GROUP, ['bravo', 'alpha', 'charlie'])
    expect(memberIds()).toEqual(['bravo', 'alpha', 'charlie'])
    expect(renderedMemberOrder(dialog)).toEqual(['bravo', 'alpha', 'charlie'])
    expect(document.activeElement).toBe(alphaGrip)
    expect(dialog.querySelector('.context-list__announcer')).toHaveTextContent(contextMovedAnnouncement('Alpha', 2, 3))

    fireEvent.dragStart(gripOf('charlie'), { dataTransfer: { effectAllowed: '', setData: vi.fn() } })
    const over = createEvent.dragOver(memberRow(dialog, 'bravo'))
    fireEvent(memberRow(dialog, 'bravo'), over)
    expect(renderedMemberOrder(dialog)).toEqual(['charlie', 'bravo', 'alpha'])
    expect(reorder).toHaveBeenCalledTimes(1)
    fireEvent.drop(memberRow(dialog, 'bravo'))
    fireEvent.dragEnd(gripOf('charlie'))
    expect(reorder).toHaveBeenCalledTimes(2)
    expect(reorder).toHaveBeenLastCalledWith(GROUP, ['charlie', 'bravo', 'alpha'])
    expect(memberIds()).toEqual(['charlie', 'bravo', 'alpha'])
    expect(renderedMemberOrder(dialog)).toEqual(['charlie', 'bravo', 'alpha'])
  })

  it('goes to a member through Select and card focus, then closes Details', async () => {
    const user = userEvent.setup()
    const order: string[] = []
    const setActiveTool = wrapAction('setActiveTool')
    const requestCardFocus = wrapAction('requestCardFocus')
    setActiveTool.mockImplementation((...args: unknown[]) => {
      order.push(`tool:${String(args[0])}`)
      return (originalActions.setActiveTool as (...args: unknown[]) => unknown)(...args)
    })
    requestCardFocus.mockImplementation((...args: unknown[]) => {
      order.push(`focus:${String(args[0])}`)
      return (originalActions.requestCardFocus as (...args: unknown[]) => unknown)(...args)
    })
    act(() => useGraph.setState({ activeTool: 'pan' }))
    renderGroup()
    const dialog = await openDetails(user)
    expect(memberDisclosure(dialog, 'bravo')).toHaveAttribute('aria-expanded', 'false')

    await user.click(within(dialog).getByRole('button', { name: contextGoToCardLabel('Bravo') }))
    expect(order).toEqual(['tool:select', 'focus:bravo'])
    expect(useGraph.getState().activeTool).toBe('select')
    expect(useGraph.getState().cardFocusRequest?.cardId).toBe('bravo')
    await finishExit(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: words.groupDetailsTitle })).toBeNull())
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('offers no way to remove a member from the Group', async () => {
    const user = userEvent.setup()
    renderGroup()
    const dialog = await openDetails(user)
    for (const [cardId, title] of [['alpha', 'Alpha'], ['bravo', 'Bravo']] as const) {
      const names = within(memberRow(dialog, cardId)).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)
      expect(names).toEqual([words.dragToRearrange, title, contextGoToCardLabel(title)])
      expect(memberRow(dialog, cardId).querySelector('.lucide-x')).toBeNull()
    }
    expect(within(dialog).queryByRole('button', { name: /remove/i })).toBeNull()
    expect(dialog.querySelector('.group-member-remove')).toBeNull()
    const footer = dialog.querySelector('footer')!
    expect(within(footer).getAllByRole('button').map((button) => button.textContent)).toEqual([words.deleteGroup])
  })
})

describe('Group Details compaction lifecycle', () => {
  it('compacts, cancels and compacts again without duplicate starts', async () => {
    const user = userEvent.setup()
    const first = deferred<RunOutcome>()
    runSpy.mockImplementationOnce(() => first.promise)
    renderGroup()
    const dialog = await openDetails(user)
    expect(dialog.querySelector('.group-version-review')).toBeNull()

    await user.click(compactButton(dialog))
    expect(runSpy).toHaveBeenCalledExactlyOnceWith(GROUP)
    const cancel = compactButton(dialog)
    expect(cancel).toHaveAccessibleName(words.cancel)
    expect(cancel).toHaveClass('e-button--quiet')
    const review = dialog.querySelector<HTMLElement>('.group-compaction-card > .group-version-review')!
    expect(review.querySelectorAll('.e-state-word--running')).toHaveLength(1)

    await user.click(cancel)
    expect(cancelSpy).toHaveBeenCalledExactlyOnceWith(GROUP)
    expect(runSpy).toHaveBeenCalledTimes(1)

    await act(async () => {
      first.resolve(canceled())
      await first.promise
    })
    expect(compactButton(dialog)).toHaveAccessibleName(words.groupCompress)
    expect(compactButton(dialog)).toHaveClass('e-button--primary')
    expect(dialog.querySelector('.group-version-review')).toBeNull()

    await user.click(compactButton(dialog))
    await waitFor(() => expect(compactButton(dialog)).toHaveAccessibleName(words.groupCompress))
    expect(runSpy).toHaveBeenCalledTimes(2)
    expect(dialog).not.toHaveTextContent(words.ready)
    expect(dialog.querySelectorAll('.e-state-word')).toHaveLength(0)
  })

  it('opens the key prompt when no key is available', async () => {
    const user = userEvent.setup()
    const setKeyPromptOpen = wrapAction('setKeyPromptOpen')
    runSpy.mockResolvedValueOnce(failed('no-key'))
    renderGroup()
    const dialog = await openDetails(user)
    await user.click(compactButton(dialog))
    await waitFor(() => expect(setKeyPromptOpen).toHaveBeenCalledExactlyOnceWith(true))
    expect(useGraph.getState().keyPromptOpen).toBe(true)
    expect(dialog.querySelector('.group-version-review')).toBeNull()
    expect(dialog).not.toHaveTextContent(words.couldntRun)
    expect(compactButton(dialog)).toHaveAccessibleName(words.groupCompress)
    expect(compactButton(dialog)).toBeEnabled()
  })

  it('shows a failure stage with no versions and retries on the next Compact', async () => {
    const user = userEvent.setup()
    const retry = deferred<RunOutcome>()
    runSpy.mockResolvedValueOnce(failed('failed')).mockImplementationOnce(() => retry.promise)
    renderGroup()
    const dialog = await openDetails(user)
    expect(useGraph.getState().outputs).toEqual([])

    await user.click(compactButton(dialog))
    const review = await waitFor(() => {
      const stage = dialog.querySelector<HTMLElement>('.group-compaction-card > .group-version-review')
      expect(stage).not.toBeNull()
      return stage!
    })
    expect(within(review).getAllByText(words.couldntRun)).toHaveLength(1)
    expect(within(review).getByText(words.couldntRun)).toHaveClass('e-state-word--failed')
    expect(review.querySelectorAll('.e-callout')).toHaveLength(1)
    expect(review.querySelector('.e-callout')).toHaveClass('e-callout--avoid')
    expect(review.querySelector('.e-callout')).toHaveTextContent(words.resultFailureNextStep)
    expect(review.querySelector('.group-version-text')).toBeNull()
    expect(review.querySelector('.version-switcher, .group-version-single')).toBeNull()
    const editor = dialog.querySelector('.group-compaction-editor')!
    expect(review.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await user.click(compactButton(dialog))
    expect(runSpy).toHaveBeenCalledTimes(2)
    const running = dialog.querySelector<HTMLElement>('.group-version-review')!
    expect(running.querySelector('.e-callout')).toBeNull()
    expect(running).not.toHaveTextContent(words.couldntRun)
    expect(running.querySelectorAll('.e-state-word--running')).toHaveLength(1)

    await act(async () => {
      retry.resolve(done())
      await retry.promise
    })
    expect(dialog.querySelector('.group-version-review')).toBeNull()
    expect(compactButton(dialog)).toHaveAccessibleName(words.groupCompress)
  })

  it('shows a failed re-run from the store record after a fresh mount with several versions', async () => {
    const user = userEvent.setup()
    const failedRerun: RunRecord = {
      ...doneRun('v3'),
      id: 'run-failed',
      producedVersionId: undefined,
      status: 'failed',
      errorMessage: 'Provider unavailable',
    }
    reset({
      cards: [alpha, groupCard()],
      outputs: [groupOutput([version('v1', 1, 'First'), version('v2', 2, 'Second')], 'v2')],
      runs: [doneRun('v1'), doneRun('v2'), failedRerun],
    })
    renderGroup()
    const dialog = await openDetails(user)
    const review = dialog.querySelector<HTMLElement>('.group-compaction-card > .group-version-review')!
    expect(within(review).getByText(words.couldntRun)).toHaveClass('e-state-word--failed')
    expect(review.querySelector('.group-version-text')).toHaveTextContent('Second')
    expect(compactButton(dialog)).toHaveAccessibleName(words.groupCompress)
  })

  it('says that Eido closed during the summary and offers Compact again', async () => {
    const user = userEvent.setup()
    const half: OutputVersion = { ...version('v1', 1, 'Half'), provisional: true, provisionalReason: 'failed' }
    reset({
      cards: [alpha, groupCard()],
      outputs: [groupOutput([half], 'v1')],
      runs: [{ ...doneRun('v1'), status: 'failed', errorMessage: 'errEidoClosed' }],
    })
    renderGroup()
    const dialog = await openDetails(user)

    expect(dialog).toHaveTextContent(`${words.incompleteText} ${words.errEidoClosed}`)
    expect(dialog).toHaveTextContent('Half')
    expect(compactButton(dialog)).toHaveAccessibleName(words.groupCompress)
    expect(compactButton(dialog)).toBeEnabled()
  })

  it('treats a store-driven automatic refresh as running and cancels it', async () => {
    const user = userEvent.setup()
    renderGroup()
    const dialog = await openDetails(user)
    const refresh: RunRecord = { ...doneRun('auto'), id: 'auto-refresh', status: 'running', finishedAt: undefined, producedVersionId: undefined }
    act(() => useGraph.setState({ runs: [refresh] }))
    expect(compactButton(dialog)).toHaveAccessibleName(words.cancel)
    const review = dialog.querySelector<HTMLElement>('.group-version-review')!
    expect(review.querySelectorAll('.e-state-word--running')).toHaveLength(1)

    await user.click(compactButton(dialog))
    expect(cancelSpy).toHaveBeenCalledExactlyOnceWith(GROUP)
    expect(runSpy).not.toHaveBeenCalled()

    act(() => useGraph.setState({ runs: [{ ...refresh, status: 'done', finishedAt: '2026-07-18T00:00:02.000Z' }] }))
    expect(compactButton(dialog)).toHaveAccessibleName(words.groupCompress)
    expect(dialog.querySelector('.group-version-review')).toBeNull()
  })
})

describe('Group Details overlays', () => {
  function withChangedSource() {
    reset({
      cards: [alpha, groupCard()],
      outputs: [groupOutput([version('v1', 1, 'Compacted decision', {
        sourceContext: {
          version: 1,
          sources: [{ cardId: 'alpha', kind: 'note', label: 'Alpha', hash: 'old-hash' }],
        },
      })])],
      runs: [doneRun('v1')],
    })
  }

  it('nests Version Context: Escape keeps Details, navigation closes both', async () => {
    const user = userEvent.setup()
    withChangedSource()
    const setActiveTool = wrapAction('setActiveTool')
    const requestCardFocus = wrapAction('requestCardFocus')
    act(() => useGraph.setState({ activeTool: 'pan' }))
    renderGroup()
    const groupDialog = await openDetails(user)
    const invoker = within(groupDialog).getByRole('button', { name: words.showWhatAiUsed })
    const versionTitle = `${words.versionContextTitle} · v1`

    await user.click(invoker)
    let versionDialog = await screen.findByRole('dialog', { name: versionTitle })
    expect(screen.getByRole('dialog', { name: words.groupDetailsTitle, hidden: true })).toBe(groupDialog)
    fireEvent.keyDown(document, { key: 'Escape' })
    await finishExit(versionDialog)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: versionTitle, hidden: true })).toBeNull())
    expect(screen.getByRole('dialog', { name: words.groupDetailsTitle })).toBe(groupDialog)
    await waitFor(() => expect(invoker).toHaveFocus())
    expect(requestCardFocus).not.toHaveBeenCalled()

    await user.click(invoker)
    versionDialog = await screen.findByRole('dialog', { name: versionTitle })
    await user.click(within(versionDialog).getByRole('button', { name: 'Alpha' }))
    expect(setActiveTool).toHaveBeenCalledWith('select')
    expect(requestCardFocus).toHaveBeenCalledExactlyOnceWith('alpha')
    expect(useGraph.getState().activeTool).toBe('select')
    await finishExit(versionDialog)
    await finishExit(groupDialog)
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: versionTitle, hidden: true })).toBeNull()
      expect(screen.queryByRole('dialog', { name: words.groupDetailsTitle, hidden: true })).toBeNull()
    })
  })

  it('keeps the Group on cancelled deletion and deletes it on confirmation', async () => {
    const user = userEvent.setup()
    const deleteCard = wrapAction('deleteCard')
    renderGroup()
    const dialog = await openDetails(user)
    const prompt = within(dialog).getByRole('textbox', { name: words.groupPrompt })
    await user.click(prompt)
    await user.keyboard(' Keep me.')

    await user.click(within(dialog).getByRole('button', { name: words.deleteGroup }))
    let confirm = await screen.findByRole('dialog', { name: words.deleteGroup })
    expect(confirm).toHaveTextContent(words.deleteGroupConfirm)
    await user.click(within(confirm).getByRole('button', { name: words.cancel }))
    fireEvent.transitionEnd(confirm.parentElement!, { propertyName: 'opacity' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: words.deleteGroup })).toBeNull())
    expect(deleteCard).not.toHaveBeenCalled()
    expect(storeGroup()).toBeDefined()
    expect(screen.getByRole('dialog', { name: words.groupDetailsTitle })).toBe(dialog)
    expect(prompt).toHaveValue(`${DEFAULT_COMPRESSION_PROMPT} Keep me.`)

    await user.click(within(dialog).getByRole('button', { name: words.deleteGroup }))
    confirm = await screen.findByRole('dialog', { name: words.deleteGroup })
    await user.click(within(confirm).getByRole('button', { name: words.deleteGroup }))
    fireEvent.transitionEnd(confirm.parentElement!, { propertyName: 'opacity' })
    await waitFor(() => expect(deleteCard).toHaveBeenCalledExactlyOnceWith(GROUP))
    expect(storeGroup()).toBeUndefined()
    expect(useGraph.getState().cards.map((card) => card.id)).toEqual(['alpha', 'bravo'])
    await waitFor(() => expect(screen.queryByRole('dialog', { name: words.groupDetailsTitle })).toBeNull())
  })

  it('runs nothing when Details opens, closes and opens again', async () => {
    const user = userEvent.setup()
    const build = vi.spyOn(groupDigest, 'buildGroupDigestInstruction')
    withChangedSource()
    const before = useGraph.getState()
    renderGroup()
    let dialog = await openDetails(user)
    await user.click(within(dialog).getByRole('button', { name: words.close }))
    await finishExit(dialog)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: words.groupDetailsTitle })).toBeNull())
    dialog = await openDetails(user)

    expect(runSpy).not.toHaveBeenCalled()
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(build).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(useGraph.getState().runs).toBe(before.runs)
    expect(useGraph.getState().outputs).toBe(before.outputs)
    expect(useGraph.getState().keyPromptOpen).toBe(false)
    expect(groupMemberDetailsProjectionCountForTests()).toBe(0)
    expect(compactButton(dialog)).toHaveAccessibleName(words.groupCompress)
    expect(dialog.querySelectorAll('.e-state-word--running')).toHaveLength(0)
  })
})
