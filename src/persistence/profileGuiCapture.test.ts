import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureProfileGuiInertJson, ProfileGuiJsonCaptureError } from './profileGuiSaveScheduler'

const image = `data:image/png;base64,${'iVBORw0KGgo'.repeat(2_000)}`

function imageBoard() {
  return {
    cards: Array.from({ length: 4 }, (_, index) => ({
      id: `card-${index}`,
      position: { x: index, y: 0 },
      assets: [{ id: `asset-${index}`, dataUrl: image }],
    })),
  }
}

function everyObject(value: unknown): object[] {
  if (typeof value !== 'object' || value === null) return []
  return [value, ...Object.values(value).flatMap(everyObject)]
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Profile capture', () => {
  it('copies no image text and reads no image character by character', () => {
    const board = imageBoard()
    const stringify = vi.spyOn(JSON, 'stringify')
    const parse = vi.spyOn(JSON, 'parse')
    const readCharacter = vi.spyOn(String.prototype, 'charCodeAt')

    const captured = captureProfileGuiInertJson(board, '$board')
    const calls = [stringify.mock.calls.length, parse.mock.calls.length, readCharacter.mock.calls.length]
    vi.restoreAllMocks()

    expect(captured).toEqual(board)
    expect(calls.slice(0, 2)).toEqual([0, 0])
    expect(calls[2]).toBeLessThan(image.length)
  })

  it('keeps the state from the moment of the capture when the source changes later', () => {
    const board = imageBoard()
    const expected = structuredClone(board)
    const captured = captureProfileGuiInertJson(board, '$board')

    board.cards[0]!.position.x = 900
    board.cards[1]!.assets[0]!.dataUrl = 'data:image/png;base64,AAAA'
    board.cards[2]!.assets.push({ id: 'late', dataUrl: image })
    board.cards.pop()

    expect(captured).toEqual(expected)
  })

  it('shares no object with the source and lets nobody change the capture', () => {
    const board = { ...imageBoard(), own: JSON.parse('{"__proto__":{"list":[1]}}') as unknown }
    const captured = captureProfileGuiInertJson(board, '$board')
    const sources = new Set(everyObject(board))

    expect(everyObject(captured)).toHaveLength(sources.size)
    for (const object of everyObject(captured)) {
      expect(sources.has(object)).toBe(false)
      expect(Object.isFrozen(object)).toBe(true)
    }
    expect(everyObject(board).some((object) => Object.isFrozen(object))).toBe(false)
  })

  it('gives the same data as a JSON round trip', () => {
    const value = {
      z: 1, 10: 'ten', 2: 'two', a: null, yes: true, no: false, empty: {}, none: [],
      nested: [[1, [2.5, { deep: 'x' }]], 1e21, 1e-7],
      lone: '\ud800 \udc00', pair: '\u{1f600}',
      bare: Object.assign(Object.create(null) as object, { inside: 1 }),
      own: JSON.parse('{"__proto__":{"polluted":true},"after":1}') as unknown,
    }
    const captured = captureProfileGuiInertJson(value, '$value')

    expect(JSON.stringify(captured)).toBe(JSON.stringify(value))
    expect(captured).toStrictEqual(JSON.parse(JSON.stringify(value)))
    expect(Object.getPrototypeOf(captured.own)).toBe(Object.prototype)
    expect((captured.own as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it.each(Object.entries({
    'plain text': 'a',
    'a quotation mark': '"',
    'a backslash': '\\',
    'a line end': '\n',
    'a control character': '\u0001',
    'the last ASCII character': '\u007f',
    'the first character after ASCII': '\u0080',
    'an accent': '\u00e9',
    'a Chinese character': '\u754c',
    'an emoji': '\u{1f600}',
    'half an emoji': '\ud83d',
  }))('holds the size limit to the exact byte for %s', (_name, character) => {
    for (const length of [1, 1_000, 1_023, 1_024, 5_000]) {
      const filler = 'a'.repeat(length)
      for (const text of [character + filler, filler + character, character.repeat(length)]) {
        const value = { text }
        const bytes = Buffer.byteLength(JSON.stringify(value))

        expect(captureProfileGuiInertJson(value, '$value', bytes)).toEqual(value)
        expect(() => captureProfileGuiInertJson(value, '$value', bytes - 1))
          .toThrow(ProfileGuiJsonCaptureError)
      }
    }
  })
})
