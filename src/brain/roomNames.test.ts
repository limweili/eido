import { describe, expect, it } from 'vitest'
import type { AiProvider } from './aiProviderTypes'
import type { DebateParticipant } from './askMode'
import {
  currentNames, hasLeft, keepRoomNames, renameMentions, roomAddresses, roomMentions, roomReading, type RoomName,
} from './roomMentions'

type Seat = { id: string; card?: string; provider: AiProvider; model: string }
type CardWords = { title?: string; words: string }
type Asked = { stored: string; read: string; owner: string; wrote: string }
type Chat = { seats: Seat[]; cards: Record<string, CardWords>; names: readonly RoomName[]; asked: Asked[]; next: number }

const owner = (s: Seat) => s.card ?? s.id
const people = (chat: Chat): DebateParticipant[] => chat.seats.map(s => ({ id: s.id, noteId: s.card, provider: s.provider, model: s.model }))
const cards = (chat: Chat) => Object.entries(chat.cards).map(([id, c]) => ({ id, title: c.title }))
function view(chat: Chat) {
  const seats = people(chat)
  const addresses = roomAddresses(seats, cards(chat), 'codex', chat.names)
  return { seats, addresses, ...roomReading(seats, addresses, chat.names, id => chat.cards[id]?.title ? undefined : chat.cards[id]?.words) }
}

const wire = (card: string) => (c: Chat): Chat | undefined => c.seats.some(s => s.card === card) ? undefined
  : { ...c, next: c.next + 1, seats: [{ id: 'wire:' + c.next, card, provider: 'codex', model: 'default' }, ...c.seats] }
const add = (provider: AiProvider) => (c: Chat): Chat | undefined => c.seats.length > 3 ? undefined
  : { ...c, next: c.next + 1, seats: [...c.seats, { id: 'seat-' + c.next, provider, model: 'default' }] }
const title = (c: Chat, id: string, next: Record<string, string | undefined>): Chat =>
  ({ ...c, cards: { ...c.cards, [id]: { ...c.cards[id], title: next[c.cards[id].title ?? ''] } } })
const leave = (at: number) => (c: Chat): Chat | undefined => c.seats[at] && c.seats.length > 1
  ? { ...c, seats: c.seats.filter((_, i) => i !== at) } : undefined
const steps: Record<string, (c: Chat) => Chat | undefined> = {
  'wire A': wire('A'),
  'wire B': wire('B'),
  'add Codex': add('codex'),
  'add Claude': add('claude-code'),
  'first leaves': leave(0),
  'last leaves': c => leave(c.seats.length - 1)(c),
  'title A': c => title(c, 'A', { '': 'Critic', Critic: 'Writer', Writer: undefined }),
  'title B': c => title(c, 'B', { '': 'Critic', Critic: undefined }),
  'switch last': c => ({ ...c, seats: c.seats.map((s, i) => i < c.seats.length - 1 ? s
    : { ...s, provider: s.provider === 'codex' ? 'claude-code' : 'codex' }) }),
  'ask each': c => {
    if (c.seats.length < 2) return
    const { seats, addresses, aliases, known, from, to } = view(c)
    return {
      ...c, names: keepRoomNames(c.names, seats, addresses, cards(c)),
      asked: [...c.asked, ...aliases.map((alias, i) => ({
        stored: currentNames(renameMentions('@' + alias + ' hi', to, from), known),
        read: alias, owner: owner(c.seats[i]), wrote: addresses[i].name,
      }))],
    }
  },
}

function check(chat: Chat, before: Chat, step: string, path: string) {
  const now = view(chat)
  const fail = (what: string) => { throw new Error(what + '\n' + path + '\n' + JSON.stringify({ aliases: now.aliases, names: chat.names, seats: chat.seats }, null, 1)) }
  const unique = (list: readonly string[]) => new Set(list.map(n => n.toLowerCase())).size === list.length
  if (!unique(now.aliases) || !unique(now.addresses.map(a => a.name))) fail('two people share a name')
  if (before.names.length) {
    const was = view(before)
    before.seats.forEach((s, i) => {
      const at = chat.seats.findIndex(x => x.id === s.id)
      const used = before.names.filter(n => n.name === was.addresses[i].name).pop()
      if (at < 0 || used?.owner !== owner(s)) return
      const own = (step === 'switch last' && i === before.seats.length - 1) || step === 'title ' + s.card
      if (!own && !step.startsWith('title') && was.aliases[i] !== now.aliases[at]) fail('an unrelated step renamed ' + was.aliases[i] + ' to ' + now.aliases[at])
      if (!own && was.addresses[i].name !== now.addresses[at].name) fail('an unrelated step moved ' + was.addresses[i].name)
    })
  }
  for (const asked of chat.asked) {
    const { targets, unknown } = roomMentions(asked.stored, now.known)
    const shown = renameMentions(asked.stored, now.from, now.to).slice(1).split(' ')[0]
    const seat = chat.seats.findIndex(s => owner(s) === asked.owner)
    if (targets.size > 1) fail('one name reached two people')
    if (targets.size) {
      const got = chat.seats.findIndex(s => s.id === [...targets][0])
      if (now.aliases[got] !== shown) fail('shows ' + shown + ' but asks ' + now.aliases[got])
      if (owner(chat.seats[got]) !== asked.owner) {
        const heir = chat.names.filter(n => n.name === asked.wrote).pop()?.owner === owner(chat.seats[got])
        if (asked.read !== asked.wrote || !(heir || shown === asked.wrote)) fail(asked.read + ' now reaches somebody else')
      }
    } else {
      const passedOn = chat.names.filter(n => n.name === asked.wrote).pop()?.owner !== asked.owner && shown === asked.wrote
      if (seat >= 0 && !passedOn) fail(asked.read + ' is here but cannot be asked')
      if (![...unknown].every(name => hasLeft(name, chat.names))) fail('no reason to give for ' + asked.read)
      if (now.aliases.some(alias => alias.toLowerCase() === shown.toLowerCase())) fail('someone here reads the same as ' + shown + ', who left')
    }
  }
}

describe('names in a chat that keeps changing', () => {
  it.each([
    ['the same words on both Cards', { A: { words: 'Draft a plan' }, B: { words: 'Draft a plan' } }],
    ['Cards named like an AI', { A: { words: 'Codex' }, B: { words: 'Claude 2' } }],
    ['one empty Card', { A: { words: '' }, B: { words: 'Check the facts' } }],
  ])('means the same person after any five steps with %s', (_, words) => {
    let chats = 0
    const walk = (chat: Chat, path: string[], left: number) => {
      for (const [name, step] of Object.entries(steps)) {
        if (name === path[path.length - 1] && name !== 'add Codex' && !name.includes('leaves')) continue
        const next = step(chat)
        if (!next) continue
        chats++
        check(next, chat, name, [...path, name].join(' > '))
        if (left > 1) walk(next, [...path, name], left - 1)
      }
    }
    const start: Chat = { seats: [{ id: 'default', provider: 'codex', model: 'default' }], cards: words, names: [], asked: [], next: 1 }
    walk(start, [], 5)
    const group = steps['ask each'](steps['wire A'](steps['wire B'](start)!)!)!
    walk(group, ['wire B', 'wire A', 'ask each'], 4)
    expect(chats).toBeGreaterThan(10_000)
  })
})
