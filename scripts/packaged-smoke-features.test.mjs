// node --test scripts/packaged-smoke-features.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expectedTools, importTs, parseFeatures, readAsarFile, serveFeatures } from './packaged-smoke-features.mjs'

const repo = resolve(import.meta.dirname, '..')

/** A minimal asar: four UInt32LE (4, header pickle size, payload size, JSON length), the JSON tree, then the data. */
function asar(files) {
  const tree = { files: {} }, chunks = []
  let offset = 0
  for (const [path, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    let dir = tree
    const parts = path.split('/')
    for (const part of parts.slice(0, -1)) dir = (dir.files[part] ??= { files: {} })
    dir.files[parts.at(-1)] = { size: data.length, offset: String(offset), integrity: { algorithm: 'SHA256', hash: createHash('sha256').update(data).digest('hex') } }
    chunks.push(data)
    offset += data.length
  }
  const json = Buffer.from(JSON.stringify(tree))
  const padded = Math.ceil(json.length / 4) * 4
  const head = Buffer.alloc(16)
  head.writeUInt32LE(4, 0); head.writeUInt32LE(padded + 8, 4); head.writeUInt32LE(padded + 4, 8); head.writeUInt32LE(json.length, 12)
  return Buffer.concat([head, json, Buffer.alloc(padded - json.length), ...chunks])
}

test('reads a packed file from an asar and checks its recorded SHA-256', () => {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-asar-'))
  try {
    const archive = join(dir, 'app.asar')
    writeFileSync(archive, asar({ 'package.json': '{}', 'dist/main/index.js': 'const FEATURES = { a: true };' }))
    assert.equal(readAsarFile(archive, 'dist/main/index.js').toString(), 'const FEATURES = { a: true };')
    assert.throws(() => readAsarFile(archive, 'dist/main/missing.js'), /no dist\/main\/missing\.js/)
    const bad = asar({ 'dist/main/index.js': 'const FEATURES = { a: true };' })
    bad[bad.length - 3] ^= 1
    writeFileSync(archive, bad)
    assert.throws(() => readAsarFile(archive, 'dist/main/index.js'), /SHA-256/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parses the one FEATURES literal of a built main bundle, and refuses anything it would have to guess', () => {
  const built = 'x();\nconst FEATURES = { fleet: false, agentGraphs: true, founderTools: true, tasks: false };\nconst tasks = { tasks: true };'
  assert.deepEqual(parseFeatures(built), { fleet: false, agentGraphs: true, founderTools: true, tasks: false })
  assert.throws(() => parseFeatures('const flags = { agentGraphs: true };'), /found 0/)
  assert.throws(() => parseFeatures(`${built}\n${built}`), /found 2/)
  assert.throws(() => parseFeatures('const FEATURES = { agentGraphs: process.env.X === "1" };'), /not a literal boolean/)
})

test('the stub answers /api/features as the app does and records anything else', async () => {
  const stub = await serveFeatures({ agentGraphs: false })
  try {
    assert.deepEqual(await (await fetch(`${stub.url}/api/features`)).json(), { features: { agentGraphs: false } })
    assert.equal((await fetch(`${stub.url}/api/graph/templates`)).status, 404)
    assert.deepEqual(stub.hits, ['GET /api/graph/templates'])
  } finally {
    await stub.close()
  }
})

test('expected tools follow the flags by family (mcp-server/tool-features.ts), never a fixed list', async () => {
  const { featureOfTool } = await importTs(join(repo, 'mcp-server', 'tool-features.ts'))
  const allOn = ['workspace.getCurrentProject', 'workspace.graph.templates', 'workspace.graph.run', 'workspace.tasks.escalate', 'workspace.tasks.list', 'workspace.railway.getStatus', 'workspace.memory']
  assert.deepEqual(expectedTools(allOn, { agentGraphs: true, tasks: false, founderTools: true }, featureOfTool),
    ['workspace.getCurrentProject', 'workspace.graph.run', 'workspace.graph.templates', 'workspace.memory', 'workspace.railway.getStatus', 'workspace.tasks.escalate'])
  assert.deepEqual(expectedTools(allOn, { agentGraphs: false, tasks: false, founderTools: false }, featureOfTool),
    ['workspace.getCurrentProject', 'workspace.memory', 'workspace.tasks.escalate'])
})

test('the public flags (feature-flags.ts as committed) switch the graph family off', async () => {
  const { FEATURES } = await importTs(join(repo, 'src', 'shared', 'feature-flags.ts'))
  const { featureOfTool } = await importTs(join(repo, 'mcp-server', 'tool-features.ts'))
  assert.equal(FEATURES.agentGraphs, false)
  assert.deepEqual(expectedTools(['workspace.graph.templates', 'workspace.getCurrentProject'], FEATURES, featureOfTool), ['workspace.getCurrentProject'])
})
