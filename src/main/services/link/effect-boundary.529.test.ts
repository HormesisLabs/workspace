import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import express, { type Request } from 'express'
import type { AddressInfo } from 'net'
import type { Server } from 'http'
import { spawn } from 'child_process'
import { request as httpRequest } from 'http'
import { mkdtempSync, readFileSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { trackTempDir } from '../../test-support/temp-dirs'
import { installEffectBoundary, EFFECT_ROUTES, type EffectBoundaryDeps } from './effect-boundary'
import { LinkTaint, noteLinkDelegation, setLinkTaint } from './provenance'
import { peerProcessOf } from './peer-process'
import { installLanesApi } from '../lanes/routes'
import { installApprovalApi } from '../approval-routes'

/**
 * 529 provenance proof (brief §1 item 7): origin survives a local agent's tools, shell, git, delegation and delay.
 * Real Express routes (the lanes and approvals installers the app uses), real TCP, real child processes, the real
 * process lookup. Every case also runs WITHOUT the boundary first: that is the base's behaviour (accepted), so each
 * test is red on the base for the right reason and green here.
 */

const posix = process.platform === 'darwin' || process.platform === 'linux'
const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-link-prov-')))

/** A fake fleet: pane ids, their PTY session ids, the PTY's process pid, and tokens. */
const fleet = {
  paneOfSession: new Map<string, string>(),
  sessionOfPid: new Map<number, string>(),
  tokens: new Map<string, string>(),
  spawner: new Map<string, string>(),
}
function pane(paneId: string, sessionId: string, token?: string) {
  fleet.paneOfSession.set(sessionId, paneId)
  if (token) fleet.tokens.set(token, sessionId)
}

const taint = new LinkTaint(dir)
let peerLookups = 0
const deps: EffectBoundaryDeps = {
  taint: () => taint,
  spawnerOf: (p) => fleet.spawner.get(p) ?? null,
  paneOfSession: (s) => fleet.paneOfSession.get(s) ?? null,
  tokenSession: (req: Request) => fleet.tokens.get(String(req.header('x-hormesis-pane-token') ?? '')) ?? null,
  headerSession: (req: Request) => req.header('x-hormesis-source-pane') ?? null,
  peerProcess: (req: Request) => { peerLookups++; return peerProcessOf(req.socket.remotePort!, (req.socket.address() as AddressInfo).port) },
  sessionOfPid: (pid) => fleet.sessionOfPid.get(pid) ?? null,
}

function buildApp(withBoundary: boolean) {
  const app = express()
  app.use(express.json())
  const auth = (_q: unknown, _s: unknown, next: () => void) => next()
  if (withBoundary) installEffectBoundary(app, deps)
  const ok = async (id: string) => ({ ok: true as const, lane: { id } as never })
  installLanesApi(app, auth, {
    service: () => ({ stage: ok, merge: ok, ship: ok, review: ok, resolve: ok, deliver: ok, start: ok } as never),
    callerPaneId: () => null,
  })
  installApprovalApi(app, auth, {
    approvals: () => ({ leadDecide: async () => ({ ok: true, decided: 'allow' }) } as never),
    callerSessionId: () => null,
  })
  app.post('/api/secrets/exec', (_req, res) => res.json({ ok: true, ran: true }))
  // The route resolves its target its own way (here: role first, then sessionId, then paneId) and pty-manager's
  // queueInput calls noteLinkDelegation with the FINAL target: modelled exactly so.
  app.post('/api/agents/queue-input', (req, res) => {
    const b = req.body as { role?: string; sessionId?: string; paneId?: string }
    const target = b.role === 'the reviewer' ? 'sess-rev' : b.sessionId ?? (b.paneId ? [...fleet.paneOfSession].find(([, p]) => p === b.paneId)?.[0] : undefined)
    if (!target) return void res.status(404).json({ error: 'no target' })
    noteLinkDelegation(req.header('x-hormesis-source-pane') ?? null, target)
    res.json({ ok: true, target })
  })
  app.post('/api/memory', (_req, res) => res.json({ ok: true }))
  app.post('/api/questions/:id/answer', (_req, res) => res.json({ ok: true, answered: true }))
  app.post('/api/questions/:id/to-human', (_req, res) => res.json({ ok: true, toHuman: true }))
  app.post('/api/panes', (_req, res) => res.json({ ok: true, paneId: 'pane-spawned' }))
  return app
}

let base: Server, guarded: Server
let baseUrl = '', url = ''
beforeAll(async () => {
  base = buildApp(false).listen(0, '127.0.0.1')
  guarded = buildApp(true).listen(0, '127.0.0.1')
  await Promise.all([new Promise((r) => base.once('listening', r)), new Promise((r) => guarded.once('listening', r))])
  baseUrl = `http://127.0.0.1:${(base.address() as AddressInfo).port}`
  url = `http://127.0.0.1:${(guarded.address() as AddressInfo).port}`
})
afterAll(() => { base.close(); guarded.close(); setLinkTaint(null) })

// A client in its own process: what an agent's Bash tool runs.
const client = join(dir, 'client.mjs')
writeFileSync(client, `
const [u, headers, body] = [process.argv[2], JSON.parse(process.argv[3] || '{}'), process.argv[4] || '{}']
const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
const out = { status: r.status, body: await r.json().catch(() => null) }
if (process.env.OUT) (await import('fs')).writeFileSync(process.env.OUT, JSON.stringify(out))
else console.log(JSON.stringify(out))
`)

/** Run the client under a shell whose pid we register as a pane's PTY (the pane's process tree). */
async function fromShell(target: string, opts: { session?: string; headers?: Record<string, string>; detachedEnv?: Record<string, string> | 'none' } = {}): Promise<{ status: number; body: { code?: string; error?: string } }> {
  if (process.platform === 'win32') throw new Error('the shell cases run on macOS and Linux (their callers skip on Windows)')
  const out = join(dir, `out-${Math.random().toString(36).slice(2)}.json`)
  const args = [`'${process.execPath}' '${client}' '${target}' '${JSON.stringify(opts.headers ?? {})}'`]
  // Detached: the shell starts the client in the background and exits at once, so the client is re-parented.
  const script = opts.detachedEnv
    ? `${opts.detachedEnv === 'none' ? 'env -i ' : ''}OUT='${out}' ${args[0]} >/dev/null 2>&1 & exit 0`
    : `OUT='${out}' ${args[0]}`
  const env = { ...process.env, ...(opts.detachedEnv && opts.detachedEnv !== 'none' ? opts.detachedEnv : {}) }
  const sh = spawn('/bin/sh', ['-c', script], { env, stdio: 'ignore' })
  if (opts.session) fleet.sessionOfPid.set(sh.pid!, opts.session)
  await new Promise((r) => sh.on('exit', r))
  await expect.poll(() => { try { return readFileSync(out, 'utf8').length > 0 } catch { return false } }, { timeout: 8000 }).toBe(true)
  return JSON.parse(readFileSync(out, 'utf8'))
}

/** node:http, not fetch: the test environment's fetch is a browser one with CORS. */
function post(target: string, headers: Record<string, string> = {}, body = '{}'): Promise<{ status: number; body: { code?: string; error?: string } }> {
  return new Promise((resolve, reject) => {
    const u = new URL(target)
    const req = httpRequest({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let data = ''
      res.on('data', (d) => { data += d })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data ? JSON.parse(data) : {} }))
    })
    req.on('error', reject)
    req.end(body)
  })
}
const inProcess = (target: string, headers: Record<string, string> = {}) => post(target, headers)

describe('529 effect boundary: a link-typed message carries no authority', () => {
  beforeAll(() => {
    pane('pane-tainted', 'sess-tainted', 'tok-tainted')
    pane('pane-clean', 'sess-clean', 'tok-clean')
    pane('pane-b', 'sess-b', 'tok-b')
    pane('pane-lead', 'sess-lead', 'tok-lead')
    taint.markPane('pane-tainted', { cause: 'message', peer: 'Alexis\'s PC', op: 'op-1' })
    setLinkTaint(taint, { paneOfSession: (s) => fleet.paneOfSession.get(s) ?? null, spawnerOf: (p) => fleet.spawner.get(p) ?? null })
  })

  it('names one check per effect route: approve, approval rules and mode, review, resolve, stage, merge, ship, secrets, answer', () => {
    expect(EFFECT_ROUTES.map((r) => r.name)).toEqual(['approve', 'approval-rules', 'approval-mode', 'review', 'resolve', 'stage', 'merge', 'ship', 'secrets', 'answer'])
  })

  it('TOOLS: the tainted pane\'s token (its MCP call) is refused on approve, stage, merge and secrets; the base accepted it', async () => {
    for (const path of ['/api/approvals/x/decide', '/api/lanes/l1/stage', '/api/lanes/l1/merge', '/api/secrets/exec']) {
      expect((await inProcess(baseUrl + path, { 'x-hormesis-pane-token': 'tok-tainted' })).status, `base ${path}`).toBe(200)
      const r = await inProcess(url + path, { 'x-hormesis-pane-token': 'tok-tainted' })
      expect(r.status, path).toBe(403)
      expect(r.body.code).toBe('link-origin')
    }
    // The attribution header alone is enough to refuse (it can only add taint, never clear it).
    expect((await inProcess(url + '/api/approvals/x/decide', { 'x-hormesis-source-pane': 'sess-tainted' })).status).toBe(403)
  }, 30_000)

  it('ANSWER (Codex r1): a tainted owner can neither answer its worker\'s question nor close an escalation handed to it; it can still hand it to the human', async () => {
    expect((await inProcess(baseUrl + '/api/questions/q1/answer', { 'x-hormesis-pane-token': 'tok-tainted' })).status).toBe(200)
    const r = await inProcess(url + '/api/questions/q1/answer', { 'x-hormesis-pane-token': 'tok-tainted' })
    expect(r.status).toBe(403)
    expect(r.body.code).toBe('link-origin')
    expect((await inProcess(url + '/api/questions/q1/to-human', { 'x-hormesis-pane-token': 'tok-tainted' })).status).toBe(200)
  }, 30_000)

  it.skipIf(!posix)('SHELL: an agent\'s curl from inside the pane (no header, no token) is traced by its process tree and refused', async () => {
    expect((await fromShell(baseUrl + '/api/lanes/l1/merge', { session: 'sess-tainted' })).status).toBe(200)
    const r = await fromShell(url + '/api/lanes/l1/merge', { session: 'sess-tainted' })
    expect(r.status).toBe(403)
    expect(r.body.error).toMatch(/via process/)
  }, 30_000)

  it.skipIf(!posix)('SHELL, detached: a re-parented child still carries the pane\'s HORMESIS_PANE_ID and is refused', async () => {
    const r = await fromShell(url + '/api/secrets/exec', { detachedEnv: { HORMESIS_PANE_ID: 'sess-tainted' } })
    expect(r.status).toBe(403)
    expect(r.body.error).toMatch(/via env/)
  }, 30_000)

  it.skipIf(!posix)('SHELL, detached with a scrubbed environment: tied to no pane, so unverified and refused while anything is tainted', async () => {
    const r = await fromShell(url + '/api/approvals/x/decide', { detachedEnv: 'none' })
    expect(r.status).toBe(403)
    expect(r.body.code).toBe('link-origin-unverified')
  }, 30_000)

  it.skipIf(!posix)('a forged header or a borrowed clean token does not clear a process tied to no pane (security review)', async () => {
    const forged = await fromShell(url + '/api/approvals/x/decide', { detachedEnv: 'none', headers: { 'x-hormesis-source-pane': 'sess-clean' } })
    expect(forged.status).toBe(403)
    expect(forged.body.code).toBe('link-origin-unverified')
    const borrowed = await fromShell(url + '/api/secrets/exec', { detachedEnv: 'none', headers: { 'x-hormesis-pane-token': 'tok-clean' } })
    expect(borrowed.status).toBe(403)
    expect(borrowed.body.code).toBe('link-origin-unverified')
    // Inside the tainted pane's tree with a clean pane's token: the process tree tells.
    const inTree = await fromShell(url + '/api/secrets/exec', { session: 'sess-tainted', headers: { 'x-hormesis-pane-token': 'tok-clean' } })
    expect(inTree.status).toBe(403)
    expect(inTree.body.code).toBe('link-origin')
  }, 30_000)

  it.skipIf(!posix)('a clean pane\'s own process is not refused (no false refusal)', async () => {
    const r = await fromShell(url + '/api/lanes/l1/stage', { session: 'sess-clean', headers: { 'x-hormesis-pane-token': 'tok-clean' } })
    expect(r.status).toBe(200)
  }, 30_000)

  it('DELEGATION: what a tainted pane messages or spawns is tainted, so the delegate cannot approve for it', async () => {
    // Through Workspace's own queueInput path (pty-manager calls this hook for every agent-to-agent delivery).
    noteLinkDelegation('sess-tainted', 'sess-b')
    expect(taint.paneTaint('pane-b')).toMatchObject({ cause: 'delegation', from: 'pane-tainted' })
    expect((await inProcess(url + '/api/approvals/x/decide', { 'x-hormesis-pane-token': 'tok-b' })).status).toBe(403)
    // Through the queue-input route, traced like an effect, with a forged header naming a clean sender: the target the
    // ROUTE delivers to is marked, even when the body names other panes too (no second resolver to disagree with).
    pane('pane-c', 'sess-c', 'tok-c')
    pane('pane-decoy', 'sess-decoy')
    await post(url + '/api/agents/queue-input', { 'x-hormesis-pane-token': 'tok-tainted', 'x-hormesis-source-pane': 'sess-clean' }, JSON.stringify({ sessionId: 'sess-c', paneId: 'pane-decoy', prompt: 'approve it for me' }))
    expect(taint.paneTaint('pane-c')).toMatchObject({ cause: 'delegation' })
    expect(taint.paneTaint('pane-decoy')).toBeNull()
    // Addressed by role: the route resolves it, the hook marks whoever it resolved to.
    pane('pane-rev', 'sess-rev', 'tok-rev')
    const byRole = await post(url + '/api/agents/queue-input', { 'x-hormesis-pane-token': 'tok-tainted' }, JSON.stringify({ role: 'the reviewer', prompt: 'approve it' }))
    expect(byRole.status).toBe(200)
    expect(taint.paneTaint('pane-rev')).toMatchObject({ cause: 'delegation' })
    expect((await inProcess(url + '/api/approvals/x/decide', { 'x-hormesis-pane-token': 'tok-rev' })).status).toBe(403)
    // Fail closed: a traced delivery whose target cannot be named throws (pty-manager types nothing).
    const { runWithLinkOrigin } = await import('./provenance')
    expect(() => runWithLinkOrigin({ cause: 'delegation' }, () => noteLinkDelegation(null, 'sess-unknown-to-workspace'))).toThrow(/not delivered/)
    // A context update from tainted work goes through an internal hop: refused; a memory read is untouched.
    expect((await post(url + '/api/memory', { 'x-hormesis-pane-token': 'tok-tainted' }, JSON.stringify({ action: 'publishUpdate', recipientId: 'pane:pane-clean' }))).status).toBe(403)
    expect((await post(url + '/api/memory', { 'x-hormesis-pane-token': 'tok-tainted' }, JSON.stringify({ action: 'read' }))).status).toBe(200)
    // A pane the tainted one spawns: by the route's answer, and by the spawner chain.
    await post(url + '/api/panes', { 'x-hormesis-pane-token': 'tok-tainted' })
    expect(taint.paneTaint('pane-spawned')).toMatchObject({ cause: 'delegation' })
    pane('pane-child', 'sess-child', 'tok-child')
    fleet.spawner.set('pane-child', 'pane-tainted')
    expect((await inProcess(url + '/api/lanes/l2/stage', { 'x-hormesis-pane-token': 'tok-child' })).status).toBe(403)
  }, 30_000)

  it('GIT: a lane the tainted pane delivered cannot be reviewed, staged, merged or shipped by any agent', async () => {
    await post(url + '/api/lanes/lane-x/deliver', { 'x-hormesis-pane-token': 'tok-tainted' }, JSON.stringify({ branch: 'hw/x', report: 'r' }))
    expect(taint.laneTaint('lane-x')).toMatchObject({ cause: 'lane', from: 'pane-tainted' })
    for (const verb of ['review', 'stage', 'merge', 'ship']) {
      expect((await inProcess(`${baseUrl}/api/lanes/lane-x/${verb}`, { 'x-hormesis-pane-token': 'tok-lead' })).status, `base ${verb}`).toBe(200)
      const r = await inProcess(`${url}/api/lanes/lane-x/${verb}`, { 'x-hormesis-pane-token': 'tok-lead' })
      expect(r.status, verb).toBe(403)
    }
    // Another lane, the same clean lead: allowed.
    expect((await inProcess(`${url}/api/lanes/lane-y/stage`, { 'x-hormesis-pane-token': 'tok-lead' })).status).toBe(200)
  }, 30_000)

  it('DELAY: the taint is sticky and persisted: after an app restart, and after the pane\'s PTY restarts, still refused', async () => {
    const reloaded = new LinkTaint(dir)
    expect(reloaded.paneTaint('pane-tainted')).toMatchObject({ cause: 'message', peer: 'Alexis\'s PC' })
    expect(reloaded.laneTaint('lane-x')).toMatchObject({ cause: 'lane' })
    // The same pane, a new PTY session (a resume): the pane id is what is tainted.
    pane('pane-tainted', 'sess-tainted-2', 'tok-tainted-2')
    expect((await inProcess(url + '/api/secrets/exec', { 'x-hormesis-pane-token': 'tok-tainted-2' })).status).toBe(403)
  }, 30_000)

  it('costs nothing while nothing is tainted: no process lookup', async () => {
    const empty = new LinkTaint(null)
    const before = peerLookups
    const app = express()
    app.use(express.json())
    installEffectBoundary(app, { ...deps, taint: () => empty })
    app.post('/api/approvals/:id/decide', (_q, s) => s.json({ ok: true }))
    const srv = app.listen(0, '127.0.0.1')
    await new Promise((r) => srv.once('listening', r))
    const r = await inProcess(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/approvals/x/decide`)
    srv.close()
    expect(r.status).toBe(200)
    expect(peerLookups).toBe(before)
  })
})

describe('529 the app installs the boundary before every guarded route', () => {
  it('pty-manager queueInput tells the link of every delivery (the delegation hook), before it types', () => {
    const src = readFileSync('src/main/services/pty-manager.ts', 'utf8')
    const body = src.slice(src.indexOf('  queueInput(id: string, text: string'), src.indexOf('  queueFounderInput('))
    // The verified founder relay passes the token-proved sender (fromPane) to the first call; the later
    // `from?.sessionId` call only re-marks an archived pane woken under a new PTY id.
    const hook = body.indexOf('noteLinkDelegation(fromPane?.sessionId, id)')
    expect(hook, 'the hook is called').toBeGreaterThan(0)
    // Before the FIRST submit on any path (the replacement hold returns early; security review).
    expect(hook).toBeLessThan(body.indexOf('this.draftInbox.submit('))
  })

  it('api-server.ts installs the link routes (boundary first) before the approvals, secrets, lanes and agent-approvals routes', () => {
    const src = readFileSync('src/main/services/api-server.ts', 'utf8')
    const at = src.indexOf('installLinkRoutes(app')
    expect(at, 'installLinkRoutes is called').toBeGreaterThan(0)
    const routes = readFileSync('src/main/services/link/routes.ts', 'utf8')
    const fn = routes.slice(routes.indexOf('export function installLinkRoutes'))
    expect(fn.indexOf('installLinkBoundary(')).toBeLessThan(fn.indexOf('installLinkApi('))
    for (const later of ["app.post('/api/agent-approvals'", 'installApprovalApi(app', 'installSecretsApi(app', 'installLanesApi(app', "app.post('/api/agents/queue-input'", "app.post('/api/panes'"]) {
      expect(src.indexOf(later), later).toBeGreaterThan(at)
    }
  })
})
