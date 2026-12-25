import type { SettingsEnvelope } from '../persistence/settingsEnvelope'
import type { Card, CardAsset } from './types'

export const UNREADABLE_KEY = 'unreadable'

export type UnreadableRecord = Readonly<{
  recordId: string
  kind: string
  ownerId: string
  parentId: string | null
  ordinal: number
  recordVersion: number
  payload?: unknown
  unparsed?: string
}>

export type UnreadableContent = Readonly<{
  reason: 'unsupported' | 'damaged'
  records: readonly UnreadableRecord[]
}>

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

export function readUnreadable(
  envelope: Readonly<Record<string, unknown>> | undefined,
): UnreadableContent | undefined {
  const value = envelope?.[UNREADABLE_KEY]
  if (!isRecord(value) || !Array.isArray(value.records)
    || !value.records.every((record) => isRecord(record)
      && typeof record.recordId === 'string' && typeof record.kind === 'string')) return undefined
  return {
    reason: value.reason === 'unsupported' ? 'unsupported' : 'damaged',
    records: value.records as unknown as readonly UnreadableRecord[],
  }
}

export function unreadableCard(card: Pick<Card, 'meta'>): UnreadableContent | undefined {
  return readUnreadable(card.meta)
}

export function unreadableConnectionsInto(settings: SettingsEnvelope | undefined, cardId: string): number {
  return (readUnreadable(settings)?.records ?? []).filter(({ kind, payload, unparsed }) => {
    if (kind !== 'connection') return false
    const to = isRecord(payload) && isRecord(payload.to) ? payload.to.cardId : undefined
    return typeof to === 'string' ? to === cardId
      : (unparsed ?? JSON.stringify(payload) ?? '').includes(JSON.stringify(cardId))
  }).length
}

const inOrder = (records: readonly UnreadableRecord[]) => [...records].sort((a, b) => a.ordinal - b.ordinal)

function payloadText(record: UnreadableRecord, key = 'text'): string {
  const value = isRecord(record.payload) ? record.payload[key] : undefined
  return typeof value === 'string' ? value : ''
}

function recoveredAnswerTexts(records: readonly UnreadableRecord[]): string[] {
  const ofKind = (kind: string, parentId?: string) => inOrder(records.filter((record) => (
    record.kind === kind && (parentId === undefined || record.parentId === parentId))))
  return ofKind('output').flatMap((output) => {
    const versions = ofKind('output-version', output.recordId)
    const chosenId = payloadText(output, 'chosenVersionId')
    const version = versions.find((candidate) => candidate.recordId === chosenId) ?? versions[versions.length - 1]
    if (!version) return []
    const said = (speaker: string, text: string) => text.trim() && speaker ? `${speaker}: ${text}` : text
    return [
      payloadText(version),
      ...ofKind('transcript-message', version.recordId)
        .map((message) => said(payloadText(message, 'speakerName'), payloadText(message))),
      ...ofKind('follow-up-message', version.recordId)
        .map((message) => said(payloadText(message, 'role') === 'user' ? 'You' : 'AI', payloadText(message))),
    ]
  })
}

export function recoveredCardText(card: Pick<Card, 'meta'>): string {
  const records = unreadableCard(card)?.records ?? []
  return [
    ...records.filter((record) => record.kind === 'card')
      .flatMap((record) => ['text', 'body', 'content', 'description'].map((key) => payloadText(record, key))),
    ...inOrder(records.filter((record) => record.kind === 'block')).map((record) => payloadText(record)),
    ...recoveredAnswerTexts(records),
  ].filter((text) => text.trim()).join('\n\n')
}

const UNAVAILABLE_ASSET = /^data:application\/x-eido-unavailable;sha256=([0-9a-f]{64}),$/

export function unavailableAssetUrl(sha256: string): string {
  return `data:application/x-eido-unavailable;sha256=${sha256},`
}

export function unavailableAssetDigest(asset: Pick<CardAsset, 'dataUrl'>): string | undefined {
  return UNAVAILABLE_ASSET.exec(asset.dataUrl)?.[1]
}

export function isUnavailableAsset(asset: Pick<CardAsset, 'dataUrl'>): boolean {
  return unavailableAssetDigest(asset) !== undefined
}
