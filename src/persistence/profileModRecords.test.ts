import { describe, expect, it } from 'vitest'
import {
  MOD_KIND_ORDER,
  createSeedMod,
  defaultTreatment,
  listModPartIdentities,
  normalizeMod,
  treatment,
  type Mod,
  type ModKind,
} from '../mods'
import {
  createDirectProfileModInstance,
  createUserProfileModTemplate,
  decodeProfileModRecord,
  deleteProfileModTemplate,
  stampProfileModTemplate,
  stampedControlsMatchTemplate,
  updateProfileModTemplate,
} from './profileModRecords'

const CREATED_AT = '2026-07-19T01:00:00.000Z'

function seed<K extends ModKind>(kind: K, prefix = `template-${kind}`): Mod<K> {
  return createSeedMod(kind, {
    createId: (role, ordinal) => `${prefix}-${role}-${ordinal}`,
  })
}

describe('Profile Mod v2 records', () => {
  it.each(MOD_KIND_ORDER)('round-trips one root-ID-free %s document through a v2 template record', (kind) => {
    const mod = seed(kind)
    const created = createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: `mod-template-${kind}`,
      createdAt: CREATED_AT,
      mod,
    })

    expect(created).toMatchObject({
      ok: true,
      value: {
        kind: 'mod-template',
        recordId: `mod-template-${kind}`,
        ownerId: 'profile-synthetic',
        parentId: 'profile-synthetic',
        recordVersion: 2,
        payload: {
          templateVersion: 1,
          provenance: { kind: 'user' },
          createdAt: CREATED_AT,
          updatedAt: CREATED_AT,
          mod,
        },
      },
    })
    expect('id' in mod).toBe(false)
    if (!created.ok) return
    expect(decodeProfileModRecord(created.value)).toEqual(created)
  })

  it('accepts swapped Pad axes, and refuses missing items or items that moved to another role', () => {
    const stampOf = (kind: 'pad' | 'matrix') => {
      const template = createUserProfileModTemplate({
        profileId: 'profile-synthetic',
        templateId: `mod-template-${kind}`,
        createdAt: CREATED_AT,
        mod: seed(kind),
      })
      if (!template.ok) throw new Error(template.message)
      const parts = listModPartIdentities(template.value.payload.mod)
      const stamped = stampProfileModTemplate(template.value, {
        boardRecordId: 'board:synthetic',
        cardId: 'card-synthetic',
        instanceId: 'mod-synthetic',
        controlIds: parts.map(({ role, ordinal }) => `stamped-${role}-${ordinal}`),
        stampedAt: CREATED_AT,
      })
      if (!stamped.ok) throw new Error(stamped.message)
      const { idMap, mod } = stamped.value.payload
      return { template: template.value, controls: idMap.controls, mod: structuredClone(mod) as Mod }
    }

    const pad = stampOf('pad')
    expect(stampedControlsMatchTemplate(pad.controls, pad.mod, pad.template)).toBe(true)
    if (pad.mod.kind !== 'pad') throw new Error('Expected a Pad')
    const { x, y } = pad.mod.state.axes
    pad.mod.state.axes = { x: y, y: x }
    expect(stampedControlsMatchTemplate(pad.controls, pad.mod, pad.template)).toBe(true)
    expect(stampedControlsMatchTemplate(pad.controls.slice(0, 1), pad.mod, pad.template)).toBe(false)

    const matrix = stampOf('matrix')
    expect(stampedControlsMatchTemplate(matrix.controls, matrix.mod, matrix.template)).toBe(true)
    if (matrix.mod.kind !== 'matrix') throw new Error('Expected a Matrix')
    const row = matrix.mod.state.rows[0]!
    const column = matrix.mod.state.cols[0]!
    ;[row.id, column.id] = [column.id, row.id]
    expect(stampedControlsMatchTemplate(matrix.controls, matrix.mod, matrix.template)).toBe(false)
  })

  it('rejects legacy/root-ID Mod documents, repaired documents, axis 1, and future axes explicitly', () => {
    expect(createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: 'legacy-template',
      createdAt: CREATED_AT,
      mod: { id: 'legacy-template', label: 'Legacy', controls: [] },
    })).toMatchObject({ ok: false, code: 'invalid' })

    expect(createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: 'repaired-template',
      createdAt: CREATED_AT,
      mod: { kind: 'slider' },
    })).toMatchObject({ ok: false, code: 'invalid' })

    const current = createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: 'current-template',
      createdAt: CREATED_AT,
      mod: seed('slider'),
    })
    expect(current.ok).toBe(true)
    if (!current.ok) return
    expect(decodeProfileModRecord({ ...current.value, recordVersion: 1 })).toMatchObject({
      ok: false,
      code: 'invalid',
    })
    expect(decodeProfileModRecord({ ...current.value, recordVersion: 3 })).toMatchObject({
      ok: false,
      code: 'unsupported-future-version',
    })
  })

  it('increments user templates monotonically while keeping built-ins immutable', () => {
    const first = seed('switch', 'lifecycle')
    const created = createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: 'mod-template-lifecycle',
      createdAt: CREATED_AT,
      mod: first,
    })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const second = { ...first, title: 'SECOND' }
    const updated = updateProfileModTemplate(created.value, {
      updatedAt: '2026-07-19T01:00:01.000Z',
      mod: second,
    })
    expect(updated).toMatchObject({
      ok: true,
      value: { payload: { templateVersion: 2, mod: { title: 'SECOND' } } },
    })
    expect(created.value.payload).toMatchObject({ templateVersion: 1, mod: { title: first.title } })
    expect(updateProfileModTemplate(created.value, {
      updatedAt: created.value.payload.updatedAt,
      mod: first,
    })).toMatchObject({ ok: false, code: 'invalid' })
    expect(deleteProfileModTemplate(created.value)).toEqual({
      ok: true,
      value: {
        recordId: 'mod-template-lifecycle',
        ownerId: 'profile-synthetic',
        expectedTemplateVersion: 1,
      },
    })

    const builtIn = decodeProfileModRecord({
      ...created.value,
      recordId: 'builtin-mod-switch',
      payload: { ...created.value.payload, provenance: { kind: 'built-in' } },
    })
    expect(builtIn.ok).toBe(true)
    if (!builtIn.ok || builtIn.value.kind !== 'mod-template') return
    expect(updateProfileModTemplate(builtIn.value, {
      updatedAt: '2026-07-19T01:00:01.000Z',
      mod: second,
    })).toMatchObject({ ok: false, code: 'immutable-built-in' })
    expect(deleteProfileModTemplate(builtIn.value)).toMatchObject({
      ok: false,
      code: 'immutable-built-in',
    })
  })

  it('stamps canonical nested members without inventing a Mod root ID', () => {
    const mod = seed('matrix', 'matrix-source')
    const template = createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: 'mod-template-matrix',
      createdAt: CREATED_AT,
      mod: {
        ...mod,
        futureWires: [{ from: 'matrix-source-row-0', to: 'matrix-source-column-2' }],
      },
    })
    expect(template.ok).toBe(true)
    if (!template.ok) return
    const sourceParts = listModPartIdentities(template.value.payload.mod)
    const instanceIds = sourceParts.map(({ role, ordinal }) => `matrix-instance-${role}-${ordinal}`)
    const stamped = stampProfileModTemplate(template.value, {
      boardRecordId: 'board:idea-synthetic',
      cardId: 'card-matrix',
      instanceId: 'mod-instance-matrix',
      controlIds: instanceIds,
      stampedAt: '2026-07-19T01:00:01.000Z',
    })

    expect(stamped).toMatchObject({
      ok: true,
      value: {
        recordId: 'mod-instance-matrix',
        ownerId: 'board:idea-synthetic',
        parentId: 'card-matrix',
        recordVersion: 2,
        payload: {
          source: { kind: 'template', templateId: 'mod-template-matrix', templateVersion: 1 },
          idMap: {
            mod: { sourceId: 'mod-template-matrix', instanceId: 'mod-instance-matrix' },
            controls: sourceParts.map(({ sourceId }, index) => ({
              sourceId,
              instanceId: instanceIds[index],
            })),
          },
        },
      },
    })
    if (!stamped.ok) return
    expect('id' in stamped.value.payload.mod).toBe(false)
    expect(listModPartIdentities(stamped.value.payload.mod).map(({ sourceId }) => sourceId)).toEqual(instanceIds)
    expect((stamped.value.payload.mod as typeof stamped.value.payload.mod & {
      futureWires: unknown
    }).futureWires).toEqual([{ from: 'matrix-source-row-0', to: 'matrix-source-column-2' }])
    expect(decodeProfileModRecord(stamped.value)).toEqual(stamped)
    expect(stampProfileModTemplate(template.value, {
      boardRecordId: 'board:idea-synthetic',
      cardId: 'card-incomplete-map',
      instanceId: 'mod-instance-incomplete',
      controlIds: instanceIds.slice(1),
      stampedAt: '2026-07-19T01:00:01.000Z',
    })).toMatchObject({ ok: false, code: 'invalid' })
  })

  it('keeps the durable stamp-time idMap independent from current editable nested members', () => {
    const template = createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: 'mod-template-switch',
      createdAt: CREATED_AT,
      mod: seed('switch', 'source-switch'),
    })
    expect(template.ok).toBe(true)
    if (!template.ok) return
    const stamped = stampProfileModTemplate(template.value, {
      boardRecordId: 'board:idea-synthetic',
      cardId: 'card-switch',
      instanceId: 'mod-instance-switch',
      controlIds: ['instance-switch-0', 'instance-switch-1', 'instance-switch-2'],
      stampedAt: '2026-07-19T01:00:01.000Z',
    })
    expect(stamped.ok).toBe(true)
    if (!stamped.ok) return
    if (stamped.value.payload.mod.kind !== 'switch') throw new Error('Expected switch Mod')
    const stampTimeMap = JSON.parse(JSON.stringify(stamped.value.payload.idMap)) as unknown
    const evolved = {
      ...stamped.value,
      payload: {
        ...stamped.value.payload,
        mod: {
          ...stamped.value.payload.mod,
          state: {
            ...stamped.value.payload.mod.state,
            items: [
              stamped.value.payload.mod.state.items[1],
              { id: 'instance-switch-added', label: 'ADDED', on: false, frame: '' },
            ],
          },
        },
      },
    }
    const decoded = decodeProfileModRecord(evolved)
    expect(decoded).toMatchObject({ ok: true })
    if (!decoded.ok || decoded.value.kind !== 'mod-instance'
      || decoded.value.payload.source.kind !== 'template'
      || !('idMap' in decoded.value.payload)) {
      return
    }
    expect(decoded.value.payload.idMap).toEqual(stampTimeMap)
    expect(listModPartIdentities(decoded.value.payload.mod).map(({ sourceId }) => sourceId)).toEqual([
      'instance-switch-1',
      'instance-switch-added',
    ])

    const duplicateSource = structuredClone(evolved) as unknown as {
      payload: { idMap: { controls: Array<{ sourceId: string }> } }
    }
    duplicateSource.payload.idMap.controls[1]!.sourceId = duplicateSource.payload.idMap.controls[0]!.sourceId
    expect(decodeProfileModRecord(duplicateSource)).toMatchObject({ ok: false, code: 'invalid' })
  })

  it('hydrates an honest direct instance without template provenance or a root ID', () => {
    const mod = seed('pad', 'direct-pad')
    const direct = createDirectProfileModInstance({
      boardRecordId: 'board:idea-synthetic',
      cardId: 'card-direct-mod',
      instanceId: 'mod-instance-direct',
      createdAt: CREATED_AT,
      mod,
    })
    expect(direct).toMatchObject({
      ok: true,
      value: {
        recordId: 'mod-instance-direct',
        parentId: 'card-direct-mod',
        payload: { source: { kind: 'direct' }, createdAt: CREATED_AT, mod },
      },
    })
    if (!direct.ok) return
    expect('idMap' in direct.value.payload).toBe(false)
    expect('id' in direct.value.payload.mod).toBe(false)
    expect(decodeProfileModRecord(direct.value)).toMatchObject({
      ok: true,
      value: { payload: { mod } },
    })
  })

  it('preserves unknown inert JSON extensions while rejecting executable or lossy data', () => {
    const mod = seed('slider', 'extension') as Mod & Record<string, unknown>
    mod.futurePermissions = { grants: ['inspect'], enabled: false }
    const template = createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: 'mod-template-extensions',
      createdAt: CREATED_AT,
      mod,
    })
    expect(template.ok).toBe(true)
    if (!template.ok) return
    const withEnvelopeExtension = {
      ...template.value,
      payload: {
        ...template.value.payload,
        futureRecordMetadata: { preserved: ['exact', 7, false, null] },
      },
    }
    const decoded = decodeProfileModRecord(withEnvelopeExtension)
    expect(decoded.ok).toBe(true)
    if (decoded.ok) expect(decodeProfileModRecord(decoded.value)).toEqual({
      ok: true,
      value: withEnvelopeExtension,
    })

    let getterEvaluated = false
    const executable = seed('slider', 'executable') as Mod & Record<string, unknown>
    Object.defineProperty(executable, 'plugin', {
      enumerable: true,
      get() {
        getterEvaluated = true
        return 'must-not-run'
      },
    })
    expect(createUserProfileModTemplate({
      profileId: 'profile-synthetic',
      templateId: 'mod-template-executable',
      createdAt: CREATED_AT,
      mod: executable,
    })).toMatchObject({ ok: false, code: 'invalid' })
    expect(getterEvaluated).toBe(false)

    for (const extension of [() => 'not data', -0]) {
      expect(createUserProfileModTemplate({
        profileId: 'profile-synthetic',
        templateId: 'mod-template-non-json',
        createdAt: CREATED_AT,
        mod: { ...seed('slider', 'non-json'), extension },
      })).toMatchObject({ ok: false, code: 'invalid' })
    }
  })

  describe('stored AI guide compatibility (golden records)', () => {
    const EM_DASH = String.fromCharCode(0x2014)
    const GOLDEN_KINDS = ['slider', 'dial', 'pad', 'matrix'] as const
    type GoldenKind = typeof GOLDEN_KINDS[number]
    const LEGACY_DEFAULTS: Record<GoldenKind, string> = {
      slider: `Each value runs 0 to 100 ${EM_DASH} 0 not at all, 100 as much as possible.`,
      dial: `Each value runs 0 to 100 ${EM_DASH} 0 not at all, 100 as much as possible.`,
      pad: `One position on two axes. Each axis runs 0 to 100 between its two named ends ${EM_DASH} read both axes together.`,
      matrix: `Each value applies only where it is named. Anything unmentioned is left out on purpose ${EM_DASH} do not fill it in.`,
    }
    const PREVIOUS_DEFAULTS: Record<GoldenKind, string> = {
      slider: 'Each value runs 0 to 100. 0 means not at all, 100 means as much as possible.',
      dial: 'Each value runs 0 to 100. 0 means not at all, 100 means as much as possible.',
      pad: 'One position on two axes. Each axis runs 0 to 100 between its two named ends. Read both axes together.',
      matrix: 'Each value applies only where it is named. Anything unmentioned is left out on purpose. Do not fill it in.',
    }
    const CURRENT_DEFAULTS: Record<GoldenKind, string> = {
      slider: 'How much of each to use, from none to the most that fits.',
      dial: 'How much of each to use, from none to the most that fits.',
      pad: 'One point between two pairs of opposites.',
      matrix: 'How strongly each thing applies in each place.',
    }

    function goldenRecords(kind: GoldenKind, guide: string, tag: string) {
      const template = createUserProfileModTemplate({
        profileId: 'profile-synthetic',
        templateId: `golden-template-${kind}-${tag}`,
        createdAt: CREATED_AT,
        mod: seed(kind, `golden-${kind}-${tag}`),
      })
      if (!template.ok) throw new Error(`golden ${kind} template did not build`)
      const parts = listModPartIdentities(template.value.payload.mod)
      const instance = stampProfileModTemplate(template.value, {
        boardRecordId: 'board:golden-synthetic',
        cardId: `card-golden-${kind}-${tag}`,
        instanceId: `golden-instance-${kind}-${tag}`,
        controlIds: parts.map(({ role, ordinal }) => `golden-instance-${kind}-${tag}-${role}-${ordinal}`),
        stampedAt: '2026-07-19T01:00:01.000Z',
      })
      if (!instance.ok) throw new Error(`golden ${kind} instance did not build`)
      const storedTemplate = JSON.parse(JSON.stringify(template.value)) as { payload: { mod: Mod } }
      const storedInstance = JSON.parse(JSON.stringify(instance.value)) as { payload: { mod: Mod } }
      storedTemplate.payload.mod.treatOverride = guide
      storedInstance.payload.mod.treatOverride = guide
      return { storedTemplate, storedInstance }
    }

    it('pins the current default wording these fixtures depend on', () => {
      for (const kind of GOLDEN_KINDS) {
        expect(defaultTreatment(seed(kind))).toBe(CURRENT_DEFAULTS[kind])
      }
    })

    for (const [wording, guides] of [
      ['legacy default', LEGACY_DEFAULTS],
      ['previous default', PREVIOUS_DEFAULTS],
      ['current default', CURRENT_DEFAULTS],
    ] as const) {
      it(`accepts 8/8 Slider, Dial, Pad and Matrix records holding the ${wording} guide`, () => {
        let accepted = 0
        for (const kind of GOLDEN_KINDS) {
          const guide = guides[kind]
          const { storedTemplate, storedInstance } = goldenRecords(kind, guide, wording.replace(' ', '-'))

          const template = decodeProfileModRecord(storedTemplate)
          expect(template, `${kind} template`).toMatchObject({ ok: true })
          if (!template.ok || template.value.kind !== 'mod-template') continue
          expect(template.value.payload.mod.treatOverride).toBe(guide)
          expect(decodeProfileModRecord(template.value)).toEqual({ ok: true, value: storedTemplate })
          accepted += 1

          const instance = decodeProfileModRecord(storedInstance)
          expect(instance, `${kind} instance`).toMatchObject({ ok: true })
          if (!instance.ok || instance.value.kind !== 'mod-instance') continue
          const { mod } = instance.value.payload
          expect(mod.treatOverride).toBe(guide)
          expect(normalizeMod(mod)).toBe(mod)
          expect(treatment(mod)).toBe(guide)
          expect(decodeProfileModRecord(instance.value)).toEqual({ ok: true, value: storedInstance })
          accepted += 1
        }
        expect(accepted).toBe(8)
      })
    }

    it('still accepts a template update that keeps a guide equal to the default', () => {
      const { storedTemplate } = goldenRecords('slider', CURRENT_DEFAULTS.slider, 'update')
      const decoded = decodeProfileModRecord(storedTemplate)
      expect(decoded.ok).toBe(true)
      if (!decoded.ok || decoded.value.kind !== 'mod-template') return
      const updated = updateProfileModTemplate(decoded.value, {
        updatedAt: '2026-07-19T01:00:02.000Z',
        mod: { ...decoded.value.payload.mod, title: 'RENAMED' },
      })
      expect(updated).toMatchObject({
        ok: true,
        value: { payload: { templateVersion: 2, mod: { treatOverride: CURRENT_DEFAULTS.slider } } },
      })
    })

    it('still rejects a blank stored guide', () => {
      const { storedTemplate } = goldenRecords('pad', '   ', 'blank')
      expect(decodeProfileModRecord(storedTemplate)).toMatchObject({ ok: false, code: 'invalid' })
    })
  })
})
