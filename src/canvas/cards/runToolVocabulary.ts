import {
  FileText,
  Search,
  Sparkle,
  Telescope,
  TriangleAlert,
  Wrench,
  type LucideIcon,
} from 'lucide-react'
import { SquareText } from '../../ui/primitives/lucideForward'
import { displayHost, normalizeWebUrl } from '../../shared/webUrl'
import type { RunToolStep } from '../../graph/types'
import { words } from '../../shared/words'

export type RunToolPresentation = Readonly<{
  Icon: LucideIcon
  label: (step: RunToolStep) => string
  href: (step: RunToolStep) => string | null
  body: (step: RunToolStep) => string | null
  lookup: boolean
}>

function firstLine(passage: string): string {
  for (const line of passage.split('\n')) {
    const trimmed = line.trim()
    if (trimmed) return trimmed
  }
  return ''
}

function withoutMarkdownMarks(passage: string): string {
  return passage
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]*>[ \t]+/gm, '')
    .replace(/(\*\*\*|\*\*|\*)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/(?<![\w`])(`+)(?=\S)([^\n]*?\S)\1(?![\w`])/g, '$2')
    .replace(/(?<![\w\\])(___|__|_)(?=\S)([^\n]*?\S)\1(?![\w])/g, '$2')
}

const VOCABULARY: Readonly<Record<string, RunToolPresentation>> = Object.freeze({
  search: {
    Icon: Search,
    label: (step) => step.detail || words.toolTrailSearched,
    href: () => null,
    body: (step) => step.detail || null,
    lookup: true,
  },
  read: {
    Icon: FileText,
    label: (step) => step.title || (step.detail ? displayHost(step.detail) : words.toolTrailRead),
    href: (step) => (step.detail ? normalizeWebUrl(step.detail) : null),
    body: (step) => step.detail || null,
    lookup: true,
  },
  research: {
    Icon: Telescope,
    label: (step) => step.detail || words.toolTrailResearched,
    href: () => null,
    body: (step) => step.detail || null,
    lookup: true,
  },
  trouble: {
    Icon: TriangleAlert,
    label: (step) => step.title || step.detail || words.toolTrailTrouble,
    href: () => null,
    body: (step) => step.detail || null,
    lookup: true,
  },
  compaction: {
    Icon: SquareText,
    label: () => words.toolTrailCompacted,
    href: () => null,
    body: (step) => step.detail || null,
    lookup: false,
  },
  thinking: {
    Icon: Sparkle,
    label: (step) => firstLine(withoutMarkdownMarks(step.detail)) || words.toolTrailThought,
    href: () => null,
    body: (step) => withoutMarkdownMarks(step.detail).trim() || null,
    lookup: false,
  },
})

const UNRECOGNISED: RunToolPresentation = {
  Icon: Wrench,
  label: (step) => step.title || step.detail || words.toolTrailUsedTool,
  href: () => null,
  body: (step) => step.detail || null,
  lookup: true,
}

export function runToolPresentation(step: RunToolStep): RunToolPresentation {
  return VOCABULARY[step.kind] ?? UNRECOGNISED
}
