// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { $createTextNode, $getRoot, type LexicalEditor } from 'lexical'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownCardEditor } from './MarkdownCardEditor'
import './RichMarkdownEditor'
import { createMarkdownReader } from './markdownReader'

vi.mock('prismjs', () => ({ default: {} }))
vi.mock('./markdownReader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./markdownReader')>()
  return {
    createMarkdownReader: (plugins: Parameters<typeof createMarkdownReader>[0]) => {
      const reads = actual.createMarkdownReader(plugins)
      return (markdown: string) => readerIsWrong || reads(markdown)
    },
  }
})

type Field = HTMLElement & { __lexicalEditor: LexicalEditor }

let readerIsWrong = false
let positionIsInField = true
let clickedPoint: { x: number; y: number } | null = null
let saved: string
let page: ReturnType<typeof render>
const onBlur = vi.fn()
const insertText = vi.fn()
const image = '![alt](https://example.com/a.png)'

const noteEditor = (markdown: string) => (
  <MarkdownCardEditor
    markdown={markdown}
    placeholder="Write"
    ariaLabel="Note body"
    focusPoint={clickedPoint}
    onChange={(next) => {
      saved = next
      page.rerender(noteEditor(next))
    }}
    onBlur={onBlur}
  />
)

const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20) }) })
const plainField = () => page.container.querySelector<HTMLTextAreaElement>('textarea')
const formattedField = () => page.container.querySelector<Field>('.markdown-card-editor-content')
const isReady = () => page.container.querySelector('[data-editor-ready="true"]')

async function openNote(markdown: string) {
  saved = markdown
  page = render(noteEditor(markdown))
  await vi.waitFor(() => expect(isReady()).toBeTruthy(), { timeout: 10_000 })
}

async function changeByAgent(markdown: string) {
  saved = markdown
  page.rerender(noteEditor(markdown))
  await settle()
}

const textAroundCursor = () => {
  const { value, selectionStart } = plainField()!
  return `${value.slice(0, selectionStart)}|${value.slice(selectionStart)}`
}

function typeInPlainField(letters: string) {
  const field = plainField()!
  field.setRangeText(letters, field.selectionStart, field.selectionEnd, 'end')
  fireEvent.input(field)
}

const pressHistoryKey = (key: string) => fireEvent.keyDown(plainField()!, { key, ctrlKey: true })

async function typeInFormattedField(letters: string) {
  act(() => formattedField()!.__lexicalEditor.update(() => {
    $getRoot().getFirstDescendant()!.insertBefore($createTextNode(letters))
  }, { discrete: true }))
  await settle()
}

function putCursorAfter(words: string) {
  const field = formattedField()!
  act(() => {
    field.focus()
    field.__lexicalEditor.update(() => {
      const node = $getRoot().getAllTextNodes().find((candidate) => candidate.getTextContent().includes(words))!
      const end = node.getTextContent().indexOf(words) + words.length
      node.select(end, end)
    }, { discrete: true })
  })
}

async function paste(target: Element, text: string) {
  fireEvent.paste(target, { clipboardData: { getData: (type: string) => (type === 'text/plain' ? text : ''), types: ['text/plain'], files: [], items: [] } })
  await settle()
}

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  readerIsWrong = false
  clickedPoint = null
  positionIsInField = true
  onBlur.mockClear()
  insertText.mockReset()
  Object.defineProperty(document, 'execCommand', { configurable: true, value: insertText })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('a Note with text that the formatted editor cannot read', () => {
  it.each([
    ['an image', image],
    ['an image in a sentence', `See ${image} here`],
    ['an image in a link', `[${image}](https://example.com)`],
    ['an image in a list', `* ${image}`],
    ['an image in a quote', `> ${image}`],
    ['an image in a table', `| A |\n| - |\n| ${image} |`],
    ['an image by reference', '![a][b]\n\n[b]: https://example.com/a.png'],
    ['a link by reference', '[a][b]\n\n[b]: https://example.com'],
    ['a link by reference in a table', '| A |\n| - |\n| [a][b] |\n\n[b]: https://example.com'],
    ['a footnote', 'a[^1]\n\n[^1]: note'],
  ])('shows and saves all of it as plain text when it has %s', async (_name, part) => {
    const reportFailure = vi.spyOn(console, 'error')
    const text = `One\n\n${part}\n\nEnd`
    await openNote(text)

    expect(reportFailure).not.toHaveBeenCalled()
    expect(plainField()!.value).toBe(text)
    expect(document.activeElement).toBe(plainField())
    expect(page.container.querySelector('img')).toBeNull()
    typeInPlainField(' and more')
    expect(saved).toBe(`${text} and more`)
    fireEvent.blur(plainField()!)
    expect(onBlur).toHaveBeenLastCalledWith(`${text} and more`)
  })

  it('stays as it is when it is only opened', async () => {
    const text = `One\r\n\r\n${image}`
    await openNote(text)
    fireEvent.blur(plainField()!)

    expect(onBlur).toHaveBeenCalledWith(text)
    expect(saved).toBe(text)
  })

  it('puts the cursor where the user clicked', async () => {
    clickedPoint = { x: 24, y: 24 }
    const caretPositionFromPoint = vi.fn(() => {
      const field = document.querySelector('textarea')!
      return field.parentElement!.style.pointerEvents === 'auto' ? { offsetNode: field, offset: 3 } : null
    })
    Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: caretPositionFromPoint })
    await openNote(`One two\n\n${image}`)

    expect(caretPositionFromPoint).toHaveBeenCalledWith(24, 24)
    expect(textAroundCursor()).toBe(`One| two\n\n${image}`)
    expect(plainField()!.parentElement!.style.pointerEvents).toBe('')
  })

  function clickOnShownWord(words: string, offset: number, nth = 0) {
    clickedPoint = { x: 24, y: 24 }
    const caretPositionFromPoint = () => {
      const shownNote = document.querySelector<HTMLElement>('.markdown-card-editor-placeholder')!
      const texts = document.createTreeWalker(shownNote, NodeFilter.SHOW_TEXT)
      const found: Text[] = []
      while (texts.nextNode()) {
        const text = texts.currentNode as Text
        if (text.data.includes(words)) found.push(text)
      }
      if (shownNote.style.pointerEvents === 'auto') {
        return found[nth]
          ? { offsetNode: found[nth], offset: found[nth].data.indexOf(words) + offset }
          : { offsetNode: shownNote, offset: 0 }
      }
      const field = document.querySelector('textarea')!
      return { offsetNode: positionIsInField ? field : document.body, offset: 1 }
    }
    Object.defineProperty(document, 'caretPositionFromPoint', { configurable: true, value: caretPositionFromPoint })
  }

  it.each([
    ['in a word', 'three', 2, `One\n\ntwo th|ree\n\n**four**: ${image}`],
    ['in bold words', 'four', 4, `One\n\ntwo three\n\n**four|**: ${image}`],
    ['at its end', 'two', 3, `One\n\ntwo| three\n\n**four**: ${image}`],
    ['at the start of a line', 'two', 0, `One\n\n|two three\n\n**four**: ${image}`],
  ])('puts the cursor into the word that the user clicked: %s', async (_name, words, offset, expected) => {
    clickOnShownWord(words, offset)
    await openNote(expected.replace('|', ''))

    expect(textAroundCursor()).toBe(expected)
    expect(page.container.querySelector<HTMLElement>('.markdown-card-editor-placeholder')!.style.pointerEvents).toBe('')
  })

  it('puts the cursor into the clicked one of the same words', async () => {
    clickOnShownWord('same', 1, 1)
    await openNote(`same\n\nsame\n\nsame ${image}`)

    expect(textAroundCursor()).toBe(`same\n\ns|ame\n\nsame ${image}`)
  })

  it.each([
    ['a word that is also in an address', 'guide', `[a](https://example.com/guide) guide ${image}`],
    ['a space between bold words', ' ', `**One** **two** ${image}`],
    ['no words', 'nowhere', `One ${image}`],
  ])('puts the cursor at the clicked place of the plain text after a click on %s', async (_name, words, markdown) => {
    clickOnShownWord(words, 0)
    await openNote(markdown)

    expect(textAroundCursor()).toBe(`${markdown.slice(0, 1)}|${markdown.slice(1)}`)
  })

  it('puts the cursor at the end when the click has no place in the text', async () => {
    positionIsInField = false
    clickOnShownWord('nowhere', 0)
    await openNote(`One ${image}`)

    expect(textAroundCursor()).toBe(`One ${image}|`)
  })

  it('has nothing to undo without a paste', async () => {
    await openNote(`One two\n\n${image}`)

    expect(pressHistoryKey('z')).toBe(true)
    expect(plainField()!.value).toBe(`One two\n\n${image}`)
    expect(saved).toBe(`One two\n\n${image}`)
  })

  it('leaves the text of an agent in the Note when the user leaves it', async () => {
    await openNote(image)
    await changeByAgent(`Agent\n\n${image}`)
    fireEvent.blur(plainField()!)

    expect(onBlur).toHaveBeenCalledWith(`Agent\n\n${image}`)
  })

  it('keeps the cursor when an agent edits it', async () => {
    await openNote(`One two\n\n${image}`)
    plainField()!.setSelectionRange(3, 3)
    await changeByAgent(`Agent\n\nOne two\n\n${image}`)

    expect(textAroundCursor()).toBe(`Agent\n\nOne| two\n\n${image}`)
    typeInPlainField('!')
    expect(saved).toBe(`Agent\n\nOne! two\n\n${image}`)
  })
})

describe('an open formatted Note', () => {
  it.each([
    ['a table', '| A | B |\n| - | - |\n| **1** | [a](https://example.com) |'],
    ['a list with tasks', '* [ ] a\n* [x] b\n  * c'],
    ['a quote and code', '> said\n\n```js\nlet a = 1\n```\n\n`b`'],
    ['HTML', '<div>\nhi\n</div>\n\na <u>b</u> <br> {c} <!-- d -->'],
    ['broken Markdown', '**a [b]( ![c]( | d |'],
  ])('stays formatted when it has %s', async (_name, text) => {
    await openNote(`One\n\n${text}`)

    expect(plainField()).toBeNull()
    await typeInFormattedField('My ')
    expect(saved).toMatch(/^My One/)
  })

  it.each([
    ['a web address', 'See https://example.com/a_b_c now'],
    ['a mail address', 'Write to a@example.com now'],
  ])('is not changed by opening it when it has %s', async (_name, text) => {
    await openNote(text)
    fireEvent.blur(formattedField()!)
    await settle()

    expect(saved).toBe(text)
    expect(onBlur).toHaveBeenCalledWith(text)
  })

  it('saves a letter beside bold as a letter', async () => {
    await openNote('\uAC00(b)\uB294')
    fireEvent.keyDown(formattedField()!, { key: 'b', ctrlKey: true })
    act(() => formattedField()!.__lexicalEditor.update(() => {
      const [text] = $getRoot().getAllTextNodes()
      text.splitText(4)[0].toggleFormat('bold')
    }, { discrete: true }))
    await settle()

    expect(saved).toBe('**\uAC00(b)**\uB294')
  })

  it('saves a letter code that the user typed as it is', async () => {
    await openNote('One')
    await typeInFormattedField('&#x62; ')

    expect(saved).toBe('\\&#x62; One')
  })

  it('becomes plain text when an agent writes only signs that the editor cannot read', async () => {
    await openNote('One two')
    putCursorAfter('One')
    await changeByAgent('One two\n\n![](#)')

    expect(textAroundCursor()).toBe('One| two\n\n![](#)')
  })

  it('does nothing more when it closes directly after an agent edit', async () => {
    await openNote('One two')
    const failures: unknown[] = []
    const { queueMicrotask } = globalThis
    vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((work) => queueMicrotask(() => {
      try {
        work()
      } catch (failure) {
        failures.push(failure)
      }
    }))
    act(() => page.rerender(noteEditor(`One two\n\n${image}`)))
    page.unmount()
    await settle()

    expect(failures).toEqual([])
  })

  it('saves a change that only adds format', async () => {
    await openNote('One two')
    fireEvent.keyDown(formattedField()!, { key: 'b', ctrlKey: true })
    act(() => formattedField()!.__lexicalEditor.update(() => {
      $getRoot().getAllTextNodes()[0].toggleFormat('bold')
    }, { discrete: true }))
    await settle()

    expect(saved).toBe('**One two**')
  })

  it.each([
    ['above the cursor', 'One two\n\nThree', `${image}\n\nOne two\n\nThree`, `${image}\n\nOne| two\n\nThree`],
    ['below the cursor', 'One two\n\nThree', `One two\n\nThree\n\n${image}`, `One| two\n\nThree\n\n${image}`],
    ['with Windows line ends above', 'One two\n\nThree', `a\r\n\r\n${image}\r\n\r\nOne two\r\n\r\nThree`, `a\n\n${image}\n\nOne| two\n\nThree`],
    ['beside bold text', '**One** two', `${image}\n\n**One** two`, `${image}\n\n**One|** two`],
  ])('becomes plain text at the same place when an agent adds an image %s', async (_name, before, next, expected) => {
    await openNote(before)
    putCursorAfter('One')
    await changeByAgent(next)

    expect(textAroundCursor()).toBe(expected)
    expect(document.activeElement).toBe(plainField())
    expect(isReady()).toBeTruthy()
    expect(onBlur).not.toHaveBeenCalled()
    expect(saved).toBe(next)
  })

  it('keeps the rest of the Note when the user pastes text with an image', async () => {
    await openNote('One two\n\n**Three**')
    putCursorAfter('One')
    await paste(formattedField()!, `\n\n${image}\n\n`)

    expect(saved).toBe(`One\n\n${image}\n\n two\n\n**Three**`)
    expect(textAroundCursor()).toBe(`One\n\n${image}\n\n| two\n\n**Three**`)
    expect(onBlur).not.toHaveBeenCalled()
  })

  it('puts the cursor behind pasted text with Windows line ends', async () => {
    await openNote('One two')
    putCursorAfter('One')
    await paste(formattedField()!, `a\r\nb\r\n${image}`)

    expect(saved).toBe(`Onea\nb\n${image} two`)
    expect(textAroundCursor()).toBe(`Onea\nb\n${image}| two`)
    pressHistoryKey('z')
    expect(textAroundCursor()).toBe('One| two')
    pressHistoryKey('y')
    expect(textAroundCursor()).toBe(`Onea\nb\n${image}| two`)
  })

  it('takes such a paste over selected words back and in again as one step', async () => {
    const before = 'One two\n\n**Three**'
    const after = `${image} two\n\n**Three**`
    await openNote(before)
    putCursorAfter('One')
    act(() => formattedField()!.__lexicalEditor.update(() => {
      $getRoot().getAllTextNodes()[0].select(0, 3)
    }, { discrete: true }))
    await paste(formattedField()!, image)
    expect(saved).toBe(after)
    typeInPlainField('!')
    pressHistoryKey('z')
    expect(saved).toBe(`${image}! two\n\n**Three**`)

    const field = plainField()!
    field.setRangeText('', field.selectionStart - 1, field.selectionStart, 'end')
    fireEvent.input(field)
    pressHistoryKey('y')
    expect(saved).toBe(after)
    expect(pressHistoryKey('z')).toBe(false)
    expect(textAroundCursor()).toBe('One| two\n\n**Three**')
    expect(saved).toBe(before)
    expect(pressHistoryKey('z')).toBe(true)
    pressHistoryKey('y')
    expect(field.value).toBe(after)
    expect(saved).toBe(after)
    expect(textAroundCursor()).toBe(`${image}| two\n\n**Three**`)
    fireEvent.blur(field)
    expect(onBlur).toHaveBeenLastCalledWith(after)
  })

  it.each([
    ['the user typed', async () => { typeInPlainField('!') }],
    ['an agent changed the Note', () => changeByAgent('One two three')],
  ])('does not put a paste back in after %s', async (_name, change) => {
    await openNote('One two')
    putCursorAfter('One')
    await paste(formattedField()!, image)
    pressHistoryKey('z')
    await change()
    const changed = plainField()!.value

    expect(pressHistoryKey('y')).toBe(true)
    expect(plainField()!.value).toBe(changed)
  })

  it('is formatted again when the user opens it after the image is gone', async () => {
    await openNote(image)
    expect(plainField()).not.toBeNull()
    page.unmount()
    await openNote('No image')

    expect(plainField()).toBeNull()
  })

  it('pastes an image into a table as plain letters', async () => {
    await openNote('| A |\n| - |\n| b |')
    const cell = page.container.querySelector<HTMLElement>('table [contenteditable="true"]')!
    act(() => cell.focus())
    await paste(cell, image)

    expect(insertText).toHaveBeenCalledWith('insertText', false, image)
    expect(plainField()).toBeNull()
  })

  it.each([
    ['~~~\na\nb\n~~~\n\nEnd', '```\na\nb\n```\n\nEnd'],
    ['````\n```\na\n````\n\nb\nc', '````\n```\na\n````\n\nb c'],
    ['1) one\n2) two', '1. one\n2. two'],
    ['Costs\nA | B\n--- | ---\n1 | 2\n\na | b\nc | d', 'Costs\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\na | b c | d'],
    ['```\nA | B\n--- | ---\n```\n\na | b', '```\nA | B\n--- | ---\n```\n\na | b'],
    ['a | b | c\n--- | ---', 'a | b | c --- | ---'],
    ['Title\n---\nText', 'Title\n\n***\n\nText'],
    ['---\nname: a\nkind: b\n---', '***\n\nname: a kind: b\n\n***'],
    ['```\na\n---\n```\n\nEnd', '```\na\n---\n```\n\nEnd'],
  ])('keeps the lines of %j apart', async (part, expected) => {
    await openNote(`One\n\n${part}`)
    await typeInFormattedField('My ')

    expect(saved).toBe(`My One\n\n${expected}`)
  })
})

describe('a Note that the editor reads but gives back in another way', () => {
  const mixedList = '- - red\n  \n  - blue\n  1. green\n  2. brown'

  it.each([
    ['words', mixedList],
    ['numbers', '- - 1\n  \n  - 2\n  1. 3\n  2. 4'],
    ['bold and stars', '**Bold** and **\u201C\uD55C\uAD6D\uC5B4\u201D**\uB294'],
    ['items and tasks', '- [ ] todo\n- plain'],
    ['struck and plain letters', '~one~ two'],
    ['italics and stars', '*"One"*two'],
    ['lines of stars', '***\n**\n*'],
    ['emoji', '- - \u{1F534}\n  \n  - \u{1F535}\n  1. \u{1F7E2}\n  2. \u{1F7E4}'],
  ])('opens as plain text when it would mix up %s', async (_name, list) => {
    await openNote(`One\n\n${list}`)

    expect(plainField()!.value).toBe(`One\n\n${list}`)
    typeInPlainField('!')
    expect(saved).toBe(`One\n\n${list}!`)
  })

  it.each([
    ['the editor would mix it up', mixedList],
    ['the editor cannot read it', image],
  ])('takes a letter typed at once when an agent writes text and %s', async (_name, words) => {
    await openNote('One two')
    putCursorAfter('One')
    let isTyped = false
    formattedField()!.__lexicalEditor.registerUpdateListener(({ editorState }) => {
      const isLeaving = editorState.read(() => $getRoot().getTextContent().includes('\u{FDD0}'))
      if (!isLeaving || isTyped) return
      isTyped = true
      queueMicrotask(() => typeInPlainField('!'))
    })
    await changeByAgent(`One two\n\n${words}`)

    expect(isTyped).toBe(true)
    expect(saved).toBe(`One! two\n\n${words}`)
  })

  it('becomes plain text at the same place when an agent writes it', async () => {
    await openNote('One two')
    putCursorAfter('One')
    await changeByAgent(`One two\n\n${mixedList}`)

    expect(textAroundCursor()).toBe(`One| two\n\n${mixedList}`)
    expect(saved).toBe(`One two\n\n${mixedList}`)
  })

  it.each([
    ['a code block with ~', '~~~python\nx = 1\n~~~'],
    ['format in another order', '~~**x**~~ and **[b](https://example.com)** and ***c***'],
    ['a sum', '2 * 3 * 4 = 24'],
    ['a web address', 'https://example.com/a_b_c and **https://example.com/a_b_c**'],
    ['numbers with a bracket', '1) red\n2) blue\n\n> 1) green'],
    ['a small table', '| A | B |\n| - | - |\n| 1 | 2 |'],
    ['an emoji', 'Good \u{1F600}'],
  ])('stays formatted when only the marks differ, as in %s', async (_name, text) => {
    await openNote(text)
    await settle()

    expect(plainField()).toBeNull()
  })
})

describe('an editor that fails', () => {
  beforeEach(() => {
    readerIsWrong = true
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  it.each([
    ['stops', `One\n\n| A |\n| - |\n| ${image} |`],
    ['reports a fault', `One\n\n${image}`],
  ])('leaves the text of the Note open when it %s', async (_name, text) => {
    await openNote(text)

    expect(plainField()!.value).toBe(text)
    typeInPlainField('!')
    expect(saved).toBe(`${text}!`)
  })

  it('keeps the typed letters when it stops later', async () => {
    await openNote('One')
    await typeInFormattedField('My ')
    await changeByAgent(`${saved}\n\n| A |\n| - |\n| ${image} |`)

    expect(plainField()!.value).toBe(`My One\n\n| A |\n| - |\n| ${image} |`)
  })
})
