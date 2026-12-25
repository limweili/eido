import { animationsDone, begin, boardFile, both, button, card, finish, nextFrames, note, picture, run, until, wire } from '../lib/screens.mjs'
import { AT, head, lines, scrollAll, view } from '../lib/screens-gaps.mjs'

const area = 'screens'
const longText = (word, count) => Array.from({ length: count }, (_, index) => `${word} ${index + 1} keeps its own words.`).join('\n\n')

const conversation = (more = {}) => ({
  settings: { topic: 'Friday or Monday?', style: 'debate', turnsPerParticipant: 2 },
  participants: [
    { cardId: 'plan', name: 'Growth', model: 'openai/gpt-5', role: 'Speak for **growth**.', participantMods: [{ cardId: 'mod-1', label: 'Tone', instructions: ['Stay calm.', 'Use *short* lines.'] }, { cardId: 'mod-2', label: 'Silent', instructions: [] }] },
    { cardId: 'risk', name: 'Quality', model: 'judge/unknown-model', role: '' },
  ],
  sharedContext: [{ cardId: 'plan', label: 'Plan', text: '# Plan\n\n- one\n- two' }, { cardId: 'nameless', label: '', text: 'First line names it\nSecond line' }, { cardId: 'bare', label: '', text: '' }],
  topLevelMods: [{ cardId: 'mod-3', label: 'Length', instructions: ['Keep it brief.'] }],
  turns: [
    { speakerName: 'Growth', participantCardId: 'plan', currentTurn: 1, totalTurns: 2, instruction: 'Open the talk.' },
    { speakerName: 'Quality', participantCardId: 'risk', currentTurn: 1, totalTurns: 2, instruction: longText('Turn', 40) },
    { speakerName: 'Growth', participantCardId: 'plan', currentTurn: 2, totalTurns: 2, instruction: '' },
  ],
  ...more,
})

const transcript = (id) => [
  { id: `${id}-1`, speakerKind: 'participant', speakerName: 'Growth', participantCardId: 'plan', text: 'Friday keeps the partners happy.', turnNumber: 1 },
  { id: `${id}-2`, speakerKind: 'participant', speakerName: 'Quality', participantCardId: 'risk', text: 'Monday has full support.', turnNumber: 1 },
]

const budget = (compacted, dropped) => ({ budgetTokens: 1000, estimatedTokens: 5000, finalTokens: 900, compactedCardIds: compacted, droppedCardIds: dropped, mode: 'when-needed' })
const sources = (...ids) => ({ version: 1, sources: ids.map(([cardId, label]) => ({ cardId, label, kind: 'note', hash: 'older' })) })

const markdownForms = [
  '# One', '## Two', '### Three', '#### Four', '##### Five', '###### Six', '',
  'Text with ==a mark==, ~~a deletion~~, __bold__, _slanted_, `code`, `a|b` and \\*plain stars\\*.', '',
  'First line with a break  ', 'second line', '',
  '***', '', '___', '',
  '| Left | Middle | Right |', '| :--- | :---: | ---: |', '| a\\|b | `x\\|y` | \\\\ |', '| short |', 'After the table', '',
  '- top', '  - inner', '    - deep', '  1. counted', '- [ ] open task', '- [x] done task', '  - [X] inner done', '',
  '4. four', '5. five', '', '7. seven', '', '* star', '+ plus', '',
  '> quoted **bold**', '',
  '<https://example.com/angle> and https://example.com/bare?x\\=1. Also (https://example.com/end).', '',
  '[safe](https://example.com/a_(b)) [mail](mailto:a@example.com) [unsafe](javascript:alert(1)) \\[escaped](javascript:alert(2)) \\\\[twice](javascript:alert(3)) [hidden](java&#x73;cript:x)', '',
  '1 < 2 and \\<tag\\> and <b>not bold</b> &amp; &#65; &#x1F600; &#0; &#xD800; &#x110000;', '',
  '```js', 'const a = "<b>"', '  | not | a table |', '```', '', '~~~', 'tilde fence', '~~~', '', '', '', '',
  'After many blank lines.', '', '`unclosed code and **unclosed bold',
].join('\n')
const transport = '\\# Sent heading\\n\\nWith \\*\\*bold\\*\\*&#x20;and \\`code\\`\\n\\n\\- item one\\n1\\. counted\\n\\n- &#x20;\\n\\n\\[link](https://example.com/sent)'

const step = (kind, detail, title) => ({ kind, detail, ...title === undefined ? {} : { title } })
const trail = [
  step('thinking', '\n\n## **Looking** at `code` and __names__\n\n> with *marks* and snake_case_name and 2 * 3 * 4\n\nSecond part.'),
  step('search', 'what is "new" * today'), step('search', ''),
  step('read', 'https://www.example.com/a/page?x=1', 'A page title'), step('read', 'https://www.example.com/untitled'), step('read', ''), step('read', 'javascript:alert(1)', 'Unsafe'), step('read', 'not an address'),
  step('research', 'Study the whole market'), step('research', ''),
  step('trouble', 'what is new', 'The web refused.'), step('trouble', 'only a detail'), step('trouble', ''),
  step('compaction', 'Handoff note\n\nwith two parts'), step('compaction', ''),
  step('later-kind', 'https://example.com/later', 'From a later build'), step('later-kind', 'no title'), step('later-kind', ''), step('thinking', ''), step('thinking', '***'),
]

export default [{
  id: 'screens-old-records', area,
  async run(world, record) {
    const at = (index) => ({ x: index * 560, y: 0 })
    const result = (id, title, index, more) => ({ id, kind: 'result', title, blocks: [], position: at(index), size: { width: 520, height: 520 }, ...more })
    const version = (id, number, fromRunId, more = {}) => ({ id, number, text: `Answer ${number}`, createdAt: AT, fromRunId, ...more })
    const file = boardFile('records', 'Old records', {
      cards: [
        note('plan', 0, 700, 'The plan', { title: 'Plan' }), note('risk', 400, 700, 'The risk'), note('blank', 800, 700, ''),
        { id: 'ask', kind: 'askAi', title: 'Asker', blocks: [{ id: 'b-ask', text: 'Why?' }], position: { x: 1200, y: 700 }, size: { width: 440, height: 400 } },
        { id: 'talk', kind: 'conversation', blocks: [{ id: 'b-talk', text: 'Friday?' }], position: { x: 1700, y: 700 }, size: { width: 360, height: 340 }, conversationStyle: 'interview', conversationTurns: 2 },
        result('talked', 'Talked', 0), result('asked', 'Asked', 1),
      ],
      connections: [wire('w-1', 'talk', 'talked'), wire('w-2', 'ask', 'asked'), wire('w-3', 'plan', 'ask')],
      outputs: [
        { id: 'out-talked', resultCardId: 'talked', chosenVersionId: 't1', versions: [
          version('t1', 1, 'run-t1', { text: '', transcript: transcript('t1') }), version('t2', 2, 'run-t2', { text: '', transcript: transcript('t2') }),
          version('t3', 3, 'run-t3', { text: '', transcript: transcript('t3') }), version('t4', 4, 'run-missing', { text: '', transcript: transcript('t4'), sourceContext: sources(['plan', 'Plan'], ['gone', 'Lost note']) }),
          version('t5', 5, 'run-t5', { text: '', transcript: transcript('t5'), provisional: true, provisionalReason: 'canceled' }), version('t6', 6, 'run-t6', { text: '', transcript: transcript('t6').slice(0, 1), provisional: true, provisionalReason: 'failed', provisionalMessage: 'The provider said no.' }),
        ] },
        { id: 'out-asked', resultCardId: 'asked', chosenVersionId: 'a1', versions: [
          version('a1', 1, 'run-a1', { sourceContext: sources(['plan', 'Plan'], ['risk', ''], ['gone', 'Lost note'], ['gone-2', '']) }), version('a2', 2, 'run-a2'), version('a3', 3, 'run-a3'), version('a4', 4, 'run-missing'),
          version('a5', 5, 'run-a5', { provisional: true, provisionalReason: 'canceled' }), version('a6', 6, 'run-a6', { provisional: true, provisionalReason: 'failed', provisionalMessage: 'The provider said no.' }),
          version('a7', 7, 'run-a7', { text: '', provisional: true, provisionalReason: 'failed' }), version('a8', 8, 'run-a8', { text: markdownForms }), version('a9', 9, 'run-a9', { text: transport }),
        ] },
      ],
      runs: [
        run('run-t1', 't1', { kind: 'conversation', conversation: conversation(), contextBudget: budget(['plan'], ['risk', 'gone']) }),
        run('run-t2', 't2', { kind: 'conversation', conversation: conversation({ settings: { topic: '', style: 'critique', turnsPerParticipant: 1 }, sharedContext: [], topLevelMods: [], turns: [] }) }),
        run('run-t3', 't3', { kind: 'conversation' }),
        run('run-t5', 't5', { kind: 'conversation', status: 'canceled' }), run('run-t6', 't6', { kind: 'conversation', status: 'failed', errorMessage: 'The provider said no.' }),
        run('run-a1', 'a1', { contextBudget: budget(['plan', 'blank'], []) }), run('run-a2', 'a2', { contextBudget: budget([], ['risk']), compiledInstruction: '   ' }),
        run('run-a3', 'a3', { triggeredBy: { kind: 'agent', client: 'judge', sessionId: 's' }, model: 'judge/unknown-model' }),
        run('run-a5', 'a5', { status: 'canceled' }), run('run-a6', 'a6', { status: 'failed', errorMessage: 'The provider said no.' }), run('run-a7', 'a7', { status: 'failed', errorMessage: 'Nothing came.' }), run('run-a8', 'a8'), run('run-a9', 'a9'),
      ],
    })
    const { page, snap, step, press } = await begin(world, record, { board: file, dark: true })
    const surface = page.getByRole('dialog').last()
    const openContext = async (scope) => {
      const direct = button(scope, 'Context')
      if (await direct.count()) await direct.first().click()
      else {
        if (!await button(scope, 'More actions').count()) return false
        await button(scope, 'More actions').click()
        const offered = page.getByRole('menuitem', { name: 'Context' })
        await page.getByRole('menu').waitFor()
        if (!await offered.count()) { await press('Escape'); return false }
        await offered.click()
      }
      await surface.waitFor()
      return true
    }
    const talked = card(page, /^Result: Talked|^Conversation.*Talked/)
    await view(page, 260, 260)
    await talked.first().click(head)
    for (const number of [1, 2, 3, 4, 5, 6]) {
      await talked.getByRole('button', { name: new RegExp(`^Version ${number}`) }).click()
      await step(`talk-${number}`, () => world.settle())
      if (!await openContext(talked)) { record(`talk-${number}-context`, 'not offered'); continue }
      await snap(`talk-${number}-context`, number < 3 ? both : {})
      record(`talk-${number}-context-words`, (await surface.innerText()).split('\n'))
      const rows = surface.locator('summary')
      for (let index = 0; index < await rows.count(); index++) await rows.nth(index).click()
      record(`talk-${number}-context-toggled`, (await surface.innerText()).split('\n'))
      await press('Escape')
      await surface.waitFor({ state: 'hidden' })
    }
    const asked = card(page, /^Result: Asked/)
    await view(page, 820, 260)
    await asked.click(head)
    for (const number of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      await asked.waitFor()
      const pick = asked.getByRole('button', { name: new RegExp(`^Version ${number}`) })
      if (!await pick.count()) { record(`ask-${number}`, 'not offered'); continue }
      await pick.click()
      await step(`ask-${number}`, () => world.settle())
      record(`ask-${number}-html`, await asked.locator('.markdown, .result-md, [class*=markdown]').first().innerHTML().catch(() => 'none'))
      if (!await openContext(asked)) { record(`ask-${number}-context`, 'not offered'); continue }
      await snap(`ask-${number}-context`)
      if (number === 1) {
        await button(surface, 'Copy').click()
        record('context-copied', await world.clipboard())
        record('context-copied-shown', (await surface.innerText()).split('\n'))
        await button(surface, 'Plan').click()
        await surface.waitFor({ state: 'hidden' })
        await world.settle()
        await snap('went-to-plan')
        await view(page, 820, 260)
        await asked.click(head)
        continue
      }
      await press('Escape')
      await surface.waitFor({ state: 'hidden' })
    }
    await finish(world, record)
  },
}, {
  id: 'screens-old-trails', area,
  async run(world, record) {
    const inputs = [{ sourceId: 'plan', title: 'Plan', text: longText('Plan', 12), fingerprint: 'f1' }, { sourceId: 'gone', title: '', text: '', fingerprint: 'f2', assets: [{ kind: 'image', name: 'red.png', mimeType: 'image/png', dataUrl: picture('p', 'p', [220, 60, 50]).dataUrl }, { kind: 'file', name: 'notes.txt', mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,Tm90ZXM=' }] }]
    const thread = (id, messages, more = {}) => ({ messages: messages.map((message, index) => ({ id: `${id}-${index}`, createdAt: AT, status: 'complete', role: index % 2 ? 'assistant' : 'user', ...message })), ...more })
    const results = [
      ['long', { text: 'Long trail answer.', toolSteps: trail }],
      ['narration', { text: 'Only thinking.', toolSteps: [step('thinking', 'One thought'), step('compaction', 'Note')] }],
      ['single', { text: 'One lookup.', toolSteps: [step('search', 'only one')] }],
      ['threads', { text: 'Answer with a thread.', followUpThread: thread('th', [
        { text: 'First question', inputs }, { text: 'First **reply**', toolSteps: trail.slice(0, 7), model: 'openai/gpt-5' },
        { text: 'Second question' }, { text: 'Half a rep', status: 'stopped' }, { text: 'Third question' }, { text: '', status: 'failed' }, { text: 'Fourth question' }, { text: 'Was being written', status: 'streaming' },
      ]) }],
      ['folded', { text: 'Answer with a folded thread.', followUpThread: thread('fo', [{ text: 'Hidden question' }, { text: 'Hidden reply', provider: 'claude-code', model: 'sonnet' }], { collapsed: true }) }],
    ]
    const file = boardFile('trails', 'Old trails', {
      cards: [
        ...results.map(([id], index) => ({ id, kind: 'result', title: id, blocks: [], position: { x: index * 560, y: 0 }, size: { width: 520, height: 620 } })),
        note('web', 0, 760, 'Text read from a page.', { title: 'Web note', source: { url: 'https://www.example.com/read/this?x=1', retrievedAt: AT, title: 'Read this' } }),
        note('web-plain', 320, 760, 'No page title.', { source: { url: 'http://example.org/', retrievedAt: AT } }),
        note('web-odd', 640, 760, 'Odd address.', { source: { url: 'not an address', retrievedAt: AT } }),
        note('titled', 960, 760, 'All preview fields', { linkPreview: { url: 'https://example.com/all', status: 'ready', title: 'All', description: 'Every field', siteName: 'Example' } }),
        note('bare-preview', 1280, 760, 'No preview fields', { linkPreview: { url: 'https://example.com/bare', status: 'ready' } }),
        note('failed-preview', 1600, 760, 'Failed preview', { linkPreview: { url: 'https://example.com/failed', status: 'fallback' } }),
      ],
      outputs: results.map(([id, { toolSteps, ...version }]) => ({ id: `out-${id}`, resultCardId: id, chosenVersionId: `v-${id}`, versions: [{ id: `v-${id}`, number: 1, createdAt: AT, fromRunId: `run-${id}`, ...version }] })),
      runs: results.map(([id, { toolSteps }]) => run(`run-${id}`, `v-${id}`, { askAiCardId: 'none', usedCardIds: [], usedConnectionIds: [], ...toolSteps ? { toolSteps, agentic: true } : {} })),
    })
    const { page, snap, step: act, press } = await begin(world, record, { board: file })
    for (const [index, [id]] of results.entries()) {
      const it = card(page, new RegExp(`^Result: ${id}`))
      await view(page, index * 560 + 260, 310)
      await it.click(head)
      await snap(id)
      const trails = it.locator('details.tool-trail')
      for (let place = 0; place < await trails.count(); place++) {
        const one = trails.nth(place)
        await one.locator('summary').first().click()
        await act(`${id}-trail-${place}`, () => scrollAll(it))
        const more = one.locator('button').filter({ hasText: /more/ })
        if (await more.count()) await more.first().click()
        record(`${id}-trail-${place}-words`, await lines(one))
        const rows = one.locator('button[aria-expanded]')
        for (let row = 0; row < await rows.count(); row++) await rows.nth(row).click()
        await act(`${id}-trail-${place}-open`, () => scrollAll(it))
        record(`${id}-trail-${place}-open-words`, await lines(one))
        for (const link of await one.getByRole('link').all()) await link.click()
        await one.locator('summary').first().click()
        await one.locator('summary').first().click()
        record(`${id}-trail-${place}-again`, await lines(one))
        await one.locator('summary').first().click()
      }
      if (id === 'threads') for (const [name, given] of [['input-plan', it.locator('.reply-receipts button').first()], ['input-gone', it.locator('.reply-receipts button').last()]]) {
        await given.click()
        await act(name, () => world.settle())
        record(`${name}-words`, (await page.getByRole('dialog').last().innerText()).split('\n'))
        await press('Escape')
      }
      await nextFrames(page)
      await animationsDone(page)
      await until(async () => await it.locator('.tool-trail button[aria-expanded]').filter({ visible: true }).count() === 0, 'the trail to close')
      record(`${id}-buttons`, (await it.getByRole('button').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label') ?? one.textContent.trim()))))
    }
    await view(page, 900, 860)
    await press('Escape')
    await snap('web-notes')
    for (const name of ['Web note', 'Note']) for (const one of await card(page, new RegExp(`^Note: ${name}`)).all()) {
      const link = one.getByRole('link').or(one.getByRole('button', { name: /example/ }))
      if (await link.count()) await link.first().click({ timeout: 3000 }).catch((error) => record(`no-click-${name}`, error.message.split('\n')[0]))
    }
    await finish(world, record)
  },
}]
