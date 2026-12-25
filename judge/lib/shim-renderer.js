(() => {
  const start = window.__eidoJudgeState
  let now = start.now
  let seed = start.seed >>> 0
  const next = () => {
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (t ^ (t >>> 14)) >>> 0
  }
  const fill = (view) => {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength)
    for (let i = 0; i < bytes.length; i++) bytes[i] = next() & 255
    return view
  }
  Object.defineProperty(crypto, 'getRandomValues', { value: fill, configurable: true })
  Object.defineProperty(crypto, 'randomUUID', {
    configurable: true,
    value: () => {
      const b = fill(new Uint8Array(16))
      b[6] = (b[6] & 0x0f) | 0x40
      b[8] = (b[8] & 0x3f) | 0x80
      const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('')
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
    },
  })
  Math.random = () => next() / 2 ** 32
  const RealDate = Date
  class JudgeDate extends RealDate {
    constructor(...args) { super(...(args.length === 0 ? [now] : args)) }
    static now() { return now }
  }
  window.Date = JudgeDate
  window.__eidoJudgeSetNow = (value) => { now = value }

  let held = []
  const text = () => held.find(({ type }) => type === 'text/plain')?.value ?? ''
  const transfer = () => {
    const data = new DataTransfer()
    for (const { type, value } of held) typeof value === 'string' ? data.setData(type, value) : data.items.add(value)
    return data
  }
  const send = (kind) => {
    const data = kind === 'paste' ? transfer() : new DataTransfer()
    const event = new ClipboardEvent(kind, { clipboardData: data, bubbles: true, cancelable: true })
    const at = document.activeElement ?? document.body
    const handled = !at.dispatchEvent(event)
    if (kind === 'paste') {
      if (!handled) realCommand('insertText', false, text())
      return
    }
    if (handled) held = [...data.types].map((type) => ({ type, value: data.getData(type) }))
    else {
      const chosen = 'selectionStart' in at ? at.value.slice(at.selectionStart, at.selectionEnd) : String(getSelection())
      if (!chosen) return
      held = [{ type: 'text/plain', value: chosen }]
      if (kind === 'cut') realCommand('delete')
    }
  }
  const realCommand = document.execCommand.bind(document)
  document.execCommand = (name, ...rest) => {
    if (!['copy', 'cut', 'paste'].includes(String(name).toLowerCase())) return realCommand(name, ...rest)
    send(String(name).toLowerCase())
    return true
  }
  window.addEventListener('keydown', (event) => {
    const kind = (event.ctrlKey || event.metaKey) && !event.altKey && { c: 'copy', x: 'cut', v: 'paste' }[event.key.toLowerCase()]
    if (!kind || event.defaultPrevented) return
    event.preventDefault()
    send(kind)
  })
  for (const kind of ['copy', 'cut', 'paste']) {
    window.addEventListener(kind, (event) => {
      if (!event.isTrusted) return
      event.preventDefault()
      event.stopImmediatePropagation()
      throw new Error(`The page tried to ${kind} with the real clipboard`)
    }, true)
  }
  const clipboard = {
    writeText: async (value) => { held = [{ type: 'text/plain', value: String(value) }] },
    readText: async () => text(),
    write: async (items) => {
      held = []
      for (const item of items) for (const type of item.types) {
        const blob = await item.getType(type)
        held.push({ type, value: type.startsWith('text/') ? await blob.text() : new File([blob], 'image', { type }) })
      }
    },
    read: async () => [new ClipboardItem(Object.fromEntries(held.map(({ type, value }) => [type, typeof value === 'string' ? new Blob([value], { type }) : value])))],
  }
  Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true })
  window.__eidoJudgeClipboard = {
    read: () => held.map(({ type, value }) => ({ type, value: typeof value === 'string' ? value : `<${value.size} bytes>` })),
    write: (entries) => { held = entries.map(({ type, value, base64, name }) => ({ type, value: base64 === undefined ? value : new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name ?? 'image', { type }) })) },
  }
})()
