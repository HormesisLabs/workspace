import express, { type Request } from 'express'
import type { AddressInfo } from 'node:net'
import { request as httpRequest, type Server } from 'node:http'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installSecretsApi, type SecretsApiHost } from './routes'
import { redactResponses } from './redact-response'
import { SecretStore, type SecretCipher, type SecretRequest } from './store'
import { addSecretForRedaction, resetRedactorForTest } from './redactor'

/**
 * 439 slice 1: the agents' side of shared keys over HTTP. An agent asks or uses by NAME; the first use in a project
 * raises the human's allow card; no route can allow, promote, rotate or revoke a shared key (s2: a lead may share, share.439s2.test.ts). Made-up values.
 */
const FAKE = 'fake-sk-ORG-0000-NOT-REAL'
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (p) => Buffer.from([...p].reverse().join('')).toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString()].reverse().join(''),
}
const PROJECTS: Record<string, string> = { p1: 'Roboshop', p2: 'BirdBite', p3: 'Other' }

let dir: string
let project: string
let server: Server
let base: string
let store: SecretStore
let cards: Array<{ request: SecretRequest; again: boolean }>
const bodies: string[] = []

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hw439-routes-'))
  project = realpathSync(mkdtempSync(join(tmpdir(), 'hw439-proj-')))
  store = new SecretStore(join(dir, 'secrets'), cipher)
  cards = []
  const host: SecretsApiHost = {
    store,
    caller: (req: Request) => ({ paneId: req.header('x-pane') ?? null, sessionId: req.header('x-pane') ? `s-${req.header('x-pane')}` : null, agent: req.header('x-agent') ?? 'api', projectId: req.header('x-project') ?? null }),
    project: (req: Request, explicit?: string | null) => {
      const id = explicit ?? req.header('x-project') ?? null
      return id && PROJECTS[id] ? { ok: true, projectId: id, projectName: PROJECTS[id], projectPath: project } : { ok: false, error: 'no project' }
    },
    raiseCard: (request, opts) => { cards.push({ request, again: opts.again }); return { surfaced: true } },
    childEnv: () => ({ PATH: '/usr/bin:/bin' }),
    log: () => undefined,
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

function raw(url: string, method: string, headers: Record<string, string>, body?: string): Promise<{ status: number; text: string }> {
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
const as = (pane: string, agent: string, projectId: string) => ({ 'x-pane': pane, 'x-agent': agent, 'x-project': projectId })
const zoe = as('pane-z', 'Zoe', 'p2')
const call = async (path: string, body: unknown, headers: Record<string, string>) => {
  const res = await raw(`${base}${path}`, body === undefined ? 'GET' : 'POST', { 'content-type': 'application/json', ...headers }, body === undefined ? undefined : JSON.stringify(body))
  return { status: res.status, json: JSON.parse(res.text) as Record<string, unknown> }
}

/** The founder's side, as host.ts does it over IPC: a Roboshop key typed in the masked dialog, then shared. */
async function founderShares(share: Parameters<SecretStore['orgPromote']>[2] = { projects: ['p2'] }) {
  const { request } = await store.request({ projectId: 'p1', projectName: 'Roboshop', name: 'ELEVENLABS_API_KEY', purpose: 'voiceovers', scope: 'project', destinations: ['exec', 'env-file'], requesterPaneId: 'pane-n', requesterSessionId: 's-pane-n', requestedBy: 'Nora' })
  const set = await store.submit(request.id, FAKE)
  if (!set.ok) throw new Error(set.error)
  addSecretForRedaction('ELEVENLABS_API_KEY', FAKE)
  expect(await store.orgPromote('p1', 'ELEVENLABS_API_KEY', share)).toEqual({ ok: true })
}

describe('439 shared keys over the agents API', () => {
  it('BirdBite asks for a key another project shared: one allow card (no value asked), deduped; after Allow it runs by name, redacted', async () => {
    await founderShares()
    const ask = await call('/api/secrets/requests', { name: 'ELEVENLABS_API_KEY', purpose: 'voiceover for the trailer' }, zoe)
    expect(ask.status).toBe(200)
    expect(ask.json).toMatchObject({ kind: 'allow', status: 'pending', org: true, existing: false, note: expect.stringMatching(/shared key/) })
    expect(cards).toEqual([{ request: expect.objectContaining({ kind: 'allow', projectId: 'p2', projectName: 'BirdBite', requestedBy: 'Zoe' }), again: false }])
    expect((await call('/api/secrets/requests', { name: 'ELEVENLABS_API_KEY', purpose: 'again' }, zoe)).json).toMatchObject({ existing: true })
    expect(cards[1].again).toBe(true)
    // Not allowed yet: refused, with no second card.
    const early = await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'echo hi' }, zoe)
    expect(early.status).toBe(409)
    expect(cards).toHaveLength(2)
    expect(await store.orgAllow(ask.json.requestId as string)).toMatchObject({ ok: true })
    const run = await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'test -n "$ELEVENLABS_API_KEY" && printf "k=%s|" "$ELEVENLABS_API_KEY" | tr -d "|"; echo' }, zoe)
    expect(run.status).toBe(200)

    expect(run.json).toMatchObject({ exitCode: 0, stdout: 'k=[secret:ELEVENLABS_API_KEY]\n', redacted: 1 })
    expect(bodies.join('\n')).not.toContain(FAKE)
  })

  it('a first USE with no ask raises the allow card itself (destination asked = the use\'s), and says so', async () => {
    await founderShares()
    const first = await call('/api/secrets/env-file', { name: 'ELEVENLABS_API_KEY' }, zoe)
    expect(first.status).toBe(409)
    expect(first.json).toMatchObject({ error: expect.stringMatching(/has been asked to allow it/), kind: 'allow', status: 'pending', surfaced: true })
    expect(cards).toEqual([{ request: expect.objectContaining({ kind: 'allow', destinations: ['exec', 'env-file'], envFile: '.env' }), again: false }])
  })

  it('a project the key is not shared with is refused and raises no card; list does not show the key there', async () => {
    await founderShares()
    const p3 = as('pane-o', 'Omar', 'p3')
    expect(await call('/api/secrets/requests', { name: 'ELEVENLABS_API_KEY', purpose: 'x' }, p3)).toMatchObject({ status: 403, json: { error: expect.stringMatching(/not shared with this project/) } })
    expect((await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'true' }, p3)).status).toBe(403)
    expect(cards).toEqual([])
    expect((await call('/api/secrets', undefined, p3)).json.secrets).toEqual([])
  })

  it('list: the shared key by name in a project it is shared with, its grant state, never its last 4 or other projects', async () => {
    await founderShares()
    await call('/api/secrets/requests', { name: 'ELEVENLABS_API_KEY', purpose: 'voiceover' }, zoe)
    const list = await call('/api/secrets', undefined, zoe)
    expect(list.json.secrets).toEqual([expect.objectContaining({ name: 'ELEVENLABS_API_KEY', org: true, grant: 'pending', last4: '••••' })])
    expect(JSON.stringify(list.json)).not.toMatch(/Roboshop|p1|Nora|REAL/)
  })

  it('no agent route can allow, share, promote, rotate or revoke a shared key', async () => {
    await founderShares()
    const ask = await call('/api/secrets/requests', { name: 'ELEVENLABS_API_KEY', purpose: 'voiceover' }, zoe)
    for (const path of ['/api/secrets/allow', '/api/secrets/promote', '/api/org/keys', '/api/secrets/requests/' + String(ask.json.requestId) + '/allow']) {
      const res = await raw(`${base}${path}`, 'POST', { 'content-type': 'application/json', ...zoe }, JSON.stringify({ name: 'ELEVENLABS_API_KEY', requestId: ask.json.requestId, share: 'all' }))
      expect(res.status, path).toBe(404)
    }
    // s2 (the founder's go, 18 Oct): /api/secrets/share exists for LEADS of the key's own project (share.439s2.test.ts).
    // This host wires no lead check, so it refuses every caller; and nothing in it can allow an ask.
    const shared = await raw(`${base}/api/secrets/share`, 'POST', { 'content-type': 'application/json', ...zoe }, JSON.stringify({ name: 'ELEVENLABS_API_KEY', toProjects: ['p3'] }))
    expect(shared.status).toBe(403)
    // The 306 routes act on the caller's own project keys only: a shared key is not one.
    expect((await call('/api/secrets/revoke', { name: 'ELEVENLABS_API_KEY' }, as('pane-n', 'Nora', 'p1'))).status).toBe(404)
    expect((await call('/api/secrets/rotate', { name: 'ELEVENLABS_API_KEY' }, as('pane-n', 'Nora', 'p1'))).status).toBe(404)
    expect((await store.getRequest(ask.json.requestId as string))?.status).toBe('pending')
    expect((await store.orgSnapshot()).keys).toHaveLength(1)
  })
})
