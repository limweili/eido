import type { RoomMessage } from './askMode'

export type RoomReply = Readonly<{ id: string; range?: readonly [number, number] }>

export function canReply(message: RoomMessage) {
  return !message.streaming && !message.provisional && !message.error && !!message.text.trim()
}

export function firstMatch(source: ArrayLike<string>, wanted: ArrayLike<string>): number {
  const restart = [0]
  for (let i = 1, matched = 0; i < wanted.length; i++) {
    while (matched && wanted[i] !== wanted[matched]) matched = restart[matched - 1]
    if (wanted[i] === wanted[matched]) matched++
    restart.push(matched)
  }
  for (let i = 0, matched = 0; i < source.length; i++) {
    while (matched && source[i] !== wanted[matched]) matched = restart[matched - 1]
    if (source[i] === wanted[matched]) matched++
    if (matched === wanted.length) return i - matched + 1
  }
  return -1
}

const unshown = /(?<=\n)(?:[ \t:|-]+(?=\n|$)|[ \t]*(?:```.*|(?:(?:#{1,6}|>|[-*+]|\d+\.)[ \t]+)+(?:\[[ xX]\][ \t]+)?))|\]\((?!\))[^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)|(?<!=)==(?!=)|[\\*_~`[\]]/g

function shownCharacters(text: string) {
  const characters: string[] = []
  const starts: number[] = []
  const shown = text.replace(unshown, mark => '\0'.repeat(mark.length))
  for (const { 0: found, index } of shown.matchAll(/[^\0]/gu)) {
    const character = /[\s|]/.test(found) ? ' ' : found
    if (character === ' ' && (!characters.length || characters[characters.length - 1] === ' ')) continue
    characters.push(character)
    starts.push(index)
  }
  return { characters, starts }
}

function shownRange(text: string, selected: string): readonly [number, number] | undefined {
  if (selected.includes('](')) return
  const wanted = shownCharacters(selected).characters
  if (!wanted.length) return
  const source = shownCharacters(text)
  const first = firstMatch(source.characters, wanted)
  if (first < 0) return
  const last = first + wanted.length - 1
  const before = selected.slice(0, selected.indexOf(wanted[0]))
  const ending = wanted[wanted.length - 1]
  const after = selected.slice(selected.lastIndexOf(ending) + ending.length)
  const start = source.starts[first]
  const end = source.starts[last] + ending.length
  if (!text.endsWith(before, start) || !text.startsWith(after, end)) return
  const range = [start - before.length, end + after.length] as const
  const quoted = text.slice(...range)
  let at = 0
  for (const character of selected.replace(/\s/g, '')) {
    at = quoted.indexOf(character, at) + 1
    if (!at) return
  }
  return range
}

export function replySelection(message: RoomMessage, selected: string): RoomReply | undefined {
  const value = selected.trim()
  if (!value || !canReply(message)) return
  const start = firstMatch(message.text, value)
  if (start >= 0) return { id: message.id, range: [start, start + value.length] }
  const words = value.match(/[\p{L}\p{N}]+/gu)
  if (!words) return
  const source = [...message.text.matchAll(/[\p{L}\p{N}]+/gu)]
  const first = firstMatch(source.map(m => m[0]), words)
  if (first < 0) {
    const range = shownRange(message.text, value)
    return range && { id: message.id, range }
  }
  const last = source[first + words.length - 1]
  return { id: message.id, range: [source[first].index!, last.index! + last[0].length] }
}

export function plainWords(text: string) {
  return text
    .replace(/!?\[([^\]\n]+)(?:\]\([^)\n]*(\))?)?/g, (match, label: string, closed?: string) => closed ? label : match)
    .replace(/\*\*|__|~~|`|^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+|(^\s+)/gm, '$1')
}

function excerptRange(parent: RoomMessage, link?: RoomReply) {
  const range = link?.range
  if (!Array.isArray(range) || range.length !== 2) return
  const [start, end] = range
  if (Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= parent.text.length) return range
}

export function replyExcerpt(parent: RoomMessage, link?: RoomReply) {
  const range = excerptRange(parent, link)
  if (range) return parent.text.slice(range[0], range[1])
  const text = plainWords(parent.text).trim().replace(/\s+/g, ' ')
  return text.length > 120 ? text.slice(0, 119) + '…' : text
}

export function sentExcerpt(parent: RoomMessage, link: RoomReply) {
  return replyExcerpt(parent, link).split(/(\s)/)
    .map(word => word.length > 120 ? word.slice(0, 70) + '…' + word.slice(-40) : word).join('')
}

export function shownExcerpt(parent: RoomMessage, link: RoomReply) {
  const excerpt = replyExcerpt(parent, link)
  const range = excerptRange(parent, link)
  const cutLink = range && /^[^[\]\n]*\]\(/.test(parent.text.slice(range[1]))
  return plainWords(excerpt
    .replace(/^([^[\]\n]*)\]\((?!\))[^()\n]*(?:\([^()\n]*\)[^()\n]*)*\)/, '$1')
    .replace(cutLink ? /\[(?=[^[\]\n]*$)/ : '', ''))
}

export function roomThreads(messages: readonly RoomMessage[]) {
  const byId = new Map<string, RoomMessage>()
  const roots = new Map<string, string>()
  const threads = new Map<string, RoomMessage[]>()
  for (const message of messages) {
    const parent = message.replyTo && byId.get(message.replyTo.id)
    const root = parent && roots.get(parent.id)
    if (root) roots.set(message.id, root)
    if (!canReply(message)) continue
    byId.set(message.id, message)
    if (!root) roots.set(message.id, message.id)
    else {
      const thread = threads.get(root) ?? [byId.get(root)!]
      thread.push(message)
      threads.set(root, thread)
    }
  }
  return { byId, roots, threads }
}

export function replyText(text: string, parent: RoomMessage, link: RoomReply) {
  const quote = replyExcerpt(parent, link).replace(/\n/g, '\n> ')
  return 'Replying to this excerpt (context only)\n> ' + quote + '\n\n' + text
}

export function withReplyContext<T extends RoomMessage>(messages: readonly T[], history: readonly RoomMessage[] = messages): readonly T[] {
  if (!messages.some(m => m.role === 'user' && m.replyTo)) return messages
  const { byId, roots } = roomThreads(history)
  return messages.map(m => {
    if (m.role !== 'user' || !m.replyTo || roots.get(m.id) === m.id) return m
    const parent = byId.get(m.replyTo.id)
    if (!parent) return m
    return { ...m, text: replyText(m.text, parent, m.replyTo) }
  })
}

export type Waiting = Readonly<{
  on: readonly string[]
  over: boolean
}>

export function readingOrder(messages: readonly RoomMessage[], targetsOf: (message: RoomMessage) => ReadonlySet<string>) {
  const at = new Map(messages.map((m, i) => [m.id, i]))
  const answers = messages.flatMap((m, i) => {
    const from = m.role === 'user' || !m.replyTo ? undefined : at.get(m.replyTo.id)
    return from === undefined ? [] : [{ i, from, id: m.participantId ?? 'default', noteId: m.role === 'speaker' ? m.noteId : undefined, streaming: m.streaming }]
  })
  const held = new Map<string, Waiting>()
  const place = new Map<string, number>()
  messages.forEach((m, i) => {
    if (m.role !== 'user' || !answers.some(a => a.from < i && a.i > i)) return
    const targets = targetsOf(m)
    const before = answers.filter(a => a.from < i && a.i > i && (targets.has(a.id) || (a.noteId && targets.has(a.noteId))))
    const busy = new Set(before.map(a => a.id))
    if (!busy.size || answers.some(a => a.from === i && !busy.has(a.id))) return
    const last = Math.max(...before.map(a => a.i))
    const taken = answers.find(a => busy.has(a.id) && a.from >= i && a.from < last)
    place.set(m.id, taken ? taken.i - 0.5 : last + 0.5)
    if (!taken) held.set(m.id, {
      on: before.some(a => a.streaming) ? [...busy] : [],
      over: messages.slice(last + 1).some(later => later.role === 'user'),
    })
  })
  const rank = (m: RoomMessage) => place.get(m.id) ?? at.get(m.id)!
  return { messages: place.size ? [...messages].sort((a, b) => rank(a) - rank(b)) : messages, held }
}
