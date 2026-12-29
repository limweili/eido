import { beforeEach, expect, vi } from 'vitest'
import { useGraph } from '../../src/graph/store'
import { store } from './liveEido'

export type StreamedRequest = { signal: AbortSignal; send: (text: string) => void; end: () => void; breakOff: () => void }
export const requests: StreamedRequest[] = []

export const useMadeUpKey = () => useGraph.setState(({ settings }) => ({
  settings: { ...settings, provider: 'openrouter', apiKey: 'made-up-key', model: 'made-up/model', models: ['made-up/model'] },
}))

export const useStreamedAnswers = () => beforeEach(() => {
  requests.length = 0
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/chat/completions')) return new Response('{}', { status: 500 })
    const signal = init!.signal!
    const encode = (data: string) => new TextEncoder().encode(`data: ${data}\n\n`)
    return new Response(new ReadableStream<Uint8Array>({
      start: (body) => {
        signal.addEventListener('abort', () => body.error(new DOMException('Aborted', 'AbortError')))
        requests.push({
          signal,
          send: (text) => body.enqueue(encode(JSON.stringify({ choices: [{ delta: { content: text } }] }))),
          end: () => {
            body.enqueue(encode(JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })))
            body.enqueue(encode('[DONE]'))
            body.close()
          },
          breakOff: () => body.error(new TypeError('Made-up lost connection')),
        })
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } })
  })
  useMadeUpKey()
})

export const request = async (index: number) => {
  await vi.waitFor(() => expect(requests.length).toBeGreaterThan(index))
  return requests[index]!
}

export const writing = (text: string) => vi.waitFor(() => expect(JSON.stringify(store().outputs)).toContain(text))
