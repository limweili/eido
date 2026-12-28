import { expect, it } from 'vitest'
import { PROFILE_GUI_CAPTURE_MAX_BYTES } from './profileGuiSaveScheduler'
import {
  PROFILE_OPENING_MARGIN_BYTES,
  PROFILE_ROOM_BYTES,
  PROFILE_SMALL_SAVES_ONLY_BYTES,
  PROFILE_SMALL_SPARE_ROOM_BYTES,
  PROFILE_SPARE_ROOM_BYTES,
  PROFILE_TEXT_WEIGHT,
  profileRoomUsed,
} from './profileRoom'

it('refuses growth before Eido can no longer open the Boards, and never for a Profile that opened before', () => {
  const { warning, newFiles, undo, largeSave, anySave } = PROFILE_ROOM_BYTES
  const limits = [warning, newFiles, undo, largeSave, anySave, PROFILE_GUI_CAPTURE_MAX_BYTES]
  expect(limits).toEqual([...new Set(limits)].sort((left, right) => left - right))
  expect(128 * 1024 * 1024 * PROFILE_TEXT_WEIGHT).toBeLessThan(largeSave)
})

it('keeps spare room for the app below the size that opens', () => {
  expect(PROFILE_ROOM_BYTES.opens).toBe(PROFILE_GUI_CAPTURE_MAX_BYTES)
  expect(PROFILE_SPARE_ROOM_BYTES).toBe(1024 * 1024)
  expect(PROFILE_OPENING_MARGIN_BYTES).toBe(64 * 1024)
  expect(PROFILE_SMALL_SPARE_ROOM_BYTES).toBe(512 * 1024)
  expect(PROFILE_ROOM_BYTES.opens - PROFILE_SMALL_SAVES_ONLY_BYTES).toBe(368 * 1024 * 1024)
})

it('measures at least the saved size, and wide text by its saved bytes', () => {
  const value = { cards: [{ id: 'a', text: 'plain \u2014 \u{1f600} "quoted"', size: 12, done: true, none: null }] }
  expect(profileRoomUsed(value)).toBeGreaterThanOrEqual(
    PROFILE_TEXT_WEIGHT * Buffer.byteLength(JSON.stringify(value)),
  )
  expect(profileRoomUsed(`data:image/png;base64,${'A'.repeat(1_000)}`)).toBeLessThan(1_100)
})
