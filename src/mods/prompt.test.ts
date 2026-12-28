import { describe, expect, it } from 'vitest'
import {
  MOD_KIND_ORDER,
  createSeedMod,
  defaultTreatment,
  growMod,
  mixerPercents,
  VALUE_SLOT,
  cloneDetached,
  normalizeTreatmentOverride,
  promptFields,
  readModContext,
  renameModPart,
  say,
  sentSentences,
  snap,
  spoken,
  treatment,
  type Mod,
  type ModKind,
  type ModSentence,
  type PromptField,
} from './index'

const EM_DASH = String.fromCharCode(0x2014)

const seed = <K extends ModKind>(kind: K) => createSeedMod(kind, {
  createId: (role, ordinal) => `${kind}-${role}-${ordinal}`,
})

function settled(field: PromptField): string {
  const template = field.frame.trim() ? field.frame.trim() : field.automatic
  if (field.policy === 'plain') return template
  if (template.includes(VALUE_SLOT)) return template.split(VALUE_SLOT).join(field.value)
  return field.policy === 'append' ? `(${field.value}): ${template}` : template
}

const TREATMENTS: Record<ModKind, string> = {
  slider: 'How much of each to use, from none to the most that fits.',
  dial: 'How much of each to use, from none to the most that fits.',
  count: 'Exact amounts.',
  switch: 'These are on.',
  pad: 'One point between two pairs of opposites.',
  select: 'The option the user chose.',
  order: "The user's order. Earlier items come first or matter more, whichever fits the title.",
  filter: 'Hard limits. Stay inside them.',
  mixer: 'How to divide the focus. Shares total 100%.',
  radar: 'One profile. Read the values together.',
  matrix: 'How strongly each thing applies in each place.',
}

const line = (name: string, value: string): ModSentence => ({
  text: `${name}: ${value}.`,
  html: `${name}: <b>${value}</b>.`,
})
const plain = (text: string): ModSentence => ({ text, html: text })
const silent = (text: string): ModSentence => ({ text, html: text, mute: true })

const SENTENCES: Record<ModKind, ModSentence[]> = {
  mixer: [line('MIXER', '50% CLARITY, 32% DEPTH and 18% BREVITY')],
  filter: [line('LENGTH', 'no more than a section')],
  slider: [line('WARMTH', '62 out of 100'), line('FORMALITY', '35 out of 100')],
  dial: [line('DETAIL', '40 out of 100'), line('HUMOR', '20 out of 100'), line('PACE', '70 out of 100')],
  count: [line('WORKED EXAMPLES', '2'), line('COUNTERPOINTS', '1')],
  switch: [plain('CITE SOURCES.'), plain('END WITH A SUMMARY.'), silent('ALLOW JARGON is off.')],
  pad: [
    line('WARMTH', '62% of the way from COOL to WARM'),
    line('DEPTH', '38% of the way from BRIEF to THOROUGH'),
  ],
  select: [plain('AUDIENCE: FOUNDER.')],
  order: [line('PRIORITIES', 'CLARITY, then DEPTH, then BREVITY')],
  radar: [line(
    'TONE OF VOICE',
    'WARMTH 70 out of 100, DETAIL 50 out of 100, PACE 40 out of 100, FORMALITY 60 out of 100, CONFIDENCE 80 out of 100',
  )],
  matrix: [
    line('WARMTH', 'INTRO strongly, BODY none, CLOSE lightly'),
    line('DETAIL', 'INTRO none, BODY lightly, CLOSE none'),
  ],
}

function replaceEditableStrings(value: unknown, key = ''): void {
  if (Array.isArray(value)) {
    value.forEach((child) => {
      if ((key === 'stops' || key === 'stepNames') && typeof child === 'string') return
      replaceEditableStrings(child, key)
    })
    if (key === 'stops' || key === 'stepNames') {
      value.forEach((_, index) => { value[index] = `EDITABLE_LEAK_${index}` })
    }
    return
  }
  if (typeof value !== 'object' || value === null) return
  for (const [childKey, child] of Object.entries(value)) {
    const editable = ['label', 'frame', 'lo', 'hi', 'title'].includes(childKey)
    if (editable && typeof child === 'string') {
      ;(value as Record<string, unknown>)[childKey] = `EDITABLE_LEAK_${childKey}`
    } else {
      replaceEditableStrings(child, childKey)
    }
  }
}

describe('the v37 Mod prompt engine', () => {
  it('emits character-identical seed treatments and sentences for all eleven kinds', () => {
    for (const kind of MOD_KIND_ORDER) {
      const mod = createSeedMod(kind)
      expect(readModContext(mod)).toEqual({
        title: mod.title,
        treatment: TREATMENTS[kind],
        sentences: SENTENCES[kind],
      })
    }
  })

  it('keeps visible silence for off switches and an empty matrix', () => {
    const switches = createSeedMod('switch')
    expect(readModContext(switches).sentences[2]).toEqual(silent('ALLOW JARGON is off.'))
    expect(sentSentences(readModContext(switches))).toHaveLength(2)

    const matrix = createSeedMod('matrix')
    matrix.state.cells = matrix.state.cells.map((row) => row.map(() => 0))
    expect(readModContext(matrix).sentences).toEqual([
      silent('Every cell is empty, so this Mod is not sent.'),
    ])
  })

  it('never lets an editable word leak into a default treatment', () => {
    for (const kind of MOD_KIND_ORDER) {
      const mod = createSeedMod(kind)
      replaceEditableStrings(mod)
      expect(defaultTreatment(mod).toLowerCase()).not.toContain('editable_leak')
    }
  })

  it('reads renamed labels, stops, pad ends, and options on the next call', () => {
    const slider = createSeedMod('slider')
    slider.state.steps = 2
    slider.state.stops = ['COOL', 'MIDDLE', 'HOT']
    slider.state.items[0].label = 'VIBE'
    slider.state.items[0].v = 100
    expect(readModContext(slider).sentences[0].text).toBe('VIBE: HOT, step 3 of 3, from COOL to HOT.')
    expect(defaultTreatment(slider)).toBe(TREATMENTS.slider)

    const pad = createSeedMod('pad')
    pad.state.axes.x.lo = 'STILL'
    pad.state.axes.x.hi = 'ELECTRIC'
    expect(readModContext(pad).sentences[0].text).toBe(
      'WARMTH: 62% of the way from STILL to ELECTRIC.',
    )

    const select = createSeedMod('select')
    select.state.picked = 3
    select.state.options[3].label = 'EVERYONE'
    expect(readModContext(select).sentences[0].text).toBe('AUDIENCE: EVERYONE.')
  })

  it('keeps treatment defaults live and stores only genuine raw overrides', () => {
    const count = createSeedMod('count')
    expect(defaultTreatment(count)).toBe(TREATMENTS.count)
    count.state.mode = 'percent'
    expect(defaultTreatment(count)).toBe(
      'A level, not an exact amount.',
    )
    count.state.mode = 'ratio'
    count.state.steps = 7
    expect(defaultTreatment(count)).toBe(
      'A level, not an exact amount.',
    )

    expect(normalizeTreatmentOverride(count, '   ')).toBeNull()
    expect(normalizeTreatmentOverride(count, `  ${defaultTreatment(count)}  `)).toBeNull()
    count.treatOverride = normalizeTreatmentOverride(count, '  Read this my way.  ')
    expect(count.treatOverride).toBe('  Read this my way.  ')
    expect(treatment(count)).toBe('Read this my way.')
  })

  it('ports snapping, named stops, frame filling, and escaping exactly', () => {
    expect(snap(61, 4)).toBe(50)
    expect(snap(61, 0)).toBe(61)
    expect(snap(120, 0)).toBe(100)
    expect(spoken(50, 4, ['ZERO', 'LOW', 'MID', 'HIGH', 'MAX'])).toBe('mid')
    expect(spoken(50, 4, ['ZERO', 'MID', 'MAX'])).toBe('50%')
    expect(spoken(25, 4, ['', '', '', '', ''])).toBe('25%')

    expect(say('Use <{value}> & {value}.', 'IGNORED', 'A&B')).toEqual({
      text: 'Use <A&B> & A&B.',
      html: 'Use &lt;<b>A&amp;B</b>&gt; &amp; <b>A&amp;B</b>.',
    })
    expect(say('Keep it', 'LOUD & SOFT', '50%')).toEqual({
      text: 'LOUD & SOFT (50%): Keep it',
      html: 'LOUD &amp; SOFT (<b>50%</b>): Keep it',
    })
    expect(say('', 'LOUD & SOFT', '50%')).toEqual({
      text: 'LOUD & SOFT: 50%.',
      html: 'LOUD &amp; SOFT: <b>50%</b>.',
    })
  })

  it('preserves the prototype differences between select, switch, mixer, and order frames', () => {
    const select = createSeedMod('select')
    select.state.options[0].frame = '\n  raw <prompt>  '
    expect(readModContext(select).sentences[0]).toEqual({
      text: 'raw <prompt>',
      html: 'raw &lt;prompt&gt;',
    })
    expect(select.state.options[0].frame).toBe('\n  raw <prompt>  ')

    const switches = createSeedMod('switch')
    switches.state.items[0].frame = '  trimmed  '
    expect(readModContext(switches).sentences[0]).toEqual({ text: 'trimmed', html: 'trimmed' })

    const mixer = createSeedMod('mixer')
    mixer.state.items[0].frame = 'only clarity'
    expect(readModContext(mixer).sentences[0].text).toBe(
      'MIXER: only clarity, 32% DEPTH and 18% BREVITY.',
    )

    const order = createSeedMod('order')
    order.state.items[0].frame = '{value}'
    expect(readModContext(order).sentences[0]).toEqual({
      text: 'PRIORITIES: {value}, then DEPTH, then BREVITY.',
      html: 'PRIORITIES: <b>{value}, then DEPTH, then BREVITY</b>.',
    })
  })
})

type FieldRow = Pick<PromptField, 'key' | 'automatic' | 'frame' | 'policy' | 'value' | 'muted'>

const EXPECTED_FIELDS: Record<ModKind, FieldRow[]> = {
  slider: [
    { key: 'frame:slider-item-0', automatic: 'WARMTH: {value}.', frame: '', policy: 'append', value: '62 out of 100', muted: false },
    { key: 'frame:slider-item-1', automatic: 'FORMALITY: {value}.', frame: '', policy: 'append', value: '35 out of 100', muted: false },
  ],
  dial: [
    { key: 'frame:dial-item-0', automatic: 'DETAIL: {value}.', frame: '', policy: 'append', value: '40 out of 100', muted: false },
    { key: 'frame:dial-item-1', automatic: 'HUMOR: {value}.', frame: '', policy: 'append', value: '20 out of 100', muted: false },
    { key: 'frame:dial-item-2', automatic: 'PACE: {value}.', frame: '', policy: 'append', value: '70 out of 100', muted: false },
  ],
  count: [
    {
      key: 'frame:count-item-0',
      automatic: 'WORKED EXAMPLES: {value}.',
      frame: '',
      policy: 'append',
      value: '2',
      muted: false,
    },
    {
      key: 'frame:count-item-1',
      automatic: 'COUNTERPOINTS: {value}.',
      frame: '',
      policy: 'append',
      value: '1',
      muted: false,
    },
  ],
  filter: [{
    key: 'frame:filter-lane-0',
    automatic: 'LENGTH: {value}.',
    frame: '',
    policy: 'append',
    value: 'no more than a section',
    muted: false,
  }],
  pad: [
    {
      key: 'frame:pad-axis-0',
      automatic: 'WARMTH: {value}.',
      frame: '',
      policy: 'append',
      value: '62% of the way from COOL to WARM',
      muted: false,
    },
    {
      key: 'frame:pad-axis-1',
      automatic: 'DEPTH: {value}.',
      frame: '',
      policy: 'append',
      value: '38% of the way from BRIEF to THOROUGH',
      muted: false,
    },
  ],
  switch: [
    {
      key: 'frame:switch-item-0',
      automatic: 'CITE SOURCES.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: false,
    },
    {
      key: 'frame:switch-item-1',
      automatic: 'END WITH A SUMMARY.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: false,
    },
    {
      key: 'frame:switch-item-2',
      automatic: 'ALLOW JARGON.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: true,
    },
  ],
  select: [
    {
      key: 'frame:select-option-0',
      automatic: 'AUDIENCE: FOUNDER.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: false,
    },
    {
      key: 'frame:select-option-1',
      automatic: 'AUDIENCE: TEAMMATE.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: true,
    },
    {
      key: 'frame:select-option-2',
      automatic: 'AUDIENCE: CLIENT.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: true,
    },
    { key: 'frame:select-option-3', automatic: 'AUDIENCE: PUBLIC.', frame: '', policy: 'plain', value: '', muted: true },
  ],
  order: [
    {
      key: 'order-frame',
      automatic: 'PRIORITIES: {value}.',
      frame: '',
      policy: 'append',
      value: 'CLARITY, then DEPTH, then BREVITY',
      muted: false,
    },
    { key: 'frame:order-item-0', automatic: 'CLARITY', frame: '', policy: 'plain', value: '', muted: false },
    { key: 'frame:order-item-1', automatic: 'DEPTH', frame: '', policy: 'plain', value: '', muted: false },
    { key: 'frame:order-item-2', automatic: 'BREVITY', frame: '', policy: 'plain', value: '', muted: false },
  ],
  mixer: [
    {
      key: 'mixer-frame',
      automatic: 'MIXER: {value}.',
      frame: '',
      policy: 'append',
      value: '50% CLARITY, 32% DEPTH and 18% BREVITY',
      muted: false,
    },
    { key: 'frame:mixer-item-0', automatic: '{value} CLARITY', frame: '', policy: 'optional', value: '50%', muted: false },
    { key: 'frame:mixer-item-1', automatic: '{value} DEPTH', frame: '', policy: 'optional', value: '32%', muted: false },
    { key: 'frame:mixer-item-2', automatic: '{value} BREVITY', frame: '', policy: 'optional', value: '18%', muted: false },
  ],
  radar: [
    { key: 'frame:radar-axis-0', automatic: 'WARMTH {value}', frame: '', policy: 'optional', value: '70 out of 100', muted: false },
    { key: 'frame:radar-axis-1', automatic: 'DETAIL {value}', frame: '', policy: 'optional', value: '50 out of 100', muted: false },
    { key: 'frame:radar-axis-2', automatic: 'PACE {value}', frame: '', policy: 'optional', value: '40 out of 100', muted: false },
    { key: 'frame:radar-axis-3', automatic: 'FORMALITY {value}', frame: '', policy: 'optional', value: '60 out of 100', muted: false },
    { key: 'frame:radar-axis-4', automatic: 'CONFIDENCE {value}', frame: '', policy: 'optional', value: '80 out of 100', muted: false },
  ],
  matrix: [],
}

describe('prompt fields for Mod settings', () => {
  it('projects the exact fields, policies and values for all eleven seed kinds', () => {
    for (const kind of MOD_KIND_ORDER) {
      const mod = seed(kind)
      expect(promptFields(mod)).toEqual(EXPECTED_FIELDS[kind])
    }
  })

  it('never mutates its input and never contains the slot spelling in a value', () => {
    for (const kind of MOD_KIND_ORDER) {
      const mod = seed(kind)
      const before = cloneDetached(mod)
      const fields = promptFields(mod)
      expect(mod).toEqual(before)
      for (const field of fields) {
        expect(field.value).not.toContain(VALUE_SLOT)
        expect(field.automatic).not.toContain(EM_DASH)
      }
    }
  })

  it('settles each speaking field to the compiler sentence it feeds', () => {
    const perPart: ModKind[] = ['slider', 'dial', 'count', 'filter', 'pad']
    for (const kind of perPart) {
      const mod = seed(kind)
      expect(promptFields(mod).map(settled)).toEqual(
        readModContext(mod).sentences.map((sentence) => sentence.text),
      )
    }

    const switches = seed('switch')
    const switchFields = promptFields(switches)
    expect(settled(switchFields[0])).toBe(readModContext(switches).sentences[0].text)
    expect(settled(switchFields[1])).toBe(readModContext(switches).sentences[1].text)

    const select = seed('select')
    expect(settled(promptFields(select)[0])).toBe(readModContext(select).sentences[0].text)

    for (const kind of ['order', 'mixer'] as const) {
      const mod = seed(kind)
      expect(settled(promptFields(mod)[0])).toBe(readModContext(mod).sentences[0].text)
    }

    const radar = seed('radar')
    const phrases = promptFields(radar).map(settled).join(', ')
    expect(readModContext(radar).sentences[0].text).toBe(`TONE OF VOICE: ${phrases}.`)
    expect(readModContext(radar).sentences[0].text.startsWith('TONE OF VOICE: WARMTH 70 out of 100, DETAIL 50 out of 100')).toBe(true)
  })

  it('puts the name and value once before a custom prompt with no slot', () => {
    const slider = seed('slider')
    slider.state.items[0].frame = 'Keep it warm'
    const [field] = promptFields(slider)
    expect(field.frame).toBe('Keep it warm')
    expect(settled(field)).toBe('(62 out of 100): Keep it warm')
    expect(readModContext(slider).sentences[0]).toEqual({
      text: 'WARMTH (62 out of 100): Keep it warm',
      html: 'WARMTH (<b>62 out of 100</b>): Keep it warm',
    })

    slider.state.items[0].frame = 'Keep 62% warm'
    expect(readModContext(slider).sentences[0].text).toBe('WARMTH (62 out of 100): Keep 62% warm')
  })

  it('fills every repeated slot, in frames and in optional phrases', () => {
    const slider = seed('slider')
    slider.state.items[0].frame = '{value}{value} and {value}.'
    expect(readModContext(slider).sentences[0]).toEqual({
      text: '62%62% and 62%.',
      html: '<b>62%</b><b>62%</b> and <b>62%</b>.',
    })

    const mixer = seed('mixer')
    mixer.state.items[1].frame = '  {value} depth, {value} again  '
    expect(readModContext(mixer).sentences[0].text).toBe(
      'MIXER: 50% CLARITY, 32% depth, 32% again and 18% BREVITY.',
    )
  })

  it('keeps raw unescaped values in fields and escapes only in generator markup', () => {
    const slider = seed('slider')
    slider.state.steps = 2
    slider.state.stops = ['A<B', 'C&D', 'E>F']
    slider.state.items[0].v = 50
    slider.state.items[0].frame = 'Use <{value}> & more.'
    const [field] = promptFields(slider)
    expect(field.value).toBe('C&D (step 2 of 3, from A<B to E>F)')
    expect(field.frame).toBe('Use <{value}> & more.')
    expect(readModContext(slider).sentences[0]).toEqual({
      text: 'Use <C&D (step 2 of 3, from A<B to E>F)> & more.',
      html: 'Use &lt;<b>C&amp;D (step 2 of 3, from A&lt;B to E&gt;F)</b>&gt; &amp; more.',
    })
  })

  it('formats Count values by mode and Pad values by its named ends', () => {
    const count = seed('count')
    count.state.mode = 'percent'
    expect(promptFields(count).map((field) => field.value)).toEqual(['50%', '25%'])
    count.state.mode = 'ratio'
    expect(promptFields(count).map((field) => field.value)).toEqual(['2 out of 4', '1 out of 4'])

    const pad = seed('pad')
    pad.state.axes.x.hi = ''
    pad.state.v.x = 61.6
    expect(promptFields(pad)[0].value).toBe('38% of the way toward COOL')
    pad.state.axes.x.lo = ''
    expect(promptFields(pad)[0].value).toBe('62 out of 100')
    pad.state.axes.x.hi = 'WARM'
    expect(promptFields(pad)[0].value).toBe('62% of the way toward WARM')
    expect(promptFields(pad)[1].value).toBe('38% of the way from BRIEF to THOROUGH')
  })

  it('lists Order parts in visual order after the overall field', () => {
    const order = seed('order')
    order.state.perm = [2, 0, 1]
    const fields = promptFields(order)
    expect(fields.map((field) => field.key)).toEqual([
      'order-frame',
      'frame:order-item-2',
      'frame:order-item-0',
      'frame:order-item-1',
    ])
    expect(fields[0].value).toBe('BREVITY, then CLARITY, then DEPTH')

    order.state.items[0].frame = 'deep {value} rigor'
    expect(promptFields(order)[0].value).toBe('BREVITY, then deep {value} rigor, then DEPTH')
  })

  it('composes Mixer and Radar phrases from optional fields', () => {
    const mixer = seed('mixer')
    mixer.state.items[1].frame = 'deep cuts'
    expect(readModContext(mixer).sentences[0].text).toBe('MIXER: 50% CLARITY, deep cuts and 18% BREVITY.')
    mixer.state.items[1].frame = ''
    expect(readModContext(mixer).sentences[0].text).toBe('MIXER: 50% CLARITY, 32% DEPTH and 18% BREVITY.')

    mixer.state.items = [
      { id: 'a', label: 'ALPHA', v: 25.4, frame: '' },
      { id: 'b', label: 'BETA', v: 49.2, frame: '' },
      { id: 'c', label: 'GAMMA', v: 25.4, frame: '' },
    ]
    expect(readModContext(mixer).sentences[0].text).toBe('MIXER: 49% BETA, 26% ALPHA and 25% GAMMA.')
    expect(mixer.state.items.map((item) => item.id)).toEqual(['a', 'b', 'c'])
    expect(promptFields(mixer).map((field) => field.key)).toEqual([
      'mixer-frame',
      'frame:a',
      'frame:b',
      'frame:c',
    ])

    const radar = seed('radar')
    radar.state.axes[2].frame = 'a brisk {value} pace'
    expect(readModContext(radar).sentences[0].text).toBe(
      'TONE OF VOICE: WARMTH 70 out of 100, DETAIL 50 out of 100, a brisk 40% pace, FORMALITY 60 out of 100, CONFIDENCE 80 out of 100.',
    )
    radar.state.axes[2].frame = 'unhurried'
    expect(readModContext(radar).sentences[0].text).toBe(
      'TONE OF VOICE: WARMTH 70 out of 100, DETAIL 50 out of 100, unhurried, FORMALITY 60 out of 100, CONFIDENCE 80 out of 100.',
    )
    expect(promptFields(radar)[2]).toMatchObject({ frame: 'unhurried', value: '40 out of 100', policy: 'optional' })
    delete radar.state.axes[3].frame
    expect(promptFields(radar)[3].frame).toBe('')
  })

  it('keeps silent fallbacks out of editable fields', () => {
    const switches = seed('switch')
    const offField = promptFields(switches)[2]
    expect(offField.frame).not.toContain('says nothing')
    expect(offField.automatic).toBe('ALLOW JARGON.')

    const select = seed('select')
    select.state.picked = 3
    const fields = promptFields(select)
    expect(fields.map((field) => field.muted)).toEqual([true, true, true, false])
    expect(fields[3].frame).toBe('')
    expect(readModContext(select).sentences).toEqual([{
      text: 'AUDIENCE: PUBLIC.',
      html: 'AUDIENCE: PUBLIC.',
    }])

    const matrix = seed('matrix')
    matrix.state.cells = [[0, 0, 0], [0, 0, 0]]
    expect(promptFields(matrix)).toEqual([])
  })

  it('writes every default treatment without an em dash', () => {
    for (const kind of MOD_KIND_ORDER) {
      const mod: Mod = seed(kind)
      expect(defaultTreatment(mod)).not.toContain(EM_DASH)
      expect(treatment(mod)).not.toContain(EM_DASH)
    }
    const count = seed('count')
    for (const mode of ['number', 'percent', 'ratio'] as const) {
      count.state.mode = mode
      expect(defaultTreatment(count)).not.toContain(EM_DASH)
    }
  })
})

describe('list sentences for Order, Mixer and Radar', () => {
  it('drops a phrase\'s own closing punctuation inside the joined sentence', () => {
    const order = createSeedMod('order')
    order.state.items[0].frame = 'Be brief.'
    order.state.items[2].frame = 'end with a summary;'
    expect(readModContext(order).sentences[0].text).toBe(
      'PRIORITIES: Be brief, then DEPTH, then end with a summary.',
    )
    order.state.items[0].frame = ' . '
    expect(readModContext(order).sentences[0].text.startsWith('PRIORITIES: CLARITY, then')).toBe(true)

    const mixer = createSeedMod('mixer')
    mixer.state.items[0].frame = '{value} clear prose.'
    expect(readModContext(mixer).sentences[0].text).toBe(
      'MIXER: 50% clear prose, 32% DEPTH and 18% BREVITY.',
    )

    const radar = createSeedMod('radar')
    radar.state.axes[4].frame = 'sure of itself at {value}.'
    expect(readModContext(radar).sentences[0].text.endsWith('sure of itself at 80%.')).toBe(true)
  })

  it('reads whole Mixer shares that always add up to 100', () => {
    const mixer = createSeedMod('mixer')
    mixer.state.items.forEach((item) => { item.v = 100 / 3 })
    expect(readModContext(mixer).sentences[0].text).toBe(
      'MIXER: 34% CLARITY, 33% DEPTH and 33% BREVITY.',
    )
    expect(mixerPercents(mixer.state.items)).toEqual([34, 33, 33])
    expect(mixerPercents([{ v: 37.5 }, { v: 24 }, { v: 13.5 }, { v: 25 }])).toEqual([38, 24, 13, 25])
    for (const shares of [[16.6, 16.7, 16.7, 16.6, 16.7, 16.7], [0, 0, 100], [99.5, 0.5]]) {
      expect(mixerPercents(shares.map((v) => ({ v }))).reduce((sum, value) => sum + value, 0)).toBe(100)
    }
    const fields = promptFields(mixer)
    expect(fields.slice(1).map(({ value }) => value)).toEqual(['34%', '33%', '33%'])
  })

  it('names an untitled whole-Mod sentence instead of opening with a bare colon', () => {
    const opening = (kind: ModKind) => {
      const mod = createSeedMod(kind)
      mod.title = '   '
      return readModContext(mod).sentences[0].text
    }
    expect(opening('order')).toBe('Priorities: CLARITY, then DEPTH, then BREVITY.')
    expect(opening('mixer')).toBe('Blend 50% CLARITY, 32% DEPTH and 18% BREVITY.')
    expect(opening('select')).toBe('FOUNDER.')
    const radar = createSeedMod('radar')
    radar.title = '   '
    expect(readModContext(radar).sentences[0].text.startsWith('Profile: WARMTH 70 out of 100')).toBe(true)
  })
})

function labelledParts(mod: Mod): Array<{ id: string; label: string; frame?: string }> {
  switch (mod.kind) {
    case 'select': return mod.state.options
    case 'filter': return mod.state.lanes
    case 'radar': return mod.state.axes
    case 'pad': return [mod.state.axes.x, mod.state.axes.y]
    case 'matrix': return [...mod.state.rows, ...mod.state.cols]
    default: return mod.state.items
  }
}

const spokenText = (mod: Mod) => readModContext(mod).sentences.map(({ text }) => text).join('\n').toLowerCase()

describe('untouched prompts follow their labels', () => {
  it.each(MOD_KIND_ORDER)('%s speaks a new label at once and drops the old one', (kind) => {
    const count = labelledParts(seed(kind)).length
    for (let index = 0; index < count; index += 1) {
      const mod: Mod = seed(kind)
      if (mod.kind === 'switch') mod.state.items.forEach((item) => { item.on = true })
      if (mod.kind === 'select') mod.state.picked = index
      if (mod.kind === 'matrix') mod.state.cells = mod.state.cells.map((row) => row.map(() => 1))
      const part = labelledParts(mod)[index]
      const old = part.label.toLowerCase()
      expect(spokenText(mod)).toContain(old)
      renameModPart(mod, part, 'WORDS PER REPLY')
      expect(spokenText(mod)).toContain('words per reply')
      expect(spokenText(mod)).not.toContain(old)
    }
  })

  it.each(['mixer', 'order', 'radar', 'select'] as const)('%s speaks its title in the whole-Mod prompt', (kind) => {
    const mod: Mod = seed(kind)
    mod.title = 'WHAT MATTERS'
    expect(readModContext(mod).sentences[0].text.startsWith('WHAT MATTERS: ')).toBe(true)
  })

  it('stores no prompt wording in any seed', () => {
    for (const kind of MOD_KIND_ORDER) {
      for (const field of promptFields(seed(kind))) expect(field.frame).toBe('')
    }
  })

  it('keeps a written prompt exactly as written through a rename', () => {
    const count = seed('count')
    count.state.items[0].frame = 'Show {value} demos, with code.'
    renameModPart(count, count.state.items[0], 'SAMPLES')
    expect(count.state.items[0]).toMatchObject({ label: 'SAMPLES', frame: 'Show {value} demos, with code.' })
    expect(readModContext(count).sentences[0].text).toBe('Show 2 demos, with code.')
  })

  it('clears stored wording that only repeats the old label default', () => {
    const slider = seed('slider')
    slider.state.items[0].frame = ' Warmth: {value}. '
    renameModPart(slider, slider.state.items[0], 'TONE')
    expect(slider.state.items[0].frame).toBe('')
    expect(readModContext(slider).sentences[0].text).toBe('TONE: 62 out of 100.')
  })

  it('keeps a written Mixer channel phrase that reads like the old Mixer sentence', () => {
    const mixer = seed('mixer')
    mixer.state.items[0].frame = 'Blend {value}.'
    renameModPart(mixer, mixer.state.items[0], 'FOCUS')
    expect(mixer.state.items[0]).toMatchObject({ label: 'FOCUS', frame: 'Blend {value}.' })
  })

  it('reads well around labels that carry their own punctuation or a slot', () => {
    const select = seed('select')
    select.title = 'WHO IS IT FOR?'
    expect(readModContext(select).sentences[0].text).toBe('WHO IS IT FOR? FOUNDER.')
    select.title = 'AUDIENCE: '
    expect(readModContext(select).sentences[0].text).toBe('AUDIENCE: FOUNDER.')

    const toggles = seed('switch')
    toggles.state.items[0].label = 'BE BRIEF.'
    expect(readModContext(toggles).sentences[0].text).toBe('BE BRIEF.')

    const mixer = seed('mixer')
    mixer.title = '{VALUE} MIX'
    expect(readModContext(mixer).sentences[0].text)
      .toBe('value MIX: 50% CLARITY, 32% DEPTH and 18% BREVITY.')
  })
})

describe('starter prompts stored by older builds', () => {
  const STORED: Array<[ModKind, string, string]> = [
    ['filter', 'LENGTH', 'Keep the whole answer to {value}.'],
    ['count', 'WORKED EXAMPLES', 'Include {value} worked examples.'],
    ['count', 'COUNTERPOINTS', 'Raise {value} counterpoint(s).'],
    ['switch', 'CITE SOURCES', 'Cite sources for every claim.'],
    ['switch', 'SUMMARY AT THE END', 'End with a three-line summary.'],
    ['switch', 'JARGON', 'Technical jargon is fine, the reader is an expert.'],
    ['select', 'FOUNDER', 'Write for a founder: outcomes first, no hand-holding.'],
    ['select', 'TEAMMATE', 'Write for a teammate: shared context, skip the basics.'],
    ['select', 'CLIENT', 'Write for a client: warm, unhurried, build trust.'],
  ]

  it.each(STORED)('%s %s keeps its wording until renamed, then follows the label', (kind, label, frame) => {
    const mod: Mod = seed(kind)
    const part = labelledParts(mod)[0]
    if (mod.kind === 'switch') mod.state.items[0].on = true
    part.label = label
    part.frame = frame
    const field = () => promptFields(mod)[0]
    expect(field().frame).toBe(frame)
    expect(spokenText(mod)).toContain(settled(field()).toLowerCase())

    part.label = 'REPLY LENGTH OF WORDS'
    const before = cloneDetached(mod)
    expect(field().frame).toBe('')
    expect(spokenText(mod)).toContain('reply length of words')
    expect(mod).toEqual(before)

    part.label = label
    renameModPart(mod, part, 'REPLY LENGTH OF WORDS')
    expect(part.frame).toBe('')
  })

  it('keeps the stored Mixer sentence until the Mod is retitled', () => {
    const mixer = seed('mixer')
    mixer.state.frame = 'Blend {value}.'
    expect(readModContext(mixer).sentences[0].text).toBe('Blend 50% CLARITY, 32% DEPTH and 18% BREVITY.')
    mixer.title = 'TONE MIX'
    expect(readModContext(mixer).sentences[0].text).toBe('TONE MIX: 50% CLARITY, 32% DEPTH and 18% BREVITY.')
    expect(promptFields(mixer)[0]).toMatchObject({ frame: '', automatic: 'TONE MIX: {value}.' })
  })
})

describe('user edits that change what a Mod means', () => {
  const texts = (mod: Mod) => sentSentences(readModContext(mod)).map(({ text }) => text)

  it('keeps the scale in the line when steps are named, partly named or unnamed', () => {
    const slider = seed('slider')
    slider.state.steps = 4
    slider.state.items = [{ id: 'a', label: 'WARMTH', v: 50, frame: '' }]
    slider.state.stops = ['ice cold', 'cool', 'balmy', 'warm', 'blazing']
    expect(texts(slider)).toEqual(['WARMTH: balmy, step 3 of 5, from ice cold to blazing.'])
    slider.state.stops = ['ice cold', '', '', '', 'blazing']
    expect(texts(slider)).toEqual(['WARMTH: step 3 of 5, from ice cold to blazing.'])
    slider.state.stops = ['', '', 'balmy', '', '']
    expect(texts(slider)).toEqual(['WARMTH: balmy, step 3 of 5.'])
    slider.state.stops = ['', '', '', '', '']
    expect(texts(slider)).toEqual(['WARMTH: 50 out of 100.'])
  })

  it('reads the same line under a custom guide', () => {
    const slider = seed('slider')
    slider.treatOverride = 'Follow my mood.'
    expect(readModContext(slider)).toMatchObject({ treatment: 'Follow my mood.' })
    expect(texts(slider)[0]).toBe('WARMTH: 62 out of 100.')
  })

  it('keeps names exactly as the user typed them', () => {
    const select = seed('select')
    select.title = 'Language'
    select.state.options[0].label = 'UK English'
    expect(texts(select)).toEqual(['Language: UK English.'])
  })

  it('gives unnamed limits a scale', () => {
    const filter = seed('filter')
    filter.state.steps = 0
    filter.state.stops = []
    filter.state.lanes[0].label = 'BUDGET'
    expect(texts(filter)).toEqual(['BUDGET: no more than 50 out of 100.'])
  })

  it('sends a renamed lowest Matrix level and every other level', () => {
    const matrix = seed('matrix')
    matrix.state.stepNames = ['skip', 'light', 'heavy']
    expect(texts(matrix)).toEqual([
      'WARMTH: INTRO heavy, BODY skip, CLOSE light.',
      'DETAIL: INTRO skip, BODY light, CLOSE skip.',
    ])
    matrix.state.cells = [[0, 0, 0], [0, 0, 0]]
    expect(texts(matrix)).toHaveLength(2)
    matrix.state.stepNames = []
    expect(texts(matrix)).toEqual([])
  })

  it.each(MOD_KIND_ORDER.filter((kind) => kind !== 'pad'))('%s holds back a new part until it has a name', (kind) => {
    const mod: Mod = seed(kind)
    if (mod.kind === 'switch') mod.state.items.forEach((item) => { item.on = true })
    const before = texts(mod)
    expect(growMod(mod, { createId: () => 'grown' })).toBe(true)
    const part = labelledParts(mod).find(({ id }) => id === 'grown')!
    if (mod.kind === 'switch') mod.state.items.forEach((item) => { item.on = true })
    if (mod.kind === 'select') mod.state.picked = mod.state.options.length - 1
    expect(texts(mod)).toEqual(mod.kind === 'select' ? [] : before)
    expect(readModContext(mod).sentences).toContainEqual(silent(`${part.label} is not sent until you name it.`))
    renameModPart(mod, part, 'Candour')
    expect(texts(mod).join(' ')).toContain('Candour')
  })

  it('stays fast on a very long run of spaces in a part', () => {
    const long = `A${' '.repeat(60_000)}B`
    const select = seed('select')
    select.state.options[select.state.picked]!.label = `${long} : `
    const order = seed('order')
    order.state.items.forEach((item) => { item.frame = `${long} .` })
    const started = performance.now()
    expect(texts(select)[0]).toContain(`${long}.`)
    expect(texts(order)[0]).toContain(`${long}, then `)
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('sends a new part that has a prompt but no name', () => {
    const slider = seed('slider')
    growMod(slider, { createId: () => 'grown' })
    slider.state.items[2].frame = 'Sound like a neighbour.'
    expect(texts(slider)[2]).toBe('SLIDER 3 (50 out of 100): Sound like a neighbour.')
  })
})
