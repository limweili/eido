import { describe, expect, it } from 'vitest'
import {
  MOD_KIND_ORDER,
  createSeedMod,
  defaultTreatment,
  mixerPercents,
  VALUE_SLOT,
  cloneDetached,
  normalizeTreatmentOverride,
  promptFields,
  readModContext,
  renameModPart,
  say,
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
  return field.policy === 'append' ? `${template} ${field.value}` : template
}

const TREATMENTS: Record<ModKind, string> = {
  slider: 'Each value runs 0 to 100. 0 means not at all, 100 means as much as possible.',
  dial: 'Each value runs 0 to 100. 0 means not at all, 100 means as much as possible.',
  count: 'Each count is an exact number. Include exactly that many.',
  switch: 'Only statements switched on apply. Off means left out on purpose, do not infer it.',
  pad: 'One position on two axes. Each axis runs 0 to 100 between its two named ends. Read both axes together.',
  select: 'One option is picked at a time. Follow its prompt and ignore the rest.',
  order: 'The list is a ranking. Earlier entries outweigh later ones when they conflict.',
  filter: 'Each limit is a hard boundary, not a target. Stay inside it.',
  mixer: 'The channels are one mix. Shares sum to 100% and set proportion, not order.',
  radar: 'Each axis is a value out of 100, from 0 (not at all) to 100 (as strong as it goes). Read the axes together as one profile.',
  matrix: 'Each value applies only where it is named. Anything unmentioned is left out on purpose. Do not fill it in.',
}

const SENTENCES: Record<ModKind, ModSentence[]> = {
  mixer: [{
    text: 'Mixer: blend 50% clarity, 32% depth and 18% brevity.',
    html: 'Mixer: blend <b>50% clarity, 32% depth and 18% brevity</b>.',
  }],
  filter: [{
    text: 'Length: no more than a section.',
    html: 'Length: <b>no more than a section</b>.',
  }],
  slider: [
    { text: 'Warmth: 62%.', html: 'Warmth: <b>62%</b>.' },
    { text: 'Formality: 35%.', html: 'Formality: <b>35%</b>.' },
  ],
  dial: [
    { text: 'Detail: 40%.', html: 'Detail: <b>40%</b>.' },
    { text: 'Humor: 20%.', html: 'Humor: <b>20%</b>.' },
    { text: 'Pace: 70%.', html: 'Pace: <b>70%</b>.' },
  ],
  count: [
    { text: 'Worked examples: 2.', html: 'Worked examples: <b>2</b>.' },
    { text: 'Counterpoints: 1.', html: 'Counterpoints: <b>1</b>.' },
  ],
  switch: [
    { text: 'Cite sources.', html: 'Cite sources.' },
    { text: 'End with a summary.', html: 'End with a summary.' },
    { text: 'allow jargon is off, says nothing.', html: 'allow jargon is off, says nothing.', mute: true },
  ],
  pad: [
    {
      text: 'Warmth: 62% of the way from cool to warm.',
      html: 'Warmth: <b>62% of the way from cool to warm</b>.',
    },
    {
      text: 'Depth: 38% of the way from brief to thorough.',
      html: 'Depth: <b>38% of the way from brief to thorough</b>.',
    },
  ],
  select: [{
    text: 'Audience: founder.',
    html: 'Audience: founder.',
  }],
  order: [{
    text: 'Priorities: clarity, then depth, then brevity.',
    html: 'Priorities: <b>clarity, then depth, then brevity</b>.',
  }],
  radar: [{
    text: 'Tone of voice: warmth 70%, detail 50%, pace 40%, formality 60%, confidence 80%.',
    html: 'Tone of voice: <b>warmth 70%, detail 50%, pace 40%, formality 60%, confidence 80%</b>.',
  }],
  matrix: [
    { text: 'Warmth: intro strongly, close lightly.', html: 'Warmth: <b>intro strongly, close lightly</b>.' },
    { text: 'Detail: body lightly.', html: 'Detail: <b>body lightly</b>.' },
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
    expect(readModContext(switches).sentences[2]).toEqual({
      text: 'allow jargon is off, says nothing.',
      html: 'allow jargon is off, says nothing.',
      mute: true,
    })

    const matrix = createSeedMod('matrix')
    matrix.state.cells = matrix.state.cells.map((row) => row.map(() => 0))
    expect(readModContext(matrix).sentences).toEqual([{
      text: 'every cell is empty, says nothing.',
      html: 'every cell is empty, says nothing.',
      mute: true,
    }])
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
    expect(readModContext(slider).sentences[0].text).toBe('Vibe: hot.')
    expect(defaultTreatment(slider)).toBe(TREATMENTS.slider)

    const pad = createSeedMod('pad')
    pad.state.axes.x.lo = 'STILL'
    pad.state.axes.x.hi = 'ELECTRIC'
    expect(readModContext(pad).sentences[0].text).toBe(
      'Warmth: 62% of the way from still to electric.',
    )

    const select = createSeedMod('select')
    select.state.picked = 3
    select.state.options[3].label = 'EVERYONE'
    expect(readModContext(select).sentences[0].text).toBe('Audience: everyone.')
  })

  it('keeps treatment defaults live and stores only genuine raw overrides', () => {
    const count = createSeedMod('count')
    expect(defaultTreatment(count)).toBe(TREATMENTS.count)
    count.state.mode = 'percent'
    expect(defaultTreatment(count)).toBe(
      'Each value is a percentage. 0% means none, 100% means as many as fits.',
    )
    count.state.mode = 'ratio'
    count.state.steps = 7
    expect(defaultTreatment(count)).toBe(
      'Each value is a proportion out of 7. Read it as a share, not an exact count.',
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
    expect(say('Keep it', 'IGNORED', '50%')).toEqual({
      text: 'Keep it 50%',
      html: 'Keep it <b>50%</b>',
    })
    expect(say('', 'LOUD & SOFT', '50%')).toEqual({
      text: 'Loud & soft: 50%.',
      html: 'Loud &amp; soft: <b>50%</b>.',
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
      'Mixer: blend only clarity, 32% depth and 18% brevity.',
    )

    const order = createSeedMod('order')
    order.state.items[0].frame = '{value}'
    expect(readModContext(order).sentences[0]).toEqual({
      text: 'Priorities: {value}, then depth, then brevity.',
      html: 'Priorities: <b>{value}, then depth, then brevity</b>.',
    })
  })
})

type FieldRow = Pick<PromptField, 'key' | 'automatic' | 'frame' | 'policy' | 'value' | 'muted'>

const EXPECTED_FIELDS: Record<ModKind, FieldRow[]> = {
  slider: [
    { key: 'frame:slider-item-0', automatic: 'Warmth: {value}.', frame: '', policy: 'append', value: '62%', muted: false },
    { key: 'frame:slider-item-1', automatic: 'Formality: {value}.', frame: '', policy: 'append', value: '35%', muted: false },
  ],
  dial: [
    { key: 'frame:dial-item-0', automatic: 'Detail: {value}.', frame: '', policy: 'append', value: '40%', muted: false },
    { key: 'frame:dial-item-1', automatic: 'Humor: {value}.', frame: '', policy: 'append', value: '20%', muted: false },
    { key: 'frame:dial-item-2', automatic: 'Pace: {value}.', frame: '', policy: 'append', value: '70%', muted: false },
  ],
  count: [
    {
      key: 'frame:count-item-0',
      automatic: 'Worked examples: {value}.',
      frame: '',
      policy: 'append',
      value: '2',
      muted: false,
    },
    {
      key: 'frame:count-item-1',
      automatic: 'Counterpoints: {value}.',
      frame: '',
      policy: 'append',
      value: '1',
      muted: false,
    },
  ],
  filter: [{
    key: 'frame:filter-lane-0',
    automatic: 'Length: {value}.',
    frame: '',
    policy: 'append',
    value: 'no more than a section',
    muted: false,
  }],
  pad: [
    {
      key: 'frame:pad-axis-0',
      automatic: 'Warmth: {value}.',
      frame: '',
      policy: 'append',
      value: '62% of the way from cool to warm',
      muted: false,
    },
    {
      key: 'frame:pad-axis-1',
      automatic: 'Depth: {value}.',
      frame: '',
      policy: 'append',
      value: '38% of the way from brief to thorough',
      muted: false,
    },
  ],
  switch: [
    {
      key: 'frame:switch-item-0',
      automatic: 'Cite sources.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: false,
    },
    {
      key: 'frame:switch-item-1',
      automatic: 'End with a summary.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: false,
    },
    {
      key: 'frame:switch-item-2',
      automatic: 'Allow jargon.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: true,
    },
  ],
  select: [
    {
      key: 'frame:select-option-0',
      automatic: 'Audience: founder.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: false,
    },
    {
      key: 'frame:select-option-1',
      automatic: 'Audience: teammate.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: true,
    },
    {
      key: 'frame:select-option-2',
      automatic: 'Audience: client.',
      frame: '',
      policy: 'plain',
      value: '',
      muted: true,
    },
    { key: 'frame:select-option-3', automatic: 'Audience: public.', frame: '', policy: 'plain', value: '', muted: true },
  ],
  order: [
    {
      key: 'order-frame',
      automatic: 'Priorities: {value}.',
      frame: '',
      policy: 'append',
      value: 'clarity, then depth, then brevity',
      muted: false,
    },
    { key: 'frame:order-item-0', automatic: 'clarity', frame: '', policy: 'plain', value: '', muted: false },
    { key: 'frame:order-item-1', automatic: 'depth', frame: '', policy: 'plain', value: '', muted: false },
    { key: 'frame:order-item-2', automatic: 'brevity', frame: '', policy: 'plain', value: '', muted: false },
  ],
  mixer: [
    {
      key: 'mixer-frame',
      automatic: 'Mixer: blend {value}.',
      frame: '',
      policy: 'append',
      value: '50% clarity, 32% depth and 18% brevity',
      muted: false,
    },
    { key: 'frame:mixer-item-0', automatic: '{value} clarity', frame: '', policy: 'optional', value: '50%', muted: false },
    { key: 'frame:mixer-item-1', automatic: '{value} depth', frame: '', policy: 'optional', value: '32%', muted: false },
    { key: 'frame:mixer-item-2', automatic: '{value} brevity', frame: '', policy: 'optional', value: '18%', muted: false },
  ],
  radar: [
    { key: 'frame:radar-axis-0', automatic: 'warmth {value}', frame: '', policy: 'optional', value: '70%', muted: false },
    { key: 'frame:radar-axis-1', automatic: 'detail {value}', frame: '', policy: 'optional', value: '50%', muted: false },
    { key: 'frame:radar-axis-2', automatic: 'pace {value}', frame: '', policy: 'optional', value: '40%', muted: false },
    { key: 'frame:radar-axis-3', automatic: 'formality {value}', frame: '', policy: 'optional', value: '60%', muted: false },
    { key: 'frame:radar-axis-4', automatic: 'confidence {value}', frame: '', policy: 'optional', value: '80%', muted: false },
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
    expect(readModContext(radar).sentences[0].text).toBe(`Tone of voice: ${phrases}.`)
    expect(readModContext(radar).sentences[0].text.startsWith('Tone of voice: warmth 70%, detail 50%')).toBe(true)
  })

  it('appends the value once after a custom append frame with no slot', () => {
    const slider = seed('slider')
    slider.state.items[0].frame = 'Keep it warm'
    const [field] = promptFields(slider)
    expect(field.frame).toBe('Keep it warm')
    expect(settled(field)).toBe('Keep it warm 62%')
    expect(readModContext(slider).sentences[0]).toEqual({
      text: 'Keep it warm 62%',
      html: 'Keep it warm <b>62%</b>',
    })

    slider.state.items[0].frame = 'Keep 62% warm'
    expect(readModContext(slider).sentences[0].text).toBe('Keep 62% warm 62%')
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
      'Mixer: blend 50% clarity, 32% depth, 32% again and 18% brevity.',
    )
  })

  it('keeps raw unescaped values in fields and escapes only in generator markup', () => {
    const slider = seed('slider')
    slider.state.steps = 2
    slider.state.stops = ['A<B', 'C&D', 'E>F']
    slider.state.items[0].v = 50
    slider.state.items[0].frame = 'Use <{value}> & more.'
    const [field] = promptFields(slider)
    expect(field.value).toBe('c&d')
    expect(field.frame).toBe('Use <{value}> & more.')
    expect(readModContext(slider).sentences[0]).toEqual({
      text: 'Use <c&d> & more.',
      html: 'Use &lt;<b>c&amp;d</b>&gt; &amp; more.',
    })
  })

  it('formats Count values by mode and Pad values by its named ends', () => {
    const count = seed('count')
    count.state.mode = 'percent'
    expect(promptFields(count).map((field) => field.value)).toEqual(['50%', '25%'])
    count.state.mode = 'ratio'
    expect(promptFields(count).map((field) => field.value)).toEqual(['2 of 4', '1 of 4'])

    const pad = seed('pad')
    pad.state.axes.x.hi = ''
    pad.state.v.x = 61.6
    expect(promptFields(pad)[0].value).toBe('62%')
    expect(promptFields(pad)[1].value).toBe('38% of the way from brief to thorough')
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
    expect(fields[0].value).toBe('brevity, then clarity, then depth')

    order.state.items[0].frame = 'deep {value} rigor'
    expect(promptFields(order)[0].value).toBe('brevity, then deep {value} rigor, then depth')
  })

  it('composes Mixer and Radar phrases from optional fields', () => {
    const mixer = seed('mixer')
    mixer.state.items[1].frame = 'deep cuts'
    expect(readModContext(mixer).sentences[0].text).toBe('Mixer: blend 50% clarity, deep cuts and 18% brevity.')
    mixer.state.items[1].frame = ''
    expect(readModContext(mixer).sentences[0].text).toBe('Mixer: blend 50% clarity, 32% depth and 18% brevity.')

    mixer.state.items = [
      { id: 'a', label: 'ALPHA', v: 25.4, frame: '' },
      { id: 'b', label: 'BETA', v: 49.2, frame: '' },
      { id: 'c', label: 'GAMMA', v: 25.4, frame: '' },
    ]
    expect(readModContext(mixer).sentences[0].text).toBe('Mixer: blend 49% beta, 26% alpha and 25% gamma.')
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
      'Tone of voice: warmth 70%, detail 50%, a brisk 40% pace, formality 60%, confidence 80%.',
    )
    radar.state.axes[2].frame = 'unhurried'
    expect(readModContext(radar).sentences[0].text).toBe(
      'Tone of voice: warmth 70%, detail 50%, unhurried, formality 60%, confidence 80%.',
    )
    expect(promptFields(radar)[2]).toMatchObject({ frame: 'unhurried', value: '40%', policy: 'optional' })
    delete radar.state.axes[3].frame
    expect(promptFields(radar)[3].frame).toBe('')
  })

  it('keeps silent fallbacks out of editable fields', () => {
    const switches = seed('switch')
    const offField = promptFields(switches)[2]
    expect(offField.frame).not.toContain('says nothing')
    expect(offField.automatic).toBe('Allow jargon.')

    const select = seed('select')
    select.state.picked = 3
    const fields = promptFields(select)
    expect(fields.map((field) => field.muted)).toEqual([true, true, true, false])
    expect(fields[3].frame).toBe('')
    expect(readModContext(select).sentences).toEqual([{
      text: 'Audience: public.',
      html: 'Audience: public.',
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
    expect(defaultTreatment(seed('slider'))).toBe(
      'Each value runs 0 to 100. 0 means not at all, 100 means as much as possible.',
    )
    expect(defaultTreatment(seed('pad'))).toBe(
      'One position on two axes. Each axis runs 0 to 100 between its two named ends. Read both axes together.',
    )
    expect(defaultTreatment(seed('matrix'))).toBe(
      'Each value applies only where it is named. Anything unmentioned is left out on purpose. Do not fill it in.',
    )
  })
})

describe('list sentences for Order, Mixer and Radar', () => {
  it('drops a phrase\'s own closing punctuation inside the joined sentence', () => {
    const order = createSeedMod('order')
    order.state.items[0].frame = 'Be brief.'
    order.state.items[2].frame = 'end with a summary;'
    expect(readModContext(order).sentences[0].text).toBe(
      'Priorities: Be brief, then depth, then end with a summary.',
    )
    order.state.items[0].frame = ' . '
    expect(readModContext(order).sentences[0].text.startsWith('Priorities: clarity, then')).toBe(true)

    const mixer = createSeedMod('mixer')
    mixer.state.items[0].frame = '{value} clear prose.'
    expect(readModContext(mixer).sentences[0].text).toBe(
      'Mixer: blend 50% clear prose, 32% depth and 18% brevity.',
    )

    const radar = createSeedMod('radar')
    radar.state.axes[4].frame = 'sure of itself at {value}.'
    expect(readModContext(radar).sentences[0].text.endsWith('sure of itself at 80%.')).toBe(true)
  })

  it('reads whole Mixer shares that always add up to 100', () => {
    const mixer = createSeedMod('mixer')
    mixer.state.items.forEach((item) => { item.v = 100 / 3 })
    expect(readModContext(mixer).sentences[0].text).toBe(
      'Mixer: blend 34% clarity, 33% depth and 33% brevity.',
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
    expect(opening('order')).toBe('Priorities: clarity, then depth, then brevity.')
    expect(opening('mixer')).toBe('Blend 50% clarity, 32% depth and 18% brevity.')
    expect(opening('select')).toBe('Founder.')
    const radar = createSeedMod('radar')
    radar.title = '   '
    expect(readModContext(radar).sentences[0].text.startsWith('Profile: warmth 70%')).toBe(true)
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
    expect(readModContext(mod).sentences[0].text.startsWith('What matters: ')).toBe(true)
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
    expect(readModContext(slider).sentences[0].text).toBe('Tone: 62%.')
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
    expect(readModContext(select).sentences[0].text).toBe('Who is it for? founder.')
    select.title = 'AUDIENCE: '
    expect(readModContext(select).sentences[0].text).toBe('Audience: founder.')

    const toggles = seed('switch')
    toggles.state.items[0].label = 'BE BRIEF.'
    expect(readModContext(toggles).sentences[0].text).toBe('Be brief.')

    const mixer = seed('mixer')
    mixer.title = '{VALUE} MIX'
    expect(readModContext(mixer).sentences[0].text)
      .toBe('value mix: blend 50% clarity, 32% depth and 18% brevity.')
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
    expect(readModContext(mixer).sentences[0].text).toBe('Blend 50% clarity, 32% depth and 18% brevity.')
    mixer.title = 'TONE MIX'
    expect(readModContext(mixer).sentences[0].text).toBe('Tone mix: blend 50% clarity, 32% depth and 18% brevity.')
    expect(promptFields(mixer)[0]).toMatchObject({ frame: '', automatic: 'Tone mix: blend {value}.' })
  })
})
