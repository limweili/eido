const REPORT_INTERVAL_MS = 250

let send: (() => void) | undefined
let sentAt = -Infinity

export function reportProfileProgress(): void {
  if (!send) return
  const now = performance.now()
  if (now - sentAt < REPORT_INTERVAL_MS) return
  sentAt = now
  try {
    send()
  } catch {
  }
}

export async function withProfileProgress<Result>(
  report: () => void,
  operation: () => Promise<Result>,
): Promise<Result> {
  const previous = send
  send = report
  sentAt = -Infinity
  try {
    return await operation()
  } finally {
    send = previous
  }
}
