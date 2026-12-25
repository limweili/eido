export type UpdateQuitClaim = Readonly<{
  take(): boolean
  isTaken(): boolean
  release(): void
  deferQuit(): boolean
}>

export function createUpdateQuitClaim(options: Readonly<{
  quitStarted(): boolean
  requestQuit(): void
}>): UpdateQuitClaim {
  let taken = false
  let quitWaiting = false

  return Object.freeze({
    take() {
      if (taken || options.quitStarted()) return false
      taken = true
      return true
    },
    isTaken: () => taken,
    release() {
      if (!taken) return
      taken = false
      if (!quitWaiting) return
      quitWaiting = false
      options.requestQuit()
    },
    deferQuit() {
      if (taken) quitWaiting = true
      return taken
    },
  })
}
