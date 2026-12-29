import { expect, it } from 'vitest'
import { useGraph } from '../src/graph/store'
import {
  backupFile,
  boardFile,
  onEachProfileMessage,
  restart,
  save,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const EXPORTS: [string, () => Promise<unknown>, () => string][] = [
  ['a Board', () => store().exportIdea('second'), boardFile],
  ['a backup', () => store().exportFullBackup(), backupFile],
]

it.each(EXPORTS.flatMap(([name, start, file]) => (
  ['done', 'cancelled'].map((end) => [name, end, start, file] as const)
)))('shows no failed save when the user types while the export of %s is %s', async (_name, end, start, file) => {
  whenChoosingAnExportFile(async () => (end === 'done' ? file() : undefined))
  const states = new Set<string>()
  const stopWatching = useGraph.subscribe(({ saveState }) => { states.add(saveState) })
  let typed = 'Typed'
  onEachProfileMessage(() => {
    typed += '.'
    store().setCardText('first-note', typed)
  })

  expect(await start()).toBe(end === 'done')
  onEachProfileMessage(() => undefined)
  expect(store().saveState).toBe('saving')
  expect([...states]).not.toContain('failed')
  await save()

  expect([...states]).not.toContain('failed')
  expect(store().saveState).toBe('saved')
  stopWatching()
  await restart()
  expect(store().cards[0]?.blocks[0]?.text).toBe(typed)
  expect(refusedSaves).toEqual([])
})
