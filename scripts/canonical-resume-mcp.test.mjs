import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('bundled canonical resume schema, forwarding and attach never kill/clone live writers', { timeout: 20000 }, async () => {
  const root = '01a0cc64-943b-7d70-ab40-b2622a457f14'
  const requests = []
  let owned = true
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
    requests.push({ path: req.url, body })
    res.setHeader('content-type', 'application/json')
    if (req.url === '/api/claude/processes') res.end(JSON.stringify([{ pid: 12345, cwd: '/hw', sessionId: root, agent: 'codex', workspaceOwned: owned }]))
    else if (req.url === '/api/panes') res.end(JSON.stringify({ ok: true, canonical: true, paneId: 'ravi', sessionId: 'pty', tabId: 'original-tab' }))
    else { res.statusCode = 500; res.end(JSON.stringify({ error: `unexpected request ${req.url}` })) }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const dir = await mkdtemp(join(tmpdir(), 'hw-canonical-mcp-'))
  const client = new Client({ name: 'canonical-resume-test', version: '1.0.0' })
  try {
    await copyFile(new URL('../dist/mcp-server/server.js', import.meta.url), join(dir, 'server.js'))
    await writeFile(join(dir, 'package.json'), '{"type":"module"}')
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(dir, 'server.js')], cwd: dir,
      env: { HORMESIS_WORKSPACE_API: `http://127.0.0.1:${server.address().port}`, HORMESIS_API_KEY: 'test-only-no-live-credentials' }, stderr: 'pipe' }))
    const { tools } = await client.listTools()
    const open = tools.find(t => t.name === 'workspace.openClaudePane')
    assert.ok(open.inputSchema.properties.resumeSessionId, 'structured resume field must be exposed by the actual bundle')
    assert.equal(open.inputSchema.properties.resumeSessionId.type, 'string')
    requests.length = 0 // listTools performed its read-only /api/features request
    const invalid = await client.callTool({ name: 'workspace.openClaudePane', arguments: { projectId: 'hw', agent: 'codex', resumeSessionId: 123 } })
    assert.match(JSON.stringify(invalid), /resumeSessionId/)
    assert.equal(requests.length, 0, 'invalid explicit resume must not silently become a fresh launch')
    await client.callTool({ name: 'workspace.openClaudePane', arguments: { projectId: 'hw', agent: 'codex', resumeSessionId: root } })
    assert.equal(requests.at(-1).body.resumeSessionId, root)
    assert.equal(requests.at(-1).body.autoCommand, undefined)
    requests.length = 0
    await client.callTool({ name: 'workspace.claude.attach', arguments: { pid: 12345, killOriginal: true, projectName: 'must-not-create' } })
    assert.deepEqual(requests.map(r => r.path), ['/api/claude/processes', '/api/panes'])
    assert.equal(requests.at(-1).body.requireExistingResume, true)
    assert.equal(requests.at(-1).body.resumeSessionId, root)
    requests.length = 0; owned = false
    const refused = await client.callTool({ name: 'workspace.claude.attach', arguments: { pid: 12345 } })
    assert.match(JSON.stringify(refused), /external|unattributed/i)
    assert.deepEqual(requests.map(r => r.path), ['/api/claude/processes'])
    requests.length = 0
    await client.callTool({ name: 'workspace.claude.attachMany', arguments: { dryRun: false, target: { projectName: 'must-not-create' } } })
    assert.deepEqual(requests.map(r => r.path), ['/api/claude/processes'])
  } finally {
    await client.close(); await new Promise(resolve => server.close(resolve)); await rm(dir, { recursive: true, force: true })
  }
})
