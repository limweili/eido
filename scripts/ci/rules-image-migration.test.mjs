import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../maintenance/migrate-save-images.mjs', import.meta.url))
const time = '2026-01-01T00:00:00.000Z'

function saveWithLargeImage() {
  const dataUrl = `data:image/png;base64,${'A'.repeat(400_000)}`
  return {
    version: 1,
    activeIdeaId: 'idea',
    ideas: [{ id: 'idea', name: 'Synthetic', createdAt: time, updatedAt: time, lastOpenedAt: time }],
    boards: {
      idea: {
        version: 1,
        cards: [{
          id: 'card',
          kind: 'note',
          blocks: [{ id: 'block', text: 'Synthetic' }],
          position: { x: 0, y: 0 },
          assets: [{ id: 'image', kind: 'image', name: 'large.png', mimeType: 'image/png', dataUrl, size: 300_000, createdAt: time }],
        }],
        connections: [],
        outputs: [],
        runs: [],
        updatedAt: time,
      },
    },
  }
}

test('work saved while images are being made smaller is never overwritten', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'eido-image-migration-rules-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const saveFile = path.join(directory, 'save.json')
  const compressModule = path.join(directory, 'compress.mjs')
  await writeFile(saveFile, JSON.stringify(saveWithLargeImage()))
  await writeFile(compressModule, `
    import { readFile, writeFile } from 'node:fs/promises'
    export async function compress(file) {
      const save = JSON.parse(await readFile(${JSON.stringify(saveFile)}, 'utf8'))
      save.ideas[0].name = 'Saved meanwhile'
      await writeFile(${JSON.stringify(saveFile)}, JSON.stringify(save))
      return {
        dataUrl: 'data:image/jpeg;base64,AAAA', mimeType: 'image/jpeg', size: 3, width: 1, height: 1,
        originalSize: file.size, originalMimeType: file.type,
      }
    }
  `)

  const { code, stderr } = await new Promise((resolve) => {
    execFile(
      process.execPath,
      [script, '--file', saveFile, '--apply', '--compress-module', compressModule],
      (error, _stdout, errors) => resolve({ code: error?.code ?? 0, stderr: errors }),
    )
  })

  assert.equal(code, 1)
  assert.match(stderr, /save file changed on disk/)
  assert.equal(JSON.parse(await readFile(saveFile, 'utf8')).ideas[0].name, 'Saved meanwhile')
  const files = await readdir(directory)
  assert.equal(files.filter((name) => name.includes('image-migration-backup')).length, 1)
  assert.ok(!files.some((name) => name.endsWith('.tmp')))
})
