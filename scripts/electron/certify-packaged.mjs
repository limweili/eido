import assert from 'node:assert/strict'
import { parseProfileCliResponse } from './proof-host.mjs'

export const profileMcpToolNames = Object.freeze([
  'profile.status',
  'profile.capabilities',
  'idea.list',
  'graph.query',
  'record.get',
  'mod-template.list',
  'command.batch',
  'agent.capabilities',
  'graph.neighbors',
  'graph.bounds',
  'changes.list',
  'result.inspect',
])
export const cliOnlyRunTools = Object.freeze(['run.submit', 'run.status', 'run.read'])
const runProbes = cliOnlyRunTools.map((name, index) => ({ name, id: 4 + index }))

export function cleanElectronEnvironment(source) {
  const environment = { ...source }
  delete environment.ELECTRON_RUN_AS_NODE
  delete environment.NODE_OPTIONS
  return environment
}

export function profileProofEnvironment(platform = process.platform, source = process.env) {
  const environment = cleanElectronEnvironment(source)
  if (platform === 'darwin') environment.TMPDIR = '/tmp'
  return environment
}

export function profileMcpInitialize(id) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'eido-packaged-proof', version: '1.0.0' },
    },
  }
}

export function jsonLine(value) {
  return `${JSON.stringify(value)}\n`
}

export function mcpProbeInput(call = { name: 'profile.status', arguments: {} }) {
  return [
    profileMcpInitialize(1),
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: call },
    ...runProbes.map(({ name, id }) => ({
      jsonrpc: '2.0', id, method: 'tools/call',
      params: {
        name,
        arguments: name === 'run.submit'
          ? { ideaId: 'smoke-missing-idea', targetCardId: 'smoke-missing-card' }
          : { runId: 'smoke-missing-run' },
      },
    })),
  ].map(jsonLine).join('')
}

export function assertProfileMcpTools(tools) {
  assert(Array.isArray(tools), 'MCP omitted tools/list')
  const names = tools.map(({ name }) => name)
  for (const name of cliOnlyRunTools) {
    assert(!names.includes(name), `MCP exposed CLI-only tool ${name}`)
  }
  assert.deepEqual(names, profileMcpToolNames, 'MCP tool inventory changed')
  assert(tools.every(({ outputSchema }) => outputSchema === undefined), 'MCP tools invented output schemas')
}

export function assertMcpDiscovery(initialized, listing) {
  assert.deepEqual(initialized?.capabilities, { tools: {} })
  assert(listing?.nextCursor === undefined, 'MCP tool inventory has another page')
  assertProfileMcpTools(listing?.tools)
}

export function parseCompleteMcpMessages(stdoutBytes) {
  assert(stdoutBytes[0] === 0x7b, 'MCP stdout did not begin at byte zero with JSON')
  const text = new TextDecoder('utf-8', { fatal: true }).decode(stdoutBytes)
  assert(text.endsWith('\n'), 'MCP stdout ended with an incomplete line')
  const lines = text.slice(0, -1).split('\n')
  assert(lines.every((line) => line.length > 0), 'MCP stdout emitted a blank line')
  return lines.map((line) => JSON.parse(line))
}

export function readMcpGatewayResponse(message) {
  const response = message?.result?.structuredContent
  assert(response && typeof response === 'object', 'MCP tool result omitted structured Gateway content')
  assert.deepEqual(message.result.content, [{ type: 'text', text: JSON.stringify(response) }])
  return response
}

export function readMcpProbeResult(result, label) {
  assert(result.code === 0 && result.stderr === '', `MCP ${label} failed (exit ${result.code}): ${result.stderr}`)
  const messages = parseCompleteMcpMessages(result.stdoutBytes)
  const byId = new Map(messages.map(message => [message.id, message]))
  assert(messages.length === 3 + cliOnlyRunTools.length && messages.every(message => message.jsonrpc === '2.0'),
    'Unexpected MCP response count or protocol version')
  for (const id of [1, 2, 3]) {
    assert(byId.get(id)?.result && byId.get(id).error === undefined, `MCP response ${id} failed`)
  }
  assertMcpDiscovery(byId.get(1).result, byId.get(2).result)
  for (const { name, id } of runProbes) {
    const denied = byId.get(id)
    assert(denied?.error?.code === -32602 && denied.result === undefined, `MCP did not reject ${name}`)
  }
  const response = readMcpGatewayResponse(byId.get(3))
  assert(response.ok === true && !byId.get(3).result.isError,
    `MCP ${label} failed (${response.error?.code ?? 'invalid response'})`)
  return response.result
}

export function assertMcpProbe(result, expectedRoute) {
  const status = readMcpProbeResult(result, expectedRoute)
  assert(status?.state === 'ready', `MCP ${expectedRoute} Profile was not ready`)
  assert(status.owner?.route === expectedRoute, `MCP did not reach ${expectedRoute}`)
  assert(Number.isSafeInteger(status.revision) && status.revision >= 0, 'MCP omitted the revision')
  assert(typeof status.profileId === 'string' && status.profileId.length > 0, 'MCP omitted the Profile identity')
  return status
}

export function standaloneMcpEvidence(live, headless, checkpoint) {
  assert(live.profileId === checkpoint.profileId && headless.profileId === live.profileId,
    'MCP did not read the same Profile on both routes')
  assert(headless.revision === checkpoint.revision, 'Headless MCP missed the last GUI checkpoint')
  return {
    tools: profileMcpToolNames,
    rejected: cliOnlyRunTools,
    live: { route: live.owner.route, revision: live.revision },
    headless: { route: headless.owner.route, revision: headless.revision },
  }
}

export function assertProofId(value, label) {
  assert(typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value), `${label} identity was invalid`)
}

export function readHeadlessProofResult(result, label, platform = process.platform) {
  assert(result.code === 0, `${label} exited ${result.code}: ${result.stderr}`)
  const response = parseProfileCliResponse(result.stdoutBytes, { platform, envelope: 'standalone' })
  assert(response.ok === true && response.cli?.servedBy === 'headless', `${label} failed headlessly`)
  return response.result
}

export function assertMapGeometry(nodes) {
  for (const [index, node] of nodes.entries()) {
    assert([node.x, node.y, node.width, node.height].every(Number.isFinite)
      && node.width > 0 && node.height > 0, 'Map has an invalid frame')
    for (const other of nodes.slice(0, index)) {
      const [group, member] = node.kind === 'group' ? [node, other] : [other, node]
      if (group.kind === 'group' && member.kind === 'note' && member.groupKey === group.key) {
        assert(group.x <= member.x && group.y <= member.y
          && group.x + group.width >= member.x + member.width
          && group.y + group.height >= member.y + member.height,
          `Group ${group.key} does not contain ${member.key}`)
      } else {
        assert(node.x >= other.x + other.width || other.x >= node.x + node.width
          || node.y >= other.y + other.height || other.y >= node.y + node.height,
          `Unexpected map overlap between ${node.key} and ${other.key}`)
      }
    }
  }
}

export function assertMapPreview(plan, revision) {
  const { preview, layout, counts } = plan
  assertProofId(plan.ideaId, 'Preview Idea')
  assert(layout.nodes.every(node => !('cardId' in node) && !('text' in node)), 'Unexpected preview node fields')
  assert(plan.dryRun === true && plan.batchCount === 3 && preview.dryRun === true
    && preview.kind === 'agent-command-batch' && preview.version === 5
    && preview.previousRevision === revision && preview.revision === revision
    && preview.proposedRevision === revision + 1, 'Map preview changed the revision or batch count')
  assert(preview.commandResults.length === 1 && preview.commandResults[0].name === 'idea.create'
    && preview.commandResults[0].ideaId === plan.ideaId, 'Map did not preview the Idea batch')
  assert.deepEqual(counts, { columns: 2, groups: 1, cards: 3, connections: 2, batches: 3, commands: 11 })
  assert.deepEqual(layout.nodes.map(node => node.key),
    ['title:0', 'group:0:0', 'note:first', 'note:second', 'title:1', 'note:next'])
  assert.deepEqual(layout.nodes.filter(node => node.kind === 'note').map(node => node.id),
    ['first', 'second', 'next'])
  assert.deepEqual(layout.nodes.map(node => node.kind), ['title', 'group', 'note', 'note', 'title', 'note'])
  const [left, group, first, second, right, next] = layout.nodes
  assert(right.x - left.x === 780 && next.x > group.x + group.width && first.y < second.y
    && first.groupKey === group.key && second.groupKey === group.key && next.groupKey === undefined,
    'Expected two left-to-right columns')
  assertMapGeometry(layout.nodes)
  assert.deepEqual(layout.connections, [
    { from: 'second', to: 'next', strength: 'weak', polarity: 'helps' },
    { from: 'first', to: 'second', strength: 'strong', polarity: 'helps' },
  ])
}

export function assertAppliedMap(applied, plan, revision) {
  const { counts, layout } = plan
  const { ideaId, idMap, finalRevision, batchCount } = applied
  assert(applied.dryRun === false && batchCount === counts.batches && finalRevision === revision + batchCount,
    'Map did not commit one revision per batch')
  assert.deepEqual(applied.counts, counts)
  const nodes = applied.layout.nodes
  assert.deepEqual({
    nodes: nodes.map(({ cardId, ...node }) => node), connections: applied.layout.connections,
  }, layout)
  assertProofId(ideaId, 'Mapped Idea')
  for (const node of nodes) assertProofId(node.cardId, node.key)
  assert(new Set(nodes.map(node => node.cardId)).size === nodes.length, 'Map reused a Card ID')
  const notes = nodes.filter(node => node.kind === 'note')
  assert.deepEqual(idMap, Object.fromEntries(notes.map(node => [node.id, node.cardId])))
}

export function assertSavedMap(applied, title, { idea, bounds, records }) {
  const { ideaId, idMap, finalRevision, counts, layout } = applied
  const { nodes } = layout
  assert(idea.revision === finalRevision && idea.items[0]?.recordId === ideaId && idea.items[0].kind === 'idea'
    && idea.items[0].payload.name === title, 'Map did not create the expected Idea')
  assert(bounds.revision === finalRevision && bounds.ideaId === ideaId
    && bounds.cardCount === nodes.length && bounds.bounds, 'Whole-Idea bounds did not cover the mapped Cards')
  const x = Math.min(...nodes.map(node => node.x))
  const y = Math.min(...nodes.map(node => node.y))
  assert.deepEqual(bounds.bounds, {
    x, y,
    width: Math.max(...nodes.map(node => node.x + node.width)) - x,
    height: Math.max(...nodes.map(node => node.y + node.height)) - y,
  })
  assert(records.revision === finalRevision && !records.truncated, 'Map readback was incomplete')
  const cards = new Map(records.items.filter(item => item.kind === 'card').map(item => [item.recordId, item.payload]))
  assert(cards.size === nodes.length, 'Map readback had the wrong Card count')
  const groupIds = new Map(nodes.filter(node => node.kind === 'group').map(node => [node.key, node.cardId]))
  for (const { key, kind, cardId, groupKey, x, y, width, height } of nodes) {
    const card = cards.get(cardId)
    assert(card?.kind === kind && card.groupId === groupIds.get(groupKey),
      `Wrong kind or Group for ${key}`)
    assert.deepEqual(card.position, { x, y })
    assert.deepEqual(card.size, { width, height })
  }
  const edges = records.items.filter(item => item.kind === 'connection').map(item => item.payload)
  assert(edges.length === counts.connections && layout.connections.every(edge => edges.some(saved =>
    saved.from.cardId === idMap[edge.from] && saved.to.cardId === idMap[edge.to]
    && saved.strength === edge.strength && saved.polarity === edge.polarity)), 'Map Connections did not persist')
}

export function assertGroupRemoval(removed, after, cardId, finalRevision) {
  const [change] = removed.commandResults
  assert(removed.kind === 'agent-command-batch' && removed.version === 5
    && removed.dryRun === false && removed.replayed === false && removed.previousRevision === finalRevision
    && removed.revision === finalRevision + 1 && removed.proposedRevision === removed.revision
    && removed.commandResults.length === 1
    && change.name === 'group.membership.set' && change.cardId === cardId && change.groupId === null,
    'Group removal did not commit a fresh membership change')
  assert(after.revision === removed.revision && after.items[0]?.recordId === cardId
    && after.items[0].payload.kind === 'note' && after.items[0].payload.groupId === undefined,
    'Group removal did not survive a fresh process')
}
