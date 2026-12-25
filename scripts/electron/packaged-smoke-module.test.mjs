import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { runEidoCli } from '../../electron/eidoCli'
import { runEidoCliSeaEntry } from '../../electron/eidoCliSeaEntry'
import { resolveProfileInstallation } from '../../electron/profileInstallation'
import { resolveProfileLiveGatewayPaths } from '../../electron/profileLiveGatewayLocator'
import {
  classifyProfileLiveGatewayAbsent,
  classifyProfileLiveGatewayServed,
} from '../../electron/profileLiveGatewayTransport'
import { createProductionProfileSeed } from '../../electron/profileUtilityHost'
import { acquireSqliteProfileOwner } from '../../electron/sqliteProfileOwnerCoordinator'
import { executeProfileGatewayRequest } from '../../src/persistence/profileAgentGateway'
import {
  assertMapGeometry,
  assertMcpProbe,
  assertProfileMcpTools,
  cliOnlyRunTools,
  profileMcpToolNames,
  readHeadlessProofResult,
  standaloneMcpEvidence,
} from './certify-packaged.mjs'
import {
  mcpProbeInput,
  profileProofEnvironment,
  proofRootPrefix,
  proveBoardMap,
} from './packaged-smoke.mjs'

describe('packaged smoke source imports', () => {
  it('loads the Profile contract through the same plain Node seam as the smoke', () => {
    const contractUrl = pathToFileURL(resolve(
      'src/persistence/profileServiceContract.ts',
    )).href
    const loaded = spawnSync(
      process.execPath,
      ['-e', `import(${JSON.stringify(contractUrl)})`],
      { encoding: 'utf8' },
    )

    expect(loaded.status, loaded.stderr).toBe(0)
  })
})

describe('packaged proof roots', () => {
  it('fits the canonical macOS socket path and pins TMPDIR for every proof child', () => {
    const longTemp = '/var/folders/' + 'a'.repeat(100)
    const prefix = proofRootPrefix('darwin', longTemp)
    expect(prefix).toBe('/tmp/eido-profile-proof-')
    const installation = resolveProfileInstallation({
      appData: '/unused', proofRoot: '/private' + prefix + 'ABC123',
    })
    const { endpoint } = resolveProfileLiveGatewayPaths(installation, 'darwin', '0'.repeat(32))
    expect(Buffer.byteLength(endpoint)).toBeLessThan(103)
    const source = { TMPDIR: longTemp, NODE_OPTIONS: '--trace-warnings', ELECTRON_RUN_AS_NODE: '1' }
    expect(profileProofEnvironment('darwin', source)).toEqual({ TMPDIR: '/tmp' })
    expect(profileProofEnvironment('win32', source)).toEqual({ TMPDIR: longTemp })
    expect(proofRootPrefix('win32', 'scratch')).toBe(join('scratch', 'eido-profile-proof-'))
  })
})

describe('packaged eido mcp', () => {
  it('pins the twelve tools, including spatial reads, and rejects extra or missing names', () => {
    const tools = profileMcpToolNames.map(name => ({ name }))
    expect(tools).toHaveLength(12)
    assertProfileMcpTools(tools)
    expect(() => assertProfileMcpTools(tools.slice(0, -1))).toThrow(/inventory/)
    expect(() => assertProfileMcpTools([...tools, { name: 'unexpected' }])).toThrow()
    for (const name of cliOnlyRunTools) {
      expect(() => assertProfileMcpTools([...tools, { name }])).toThrow(name)
    }
  })

  it('records both routes only for the same Profile and the final GUI checkpoint', () => {
    const live = { profileId: 'synthetic', owner: { route: 'active-owner' }, revision: 3 }
    const headless = { profileId: 'synthetic', owner: { route: 'exclusive-headless-owner' }, revision: 5 }
    const checkpoint = { profileId: 'synthetic', revision: 5 }
    expect(standaloneMcpEvidence(live, headless, checkpoint)).toEqual({
      tools: profileMcpToolNames,
      rejected: cliOnlyRunTools,
      live: { route: 'active-owner', revision: 3 },
      headless: { route: 'exclusive-headless-owner', revision: 5 },
    })
    expect(() => standaloneMcpEvidence(live, { ...headless, profileId: 'other' }, checkpoint)).toThrow(/Profile/)
    expect(() => standaloneMcpEvidence(live, headless, { ...checkpoint, revision: 6 })).toThrow(/checkpoint/)
  })

  it.each(['active-owner', 'exclusive-headless-owner'])('reads through %s using the shipped stdio server', async route => {
    const live = route === 'active-owner'
    const status = {
      state: 'ready', owner: { route, mode: 'mutable' }, revision: 7, profileId: 'synthetic',
    }
    const answer = request => {
      expect(request.operation).toBe('profile.status')
      return { version: 1, requestId: request.requestId, ok: true, result: status }
    }
    const invoke = vi.fn(async request => live
      ? classifyProfileLiveGatewayServed(answer(request))
      : classifyProfileLiveGatewayAbsent('locator-not-found'))
    const runHeadlessRaw = vi.fn(async io => {
      let input = ''
      for await (const chunk of io.stdin) input += Buffer.from(chunk).toString()
      await io.stdout.write(JSON.stringify(answer(JSON.parse(input))) + '\n')
      return 0
    })
    let stdout = ''
    let stderr = ''
    const code = await runEidoCliSeaEntry({
      argv: ['mcp'], platform: 'darwin', environment: {}, homeDirectory: '/synthetic',
      executablePath: '/synthetic/bin/eido', liveClient: { invoke }, runHeadlessRaw,
      stdin: Readable.from([mcpProbeInput()]),
      stdout: new PassThrough().on('data', chunk => { stdout += chunk }),
      stderr: new PassThrough().on('data', chunk => { stderr += chunk }),
    })
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(runHeadlessRaw).toHaveBeenCalledTimes(live ? 0 : 1)
    const result = { code, stderr, stdoutBytes: Buffer.from(stdout) }
    expect(assertMcpProbe(result, route)).toEqual(status)
    expect(() => assertMcpProbe(result, live ? 'exclusive-headless-owner' : 'active-owner')).toThrow(/reach/)
    const messages = stdout.trim().split('\n').map(line => JSON.parse(line))
    const read = messages.find(message => message.id === 3)
    const busy = { ok: false, error: { code: 'busy' } }
    read.result = { isError: true, structuredContent: busy, content: [{ type: 'text', text: JSON.stringify(busy) }] }
    result.stdoutBytes = Buffer.from(messages.map(message => JSON.stringify(message) + '\n').join(''))
    expect(() => assertMcpProbe(result, route)).toThrow(/busy/)
  })
})

describe('packaged Board map and Group removal', () => {
  it('fails on the exit-7 regression before accepting any Group removal receipt', () => {
    const result = { code: 7, stderr: '', stdoutBytes: Buffer.from('') }
    expect(() => readHeadlessProofResult(result, 'eido group remove')).toThrow('eido group remove exited 7')
  })

  it('permits only full containment of the declared member', () => {
    const group = { key: 'g', kind: 'group', x: 0, y: 0, width: 100, height: 100 }
    const member = { key: 'a', kind: 'note', groupKey: 'g', x: 10, y: 10, width: 30, height: 30 }
    assertMapGeometry([group, member])
    expect(() => assertMapGeometry([group, { ...member, groupKey: 'other' }])).toThrow(/overlap/)
    expect(() => assertMapGeometry([group, { ...member, x: 90 }])).toThrow(/contain/)
    expect(() => assertMapGeometry([group, { ...member, x: 120 }])).toThrow(/contain/)
    expect(() => assertMapGeometry([group, member, { ...member, key: 'b' }])).toThrow(/overlap/)
  })

  it('runs the smoke commands against a synthetic SQLite owner and reopens after removal', async () => {
    const root = await mkdtemp(proofRootPrefix())
    const databasePath = join(root, 'synthetic.sqlite')
    let owner
    let sequence = 0
    try {
      const invoke = async (argv, input) => {
        const opened = acquireSqliteProfileOwner({
          databasePath, seed: createProductionProfileSeed(), route: 'exclusive-headless-owner',
          agentActor: { client: 'eido-cli', sessionId: `synthetic-${++sequence}` },
        })
        if (!opened.ok) throw new Error(opened.code)
        owner = opened.value
        const service = {
          query: owner.query, status: owner.status, capabilities: owner.capabilities,
          agentCardSetBounds: owner.agentCardSetBounds,
          applyAgentCommandBatch: request => owner.applyAgentCommandBatch(request, 'cli'),
        }
        let stdout = ''
        let stderr = ''
        const code = await runEidoCli({
          argv, createRequestId: () => 'synthetic-map',
          stdin: Readable.from(input ? [input] : []),
          stdout: { write: chunk => { stdout += chunk } },
          stderr: { write: chunk => { stderr += chunk } },
          invoke: async request => ({
            response: await executeProfileGatewayRequest(service, request),
            servedBy: 'headless', live: { state: 'absent', fallback: 'headless' },
          }),
        })
        await owner.close()
        owner = undefined
        return readHeadlessProofResult({ code, stderr, stdoutBytes: Buffer.from(stdout) }, argv.join(' '), 'darwin')
      }
      expect(await proveBoardMap(invoke, 0)).toEqual({
        counts: { columns: 2, groups: 1, cards: 3, connections: 2, batches: 3, commands: 11 },
        previewRevision: 0, finalRevision: 3, zeroOverlap: true, removalRevision: 4,
      })
    } finally {
      try {
        await owner?.close()
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    }
  }, 30_000)
})
