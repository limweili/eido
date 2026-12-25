import { createHash } from 'node:crypto'
import { Data } from 'effect'
import { ProfileRevisionCorruptionError } from '../src/persistence/profileRevisionKernel'
import { ProfileUnsupportedFutureVersionError } from '../src/persistence/profileServiceContract'
import type { SqliteOutput, SqliteRow } from './sqliteRuntime'

class ProfileColumnInvalid extends Data.TaggedError('ProfileColumnInvalid')<{
  message: string
}> {}

export function codeUnitCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export function sha256Hex(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex')
}

export function validSha256(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

export function nonNegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && !Object.is(value, -0)
}

export function positiveSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0
}

export function canonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const milliseconds = Date.parse(value)
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value
}

export function parseJson(json: string, label: string): unknown {
  try {
    return JSON.parse(json) as unknown
  } catch {
    throw new ProfileRevisionCorruptionError(`${label} is not valid JSON`)
  }
}

export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isObjectRecord(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(',')
}

export function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isUniqueStringArray(value: unknown): value is string[] {
  return Array.isArray(value)
    && value.every(nonEmptyString)
    && new Set(value).size === value.length
}

export function isNonEmptyStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0
    && value.every((entry) => typeof entry === 'string' && entry.length > 0)
}

export function readLiteralOne(row: SqliteRow | undefined, key: string): 1 {
  return readExpectedVersion(row, key, 1)
}

export function readExpectedVersion<Version extends number>(
  row: SqliteRow | undefined,
  key: string,
  expected: Version,
): Version {
  const version = readInteger(row, key)
  if (version > expected) {
    throw new ProfileUnsupportedFutureVersionError(`SQLite Profile ${key} is from a future version`)
  }
  if (version !== expected) {
    throw new ProfileRevisionCorruptionError(`SQLite Profile ${key} is invalid`)
  }
  return expected
}

export function readInteger(row: SqliteRow | undefined, key: string): number {
  const value = readColumn(row, key)
  const number = typeof value === 'bigint' ? Number(value) : value
  if (!Number.isSafeInteger(number) || Number(number) < 0) {
    throw new ProfileColumnInvalid({ message: `SQLite Profile ${key} is invalid` })
  }
  return Number(number)
}

export function readString(row: SqliteRow | undefined, key: string): string {
  return requireString(readColumn(row, key), key)
}

export function requireString(value: SqliteOutput | undefined, key: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new ProfileColumnInvalid({ message: `SQLite Profile ${key} is invalid` })
  }
  return value
}

export function readColumn(row: SqliteRow | undefined, key: string): SqliteOutput | undefined {
  if (!row || !(key in row)) return undefined
  return row[key]
}

export function deepEqualJson(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (typeof left !== typeof right || left === null || right === null) return false
  if (typeof left !== 'object') return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
      if (!deepEqualJson(left[index], right[index])) return false
    }
    return true
  }
  if (Array.isArray(right)) return false
  const leftObj = left as Record<string, unknown>
  const rightObj = right as Record<string, unknown>
  const leftKeys = Object.keys(leftObj)
  const rightKeys = Object.keys(rightObj)
  let leftDefined = 0
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index]!
    const leftVal = leftObj[key]
    if (leftVal === undefined) continue
    leftDefined += 1
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) return false
    if (!deepEqualJson(leftVal, rightObj[key])) return false
  }
  let rightDefined = 0
  for (let index = 0; index < rightKeys.length; index += 1) {
    if (rightObj[rightKeys[index]!] !== undefined) rightDefined += 1
  }
  return leftDefined === rightDefined
}
