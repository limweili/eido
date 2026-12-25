import { comparePng } from './pixels.mjs'

export function differences(left, right, at = '', found = []) {
  if (Object.is(left, right)) return found
  if (Buffer.isBuffer(left) && Buffer.isBuffer(right)) {
    const pixels = comparePng(left, right)
    if (pixels) found.push({ at, pixels })
    return found
  }
  const plain = (value) => value !== null && typeof value === 'object' && !Buffer.isBuffer(value)
  if (!plain(left) || !plain(right) || Array.isArray(left) !== Array.isArray(right)) {
    found.push({ at, old: brief(left), new: brief(right) })
    return found
  }
  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const inner = `${at}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`
    if (!Object.hasOwn(left, key)) found.push({ at: inner, new: brief(right[key]) })
    else if (!Object.hasOwn(right, key)) found.push({ at: inner, old: brief(left[key]) })
    else differences(left[key], right[key], inner, found)
  }
  return found
}

function brief(value) {
  if (value === undefined) return '<undefined>'
  const text = Buffer.isBuffer(value) ? `<${value.length} bytes>` : JSON.stringify(value)
  return text.length > 300 ? `${text.slice(0, 300)}...` : text
}
