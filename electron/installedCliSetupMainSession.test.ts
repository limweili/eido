import { describe, expect, it, vi } from 'vitest'
import { assertCliSetupRequest, cliModelList, CLI_SETUP_STOPPING_CHANNEL, createInstalledCliSetupBridge, type CliSetupResult } from './cliSetupBridgeContract'
import { createInstalledCliSetupMainSession } from './installedCliSetupMainSession'
import type { listCliModels, runCliSetup } from './cliSetupProcess'

function fixture() {
  let receive!: (candidate: unknown) => void
  const send = vi.fn((_channel: string, provider: unknown) => receive(provider))
  const target = { mainFrame: { url: 'eido://app/' }, send }
  const event = { sender: target, senderFrame: target.mainFrame }
  const run = vi.fn<typeof runCliSetup>()
  const confirm = vi.fn(async () => true)
  const models = vi.fn<typeof listCliModels>(async () => [{ id: 'opus', name: 'Opus' }])
  const session = createInstalledCliSetupMainSession({ target, run, confirm, models })
  const bridge = createInstalledCliSetupBridge(request => session.route(event, [request]), listener => { receive = listener })
  return { run, models, confirm, bridge, event, session, send }
}

describe('desktop AI setup', () => {
  it('accepts only fixed operations from the active app frame and drops all raw output', async () => {
    const { session, event, run } = fixture()
    const request = { version: 1, operation: 'status', provider: 'codex' }
    for (const extra of [{ provider: 'other' }, { operation: 'exec' }, { command: 'other' },
      { version: 2 }, { args: [] }, { url: 'https://example.org' }]) {
      expect(() => assertCliSetupRequest({ ...request, ...extra })).toThrow('denied')
    }
    await expect(session.route({ ...event, senderFrame: { ...event.senderFrame } }, [request])).rejects.toThrow('denied')
    await expect(session.route({ ...event, sender: { ...event.sender } }, [request])).rejects.toThrow('denied')
    await expect(session.route(event, [request, 'extra'])).rejects.toThrow('denied')
    event.senderFrame.url = 'eido://app/?profile-review-policy=v1'
    await expect(session.route(event, [request])).rejects.toThrow('denied')
    expect(run).not.toHaveBeenCalled()
    const bridge = createInstalledCliSetupBridge(async () => ({ result: 'ready', output: 'private' }), () => undefined)
    await expect(bridge.request('codex', 'status')).rejects.toThrow('Unexpected AI setup response')
  })

  it('shares one model lookup per AI and keeps only plain names', async () => {
    const { bridge, models, run } = fixture()
    let answer!: (value: { id: string; name: string }[]) => void
    models.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const both = Promise.all([bridge.models('codex'), bridge.models('codex')])
    await vi.waitFor(() => expect(models).toHaveBeenCalledOnce())
    answer([{ id: 'gpt', name: 'GPT' }])
    await expect(both).resolves.toEqual([[{ id: 'gpt', name: 'GPT' }], [{ id: 'gpt', name: 'GPT' }]])
    expect(run).not.toHaveBeenCalled()
    expect(cliModelList('text')).toEqual([])
    expect(cliModelList([null, { id: '--flag value' }, { id: 'a b' }, { id: 'ok', name: 'O\u001b[1mK' }, { id: 'ok', name: 'again' }, { id: 'bare' }]))
      .toEqual([{ id: 'ok', name: 'O[1mK' }, { id: 'bare', name: 'bare' }])
    expect(cliModelList(Array.from({ length: 300 }, (_, i) => ({ id: 'm' + i })))).toHaveLength(100)
  })

  it('rechecks the selected provider before and after an explicit action', async () => {
    const { bridge, run, confirm } = fixture()
    run.mockResolvedValueOnce('missing').mockResolvedValueOnce('installed').mockResolvedValueOnce('signed-out')
    await expect(bridge.request('codex', 'install')).resolves.toBe('signed-out')
    expect(confirm).toHaveBeenCalledExactlyOnceWith('codex', 'install')
    run.mockResolvedValueOnce('signed-out').mockResolvedValueOnce('ready').mockResolvedValueOnce('ready')
    await expect(bridge.request('codex', 'login')).resolves.toBe('ready')
    expect(run.mock.calls.map(c => c[1])).toEqual(['status', 'install', 'status', 'status', 'login', 'status'])
    expect(run.mock.calls.map(c => typeof c[3])).toEqual(['undefined', 'function', 'undefined', 'undefined', 'function', 'undefined'])
    expect(run.mock.calls.every(c => c[0] === 'codex')).toBe(true)
  })

  it('updates a tool only after consent and then reads its models again', async () => {
    const { bridge, run, confirm, models } = fixture()
    confirm.mockResolvedValueOnce(false)
    await expect(bridge.request('codex', 'update')).resolves.toBe('cancelled')
    expect(run).not.toHaveBeenCalled()
    models.mockImplementationOnce(() => new Promise(() => undefined))
    void bridge.models('codex')
    run.mockResolvedValueOnce('ready')
    await expect(bridge.request('codex', 'update')).resolves.toBe('ready')
    expect(confirm).toHaveBeenLastCalledWith('codex', 'update')
    expect(run.mock.calls.map(call => call[1])).toEqual(['update'])
    await expect(bridge.models('codex')).resolves.toEqual([{ id: 'opus', name: 'Opus' }])
  })

  it('runs no updater when the window closes during consent, and waits for a running one at quit', async () => {
    const closing = fixture()
    closing.confirm.mockImplementationOnce(async () => { await Promise.resolve(); void closing.session.close(); return true })
    await expect(closing.bridge.request('codex', 'update')).resolves.toBe('cancelled')
    expect(closing.run).not.toHaveBeenCalled()

    const { bridge, run, session, send } = fixture()
    let end!: (result: CliSetupResult) => void
    run.mockImplementationOnce((_provider, _action, _signal, onStopping) => new Promise(resolve => { onStopping!(); end = resolve }))
    const updating = bridge.request('codex', 'update')
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith(CLI_SETUP_STOPPING_CHANNEL, 'codex'))
    run.mockResolvedValueOnce('signed-out')
    await expect(bridge.request('codex', 'status')).resolves.toBe('signed-out')
    const closed = vi.fn()
    const quit = session.close().then(closed)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(closed).not.toHaveBeenCalled()
    end('ready')
    await quit
    await expect(updating).resolves.toBe('cancelled')
  })

  it.each(['ready', 'failed'] as const)('reads no models while the tool is updated, and reads them once after it (%s)', async (answer) => {
    const { bridge, run, models } = fixture()
    let end!: (result: CliSetupResult) => void
    run.mockImplementationOnce(() => new Promise(resolve => { end = resolve }))
    const updating = bridge.request('codex', 'update')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    const waiting = [bridge.models('codex'), bridge.models('codex')]
    await expect(bridge.models('claude-code')).resolves.toHaveLength(1)
    expect(models.mock.calls.map(call => call[0])).toEqual(['claude-code'])
    end(answer)
    await expect(updating).resolves.toBe(answer)
    await expect(Promise.all(waiting)).resolves.toEqual([[{ id: 'opus', name: 'Opus' }], [{ id: 'opus', name: 'Opus' }]])
    expect(models.mock.calls.map(call => call[0])).toEqual(['claude-code', 'codex'])
  })

  it('starts no tool for a waiting model menu when Eido closes during an update', async () => {
    const { bridge, run, models, session } = fixture()
    let end!: (result: CliSetupResult) => void
    run.mockImplementationOnce(() => new Promise(resolve => { end = resolve }))
    void bridge.request('codex', 'update')
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce())
    const waiting = bridge.models('codex')
    const closing = session.close()
    end('ready')
    await closing
    await expect(waiting).resolves.toEqual([])
    expect(models).not.toHaveBeenCalled()
  })

  it.each(['ready', 'signed-out', 'missing', 'unknown', 'failed', 'installed', 'cancelled', 'timeout', 'still-running', 'unchanged'] as const)('passes the answer %s to the screen', async (answer) => {
    const bridge = createInstalledCliSetupBridge(async () => answer, () => undefined)
    await expect(bridge.request('codex', 'update')).resolves.toBe(answer)
  })

  it('keeps sharing the new model lookup when the one from before an update ends late', async () => {
    const { bridge, run, models } = fixture()
    const answers: ((list: { id: string; name: string }[]) => void)[] = []
    models.mockImplementation(() => new Promise(resolve => { answers.push(resolve) }))
    const old = bridge.models('codex')
    run.mockResolvedValueOnce('ready')
    await bridge.request('codex', 'update')
    const fresh = [bridge.models('codex')]
    answers[0]!([])
    await old
    fresh.push(bridge.models('codex'))
    expect(models).toHaveBeenCalledTimes(2)
    answers[1]!([{ id: 'gpt', name: 'GPT' }])
    await expect(Promise.all(fresh)).resolves.toEqual([[{ id: 'gpt', name: 'GPT' }], [{ id: 'gpt', name: 'GPT' }]])
  })

  it('will not overwrite a working setup, assume failure means missing or repeat an install', async () => {
    const { bridge, run, confirm } = fixture()
    for (const result of ['ready', 'signed-out', 'unknown', 'failed', 'timeout'] as const) {
      run.mockResolvedValueOnce(result)
      await expect(bridge.request('claude-code', 'install')).resolves.toBe(result)
    }
    expect(confirm).not.toHaveBeenCalled()
    run.mockResolvedValueOnce('missing').mockResolvedValueOnce('installed').mockResolvedValueOnce('missing')
    await expect(bridge.request('claude-code', 'install')).resolves.toBe('installed')
    run.mockRejectedValueOnce(new Error('private path'))
    await expect(bridge.request('antigravity', 'status')).resolves.toBe('failed')
  })

  it('cancels cleanly when native consent is declined or the window closes during consent', async () => {
    const { bridge, run, confirm, session } = fixture()
    run.mockResolvedValue('missing')
    confirm.mockResolvedValueOnce(false).mockImplementationOnce(async () => { session.close(); return true })
    await expect(bridge.request('codex', 'install')).resolves.toBe('cancelled')
    await expect(bridge.request('codex', 'install')).resolves.toBe('cancelled')
    expect(run.mock.calls.map(c => c[1])).toEqual(['status', 'status'])
    await expect(bridge.request('codex', 'status')).rejects.toThrow('denied')
  })

  it('deduplicates per provider and cancels an active request without touching other tools', async () => {
    const { bridge, run, session } = fixture()
    run.mockImplementation((_provider, _action, signal) => new Promise<CliSetupResult>(resolve => {
      signal.addEventListener('abort', () => resolve('failed'), { once: true })
    }))
    const first = bridge.request('codex', 'status')
    const duplicate = bridge.request('codex', 'status')
    const second = bridge.request('antigravity', 'status')
    await expect(bridge.request('codex', 'install')).resolves.toBe('failed')
    expect(run).toHaveBeenCalledTimes(2)
    await bridge.request('codex', 'cancel')
    await expect(Promise.all([first, duplicate])).resolves.toEqual(['cancelled', 'cancelled'])
    expect(run.mock.calls[1]![2].aborted).toBe(false)
    session.close()
    await expect(second).resolves.toBe('cancelled')
  })

  it('tells only the row whose sign-in or install reached its time limit', async () => {
    const { bridge, run, send } = fixture()
    const other = vi.fn()
    const stopping = vi.fn()
    const limits = new Map<string, () => void>()
    const answers = new Map<string, (result: CliSetupResult) => void>()
    run.mockImplementation((provider, action, _signal, onStopping) => action === 'status' ? Promise.resolve(provider === 'codex' ? 'missing' : 'signed-out')
      : new Promise(resolve => { limits.set(provider, onStopping!); answers.set(provider, resolve) }))
    const first = bridge.request('codex', 'install', stopping)
    const second = bridge.request('antigravity', 'login', other)
    await vi.waitFor(() => expect(answers.size).toBe(2))
    limits.get('codex')!()
    expect(stopping).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledExactlyOnceWith(CLI_SETUP_STOPPING_CHANNEL, 'codex')
    expect(other).not.toHaveBeenCalled()
    send.mockImplementation(() => { throw new Error('window closed') })
    expect(limits.get('antigravity')!).not.toThrow()
    answers.get('codex')!('timeout')
    answers.get('antigravity')!('timeout')
    await expect(Promise.all([first, second])).resolves.toEqual(['timeout', 'timeout'])
    send.mockReset()
    expect(run.mock.calls.filter(call => call[1] === 'status').every(call => call[3] === undefined)).toBe(true)
  })

  it.each(['answered', 'failed'])('forgets a row when its request has %s and keeps it while a cancel runs', async (ending) => {
    let receive!: (candidate: unknown) => void
    let end!: () => void
    const bridge = createInstalledCliSetupBridge(request => request.operation === 'cancel' ? Promise.resolve('cancelled')
      : new Promise((resolve, reject) => { end = () => ending === 'answered' ? resolve('timeout') : reject(new Error('closed')) }), listener => { receive = listener })
    const stopping = vi.fn()
    const login = bridge.request('codex', 'login', stopping)
    await bridge.request('codex', 'cancel')
    receive('codex')
    expect(stopping).toHaveBeenCalledOnce()
    end()
    await login.catch(() => undefined)
    receive('codex')
    expect(stopping).toHaveBeenCalledOnce()
  })

  it.each([
    ['the first check', 2_000, 1],
    ['a sign-in', 2_000, 2],
    ['a sign-in', 60_000, 2],
    ['the last check', 2_000, 3],
    ['a model list', 2_000, 0],
  ])('waits at quit until %s has stopped, for at most 3 seconds (%i)', async (_what, needs, slowCall) => {
    vi.useFakeTimers()
    try {
      const { bridge, run, models, session } = fixture()
      const stops = <T>(signal: AbortSignal, answer: T, after = needs) => new Promise<T>(resolve => {
        signal.addEventListener('abort', () => setTimeout(resolve, after, answer), { once: true })
      })
      const answers = ['signed-out', 'ready', 'ready'] as const
      run.mockImplementation((_provider, _action, signal) => {
        const call = run.mock.calls.length
        return call === slowCall ? stops(signal, answers[call - 1]!) : Promise.resolve(answers[call - 1]!)
      })
      models.mockImplementation((provider, signal) => stops(signal, [], provider === 'antigravity' ? 0 : needs)
        .then(list => provider === 'antigravity' ? Promise.reject(new Error('stopped')) : list))
      void bridge.models('antigravity')
      void (slowCall ? bridge.request('codex', 'login') : bridge.models('codex'))
      await vi.advanceTimersByTimeAsync(10)
      expect(run).toHaveBeenCalledTimes(slowCall)
      const closed = vi.fn()
      void session.close().then(closed)
      await vi.advanceTimersByTimeAsync(Math.min(needs, 3_000) - 100)
      expect(closed).not.toHaveBeenCalled()
      void session.close().then(closed)
      await vi.advanceTimersByTimeAsync(200)
      expect(closed).toHaveBeenCalledTimes(2)
      expect(run).toHaveBeenCalledTimes(slowCall)
    } finally { vi.useRealTimers() }
  })

  it('does not wait at quit for an open question or for tools that have ended', async () => {
    const { bridge, run, confirm, session } = fixture()
    run.mockResolvedValue('missing')
    confirm.mockReturnValue(new Promise(() => undefined))
    await bridge.request('antigravity', 'status')
    void bridge.request('codex', 'install')
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce())
    await session.close()
  })

  it.each(['status', 'login', 'install'] as const)('does not call a tool cancelled when its %s did not stop', async (stuck) => {
    const { bridge, run } = fixture()
    const before = { status: 'unknown', login: 'signed-out', install: 'missing' } as const
    run.mockImplementation((_provider, action, signal) => action !== stuck ? Promise.resolve(before[stuck])
      : new Promise<CliSetupResult>(resolve => { signal.addEventListener('abort', () => resolve('still-running'), { once: true }) }))
    const result = bridge.request('codex', stuck)
    await vi.waitFor(() => expect(run.mock.calls.some(call => call[1] === stuck)).toBe(true))
    await bridge.request('codex', 'cancel')
    await expect(result).resolves.toBe('still-running')
  })
})
