import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { statSync } from 'node:fs'
import { dropPaneToken, mintPaneToken } from '../pane-token'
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
 * Hani F.'s r2 token probes (s1 r2 review), adopted for s1 r3 on the shared top of her project-identity probe (s1 review
 * #3, adopted for r2). r3 adaptations (diff in s1/r3/PROBES.diff): probe 1 is the DOCUMENTED-BOUNDARY test (PM ruling):
 * what the 439 threat model covers (no environment carries the token, header spoofing and no-token fail closed) and
 * where it stops (a deliberate same-user reader of the token file; documented, roadmap: peer-credential socket).
 * Probe 2 forwards through the MCP's token FILE; probe 3 uses r3's mint shape.
 *
 * Shared top, as adopted for s1 r2. Adaptation (diff in r2/PROBES.diff): the caller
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



const mint = (s: string) => { const r = mintPaneToken(s) as unknown as string | { token: string; file: string }; return typeof r === 'string' ? { token: r, file: undefined } : r }
const ROOT = process.cwd()

// Unix-only process probes (/bin/ps, nested node via execFileSync): skipped on Windows (windows-test-exec.guard).
describe.skipIf(process.platform === 'win32')('Reviewer r2 token adversarial probes (r3: documented boundary)', () => {
  it('documented boundary: no process environment carries the token; headers and absent tokens fail closed; a deliberate same-user file read is outside the model', async () => {
    await founderShares()
    expect((await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'true' }, from('session-unapproved'))).status).toBe(409)
    // What an agent CLI's processes carry (r4: its launch line names the file; the pane's shell gets nothing, pinned by org.439.guard): a path.
    const pane = mint('session-scraped')
    expect(typeof pane.file, 'the pane env names a token FILE, not the token').toBe('string')
    const child = spawn(process.execPath, ['-e', 'console.log("READY");setInterval(()=>{},1000)'], { env: { PATH: '/usr/bin:/bin', HORMESIS_PANE_TOKEN_FILE: pane.file! }, stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      await once(child.stdout!, 'data')
      const output = execFileSync('/bin/ps', ['eww', '-p', String(child.pid), '-o', 'command='], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
      expect(output.includes('HORMESIS_PANE_TOKEN_FILE='), 'the sibling reader sees the env (same user)').toBe(true)
      expect(output.includes(pane.token), 'a same-user environment read recovers no token').toBe(false)
      expect(/HORMESIS_PANE_TOKEN=/.test(output)).toBe(false)
    } finally { child.kill('SIGTERM'); await once(child, 'exit') }
    // Spoofed headers and an absent token stay refused (covered by the model).
    expect((await call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'true' }, { 'x-hormesis-source-pane': 'session-approved' })).status).toBe(403)
    // Where the model stops: the file is the user's own (0600) — a process that deliberately reads it, like any of our
    // files, is the same user. Documented in the module and the secrets notes, with the real fix on the roadmap.
    expect(statSync(pane.file!).mode & 0o777).toBe(0o600)
    for (const doc of ['src/main/services/pane-token.ts', 'src/main/services/secrets/CLAUDE.md']) {
      const text = readFileSync(join(ROOT, doc), 'utf8')
      expect(text, doc).toMatch(/THREAT MODEL/)
      expect(text, doc).toMatch(/not a sandbox between same-user processes/i)
      expect(text, doc).toMatch(/LOCAL_PEERPID/)
    }
  })

  it('nested process keeps its pane authority and real MCP api forwards it from the token file; no or retired file does not fall back to headers', async () => {
    await founderShares()
    const approved = mint('session-approved')
    const nested = execFileSync(process.execPath, ['-e', `const c=require('node:child_process');process.stdout.write(c.execFileSync(process.execPath,['-e','process.stdout.write(process.env.HORMESIS_PANE_TOKEN_FILE)'],{encoding:'utf8'}))`], { env: { PATH: '/usr/bin:/bin', HORMESIS_PANE_TOKEN_FILE: approved.file! }, encoding: 'utf8' })
    expect(nested === approved.file).toBe(true)
    expect(nested.includes(approved.token)).toBe(false)
    const mcp = readFileSync(join(ROOT, 'mcp-server/server.ts'), 'utf8'); const tree = ts.createSourceFile('mcp.ts', mcp, ts.ScriptTarget.Latest, true)
    const fns = tree.statements.filter((n): n is ts.FunctionDeclaration => ts.isFunctionDeclaration(n) && ['api', 'paneTokenHeader'].includes(n.name?.text ?? '')).map((n) => n.getText(tree)).join('\n')
    // SEC-H2: api() refuses first when the route was off this machine (API_REFUSED); this probe's route is local.
    const make = (env: Record<string, string>) => new Function('process', 'fetch', 'API_BASE', 'API_KEY', 'ANCESTOR_PIDS', 'readFileSync', 'API_REFUSED', ts.transpile(fns, { target: ts.ScriptTarget.ES2022 }) + ';return api')({ env, cwd: () => project }, async (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => { const r = await raw(url, init.method ?? 'GET', init.headers, init.body); return { ok: r.status < 400, status: r.status, statusText: '', text: async () => r.text, json: async () => JSON.parse(r.text) } }, base, 'synthetic-api-token', '', readFileSync, undefined)
    const api = make({ HORMESIS_PANE_TOKEN_FILE: nested, HORMESIS_PANE_ID: 'session-unapproved' })
    expect(await api('/api/secrets/exec', { method: 'POST', body: JSON.stringify({ name: 'ELEVENLABS_API_KEY', command: 'true' }) })).toMatchObject({ exitCode: 0 })
    await expect(make({ HORMESIS_PANE_ID: 'session-approved' })('/api/secrets')).rejects.toThrow(/403/)
    dropPaneToken('session-approved', approved.token) // retired: its file is gone, so the MCP sends no token at all
    await expect(api('/api/secrets')).rejects.toThrow(/403/)
  })

  it('retired and replaced tokens cannot be replayed while newer generation survives late exit', async () => {
    await founderShares(); const old = tokens['session-approved']; const next = mint('session-approved').token; dropPaneToken('session-approved', old)
    for (const token of [old]) expect((await call('/api/secrets', undefined, { 'x-hormesis-pane-token': token })).status).toBe(403)
    expect((await call('/api/secrets', undefined, { 'x-hormesis-pane-token': next })).status).toBe(200)
    dropPaneToken('session-approved', next); expect((await call('/api/secrets', undefined, { 'x-hormesis-pane-token': next })).status).toBe(403)
  })
})
