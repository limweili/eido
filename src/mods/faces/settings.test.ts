// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { modContextWords } from '../chrome/contextPopover'
import { MOD_KIND_ORDER, type Mod, type ModKind } from '../model'
import { defaultTreatment, promptFields, readModContext, treatment } from '../prompt'
import { createSeedMod } from '../seeds'
import { cloneDetached, type DeepReadonly } from '../snapshot'
import { modTooltipLabel } from './domTooltip'
import { domToFrame, liveEditorWords } from './livePromptEditor'
import {
  buildDraftMod,
  clearStopNameMemory,
  discardModSettings,
  flushModSettings,
  modSettingsStructuralKey,
  modSettingsWords,
  mountModSettings,
  resizeLevelNames,
  resizeStopNames,
  stopPositionKey,
} from './settings'
import { hasDirtySettings, runBoardHistory, sessionFor, subscribeSettingsDirty } from './settingsHistory'

const EM_DASH = String.fromCharCode(0x2014)

const mounts: Array<{ dispose: () => void }> = []

afterEach(() => {
  for (const mounted of mounts.splice(0)) mounted.dispose()
  document.body.replaceChildren()
  clearStopNameMemory()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type MountOptions = {
  focusTreatment?: boolean
  interactive?: boolean
  autoSync?: boolean
  reject?: () => boolean
  cardId?: string
}

function seedOf<K extends ModKind>(kind: K, tweak?: (mod: Mod<K>) => void): Mod<K> {
  const mod = createSeedMod(kind, { createId: (role, ordinal) => `${kind}-${role}-${ordinal}` })
  tweak?.(mod)
  return mod
}

function mountFor<K extends ModKind>(
  kind: K,
  tweak?: (mod: Mod<K>) => void,
  options: MountOptions = {},
) {
  const popover = document.createElement('div')
  popover.className = 'e-popover'
  const dialog = document.createElement('div')
  dialog.className = 'mod-settings-popover'
  const root = document.createElement('div')
  root.className = 'mod-settings-body'
  if (options.focusTreatment) root.dataset.focusTreatment = 'true'
  dialog.append(root)
  popover.append(dialog)
  document.body.append(popover)
  const mod = seedOf(kind, tweak)
  let current: Mod<K> = cloneDetached(mod)
  let interactive = options.interactive ?? true
  const commits: Array<{ mod: Mod<K>; label: string }> = []
  const received: Mod<K>[] = []
  const commit = vi.fn((next: Mod<K>, label: string) => {
    received.push(next)
    if (options.reject?.()) return false
    commits.push({ mod: cloneDetached(next), label })
    current = cloneDetached(next)
    if (options.autoSync !== false) queueMicrotask(() => sync())
    return true
  })
  const mounted = mountModSettings<K>({
    root,
    ...(options.cardId === undefined ? {} : { cardId: options.cardId }),
    mod: cloneDetached(mod) as DeepReadonly<Mod<K>>,
    interactive,
    commit,
  })
  mounts.push(mounted)
  const sync = (next: Mod<K> = current) => {
    current = cloneDetached(next)
    mounted.update({ mod: cloneDetached(next) as DeepReadonly<Mod<K>>, interactive })
  }
  const setInteractive = (next: boolean) => {
    interactive = next
    mounted.update({ mod: cloneDetached(current) as DeepReadonly<Mod<K>>, interactive })
  }
  return {
    root,
    dialog,
    view: within(root),
    commits,
    received,
    commit,
    mounted,
    sync,
    setInteractive,
    current: () => current,
    seed: mod,
  }
}

const last = <T,>(list: readonly T[]): T => list[list.length - 1]!

const flush = () => new Promise<void>((resolve) => queueMicrotask(resolve))

function headings(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('[role="heading"]'))
    .filter((node) => !node.closest('[hidden]'))
    .map((node) => node.textContent)
}

function proses(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>('.mod-live-prose'))
}

function prose(root: HTMLElement, name: string): HTMLElement {
  const match = proses(root).find((node) => node.getAttribute('aria-label') === name)
  if (!match) throw new Error(`No prompt named ${name}`)
  return match
}

function title(root: HTMLElement, name: string): HTMLInputElement {
  const match = Array.from(root.querySelectorAll<HTMLInputElement>('input.mod-part-title'))
    .find((node) => node.getAttribute('aria-label') === name)
  if (!match) throw new Error(`No title named ${name}`)
  return match
}

function rowFor(root: HTMLElement, id: string): HTMLElement {
  const match = Array.from(root.querySelectorAll<HTMLElement>('.mod-script-row'))
    .find((row) => row.dataset.modPartId === id)
  if (!match) throw new Error(`No row ${id}`)
  return match
}

function restoreFor(editor: HTMLElement): HTMLButtonElement {
  return editor.closest('.mod-live-line')!.querySelector<HTMLButtonElement>('.mod-restore')!
}

function frameIn(editor: HTMLElement): string {
  const policy = editor.closest<HTMLElement>('.mod-live-line')!.dataset.policy as 'append' | 'optional' | 'plain'
  return domToFrame(editor, policy)
}

function pills(editor: HTMLElement): string[] {
  return Array.from(editor.querySelectorAll('.mod-token')).map((pill) => pill.textContent ?? '')
}

function placeCaret(node: Node, offset: number) {
  const range = document.createRange()
  range.setStart(node, offset)
  range.collapse(true)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

function input(editor: HTMLElement, inputType = 'insertText') {
  editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }))
}

function typeAtStart(editor: HTMLElement, text: string) {
  editor.focus()
  const first = editor.firstChild
  let node: Text
  if (first instanceof Text) {
    node = first
    node.data = text + node.data
  } else {
    node = document.createTextNode(text)
    editor.insertBefore(node, first)
  }
  placeCaret(node, text.length)
  input(editor)
}

function deleteAtStart(editor: HTMLElement, count: number) {
  editor.focus()
  const node = editor.firstChild as Text
  node.data = node.data.slice(count)
  placeCaret(node, 0)
  input(editor, 'deleteContentBackward')
}

function replaceText(editor: HTMLElement, text: string) {
  editor.focus()
  if (text) {
    const node = document.createTextNode(text)
    editor.replaceChildren(node)
    placeCaret(node, text.length)
  } else {
    editor.replaceChildren()
    placeCaret(editor, 0)
  }
  input(editor, text ? 'insertText' : 'deleteContentBackward')
}

function typeInto(control: HTMLInputElement | HTMLTextAreaElement, value: string) {
  if (document.activeElement !== control) control.focus()
  control.value = value
  control.setSelectionRange(value.length, value.length)
  control.dispatchEvent(new Event('input', { bubbles: true }))
}

function button(root: HTMLElement, name: string): HTMLButtonElement {
  const match = Array.from(root.querySelectorAll<HTMLButtonElement>('button'))
    .find((node) => (node.getAttribute('aria-label') ?? node.textContent) === name)
  if (!match) throw new Error(`No button named ${name}`)
  return match
}

function readout(root: HTMLElement, group: string): string {
  return within(root).getByRole('group', { name: group }).querySelector('.val')!.textContent ?? ''
}

function allCopy(root: HTMLElement): string[] {
  const copy: string[] = [root.textContent ?? '']
  for (const node of root.querySelectorAll('*')) {
    for (const attribute of Array.from(node.attributes)) copy.push(attribute.value)
  }
  return copy
}

describe('Mod settings: every kind', () => {
  it.each(MOD_KIND_ORDER)('%s shows every sentence at once with one disclosure and no legacy controls', (kind) => {
    const { root, seed } = mountFor(kind)

    expect(root.querySelector('.mod-settings-preview')).toBeNull()
    expect(root.querySelector('.e-acc-head')).toBeNull()
    expect(root.querySelector('.e-acc')).toBeNull()
    for (const legacy of [
      '.mod-settings-actions', '.mod-settings-accordions', '.mod-settings-warn', '.mod-settings-hint',
      '.mod-settings-stepper-row__subtitle', '.mod-settings-field', '.mod-settings-treatment',
      '.mod-settings-section--treatment', '.mod-settings-section--behaviour', '.mod-settings-prompt',
    ]) {
      expect(root.querySelector(legacy), legacy).toBeNull()
    }
    const disclosures = root.querySelectorAll('[aria-expanded]')
    expect(disclosures).toHaveLength(1)
    expect(disclosures[0]).toHaveClass('mod-guide-trigger')
    const textareas = root.querySelectorAll('textarea')
    expect(textareas).toHaveLength(1)
    expect(textareas[0]).toHaveClass('mod-guide-text')
    expect(last(Array.from(root.querySelectorAll('.mod-settings-section')))).toHaveClass('mod-guide')
    expect(proses(root).map((node) => node.dataset.settingsKey))
      .toEqual(promptFields(seed).map((field) => field.key))
    for (const copy of allCopy(root)) {
      expect(copy).not.toContain('{value}')
      expect(copy).not.toContain(EM_DASH)
    }
    expect(within(root).queryByRole('textbox', { name: 'Name' })).toBeNull()
    expect(root.textContent).not.toMatch(/How AI reads|Sends|Snap steps|Snap grid|Scale steps|Strength levels|Stop labels|Use automatic|Default|Custom/)
    for (const titleInput of root.querySelectorAll<HTMLInputElement>('input.mod-part-title')) {
      expect(titleInput).toHaveClass('e-edit')
      expect(titleInput).not.toHaveClass('e-field')
      expect(titleInput.type).toBe('text')
      expect(titleInput.spellcheck).toBe(false)
      expect(titleInput.getAttribute('aria-label')).toMatch(/ title$/)
    }
  })

  it.each([
    ['slider', ['Prompts', 'Stops', 'AI guide']],
    ['dial', ['Prompts', 'Stops', 'AI guide']],
    ['count', ['Prompts', 'Mode', 'AI guide']],
    ['switch', ['Prompts', 'AI guide']],
    ['select', ['Prompts', 'AI guide']],
    ['order', ['Prompt', 'Items', 'AI guide']],
    ['filter', ['Prompts', 'Stops', 'AI guide']],
    ['mixer', ['Prompt', 'Channels', 'AI guide']],
    ['pad', ['Axes', 'Grid stops', 'AI guide']],
    ['radar', ['Axes', 'Snap rings', 'AI guide']],
    ['matrix', ['Levels', 'Rows', 'Columns', 'AI guide']],
  ] as const)('%s shows its sections in order', (kind, expected) => {
    const { root } = mountFor(kind)
    expect(headings(root)).toEqual(expected)
    for (const heading of root.querySelectorAll('[role="heading"]')) {
      expect(heading).toHaveAttribute('aria-level', '3')
    }
  })

  it.each([
    ['slider', 'Stops', 'Smooth'],
    ['dial', 'Stops', 'Smooth'],
    ['filter', 'Stops', '5'],
    ['pad', 'Grid stops', 'Smooth'],
    ['radar', 'Snap rings', 'Smooth'],
    ['matrix', 'Levels', '3'],
  ] as const)('%s offers a %s stepper reading %s', (kind, group, value) => {
    const { root } = mountFor(kind)
    expect(readout(root, group)).toBe(value)
    const name = group.toLowerCase()
    expect(button(root, `Fewer ${name}`)).toBeInTheDocument()
    expect(button(root, `More ${name}`)).toBeInTheDocument()
  })

  it('names reorderable lists by their headings', () => {
    const { root } = mountFor('matrix')
    const lists = Array.from(root.querySelectorAll('ol.mod-script-list'))
    expect(lists.map((list) => root.querySelector(`#${list.getAttribute('aria-labelledby')}`)?.textContent))
      .toEqual(['Rows', 'Columns'])
  })

  it('authors its copy without em dashes', () => {
    for (const words of [modSettingsWords, modContextWords, liveEditorWords]) {
      for (const value of Object.values(words)) expect(value).not.toContain(EM_DASH)
    }
  })

  it.each([
    ['slider', 'Warmth prompt'],
    ['dial', 'Detail prompt'],
    ['count', 'Worked examples prompt'],
    ['filter', 'Length prompt'],
    ['switch', 'Cite sources prompt'],
    ['select', 'Founder prompt'],
    ['order', 'Overall prompt'],
    ['mixer', 'Overall prompt'],
    ['pad', 'Warmth prompt'],
    ['radar', 'Warmth phrase'],
  ] as const)('%s first focuses %s, collapsed at its end', (kind, name) => {
    const { root } = mountFor(kind)
    const editor = prose(root, name)
    expect(editor).toHaveFocus()
    const selection = window.getSelection()!
    expect(selection.isCollapsed).toBe(true)
    const rest = document.createRange()
    rest.setStart(selection.focusNode!, selection.focusOffset)
    rest.setEnd(editor, editor.childNodes.length)
    expect(rest.toString()).toBe('')
    expect(rest.cloneContents().querySelector('.mod-token')).toBeNull()
  })

  it('first focuses the picked Select option, not the first one', () => {
    const { root } = mountFor('select', (mod) => { mod.state.picked = 2 })
    expect(prose(root, 'Client prompt')).toHaveFocus()
  })

  it('first focuses the Matrix level 1 name, the first level the AI reads', () => {
    const { root } = mountFor('matrix')
    expect(within(root).getByRole('textbox', { name: 'Level 1 name' })).toHaveFocus()
  })
})

describe('Mod settings: part titles', () => {
  it('previews a renamed automatic part live and commits once on Enter', () => {
    const { root, commits } = mountFor('slider', (mod) => { mod.state.items[0]!.v = 63 })
    const warmth = title(root, 'Warmth title')
    const editor = prose(root, 'Warmth prompt')
    const textNode = editor.firstChild
    typeInto(warmth, 'tone')
    expect(editor).toHaveTextContent('tone: 63 out of 100.')
    expect(editor.firstChild).toBe(textNode)
    expect(warmth).toHaveFocus()
    expect(warmth.value).toBe('tone')
    expect(warmth.selectionStart).toBe(4)
    expect(warmth).toHaveAccessibleName('Tone title')
    expect(editor).toHaveAccessibleName('Tone prompt')
    expect(sessionFor(root)!.dirty()).toBe(true)
    expect(commits).toHaveLength(0)

    fireEvent.keyDown(warmth, { key: 'Enter' })
    expect(commits).toHaveLength(1)
    expect(commits[0]!.label).toBe('Rename Mod part')
    expect(commits[0]!.mod.state.items[0]).toEqual({ id: 'slider-item-0', label: 'tone', v: 63, frame: '' })
    expect(readModContext(commits[0]!.mod).sentences[0]!.text).toBe('tone: 63 out of 100.')
    expect(warmth).not.toHaveFocus()
    expect(sessionFor(root)!.dirty()).toBe(false)
  })

  it('treats Shift+Enter like Enter and never adds a line', () => {
    const { root, commits } = mountFor('dial')
    const detail = title(root, 'Detail title')
    typeInto(detail, 'depth')
    const event = new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true })
    detail.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(commits.map((commit) => commit.label)).toEqual(['Rename Mod part'])
    detail.dispatchEvent(new Event('blur'))
    expect(commits).toHaveLength(1)
  })

  it('follows the title live in an untouched Count prompt, new or from an older build', () => {
    for (const stored of ['', 'Include {value} worked examples.']) {
      const { root, commits } = mountFor('count', (mod) => { mod.state.items[0]!.frame = stored })
      const examples = title(root, 'Worked examples title')
      typeInto(examples, 'reply length of words')
      const editor = prose(root, 'Reply length of words prompt')
      expect(editor).toHaveTextContent('reply length of words: 2.')
      expect(editor.dataset.mode).toBe('automatic')
      examples.blur()
      expect(commits).toHaveLength(1)
      expect(commits[0]!.mod.state.items[0]).toMatchObject({ label: 'reply length of words', frame: '' })
      for (const mounted of mounts.splice(0)) mounted.dispose()
      document.body.replaceChildren()
    }
  })

  it('keeps a real custom prompt byte-identical through a rename', () => {
    const custom = 'Show {value} demos, with code.'
    const { root, commits } = mountFor('count', (mod) => { mod.state.items[0]!.frame = custom })
    const examples = title(root, 'Worked examples title')
    typeInto(examples, 'demos')
    expect(prose(root, 'Demos prompt')).toHaveTextContent('Show 2 demos, with code.')
    examples.blur()
    expect(commits).toHaveLength(1)
    expect(commits[0]!.mod.state.items[0]!.label).toBe('demos')
    expect(commits[0]!.mod.state.items[0]!.frame).toBe(custom)
  })

  it('falls back to the committed title when cleared, with no entry', () => {
    const { root, commits } = mountFor('slider')
    const warmth = title(root, 'Warmth title')
    const editor = prose(root, 'Warmth prompt')
    typeInto(warmth, '')
    expect(warmth.value).toBe('')
    expect(editor).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(sessionFor(root)!.dirty()).toBe(false)
    warmth.blur()
    expect(commits).toHaveLength(0)
    expect(warmth.value).toBe('WARMTH')
  })

  it('trims outer spaces and keeps typed case, and a return to the baseline is clean', () => {
    const { root, commits } = mountFor('slider')
    const warmth = title(root, 'Warmth title')
    typeInto(warmth, ' WARMTH ')
    expect(sessionFor(root)!.dirty()).toBe(false)
    typeInto(warmth, 'warm th ')
    expect(sessionFor(root)!.dirty()).toBe(true)
    expect(prose(root, 'Warm th prompt')).toHaveTextContent('warm th: 62 out of 100.')
    typeInto(warmth, 'WARMTH')
    expect(sessionFor(root)!.dirty()).toBe(false)
    warmth.blur()
    expect(commits).toHaveLength(0)
  })

  it('keeps raw typing through a mid-edit refresh from elsewhere', () => {
    const { root, sync, current } = mountFor('slider')
    const warmth = title(root, 'Warmth title')
    typeInto(warmth, 'tone ')
    const changed = cloneDetached(current())
    changed.state.items[1]!.v = 90
    sync(changed)
    expect(warmth.value).toBe('tone ')
    expect(warmth).toHaveFocus()
    expect(prose(root, 'Formality prompt')).toHaveTextContent('FORMALITY: 90 out of 100.')
    expect(prose(root, 'Tone prompt')).toHaveTextContent('tone: 62 out of 100.')
  })

  it('resolves identically named parts and IDs with colons by ID', () => {
    const { root, commits } = mountFor('slider', (mod) => {
      mod.state.items[0]!.id = 'a:b'
      mod.state.items[1]!.id = 'a:b:c'
      mod.state.items[1]!.label = 'WARMTH'
    })
    expect(title(root, 'Warmth 1 title')).toBeInTheDocument()
    const second = title(root, 'Warmth 2 title')
    expect(prose(root, 'Warmth 2 prompt')).toBeInTheDocument()
    typeInto(second, 'tone')
    second.blur()
    expect(commits).toHaveLength(1)
    expect(commits[0]!.mod.state.items.map(({ id, label }) => `${id}=${label}`)).toEqual(['a:b=WARMTH', 'a:b:c=tone'])

    const first = prose(root, 'Warmth prompt')
    typeAtStart(first, 'Keep ')
    first.blur()
    expect(commits).toHaveLength(2)
    expect(commits[1]!.mod.state.items.map(({ frame }) => frame)).toEqual(['Keep WARMTH: {value}.', ''])
  })
})

describe('Mod settings: live prompts', () => {
  it('turns Warmth custom on the first change and clean again when it returns', () => {
    const { root, commits } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    expect(editor).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(editor.dataset.mode).toBe('automatic')
    expect(pills(editor)).toEqual(['62 out of 100'])
    const reset = button(root, 'Reset Warmth prompt')
    expect(reset.hidden).toBe(true)
    expect(reset).not.toHaveAttribute('title')
    expect(modTooltipLabel(reset)).toBe('Reset prompt')

    typeAtStart(editor, 'Keep ')
    expect(editor.dataset.mode).toBe('custom')
    expect(reset.hidden).toBe(false)
    expect(frameIn(editor)).toBe('Keep WARMTH: {value}.')
    expect(sessionFor(root)!.dirty()).toBe(true)

    deleteAtStart(editor, 5)
    expect(editor.dataset.mode).toBe('automatic')
    expect(reset.hidden).toBe(true)
    expect(sessionFor(root)!.dirty()).toBe(false)
    editor.blur()
    expect(commits).toHaveLength(0)
  })

  it('commits a typed sentence once on blur, keeping the slot and never the shown value', () => {
    const { root, commits } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    editor.blur()
    editor.dispatchEvent(new Event('blur'))
    expect(commits).toHaveLength(1)
    expect(commits[0]!.label).toBe('Edit Mod prompt')
    expect(commits[0]!.mod.state.items[0]!.frame).toBe('Keep WARMTH: {value}.')
    expect(commits[0]!.mod.state.items[0]!.frame).not.toContain('62%')
    expect(readModContext(commits[0]!.mod).sentences[0]!.text).toBe('Keep WARMTH: 62%.')
  })

  it('reverts a committed custom sentence to the template as one commit of an empty frame', () => {
    const { root, commits } = mountFor('slider', (mod) => { mod.state.items[0]!.frame = 'Keep WARMTH: {value}.' })
    const editor = prose(root, 'Warmth prompt')
    expect(editor.dataset.mode).toBe('custom')
    deleteAtStart(editor, 5)
    expect(frameIn(editor)).toBe('WARMTH: {value}.')
    editor.blur()
    expect(commits).toHaveLength(1)
    expect(commits[0]!.mod.state.items[0]!.frame).toBe('')
  })

  it('resets a committed custom prompt in one step and keeps focus in the editor', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('slider', (mod) => { mod.state.items[0]!.frame = 'Keep {value} warmth.' })
    const editor = prose(root, 'Warmth prompt')
    await user.click(button(root, 'Reset Warmth prompt'))
    expect(commits).toHaveLength(1)
    expect(commits[0]!.label).toBe('Edit Mod prompt')
    expect(commits[0]!.mod.state.items[0]!.frame).toBe('')
    await flush()
    expect(editor).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(editor.dataset.mode).toBe('automatic')
    expect(button(root, 'Reset Warmth prompt').hidden).toBe(true)
    expect(editor).toHaveFocus()
  })

  it('cancels a dirty-only customization with Reset and commits nothing', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    await user.click(button(root, 'Reset Warmth prompt'))
    expect(commits).toHaveLength(0)
    expect(editor).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(sessionFor(root)!.dirty()).toBe(false)
    editor.blur()
    expect(commits).toHaveLength(0)
  })

  it('keeps a literal 62% as words and offers the dashed end value', () => {
    const { root, commits } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    replaceText(editor, 'Use 62% warmth')
    expect(pills(editor)).toEqual([])
    const restore = restoreFor(editor)
    expect(restore.hidden).toBe(false)
    expect(restore.dataset.kind).toBe('append')
    expect(restore).toHaveTextContent('+62 out of 100')
    expect(restore).toHaveAccessibleDescription('Name and value are added at the start.')
    editor.blur()
    expect(commits[0]!.mod.state.items[0]!.frame).toBe('Use 62% warmth')
    expect(readModContext(commits[0]!.mod).sentences[0]!.text).toBe('WARMTH (62 out of 100): Use 62% warmth')
  })

  it('restores the automatic sentence at once when every word is cleared', () => {
    const { root, commits } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    replaceText(editor, '')
    expect(editor).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(editor.dataset.mode).toBe('automatic')
    expect(sessionFor(root)!.dirty()).toBe(false)
    editor.blur()
    expect(commits).toHaveLength(0)
  })

  it('shows a live pill during a face drag without making a draft', () => {
    const { root, mounted, commits, seed } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    const typed = editor.firstChild
    const preview = cloneDetached(seed)
    preview.state.items[0]!.v = 80
    mounted.preview!(preview as DeepReadonly<Mod<'slider'>>)
    expect(pills(editor)).toEqual(['80%'])
    expect(editor).toHaveTextContent('Keep WARMTH: 80%.')
    expect(editor.firstChild).toBe(typed)
    expect(editor).toHaveFocus()
    expect(frameIn(editor)).toBe('Keep WARMTH: {value}.')
    expect(within(root).getByRole('button', { name: 'More stops' })).toBeDisabled()
    mounted.preview!(null)
    expect(pills(editor)).toEqual(['62%'])
    expect(within(root).getByRole('button', { name: 'More stops' })).toBeEnabled()
    editor.blur()
    expect(commits).toHaveLength(1)
    expect(commits[0]!.mod.state.items[0]!.v).toBe(62)
  })
})

describe('Mod settings: drafts, flush and discard', () => {
  it('flushes two drafts as one detached commit, then nothing more', () => {
    let refuse = true
    const { root, commits, received, commit } = mountFor('slider', undefined, { reject: () => refuse })
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    const formality = title(root, 'Formality title')
    typeInto(formality, 'tone')
    expect(commit).toHaveBeenCalledOnce()
    expect(commits).toHaveLength(0)
    expect(frameIn(editor)).toBe('Keep WARMTH: {value}.')
    refuse = false
    expect(flushModSettings(root)).toBe(true)
    expect(commits).toHaveLength(1)
    expect(commits[0]!.label).toBe('Edit Mod settings')
    expect(commits[0]!.mod.state.items.map(({ label, frame }) => `${label}|${frame}`))
      .toEqual(['WARMTH|Keep WARMTH: {value}.', 'tone|'])
    last(received).state.items[0]!.v = 1
    expect(pills(prose(root, 'Warmth prompt'))).toEqual(['62%'])
    expect(flushModSettings(root)).toBe(true)
    formality.blur()
    editor.blur()
    expect(commit).toHaveBeenCalledTimes(2)
    expect(commits).toHaveLength(1)
  })

  it('names a one-field flush by that field', () => {
    const { root, commits } = mountFor('pad')
    typeInto(within(root).getByRole('textbox', { name: 'X high end' }), 'hot')
    flushModSettings(root)
    expect(commits.map((commit) => commit.label)).toEqual(['Rename Pad end'])
    expect(commits[0]!.mod.state.axes.x.hi).toBe('hot')
  })

  it('adds nothing for a clean flush', () => {
    const { root, commit } = mountFor('dial')
    expect(flushModSettings(root)).toBe(true)
    expect(commit).not.toHaveBeenCalled()
  })

  it('keeps a refused flush recoverable, cancels the event and says so', () => {
    let refuse = true
    const { root, commits, commit } = mountFor('slider', undefined, { reject: () => refuse })
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    expect(flushModSettings(root)).toBe(false)
    expect(commit).toHaveBeenCalledOnce()
    expect(commits).toHaveLength(0)
    const banner = within(root).getByRole('alert')
    expect(banner).toBeVisible()
    expect(banner).toHaveTextContent("Couldn't save changes.")
    expect(sessionFor(root)!.dirty()).toBe(true)
    expect(frameIn(editor)).toBe('Keep WARMTH: {value}.')
    refuse = false
    expect(flushModSettings(root)).toBe(true)
    expect(commits).toHaveLength(1)
    expect(banner).not.toBeVisible()
  })

  describe('a refused save', () => {
    it('keeps the draft, shows a visible banner and saves it on Retry', async () => {
      const user = userEvent.setup()
      let refuse = true
      const { root, commits, commit } = mountFor('slider', undefined, { reject: () => refuse })
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'Keep ')
      editor.blur()
      expect(commit).toHaveBeenCalledOnce()
      expect(commits).toHaveLength(0)
      const banner = within(root).getByRole('alert')
      expect(banner).toHaveClass('mod-settings-error')
      expect(banner).toBeVisible()
      expect(banner).toHaveTextContent("Couldn't save changes.")
      expect(banner.closest('.mod-settings-visually-hidden')).toBeNull()
      expect(banner.previousElementSibling).toHaveClass('mod-guide')
      expect(Array.from(root.children).indexOf(banner)).toBeGreaterThan(
        Array.from(root.children).indexOf(root.querySelector('.mod-guide')!),
      )
      expect(sessionFor(root)!.dirty()).toBe(true)
      expect(frameIn(editor)).toBe('Keep WARMTH: {value}.')

      await user.click(within(banner).getByRole('button', { name: 'Retry' }))
      expect(commit).toHaveBeenCalledTimes(2)
      expect(banner).toBeVisible()
      expect(frameIn(editor)).toBe('Keep WARMTH: {value}.')

      refuse = false
      await user.click(within(banner).getByRole('button', { name: 'Retry' }))
      expect(commits.map((entry) => entry.label)).toEqual(['Edit Mod prompt'])
      expect(commits[0]!.mod.state.items[0]!.frame).toBe('Keep WARMTH: {value}.')
      expect(banner).not.toBeVisible()
      expect(sessionFor(root)!.dirty()).toBe(false)
      await flush()
      expect(frameIn(prose(root, 'Warmth prompt'))).toBe('Keep WARMTH: {value}.')
    })

    it('throws away the draft on Discard and shows the last saved Mod', async () => {
      const user = userEvent.setup()
      const { root, commits } = mountFor('slider', undefined, { reject: () => true })
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'Keep ')
      const warmth = title(root, 'Warmth title')
      typeInto(warmth, 'tone')
      warmth.blur()
      const banner = within(root).getByRole('alert')
      expect(banner).toBeVisible()
      await user.click(within(banner).getByRole('button', { name: 'Discard' }))
      expect(banner).not.toBeVisible()
      expect(sessionFor(root)!.dirty()).toBe(false)
      expect(commits).toHaveLength(0)
      expect(title(root, 'Warmth title')).toHaveValue('WARMTH')
      expect(frameIn(prose(root, 'Warmth prompt'))).toBe('WARMTH: {value}.')
      expect(prose(root, 'Warmth prompt')).toHaveTextContent('WARMTH: 62 out of 100.')
    })

    it('retries a refused structural edit and treats a throwing host as a refusal', async () => {
      const user = userEvent.setup()
      let mode: 'throw' | 'refuse' | 'accept' = 'throw'
      const { root, commits, commit } = mountFor('slider', undefined, {
        reject: () => {
          if (mode === 'throw') throw new Error('store offline')
          return mode === 'refuse'
        },
      })
      await user.click(button(root, 'More stops'))
      expect(commit).toHaveBeenCalledOnce()
      expect(commits).toHaveLength(0)
      expect(readout(root, 'Stops')).toBe('Smooth')
      const banner = within(root).getByRole('alert')
      expect(banner).toBeVisible()
      mode = 'accept'
      await user.click(within(banner).getByRole('button', { name: 'Retry' }))
      expect(commits.map((entry) => entry.label)).toEqual(['Set Mod stops'])
      expect(banner).not.toBeVisible()
      await flush()
      expect(readout(root, 'Stops')).toBe('3')
    })

    it('returns keyboard focus to the edited field after Retry or Discard', () => {
      let refuse = true
      const { root } = mountFor('slider', undefined, { reject: () => refuse })
      const warmth = title(root, 'Warmth title')
      typeInto(warmth, 'tone')
      fireEvent.keyDown(warmth, { key: 'Enter' })
      const banner = within(root).getByRole('alert')
      const retry = within(banner).getByRole('button', { name: 'Retry' })
      retry.focus()
      refuse = false
      retry.click()
      expect(banner).not.toBeVisible()
      expect(title(root, 'Tone title')).toHaveFocus()
    })

    it('keeps refused text and its alert through a lost and regained selection, then saves on Retry', async () => {
      const user = userEvent.setup()
      let refuse = true
      const { root, commits, commit, setInteractive } = mountFor('slider', undefined, { reject: () => refuse })
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'Keep ')
      editor.blur()
      const banner = within(root).getByRole('alert')
      const retry = within(banner).getByRole('button', { name: 'Retry' })
      const discard = within(banner).getByRole('button', { name: 'Discard' })
      expect(banner).toBeVisible()
      expect(root.dataset.modSettingsRefused).toBe('true')

      setInteractive(false)
      expect(banner).toBeVisible()
      expect(root.dataset.modSettingsRefused).toBe('true')
      expect(frameIn(prose(root, 'Warmth prompt'))).toBe('Keep WARMTH: {value}.')
      expect(sessionFor(root)!.dirty()).toBe(true)
      expect(retry).toBeDisabled()
      expect(discard).toBeDisabled()
      expect(flushModSettings(root)).toBe(false)
      expect(commit).toHaveBeenCalledOnce()
      expect(frameIn(prose(root, 'Warmth prompt'))).toBe('Keep WARMTH: {value}.')

      setInteractive(true)
      expect(banner).toBeVisible()
      expect(retry).toBeEnabled()
      expect(discard).toBeEnabled()
      expect(frameIn(prose(root, 'Warmth prompt'))).toBe('Keep WARMTH: {value}.')
      expect(sessionFor(root)!.dirty()).toBe(true)
      refuse = false
      await user.click(retry)
      expect(commits.map((entry) => entry.label)).toEqual(['Edit Mod prompt'])
      expect(commits[0]!.mod.state.items[0]!.frame).toBe('Keep WARMTH: {value}.')
      expect(banner).not.toBeVisible()
      expect(root.dataset.modSettingsRefused).toBeUndefined()
      expect(sessionFor(root)!.dirty()).toBe(false)
    })

    it('keeps a refused structural edit through a lost and regained selection, then saves on Retry', async () => {
      const user = userEvent.setup()
      let refuse = true
      const { root, commits, setInteractive } = mountFor('slider', undefined, { reject: () => refuse })
      await user.click(button(root, 'More stops'))
      const banner = within(root).getByRole('alert')
      expect(banner).toBeVisible()
      expect(readout(root, 'Stops')).toBe('Smooth')

      setInteractive(false)
      expect(banner).toBeVisible()
      expect(within(banner).getByRole('button', { name: 'Retry' })).toBeDisabled()
      setInteractive(true)
      expect(banner).toBeVisible()
      expect(root.dataset.modSettingsRefused).toBe('true')

      refuse = false
      await user.click(within(banner).getByRole('button', { name: 'Retry' }))
      expect(commits.map((entry) => entry.label)).toEqual(['Set Mod stops'])
      expect(banner).not.toBeVisible()
      await flush()
      expect(readout(root, 'Stops')).toBe('3')
    })

    it('drops refused text on Discard after a lost and regained selection', async () => {
      const user = userEvent.setup()
      const { root, commits, setInteractive } = mountFor('slider', undefined, { reject: () => true })
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'Keep ')
      editor.blur()
      setInteractive(false)
      setInteractive(true)
      const banner = within(root).getByRole('alert')
      await user.click(within(banner).getByRole('button', { name: 'Discard' }))
      expect(banner).not.toBeVisible()
      expect(root.dataset.modSettingsRefused).toBeUndefined()
      expect(sessionFor(root)!.dirty()).toBe(false)
      expect(commits).toHaveLength(0)
      expect(frameIn(prose(root, 'Warmth prompt'))).toBe('WARMTH: {value}.')
    })

    it('queues a refused Stops change and refused text, and Retry saves both in order', async () => {
      const user = userEvent.setup()
      let refuse = true
      const { root, commits } = mountFor('slider', undefined, { reject: () => refuse })
      await user.click(button(root, 'More stops'))
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'Keep ')
      editor.blur()
      const banner = within(root).getByRole('alert')
      expect(banner).toHaveTextContent("Couldn't save 2 changes.")
      expect(sessionFor(root)!.refused()).toBe(true)

      refuse = false
      await user.click(within(banner).getByRole('button', { name: 'Retry' }))
      expect(commits.map((entry) => entry.label)).toEqual(['Set Mod stops', 'Edit Mod prompt'])
      expect(last(commits).mod.state.steps).toBe(2)
      expect(last(commits).mod.state.items[0]!.frame).toBe('Keep WARMTH: {value}.')
      expect(banner).not.toBeVisible()
      expect(sessionFor(root)!.refused()).toBe(false)
    })

    it('saving the text another way keeps the refused Stops change waiting', async () => {
      const user = userEvent.setup()
      let refuse = true
      const { root, commits } = mountFor('slider', undefined, { reject: () => refuse })
      await user.click(button(root, 'More stops'))
      refuse = false
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'Keep ')
      editor.blur()
      expect(commits.map((entry) => entry.label)).toEqual(['Edit Mod prompt'])
      const banner = within(root).getByRole('alert')
      expect(banner).toBeVisible()
      expect(banner).toHaveTextContent("Couldn't save changes.")
      await user.click(within(banner).getByRole('button', { name: 'Retry' }))
      expect(commits.map((entry) => entry.label)).toEqual(['Edit Mod prompt', 'Set Mod stops'])
      expect(banner).not.toBeVisible()
    })

    it('Board Redo waits on a refused save instead of discarding its text', () => {
      const { root } = mountFor('slider', undefined, { reject: () => true })
      root.dataset.modSettingsOpen = 'true'
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'Keep ')
      editor.blur()
      const actions = { undo: vi.fn(), redo: vi.fn() }
      runBoardHistory('redo', actions)
      expect(actions.redo).not.toHaveBeenCalled()
      expect(frameIn(prose(root, 'Warmth prompt'))).toBe('Keep WARMTH: {value}.')
      expect(within(root).getByRole('alert')).toBeVisible()
      expect(within(root).getByRole('button', { name: 'Retry' })).toHaveFocus()
      runBoardHistory('undo', actions)
      expect(actions.undo).not.toHaveBeenCalled()
      expect(sessionFor(root)!.dirty()).toBe(true)
    })

    it('focus after Retry never falls to the page when the edited field is collapsed away', () => {
      let refuse = true
      const { root, dialog } = mountFor('slider', undefined, { reject: () => refuse, focusTreatment: true })
      const guide = root.querySelector<HTMLTextAreaElement>('.mod-guide-text')!
      guide.focus()
      typeInto(guide, 'Be brief.')
      guide.blur()
      const banner = within(root).getByRole('alert')
      expect(banner).toBeVisible()
      root.querySelector<HTMLButtonElement>('.mod-guide-trigger')!.click()
      expect(root.querySelector('.mod-guide-body')).toHaveProperty('hidden', true)
      const retry = within(banner).getByRole('button', { name: 'Retry' })
      retry.focus()
      refuse = false
      retry.click()
      expect(banner).not.toBeVisible()
      expect(document.activeElement).not.toBe(document.body)
      expect(dialog.contains(document.activeElement)).toBe(true)
      expect(guide).not.toHaveFocus()
    })

    it('a later save from the same control supersedes its refused attempt (Stops)', async () => {
      const user = userEvent.setup()
      let refuse = true
      const { root, commits } = mountFor('slider', undefined, { reject: () => refuse })
      await user.click(button(root, 'More stops'))
      expect(within(root).getByRole('alert')).toBeVisible()
      refuse = false
      await user.click(button(root, 'More stops'))
      await flush()
      await user.click(button(root, 'More stops'))
      await flush()
      expect(last(commits).mod.state.steps).toBe(3)
      expect(root.querySelector('.mod-settings-error')).toHaveProperty('hidden', true)
      expect(sessionFor(root)!.refused()).toBe(false)
    })

    it('saved words supersede a refused Reset of the same field', async () => {
      const user = userEvent.setup()
      let refuse = true
      const { root, commits } = mountFor(
        'slider',
        (mod) => { mod.state.items[0]!.frame = 'Old {value} words.' },
        { reject: () => refuse },
      )
      await user.click(button(root, 'Reset Warmth prompt'))
      expect(within(root).getByRole('alert')).toBeVisible()
      refuse = false
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'New ')
      editor.blur()
      expect(last(commits).mod.state.items[0]!.frame).toBe('New Old {value} words.')
      expect(root.querySelector('.mod-settings-error')).toHaveProperty('hidden', true)
    })

    it('two different refused moves are two changes, and Retry applies both', () => {
      let refuse = true
      const { root, current } = mountFor('select', undefined, { reject: () => refuse })
      const grip = (id: string) => rowFor(root, id).querySelector<HTMLButtonElement>('.mod-grip')!
      grip('select-option-3').focus()
      fireEvent.keyDown(grip('select-option-3'), { key: 'ArrowUp' })
      grip('select-option-1').focus()
      fireEvent.keyDown(grip('select-option-1'), { key: 'ArrowDown' })
      const banner = within(root).getByRole('alert')
      expect(banner).toHaveTextContent("Couldn't save 2 changes.")
      refuse = false
      within(banner).getByRole('button', { name: 'Retry' }).click()
      expect(current().state.options.map(({ id }) => id))
        .toEqual(['select-option-0', 'select-option-3', 'select-option-1', 'select-option-2'])
      expect(banner).not.toBeVisible()
    })

    it('a Retry that is refused again keeps keyboard focus on Retry', () => {
      const { root } = mountFor('slider', undefined, { reject: () => true })
      const warmth = title(root, 'Warmth title')
      typeInto(warmth, 'tone')
      fireEvent.keyDown(warmth, { key: 'Enter' })
      const banner = within(root).getByRole('alert')
      const retry = within(banner).getByRole('button', { name: 'Retry' })
      retry.focus()
      retry.click()
      expect(banner).toBeVisible()
      expect(retry).toHaveFocus()
    })

    it('gives the banner keys Eido tooltips', () => {
      const { root } = mountFor('slider', undefined, { reject: () => true })
      const banner = root.querySelector<HTMLElement>('.mod-settings-error')!
      expect(modTooltipLabel(within(banner).getByRole('button', { name: 'Retry', hidden: true }))).toBe('Save again')
      expect(modTooltipLabel(within(banner).getByRole('button', { name: 'Discard', hidden: true }))).toBe('Drop changes')
    })

    it('clears the refused mark when the sheet is disposed', () => {
      const { root, mounted } = mountFor('slider', undefined, { reject: () => true })
      const editor = prose(root, 'Warmth prompt')
      typeAtStart(editor, 'Keep ')
      editor.blur()
      expect(root.dataset.modSettingsRefused).toBe('true')
      mounted.dispose()
      expect(root.dataset.modSettingsRefused).toBeUndefined()
    })

    it('hides the banner once nothing is left to retry', () => {
      let refuse = true
      const { root } = mountFor('slider', undefined, { reject: () => refuse })
      const warmth = title(root, 'Warmth title')
      typeInto(warmth, 'tone')
      warmth.blur()
      const banner = within(root).getByRole('alert')
      expect(banner).toBeVisible()
      refuse = false
      typeInto(warmth, 'WARMTH')
      expect(sessionFor(root)!.dirty()).toBe(false)
      expect(banner).not.toBeVisible()
    })
  })

  it('settles a flush whose candidate equals the committed Mod without a write', () => {
    const { root, commit } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    deleteAtStart(editor, 5)
    expect(flushModSettings(root)).toBe(true)
    expect(commit).not.toHaveBeenCalled()
  })

  it('discards drafts so the following blur commits nothing', () => {
    const { root, commits } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    discardModSettings(root)
    expect(sessionFor(root)!.dirty()).toBe(false)
    expect(prose(root, 'Warmth prompt')).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(frameIn(editor)).toBe('WARMTH: {value}.')
    editor.blur()
    expect(commits).toHaveLength(0)

    const warmth = title(root, 'Warmth title')
    typeInto(warmth, 'tone')
    expect(prose(root, 'Tone prompt')).toBeInTheDocument()
    discardModSettings(root)
    expect(warmth.value).toBe('WARMTH')
    expect(prose(root, 'Warmth prompt')).toHaveTextContent('WARMTH: 62 out of 100.')
    warmth.blur()
    expect(commits).toHaveLength(0)
  })

  it('publishes dirty changes to subscribers and drops them on lock', () => {
    const { root, setInteractive, commits } = mountFor('slider')
    const listener = vi.fn()
    const unsubscribe = subscribeSettingsDirty(listener)
    root.dataset.modSettingsOpen = 'true'
    expect(hasDirtySettings()).toBe(false)
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    expect(listener).toHaveBeenCalled()
    expect(hasDirtySettings()).toBe(true)
    listener.mockClear()
    setInteractive(false)
    expect(listener).toHaveBeenCalled()
    expect(hasDirtySettings()).toBe(false)
    expect(sessionFor(root)!.interactive()).toBe(false)
    editor.firstChild!.textContent = 'Changed '
    input(editor)
    editor.dispatchEvent(new Event('blur'))
    expect(flushModSettings(root)).toBe(true)
    expect(commits).toHaveLength(0)
    setInteractive(true)
    expect(prose(root, 'Warmth prompt')).toHaveTextContent('WARMTH: 62 out of 100.')
    expect(sessionFor(root)!.dirty()).toBe(false)
    unsubscribe()
  })

  it('keeps unrelated incoming values while a draft is dirty', () => {
    const { root, sync, current, commits } = mountFor('slider')
    const editor = prose(root, 'Warmth prompt')
    typeAtStart(editor, 'Keep ')
    const moved = cloneDetached(current())
    moved.state.items[0]!.v = 80
    sync(moved)
    expect(frameIn(editor)).toBe('Keep WARMTH: {value}.')
    expect(pills(editor)).toEqual(['80%'])
    flushModSettings(root)
    expect(commits[0]!.mod.state.items[0]).toMatchObject({ v: 80, frame: 'Keep WARMTH: {value}.' })
  })

  it('drops a draft whose part disappeared', () => {
    const { root, sync, current, commits } = mountFor('slider')
    typeAtStart(prose(root, 'Formality prompt'), 'Keep ')
    expect(sessionFor(root)!.dirty()).toBe(true)
    const next = cloneDetached(current())
    next.state.items.pop()
    sync(next)
    expect(sessionFor(root)!.dirty()).toBe(false)
    expect(root.querySelectorAll('.mod-script-row')).toHaveLength(1)
    expect(flushModSettings(root)).toBe(true)
    expect(commits).toHaveLength(0)
  })

  it('drops stop-name drafts when the stop count changes elsewhere', () => {
    const { root, sync, current, commits } = mountFor('slider', (mod) => {
      mod.state.steps = 2
      mod.state.stops = ['', '', '']
    })
    typeInto(within(root).getByRole('textbox', { name: 'Stop label at 50%' }) as HTMLInputElement, 'Balanced')
    expect(sessionFor(root)!.dirty()).toBe(true)
    const next = cloneDetached(current())
    next.state.steps = 4
    next.state.stops = ['', '', '', '', '']
    sync(next)
    expect(sessionFor(root)!.dirty()).toBe(false)
    expect(within(root).getAllByRole('textbox', { name: /^Stop label at / })).toHaveLength(5)
    expect(flushModSettings(root)).toBe(true)
    expect(commits).toHaveLength(0)
  })

  it('keeps scroll and focus through a structural update, moving focus off a removed row', () => {
    const { root, dialog, sync, current } = mountFor('slider')
    let top = 0
    Object.defineProperties(dialog, {
      scrollTop: { get: () => top, set: (value: number) => { top = value }, configurable: true },
      scrollHeight: { get: () => 2000, configurable: true },
      clientHeight: { get: () => 400, configurable: true },
    })
    dialog.scrollTop = 300
    const more = button(root, 'More stops')
    more.focus()
    const stepped = cloneDetached(current())
    stepped.state.steps = 3
    stepped.state.stops = ['', '', '', '']
    sync(stepped)
    expect(dialog.scrollTop).toBe(300)
    expect(more).toHaveFocus()
    expect(within(root).getAllByRole('textbox', { name: /^Stop label at / })).toHaveLength(4)

    title(root, 'Formality title').focus()
    const shorter = cloneDetached(current())
    shorter.state.items.pop()
    sync(shorter)
    expect(title(root, 'Warmth title')).toHaveFocus()
    expect(dialog.scrollTop).toBe(300)
  })

  it('disposes once, commits nothing and releases its history registration', () => {
    const { root, mounted, commits } = mountFor('slider')
    typeAtStart(prose(root, 'Warmth prompt'), 'Keep ')
    mounted.dispose()
    mounted.dispose()
    expect(root.childElementCount).toBe(0)
    expect(sessionFor(root)).toBeUndefined()
    expect(flushModSettings(root)).toBe(true)
    expect(commits).toHaveLength(0)
  })
})

describe('Mod settings: stops', () => {
  it('steps a Slider from Smooth through every count and back, never storing 1', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('slider')
    const more = button(root, 'More stops')
    const fewer = button(root, 'Fewer stops')
    expect(fewer).toBeDisabled()
    expect(root.querySelector('.mod-settings-stops')).toHaveProperty('hidden', true)

    await user.click(more)
    await flush()
    expect(last(commits).label).toBe('Set Mod stops')
    expect(last(commits).mod.state).toMatchObject({ steps: 2, stops: ['', '', ''] })
    expect(last(commits).mod.state.items.map(({ v }) => v)).toEqual([50, 50])
    expect(readout(root, 'Stops')).toBe('3')
    expect(more).toHaveFocus()
    const names = within(root).getAllByRole('textbox', { name: /^Stop label at / })
    expect(names.map((field) => field.getAttribute('aria-label')))
      .toEqual(['Stop label at 0%', 'Stop label at 50%', 'Stop label at 100%'])
    expect(names.every((field) => field.getAttribute('placeholder') === 'Label')).toBe(true)
    expect(Array.from(root.querySelectorAll('.mod-settings-stops__pos')).map((tag) => tag.textContent))
      .toEqual(['0%', '50%', '100%'])

    typeInto(names[1] as HTMLInputElement, 'Balanced')
    expect(pills(prose(root, 'Warmth prompt'))).toEqual(['Balanced, step 2 of 3'])
    expect(pills(prose(root, 'Formality prompt'))).toEqual(['Balanced, step 2 of 3'])
    ;(names[1] as HTMLInputElement).blur()
    await flush()
    expect(last(commits).label).toBe('Rename Mod stop')
    expect(last(commits).mod.state.stops).toEqual(['', 'Balanced', ''])

    const shown = ['3']
    for (let step = 0; step < 8; step += 1) {
      await user.click(more)
      await flush()
      shown.push(readout(root, 'Stops'))
    }
    expect(shown).toEqual(['3', '4', '5', '6', '7', '8', '9', '10', '11'])
    expect(root.querySelectorAll('.mod-settings-stops__row')).toHaveLength(11)
    expect(more).toBeDisabled()
    expect(fewer).toHaveFocus()

    for (let step = 0; step < 9; step += 1) {
      await user.click(fewer)
      await flush()
    }
    expect(readout(root, 'Stops')).toBe('Smooth')
    expect(last(commits).mod.state.stops).toEqual([])
    expect(root.querySelectorAll('.mod-settings-stops__row')).toHaveLength(0)
    expect(fewer).toBeDisabled()
    expect(more).toHaveFocus()
    expect(commits.every((commit) => commit.mod.state.steps !== 1)).toBe(true)
    expect(within(root).getByRole('group', { name: 'Stops' }).querySelector('.val'))
      .toHaveAttribute('aria-live', 'polite')
  })

  it('materializes one name per stop on the first deliberate edit only', () => {
    const { root, commits } = mountFor('dial', (mod) => {
      mod.state.steps = 2
      mod.state.stops = ['low', 'high']
    })
    expect(pills(prose(root, 'Detail prompt'))).toEqual(['40 out of 100'])
    const middle = within(root).getByRole('textbox', { name: 'Stop label at 50%' }) as HTMLInputElement
    expect(middle.value).toBe('')
    typeInto(middle, 'mid')
    middle.blur()
    expect(commits[0]!.mod.state.stops).toEqual(['low', 'mid', ''])
  })

  it('applies to Filter, keeps endpoint names and pins limit ends', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('filter', (mod) => {
      mod.state.lanes.push(
        { id: 'filter-lane-x', label: 'DEPTH', mode: 'at-least', lo: 25, hi: 100, frame: '' },
        { id: 'filter-lane-y', label: 'TONE', mode: 'between', lo: 30, hi: 60, frame: '' },
      )
    })
    expect(within(root).getAllByRole('textbox', { name: /^Stop label at / })).toHaveLength(5)
    expect(pills(prose(root, 'Length prompt'))).toEqual(['no more than a section'])
    await user.click(button(root, 'Fewer stops'))
    const committed = last(commits).mod
    expect(committed.state.steps).toBe(3)
    expect(committed.state.stops).toEqual(['a sentence', '', '', 'an essay'])
    const [length, depth, tone] = committed.state.lanes
    expect(length).toMatchObject({ mode: 'no-more-than', lo: 0 })
    expect(depth).toMatchObject({ mode: 'at-least', hi: 100 })
    expect(tone!.lo).toBeLessThanOrEqual(tone!.hi)
    expect(last(committed.state.stops)).toBe('an essay')
    await flush()
    expect(within(root).getAllByRole('textbox', { name: /^Stop label at / })).toHaveLength(4)
    expect(readout(root, 'Stops')).toBe('4')
    await user.click(button(root, 'More stops'))
    expect(last(commits).mod.state.stops).toEqual(['a sentence', 'a paragraph', 'a section', 'a page', 'an essay'])
  })

  it('resizes names by place on the scale, never by index', () => {
    expect(resizeStopNames(['Low', 'Mid', 'High'], 4)).toEqual(['Low', '', 'Mid', '', 'High'])
    expect(resizeStopNames(['a', 'b', 'c', 'd', 'e'], 2)).toEqual(['a', 'c', 'e'])
    expect(resizeStopNames(['a', 'b', 'c', 'd', 'e'], 3)).toEqual(['a', '', '', 'e'])
    expect(resizeStopNames([], 2)).toEqual(['', '', ''])
    expect(resizeStopNames(['a', 'b', 'c'], 0)).toEqual([])
    expect(stopPositionKey(1, 2)).toBe('1/2')
    expect(stopPositionKey(2, 4)).toBe('1/2')
    expect(stopPositionKey(0, 7)).toBe('0/1')
    expect(stopPositionKey(9, 9)).toBe('1/1')
    expect(stopPositionKey(6, 9)).toBe('2/3')
  })

  it('remembers names whose place a count lacks and brings them back', () => {
    const memory = new Map<string, string>()
    const three = ['Low', 'Balanced', 'High']
    const four = resizeStopNames(three, 3, memory)
    expect(four).toEqual(['Low', '', '', 'High'])
    const five = resizeStopNames(four, 4, memory)
    expect(five).toEqual(['Low', '', 'Balanced', '', 'High'])
    const cleared = resizeStopNames(['Low', '', '', '', 'High'], 2, memory)
    expect(cleared).toEqual(['Low', '', 'High'])
  })

  describe('stop names keep their place as the count changes', () => {
    const shownNames = (root: HTMLElement) => within(root)
      .getAllByRole('textbox', { name: /^Stop label at / })
      .map((field) => [field.getAttribute('aria-label')!.replace('Stop label at ', ''), (field as HTMLInputElement).value])
      .filter(([, value]) => value)
      .map(([at, value]) => `${at}=${value}`)

    async function sliderWithStops(names: string[]) {
      const user = userEvent.setup()
      const mounted = mountFor('slider', (mod) => {
        mod.state.steps = names.length - 1
        mod.state.stops = [...names]
        mod.state.items.forEach((item) => { item.v = 50 })
      })
      const fewer = () => user.click(button(mounted.root, 'Fewer stops'))
      const more = () => user.click(button(mounted.root, 'More stops'))
      return { ...mounted, fewer, more }
    }

    it('keeps Balanced at 50% through 3, 4 and 5 stops', async () => {
      const { root, commits, more } = await sliderWithStops(['Cool', 'Balanced', 'Warm'])
      expect(shownNames(root)).toEqual(['0%=Cool', '50%=Balanced', '100%=Warm'])
      expect(pills(prose(root, 'Warmth prompt'))).toEqual(['Balanced, step 2 of 3, from Cool to Warm'])
      await more()
      await flush()
      expect(readout(root, 'Stops')).toBe('4')
      expect(last(commits).mod.state.stops).toEqual(['Cool', '', '', 'Warm'])
      expect(shownNames(root)).toEqual(['0%=Cool', '100%=Warm'])
      await more()
      await flush()
      expect(readout(root, 'Stops')).toBe('5')
      expect(last(commits).mod.state.stops).toEqual(['Cool', '', 'Balanced', '', 'Warm'])
      expect(shownNames(root)).toEqual(['0%=Cool', '50%=Balanced', '100%=Warm'])
      expect(within(root).getByRole('textbox', { name: 'Stop label at 50%' })).toHaveValue('Balanced')
      expect(within(root).getByRole('textbox', { name: 'Stop label at 25%' })).toHaveValue('')
    })

    it('keeps every name in place from 5 down to 4 and 3 stops', async () => {
      const { root, commits, fewer } = await sliderWithStops(['Cool', 'Mild', 'Balanced', 'Toasty', 'Warm'])
      await fewer()
      await flush()
      expect(last(commits).mod.state.stops).toEqual(['Cool', '', '', 'Warm'])
      await fewer()
      await flush()
      expect(last(commits).mod.state.stops).toEqual(['Cool', 'Balanced', 'Warm'])
      expect(shownNames(root)).toEqual(['0%=Cool', '50%=Balanced', '100%=Warm'])
    })

    it('restores hidden names going 5, 4, 5 and 3, 5, 3', async () => {
      const five = await sliderWithStops(['Cool', 'Mild', 'Balanced', 'Toasty', 'Warm'])
      await five.fewer()
      await flush()
      await five.more()
      await flush()
      expect(last(five.commits).mod.state.stops).toEqual(['Cool', 'Mild', 'Balanced', 'Toasty', 'Warm'])
      five.mounted.dispose()
      document.body.replaceChildren()

      const three = await sliderWithStops(['Cool', 'Balanced', 'Warm'])
      await three.more()
      await flush()
      await three.more()
      await flush()
      const quarter = within(three.root).getByRole('textbox', { name: 'Stop label at 25%' }) as HTMLInputElement
      typeInto(quarter, 'Mild')
      quarter.blur()
      await flush()
      await three.fewer()
      await flush()
      await three.fewer()
      await flush()
      expect(last(three.commits).mod.state.stops).toEqual(['Cool', 'Balanced', 'Warm'])
      await three.more()
      await flush()
      await three.more()
      await flush()
      expect(last(three.commits).mod.state.stops).toEqual(['Cool', 'Mild', 'Balanced', '', 'Warm'])
    })

    it('keeps names through Smooth and forgets a name the person cleared', async () => {
      const { root, commits, fewer, more } = await sliderWithStops(['Cool', 'Balanced', 'Warm'])
      await fewer()
      await flush()
      expect(readout(root, 'Stops')).toBe('Smooth')
      expect(last(commits).mod.state.stops).toEqual([])
      await more()
      await flush()
      expect(last(commits).mod.state.stops).toEqual(['Cool', 'Balanced', 'Warm'])
      const middle = within(root).getByRole('textbox', { name: 'Stop label at 50%' }) as HTMLInputElement
      typeInto(middle, '')
      middle.blur()
      await flush()
      await more()
      await flush()
      await more()
      await flush()
      expect(last(commits).mod.state.stops).toEqual(['Cool', '', '', '', 'Warm'])
    })
  })

  describe('waiting stop names outlive one open sheet for the same Card', () => {
    const CARD = 'card-a'

    function sliderSheet(cardId: string | undefined, from: Mod<'slider'> | string[]) {
      const user = userEvent.setup()
      const mounted = mountFor('slider', (mod) => {
        if (Array.isArray(from)) {
          mod.state.steps = from.length - 1
          mod.state.stops = [...from]
          mod.state.items.forEach((item) => { item.v = 50 })
        } else {
          mod.state = cloneDetached(from.state)
        }
      }, cardId === undefined ? {} : { cardId })
      const more = async () => {
        await user.click(button(mounted.root, 'More stops'))
        await flush()
      }
      return { ...mounted, more }
    }

    function close(sheet: ReturnType<typeof sliderSheet>) {
      sheet.mounted.dispose()
      document.body.replaceChildren()
    }

    it('brings Balanced back at 50% going 3, 4, close, reopen, 5', async () => {
      const first = sliderSheet(CARD, ['Cool', 'Balanced', 'Warm'])
      await first.more()
      expect(last(first.commits).mod.state.stops).toEqual(['Cool', '', '', 'Warm'])
      close(first)

      const reopened = sliderSheet(CARD, first.current())
      expect(readout(reopened.root, 'Stops')).toBe('4')
      await reopened.more()
      expect(last(reopened.commits).mod.state.stops).toEqual(['Cool', '', 'Balanced', '', 'Warm'])
      expect(within(reopened.root).getByRole('textbox', { name: 'Stop label at 50%' })).toHaveValue('Balanced')
    })

    it('keeps each Card to its own names, and a sheet without a Card to itself', async () => {
      const first = sliderSheet(CARD, ['Cool', 'Balanced', 'Warm'])
      await first.more()
      close(first)

      const otherCard = sliderSheet('card-b', first.current())
      await otherCard.more()
      expect(last(otherCard.commits).mod.state.stops).toEqual(['Cool', '', '', '', 'Warm'])
      close(otherCard)

      const noCard = sliderSheet(undefined, first.current())
      await noCard.more()
      expect(last(noCard.commits).mod.state.stops).toEqual(['Cool', '', '', '', 'Warm'])
    })

    it('never brings back a name the person cleared, even when the count changes elsewhere', async () => {
      const sheet = sliderSheet(CARD, ['Cool', 'Balanced', 'Warm'])
      await sheet.more()
      const three = cloneDetached(sheet.current())
      three.state.steps = 2
      three.state.stops = ['Cool', 'Balanced', 'Warm']
      sheet.sync(three)
      const middle = within(sheet.root).getByRole('textbox', { name: 'Stop label at 50%' }) as HTMLInputElement
      typeInto(middle, '')
      middle.blur()
      await flush()
      expect(last(sheet.commits).mod.state.stops).toEqual(['Cool', '', 'Warm'])
      const four = cloneDetached(sheet.current())
      four.state.steps = 3
      four.state.stops = ['Cool', '', '', 'Warm']
      sheet.sync(four)
      close(sheet)

      const reopened = sliderSheet(CARD, four)
      await reopened.more()
      expect(last(reopened.commits).mod.state.stops).toEqual(['Cool', '', '', '', 'Warm'])
    })

    it('forgets a deleted Card, and only that Card', async () => {
      const first = sliderSheet(CARD, ['Cool', 'Balanced', 'Warm'])
      await first.more()
      close(first)
      clearStopNameMemory('card-')
      clearStopNameMemory('card-b')

      const kept = sliderSheet(CARD, first.current())
      await kept.more()
      expect(last(kept.commits).mod.state.stops).toEqual(['Cool', '', 'Balanced', '', 'Warm'])
      close(kept)

      clearStopNameMemory(CARD)
      const forgotten = sliderSheet(CARD, first.current())
      await forgotten.more()
      expect(last(forgotten.commits).mod.state.stops).toEqual(['Cool', '', '', '', 'Warm'])
    })
  })
})

describe('Mod settings: Count', () => {
  it('shows a Mode radio group and hides Scale max in Number', () => {
    const { root } = mountFor('count')
    const group = within(root).getByRole('radiogroup', { name: 'Mode' })
    const radios = within(group).getAllByRole('radio')
    expect(radios.map((radio) => radio.textContent)).toEqual(['Number', 'Percent', 'Ratio'])
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(radios.map((radio) => radio.tabIndex)).toEqual([0, -1, -1])
    expect(within(root).queryByRole('group', { name: 'Scale max' })).toBeNull()
  })

  it('rescales counts when the mode changes and keeps focus on the chosen radio', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('count')
    await user.click(within(root).getByRole('radio', { name: 'Percent' }))
    expect(last(commits).label).toBe('Change count mode')
    expect(last(commits).mod.state.items.map(({ n }) => n)).toEqual([1, 0])
    expect(last(commits).mod.state.steps).toBe(4)
    await flush()
    expect(pills(prose(root, 'Worked examples prompt'))).toEqual(['25%'])
    expect(within(root).getByRole('radio', { name: 'Percent' })).toHaveFocus()
    expect(within(root).getByRole('radio', { name: 'Percent' })).toHaveAttribute('aria-checked', 'true')
    expect(readout(root, 'Scale max')).toBe('4')

    await user.click(within(root).getByRole('radio', { name: 'Ratio' }))
    await flush()
    expect(last(commits).mod.state.items.map(({ n }) => n)).toEqual([1, 0])
    expect(pills(prose(root, 'Worked examples prompt'))).toEqual(['1 out of 4'])
    await user.click(within(root).getByRole('button', { name: 'AI guide' }))
    expect(within(root).getByRole('textbox', { name: 'AI guide' })).toHaveValue(defaultTreatment(last(commits).mod))
  })

  it('moves between modes with arrows, Home and End', async () => {
    const { root, commits } = mountFor('count')
    const number = within(root).getByRole('radio', { name: 'Number' })
    number.focus()
    fireEvent.keyDown(number, { key: 'ArrowLeft' })
    expect(last(commits).mod.state.mode).toBe('ratio')
    await flush()
    fireEvent.keyDown(within(root).getByRole('radio', { name: 'Ratio' }), { key: 'ArrowRight' })
    expect(last(commits).mod.state.mode).toBe('number')
    await flush()
    fireEvent.keyDown(within(root).getByRole('radio', { name: 'Number' }), { key: 'End' })
    expect(last(commits).mod.state.mode).toBe('ratio')
    await flush()
    fireEvent.keyDown(within(root).getByRole('radio', { name: 'Ratio' }), { key: 'Home' })
    expect(last(commits).mod.state.mode).toBe('number')
    await flush()
    expect(within(root).getByRole('radio', { name: 'Number' })).toHaveFocus()
  })

  it('caps Number at 10 and clamps counts when Scale max falls', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('count', (mod) => {
      mod.state.mode = 'ratio'
      mod.state.items[0]!.n = 4
    })
    await user.click(button(root, 'Lower scale max'))
    expect(last(commits).label).toBe('Set Count steps')
    expect(last(commits).mod.state.steps).toBe(3)
    expect(last(commits).mod.state.items[0]!.n).toBe(3)
    await flush()
    await user.click(button(root, 'Lower scale max'))
    await flush()
    expect(button(root, 'Lower scale max')).toBeDisabled()
    expect(readout(root, 'Scale max')).toBe('2')

    await user.click(within(root).getByRole('radio', { name: 'Number' }))
    expect(last(commits).mod.state.items[0]!.n).toBe(10)
    expect(last(commits).mod.state.steps).toBe(2)
  })

  it('keeps each Percent share when Scale max changes', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('count', (mod) => {
      mod.state.mode = 'percent'
      mod.state.items[0]!.n = 2
    })
    expect(pills(prose(root, 'Worked examples prompt'))).toEqual(['50%'])
    await user.click(button(root, 'Lower scale max'))
    expect(last(commits).label).toBe('Set Count steps')
    expect(last(commits).mod.state.steps).toBe(3)
    expect(last(commits).mod.state.items[0]!.n).toBe(2)
    await flush()
    for (let step = 0; step < 7; step += 1) {
      await user.click(button(root, 'Raise scale max'))
      await flush()
    }
    expect(last(commits).mod.state.steps).toBe(10)
    expect(last(commits).mod.state.items[0]!.n).toBe(5)
    expect(pills(prose(root, 'Worked examples prompt'))).toEqual(['50%'])
  })

  it('walks Scale max between its bounds of 2 and 10', async () => {
    const user = userEvent.setup()
    const { root } = mountFor('count', (mod) => { mod.state.mode = 'percent' })
    for (let step = 0; step < 10; step += 1) {
      await user.click(button(root, 'Raise scale max'))
      await flush()
    }
    expect(readout(root, 'Scale max')).toBe('10')
    expect(button(root, 'Raise scale max')).toBeDisabled()
  })

  it('follows a mode change made on the Card and nulls an override that now equals the default', async () => {
    const user = userEvent.setup()
    const percentDefault = defaultTreatment(seedOf('count', (mod) => { mod.state.mode = 'percent' }))
    const { root, sync, current, commits } = mountFor('count', (mod) => { mod.treatOverride = percentDefault })
    await user.click(within(root).getByRole('button', { name: 'AI guide' }))
    const guide = within(root).getByRole('textbox', { name: 'AI guide' })
    expect(guide).toHaveValue(percentDefault)
    const fromCard = cloneDetached(current())
    fromCard.state.mode = 'ratio'
    sync(fromCard)
    expect(within(root).getByRole('radio', { name: 'Ratio' })).toHaveAttribute('aria-checked', 'true')
    await user.click(within(root).getByRole('radio', { name: 'Percent' }))
    expect(last(commits).mod.treatOverride).toBeNull()
    await flush()
    expect(guide).toHaveValue(percentDefault)
  })
})

describe('Mod settings: Pad', () => {
  it('shows X and Y places with a grip beside each, and ends', () => {
    const { root } = mountFor('pad')
    const grips = Array.from(root.querySelectorAll<HTMLButtonElement>('.mod-grip'))
    expect(grips.map((grip) => grip.getAttribute('aria-label'))).toEqual(['Move Warmth, 1 of 2', 'Move Depth, 2 of 2'])
    for (const grip of grips) {
      expect(grip.parentElement).toHaveClass('mod-row-lead')
      expect(grip.closest('.mod-script-row')!.querySelector('.mod-row-head .mod-row-tag')).toBeInTheDocument()
    }
    expect(Array.from(root.querySelectorAll('.mod-row-tag')).map((tag) => tag.textContent)).toEqual(['X', 'Y'])
    expect(title(root, 'X Warmth title')).toHaveValue('WARMTH')
    expect(title(root, 'Y Depth title')).toHaveValue('DEPTH')
    for (const name of ['X low end', 'X high end', 'Y low end', 'Y high end']) {
      expect(within(root).getByRole('textbox', { name })).toBeInTheDocument()
    }
    expect(pills(prose(root, 'Warmth prompt'))).toEqual(['62% of the way from COOL to WARM'])
    expect(root.querySelector('.mod-pad-ends__arrow')).toHaveAttribute('aria-hidden', 'true')
  })

  it('swaps axes as one undoable entry and keeps X and Y as places', () => {
    const { root, commits, current } = mountFor('pad', undefined, { autoSync: true })
    const before = cloneDetached(current())
    const grip = rowFor(root, before.state.axes.y.id).querySelector<HTMLButtonElement>('.mod-grip')!
    grip.focus()
    fireEvent.keyDown(grip, { key: 'ArrowUp' })
    expect(commits.map((commit) => commit.label)).toEqual(['Swap Pad axes'])
    const after = commits[0]!.mod
    expect(after.state.axes).toEqual({ x: before.state.axes.y, y: before.state.axes.x })
    expect(after.state.v).toEqual({ x: before.state.v.y, y: before.state.v.x })
    expect(Array.from(root.querySelectorAll('.mod-row-tag')).map((tag) => tag.textContent)).toEqual(['X', 'Y'])
    expect(title(root, 'X Depth title')).toHaveValue('DEPTH')
    expect(title(root, 'Y Warmth title')).toHaveValue('WARMTH')
    expect(within(root).getByRole('textbox', { name: 'X low end' })).toHaveValue('BRIEF')
    expect(within(root).getByRole('textbox', { name: 'Y high end' })).toHaveValue('WARM')
    expect(pills(prose(root, 'Warmth prompt'))).toEqual(['62% of the way from COOL to WARM'])
    expect(pills(prose(root, 'Depth prompt'))).toEqual(['38% of the way from BRIEF to THOROUGH'])
  })

  it('shows only the percent and a hint while one end is empty', () => {
    const { root, commits } = mountFor('pad')
    const hint = root.querySelector<HTMLElement>('.mod-pad-hint')!
    expect(hint.hidden).toBe(true)
    expect(hint).toHaveAttribute('aria-live', 'polite')
    const low = within(root).getByRole('textbox', { name: 'X low end' }) as HTMLInputElement
    const high = within(root).getByRole('textbox', { name: 'X high end' }) as HTMLInputElement
    expect(low).toHaveAttribute('aria-describedby', hint.id)
    expect(high).toHaveAttribute('aria-describedby', hint.id)
    expect(high).toHaveAccessibleDescription('')
    typeInto(high, '')
    expect(pills(prose(root, 'Warmth prompt'))).toEqual(['38% of the way toward COOL'])
    expect(hint.hidden).toBe(false)
    expect(hint).toHaveTextContent('Fill both ends to name the scale.')
    expect(high).toHaveAccessibleDescription('Fill both ends to name the scale.')
    high.blur()
    expect(commits[0]!.label).toBe('Rename Pad end')
    expect(commits[0]!.mod.state.axes.x.hi).toBe('')
  })

  it('steps both axes together from Smooth to 3×3 and snaps the point', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('pad')
    expect(readout(root, 'Grid stops')).toBe('Smooth')
    await user.click(button(root, 'More grid stops'))
    expect(last(commits).label).toBe('Set Pad stops')
    expect(last(commits).mod.state.axes.x.steps).toBe(2)
    expect(last(commits).mod.state.axes.y.steps).toBe(2)
    expect(last(commits).mod.state.v).toEqual({ x: 50, y: 50 })
    await flush()
    expect(readout(root, 'Grid stops')).toBe('3×3')
  })

  it('shows unequal imported axes as they are and evens them on the next step', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('pad', (mod) => {
      mod.state.axes.x.steps = 2
      mod.state.axes.y.steps = 4
    })
    const group = within(root).getByRole('group', { name: 'Grid stops' })
    expect(readout(root, 'Grid stops')).toBe('3×5')
    expect(group).toHaveAttribute('aria-description', 'The two axes have different stops.')
    await user.click(button(root, 'More grid stops'))
    expect(last(commits).mod.state.axes.x.steps).toBe(3)
    expect(last(commits).mod.state.axes.y.steps).toBe(3)
    await flush()
    expect(readout(root, 'Grid stops')).toBe('4×4')
    expect(group).not.toHaveAttribute('aria-description')
  })
})

describe('Mod settings: Switch and Select', () => {
  it('keeps an off switch editable and muted, and speaks its wording once on', async () => {
    const { root, commits, sync, current } = mountFor('switch')
    const jargonRow = rowFor(root, 'switch-item-2')
    const status = jargonRow.querySelector('.mod-row-state')!
    expect(status).toHaveTextContent('Off')
    expect(status).toHaveAttribute('data-tone', 'neutral')
    expect(jargonRow.dataset.muted).toBe('true')
    const jargon = prose(root, 'Allow jargon prompt')
    expect(jargon).toHaveAttribute('contenteditable', 'true')
    expect(jargon).toHaveTextContent('ALLOW JARGON.')
    expect(rowFor(root, 'switch-item-0').querySelector('.mod-row-state')).toHaveTextContent('On')
    expect(rowFor(root, 'switch-item-0').querySelector('.mod-row-state')).toHaveAttribute('data-tone', 'accent')

    replaceText(jargon, 'Jargon is fine.')
    jargon.blur()
    expect(commits[0]!.mod.state.items[2]!.frame).toBe('Jargon is fine.')
    expect(readModContext(commits[0]!.mod).sentences[2]).toEqual(expect.objectContaining({
      text: 'ALLOW JARGON is off.',
      mute: true,
    }))
    await flush()
    const on = cloneDetached(current())
    on.state.items[2]!.on = true
    sync(on)
    expect(status).toHaveTextContent('On')
    expect(jargonRow.dataset.muted).toBe('false')
    expect(readModContext(current()).sentences[2]!.text).toBe('Jargon is fine.')
    for (const editor of proses(root)) {
      expect(editor.querySelector('.mod-token')).toBeNull()
      expect(restoreFor(editor).hidden).toBe(true)
      expect(restoreFor(editor)).toBeDisabled()
    }
  })

  it('shows Picked on one option, speaks every option by its label and never picks on edit', () => {
    const { root, commits } = mountFor('select')
    const picked = Array.from(root.querySelectorAll('.mod-row-state')).filter((pill) => !(pill as HTMLElement).hidden)
    expect(picked).toHaveLength(1)
    expect(picked[0]).toHaveTextContent('Picked')
    expect(picked[0]!.closest<HTMLElement>('.mod-script-row')!.dataset.modPartId).toBe('select-option-0')
    expect(rowFor(root, 'select-option-1').dataset.muted).toBe('true')
    const untouched = prose(root, 'Public prompt')
    expect(untouched).toHaveTextContent('AUDIENCE: PUBLIC.')
    expect(untouched.dataset.mode).toBe('automatic')
    replaceText(prose(root, 'Client prompt'), 'Write for a client.')
    prose(root, 'Client prompt').blur()
    expect(commits[0]!.mod.state.picked).toBe(0)
    replaceText(untouched, 'Plain words')
    expect(untouched.dataset.mode).toBe('custom')
    replaceText(untouched, '')
    expect(untouched).toHaveTextContent('AUDIENCE: PUBLIC.')
    expect(untouched.dataset.mode).toBe('automatic')
  })

  it('keeps custom words on an Off switch or unpicked option in custom mode, never automatic', () => {
    const switches = mountFor('switch', (mod) => {
      mod.state.items[1]!.on = false
      mod.state.items[2]!.frame = 'Expert terms are fine.'
    })
    const jargon = prose(switches.root, 'Allow jargon prompt')
    expect(rowFor(switches.root, 'switch-item-2').querySelector('.mod-row-state')).toHaveTextContent('Off')
    expect(jargon.dataset.mode).toBe('custom')
    expect(jargon).not.toHaveAttribute('data-mode', 'automatic')
    expect(rowFor(switches.root, 'switch-item-2').querySelector('.mod-row-reset')).not.toHaveProperty('hidden', true)
    const automatic = prose(switches.root, 'End with a summary prompt')
    expect(automatic.dataset.mode).toBe('automatic')
    for (const mounted of mounts.splice(0)) mounted.dispose()
    document.body.replaceChildren()

    const select = mountFor('select', (mod) => { mod.state.options[1]!.frame = 'Skip the basics.' })
    const teammate = prose(select.root, 'Teammate prompt')
    expect(rowFor(select.root, 'select-option-1').querySelector('.mod-row-state')).toHaveProperty('hidden', true)
    expect(teammate.dataset.mode).toBe('custom')
  })

  it('speaks an untouched pick by its label and keeps Picked with its option through moves', () => {
    const { root, current } = mountFor('select', (mod) => { mod.state.picked = 3 })
    expect(readModContext(current()).sentences).toEqual([
      { text: 'AUDIENCE: PUBLIC.', html: 'AUDIENCE: PUBLIC.' },
    ])
    const grip = (id: string) => rowFor(root, id).querySelector<HTMLButtonElement>('.mod-grip')!
    const pickedRow = () => root.querySelector('.mod-row-state:not([hidden])')!.closest<HTMLElement>('.mod-script-row')!.dataset.modPartId
    grip('select-option-3').focus()
    fireEvent.keyDown(grip('select-option-3'), { key: 'ArrowUp' })
    expect(current().state.options[current().state.picked]!.id).toBe('select-option-3')
    expect(pickedRow()).toBe('select-option-3')
    grip('select-option-1').focus()
    fireEvent.keyDown(grip('select-option-1'), { key: 'ArrowDown' })
    expect(current().state.options.map(({ id }) => id))
      .toEqual(['select-option-0', 'select-option-3', 'select-option-1', 'select-option-2'])
    expect(current().state.options[current().state.picked]!.id).toBe('select-option-3')
    expect(pickedRow()).toBe('select-option-3')
  })
})

describe('Mod settings: Order and Mixer', () => {

  it('ranks Order rows by permutation and lets a phrase outrank its title', () => {
    const { root, commits } = mountFor('order', (mod) => { mod.state.perm = [2, 0, 1] })
    const overall = prose(root, 'Overall prompt')
    expect(overall).toHaveTextContent('PRIORITIES: BREVITY, then CLARITY, then DEPTH.')
    expect(Array.from(root.querySelectorAll('.mod-row-rank')).map((rank) => rank.textContent))
      .toEqual(['#1', '#2', '#3'])
    expect(rowFor(root, 'order-item-2').querySelector('.mod-row-rank')).toHaveTextContent('#1')
    expect(title(root, 'Brevity title')).toBeInTheDocument()

    const depth = title(root, 'Depth title')
    typeInto(depth, 'rigor')
    expect(pills(overall)).toEqual(['BREVITY, then CLARITY, then rigor'])
    expect(prose(root, 'Rigor phrase')).toHaveTextContent('rigor')
    depth.blur()
    expect(commits[0]!.mod.state.items[1]).toMatchObject({ label: 'rigor', frame: '' })

    const phrase = prose(root, 'Rigor phrase')
    replaceText(phrase, 'deep rigor')
    expect(pills(overall)).toEqual(['BREVITY, then CLARITY, then deep rigor'])
    phrase.blur()
    expect(last(commits).mod.state.items[1]!.frame).toBe('deep rigor')
    expect(JSON.stringify(last(commits).mod.state.perm)).toBe('[2,0,1]')
  })

  it('keeps braces typed into a plain Order phrase as literal words', () => {
    const { root, commits } = mountFor('order')
    const phrase = prose(root, 'Clarity phrase')
    replaceText(phrase, 'clear {value}')
    expect(phrase.querySelector('.mod-token')).toBeNull()
    phrase.blur()
    expect(commits[0]!.mod.state.items[0]!.frame).toBe('clear {value}')
  })

  it('shows the seeded Mixer sentence as automatic and resets a custom one to it', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('mixer')
    const overall = prose(root, 'Overall prompt')
    expect(overall).toHaveTextContent('MIXER: 50% CLARITY, 32% DEPTH and 18% BREVITY.')
    expect(overall.dataset.mode).toBe('automatic')
    replaceText(overall, 'Mix it.')
    overall.blur()
    await flush()
    expect(overall.dataset.mode).toBe('custom')
    await user.click(button(root, 'Reset overall prompt'))
    expect(last(commits).mod.state.frame).toBe('')
    expect(readModContext(last(commits).mod).sentences[0]!.text).toBe('MIXER: 50% CLARITY, 32% DEPTH and 18% BREVITY.')
    await flush()
    expect(overall).toHaveTextContent('MIXER: 50% CLARITY, 32% DEPTH and 18% BREVITY.')
    expect(overall.dataset.mode).toBe('automatic')
  })

  it('omits a channel percent, warns in amber and updates the blend live', () => {
    const { root, commits } = mountFor('mixer')
    const depth = prose(root, 'Depth phrase')
    expect(depth).toHaveTextContent('32% DEPTH')
    replaceText(depth, 'deep cuts')
    expect(pills(prose(root, 'Overall prompt'))).toEqual(['50% CLARITY, deep cuts and 18% BREVITY'])
    expect(prose(root, 'Overall prompt')).toHaveTextContent('MIXER: 50% CLARITY, deep cuts and 18% BREVITY.')
    const restore = restoreFor(depth)
    expect(restore.hidden).toBe(false)
    expect(restore.dataset.kind).toBe('optional')
    expect(restore).toHaveAccessibleDescription('Value is omitted.')
    expect(restore).toHaveTextContent('+32%')
    depth.blur()
    expect(commits[0]!.mod.state.items[1]!.frame).toBe('deep cuts')
  })

  it('keeps shares by ID, ties in list order and fractions intact', () => {
    const { root, current } = mountFor('mixer', (mod) => {
      mod.state.frame = ''
      mod.state.items[0]!.v = 33.3
      mod.state.items[1]!.v = 33.4
      mod.state.items[2]!.v = 33.3
    })
    const overall = prose(root, 'Overall prompt')
    expect(pills(overall)).toEqual(['34% DEPTH, 33% CLARITY and 33% BREVITY'])
    const grip = rowFor(root, 'mixer-item-2').querySelector<HTMLButtonElement>('.mod-grip')!
    grip.focus()
    fireEvent.keyDown(grip, { key: 'ArrowUp' })
    fireEvent.keyDown(rowFor(root, 'mixer-item-2').querySelector<HTMLButtonElement>('.mod-grip')!, { key: 'ArrowUp' })
    expect(current().state.items.map(({ id, v }) => `${id}=${v}`))
      .toEqual(['mixer-item-2=33.3', 'mixer-item-0=33.3', 'mixer-item-1=33.4'])
    expect(pills(overall)).toEqual(['34% DEPTH, 33% BREVITY and 33% CLARITY'])
    expect(Array.from(root.querySelectorAll('.mod-script-row')).map((row) => (row as HTMLElement).dataset.modPartId))
      .toEqual(['mixer-item-2', 'mixer-item-0', 'mixer-item-1'])
  })
})

describe('Mod settings: Radar and Matrix', () => {
  it('shows one Radar readout that follows axis wording, rings and order', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('radar')
    const readoutLine = root.querySelector<HTMLElement>('.mod-radar-readout')!
    expect(root.querySelectorAll('.mod-radar-readout')).toHaveLength(1)
    expect(root.querySelectorAll('.mod-script-row')).toHaveLength(5)
    expect(readoutLine.textContent).toMatch(/^TONE OF VOICE: WARMTH 70 out of 100, DETAIL 50 out of 100/)
    expect(readoutLine).toHaveAttribute('title', readoutLine.textContent!)

    const pace = prose(root, 'Pace phrase')
    replaceText(pace, 'a brisk {value} pace')
    expect(pills(pace)).toEqual(['40%'])
    expect(readoutLine.textContent).toContain('a brisk 40% pace')
    pace.blur()
    expect(commits[0]!.mod.state.axes.map((axis) => axis.frame)).toEqual([undefined, undefined, 'a brisk {value} pace', undefined, undefined])
    await flush()

    const detail = prose(root, 'Detail phrase')
    replaceText(detail, 'thorough')
    const restore = restoreFor(detail)
    expect(restore.dataset.kind).toBe('optional')
    expect(restore.hidden).toBe(false)
    expect(readoutLine.textContent).toContain('WARMTH 70 out of 100, thorough, a brisk 40% pace')
    detail.blur()
    await flush()

    await user.click(button(root, 'More snap rings'))
    expect(last(commits).label).toBe('Set Mod stops')
    expect(last(commits).mod.state.steps).toBe(2)
    expect(last(commits).mod.state.axes.map(({ v }) => v)).toEqual([50, 50, 50, 50, 100])
    await flush()
    expect(readout(root, 'Snap rings')).toBe('2')
    await user.click(button(root, 'More snap rings'))
    await flush()
    expect(readout(root, 'Snap rings')).toBe('3')

    const grip = rowFor(root, 'radar-axis-4').querySelector<HTMLButtonElement>('.mod-grip')!
    grip.focus()
    fireEvent.keyDown(grip, { key: 'ArrowUp' })
    expect(last(commits).mod.state.axes.map(({ label }) => label))
      .toEqual(['WARMTH', 'DETAIL', 'PACE', 'CONFIDENCE', 'FORMALITY'])
    expect(readoutLine.textContent).toBe(readModContext(last(commits).mod).sentences[0]!.text)
  })

  it('clears a custom Radar frame to an empty string, never deleting the key', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('radar', (mod) => { mod.state.axes[1]!.frame = 'deep {value}' })
    await user.click(button(root, 'Reset Detail phrase'))
    expect(commits[0]!.mod.state.axes[1]).toHaveProperty('frame', '')
    expect(commits[0]!.mod.state.axes[0]).not.toHaveProperty('frame')
  })

  it('names Matrix levels and keeps names and cells through level changes', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('matrix')
    expect(proses(root)).toHaveLength(0)
    expect(root.querySelectorAll('.mod-row-reset')).toHaveLength(0)
    const levels = within(root).getAllByRole('textbox', { name: /^Level \d name/ }) as HTMLInputElement[]
    expect(levels.map((field) => field.getAttribute('aria-label')))
      .toEqual(['Level 0 name, empty cells', 'Level 1 name', 'Level 2 name'])
    expect(levels.map((field) => field.placeholder)).toEqual(['none', '50%', '100%'])
    expect(levels.map((field) => field.value)).toEqual(['none', 'lightly', 'strongly'])
    expect(Array.from(root.querySelectorAll('.mod-settings-levels__tag')).map((tag) => tag.textContent))
      .toEqual(['0', '1', '2'])
    expect(title(root, 'Row Warmth title')).toBeInTheDocument()
    expect(title(root, 'Column Intro title')).toBeInTheDocument()

    typeInto(levels[2]!, 'heavily')
    levels[2]!.blur()
    expect(commits[0]!.label).toBe('Rename Matrix level')
    expect(readModContext(commits[0]!.mod).sentences[0]!.text).toBe('WARMTH: INTRO heavily, BODY none, CLOSE lightly.')
    await flush()

    await user.click(button(root, 'More levels'))
    expect(last(commits).label).toBe('Set Matrix stops')
    expect(last(commits).mod.state.stepNames).toEqual(['none', 'lightly', 'heavily', ''])
    await flush()
    await user.click(button(root, 'More levels'))
    expect(last(commits).mod.state.stepNames).toEqual(['none', 'lightly', 'heavily', '', ''])
    expect(last(commits).mod.state.cells).toEqual([[2, 0, 1], [0, 1, 0]])
    await flush()
    expect(button(root, 'More levels')).toBeDisabled()
    expect(within(root).getAllByRole('textbox', { name: /^Level \d name/ })).toHaveLength(5)
    for (let step = 0; step < 3; step += 1) {
      await user.click(button(root, 'Fewer levels'))
      await flush()
    }
    expect(last(commits).mod.state.steps).toBe(2)
    expect(last(commits).mod.state.stepNames).toEqual(['none', 'lightly'])
    expect(last(commits).mod.state.cells).toEqual([[1, 0, 1], [0, 1, 0]])
    expect(button(root, 'Fewer levels')).toBeDisabled()

    await user.click(button(root, 'More levels'))
    expect(last(commits).mod.state.stepNames).toEqual(['none', 'lightly', 'heavily'])
  })

  it('resizes Matrix level names by index and remembers the dropped ones', () => {
    const memory = new Map<string, string>()
    expect(resizeLevelNames(['none', 'light', 'medium', 'strong'], 2, memory)).toEqual(['none', 'light'])
    expect(resizeLevelNames(['none', 'light'], 4, memory)).toEqual(['none', 'light', 'medium', 'strong'])
    expect(resizeLevelNames(['none', 'light', ''], 2, memory)).toEqual(['none', 'light'])
    expect(resizeLevelNames(['none', 'light'], 3, memory)).toEqual(['none', 'light', ''])
    expect(resizeLevelNames([], 2)).toEqual(['none', ''])
  })

  it('reports all-empty cells with the muted line and never creates frames', () => {
    const { root, commits } = mountFor('matrix', (mod) => { mod.state.cells = [[0, 0, 0], [0, 0, 0]] })
    const rowTitle = title(root, 'Row Warmth title')
    typeInto(rowTitle, 'tone')
    rowTitle.blur()
    const committed = commits[0]!.mod
    expect(readModContext(committed).sentences).toEqual([expect.objectContaining({
      text: 'Every cell is empty, so this Mod is not sent.',
      mute: true,
    })])
    for (const part of [...committed.state.rows, ...committed.state.cols]) {
      expect(part).not.toHaveProperty('frame')
    }
  })
})

describe('Mod settings: AI guide', () => {
  it('starts collapsed with a labelled disclosure and no badge', async () => {
    const user = userEvent.setup()
    const { root } = mountFor('slider')
    const trigger = within(root).getByRole('button', { name: 'AI guide' })
    const body = root.querySelector<HTMLElement>('.mod-guide-body')!
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveAttribute('aria-controls', body.id)
    expect(body).toHaveAttribute('role', 'region')
    expect(body).toHaveAttribute('aria-labelledby', trigger.id)
    expect(body.hidden).toBe(true)
    expect(root.querySelector<HTMLElement>('.mod-guide-dot')!.hidden).toBe(true)
    expect(button(root, 'Reset AI guide').hidden).toBe(true)
    expect(trigger.querySelector('button')).toBeNull()

    await user.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const guide = within(root).getByRole('textbox', { name: 'AI guide' })
    expect(guide).toHaveValue(treatment(seedOf('slider')))
    expect(guide).toHaveClass('e-field', 'e-field--prose', 'mod-guide-text')
    expect(guide).toHaveAttribute('rows', '1')
    expect(root.textContent).not.toMatch(/Default|Custom/)
  })

  it('opens straight to the focused guide on a Context handoff', () => {
    const { root } = mountFor('slider', undefined, { focusTreatment: true })
    expect(within(root).getByRole('button', { name: 'AI guide' })).toHaveAttribute('aria-expanded', 'true')
    expect(within(root).getByRole('textbox', { name: 'AI guide' })).toHaveFocus()
  })

  it('shows the dot and Reset on the first edit and resets without toggling', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('slider')
    const trigger = within(root).getByRole('button', { name: 'AI guide' })
    await user.click(trigger)
    const guide = within(root).getByRole('textbox', { name: 'AI guide' }) as HTMLTextAreaElement
    typeInto(guide, 'Treat every value as a soft target.')
    expect(root.querySelector<HTMLElement>('.mod-guide-dot')!.hidden).toBe(false)
    const reset = button(root, 'Reset AI guide')
    expect(reset.hidden).toBe(false)
    expect(reset).toHaveTextContent('Reset')
    guide.blur()
    expect(commits[0]!.label).toBe('Edit Mod treatment')
    expect(commits[0]!.mod.treatOverride).toBe('Treat every value as a soft target.')
    await flush()

    await user.click(reset)
    expect(commits).toHaveLength(2)
    expect(commits[1]!.mod.treatOverride).toBeNull()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await flush()
    expect(guide).toHaveValue(defaultTreatment(seedOf('slider')))
    expect(reset.hidden).toBe(true)
  })

  it('resets a committed guide from the collapsed header in one entry', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('slider', (mod) => { mod.treatOverride = 'Read these softly.' })
    const trigger = within(root).getByRole('button', { name: 'AI guide' })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(root.querySelector<HTMLElement>('.mod-guide-dot')!.hidden).toBe(false)
    await user.click(button(root, 'Reset AI guide'))
    expect(commits).toHaveLength(1)
    expect(commits[0]!.mod.treatOverride).toBeNull()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveFocus()
  })

  it('normalizes the default text and a blank guide to no override', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('slider')
    await user.click(within(root).getByRole('button', { name: 'AI guide' }))
    const guide = within(root).getByRole('textbox', { name: 'AI guide' }) as HTMLTextAreaElement
    typeInto(guide, `  ${defaultTreatment(seedOf('slider'))}  `)
    expect(sessionFor(root)!.dirty()).toBe(false)
    typeInto(guide, '')
    expect(sessionFor(root)!.dirty()).toBe(false)
    guide.blur()
    expect(commits).toHaveLength(0)
    expect(guide).toHaveValue(defaultTreatment(seedOf('slider')))
  })

  it('reads a stored guide equal to the default as no guide, without rewriting it', async () => {
    const user = userEvent.setup()
    const EM = String.fromCharCode(0x2014)
    const current = defaultTreatment(seedOf('slider'))
    const { root, commits } = mountFor('slider', (mod) => { mod.treatOverride = current })
    expect(root.querySelector<HTMLElement>('.mod-guide-dot')!.hidden).toBe(true)
    expect(root.querySelector<HTMLElement>('[aria-label="Reset AI guide"]')!.hidden).toBe(true)
    await user.click(within(root).getByRole('button', { name: 'AI guide' }))
    const guide = within(root).getByRole('textbox', { name: 'AI guide' }) as HTMLTextAreaElement
    expect(guide).toHaveValue(current)
    typeInto(guide, `${current} `)
    expect(sessionFor(root)!.dirty()).toBe(false)
    guide.blur()
    expect(commits).toHaveLength(0)

    const legacy = `Each value runs 0 to 100 ${EM} 0 not at all, 100 as much as possible.`
    for (const mounted of mounts.splice(0)) mounted.dispose()
    document.body.replaceChildren()
    const old = mountFor('slider', (mod) => { mod.treatOverride = legacy })
    expect(old.root.querySelector<HTMLElement>('.mod-guide-dot')!.hidden).toBe(false)
    await user.click(within(old.root).getByRole('button', { name: 'Reset AI guide' }))
    expect(old.commits.map((commit) => commit.mod.treatOverride)).toEqual([null])
  })

  it('settles guide text before collapsing', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('slider')
    const trigger = within(root).getByRole('button', { name: 'AI guide' })
    await user.click(trigger)
    const guide = within(root).getByRole('textbox', { name: 'AI guide' }) as HTMLTextAreaElement
    typeInto(guide, 'Soft targets only.')
    fireEvent.click(trigger)
    expect(commits.map((commit) => commit.mod.treatOverride)).toEqual(['Soft targets only.'])
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('grows the guide to its content on width changes only', async () => {
    const user = userEvent.setup()
    let observed: ResizeObserverCallback | null = null
    const disconnect = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: ResizeObserverCallback) {
        observed = callback
      }
      observe() {}
      unobserve() {}
      disconnect = disconnect
    })
    const { root, mounted } = mountFor('slider')
    await user.click(within(root).getByRole('button', { name: 'AI guide' }))
    const guide = within(root).getByRole('textbox', { name: 'AI guide' }) as HTMLTextAreaElement
    let scrollHeight = 60
    Object.defineProperties(guide, {
      scrollHeight: { get: () => scrollHeight, configurable: true },
      offsetHeight: { get: () => 34, configurable: true },
      clientHeight: { get: () => 32, configurable: true },
    })
    const resize = (width: number) => observed!(
      [{ contentRect: { width } } as ResizeObserverEntry],
      {} as ResizeObserver,
    )
    resize(280)
    expect(guide.style.height).toBe('62px')
    scrollHeight = 90
    resize(280)
    expect(guide.style.height).toBe('62px')
    resize(200)
    expect(guide.style.height).toBe('92px')
    scrollHeight = 120
    typeInto(guide, 'A much longer guide that wraps onto more lines.')
    expect(guide.style.height).toBe('122px')
    mounted.dispose()
    expect(disconnect).toHaveBeenCalled()
  })
})

describe('Mod settings: read-only', () => {
  it.each(MOD_KIND_ORDER)('%s disables every control and focuses nothing', (kind) => {
    const { root, commit } = mountFor(kind, undefined, { interactive: false })
    const controls = Array.from(root.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>(
      'button, input, textarea',
    ))
    expect(controls.length).toBeGreaterThan(0)
    expect(controls.filter((control) => !control.disabled)).toEqual([])
    for (const editor of proses(root)) {
      expect(editor).toHaveAttribute('contenteditable', 'false')
      expect(editor).toHaveAttribute('aria-disabled', 'true')
      expect(editor.tabIndex).toBe(-1)
      for (const pill of editor.querySelectorAll<HTMLElement>('.mod-token')) expect(pill.draggable).toBe(false)
    }
    expect(root.querySelector('[contenteditable="true"]')).toBeNull()
    expect(root.contains(document.activeElement)).toBe(false)
    for (const editor of proses(root)) {
      editor.append(document.createTextNode(' more'))
      input(editor)
      editor.dispatchEvent(new Event('blur'))
    }
    for (const field of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
      field.value = 'x'
      field.dispatchEvent(new Event('input', { bubbles: true }))
      field.dispatchEvent(new Event('blur'))
    }
    for (const control of root.querySelectorAll<HTMLButtonElement>('button')) {
      control.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    flushModSettings(root)
    expect(commit).not.toHaveBeenCalled()
  })
})

describe('Mod settings: draft engine', () => {
  it('lays drafts over a detached copy without touching the base Mod', () => {
    const base = createSeedMod('mixer', { createId: (role, ordinal) => `mixer-${role}-${ordinal}` })
    const before = JSON.stringify(base)
    const draft = buildDraftMod(base, new Map([
      ['mixer-frame', 'Mix it as {value}.'],
      ['frame:mixer-item-0', '{value} plain words'],
      ['treatment', 'Treat shares as soft targets.'],
    ]))
    expect(JSON.stringify(base)).toBe(before)
    expect(readModContext(draft).sentences[0]!.text).toBe('Mix it as 50% plain words, 32% DEPTH and 18% BREVITY.')
    expect(draft.treatOverride).toBe('Treat shares as soft targets.')
  })

  it('applies a title before the frames that depend on it', () => {
    const base = createSeedMod('slider', { createId: (role, ordinal) => `s-${role}-${ordinal}` })
    base.state.items[0]!.frame = 'Warmth: {value}.'
    const draft = buildDraftMod(base, new Map([['label:s-item-0', 'tone']])) as Mod<'slider'>
    expect(draft.state.items[0]).toMatchObject({ label: 'tone', frame: '' })
    expect(readModContext(draft).sentences[0]!.text).toBe('tone: 62 out of 100.')
  })

  it('treats only layout changes as structural', () => {
    const slider = createSeedMod('slider', { createId: (role, ordinal) => `s-${role}-${ordinal}` })
    const moved = cloneDetached(slider)
    moved.state.items[0]!.v = 10
    moved.state.items[0]!.frame = 'changed'
    moved.state.items[0]!.label = 'RENAMED'
    expect(modSettingsStructuralKey(moved, true)).toBe(modSettingsStructuralKey(slider, true))
    const stepped = cloneDetached(slider)
    stepped.state.steps = 2
    expect(modSettingsStructuralKey(stepped, true)).not.toBe(modSettingsStructuralKey(slider, true))
    const reordered = cloneDetached(slider)
    reordered.state.items.reverse()
    expect(modSettingsStructuralKey(reordered, true)).not.toBe(modSettingsStructuralKey(slider, true))
    expect(modSettingsStructuralKey(slider, false)).not.toBe(modSettingsStructuralKey(slider, true))

    const pad = createSeedMod('pad', { createId: (role, ordinal) => `p-${role}-${ordinal}` })
    const padStepped = cloneDetached(pad)
    padStepped.state.axes.x.steps = 2
    expect(modSettingsStructuralKey(padStepped, true)).toBe(modSettingsStructuralKey(pad, true))
    const count = createSeedMod('count', { createId: (role, ordinal) => `c-${role}-${ordinal}` })
    const scaled = cloneDetached(count)
    scaled.state.steps = 6
    expect(modSettingsStructuralKey(scaled, true)).toBe(modSettingsStructuralKey(count, true))
    const remoded = cloneDetached(count)
    remoded.state.mode = 'ratio'
    expect(modSettingsStructuralKey(remoded, true)).not.toBe(modSettingsStructuralKey(count, true))
  })

  it('keeps rows mounted through a value-only update', () => {
    const { root, sync, current } = mountFor('dial')
    const rows = Array.from(root.querySelectorAll('.mod-script-row'))
    const editors = proses(root)
    const changed = cloneDetached(current())
    changed.state.items[1]!.v = 99
    changed.state.items[2]!.label = 'TEMPO'
    sync(changed)
    expect(Array.from(root.querySelectorAll('.mod-script-row'))).toEqual(rows)
    expect(proses(root)).toEqual(editors)
    expect(pills(prose(root, 'Humor prompt'))).toEqual(['99 out of 100'])
    expect(prose(root, 'Tempo prompt')).toHaveTextContent('TEMPO: 70 out of 100.')
  })

  it('stops board keys and pointer presses at its own controls', () => {
    const { root } = mountFor('slider')
    const boardKey = vi.fn()
    const boardPress = vi.fn()
    document.body.addEventListener('keydown', boardKey)
    document.body.addEventListener('pointerdown', boardPress)
    fireEvent.keyDown(title(root, 'Warmth title'), { key: 'Backspace' })
    fireEvent.keyDown(root.querySelector('.e-stepper')!, { key: 'Enter' })
    fireEvent.pointerDown(root.querySelector('.e-stepper')!)
    fireEvent.pointerDown(title(root, 'Warmth title'))
    fireEvent.keyDown(within(root).getByRole('button', { name: 'AI guide' }), { key: 'a' })
    expect(boardKey).not.toHaveBeenCalled()
    expect(boardPress).not.toHaveBeenCalled()
    document.body.removeEventListener('keydown', boardKey)
    document.body.removeEventListener('pointerdown', boardPress)
  })
})

describe('Mod settings: Filter stops keep a real band', () => {
  it('re-snaps a between band on fewer stops without collapsing it to a point', async () => {
    const user = userEvent.setup()
    const { root, commits } = mountFor('filter', (mod) => {
      Object.assign(mod.state.lanes[0]!, { mode: 'between', lo: 50, hi: 75 })
    })
    await user.click(button(root, 'Fewer stops'))
    const lane = last(commits).mod.state.lanes[0]!
    expect(last(commits).mod.state.steps).toBe(3)
    expect(lane.hi - lane.lo).toBeGreaterThanOrEqual(100 / 3 - 1e-9)
    expect(lane.hi).toBeLessThanOrEqual(100)
    expect(lane.lo).toBeGreaterThanOrEqual(0)
  })

  it('gives every settings key a tooltip: resets, guide, steppers and count modes', () => {
    const { root } = mountFor('count')
    expect(modTooltipLabel(root.querySelector<HTMLButtonElement>('.mod-guide-trigger')!)).toBe('Show guide')
    expect(modTooltipLabel(root.querySelector<HTMLButtonElement>('.mod-guide-reset')!)).toBe('Reset guide')
    expect(modTooltipLabel(button(root, 'Lower scale max'))).toBe('Lower scale max')
    expect(modTooltipLabel(root.querySelector<HTMLButtonElement>('[data-settings-key="mode:percent"]')!))
      .toBe('Share of max')
    for (const reset of root.querySelectorAll<HTMLButtonElement>('.mod-row-reset')) {
      expect(modTooltipLabel(reset)).toBe('Reset prompt')
    }
  })
})
