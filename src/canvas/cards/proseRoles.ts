import { DEFAULT_NOTE_FONT_SIZE } from '../../graph/noteFontSize'
import type { NoteFontSize } from '../../graph/noteFontSize'
import { normalizeNoteFontStep } from '../../ui/tokens'

const PROSE_ROLE_BY_STEP: readonly string[] = [
  't-prose-s',
  't-prose-m',
  't-prose-l',
  't-prose-xl',
  't-prose-2xl',
  't-prose-3xl',
]

export function noteFontStep(size: unknown): NoteFontSize {
  return normalizeNoteFontStep(size) as NoteFontSize | undefined ?? DEFAULT_NOTE_FONT_SIZE
}

export function proseRoleClass(size: unknown = DEFAULT_NOTE_FONT_SIZE): string {
  return PROSE_ROLE_BY_STEP[noteFontStep(size) - 1] as string
}
