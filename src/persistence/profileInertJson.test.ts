import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCompleteProfileFixture } from './fixtures/profileLogicalProjectionFixture'
import { isPlainlyInertJson } from './profileInertJson'
import {
  hydrateProfileLogicalDocument,
  projectProfileSnapshot,
  ProfileLogicalProjectionError,
  validateProfileLogicalDocument,
} from './profileLogicalProjection'

const ACCEPTED = 'Profile logical document envelope is invalid'
let executed = 0

afterEach(() => {
  vi.restoreAllMocks()
  executed = 0
})

function referenceFail(message: string): never {
  throw new ProfileLogicalProjectionError(message)
}

function referenceIsPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function referenceAssertInertJson(value: unknown, path: string, ancestors = new WeakSet<object>()): void {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) referenceFail(`${path} contains a lossy JSON number`)
    return
  }
  if (typeof value !== 'object') referenceFail(`${path} contains a non-JSON value`)
  if (ancestors.has(value)) referenceFail(`${path} contains a cycle`)
  ancestors.add(value)
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) referenceFail(`${path} has a non-standard array prototype`)
    if (Object.getOwnPropertySymbols(value).length > 0) referenceFail(`${path} contains a symbol key`)
    const names = Object.getOwnPropertyNames(value)
    if (names.length !== value.length + 1
      || names.some((name) => name !== 'length'
        && (!/^(0|[1-9]\d*)$/.test(name) || Number(name) >= value.length))) {
      referenceFail(`${path} contains a sparse or extended array`)
    }
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
      if (!descriptor || !('value' in descriptor)) referenceFail(`${path}[${index}] is executable`)
      referenceAssertInertJson(descriptor.value, `${path}[${index}]`, ancestors)
    }
    ancestors.delete(value)
    return
  }
  if (!referenceIsPlainRecord(value)) referenceFail(`${path} contains a non-plain object`)
  if (Object.getOwnPropertySymbols(value).length > 0) referenceFail(`${path} contains a symbol key`)
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if (!descriptor.enumerable || !('value' in descriptor)) referenceFail(`${path}.${key} is not inert JSON data`)
    referenceAssertInertJson(descriptor.value, `${path}.${key}`, ancestors)
  }
  ancestors.delete(value)
}

function outcome(check: () => unknown): string {
  try {
    check()
    return ACCEPTED
  } catch (error) {
    if (error instanceof RangeError) return 'RangeError'
    const { constructor, message } = error as Error
    return constructor === ProfileLogicalProjectionError ? message : `${constructor.name}: ${message}`
  }
}

function expectSameDecision(value: unknown, label: string): string {
  const expected = outcome(() => referenceAssertInertJson(value, '$document'))
  expect(outcome(() => validateProfileLogicalDocument(value)), label).toBe(expected)
  if (isPlainlyInertJson(value)) expect(expected, label).toBe(ACCEPTED)
  return expected
}

function executable(): string {
  executed += 1
  return 'ran'
}

function withProperty(target: object, key: PropertyKey, descriptor: PropertyDescriptor): object {
  return Object.defineProperty(target, key, { configurable: true, enumerable: true, ...descriptor })
}

function nested(depth: number, leaf: unknown, asArray = false): unknown {
  let value = leaf
  for (let level = 0; level < depth; level += 1) value = asArray ? [value] : { a: value }
  return value
}

function cyclic(asArray: boolean): unknown {
  if (asArray) {
    const list: unknown[] = [1]
    list.push(list)
    return list
  }
  const record: Record<string, unknown> = { first: 1 }
  record.self = { back: record }
  return record
}

function shared(): unknown {
  const once = { text: 'shared' }
  return { left: once, right: [once, once] }
}

class Plain {
  text = 'x'
}

class List extends Array<unknown> {}

function extendedArray(key: PropertyKey): unknown[] {
  const list: unknown[] = [1, 2]
  ;(list as unknown as Record<PropertyKey, unknown>)[key] = 'extra'
  return list
}

function sparseWithExtra(): unknown[] {
  const list: unknown[] = [1, 2]
  delete list[0]
  ;(list as unknown as Record<string, unknown>).extra = 1
  return list
}

function revoked(target: object): unknown {
  const { proxy, revoke } = Proxy.revocable(target, {})
  revoke()
  return proxy
}

function throwingTrap(target: object, trap: 'getPrototypeOf' | 'ownKeys' | 'getOwnPropertyDescriptor'): unknown {
  return new Proxy(target, { [trap]: () => { throw new Error(`trap ${trap}`) } })
}

const REJECTED: Record<string, () => unknown> = {
  undefined: () => undefined,
  function: () => executable,
  symbol: () => Symbol('x'),
  bigint: () => 1n,
  nan: () => Number.NaN,
  infinity: () => Number.POSITIVE_INFINITY,
  'negative infinity': () => Number.NEGATIVE_INFINITY,
  'negative zero': () => -0,
  'undefined property': () => ({ a: undefined }),
  getter: () => withProperty({ a: 1 }, 'b', { get: executable }),
  setter: () => withProperty({}, 'b', { set: executable }),
  'getter and setter': () => withProperty({}, 'b', { get: executable, set: executable }),
  'non-enumerable key': () => withProperty({ a: 1 }, 'b', { value: 1, enumerable: false }),
  'non-enumerable getter': () => withProperty({}, 'b', { get: executable, enumerable: false }),
  'symbol key': () => ({ a: 1, [Symbol('hidden')]: 1 }),
  'non-enumerable symbol key': () => withProperty({}, Symbol('hidden'), { value: 1, enumerable: false }),
  'array symbol key': () => extendedArray(Symbol('hidden')),
  'sparse array': () => [1, , 3],
  'long sparse array': () => new Array(5),
  'extended array': () => extendedArray('extra'),
  'array with a leading zero key': () => extendedArray('01'),
  'array with a negative key': () => extendedArray('-1'),
  'array with a key past the index range': () => extendedArray('4294967295'),
  'sparse array hidden by an extra key': sparseWithExtra,
  'array hole in the middle of many values': () => {
    const list: unknown[] = Array.from({ length: 5_000 }, (_, index) => index)
    delete list[2_500]
    return list
  },
  'array getter': () => withProperty([1, 2], '0', { get: executable }),
  'array subclass': () => List.from([1, 2]),
  'array with a null prototype': () => Object.setPrototypeOf([1], null),
  'object with an array prototype': () => Object.create(Array.prototype),
  'class instance': () => new Plain(),
  'object with a plain parent': () => Object.create({ a: 1 }),
  date: () => new Date(0),
  map: () => new Map([[1, 2]]),
  regexp: () => /x/,
  error: () => new Error('x'),
  'typed array': () => new Uint8Array(2),
  'boxed string': () => Object('text'),
  'boxed number': () => Object(1),
  'boxed boolean': () => Object(false),
  'boxed bigint': () => Object(1n),
  arguments: () => (function collect(..._values: unknown[]) { return arguments })(1, 2),
  'own toJSON': () => ({ a: 1, toJSON: executable }),
  'hidden toJSON': () => withProperty({ a: 1 }, 'toJSON', { value: executable, enumerable: false }),
  'toJSON getter': () => withProperty({ a: 1 }, 'toJSON', { get: executable }),
  'own __proto__ getter': () => withProperty({}, '__proto__', { get: executable }),
  'own __proto__ holding a function': () => withProperty({}, '__proto__', { value: executable }),
  'object cycle': () => cyclic(false),
  'array cycle': () => cyclic(true),
  'cycle below other siblings': () => ({ ok: [1, { b: 2 }], bad: cyclic(false) }),
  'object from another realm': () => runInNewContext('({ a: 1 })'),
  'array from another realm': () => runInNewContext('[1, 2]'),
  'bad value below the depth limit': () => nested(250, Number.NaN),
  'bad array value below the depth limit': () => nested(250, undefined, true),
  'proxy of a getter': () => new Proxy(withProperty({}, 'a', { get: executable }), {}),
  'proxy of a class instance': () => new Proxy(new Plain(), {}),
  'proxy that reports a symbol': () => new Proxy({}, { ownKeys: () => [Symbol.iterator] }),
  'proxy that reports another prototype': () => new Proxy({}, { getPrototypeOf: () => Date.prototype }),
  'proxy that hides an array index': () => new Proxy([1], {
    ownKeys: () => ['extra', 'length'],
  }),
  'proxy that shortens an array': () => new Proxy([1, 2], {
    get: (target, key, receiver) => key === 'length' ? 1 : Reflect.get(target, key, receiver),
  }),
  'proxy that repeats a key': () => new Proxy({ a: 1 }, { ownKeys: () => ['a', 'a'] }),
  'proxy throwing for its prototype': () => throwingTrap({}, 'getPrototypeOf'),
  'proxy throwing for its keys': () => throwingTrap({}, 'ownKeys'),
  'proxy throwing for a property': () => throwingTrap({ a: 1 }, 'getOwnPropertyDescriptor'),
  'array proxy throwing for its keys': () => throwingTrap([1], 'ownKeys'),
  'revoked object proxy': () => revoked({}),
  'revoked array proxy': () => revoked([]),
  'nested proxy that throws before its sibling': () => ({
    first: throwingTrap({ a: 1 }, 'getOwnPropertyDescriptor'),
    second: throwingTrap({}, 'ownKeys'),
  }),
}

const PLAIN: Record<string, () => unknown> = {
  null: () => null,
  boolean: () => false,
  string: () => '',
  'lone surrogate': () => '\ud800',
  'lone surrogate key': () => ({ '\udc00': '\ud800' }),
  number: () => Number.MAX_VALUE,
  zero: () => 0,
  'empty object': () => ({}),
  'empty array': () => [],
  'null prototype': () => Object.assign(Object.create(null), { a: 1 }),
  'own __proto__ data': () => JSON.parse('{"__proto__":{"a":1}}'),
  'shared object': shared,
  'frozen object': () => Object.freeze({ a: Object.freeze([1, 2]) }),
  'read-only property': () => withProperty({}, 'a', { value: 1, writable: false }),
  'index keys on an object': () => ({ 1: 'a', 0: 'b', length: 2 }),
  'large array': () => Array.from({ length: 70_000 }, (_, index) => index),
  'object with many keys': () => Object.fromEntries(Array.from({ length: 5_000 }, (_, index) => [`key-${index}`, index])),
  'nested array': () => [[], [[1], { a: [null] }]],
  'transparent proxy': () => new Proxy({ a: [1] }, {}),
  'transparent array proxy': () => new Proxy([1, { a: 1 }], {}),
  'non-enumerable array index': () => withProperty([1, 2], '0', { value: 1, enumerable: false }),
  'proxy that omits a key': () => new Proxy({ a: 1, b: undefined }, { ownKeys: () => ['a'] }),
  'depth just inside the limit': () => nested(199, 1),
}

const FALLBACK_ACCEPTED: Record<string, () => unknown> = {
  'depth just past the limit': () => nested(201, 1),
  'deep object': () => nested(1_000, 'leaf'),
  'deep array': () => nested(1_000, 'leaf', true),
  'proxy that reports a key it does not have': () => new Proxy({ a: 1 }, { ownKeys: () => ['a', 'ghost'] }),
  'array proxy that reorders its keys': () => new Proxy([1], { ownKeys: () => ['length', '0'] }),
}

function randomSource(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

const KEYS = ['a', 'b', 'length', '0', '1', '01', 'toJSON', '__proto__', 'constructor', '', 'x y', 'kind']
const HOSTILE = [...Object.values(REJECTED), ...Object.values(PLAIN), ...Object.values(FALLBACK_ACCEPTED)]

function generate(random: () => number, depth: number, hostility: number): unknown {
  const pick = random()
  if (random() < hostility) return HOSTILE[Math.floor(random() * HOSTILE.length)]!()
  if (depth === 0 || pick < 0.35) {
    const leaves = ['text', 0, 1.5, -3, true, false, null, '']
    return leaves[Math.floor(random() * leaves.length)]
  }
  const size = Math.floor(random() * 5)
  if (pick < 0.6) {
    const list = Array.from({ length: size }, () => generate(random, depth - 1, hostility))
    if (random() < hostility) list.length += 1
    if (random() < hostility) (list as unknown as Record<string, unknown>)[KEYS[Math.floor(random() * KEYS.length)]!] = 1
    return list
  }
  const record = random() < 0.1 ? Object.create(null) as object : {}
  for (let index = 0; index < size; index += 1) {
    withProperty(record, KEYS[Math.floor(random() * KEYS.length)]!, {
      value: generate(random, depth - 1, hostility),
      enumerable: random() >= hostility,
      writable: random() < 0.9,
    })
  }
  return record
}

describe('Profile inert JSON fast path', () => {
  it.each(Object.entries(REJECTED))('rejects %s with the exact checker error', (label, create) => {
    expect(expectSameDecision(create(), label)).not.toBe(ACCEPTED)
    expect(isPlainlyInertJson(create())).toBe(false)
    expect(executed).toBe(0)
  })

  it.each(Object.entries(PLAIN))('accepts %s without the exact checker', (label, create) => {
    expect(expectSameDecision(create(), label)).toBe(ACCEPTED)
    expect(isPlainlyInertJson(create())).toBe(true)
  })

  it.each(Object.entries(FALLBACK_ACCEPTED))('leaves %s to the exact checker', (label, create) => {
    expect(expectSameDecision(create(), label)).toBe(ACCEPTED)
    expect(isPlainlyInertJson(create())).toBe(false)
  })

  it('agrees with the exact checker on generated values', () => {
    const random = randomSource(20_261_227)
    const seen = new Map<string, number>()
    for (let index = 0; index < 40_000; index += 1) {
      const value = generate(random, 5, index % 4 === 0 ? 0 : 0.03)
      const decision = expectSameDecision(value, `generated value ${index}`)
      const kind = decision.replace(/^.*?(contains|has|is) /, '')
      seen.set(kind, (seen.get(kind) ?? 0) + 1)
    }
    expect(seen.get(ACCEPTED.replace(/^.*?is /, ''))).toBeGreaterThan(10_000)
    for (const kind of [
      'a lossy JSON number',
      'a non-JSON value',
      'a cycle',
      'a non-standard array prototype',
      'a symbol key',
      'a sparse or extended array',
      'executable',
      'a non-plain object',
      'not inert JSON data',
    ]) expect(seen.get(kind), kind).toBeGreaterThan(20)
    expect(executed).toBe(0)
  })

  it.each([false, true])('still overflows the stack on extreme nesting (array: %s)', (asArray) => {
    const value = nested(200_000, 1, asArray)
    expect(isPlainlyInertJson(value)).toBe(false)
    expect(expectSameDecision(value, 'extreme nesting')).toBe('RangeError')
  })

  it('never sends a complete Profile to the exact checker', () => {
    const fixture = createCompleteProfileFixture()
    const readRecords = vi.spyOn(Object, 'getOwnPropertyDescriptors')
    const document = projectProfileSnapshot(fixture.snapshot, fixture.projectAsset)
    const hydrated = hydrateProfileLogicalDocument(document, fixture.hydrateAsset)
    const inspected = readRecords.mock.calls.map(([value]) => value)
    readRecords.mockRestore()
    expect(hydrated).toEqual(fixture.snapshot)
    expect(inspected.filter((value) => value === fixture.snapshot || value === document)).toEqual([])
  })
})
