export function validatePreFollowUpReceiptMessage(message: unknown): void {
  if (!isPlainRecord(message)
    || !hasOnlyKeys(message, ['id', 'role', 'text', 'createdAt', 'status', 'toolSteps'])
    || !nonEmptyString(message.id)
    || !['user', 'assistant'].includes(message.role as string)
    || typeof message.text !== 'string' || !canonicalTimestamp(message.createdAt)
    || !['complete', 'streaming', 'stopped', 'failed'].includes(message.status as string)
    || !validToolSteps(message.toolSteps)) {
    throw new Error('not a current follow-up message')
  }
}

function validToolSteps(value: unknown): boolean {
  if (value === undefined) return true
  return Array.isArray(value) && value.every((step) => isPlainRecord(step)
    && hasOnlyKeys(step, ['kind', 'detail', 'title'])
    && nonEmptyString(step.kind)
    && typeof step.detail === 'string'
    && (step.title === undefined || typeof step.title === 'string'))
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key))
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

function canonicalTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const parsed = new Date(value)
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString() === value
}
