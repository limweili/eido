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
  scope?: string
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
  const name = plainName(label)
  if (!name) return ''
  return /[.!?]$/.test(name) ? `${name} ` : `${name}: `
}

function plainName(label: string): string {
  return label.trim()
    .replace(/\{value\}/gi, 'value')
    .replace(/(?<![\s:])[\s:]+$/, '')
}

function fullStop(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

function mixerFrame(title: string): string {
  return title.trim() ? defaultValueFrame(title) : `Blend ${VALUE_SLOT}.`
}

function orderFrame(title: string): string {
  return defaultValueFrame(title.trim() || 'Priorities')
}

function switchPrompt(item: SwitchItem): string {
  return fullStop(plainName(item.label))
}

function selectPrompt(mod: Mod<'select'>, option: SelectOption): string {
  return fullStop(`${leadIn(mod.title)}${plainName(option.label)}`)
}

const NEW_PART_NAMES: Record<ModKind, RegExp | null> = {
  slider: /^SLIDER \d+$/,
  dial: /^DIAL \d+$/,
  count: /^COUNT \d+$/,
  switch: /^SWITCH \d+$/,
  select: /^OPTION \d+$/,
  order: /^ITEM \d+$/,
  filter: /^LIMIT \d+$/,
  mixer: /^CHANNEL \d+$/,
  radar: /^AXIS \d+$/,
  matrix: /^(ROW|COL) \d+$/,
  pad: null,
}

function awaitsName(kind: ModKind, part: { label: string; frame?: string }): boolean {
  return !part.frame?.trim() && Boolean(NEW_PART_NAMES[kind]?.test(part.label.trim()))
}

function unnamedSentences(kind: ModKind, parts: readonly { label: string; frame?: string }[]): ModSentence[] {
  return parts.filter((part) => awaitsName(kind, part))
    .map((part) => plainSentence(`${part.label.trim()} is not sent until you name it.`, true))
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
  const written = frame.trim()
  const name = plainName(label)
  const template = !written
    ? defaultValueFrame(label)
    : written.includes(VALUE_SLOT)
      ? written
      : name ? `${name} (${VALUE_SLOT}): ${written}` : `${VALUE_SLOT}: ${written}`
  return {
    text: template.split(VALUE_SLOT).join(value),
    html: escapeModHtml(template).split(VALUE_SLOT).join(`<b>${escapeModHtml(value)}</b>`),
  }
}

function plainSentence(text: string, mute?: true): ModSentence {
  return { text, html: escapeModHtml(text), ...(mute ? { mute } : {}) }
}

function countCap(mod: Mod<'count'>): number {
  return mod.state.mode === 'number' ? 10 : mod.state.steps
}

function countWord(mod: Mod<'count'>, value: number): string {
  if (mod.state.mode === 'percent') return `${Math.round(value / mod.state.steps * 100)}%`
  if (mod.state.mode === 'ratio') return `${value} out of ${mod.state.steps}`
  return String(value)
}

function scaleValue(
  value: number,
  steps: number,
  stops: readonly string[],
  frame: string,
): string {
  const inSentence = frame.includes(VALUE_SLOT)
  const named = steps >= 2 && stops.length === steps + 1 ? stops.map((stop) => stop.trim()) : []
  const low = named[0]
  const high = named[named.length - 1]
  const position = Math.round(value / (100 / steps))
  const word = named[position]
  if (!word && !(low && high)) return inSentence ? `${Math.round(value)}%` : outOf100(value)
  const step = `step ${position + 1} of ${steps + 1}${low && high ? `, from ${low} to ${high}` : ''}`
  if (!word) return step
  return inSentence ? `${word} (${step})` : `${word}, ${step}`
}

function outOf100(value: number): string {
  return `${Math.round(value)} out of 100`
}

function limitWord(value: number, state: FilterModState): string {
  const stop = state.steps >= 2 && state.stops.length === state.steps + 1
    ? state.stops[Math.round(value / (100 / state.steps))]?.trim()
    : ''
  return stop || outOf100(value)
}

function filterPhrase(lane: FilterLane, state: FilterModState): string {
  if (lane.mode === 'no-more-than') return `no more than ${limitWord(lane.hi, state)}`
  if (lane.mode === 'at-least') return `at least ${limitWord(lane.lo, state)}`
  return `between ${limitWord(lane.lo, state)} and ${limitWord(lane.hi, state)}`
}

function matrixWord(mod: Mod<'matrix'>, value: number): string {
  const named = mod.state.stepNames[value]?.trim()
  if (named) return named
  if (value < 1) return 'none'
  return outOf100(value / (mod.state.steps - 1) * 100)
}

function matrixIsEmpty(mod: Mod<'matrix'>): boolean {
  return mod.state.cells.every((row) => row.every((value) => value < 1)) && lower(matrixWord(mod, 0)) === 'none'
}

function padValue(mod: Mod<'pad'>, axisName: keyof PadModState['axes']): string {
  const axis = mod.state.axes[axisName]
  const low = axis.lo.trim()
  const high = axis.hi.trim()
  const percent = Math.round(mod.state.v[axisName])
  if (low && high) return `${percent}% of the way from ${low} to ${high}`
  if (high) return `${percent}% of the way toward ${high}`
  if (low) return `${100 - percent}% of the way toward ${low}`
  return axis.frame.includes(VALUE_SLOT) ? `${percent}%` : outOf100(percent)
}

function switchOnText(item: SwitchItem): string {
  return writtenFrame('switch', item.label, item.frame).trim() || switchPrompt(item)
}

function listPhrase(text: string): string {
  return text.trim().replace(/(?<![\s.,;:])[\s.,;:]+$/, '')
}

function orderPhrase(item: OrderItem): string {
  return listPhrase(item.frame) || plainName(item.label)
}

function orderSequence(mod: Mod<'order'>): string {
  return mod.state.perm.map((index) => mod.state.items[index])
    .filter((item) => !awaitsName('order', item))
    .map(orderPhrase).join(', then ')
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

function sentMixerShares(items: readonly MixerItem[]): ReadonlyMap<string, number> {
  const sent = items.filter((item) => !awaitsName('mixer', item))
  if (sent.length === items.length) {
    const shares = mixerPercents(items)
    return new Map(items.map((item, index) => [item.id, shares[index]]))
  }
  const total = sent.reduce((sum, item) => sum + item.v, 0)
  const shares = mixerPercents(sent.map((item) => ({ v: total > 0 ? item.v / total * 100 : 100 / sent.length })))
  return new Map(sent.map((item, index) => [item.id, shares[index]]))
}

function mixerTemplate(item: MixerItem): string {
  return `${VALUE_SLOT} ${plainName(item.label)}`
}

function mixerPhrase(item: MixerItem, share: number): string {
  const percent = `${share}%`
  const frame = listPhrase(item.frame)
  return frame
    ? frame.split(VALUE_SLOT).join(percent)
    : `${percent} ${plainName(item.label)}`
}

function mixerSequence(mod: Mod<'mixer'>): string {
  const shares = sentMixerShares(mod.state.items)
  const parts = mod.state.items
    .flatMap((item) => {
      const share = shares.get(item.id)
      return share === undefined ? [] : [{ item, share }]
    })
    .sort((left, right) => right.item.v - left.item.v)
    .map(({ item, share }) => mixerPhrase(item, share))
  return parts.length > 1
    ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
    : parts[0] ?? ''
}

function radarTemplate(axis: RadarAxis): string {
  return `${plainName(axis.label)} ${VALUE_SLOT}`
}

function radarValue(axis: RadarAxis): string {
  return axis.frame?.includes(VALUE_SLOT) ? `${Math.round(axis.v)}%` : outOf100(axis.v)
}

function radarPhrase(axis: RadarAxis): string {
  const frame = listPhrase(axis.frame ?? '')
  return (frame || radarTemplate(axis)).split(VALUE_SLOT).join(radarValue(axis))
}

function sentencesFor(mod: Mod): ModSentence[] {
  switch (mod.kind) {
    case 'slider':
    case 'dial':
      return [
        ...mod.state.items.filter((item) => !awaitsName(mod.kind, item)).map((item) => (
          say(item.frame, item.label, scaleValue(item.v, mod.state.steps, mod.state.stops, item.frame))
        )),
        ...unnamedSentences(mod.kind, mod.state.items),
      ]
    case 'count':
      return [
        ...mod.state.items.filter((item) => !awaitsName(mod.kind, item)).map((item) => (
          say(writtenFrame(mod.kind, item.label, item.frame), item.label, countWord(mod, item.n))
        )),
        ...unnamedSentences(mod.kind, mod.state.items),
      ]
    case 'switch':
      return mod.state.items.map((item) => {
        if (!item.on) return plainSentence(`${plainName(item.label)} is off.`, true)
        return awaitsName(mod.kind, item)
          ? unnamedSentences(mod.kind, [item])[0]
          : plainSentence(switchOnText(item))
      })
    case 'pad':
      return (['x', 'y'] as const).map((axisName) => {
        const axis = mod.state.axes[axisName]
        return say(axis.frame, axis.label, padValue(mod, axisName))
      })
    case 'select': {
      const option = mod.state.options[mod.state.picked]
      if (!option) return []
      if (awaitsName(mod.kind, option)) return unnamedSentences(mod.kind, [option])
      const frame = writtenFrame(mod.kind, option.label, option.frame).trim()
      return [plainSentence(frame || selectPrompt(mod, option))]
    }
    case 'order': {
      const sequence = orderSequence(mod)
      return [
        ...(sequence ? [say(mod.state.frame, mod.title.trim() || 'Priorities', sequence)] : []),
        ...unnamedSentences(mod.kind, mod.state.items),
      ]
    }
    case 'filter':
      return [
        ...mod.state.lanes.filter((lane) => !awaitsName(mod.kind, lane)).map((lane) => (
          say(writtenFrame(mod.kind, lane.label, lane.frame), lane.label, filterPhrase(lane, mod.state))
        )),
        ...unnamedSentences(mod.kind, mod.state.lanes),
      ]
    case 'mixer': {
      const sequence = mixerSequence(mod)
      const frame = writtenFrame(mod.kind, mod.title, mod.state.frame).trim()
      return [
        ...(sequence ? [say(frame || mixerFrame(mod.title), mod.title, sequence)] : []),
        ...unnamedSentences(mod.kind, mod.state.items),
      ]
    }
    case 'radar': {
      const sequence = mod.state.axes.filter((axis) => !awaitsName(mod.kind, axis)).map(radarPhrase).join(', ')
      return [
        ...(sequence ? [say('', mod.title.trim() || 'Profile', sequence)] : []),
        ...unnamedSentences(mod.kind, mod.state.axes),
      ]
    }
    case 'matrix': {
      if (matrixIsEmpty(mod)) return [plainSentence('Every cell is empty, so this Mod is not sent.', true)]
      const columns = mod.state.cols.flatMap((column, index) => awaitsName(mod.kind, column) ? [] : [{ column, index }])
      return [
        ...mod.state.rows.flatMap((row, rowIndex) => awaitsName(mod.kind, row) || !columns.length ? [] : [
          say('', row.label, columns.map(({ column, index }) => (
            `${plainName(column.label)} ${matrixWord(mod, mod.state.cells[rowIndex][index])}`
          )).join(', ')),
        ]),
        ...unnamedSentences(mod.kind, [...mod.state.rows, ...mod.state.cols]),
      ]
    }
  }
}

export function defaultTreatment(mod: Mod): string {
  switch (mod.kind) {
    case 'slider':
    case 'dial':
      return 'How much of each to use, from none to the most that fits.'
    case 'count':
      return mod.state.mode === 'number' ? 'Exact amounts.' : 'A level, not an exact amount.'
    case 'switch':
      return 'These are on.'
    case 'pad':
      return 'One point between two pairs of opposites.'
    case 'select':
      return 'The option the user chose.'
    case 'order':
      return "The user's order. Earlier items come first or matter more, whichever fits the title."
    case 'filter':
      return 'Hard limits. Stay inside them.'
    case 'mixer':
      return 'How to divide the focus. Shares total 100%.'
    case 'radar':
      return 'One profile. Read the values together.'
    case 'matrix':
      return 'How strongly each thing applies in each place.'
  }
}

export function normalizeTreatmentOverride(mod: Mod, candidate: string): string | null {
  const trimmed = candidate.trim()
  return trimmed && trimmed !== defaultTreatment(mod) ? candidate : null
}

export function treatment(mod: Mod): string {
  return mod.treatOverride?.trim() || defaultTreatment(mod)
}

export function sentSentences(context: ModContext): ModSentence[] {
  return context.sentences.filter((sentence) => !sentence.mute)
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
        scaleValue(item.v, mod.state.steps, mod.state.stops, item.frame),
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
          return field(`frame:${item.id}`, plainName(item.label), item.frame, 'plain', '')
        }),
      ]
    case 'mixer': {
      const shares = sentMixerShares(mod.state.items)
      const visible = mixerPercents(mod.state.items)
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
          `${shares.get(item.id) ?? visible[index]}%`,
        )),
      ]
    }
    case 'radar':
      return mod.state.axes.map((axis) => field(
        `frame:${axis.id}`,
        radarTemplate(axis),
        axis.frame ?? '',
        'optional',
        radarValue(axis),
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
  const wasAutomatic = lower(part.frame.trim()) === lower(before.automatic.trim())
  if (wasAutomatic || fieldOf()?.frame === '') part.frame = ''
}
