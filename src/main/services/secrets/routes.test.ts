import express, { type Request } from 'express'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { AddressInfo } from 'node:net'
import { request as httpRequest, type Server } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installSecretsApi, type SecretsApiHost } from './routes'
import { redactResponses } from './redact-response'
import { SecretStore, type SecretCipher, type SecretRequest } from './store'
import { addSecretForRedaction, resetRedactorForTest } from './redactor'
import type { SpawnFn } from './exec'
import { railwaySetVariable } from './railway-set'
import { hermeticEnv } from '../../../shared/hermetic-env'

// G1 A10: Railway is the founder build's only. These suites run the founder build's Railway path unless a test says public.
const flags = vi.hoisted(() => ({ founder: true }))
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'founderTools' ? flags.founder : Reflect.get(t, k) }) }
})

const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
const posix = process.platform !== 'win32'
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (p) => Buffer.from([...p].reverse().join('')).toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString()].reverse().join(''),
}

let dir: string
let project: string
let server: Server
let base: string
let store: SecretStore
let cards: Array<{ request: SecretRequest; again: boolean }>
let logs: string[]
let retired: string[]
let railwaySpawns: Array<{ args: readonly string[]; stdin: string }>
const bodies: string[] = []

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hw306-routes-'))
  project = realpathSync(mkdtempSync(join(tmpdir(), 'hw306-proj-')))
  store = new SecretStore(join(dir, 'secrets'), cipher)
  cards = []; logs = []; railwaySpawns = []; retired = []
  const fakeRailwaySpawn = ((_f: string, args: readonly string[]) => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true })
    const chunks: Buffer[] = []
    child.stdin.on('data', (c: Buffer) => chunks.push(c))
    child.stdin.on('end', () => {
      const stdin = Buffer.concat(chunks).toString()
      railwaySpawns.push({ args, stdin })
      child.stdout.end(`Set ${args[2]}=${stdin}\n`); child.stderr.end()
      setTimeout(() => child.emit('close', 0), 1)
    })
    return child
  }) as unknown as SpawnFn
  const host: SecretsApiHost = {
    store,
    caller: (req: Request) => ({ paneId: req.header('x-pane') ?? null, sessionId: req.header('x-pane') ? `s-${req.header('x-pane')}` : null, agent: req.header('x-agent') ?? 'api', projectId: req.header('x-project') ?? null }),
    project: (req: Request, explicit?: string | null) => {
      const id = explicit ?? req.header('x-project') ?? null
      return id === 'p1' ? { ok: true, projectId: 'p1', projectName: 'Acme', projectPath: project } : id === 'p2' ? { ok: true, projectId: 'p2', projectName: 'Other', projectPath: project } : { ok: false, error: 'no project' }
    },
    raiseCard: (request, opts) => { cards.push({ request, again: opts.again }); return { surfaced: true } },
    retireCard: (id) => { retired.push(id) },
    childEnv: () => ({ PATH: '/usr/bin:/bin' }),
    log: (l) => logs.push(l),
    railway: (input) => railwaySetVariable({ ...input, spawn: fakeRailwaySpawn }),
  }
  const app = express()
  app.use(express.json())
  app.use(redactResponses)
  // Capture every body the API sends, as an agent would receive it.
  app.use((_req, res, next) => { const send = res.send.bind(res); res.send = ((b?: unknown) => { bodies.push(String(b)); return send(b) }) as typeof res.send; next() })
  installSecretsApi(app, (_q, _s, next) => next(), host)
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  resetRedactorForTest()
  bodies.length = 0
  await new Promise((r) => server.close(r))
  rmSync(dir, { recursive: true, force: true }); rmSync(project, { recursive: true, force: true })
})

/** Node's own http client (the test DOM's fetch applies browser CORS rules). */
function raw(url: string, method = 'GET', headers: Record<string, string> = {}, body?: string): Promise<{ status: number; text: string }> {
  return new Promise((done, fail) => {
    const req = httpRequest(url, { method, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => done({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', fail)
    req.end(body)
  })
}

const call = async (path: string, body?: unknown, headers: Record<string, string> = { 'x-pane': 'pane-a', 'x-agent': 'Nora', 'x-project': 'p1' }) => {
  const res = await raw(`${base}${path}`, body === undefined ? 'GET' : 'POST', { 'content-type': 'application/json', ...headers }, body === undefined ? undefined : JSON.stringify(body))
  return { status: res.status, json: JSON.parse(res.text) as Record<string, unknown> }
}

it.runIf(posix)('533 a disconnected HTTP caller can poll the same run without repeating its side effect', async () => {
  const requested = await store.request({ projectId: 'p1', projectName: 'Acme', name: 'API_KEY', purpose: 'Synthetic lifetime proof', scope: 'project', destinations: ['exec'], requesterPaneId: 'pane-a', requesterSessionId: 's-pane-a', requestedBy: 'Nora' })
  await humanSets(requested.request.id)
  const body = { runId: 'http-disconnect-533', name: 'API_KEY', command: 'printf x >> count; sleep 0.5; exit 9' }
  const request = httpRequest(`${base}/api/secrets/exec`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-pane': 'pane-a', 'x-project': 'p1' } })
  request.on('error', () => {})
  request.end(JSON.stringify(body))
  await new Promise(resolve => setTimeout(resolve, 200))
  request.destroy()
  const retry = await call('/api/secrets/exec', body)
  expect(retry.json).toMatchObject({ runId: body.runId })
  await new Promise(resolve => setTimeout(resolve, 700))
  const status = await call(`/api/secrets/exec/${body.runId}`)
  expect(status.json).toMatchObject({ state: 'exited', exitCode: 9 })
  expect(readFileSync(join(project, 'count'), 'utf8')).toBe('x')
  expect((await call(`/api/secrets/exec/${body.runId}`, undefined, { 'x-pane': 'pane-b', 'x-project': 'p1' })).status).toBe(404)
  expect((await call('/api/secrets/exec', { ...body, command: 'true' })).status).toBe(409)
  expect((await call('/api/secrets/exec', { ...body, runId: 'detach-refused-533', detach: true })).status).toBe(400)
})

/** The human's side: IPC submit (host.submitSecret calls store.submit, then registers the value with the redactor). */
async function humanSets(requestId: string) {
  const r = await store.submit(requestId, FAKE)
  if (!r.ok) throw new Error(r.error)
  addSecretForRedaction(r.request.name, FAKE)
}

describe('306 secrets API: names in, names out', () => {
  it('request raises one card, dedupes, and returns no value; list shows the grant after the human sets it', async () => {
    const r = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'deploy the staging API', destinations: ['env-file', 'railway'], railway: { service: 'api' } })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ name: 'API_KEY', status: 'pending', existing: false, surfaced: true })
    const again = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'again' })
    expect(again.json).toMatchObject({ requestId: r.json.requestId, existing: true })
    expect(cards.map((c) => c.again)).toEqual([false, true])
    expect(cards[0].request).toMatchObject({ destinations: ['exec', 'env-file', 'railway'], envFile: '.env', railway: { service: 'api' }, requestedBy: 'Nora' })
    await humanSets(String(r.json.requestId))
    const status = await call(`/api/secrets/requests/${r.json.requestId}`)
    expect(status.json).toMatchObject({ status: 'set' })
    const list = await call('/api/secrets')
    expect(list.json.secrets).toEqual([expect.objectContaining({ name: 'API_KEY', last4: 'REAL' })])
    expect((await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'x' })).status).toBe(409)
    expect(bodies.join('\n')).not.toContain(FAKE)
  })

  it('validates names, scope and destinations', async () => {
    expect((await call('/api/secrets/requests', { name: 'api-key', purpose: 'x' })).status).toBe(400)
    expect((await call('/api/secrets/requests', { name: 'API_KEY' })).status).toBe(400)
    expect((await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'x', destinations: ['email'] })).status).toBe(400)
    expect((await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'x', destinations: ['env-file'], envFile: '../.env' })).status).toBe(400)
    // 439 s1 r2 (security fix): a caller with no identified pane is refused outright (403) before any field is read; it
    // was a 400 for scope 'requester' only.
    expect((await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'x', scope: 'requester' }, { 'x-project': 'p1' })).status).toBe(403)
    expect((await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'x', projectId: 'p2' })).status).toBe(403)
  })

  it.runIf(posix)('exec injects by name; printed values come back redacted; use is audited without the value', async () => {
    const req = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'p' })
    expect((await call('/api/secrets/exec', { name: 'API_KEY', command: 'true' })).status).toBe(409) // not set yet
    await humanSets(String(req.json.requestId))
    const r = await call('/api/secrets/exec', { name: 'API_KEY', command: 'test -n "$API_KEY" && printf "%s|" "$API_KEY" | tr -d "|"; echo; pwd' })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ exitCode: 0, stdout: `[secret:API_KEY]\n${project}\n`, redacted: 1 })
    const list = await call('/api/secrets')
    expect((list.json.secrets as Array<{ consumers: string[]; lastUsedAt: string | null }>)[0]).toMatchObject({ consumers: ['Nora'], lastUsedAt: expect.any(String) })
    const audit = readFileSync(join(dir, 'secrets', 'audit.jsonl'), 'utf8')
    expect(audit).toContain('"event":"use"')
    expect(audit).not.toContain(FAKE)
    expect(bodies.join('\n')).not.toContain(FAKE)
    expect(logs.join('\n')).not.toContain(FAKE)
  })

  it.runIf(posix)('exec refuses: no pane, another project, an obvious print, a cwd outside the project', async () => {
    const req = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'p' })
    await humanSets(String(req.json.requestId))
    expect((await call('/api/secrets/exec', { name: 'API_KEY', command: 'true' }, { 'x-project': 'p1' })).status).toBe(403)
    expect((await call('/api/secrets/exec', { name: 'API_KEY', command: 'true' }, { 'x-pane': 'pane-z', 'x-agent': 'Zed', 'x-project': 'p2' })).status).toBe(404)
    expect((await call('/api/secrets/exec', { name: 'API_KEY', command: 'printenv API_KEY' })).status).toBe(400)
    expect((await call('/api/secrets/exec', { name: 'API_KEY', command: 'true', cwd: '..' })).status).toBe(403)
    expect(readFileSync(join(dir, 'secrets', 'audit.jsonl'), 'utf8').match(/"event":"denied"/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it('requester scope: only the asking pane may use it', async () => {
    const req = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'p', scope: 'requester' })
    await humanSets(String(req.json.requestId))
    const other = await call('/api/secrets/exec', { name: 'API_KEY', command: 'true' }, { 'x-pane': 'pane-b', 'x-agent': 'Ivo', 'x-project': 'p1' })
    expect(other).toMatchObject({ status: 403, json: { error: expect.stringMatching(/scoped to the agent that requested it/) } })
  })

  it('env-file needs that destination; then writes the granted file (git-ignored)', async () => {
    const a = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'p' })
    await humanSets(String(a.json.requestId))
    expect((await call('/api/secrets/env-file', { name: 'API_KEY' })).status).toBe(403)
    await call('/api/secrets/revoke', { name: 'API_KEY' })
    const b = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'p', destinations: ['env-file'], envFile: '.env.local' })
    await humanSets(String(b.json.requestId))
    execFileSync('git', ['-C', project, 'init', '-q'], { env: hermeticEnv(process.env, { GIT_CONFIG_GLOBAL: '/dev/null' }) })
    writeFileSync(join(project, '.gitignore'), '.env*\n')
    const w = await call('/api/secrets/env-file', { name: 'API_KEY', file: '../../etc/passwd' }) // `file` is ignored: the grant decides
    expect(w).toMatchObject({ status: 200, json: { ok: true, file: '.env.local', key: 'API_KEY', action: 'added' } })
    expect(readFileSync(join(project, '.env.local'), 'utf8')).toContain(FAKE)
    expect(bodies.join('\n')).not.toContain(FAKE)
  })

  it('railway: value on stdin only, target from the grant, output redacted', async () => {
    const r = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'p', destinations: ['railway'], railway: { service: 'api', environment: 'staging' } })
    await humanSets(String(r.json.requestId))
    const set = await call('/api/secrets/railway', { name: 'API_KEY', service: 'evil' })
    expect(set).toMatchObject({ status: 200, json: { ok: true, output: 'Set API_KEY=[secret:API_KEY]\n' } })
    expect(railwaySpawns).toEqual([{ args: ['variable', 'set', 'API_KEY', '--stdin', '--service', 'api', '--environment', 'staging'], stdin: FAKE }])
    expect(bodies.join('\n')).not.toContain(FAKE)
  })

  it('G1 A10: the public build refuses a Railway destination at the request and at the use; no Railway CLI starts', async () => {
    flags.founder = false
    try {
      const r = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'p', destinations: ['railway'], railway: { service: 'api' } })
      expect(r.status).toBe(400)
      expect(String(r.json.error)).toMatch(/Railway is not part of this build/)
      expect(cards).toEqual([])
      // A grant that already names Railway (made by an older or founder build) is refused at the use.
      const old = await store.request({ projectId: 'p1', projectName: 'Acme', name: 'OLD_KEY', purpose: 'p', scope: 'project', destinations: ['railway'], railway: { service: 'api' }, requesterPaneId: 'pane-a', requesterSessionId: 's-pane-a', requestedBy: 'Nora' })
      await humanSets(old.request.id)
      const set = await call('/api/secrets/railway', { name: 'OLD_KEY' })
      expect(set.status).toBe(403)
      expect(railwaySpawns).toEqual([])
      expect(bodies.join('\n')).not.toContain(FAKE)
    } finally { flags.founder = true }
  })

  it('rotate raises a rotate card for the same grant; revoke removes the secret', async () => {
    const r = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'p' })
    await humanSets(String(r.json.requestId))
    const rot = await call('/api/secrets/rotate', { name: 'API_KEY' })
    expect(rot.json).toMatchObject({ kind: 'rotate', status: 'pending' })
    expect(cards.at(-1)?.request.kind).toBe('rotate')
    expect(await call('/api/secrets/revoke', { name: 'API_KEY' })).toMatchObject({ status: 200, json: { revoked: true } })
    // r2 (F5): the revoke closed the pending rotation and retired its card; a late value brings nothing back.
    expect(retired).toEqual([rot.json.requestId])
    expect(await store.submit(String(rot.json.requestId), `${FAKE}-late`)).toMatchObject({ ok: false })
    expect((await call(`/api/secrets/requests/${rot.json.requestId}`)).json).toMatchObject({ status: 'revoked' })
    expect((await call('/api/secrets/revoke', { name: 'API_KEY' })).status).toBe(404)
  })

  it('the API-wide wrapper redacts any route, not only these', async () => {
    addSecretForRedaction('API_KEY', FAKE)
    const app = express()
    app.use(redactResponses)
    app.get('/x', (_q, res) => res.json({ screen: `$ cat .env\nAPI_KEY=${FAKE}` }))
    app.get('/t', (_q, res) => res.type('text/plain').send(Buffer.from(`k=${FAKE}`)))
    const s: Server = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)) })
    const u = `http://127.0.0.1:${(s.address() as AddressInfo).port}`
    expect((await raw(`${u}/x`)).text).toBe(JSON.stringify({ screen: '$ cat .env\nAPI_KEY=[secret:API_KEY]' }))
    expect((await raw(`${u}/t`)).text).toBe('k=[secret:API_KEY]')
    await new Promise((r) => s.close(r))
  })
})

vi.setConfig({ testTimeout: 20_000 })
