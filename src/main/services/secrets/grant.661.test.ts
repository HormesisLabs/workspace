/**
 * 661 r2 (review FAIL r1, the agent; brief item 2): a stored secret could not gain a destination. `secrets.request`
 * answered 409 "already stored", writeEnv 403, and rotate kept the grant, so the founder retyped the value under a
 * second name. Now asking again for a stored secret with a destination it lacks raises a click card (kind `grant`:
 * Allow / Decline, no value); only the human's Allow (`store.grantAllow`, reached from top-frame IPC) adds it.
 * Fakes only.
 */
import express, { type Request } from 'express'
import type { AddressInfo } from 'node:net'
import { request as httpRequest, type Server } from 'node:http'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installSecretsApi, type SecretsApiHost } from './routes'
import { redactResponses } from './redact-response'
import { SecretStore, type RequestInput, type SecretCipher, type SecretRequest } from './store'
import { resetRedactorForTest } from './redactor'

// G1 A10: a Railway destination exists in the founder build only (routes.ts refuses it in public builds).
vi.mock('../../../shared/feature-flags', async (orig) => {
  const real = await orig<typeof import('../../../shared/feature-flags')>()
  return { ...real, FEATURES: { ...real.FEATURES, founderTools: true } }
})

const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (p) => Buffer.from([...p].reverse().join('')).toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString()].reverse().join(''),
}
const input = (over: Partial<RequestInput> = {}): RequestInput => ({
  projectId: 'p1', projectName: 'Acme', name: 'API_KEY', purpose: 'call the test API', scope: 'project',
  destinations: ['exec'], requesterPaneId: 'pane-a', requesterSessionId: 's-pane-a', requestedBy: 'Nora', ...over,
})

let dir: string
let project: string
let server: Server
let base: string
let store: SecretStore
let cards: Array<{ request: SecretRequest; again: boolean }>
const bodies: string[] = []

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hw661-grant-'))
  project = realpathSync(mkdtempSync(join(tmpdir(), 'hw661-proj-')))
  store = new SecretStore(join(dir, 'secrets'), cipher)
  cards = []
  const host: SecretsApiHost = {
    store,
    caller: (req: Request) => ({ paneId: req.header('x-pane') ?? null, sessionId: req.header('x-pane') ? `s-${req.header('x-pane')}` : null, agent: req.header('x-agent') ?? 'api', projectId: req.header('x-project') ?? null }),
    project: (req: Request, explicit?: string | null) => ((explicit ?? req.header('x-project')) === 'p1' ? { ok: true, projectId: 'p1', projectName: 'Acme', projectPath: project } : { ok: false, error: 'no project' }),
    raiseCard: (request, opts) => { cards.push({ request, again: opts.again }); return { surfaced: true } },
    childEnv: () => ({ PATH: '/usr/bin:/bin' }),
    log: () => undefined,
    writeEnv: (o) => import('./env-file').then((m) => m.writeEnvKey({ ...o, checkIgnore: async () => 'ignored' })),
  }
  const app = express()
  app.use(express.json())
  app.use(redactResponses)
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

const call = (path: string, body: unknown, headers: Record<string, string> = { 'x-pane': 'pane-a', 'x-agent': 'Nora', 'x-project': 'p1' }) =>
  new Promise<{ status: number; json: Record<string, unknown> }>((done, fail) => {
    const req = httpRequest(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => done({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown> }))
    })
    req.on('error', fail)
    req.end(JSON.stringify(body))
  })

async function stored(over: Partial<RequestInput> = {}): Promise<void> {
  const { request } = await store.request(input(over))
  expect(await store.submit(request.id, FAKE)).toMatchObject({ ok: true })
}
const view = async (name = 'API_KEY') => (await store.list('p1')).secrets.find((s) => s.name === name)
const enc = () => (JSON.parse(readFileSync(join(dir, 'secrets', 'store.json'), 'utf8')) as { secrets: Array<{ name: string; enc: string }> }).secrets.find((s) => s.name === 'API_KEY')?.enc

describe('661: a stored secret gains a destination by the human\'s click, without retyping', () => {
  it('the incident: asking again with env-file raises a click card instead of 409; nothing changes until Allow', async () => {
    await stored()
    const before = enc()
    // What ToneHill hit: the use is refused, and its text now names the way out.
    const refused = await call('/api/secrets/env-file', { name: 'API_KEY' })
    expect(refused.status).toBe(403)
    expect(String(refused.json.error)).toMatch(/workspace\.secrets\.request/)
    expect(String(refused.json.error)).toMatch(/one click/)

    const asked = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'write it to .env for the review script', destinations: ['env-file'] })
    expect(asked.status).toBe(200)
    expect(asked.json).toMatchObject({ kind: 'grant', status: 'pending', surfaced: true, existing: false })
    expect(String(asked.json.note)).toMatch(/no value is typed/)
    expect(cards).toHaveLength(1)
    expect(cards[0].request).toMatchObject({ kind: 'grant', name: 'API_KEY', adds: ['env-file'], destinations: ['exec', 'env-file'], envFile: '.env' })

    // Asking is not granting: an agent cannot give it to itself.
    expect((await view())?.destinations).toEqual(['exec'])
    expect((await call('/api/secrets/env-file', { name: 'API_KEY' })).status).toBe(403)
    // No value is entered for it.
    expect(await store.submit(cards[0].request.id, 'fake-other-TEST-9999-NOT-REAL')).toMatchObject({ ok: false, error: expect.stringMatching(/no value/) })
    expect(enc()).toBe(before)

    // The human's Allow.
    expect(await store.grantAllow(cards[0].request.id)).toMatchObject({ ok: true, request: { status: 'set' } })
    expect((await view())?.destinations).toEqual(['exec', 'env-file'])
    expect(enc()).toBe(before) // the same value: nothing retyped
    const wrote = await call('/api/secrets/env-file', { name: 'API_KEY' })
    expect(wrote).toMatchObject({ status: 200, json: { ok: true, file: '.env', key: 'API_KEY' } })
    expect(readFileSync(join(project, '.env'), 'utf8')).toBe(`API_KEY=${FAKE}\n`)
    expect(bodies.join('\n')).not.toContain(FAKE)
    const audit = readFileSync(join(dir, 'secrets', 'audit.jsonl'), 'utf8')
    expect(audit).not.toContain(FAKE)
    expect(audit.trim().split('\n').map((l) => JSON.parse(l) as { event: string; agent: string; detail?: string }).find((l) => l.event === 'allow')).toMatchObject({ agent: 'human', detail: expect.stringContaining('env-file') })
  })

  it('nothing new asked: still 409 "already stored"; the same ask twice is one card', async () => {
    await stored()
    expect((await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'again' })).status).toBe(409)
    await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'railway', destinations: ['railway'] })
    const again = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'railway', destinations: ['railway'] })
    expect(again.json).toMatchObject({ kind: 'grant', existing: true })
    expect(cards.map((c) => c.again)).toEqual([false, true])
  })

  it('Decline changes nothing; a pending rotation and a grant ask are separate questions; a revoke closes the ask', async () => {
    await stored()
    const rot = await store.rotate('p1', 'API_KEY', { paneId: 'pane-a', sessionId: 's-pane-a', agent: 'Nora', projectName: 'Acme' })
    const asked = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'env', destinations: ['env-file'] })
    expect(asked.json).toMatchObject({ kind: 'grant', existing: false })
    expect(rot.ok && rot.request.id).not.toBe(asked.json.requestId)
    expect(await store.decline(String(asked.json.requestId))).toMatchObject({ status: 'declined' })
    expect((await view())?.destinations).toEqual(['exec'])
    expect(await store.grantAllow(String(asked.json.requestId))).toMatchObject({ ok: false })
    const second = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'env', destinations: ['env-file'] })
    expect(second.json).toMatchObject({ kind: 'grant', existing: false })
    await store.revoke('p1', 'API_KEY', { paneId: 'pane-a', agent: 'Nora' })
    expect(await store.grantAllow(String(second.json.requestId))).toMatchObject({ ok: false })
    expect(await view()).toBeUndefined()
  })

  it('a secret scoped to one agent: another agent cannot ask to widen it; a file secret stays exec-only', async () => {
    await stored({ scope: 'requester' })
    const other = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'env', destinations: ['env-file'] }, { 'x-pane': 'pane-b', 'x-agent': 'Omar', 'x-project': 'p1' })
    expect(other.status).toBe(403)
    expect(cards).toHaveLength(0)
    const own = await call('/api/secrets/requests', { name: 'API_KEY', purpose: 'env', destinations: ['env-file'] })
    expect(own.json).toMatchObject({ kind: 'grant' })
    const { request } = await store.request(input({ name: 'KEY_FILE', type: 'file' }))
    expect(await store.submitFile(request.id, { fileName: 'key.json', bytes: Buffer.from('{"fake":"fake-file-TEST-2222-NOT-REAL"}\n'), fields: {} })).toMatchObject({ ok: true })
    expect(await store.askGrant(input({ name: 'KEY_FILE', destinations: ['exec', 'env-file'] }))).toMatchObject({ ok: false, status: 403 })
  })
})
