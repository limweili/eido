export const CHUNK_BATCH_MS = 50

export type ChunkBatch = Readonly<{
  push: (chunk: string) => void
  flush: () => void
  drop: () => void
  close: () => void
}>

export function createChunkBatch(write: (text: string) => boolean): ChunkBatch {
  let pending = ''
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = () => {
    if (!pending) return
    const text = pending
    pending = ''
    if (!write(text)) pending = text + pending
  }

  const openWindow = () => {
    timer = setTimeout(() => {
      timer = undefined
      if (pending) openWindow()
    }, CHUNK_BATCH_MS)
    flush()
  }

  const drop = () => {
    clearTimeout(timer)
    timer = undefined
    pending = ''
  }

  return {
    push(chunk) {
      if (closed) return
      pending += chunk
      if (timer === undefined) openWindow()
    },
    flush,
    drop,
    close() {
      closed = true
      drop()
    },
  }
}
