import { cut, deltaFrame, eventFrame, fail, hold, raw, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')

export default [{
  id: 'ai-first-send', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({
      first: { at: [0, 0], body: 'Bees dance to share a food map.' },
      second: { at: [0, 260], body: 'Ants lay scent trails.' },
      avoided: { at: [0, 520], body: 'Birds use song.' },
      empty: { at: [0, 780], body: '' },
      ask: { at: [520, 200], kind: 'askAi' },
    })
    record('wires', await s.wire([c.first, c.ask], [c.second, c.ask, { strength: 'weak' }], [c.avoided, c.ask, { polarity: 'pushesAgainst', reason: 'Not insects' }], [c.empty, c.ask]))
    await s.show(c.ask)
    s.provider.chat(say('Hel', 'lo ', hold('middle'), 'there'))
    await s.ask(c.ask, 'How do insects share maps?')
    await s.provider.reached('middle')
    await s.card(c.ask).getByText('Hello').waitFor()
    record('while-running', await s.text(c.ask))
    s.provider.release('middle')
    await s.idle(c.ask)
    record('after', await s.seen(c.ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-follow-ups-and-versions', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({
      note: { at: [0, 0], body: 'The bridge is 40 metres long.' },
      ask: { at: [420, 0], kind: 'askAi', body: 'Saved question on the Card' },
      after: { at: [1000, 0], kind: 'askAi' },
      bare: { at: [420, 420], kind: 'askAi' },
      wired: { at: [1000, 420], kind: 'askAi' },
    })
    await s.wire([c.note, c.ask], [c.ask, c.after], [c.note, c.wired])
    await s.show(c.bare)
    record('bare-send-enabled', await s.card(c.bare).getByRole('button', { name: 'Send', exact: true }).isEnabled())
    s.provider.chat(say('One wired answer.'))
    await s.asked(c.wired, '')
    record('no-question-with-a-wire', await s.seen(c.wired))
    s.provider.chat(say('Rerun answer.'))
    await s.rerun(c.wired)
    record('rerun-without-a-question', await s.seen(c.wired))
    s.provider.chat(say('Answer one is about length.'))
    await s.asked(c.ask, '')
    record('saved-card-text', await s.seen(c.ask))
    s.provider.chat(say('Answer two.'))
    await s.asked(c.ask, 'And how wide?')
    record('second', await s.seen(c.ask))
    await s.edit([['card.update-content', { cardId: c.note, body: 'The bridge is 55 metres long.' }]])
    await s.card(c.note).getByText('55 metres').waitFor()
    s.provider.chat(say('Answer three.'))
    await s.asked(c.ask, 'Check the length again.')
    record('third-after-a-note-edit', await s.seen(c.ask))
    const first = s.card(c.ask).getByRole('listitem').filter({ hasText: 'Answer one is about length.' })
    await first.hover()
    await first.getByRole('button', { name: 'Reply' }).click()
    s.provider.chat(say('Answer in reply.'))
    await s.asked(c.ask, 'Say more about this one.')
    record('reply-to-an-answer', await s.seen(c.ask))
    for (const turn of [2, 3]) {
      s.provider.chat(say(`Version ${turn} answer.`))
      await s.rerun(c.ask)
      record(`version-${turn}`, await s.seen(c.ask))
    }
    const versions = s.card(c.ask).getByRole('group', { name: 'Versions' })
    s.provider.chat(say('Downstream of the active version.'))
    await s.asked(c.after, 'Use it.')
    record('downstream-active', await s.seen(c.after))
    await s.show(c.ask)
    await versions.getByRole('button', { name: 'v1', exact: true }).click()
    await versions.getByRole('button', { name: 'Keep', exact: true }).click()
    await versions.getByRole('button', { name: 'v3', exact: true }).click()
    s.provider.chat(say('Downstream of the kept version.'))
    await s.rerun(c.after)
    record('downstream-kept', await s.seen(c.after))
    await s.show(c.ask)
    await versions.getByRole('button', { name: 'New version', exact: true }).click()
    record('empty-version', await s.seen(c.ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-stream-bodies', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await s.show(ask)
    const word = Buffer.from(deltaFrame('naïve 日本 done'))
    const split = word.indexOf(Buffer.from('日')) + 1
    const bodies = {
      windowsLines: raw(deltaFrame('Windows ').replaceAll('\n', '\r\n'), deltaFrame('lines').replaceAll('\n', '\r\n')),
      splitCharacter: raw(word.subarray(0, split), hold('split'), word.subarray(split)),
      comments: raw(': OPENROUTER PROCESSING\n\n', deltaFrame('After '), ': keep alive\n\n', deltaFrame('comments')),
      brokenFrame: raw(deltaFrame('Before '), 'data: {"choices":[{"delta":\n\n', deltaFrame('after')),
      lastLineOpen: raw(deltaFrame('Kept. '), deltaFrame('Tail').trimEnd()),
      wholeMessage: raw(eventFrame({ choices: [{ message: { content: 'Whole message' } }] })),
      cutForLength: raw(deltaFrame('Partial words'), eventFrame({ choices: [{ delta: {}, finish_reason: 'length' }] }), eventFrame('[DONE]')),
      usageOnly: raw(eventFrame({ choices: [{ delta: {} }], usage: { prompt_tokens: 9, completion_tokens: 0 } }), eventFrame('[DONE]')),
      citations: raw(deltaFrame('Cited.'), eventFrame({ choices: [{ delta: { annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'Example A' } }] } }] }), eventFrame('[DONE]')),
      errorInside: raw(deltaFrame('Some text'), eventFrame({ error: { code: 502, message: 'Provider gave up' } })),
      errorOnly: raw(eventFrame({ error: { code: 502, message: 'Provider gave up' } })),
      empty: raw(),
      markdown: say('# Title\n\n- one\n- **two**\n\n```js\nlet a = 1\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |'),
    }
    for (const [name, body] of Object.entries(bodies)) {
      s.provider.chat(body)
      await s.ask(ask, `Question ${name}`)
      await s.provider.count(1)
      if (name === 'splitCharacter') { await s.provider.reached('split'); s.provider.release('split') }
      await s.idle(ask)
      s.provider.clear()
      record(name, await s.seen(ask))
      await s.dismiss()
    }
    await s.finish()
    record('saved', s.saved().card)
  },
}, {
  id: 'ai-http-errors', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await s.show(ask)
    s.provider.chat(say('A good first answer.'))
    await s.asked(ask, 'First question')
    record('good', await s.seen(ask))
    const failures = {
      badKey: fail(401, '{"error":{"message":"No auth"}}'), noCredit: fail(402, '{"error":{"message":"Insufficient credits"}}'), refused: fail(403, 'moderation'),
      timeout: fail(408), limited: fail(429, 'slow down', { 'retry-after': '1' }), server: fail(500, 'boom'), gateway: fail(502), unavailable: fail(503, '<html>busy</html>'),
      plain: fail(400, 'bad request'), tooLarge: fail(413, '<html>too large</html>'), context: fail(400, "This endpoint's maximum context length is 32768 tokens. However, you requested 40000 tokens."),
      redirect: fail(302, '', { location: 'https://example.com/steal' }), reset: { reset: true },
    }
    for (const [name, script] of Object.entries(failures)) {
      s.provider.chat(...(name === 'timeout' ? Array(12).fill(script) : [script]))
      await s.ask(ask, `Question ${name}`)
      await s.provider.count(1)
      await s.idle(ask)
      s.provider.clear()
      const seen = await s.seen(ask)
      if (name === 'timeout') Object.assign(seen, { requests: seen.requests.filter((request, index, all) => index === all.findIndex((other) => JSON.stringify(other) === JSON.stringify(request))), sentAgain: seen.requests.length > 1 })
      record(name, seen)
      await s.dismiss()
    }
    s.provider.chat(say('Recovered.'))
    await s.asked(ask, 'Last question')
    record('recovered', await s.seen(ask))
    record('windows', (await s.storage())['eido-v3-model-windows'] ?? null)
    await s.finish()
    record('saved', s.saved().card)
  },
}, {
  id: 'ai-cut-and-stop', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({
      cut: { at: [0, 0], kind: 'askAi' }, before: { at: [420, 0], kind: 'askAi' }, during: { at: [840, 0], kind: 'askAi' },
      removed: { at: [0, 420], kind: 'askAi' }, stays: { at: [420, 420], kind: 'askAi' },
    })
    await s.show(c.before)
    const stop = (id) => s.card(id).getByRole('button', { name: 'Stop', exact: true }).click()
    s.provider.chat(say('Two ', 'words ', hold('cut'), cut))
    await s.ask(c.cut, 'Cut me')
    await s.card(c.cut).getByText('Two words').waitFor()
    s.provider.release('cut')
    await s.idle(c.cut)
    record('cut', await s.seen(c.cut))
    s.provider.chat(say('Fresh answer.'))
    await s.asked(c.cut, 'After the cut')
    record('after-cut', await s.seen(c.cut))
    s.provider.chat({ ...say('Never shown'), before: 'headers' })
    await s.ask(c.before, 'Stop before any text')
    await s.provider.reached('headers')
    await stop(c.before)
    await s.idle(c.before)
    await s.provider.releaseAbandoned('headers')
    await until(() => s.provider.requests[0].closedEarly, 'the request to be aborted')
    record('stopped-before-text', await s.seen(c.before))
    s.provider.chat(say('Half an ', 'answer ', hold('half'), 'never'))
    await s.ask(c.during, 'Stop in the middle')
    await s.card(c.during).getByText('Half an answer').waitFor()
    await s.card(c.during).getByRole('button', { name: 'Stop', exact: true }).dblclick()
    await s.idle(c.during)
    await until(() => s.provider.requests[0].closedEarly, 'the request to be aborted')
    await s.provider.releaseAbandoned('half')
    record('stopped-in-the-middle', await s.seen(c.during))
    await s.card(c.during).getByRole('button', { name: 'Edit and resend' }).click()
    record('resend-draft', await s.box(c.during).inputValue())
    s.provider.chat(say('Whole answer.'))
    await s.asked(c.during)
    record('resent', await s.seen(c.during))
    s.provider.chat(say('Too late ', hold('removed'), 'for this'))
    await s.ask(c.removed, 'Delete me while I run')
    await s.card(c.removed).getByText('Too late').waitFor()
    await s.edit([['card.delete', { cardId: c.removed }]])
    await s.card(c.removed).waitFor({ state: 'detached' })
    await s.provider.releaseAbandoned('removed')
    s.provider.chat(say('Still fine.'))
    await s.asked(c.stays, 'Other Card still works')
    record('after-delete', await s.seen(c.stays))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-restart-during-run', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ closed: { at: [0, 0], kind: 'askAi' }, killed: { at: [420, 0], kind: 'askAi' } })
    await s.show(c.closed)
    s.provider.chat(say('Kept before ', 'closing ', hold('closing'), 'lost'))
    await s.ask(c.closed, 'Close the app now')
    await s.card(c.closed).getByText('Kept before closing').waitFor()
    await until(() => /Kept before closing/.test(JSON.stringify(s.saved().card)), 'the partial answer to be saved')
    record('saved-while-running', s.saved().card)
    await world.close()
    s.provider.release('closing')
    record('saved-after-close', s.saved().card)
    s.provider.take()
    await s.open()
    await s.show(c.closed)
    record('reopened', await s.seen(c.closed))
    s.provider.chat(say('Kept before ', 'the kill ', hold('killing'), 'lost'))
    await s.ask(c.killed, 'Kill the app now')
    await s.card(c.killed).getByText('Kept before the kill').waitFor()
    await until(() => /Kept before the kill/.test(JSON.stringify(s.saved().card)), 'the partial answer to be saved')
    await s.kill()
    s.provider.release('killing')
    record('saved-after-kill', s.saved().card)
    s.provider.take()
    await s.open()
    await s.show(c.killed)
    record('reopened-after-kill', await s.seen(c.killed))
    s.provider.chat(say('Works again.'))
    await s.asked(c.killed, 'Try again')
    record('sent-after-kill', await s.seen(c.killed))
    s.provider.chat(say('This one too.'))
    await s.asked(c.closed, 'Try again')
    record('sent-after-close', await s.seen(c.closed))
    await s.finish()
    record('saved', s.saved())
  },
}]
