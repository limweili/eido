const MAX_PLAIN_DEPTH = 200

export function isPlainlyInertJson(value: unknown): boolean {
  try {
    return walkPlainJson(value, 0)
  } catch {
    return false
  }
}

function walkPlainJson(value: unknown, depth: number): boolean {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return true
    case 'number':
      return Number.isFinite(value) && !Object.is(value, -0)
    case 'object':
      break
    default:
      return false
  }
  if (value === null) return true
  if (depth >= MAX_PLAIN_DEPTH) return false
  return Array.isArray(value) ? walkPlainArray(value, depth) : walkPlainObject(value, depth)
}

function walkPlainArray(value: readonly unknown[], depth: number): boolean {
  if (Object.getPrototypeOf(value) !== Array.prototype) return false
  if (Object.getOwnPropertySymbols(value).length > 0) return false
  const keys = Object.getOwnPropertyNames(value)
  const length = keys.length - 1
  if (value.length !== length) return false
  for (let index = 0; index < length; index += 1) {
    const key = String(index)
    if (keys[index] !== key) return false
    if (!walkPlainJson(Object.getOwnPropertyDescriptor(value, key)?.value, depth + 1)) return false
  }
  return true
}

function walkPlainObject(value: object, depth: number): boolean {
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  if (Object.getOwnPropertySymbols(value).length > 0) return false
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor?.enumerable || !walkPlainJson(descriptor.value, depth + 1)) return false
  }
  return true
}
