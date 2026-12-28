import type { Card, Output } from '../graph/types'
import { jsonStringUtf8Bytes } from './profileGuiSaveScheduler'

const MIB = 1024 * 1024

export const PROFILE_TEXT_WEIGHT = 2.5
export const PROFILE_ROOM_BYTES = Object.freeze({
  warning: 260 * MIB,
  newFiles: 310 * MIB,
  undo: 325 * MIB,
  largeSave: 340 * MIB,
  anySave: 360 * MIB,
  opens: 384 * MIB,
})
export const PROFILE_LARGE_SAVE_BYTES = MIB
export const PROFILE_SPARE_ROOM_BYTES = MIB
export const PROFILE_SMALL_SPARE_ROOM_BYTES = MIB / 2
export const PROFILE_SMALL_SAVES_ONLY_BYTES = 16 * MIB
export const PROFILE_OPENING_MARGIN_BYTES = MIB / 16

const knownRoom = new WeakMap<object, number>()

export function profileRoomUsed(value: unknown): number {
  if (typeof value === 'string') {
    return value.startsWith('data:') ? value.length + 2 : PROFILE_TEXT_WEIGHT * jsonStringUtf8Bytes(value)
  }
  if (typeof value !== 'object' || value === null) {
    return value === undefined ? 0 : PROFILE_TEXT_WEIGHT * String(value).length
  }
  const known = knownRoom.get(value)
  if (known !== undefined) return known
  let used = 2 * PROFILE_TEXT_WEIGHT
  if (Array.isArray(value)) {
    for (const item of value) used += profileRoomUsed(item) + PROFILE_TEXT_WEIGHT
  } else {
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) used += PROFILE_TEXT_WEIGHT * (key.length + 4) + profileRoomUsed(item)
    }
  }
  if (Object.isFrozen(value)) knownRoom.set(value, used)
  return used
}

export function filesRoomUsed(files: readonly unknown[] | undefined): number {
  return (files ?? []).reduce<number>((used, file) => used + profileRoomUsed(file), 0)
}

export function copiedCardsRoomUsed(cards: readonly Card[]): number {
  const files = cards.reduce((used, card) => used + filesRoomUsed(card.assets), 0)
  const all = profileRoomUsed(cards)
  return 2 * (all - files > PROFILE_LARGE_SAVE_BYTES ? all : files)
}

export function boardFilesRoomUsed(
  { cards, outputs }: Readonly<{ cards: readonly Card[]; outputs: readonly Output[] }>,
): number {
  const replies = outputs.flatMap(({ versions }) => (
    versions.flatMap(({ followUpThread }) => followUpThread?.messages ?? [])
  ))
  return cards.reduce((used, card) => used + filesRoomUsed(card.assets), 0)
    + replies.reduce((used, { inputs }) => (
      used + (inputs ?? []).reduce((total, { assets }) => total + filesRoomUsed(assets), 0)
    ), 0)
}
