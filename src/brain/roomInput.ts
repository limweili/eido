import type { AiHarnessSteerResult } from '../../electron/aiHarnessBridgeContract'

export type LiveMessage = Readonly<{ id: string; text: string; replyTo?: import('./roomReplies').RoomReply }>

const activeTurns = new Map<string, AbortController>()

export function beginRoomTurn(workKey: string, parent: AbortSignal) {
  const controller = new AbortController()
  activeTurns.set(workKey, controller)
  return {
    signal: AbortSignal.any([parent, controller.signal]),
    close: () => { activeTurns.delete(workKey) },
  }
}

export function stopRoomTurn(workKey: string, reason?: DOMException) {
  activeTurns.get(workKey)?.abort(reason)
}
export function groupInputKey(cardId: string, versionId: string) {
  return JSON.stringify(['group', cardId, versionId])
}

type Sender = (message: LiveMessage) => Promise<AiHarnessSteerResult>

const senders = new Map<string, Sender>()
const listeners = new Set<() => void>()

export function subscribeRoomInput(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function liveRoomInput(workKey?: string) {
  return workKey ? senders.get(workKey) : undefined
}

export function openRoomInput(workKey: string, send: Sender) {
  let closed = false
  let pending: Promise<AiHarnessSteerResult> | undefined
  const remove = () => {
    closed = true
    if (senders.get(workKey) !== submit) return
    senders.delete(workKey)
    listeners.forEach(listener => listener())
  }
  const submit: Sender = message => {
    if (closed || pending || senders.get(workKey) !== submit || !message.text.trim()
      || message.text.trimStart().startsWith('/')) return Promise.resolve('next-turn')
    pending = Promise.resolve().then(() => send(message)).catch((): AiHarnessSteerResult => 'uncertain').then(result => {
      if (result === 'uncertain') remove()
      pending = undefined
      return result
    })
    return pending
  }
  senders.set(workKey, submit)
  listeners.forEach(listener => listener())
  return async () => {
    remove()
    await pending
  }
}
