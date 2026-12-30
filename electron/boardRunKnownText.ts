import type { ProfileAgentCommandBatchReceipt } from '../src/persistence/profileAgentCommandInstallation'
import type { ProfileAgentCommand } from '../src/persistence/profileAgentCommandPlan'
import { canonicalProfileJson } from '../src/persistence/profileRevisionKernel'
import { PROFILE_QUERY_LIMITS, type NormalizedProfileQuery, type ProfileJsonValue, type ProfileQueryItem } from '../src/persistence/profileServiceContract'
import { sha256Hex } from './sqliteProfileRowValues'

const TEXT_FIELDS = {
  block: ['text'],
  card: ['compressionPrompt', 'title'],
  connection: ['reason'],
  'mod-instance': ['mod'],
} as const

const WRITES_TEXT: readonly ProfileAgentCommand['name'][] = [
  'card.create', 'card.update-content', 'connection.update-meaning', 'mod-instance.configure', 'mod-instance.create',
]

type TextKind = keyof typeof TEXT_FIELDS
type TextField = (typeof TEXT_FIELDS)[TextKind][number]
type TextItem = Pick<ProfileQueryItem, 'recordId' | 'kind' | 'payload'>

export type ReplacedText = Readonly<{
  kind: TextKind
  ownerId: string
  field: TextField
  blockId?: string
}>

export type KnownText = Readonly<{
  read(items: readonly TextItem[], revision: number, projection?: readonly string[]): void
  wrote(commands: readonly ProfileAgentCommand[], receipt: ProfileAgentCommandBatchReceipt): void
  isCurrent(item: TextItem, field: TextField): boolean
  forget(): void
}>

export function createKnownText(): KnownText {
  const known = new Map<string, Readonly<{ revision: number; digest: string }>>()
  const keyOf = (recordId: string, field: TextField) => JSON.stringify([recordId, field])

  function remember(recordId: string, field: TextField, value: unknown, revision: number): void {
    const key = keyOf(recordId, field)
    if ((known.get(key)?.revision ?? -1) > revision) return
    known.set(key, { revision, digest: digestOf(value) })
  }

  return Object.freeze({
    read(items, revision, projection) {
      for (const { kind, recordId, payload } of items) {
        if (!isTextKind(kind)) continue
        for (const field of TEXT_FIELDS[kind]) {
          if (!projection || projection.includes(field)) remember(recordId, field, textOf(payload, field), revision)
        }
      }
    },
    wrote(commands, receipt) {
      const writing = commands.filter(({ name }) => WRITES_TEXT.includes(name))
      if (!writing.length) return
      const results = new Map(receipt.commandResults.map(result => [result.commandId, result]))
      for (const command of writing) {
        const result = results.get(command.id)
        if (!result) continue
        const { payload } = command
        if ('blockId' in result && (command.name === 'card.create' || command.name === 'card.update-content')) {
          const written = 'text' in payload ? payload.text : 'body' in payload ? payload.body : 'topic' in payload ? payload.topic : undefined
          const text = command.name === 'card.create' ? written ?? '' : written
          if (text !== undefined) remember(result.blockId, 'text', text, receipt.revision)
          if ('groupTitle' in payload) remember(result.cardId, 'title', payload.groupTitle, receipt.revision)
          if ('compressionPrompt' in payload) remember(result.cardId, 'compressionPrompt', payload.compressionPrompt, receipt.revision)
        }
        if ('instanceId' in result && (command.name === 'mod-instance.create' || command.name === 'mod-instance.configure')) {
          remember(result.instanceId, 'mod', command.payload.mod, receipt.revision)
        }
        if (command.name === 'connection.update-meaning' && command.payload.reason !== undefined) {
          remember(command.payload.connectionId, 'reason', command.payload.reason?.trim() || undefined, receipt.revision)
        }
      }
    },
    isCurrent: ({ recordId, payload }, field) => known.get(keyOf(recordId, field))?.digest === digestOf(textOf(payload, field)),
    forget: () => known.clear(),
  })
}

export function replacedText(commands: readonly ProfileAgentCommand[]): readonly ReplacedText[] {
  return commands.flatMap((command): readonly ReplacedText[] => {
    if (command.name === 'card.update-content') {
      const { payload } = command
      const { cardId: ownerId } = payload
      return [
        ...('blockId' in payload ? [{ kind: 'block', ownerId, field: 'text', blockId: payload.blockId } as const] : []),
        ...('body' in payload || 'topic' in payload ? [{ kind: 'block', ownerId, field: 'text' } as const] : []),
        ...('groupTitle' in payload ? [{ kind: 'card', ownerId, field: 'title' } as const] : []),
        ...('compressionPrompt' in payload ? [{ kind: 'card', ownerId, field: 'compressionPrompt' } as const] : []),
      ]
    }
    if (command.name === 'mod-instance.configure') return [{ kind: 'mod-instance', ownerId: command.payload.cardId, field: 'mod' }]
    if (command.name === 'connection.update-meaning' && command.payload.reason !== undefined) {
      return [{ kind: 'connection', ownerId: command.payload.connectionId, field: 'reason' }]
    }
    return []
  })
}

export function readsOf(texts: readonly ReplacedText[]): readonly NormalizedProfileQuery[] {
  return (Object.keys(TEXT_FIELDS) as TextKind[]).flatMap((kind) => {
    const wanted = texts.filter(text => text.kind === kind)
    const owners = [...new Set(wanted.map(({ ownerId }) => ownerId))].sort()
    const projection = [...new Set([...wanted.map(({ field }) => field), ...(kind === 'connection' ? ['polarity'] : [])])].sort()
    return Array.from({ length: Math.ceil(owners.length / PROFILE_QUERY_LIMITS.maxFilterValues) }, (_, index) => ({
      recordKinds: [kind],
      [kind === 'block' || kind === 'mod-instance' ? 'parentIds' : 'recordIds']:
        owners.slice(index * PROFILE_QUERY_LIMITS.maxFilterValues, (index + 1) * PROFILE_QUERY_LIMITS.maxFilterValues),
      projection,
      limit: PROFILE_QUERY_LIMITS.maxItems,
      byteLimit: PROFILE_QUERY_LIMITS.maxBytes,
    }))
  })
}

export function textOf(payload: ProfileJsonValue, field: TextField): ProfileJsonValue | undefined {
  return payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Readonly<Record<string, ProfileJsonValue>>)[field] : undefined
}

function isTextKind(kind: string): kind is TextKind {
  return Object.hasOwn(TEXT_FIELDS, kind)
}

function digestOf(value: unknown): string {
  return sha256Hex(canonicalProfileJson(value ?? null))
}
