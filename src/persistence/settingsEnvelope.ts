export type SettingsEnvelope = Record<string, unknown>

export type SettingsEnvelopeCarrier = { meta?: SettingsEnvelope }

export type SettingContract<Value> = Readonly<{
  key: string
  fallback: Value
  accepts: (value: unknown) => boolean
  required?: boolean
}>

export function defineSetting<Value>(contract: {
  key: string
  fallback: Value
  accepts: (value: unknown) => boolean
  required?: boolean
}): SettingContract<Value> {
  return Object.freeze({ ...contract, fallback: deeplyFrozen(contract.fallback) })
}

function deeplyFrozen<Value>(value: Value): Value {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value
  for (const entry of Object.values(value)) deeplyFrozen(entry)
  return Object.freeze(value)
}

export function defineChoiceSetting<Value>(contract: {
  key: string
  fallback: Value
  choices: readonly Value[]
  required?: boolean
}): SettingContract<Value> {
  const choices: readonly unknown[] = contract.choices
  return defineSetting<Value>({
    key: contract.key,
    fallback: contract.fallback,
    required: contract.required,
    accepts: (value) => choices.includes(value),
  })
}

export function isSettingsEnvelope(value: unknown): value is SettingsEnvelope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function settingsEnvelopeOf(
  carrier: Pick<SettingsEnvelopeCarrier, 'meta'> | undefined,
): SettingsEnvelope | undefined {
  const envelope = carrier?.meta
  return isSettingsEnvelope(envelope) ? envelope : undefined
}

export function readEnvelopeSetting<Value>(
  envelope: unknown,
  setting: SettingContract<Value>,
): Value {
  if (!isSettingsEnvelope(envelope)) return setting.fallback
  const value = envelope[setting.key]
  return setting.accepts(value) ? (value as Value) : setting.fallback
}

export function envelopeHasSetting(envelope: unknown, setting: SettingContract<unknown>): boolean {
  return isSettingsEnvelope(envelope)
    && Object.prototype.hasOwnProperty.call(envelope, setting.key)
}

export function readSetting<Value>(
  carrier: Pick<SettingsEnvelopeCarrier, 'meta'> | undefined,
  setting: SettingContract<Value>,
): Value {
  return readEnvelopeSetting(settingsEnvelopeOf(carrier), setting)
}

export function hasSetting(
  carrier: Pick<SettingsEnvelopeCarrier, 'meta'> | undefined,
  setting: SettingContract<unknown>,
): boolean {
  return envelopeHasSetting(settingsEnvelopeOf(carrier), setting)
}

export function resolveEnvelope(
  envelope: unknown,
  contracts: readonly SettingContract<unknown>[],
): SettingsEnvelope {
  const source = isSettingsEnvelope(envelope) ? envelope : {}
  const resolved: SettingsEnvelope = { ...source }
  for (const contract of contracts) {
    const present = Object.prototype.hasOwnProperty.call(source, contract.key)
    if (!present && !contract.required) continue
    if (present && contract.accepts(source[contract.key])) continue
    if (contract.fallback === undefined) delete resolved[contract.key]
    else resolved[contract.key] = contract.fallback
  }
  return resolved
}

export function foreignEnvelopeKeys(
  envelope: unknown,
  contracts: readonly SettingContract<unknown>[],
): SettingsEnvelope {
  if (!isSettingsEnvelope(envelope)) return {}
  const owned = contractsByKey(contracts)
  const foreign: SettingsEnvelope = {}
  for (const key of Object.keys(envelope)) {
    const contract = owned.get(key)
    if (contract === undefined || !contract.accepts(envelope[key])) foreign[key] = envelope[key]
  }
  return foreign
}

export function mergeForeignEnvelopeKeys(
  own: SettingsEnvelope,
  foreign: SettingsEnvelope,
  contracts: readonly SettingContract<unknown>[],
): SettingsEnvelope {
  const owned = contractsByKey(contracts)
  const merged: SettingsEnvelope = { ...own }
  for (const key of Object.keys(foreign)) {
    const contract = owned.get(key)
    const chose = contract !== undefined
      && Object.prototype.hasOwnProperty.call(own, key)
      && !isSameSettingValue(own[key], contract.fallback)
    if (!chose) merged[key] = foreign[key]
  }
  return merged
}

function contractsByKey(
  contracts: readonly SettingContract<unknown>[],
): Map<string, SettingContract<unknown>> {
  return new Map(contracts.map((contract) => [contract.key, contract]))
}

export function isSameSettingValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false
    return left.every((entry, index) => isSameSettingValue(entry, right[index]))
  }
  if (!isSettingsEnvelope(left) || !isSettingsEnvelope(right)) return false
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(right, key)
    && isSameSettingValue(left[key], right[key]))
}

export function writeSetting<Value>(
  carrier: Pick<SettingsEnvelopeCarrier, 'meta'> | undefined,
  setting: SettingContract<Value>,
  value: Value,
): SettingsEnvelope | undefined {
  if (isSameSettingValue(value, setting.fallback)) return clearSetting(carrier, setting)
  return { ...settingsEnvelopeOf(carrier), [setting.key]: value }
}

export function withCardEnvelope<CardShape extends SettingsEnvelopeCarrier>(
  card: CardShape,
  meta: SettingsEnvelope | undefined,
): CardShape {
  const next: CardShape = { ...card }
  setCardEnvelope(next, meta)
  return next
}

export function setCardEnvelope(
  card: SettingsEnvelopeCarrier,
  meta: SettingsEnvelope | undefined,
): void {
  if (meta !== undefined) card.meta = meta
  else delete card.meta
}

export function clearSetting(
  carrier: Pick<SettingsEnvelopeCarrier, 'meta'> | undefined,
  setting: SettingContract<unknown>,
): SettingsEnvelope | undefined {
  const envelope = settingsEnvelopeOf(carrier)
  if (envelope === undefined) return undefined
  const { [setting.key]: _cleared, ...rest } = envelope
  return Object.keys(rest).length > 0 ? rest : undefined
}
