import { CARD_IDENTITY_PRESETS, type CardIdentityPresetId } from '../src/graph/cardIdentityPresets'
import { PROFILE_AGENT_COMMAND_LIMITS as limits } from '../src/persistence/profileAgentCommandManifest'

export class MapInputError extends Error {}

export type SpatialNode = Readonly<{
  key: string
  kind: 'title' | 'group' | 'note'
  id?: string
  groupKey?: string
  identity?: CardIdentityPresetId
  text: string
  x: number
  y: number
  width: number
  height: number
}>

type MapConnection = Readonly<{
  from: string
  to: string
  strength: 'strong' | 'weak'
  polarity: 'helps' | 'pushesAgainst'
  reason?: string
}>

export type SpatialLayout = Readonly<{
  title?: string
  columns: number
  nodes: readonly SpatialNode[]
  connections: readonly MapConnection[]
}>

function object(value: unknown, path: string, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MapInputError(`${path} must be an object.`)
  }
  if (Object.keys(value).some(key => !fields.includes(key))) {
    throw new MapInputError(`${path} accepts only ${fields.join(', ')}.`)
  }
  return value as Record<string, unknown>
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw new MapInputError(`${path} must be an array.`)
  return value
}

function text(value: unknown, path: string, allowEmpty = false, maxBytes = limits.maxTextBytes): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) {
    throw new MapInputError(`${path} must be a ${allowEmpty ? '' : 'non-empty '}string.`)
  }
  if (new TextEncoder().encode(value).length > maxBytes) {
    throw new MapInputError(`${path} exceeds ${maxBytes} UTF-8 bytes.`)
  }
  return value
}

function identity(value: unknown, path: string): CardIdentityPresetId | undefined {
  if (value === undefined) return undefined
  const preset = CARD_IDENTITY_PRESETS.find(entry => entry.id === value)
  if (!preset) {
    throw new MapInputError(`${path}.identity must be one of ${CARD_IDENTITY_PRESETS.map(p => p.id).join(', ')}.`)
  }
  return preset.id
}

function autoChain(value: unknown, path: string): boolean | undefined {
  if (value === undefined || typeof value === 'boolean') return value
  throw new MapInputError(`${path}.autoChain must be a boolean.`)
}

function noteHeight(content: string): number {
  let lines = 0
  for (const line of content.split(/\r\n?|\n/)) {
    let width = 0
    for (const char of line) width += char === '\t' ? 4 : char.codePointAt(0)! > 0xff ? 2 : 1
    lines += Math.max(1, Math.ceil(width / 28))
  }
  return Math.max(150, 60 + lines * 24)
}

export function assertZeroOverlap(nodes: readonly SpatialNode[]): void {
  const active: SpatialNode[] = []
  for (const node of [...nodes].sort((a, b) => a.y - b.y)) {
    for (let i = active.length - 1; i >= 0; i--) {
      const other = active[i]!
      if (other.y + other.height <= node.y) {
        active.splice(i, 1)
        continue
      }
      if (other.x + other.width <= node.x || node.x + node.width <= other.x) continue
      if ((other.kind === 'group' && node.kind === 'note' && node.groupKey === other.key)
        || (node.kind === 'group' && other.kind === 'note' && other.groupKey === node.key)) continue
      throw new MapInputError(`Layout overlap between ${other.key} and ${node.key} at (${node.x}, ${node.y}).`)
    }
    active.push(node)
  }
}

export function layoutSpatialMap(input: unknown, originX = 0): SpatialLayout {
  const map = object(input, 'Map', ['title', 'autoChain', 'columns', 'connections'])
  const title = map.title === undefined ? undefined : text(map.title, 'title', true).trim()
  const chain = autoChain(map.autoChain, 'Map')
  const columns = array(map.columns, 'columns')
  if (!columns.length) throw new MapInputError('Provide at least one column in columns.')
  const nodes: SpatialNode[] = []
  const ids = new Set<string>()
  const chains: string[][] = []
  columns.forEach((raw, index) => {
    const path = `columns[${index}]`
    const column = object(raw, path, ['title', 'identity', 'autoChain', 'groups', 'ungroupedCards'])
    const preset = identity(column.identity, path)
    const order: string[] = []
    if (autoChain(column.autoChain, path) ?? chain) chains.push(order)
    const x = originX + index * 780
    let y = 0
    nodes.push({
      key: `title:${index}`, kind: 'title', text: text(column.title, `${path}.title`),
      x: x + 20, y: -160, width: 340, height: 70,
    })

    function addNotes(cards: unknown[], base: string, groupKey?: string): void {
      cards.forEach((entry, i) => {
        const at = `${base}[${i}]`
        const card = object(entry, at, ['id', 'heading', 'body', 'identity'])
        const id = text(card.id, `${at}.id`)
        if (ids.has(id)) throw new MapInputError(`${at}.id is a duplicate. Use unique card IDs across the map.`)
        ids.add(id)
        order.push(id)
        const heading = text(card.heading, `${at}.heading`)
        const body = card.body === undefined ? '' : text(card.body, `${at}.body`, true)
        const content = text(body ? `${heading}\n\n${body}` : heading, `${at} heading and body`)
        const height = noteHeight(content)
        nodes.push({
          key: `note:${id}`, kind: 'note', id, groupKey, identity: identity(card.identity, at) ?? preset,
          text: content, x: x + 40, y, width: 300, height,
        })
        y += i + 1 < cards.length ? Math.max(260, height + 110) : height
      })
    }

    const groups = column.groups === undefined ? [] : array(column.groups, `${path}.groups`)
    groups.forEach((entry, i) => {
      const at = `${path}.groups[${i}]`
      const group = object(entry, at, ['title', 'identity', 'cards'])
      const key = `group:${index}:${i}`
      const top = y
      const position = nodes.length
      y += 70
      const members = array(group.cards, `${at}.cards`)
      addNotes(members, `${at}.cards`, key)
      if (!members.length) y += 150
      y += 40
      nodes.splice(position, 0, {
        key, kind: 'group', text: text(group.title, `${at}.title`), identity: identity(group.identity, at) ?? preset,
        x, y: top, width: 380, height: y - top,
      })
      y += 220
    })
    if (column.ungroupedCards !== undefined) {
      addNotes(array(column.ungroupedCards, `${path}.ungroupedCards`), `${path}.ungroupedCards`)
    }
  })

  const connections: MapConnection[] = []
  const pairs = new Set<string>()
  const explicit = map.connections === undefined ? [] : array(map.connections, 'connections')
  explicit.forEach((entry, i) => {
    const at = `connections[${i}]`
    const edge = object(entry, at, ['from', 'to', 'strength', 'polarity', 'reason'])
    const from = text(edge.from, `${at}.from`)
    const to = text(edge.to, `${at}.to`)
    if (!ids.has(from) || !ids.has(to)) throw new MapInputError(`${at} must reference declared card IDs.`)
    if (from === to) throw new MapInputError(`${at} cannot connect a card to itself.`)
    const pair = JSON.stringify([from, to])
    if (pairs.has(pair)) throw new MapInputError(`${at} duplicates an earlier connection.`)
    pairs.add(pair)
    const { strength = 'strong', polarity = 'helps' } = edge
    if (strength !== 'strong' && strength !== 'weak') {
      throw new MapInputError(`${at}.strength must be strong or weak.`)
    }
    if (polarity !== 'helps' && polarity !== 'pushesAgainst') {
      throw new MapInputError(`${at}.polarity must be helps or pushesAgainst.`)
    }
    const reason = edge.reason === undefined ? '' : text(edge.reason, `${at}.reason`, true, limits.maxReasonBytes).trim()
    connections.push({ from, to, strength, polarity, ...(reason ? { reason } : {}) })
  })
  for (const order of chains) {
    for (let i = 1; i < order.length; i++) {
      const from = order[i - 1]!
      const to = order[i]!
      if (!pairs.has(JSON.stringify([from, to]))) connections.push({ from, to, strength: 'strong', polarity: 'helps' })
    }
  }
  for (const node of nodes) {
    if ([node.x, node.y, node.width, node.height].some(n => !Number.isFinite(n) || Math.abs(n) > limits.maxAbsoluteCoordinate)) {
      throw new MapInputError('Map exceeds the Board coordinate limit. Split long notes or columns.')
    }
  }
  assertZeroOverlap(nodes)
  return { title, columns: columns.length, nodes, connections }
}
