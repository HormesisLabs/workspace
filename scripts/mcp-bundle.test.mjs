import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

test('packaged MCP initializes and lists tools without node_modules', { timeout: 15000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hormesis-mcp-'))
  const client = new Client({ name: 'packaging-test', version: '1.0.0' })
  try {
    await copyFile(new URL('../dist/mcp-server/server.js', import.meta.url), join(dir, 'server.js'))
    await writeFile(join(dir, 'package.json'), '{"type":"module"}')
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(dir, 'server.js')],
      cwd: dir,
      env: { HORMESIS_WORKSPACE_API: 'http://127.0.0.1:1' },
      stderr: 'pipe',
    })
    await client.connect(transport)
    assert.equal(client.getServerVersion().name, 'hormesis-workspace')
    const { tools } = await client.listTools()
    assert.ok(tools.some(tool => tool.name === 'workspace.getCurrentProject'))
    const open = tools.find(tool => tool.name === 'workspace.openClaudePane')
    assert.ok(open.inputSchema.properties.agent.enum.includes('antigravity'))
    assert.equal(open.inputSchema.properties.initialPrompt.type, 'string')
  } finally {
    await client.close()
    await rm(dir, { recursive: true, force: true })
  }
})


test('562: packaged assignReviewer lists the exact action and forwards its slot and encoded lane id', { timeout: 15000 }, async () => {
  const requests = []
  const api = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/features') return res.end(JSON.stringify({ features: { founderTools: true, lanes: true, fleet: true } }))
    requests.push({ url: req.url, method: req.method, body: JSON.parse(body || '{}') })
    res.end(JSON.stringify({ ok: true }))
  })
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  const client = new Client({ name: '562-assignment-test', version: '1.0.0' })
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [fileURLToPath(new URL('../dist/mcp-server/server.js', import.meta.url))],
      env: { HW_SILENT: '1', HORMESIS_WORKSPACE_API: `http://127.0.0.1:${api.address().port}` }, stderr: 'pipe' }))
    const { tools } = await client.listTools()
    const tool = tools.find(t => t.name === 'workspace.lanes.assignReviewer')
    assert.ok(tool)
    assert.deepEqual(tool.inputSchema.properties.slot.enum, ['primary', 'crossModel'])
    assert.deepEqual(tool.inputSchema.required, ['id', 'paneId', 'slot'])
    const result = await client.callTool({ name: tool.name, arguments: { id: '562/recovery', paneId: 'new-reviewer', slot: 'crossModel' } })
    assert.notEqual(result.isError, true)
    assert.deepEqual(requests, [{ url: '/api/lanes/562%2Frecovery/assignReviewer', method: 'POST', body: { paneId: 'new-reviewer', slot: 'crossModel' } }])
    const usage = tools.find(t => t.name === 'workspace.usage.report')
    assert.ok(usage)
    assert.deepEqual(usage.inputSchema.properties.by.enum, ['pane', 'lane', 'project', 'role', 'model', 'day'])
    const report = await client.callTool({ name: usage.name, arguments: { by: 'lane', since: '2026-11-01T00:00:00Z' } })
    assert.notEqual(report.isError, true)
    assert.equal(requests.at(-1).url, '/api/usage/report?by=lane&since=2026-11-01T00%3A00%3A00Z')

    // 656: lanes.hold lists `until` (a date, or null to release) and forwards it to the lane's hold route.
    const hold = tools.find(t => t.name === 'workspace.lanes.hold')
    assert.ok(hold)
    assert.deepEqual(hold.inputSchema.required, ['id', 'until'])
    assert.deepEqual(hold.inputSchema.properties.until.type, ['string', 'null'])
    for (const args of [{ until: '2026-12-08', reason: '8–10 Dec release' }, { until: null }]) {
      const held = await client.callTool({ name: hold.name, arguments: { id: 'billy/b-m2', ...args } })
      assert.notEqual(held.isError, true)
      assert.deepEqual(requests.at(-1), { url: '/api/lanes/billy%2Fb-m2/hold', method: 'POST', body: args })
    }

    const reclaim = tools.find(t => t.name === 'workspace.workerTrees.reclaim')
    assert.ok(reclaim)
    assert.deepEqual(reclaim.inputSchema.properties.action.enum, ['list', 'preview', 'execute'])
    for (const action of ['preview', 'execute']) {
      const args = { action, tree: '/copies/exact tree', ...(action === 'execute' ? { token: 'single-use-preview' } : {}) }
      const outcome = await client.callTool({ name: reclaim.name, arguments: args })
      assert.notEqual(outcome.isError, true)
      assert.deepEqual(requests.at(-1), { url: '/api/worker-trees/reclaim', method: 'POST', body: args })
    }

  } finally {
    await client.close()
    await new Promise(resolve => api.close(resolve))
  }
})


// SEC-H2 (359, Codex Astra's review): the MCP client only ever talks to this machine, and never follows a redirect
// with its credentials (bearer key, pane proof, cwd, payload).
test('SEC-H2: a non-loopback destination gets no request and a clear error; a redirect is refused', { timeout: 20000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hormesis-mcp-sec-'))
  const tokenFile = join(dir, 'pane-token')
  await writeFile(tokenFile, 'pane-proof-secret')
  const elsewhere = []
  const other = createServer((req, res) => { elsewhere.push({ url: req.url, headers: req.headers }); res.end('{}') })
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve))
  const api = createServer((req, res) => {
    if (req.url === '/api/features') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ features: {} })) }
    res.statusCode = 307
    res.setHeader('location', `http://127.0.0.1:${other.address().port}${req.url}`)
    res.end()
  })
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  const server = fileURLToPath(new URL('../dist/mcp-server/server.js', import.meta.url))
  const env = { HW_SILENT: '1', HORMESIS_API_KEY: 'test-only-install-key', HORMESIS_PANE_TOKEN_FILE: tokenFile }
  const call = async (dest) => {
    const client = new Client({ name: 'sec-h2-test', version: '1.0.0' })
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], env: { ...env, HORMESIS_WORKSPACE_API: dest }, stderr: 'pipe' }))
      const r = await client.callTool({ name: 'workspace.getCurrentProject', arguments: {} })
      return { isError: r.isError === true, text: (r.content ?? []).map(c => c.text ?? '').join(' ') }
    } finally {
      await client.close()
    }
  }
  try {
    const offMachine = await call('http://hw-sec-h2.invalid:7020')
    assert.equal(offMachine.isError, true)
    assert.match(offMachine.text, /loopback/)
    assert.doesNotMatch(offMachine.text, /test-only-install-key|pane-proof-secret/)

    const redirected = await call(`http://127.0.0.1:${api.address().port}`)
    assert.equal(redirected.isError, true)
    assert.match(redirected.text, /redirect/)
    assert.deepEqual(elsewhere, [], 'the redirect target received nothing: no key, no pane proof, no cwd')
  } finally {
    await new Promise(resolve => api.close(resolve))
    await new Promise(resolve => other.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})
