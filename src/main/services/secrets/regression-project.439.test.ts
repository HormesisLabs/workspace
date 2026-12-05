import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { callerSessionId } from '../caller-identity'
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
 * raises the human's allow card; no route can share, allow, promote, rotate or revoke a shared key. Made-up values.
 *
 * Hani F.'s project-identity probe (s1 review #3), adopted for s1 r2. Adaptation (diff in r2/PROBES.diff): the caller
 * comes from the PRODUCTION secrets resolver whatever it is: api-server's `secretsCaller` (r2: pane token) when present,
 * else her original header resolvers (s1). Every request carries the calling pane's token AND her spoofable
 * `x-hormesis-source-pane`, so s1 is attributed by the header and r2 by the token. Her assertions are unchanged; one
 * case is added (the header alone, no token, must not reach any project).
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
const sourceProject = 'p1'
// r3: mint returns { token, file } (r2 returned the token itself).
type TokenModule = { mintPaneToken(sessionId: string): string | { token: string }; resetPaneTokensForTest(): void }
const minted = (m: TokenModule, s: string) => { const r = m.mintPaneToken(s); return typeof r === 'string' ? r : r.token }
type CallerModule = { secretsCallerOf: (...a: never[]) => { paneId: string | null; sessionId: string | null; projectId: string | null } }
// Absent on s1 (no pane token): loaded by a runtime path so the probe also runs there.
const tokenMod = await import(/* @vite-ignore */ ['..', 'pane-token'].join('/')).catch(() => null) as TokenModule | null
const callerMod = await import(/* @vite-ignore */ ['.', 'caller'].join('/')).catch(() => null) as CallerModule | null
const tabStoreFake = { findLeafBySession: (s: string) => s === 'session-approved' ? { tabId: 'tab-approved', paneId: 'pane-approved' } : s === 'session-unapproved' ? { tabId: 'tab-unapproved', paneId: 'pane-unapproved' } : null, getTabDomainId: (t: string) => t === 'tab-approved' ? sourceProject : 'p2' }
const source = readFileSync(join(process.cwd(), 'src/main/services/api-server.ts'), 'utf8')
const ast = ts.createSourceFile('api.ts', source, ts.ScriptTarget.Latest, true)
const fnText = (names: string[]) => ast.statements.filter((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && names.includes(n.name?.text ?? '')).map((n) => n.getText(ast)).join('\n')
const tokenResolver = fnText(['secretsCaller'])
const context = (tokenResolver && callerMod
  ? new Function('secretsCallerOf', 'tabStore', ts.transpile(tokenResolver, { target: ts.ScriptTarget.ES2022 }) + ';return secretsCaller')(callerMod.secretsCallerOf, tabStoreFake)
  : new Function('callerSessionId', 'ptyManager', 'tabStore', ts.transpile(fnText(['callerSession', 'resolveAgentPane', 'resolveCallerContext']), { target: ts.ScriptTarget.ES2022 }) + ';return resolveCallerContext')(callerSessionId, { listSessions: () => [] }, tabStoreFake)
) as (req: Request) => { paneId: string | null; projectId: string | null; sessionId?: string | null }
let cards: Array<{ request: SecretRequest; again: boolean }>
const bodies: string[] = []
let tokens: Record<string, string> = {}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hw439-routes-'))
  project = realpathSync(mkdtempSync(join(tmpdir(), 'hw439-proj-')))
  store = new SecretStore(join(dir, 'secrets'), cipher)
  cards = []
  tokenMod?.resetPaneTokensForTest()
  tokens = tokenMod ? { 'session-approved': minted(tokenMod, 'session-approved'), 'session-unapproved': minted(tokenMod, 'session-unapproved') } : {}
  const host: SecretsApiHost = {
    store,
    caller: (req: Request) => ({ sessionId: callerSessionId((n) => req.header(n), () => []), ...context(req), agent: 'probe-agent' } as ReturnType<SecretsApiHost['caller']>),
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
const call = async (path: string, body: unknown, headers: Record<string, string>) => {
  const res = await raw(`${base}${path}`, body === undefined ? 'GET' : 'POST', { 'content-type': 'application/json', ...headers }, body === undefined ? undefined : JSON.stringify(body))
  return { status: res.status, json: JSON.parse(res.text) as Record<string, unknown> }
}
/** The calling pane's own token (the MCP server forwards it from HORMESIS_PANE_TOKEN_FILE) plus a source-pane header it may forge. */
const from = (pane: 'session-approved' | 'session-unapproved', claims: string = pane) => ({ 'x-hormesis-pane-token': tokens[pane] ?? 'no-token-on-s1', 'x-hormesis-source-pane': claims })

/** The founder's side, as host.ts does it over IPC: a Roboshop key typed in the masked dialog, then shared. */
async function founderShares(share: Parameters<SecretStore['orgPromote']>[2] = { projects: ['p2'] }) {
  const { request } = await store.request({ projectId: 'p1', projectName: 'Roboshop', name: 'ELEVENLABS_API_KEY', purpose: 'voiceovers', scope: 'project', destinations: ['exec', 'env-file'], requesterPaneId: 'pane-n', requesterSessionId: 's-pane-n', requestedBy: 'Nora' })
  const set = await store.submit(request.id, FAKE)
  if (!set.ok) throw new Error(set.error)
  addSecretForRedaction('ELEVENLABS_API_KEY', FAKE)
  expect(await store.orgPromote('p1', 'ELEVENLABS_API_KEY', share)).toEqual({ ok: true })
}


describe('independent project identity boundary', () => {
  it('explicit other project is refused', async () => {
    await founderShares()
    expect((await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', projectId: 'p1', command: 'true' }, from('session-unapproved'))).status).toBe(403)
  })
  it('unapproved project must not use an approved project by spoofing the source session header', async () => {
    await founderShares()
    const own = await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'true' }, from('session-unapproved'))
    expect(own.status).toBe(409)
    const forged = await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'test -n "$ELEVENLABS_API_KEY"' }, from('session-unapproved', 'session-approved'))
    expect(forged.status, 'same HTTP client must not inherit another project grant from a chosen header').not.toBe(200)
  })
  it('the source header alone, with no pane token, reaches no project (added for r2)', async () => {
    await founderShares()
    const bare = await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'test -n "$ELEVENLABS_API_KEY"' }, { 'x-hormesis-source-pane': 'session-approved' })
    expect(bare.status).toBe(403)
  })
  it('renaming a project does not transfer its grant', async () => {
    await founderShares(); PROJECTS.p1 = 'Renamed project'; PROJECTS.p2 = 'Roboshop'
    expect((await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'true' }, from('session-unapproved'))).status).toBe(409)
    expect((await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'true' }, from('session-approved'))).status).toBe(200)
  })
})
