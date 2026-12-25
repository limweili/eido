export async function waitForProfileProofDriver(
  input: AsyncIterable<Uint8Array>,
  timeoutMs = 45_000,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Packaged Profile proof driver timed out')), timeoutMs)
  })
  const released = (async () => {
    for await (const chunk of input) {
      if (chunk.byteLength > 0) throw new Error('Packaged Profile proof driver sent unexpected input')
    }
  })()
  try {
    await Promise.race([released, deadline])
  } finally {
    clearTimeout(timer)
  }
}
