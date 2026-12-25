import { CARD_CLI_WORKSPACE_SETTING } from '../brain/cardAiSettings'
import type { IntentLogEvent, SavedBoard } from '../graph/types'
import type { ProfileLogicalDocument, ProfileLogicalRecordSpec } from './profileLogicalProjection'
import type { ProfileJsonValue } from './profileServiceContract'
import { clearSetting, hasSetting, isSettingsEnvelope, withCardEnvelope, type SettingsEnvelopeCarrier } from './settingsEnvelope'

export function withoutCardDeviceState<Card extends object>(card: Card): Card {
  if (!('meta' in card) || !isSettingsEnvelope(card.meta)) return card
  const carrier = card as Card & SettingsEnvelopeCarrier
  return hasSetting(carrier, CARD_CLI_WORKSPACE_SETTING)
    ? withCardEnvelope(carrier, clearSetting(carrier, CARD_CLI_WORKSPACE_SETTING))
    : card
}

function withoutEventDeviceState(event: IntentLogEvent): IntentLogEvent {
  if (event.type !== 'card.created' && event.type !== 'group.created' && event.type !== 'card.deleted') return event
  const card = withoutCardDeviceState(event.data.card)
  return card === event.data.card ? event : { ...event, data: { ...event.data, card } } as IntentLogEvent
}

export function withoutBoardDeviceState(board: SavedBoard): SavedBoard {
  const cards = board.cards.map(withoutCardDeviceState)
  const intentLog = board.intentLog?.map(withoutEventDeviceState)
  if (cards.every((card, index) => card === board.cards[index])
    && intentLog?.every((event, index) => event === board.intentLog?.[index]) !== false) return board
  return { ...board, cards, ...(intentLog === undefined ? {} : { intentLog }) }
}

export function withoutProfileRecordDeviceState(record: ProfileLogicalRecordSpec): ProfileLogicalRecordSpec {
  if (!isRecord(record.payload)) return record
  if (record.kind === 'card') {
    const payload = withoutCardDeviceState(record.payload)
    return payload === record.payload ? record : { ...record, payload }
  }
  const payload = record.payload
  if (record.kind !== 'intent-event'
    || !['card.created', 'group.created', 'card.deleted'].includes(String(payload.type))
    || !isRecord(payload.data) || !isRecord(payload.data.card)) return record
  const card = withoutCardDeviceState(payload.data.card)
  return card === payload.data.card
    ? record
    : { ...record, payload: { ...payload, data: { ...payload.data, card } } }
}

export function withoutProfileDeviceState(document: ProfileLogicalDocument): ProfileLogicalDocument {
  const records = document.records.map(withoutProfileRecordDeviceState)
  return records.every((record, index) => record === document.records[index])
    ? document
    : { ...document, records }
}

function isRecord(value: ProfileJsonValue | undefined): value is Record<string, ProfileJsonValue> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
