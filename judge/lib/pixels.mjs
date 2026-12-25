import { inflateSync } from 'node:zlib'

export function decodePng(png) {
  let at = 8
  let width, height, channels
  const data = []
  while (at < png.length) {
    const size = png.readUInt32BE(at)
    const type = png.toString('latin1', at + 4, at + 8)
    const body = png.subarray(at + 8, at + 8 + size)
    if (type === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4)
      if (body[8] !== 8 || ![2, 6].includes(body[9]) || body[12] !== 0) throw new Error('Unsupported screenshot format')
      channels = body[9] === 6 ? 4 : 3
    } else if (type === 'IDAT') data.push(body)
    at += size + 12
  }
  const raw = inflateSync(Buffer.concat(data))
  const stride = width * channels
  const out = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    for (let x = 0; x < stride; x++) {
      const value = raw[y * (stride + 1) + 1 + x]
      const a = x >= channels ? out[y * stride + x - channels] : 0
      const b = y ? out[(y - 1) * stride + x] : 0
      const c = x >= channels && y ? out[(y - 1) * stride + x - channels] : 0
      let add = 0
      if (filter === 1) add = a
      else if (filter === 2) add = b
      else if (filter === 3) add = (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      out[y * stride + x] = value + add
    }
  }
  return { width, height, channels, pixels: out }
}

export function comparePng(left, right) {
  if (left.equals(right)) return undefined
  const a = decodePng(left); const b = decodePng(right)
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels) return { size: [a.width, a.height, b.width, b.height] }
  let changed = 0; let worst = 0
  let [x0, y0, x1, y1] = [a.width, a.height, -1, -1]
  for (let i = 0; i < a.pixels.length; i += a.channels) {
    let delta = 0
    for (let c = 0; c < a.channels; c++) delta = Math.max(delta, Math.abs(a.pixels[i + c] - b.pixels[i + c]))
    if (!delta) continue
    changed++; worst = Math.max(worst, delta)
    const x = (i / a.channels) % a.width; const y = Math.floor(i / a.channels / a.width)
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
  }
  return changed ? { changed, worst, area: [x0, y0, x1, y1] } : undefined
}
