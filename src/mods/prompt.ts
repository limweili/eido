import type {
  FilterLane,
  FilterModState,
  MixerItem,
  Mod,
  ModKind,
  OrderItem,
  PadModState,
  RadarAxis,
  SelectOption,
  SwitchItem,
} from './model'

export type ModSentence = {
  text: string
  html: string
  mute?: true
}

export type ModContext = {
  title: string
  treatment: string
  sentences: ModSentence[]
}

export const VALUE_SLOT = '{value}'

export type PromptField = Readonly<{
  key: string
  automatic: string
  frame: string
  policy: 'append' | 'optional' | 'plain'
  value: string
  muted: boolean
}>

const clamp = (value: number, min: number, max: number): number => (
  Math.min(max, Math.max(min, value))
)

const lower = (value: unknown): string => String(value).toLowerCase()

const capitalize = (value: unknown): string => {
  const lowered = lower(value)
  return lowered.charAt(0).toUpperCase() + lowered.slice(1)
}

export const escapeModHtml = (value: unknown): string => String(value).replace(
  /[&<>]/g,
  (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character]!,
)

export function snap(value: number, steps: number): number {
  return steps >= 2
    ? clamp(Math.round(value / (100 / steps)) * (100 / steps), 0, 100)
    : clamp(value, 0, 100)
}

export function spoken(value: number, steps: number, stops?: readonly string[] | null): string {
  if (steps >= 2 && stops && stops.length === steps + 1) {
    const index = Math.round(value / (100 / steps))
    if (stops[index]) return lower(stops[index])
  }
  return `${Math.round(value)}%`
}

function defaultValueFrame(label: string): string {
  return `${leadIn(label)}${VALUE_SLOT}.`
}

function leadIn(label: string): string {
  const name = capitalize(label.trim())
    .split(VALUE_SLOT).join('value')
    .replace(/[\s:]+$/, '')
  if (!name) return ''
  return /[.!?]$/.test(name) ? `${name} ` : `${name}: `
}

function fullStop(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

function mixerFrame(title: string): string {
  const lead = leadIn(title)
  return lead ? `${lead}blend ${VALUE_SLOT}.` : `Blend ${VALUE_SLOT}.`
}

function orderFrame(title: string): string {
  return defaultValueFrame(title.trim() || 'Priorities')
}

function switchPrompt(item: SwitchItem): string {
  return fullStop(capitalize(item.label.trim()))
}

function selectPrompt(mod: Mod<'select'>, option: SelectOption): string {
  const lead = leadIn(mod.title)
  const picked = option.label.trim()
  return fullStop(lead ? `${lead}${lower(picked)}` : capitalize(picked))
}

const STORED_STARTER_PROMPTS: Partial<Record<ModKind, ReadonlyMap<string, string>>> = {
  mixer: new Map([['Blend {value}.', 'mixer']]),
  filter: new Map([['Keep the whole answer to {value}.', 'length']]),
  count: new Map([
    ['Include {value} worked examples.', 'worked examples'],
    ['Raise {value} counterpoint(s).', 'counterpoints'],
  ]),
  switch: new Map([
    ['Cite sources for every claim.', 'cite sources'],
    ['End with a three-line summary.', 'summary at the end'],
    ['Technical jargon is fine, the reader is an expert.', 'jargon'],
  ]),
  select: new Map([
    ['Write for a founder: outcomes first, no hand-holding.', 'founder'],
    ['Write for a teammate: shared context, skip the basics.', 'teammate'],
    ['Write for a client: warm, unhurried, build trust.', 'client'],
  ]),
}

function writtenFrame(kind: ModKind, label: string, frame: string): string {
  const starterLabel = STORED_STARTER_PROMPTS[kind]?.get(frame.trim())
  return starterLabel !== undefined && starterLabel !== lower(label).trim() ? '' : frame
}

export function say(frame: string, label: string, value: string): ModSentence {
  const resolvedFrame = frame.trim() || defaultValueFrame(label)
  const hasSlot = resolvedFrame.includes(VALUE_SLOT)
  const text = hasSlot
    ? resolvedFrame.split(VALUE_SLOT).join(value)
    : `${resolvedFrame} ${value}`
  const escapedFrame = escapeModHtml(resolvedFrame)
  const emphasizedValue = `<b>${escapeModHtml(value)}</b>`
  const html = hasSlot
    ? escapedFrame.split(VALUE_SLOT).join(emphasizedValue)
    : `${escapedFrame} ${emphasizedValue}`
  return { text, html }
}

function plainSentence(text: string, mute?: true): ModSentence {
  return { text, html: escapeModHtml(text), ...(mute ? { mute } : {}) }
}

function countCap(mod: Mod<'count'>): number {
  return mod.state.mode === 'number' ? 10 : mod.state.steps
}

function countWord(mod: Mod<'count'>, value: number): string {
  if (mod.state.mode === 'percent') return `${Math.round(value / mod.state.steps * 100)}%`
  if (mod.state.mode === 'ratio') return `${value} of ${mod.state.steps}`
  return String(value)
}

function filterPhrase(lane: FilterLane, state: FilterModState): string {
  const name = (value: number) => spoken(value, state.steps, state.stops)
  if (lane.mode === 'no-more-than') return `no more than ${name(lane.hi)}`
  if (lane.mode === 'at-least') return `at least ${name(lane.lo)}`
  return `between ${name(lane.lo)} and ${name(lane.hi)}`
}

function matrixWord(mod: Mod<'matrix'>, value: number): string {
  const named = mod.state.stepNames[value]
  if (named) return lower(named)
  if (value < 1) return 'none'
  return `${Math.round(value / (mod.state.steps - 1) * 100)}%`
}

function padValue(mod: Mod<'pad'>, axisName: keyof PadModState['axes']): string {
  const axis = mod.state.axes[axisName]
  const percent = Math.round(mod.state.v[axisName])
  return axis.lo && axis.hi
    ? `${percent}% of the way from ${lower(axis.lo)} to ${lower(axis.hi)}`
    : `${percent}%`
}

function switchOnText(item: SwitchItem): string {
  return writtenFrame('switch', item.label, item.frame).trim() || switchPrompt(item)
}

function listPhrase(text: string): string {
  return text.trim().replace(/[\s.,;:]+$/, '')
}

function orderPhrase(item: OrderItem): string {
  return listPhrase(item.frame) || lower(item.label)
}

function orderSequence(mod: Mod<'order'>): string {
  return mod.state.perm.map((index) => orderPhrase(mod.state.items[index])).join(', then ')
}

export function mixerPercents(items: readonly Pick<MixerItem, 'v'>[]): number[] {
  const whole = items.map(({ v }) => Math.floor(v))
  let missing = clamp(Math.round(100 - whole.reduce((sum, value) => sum + value, 0)), 0, items.length)
  const byRemainder = items
    .map(({ v }, index) => ({ index, remainder: v - whole[index] }))
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index)
  for (const { index } of byRemainder) {
    if (missing <= 0) break
    whole[index] += 1
    missing -= 1
  }
  return whole
}

function mixerTemplate(item: MixerItem): string {
  return `${VALUE_SLOT} ${lower(item.label)}`
}

function mixerPhrase(item: MixerItem, share: number): string {
  const percent = `${share}%`
  const frame = listPhrase(item.frame)
  return frame
    ? frame.split(VALUE_SLOT).join(percent)
    : `${percent} ${lower(item.label)}`
}

function mixerSequence(mod: Mod<'mixer'>): string {
  const shares = mixerPercents(mod.state.items)
  const parts = mod.state.items
    .map((item, index) => ({ item, share: shares[index] }))
    .sort((left, right) => right.item.v - left.item.v)
    .map(({ item, share }) => mixerPhrase(item, share))
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
    : parts[0]
}

function radarTemplate(axis: RadarAxis): string {
  return `${lower(axis.label)} ${VALUE_SLOT}`
}

function radarPhrase(axis: RadarAxis, steps: number): string {
  const value = spoken(axis.v, steps, null)
  const frame = listPhrase(axis.frame ?? '')
  return frame
    ? frame.split(VALUE_SLOT).join(value)
    : `${lower(axis.label)} ${value}`
}

function sentencesFor(mod: Mod): ModSentence[] {
  switch (mod.kind) {
    case 'slider':
    case 'dial':
      return mod.state.items.map((item) => (
        say(item.frame, item.label, spoken(item.v, mod.state.steps, mod.state.stops))
      ))
    case 'count':
      return mod.state.items.map((item) => (
        say(writtenFrame(mod.kind, item.label, item.frame), item.label, countWord(mod, item.n))
      ))
    case 'switch':
      return mod.state.items.map((item) => item.on
        ? plainSentence(switchOnText(item))
        : plainSentence(`${lower(item.label)} is off, says nothing.`, true))
    case 'pad':
      return (['x', 'y'] as const).map((axisName) => {
        const axis = mod.state.axes[axisName]
        return say(axis.frame, axis.label, padValue(mod, axisName))
      })
    case 'select': {
      const option = mod.state.options[mod.state.picked]
      if (!option) return []
      const frame = writtenFrame(mod.kind, option.label, option.frame).trim()
      return [plainSentence(frame || selectPrompt(mod, option))]
    }
    case 'order':
      return [say(mod.state.frame.trim() || orderFrame(mod.title), '', orderSequence(mod))]
    case 'filter':
      return mod.state.lanes.map((lane) => (
        say(writtenFrame(mod.kind, lane.label, lane.frame), lane.label, filterPhrase(lane, mod.state))
      ))
    case 'mixer':
      return [say(
        writtenFrame(mod.kind, mod.title, mod.state.frame).trim() || mixerFrame(mod.title),
        '',
        mixerSequence(mod),
      )]
    case 'radar': {
      const sequence = mod.state.axes.map((axis) => radarPhrase(axis, mod.state.steps)).join(', ')
      return [say('', mod.title.trim() || 'Profile', sequence)]
    }
    case 'matrix': {
      const sentences: ModSentence[] = []
      mod.state.rows.forEach((row, rowIndex) => {
        const parts: string[] = []
        mod.state.cols.forEach((column, columnIndex) => {
          const value = mod.state.cells[rowIndex][columnIndex]
          if (value >= 1) parts.push(`${lower(column.label)} ${matrixWord(mod, value)}`)
        })
        if (parts.length) sentences.push(say('', row.label, parts.join(', ')))
      })
      if (!sentences.length) {
        sentences.push(plainSentence('every cell is empty, says nothing.', true))
      }
      return sentences
    }
  }
}

export function defaultTreatment(mod: Mod): string {
  switch (mod.kind) {
    case 'slider':
    case 'dial':
      return 'Each value runs 0 to 100. 0 means not at all, 100 means as much as possible.'
    case 'count':
      if (mod.state.mode === 'percent') {
        return 'Each value is a percentage. 0% means none, 100% means as many as fits.'
      }
      if (mod.state.mode === 'ratio') {
        return `Each value is a proportion out of ${mod.state.steps}. Read it as a share, not an exact count.`
      }
      return 'Each count is an exact number. Include exactly that many.'
    case 'switch':
      return 'Only statements switched on apply. Off means left out on purpose, do not infer it.'
    case 'pad':
      return 'One position on two axes. Each axis runs 0 to 100 between its two named ends. Read both axes together.'
    case 'select':
      return 'One option is picked at a time. Follow its prompt and ignore the rest.'
    case 'order':
      return 'The list is a ranking. Earlier entries outweigh later ones when they conflict.'
    case 'filter':
      return 'Each limit is a hard boundary, not a target. Stay inside it.'
    case 'mixer':
      return 'The channels are one mix. Shares sum to 100% and set proportion, not order.'
    case 'radar':
      return 'Each axis is a value out of 100, from 0 (not at all) to 100 (as strong as it goes). Read the axes together as one profile.'
    case 'matrix':
      return 'Each value applies only where it is named. Anything unmentioned is left out on purpose. Do not fill it in.'
  }
}

export function normalizeTreatmentOverride(mod: Mod, candidate: string): string | null {
  const trimmed = candidate.trim()
  return trimmed && trimmed !== defaultTreatment(mod) ? candidate : null
}

export function treatment(mod: Mod): string {
  return mod.treatOverride?.trim() || defaultTreatment(mod)
}

export function readModContext(mod: Mod): ModContext {
  return {
    title: mod.title,
    treatment: treatment(mod),
    sentences: sentencesFor(mod),
  }
}

export const countModCap = countCap

export function promptFields(mod: Mod): readonly PromptField[] {
  const field = (
    key: string,
    automatic: string,
    frame: string,
    policy: PromptField['policy'],
    value: string,
    muted = false,
  ): PromptField => ({ key, automatic, frame, policy, value, muted })
  switch (mod.kind) {
    case 'slider':
    case 'dial':
      return mod.state.items.map((item) => field(
        `frame:${item.id}`,
        defaultValueFrame(item.label),
        item.frame,
        'append',
        spoken(item.v, mod.state.steps, mod.state.stops),
      ))
    case 'count':
      return mod.state.items.map((item) => field(
        `frame:${item.id}`,
        defaultValueFrame(item.label),
        writtenFrame(mod.kind, item.label, item.frame),
        'append',
        countWord(mod, item.n),
      ))
    case 'filter':
      return mod.state.lanes.map((lane) => field(
        `frame:${lane.id}`,
        defaultValueFrame(lane.label),
        writtenFrame(mod.kind, lane.label, lane.frame),
        'append',
        filterPhrase(lane, mod.state),
      ))
    case 'pad':
      return (['x', 'y'] as const).map((axisName) => {
        const axis = mod.state.axes[axisName]
        return field(
          `frame:${axis.id}`,
          defaultValueFrame(axis.label),
          axis.frame,
          'append',
          padValue(mod, axisName),
        )
      })
    case 'switch':
      return mod.state.items.map((item) => field(
        `frame:${item.id}`,
        switchPrompt(item),
        writtenFrame(mod.kind, item.label, item.frame),
        'plain',
        '',
        !item.on,
      ))
    case 'select':
      return mod.state.options.map((option, index) => field(
        `frame:${option.id}`,
        selectPrompt(mod, option),
        writtenFrame(mod.kind, option.label, option.frame),
        'plain',
        '',
        index !== mod.state.picked,
      ))
    case 'order':
      return [
        field('order-frame', orderFrame(mod.title), mod.state.frame, 'append', orderSequence(mod)),
        ...mod.state.perm.map((index) => {
          const item = mod.state.items[index]
          return field(`frame:${item.id}`, lower(item.label), item.frame, 'plain', '')
        }),
      ]
    case 'mixer': {
      const shares = mixerPercents(mod.state.items)
      return [
        field(
          'mixer-frame',
          mixerFrame(mod.title),
          writtenFrame(mod.kind, mod.title, mod.state.frame),
          'append',
          mixerSequence(mod),
        ),
        ...mod.state.items.map((item, index) => field(
          `frame:${item.id}`,
          mixerTemplate(item),
          item.frame,
          'optional',
          `${shares[index]}%`,
        )),
      ]
    }
    case 'radar':
      return mod.state.axes.map((axis) => field(
        `frame:${axis.id}`,
        radarTemplate(axis),
        axis.frame ?? '',
        'optional',
        spoken(axis.v, mod.state.steps, null),
      ))
    case 'matrix':
      return []
  }
}

export function renameModPart(
  mod: Mod,
  part: { id: string; label: string; frame?: string },
  label: string,
): void {
  const fieldOf = () => promptFields(mod).find((field) => field.key === `frame:${part.id}`)
  const before = fieldOf()
  part.label = label
  if (!before || !part.frame) return
  const wasAutomatic = part.frame.trim() === before.automatic.trim()
  if (wasAutomatic || fieldOf()?.frame === '') part.frame = ''
}
