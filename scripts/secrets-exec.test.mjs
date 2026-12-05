import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
const source = readFileSync(new URL('../mcp-server/secrets-exec.ts', import.meta.url), 'utf8')
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const { submitSecretExec, secretExecStatus } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)

test('533 transport loss preserves run identity and uncertainty without retry', async () => {
  let calls = 0
  const api = async () => { calls++; throw new Error('fetch failed') }
  const result = await submitSecretExec(api, { command: 'sleep 300', name: 'FAKE_KEY', runId: 'transport-test-533' })
  assert.equal(calls, 1)
  assert.equal(result.runId, 'transport-test-533')
  assert.equal(result.state, 'unknown')
  assert.equal(result.statusUnavailable, true)
  assert.equal((await secretExecStatus(api, result.runId)).state, 'unknown')
})

test('533 successful submission and polling preserve the server result', async () => {
  const seen = []
  const api = async (path, init) => { seen.push([path, init]); return { state: 'exited', exitCode: 7 } }
  assert.deepEqual(await submitSecretExec(api, { command: 'true' }), { state: 'exited', exitCode: 7 })
  const id = JSON.parse(seen[0][1].body).runId
  assert.match(id, /^[a-f0-9-]{36}$/)
  await secretExecStatus(api, id)
  assert.equal(seen[1][0], `/api/secrets/exec/${id}`)
})

test('533 explicit pre-start refusal remains actionable', async () => {
  const r = await submitSecretExec(async () => { throw new Error('HTTP 403 Forbidden: missing pane token') }, { command: 'true' })
  assert.equal(r.state, 'not-started')
  assert.match(r.error, /missing pane token/)
})
