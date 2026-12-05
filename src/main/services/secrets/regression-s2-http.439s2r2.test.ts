// 439 s2 r2: adopted unchanged from Hani F.'s final review of s2 (s2/reviewer-evidence/hana-s2-http.test.ts; PM ruling: adopt both probe files).
import express, { type Request } from 'express'
import type { AddressInfo } from 'node:net'
import { request as httpRequest, type Server } from 'node:http'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installSecretsApi, type SecretsApiHost } from './routes'
import { redactResponses } from './redact-response'
import { ORG_PROJECT, SecretStore, type OrgShareRecord, type SecretCipher, type SecretRequest } from './store'
import { addSecretForRedaction, resetRedactorForTest } from './redactor'

/**
 * 439 s2 (the founder's go, 18 Oct): a LEAD shares its project's key with other projects over workspace.secrets.share.
 * It takes effect at once (no card), the human is told and can Undo, the target's first use needs no Allow, every use
 * is still logged per project. Workers, founder-only keys, other projects' keys and spoofed callers are refused.
 * Every value, name and agent here is made up.
 */
import { runWithSecrets } from './exec'
let runHook: typeof runWithSecrets | undefined
const FAKE = 'fake-sk-SHARE-0000-NOT-REAL'
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (p) => Buffer.from([...p].reverse().join('')).toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString()].reverse().join(''),
}
const PROJECTS: Record<string, string> = { p1: 'Roboshop', p2: 'BirdBite', p3: 'Atlas' }
/** Workspace's own lead record in this test: Uma leads Roboshop, Lena leads BirdBite; Wes is the agent's worker. */
const LEADS = new Set(['pane-uma', 'pane-lena'])

let dir: string
let project: string
let server: Server
let base: string
let store: SecretStore
let cards: Array<{ request: SecretRequest; again: boolean }>
let notices: Array<{ record: OrgShareRecord; names: Record<string, string> }>

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hw439s2-routes-'))
  project = realpathSync(mkdtempSync(join(tmpdir(), 'hw439s2-proj-')))
  store = new SecretStore(join(dir, 'secrets'), cipher)
  runHook = undefined
  cards = []
  notices = []
  const host: SecretsApiHost = {
    store,
    run: input => (runHook ?? runWithSecrets)(input),
    // The routes' caller is what the pane token names (caller.ts); here a test header stands in for that lookup.
    caller: (req: Request) => ({ paneId: req.header('x-pane') ?? null, sessionId: req.header('x-pane') ? `s-${req.header('x-pane')}` : null, agent: req.header('x-agent') ?? 'api', projectId: req.header('x-project') ?? null }),
    project: (req: Request, explicit?: string | null) => {
      const id = explicit ?? req.header('x-project') ?? null
      return id && PROJECTS[id] ? { ok: true, projectId: id, projectName: PROJECTS[id], projectPath: project } : { ok: false, error: 'no project' }
    },
    raiseCard: (request, opts) => { cards.push({ request, again: opts.again }); return { surfaced: true } },
    childEnv: () => ({ PATH: '/usr/bin:/bin' }),
    log: () => undefined,
    isLead: (paneId) => LEADS.has(paneId),
    leadNameOf: (paneId) => (paneId === 'pane-wes' ? 'Uma D.' : null),
    findProject: (idOrName) => {
      const id = PROJECTS[idOrName] ? idOrName : Object.keys(PROJECTS).find((k) => PROJECTS[k].toLowerCase() === idOrName.toLowerCase())
      return id ? { projectId: id, projectName: PROJECTS[id] } : null
    },
    sharedNotice: (record, names) => { notices.push({ record, names }) },
  }
  const app = express()
  app.use(express.json())
  app.use(redactResponses)
  installSecretsApi(app, (_q, _s, next) => next(), host)
  server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  resetRedactorForTest()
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
const as = (pane: string, agent: string, projectId: string): Record<string, string> => ({ 'x-pane': pane, 'x-agent': agent, 'x-project': projectId })
const uma = as('pane-uma', 'Uma D.', 'p1') // Roboshop's lead
const wes = as('pane-wes', 'Wes', 'p1') // the agent's worker in Roboshop
const lena = as('pane-lena', 'Lena', 'p2') // BirdBite's lead
const zoe = as('pane-zoe', 'Zoe', 'p2') // a worker in BirdBite
const call = async (path: string, body: unknown, headers: Record<string, string>) => {
  const res = await raw(`${base}${path}`, body === undefined ? 'GET' : 'POST', { 'content-type': 'application/json', ...headers }, body === undefined ? undefined : JSON.stringify(body))
  return { status: res.status, json: JSON.parse(res.text) as Record<string, unknown>, text: res.text }
}
const share = (toProjects: string[], headers: Record<string, string> = uma, name = 'ELEVENLABS_API_KEY') => call('/api/secrets/share', { name, toProjects }, headers)
const audit = () => readFileSync(join(dir, 'secrets', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string; projectId: string; name: string; agent: string | null; detail?: string; org?: true })

/** The founder typed a Roboshop key in the masked dialog (host.ts does this over IPC). */
async function roboshopKey(destinations: Array<'exec' | 'env-file'> = ['exec']) {
  const { request } = await store.request({ projectId: 'p1', projectName: 'Roboshop', name: 'ELEVENLABS_API_KEY', purpose: 'voiceovers', scope: 'project', destinations, requesterPaneId: 'pane-uma', requesterSessionId: 's-pane-uma', requestedBy: 'Uma D.' })
  const set = await store.submit(request.id, FAKE)
  if (!set.ok) throw new Error(set.error)
  addSecretForRedaction('ELEVENLABS_API_KEY', FAKE)
}
const runs = (headers: Record<string, string>) => call('/api/secrets/exec', { name: 'ELEVENLABS_API_KEY', command: 'test -n "$ELEVENLABS_API_KEY" && echo has-it' }, headers)

describe('439 s2: a lead shares a key', () => {
  it('Roboshop\'s lead shares its key with BirdBite by name: at once, no card, the human told; nothing returns a value', async () => {
    await roboshopKey()
    const r = await share(['BirdBite'])
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ ok: true, name: 'ELEVENLABS_API_KEY', sharedWith: ['BirdBite'] })
    expect(r.text).not.toContain(FAKE)
    expect(cards).toEqual([])
    expect(notices).toHaveLength(1)
    expect(notices[0].record).toMatchObject({ name: 'ELEVENLABS_API_KEY', projectId: 'p1', toProjects: ['p2'], agent: 'Uma D.', paneId: 'pane-uma' })
    expect(notices[0].names).toMatchObject({ p1: 'Roboshop', p2: 'BirdBite' })
    const snap = await store.orgSnapshot()
    expect(snap.keys).toHaveLength(1)
    expect(snap.keys[0]).toMatchObject({ name: 'ELEVENLABS_API_KEY', share: { projects: ['p1', 'p2'] }, promotedFrom: { projectId: 'p1' } })
    expect(snap.keys[0].grants.find((g) => g.projectId === 'p2')).toMatchObject({ state: 'allowed', sharedBy: 'Uma D.' })
    expect(snap.projectKeys).toEqual([])
    expect(snap.shares).toEqual([expect.objectContaining({ name: 'ELEVENLABS_API_KEY', projectId: 'p1', toProjects: ['p2'], by: 'Uma D.' })])
    expect(audit().filter((e) => e.event === 'share')).toEqual([expect.objectContaining({ projectId: 'p1', agent: 'Uma D.', org: true, detail: expect.stringContaining('p2') })])
    expect(readFileSync(join(dir, 'secrets', 'audit.jsonl'), 'utf8')).not.toContain(FAKE)
  })

  it('the target project\'s first use works without an Allow card, and each project\'s use is logged as its own', async () => {
    await roboshopKey()
    expect((await share(['BirdBite'])).status).toBe(200)
    const used = await runs(zoe)
    expect(used.status).toBe(200)
    expect(used.text).toContain('has-it')
    expect(used.text).not.toContain(FAKE)
    expect(cards).toEqual([])
    expect((await runs(uma)).status).toBe(200) // the owner keeps using it
    const uses = audit().filter((e) => e.event === 'use')
    expect(uses.map((e) => [e.projectId, e.agent])).toEqual([['p2', 'Zoe'], ['p1', 'Uma D.']])
    expect(uses[0].org).toBe(true)
    expect((await store.orgSnapshot()).keys[0].grants.find((g) => g.projectId === 'p2')?.lastUsedAt).toBeTruthy()
  })

  it('a project already on the share is not added again; the human\'s open card there stays theirs', async () => {
    await roboshopKey()
    expect(await store.orgPromote('p1', 'ELEVENLABS_API_KEY', { projects: ['p2'] })).toEqual({ ok: true }) // the human shared it
    const ask = await call('/api/secrets/requests', { name: 'ELEVENLABS_API_KEY', purpose: 'tts' }, zoe)
    expect(ask.json).toMatchObject({ kind: 'allow', status: 'pending' })
    const r = await share(['BirdBite'])
    expect(r.status).toBe(409)
    expect(r.json.error).toMatch(/already shared with BirdBite/)
    expect((await store.getRequest(ask.json.requestId as string))?.status).toBe('pending')
    // Atlas is new: added at once, and Roboshop's lead may share the key on because Roboshop owns it.
    expect((await share(['BirdBite', 'Atlas'])).json).toMatchObject({ ok: true, sharedWith: ['Atlas'] })
  })
})

describe('439 s2: who may share', () => {
  it('a worker is refused and told to ask its lead; nothing changes, the refusal is audited', async () => {
    await roboshopKey()
    const r = await share(['BirdBite'], wes)
    expect(r.status).toBe(403)
    expect(r.json.error).toMatch(/only a lead can share.*ask your lead \(Uma D\.\)/)
    expect((await store.orgSnapshot()).keys).toEqual([])
    expect(notices).toEqual([])
    expect(audit().at(-1)).toMatchObject({ event: 'denied', projectId: 'p1', agent: 'Wes', detail: expect.stringContaining('not a lead') })
  })

  it('a key the human marked founder only cannot be shared by an agent, as a project key or as a shared key', async () => {
    await roboshopKey()
    expect(await store.setFounderOnly('p1', 'ELEVENLABS_API_KEY', true)).toEqual({ ok: true })
    const r = await share(['BirdBite'])
    expect(r.status).toBe(403)
    expect(r.json.error).toMatch(/kept by the human: only the human can share it/)
    expect((await store.orgSnapshot()).projectKeys[0]).toMatchObject({ founderOnly: true })
    expect(await store.setFounderOnly('p1', 'ELEVENLABS_API_KEY', false)).toEqual({ ok: true })
    expect(await store.orgPromote('p1', 'ELEVENLABS_API_KEY', { projects: ['p1'] })).toEqual({ ok: true })
    expect(await store.setFounderOnly(ORG_PROJECT, 'ELEVENLABS_API_KEY', true)).toEqual({ ok: true })
    expect((await share(['BirdBite'])).json.error).toMatch(/kept by the human: only the human can share it/)
    expect((await store.orgSnapshot()).keys[0]).toMatchObject({ founderOnly: true, share: { projects: ['p1'] } })
  })

  it('a lead of another project cannot share a key it does not own, and a project the human declined stays declined', async () => {
    await roboshopKey()
    expect(await store.orgPromote('p1', 'ELEVENLABS_API_KEY', { projects: ['p2'] })).toEqual({ ok: true })
    const r = await share(['Atlas'], lena)
    expect(r.status).toBe(403)
    expect(r.json.error).toMatch(/another project owns/)
    // The human allowed BirdBite, then stopped sharing with it: its grant is denied, and a lead cannot reverse that.
    const ask = await call('/api/secrets/requests', { name: 'ELEVENLABS_API_KEY', purpose: 'tts' }, zoe)
    expect((await store.orgAllow(ask.json.requestId as string)).ok).toBe(true)
    await store.orgSetShare('ELEVENLABS_API_KEY', { projects: ['p1'] })
    const back = await share(['BirdBite'])
    expect(back.status).toBe(403)
    expect(back.json.error).toMatch(/declined or stopped sharing ELEVENLABS_API_KEY for BirdBite/)
  })

  it('caller spoofing is refused: no pane, another project named in the body, an unknown project', async () => {
    await roboshopKey()
    const nobody = await call('/api/secrets/share', { name: 'ELEVENLABS_API_KEY', toProjects: ['BirdBite'] }, { 'x-agent': 'Uma D.', 'x-project': 'p1' })
    expect(nobody.status).toBe(403)
    expect(nobody.json.error).toMatch(/agent pane only/)
    // BirdBite's lead names Roboshop as its project to share Roboshop's key: the project is the caller's, never the body's.
    const spoof = await call('/api/secrets/share', { name: 'ELEVENLABS_API_KEY', toProjects: ['Atlas'], projectId: 'p1' }, lena)
    expect(spoof.status).toBe(403)
    expect(spoof.json.error).toMatch(/only use your own project/)
    // …and from its own project it has no such key.
    expect((await share(['Atlas'], lena)).status).toBe(404)
    expect((await share(['Nowhere'])).json.error).toMatch(/no project named Nowhere/)
    expect((await share([])).status).toBe(400)
    expect((await share(['Roboshop'])).json.error).toMatch(/at least one other project/)
    expect((await store.orgSnapshot()).keys).toEqual([])
  })

  it('a key only its requesting agent may use cannot be shared', async () => {
    const { request } = await store.request({ projectId: 'p1', projectName: 'Roboshop', name: 'MINE_ONLY', purpose: 'x', scope: 'requester', destinations: ['exec'], requesterPaneId: 'pane-uma', requesterSessionId: 's-pane-uma', requestedBy: 'Uma D.' })
    expect((await store.submit(request.id, 'fake-requester-only-0000')).ok).toBe(true)
    const r = await share(['BirdBite'], uma, 'MINE_ONLY')
    expect(r.status).toBe(409)
    expect(r.json.error).toMatch(/only by the agent that asked/)
  })
})

describe('439 s2: Undo', () => {
  it('Undo of a share that made the key shared restores the project key exactly; BirdBite can no longer use it', async () => {
    await roboshopKey(['exec', 'env-file'])
    const before = (await store.orgSnapshot()).projectKeys
    expect((await share(['BirdBite'])).status).toBe(200)
    expect((await runs(uma)).status).toBe(200)
    const undo = await store.orgUndoShare(notices[0].record.id)
    expect(undo).toMatchObject({ ok: true, removed: ['p2'] })
    const snap = await store.orgSnapshot()
    expect(snap.keys).toEqual([])
    expect(snap.projectKeys).toEqual([{ ...before[0], lastUsedAt: expect.any(String) }])
    expect(snap.shares[0]).toMatchObject({ id: notices[0].record.id, undoneAt: expect.any(String) })
    expect((await runs(zoe)).status).toBe(404)
    const own = await runs(uma)
    expect(own.status).toBe(200)
    expect(own.text).toContain('has-it')
    expect(audit().filter((e) => e.event === 'unshare')).toEqual([expect.objectContaining({ projectId: 'p1', agent: 'human', detail: expect.stringContaining("undid Uma D.'s share") })])
    expect(await store.orgUndoShare(notices[0].record.id)).toMatchObject({ ok: false, error: expect.stringMatching(/already undone/) })
  })

  it('Undo of a later share removes only the projects it added; a grant the human decided since is kept', async () => {
    await roboshopKey()
    expect((await share(['BirdBite'])).status).toBe(200)
    expect((await share(['Atlas'])).status).toBe(200)
    expect(await store.orgUndoShare(notices[1].record.id)).toMatchObject({ ok: true, removed: ['p3'] })
    const key = (await store.orgSnapshot()).keys[0]
    expect(key.share).toEqual({ projects: ['p1', 'p2'] })
    expect(key.grants.map((g) => g.projectId).sort()).toEqual(['p1', 'p2'])
    expect((await runs(zoe)).status).toBe(200)
    expect((await runs(as('pane-ana', 'Ana', 'p3'))).status).toBe(403)
    // The human then stops sharing with BirdBite (its grant turns denied, not the share's any more): undoing the first
    // share removes nothing, and since the key now reaches only Roboshop it is Roboshop's project key again.
    await store.orgSetShare('ELEVENLABS_API_KEY', { projects: ['p1'] })
    expect(await store.orgUndoShare(notices[0].record.id)).toMatchObject({ ok: true, removed: [] })
    const after = await store.orgSnapshot()
    expect(after.keys).toEqual([])
    expect(after.projectKeys.map((k) => [k.projectId, k.name])).toEqual([['p1', 'ELEVENLABS_API_KEY']])
    expect((await runs(zoe)).status).toBe(404)
  })

  it('Undo is blocked once the human shared the key with all projects, and says why', async () => {
    await roboshopKey()
    expect((await share(['BirdBite'])).status).toBe(200)
    await store.orgSetShare('ELEVENLABS_API_KEY', 'all')
    expect((await store.orgSnapshot()).shares[0].undoBlocked).toMatch(/all projects/)
    expect(await store.orgUndoShare(notices[0].record.id)).toMatchObject({ ok: false, error: expect.stringMatching(/all projects/) })
  })

  it('a rotation after the share is kept when Undo turns it back into a project key (the current ciphertext moves back)', async () => {
    await roboshopKey()
    expect((await share(['BirdBite'])).status).toBe(200)
    const rot = await store.orgRotate('ELEVENLABS_API_KEY', 'Hormesis Labs')
    expect(rot.ok).toBe(true)
    const NEW = 'fake-sk-SHARE-1111-NOT-REAL'
    expect((rot.ok && await store.submit(rot.request.id, NEW))).toMatchObject({ ok: true })
    addSecretForRedaction('ELEVENLABS_API_KEY', NEW)
    expect((await store.orgUndoShare(notices[0].record.id)).ok).toBe(true)
    const use = await store.checkUse('p1', ['ELEVENLABS_API_KEY'], 'exec', { paneId: 'pane-uma', agent: 'Uma D.' })
    expect(use.ok && use.values.ELEVENLABS_API_KEY === NEW).toBe(true)
  })
})

it('Hana: HTTP in-flight use still audited when Undo finishes before exec completion', async () => {
 await roboshopKey(); await share(['BirdBite']); const id=notices[0].record.id
 let entered!:()=>void, finish!:()=>void
 const started=new Promise<void>(r=>{entered=r}), release=new Promise<void>(r=>{finish=r})
 runHook=async input=>{expect(input.secrets.ELEVENLABS_API_KEY).toBe(FAKE);entered();await release;return {exitCode:0,signal:null,timedOut:false,stdout:'used synthetic secret',stderr:'',truncated:false,redacted:0,durationMs:1}}
 const pending=runs(zoe); await started
 expect((await store.orgUndoShare(id)).ok).toBe(true); finish()
 expect((await pending).status).toBe(200)
 expect((await runs(zoe)).status).not.toBe(200)
 expect(audit().filter(e=>e.event==='use' && e.projectId==='p2'), 'HTTP-completed use must remain audited after Undo').toHaveLength(1)
})
it('Hana: actual child output redacts shared values and notifications remain value-free',async()=>{
 await roboshopKey();await share(['BirdBite'])
 const r=await call('/api/secrets/exec',{name:'ELEVENLABS_API_KEY',command:"/usr/bin/awk 'BEGIN {print ENVIRON[\"ELEVENLABS_API_KEY\"]}'"},zoe)
 expect(r.status).toBe(200);expect(r.text).not.toContain(FAKE);expect(r.json.redacted).toBeGreaterThan(0)
 expect(JSON.stringify(notices)).not.toContain(FAKE);expect(JSON.stringify((await store.orgSnapshot()).shares)).not.toContain(FAKE)
 expect(readFileSync(join(dir,'secrets','audit.jsonl'),'utf8')).not.toContain(FAKE)
})
