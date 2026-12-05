import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ORG_PROJECT, SecretStore, type RequestInput, type SecretCipher } from './store'
import { redactSecrets, resetRedactorForTest } from './redactor'

/**
 * 439 slice 1: shared (org) keys in the 306 store. Made-up values only; the fake cipher's ciphertext never contains
 * the plaintext, so "not in the file" is a real check.
 */
const FAKE = 'fake-sk-ORG-0000-NOT-REAL'
const FAKE2 = 'fake-sk-ORG-1111-NOT-REAL'
const cipher = (available = true): SecretCipher => ({
  available: () => available,
  encrypt: (p) => Buffer.from([...p].reverse().join(''), 'utf8').toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString('utf8')].reverse().join(''),
})
const input = (over: Partial<RequestInput> = {}): RequestInput => ({
  projectId: 'p1', projectName: 'Roboshop', name: 'ELEVENLABS_API_KEY', purpose: 'voiceovers', scope: 'project',
  destinations: ['exec'], requesterPaneId: 'pane-a', requesterSessionId: 'sess-a', requestedBy: 'Nora', ...over,
})
const nora = { paneId: 'pane-a', agent: 'Nora' }
const zoe = { paneId: 'pane-z', agent: 'Zoe' }

let dir: string
let now: number
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw439-store-')); now = Date.parse('2026-10-17T08:00:00Z') })
afterEach(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })
const disk = () => readFileSync(join(dir, 'store.json'), 'utf8')
const audit = () => readFileSync(join(dir, 'audit.jsonl'), 'utf8')

/** A project key in p1 (the founder typed it in 306's dialog), then shared by the founder. */
async function shared(s: SecretStore, share: Parameters<SecretStore['orgPromote']>[2] = { projects: ['p2'] }) {
  const { request } = await s.request(input({ destinations: ['exec', 'env-file'], envFile: '.env.local' }))
  expect(await s.submit(request.id, FAKE)).toMatchObject({ ok: true })
  expect(await s.orgPromote('p1', 'ELEVENLABS_API_KEY', share)).toEqual({ ok: true })
}

/** BirdBite (p2) asks, the founder allows. */
async function allowP2(s: SecretStore, destinations: RequestInput['destinations'] = ['exec']) {
  const a = await s.askOrg(input({ projectId: 'p2', projectName: 'BirdBite', requesterPaneId: 'pane-z', requesterSessionId: 'sess-z', requestedBy: 'Zoe', destinations }))
  if (!a?.ok) throw new Error(`no ask: ${JSON.stringify(a)}`)
  expect(await s.orgAllow(a.request.id)).toMatchObject({ ok: true })
  return a.request
}

describe('439 shared keys: store', () => {
  it('promote moves the ciphertext as it is: no value is entered, the source project keeps its use through an allowed grant', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input({ destinations: ['exec', 'env-file'], envFile: '.env.local' }))
    await s.submit(request.id, FAKE)
    const before = JSON.parse(disk()).secrets[0].enc as string
    expect(await s.orgPromote('p1', 'ELEVENLABS_API_KEY', { projects: ['p2'] })).toEqual({ ok: true })
    const file = JSON.parse(disk())
    expect(file.secrets).toEqual([])
    expect(file.orgSecrets).toEqual([expect.objectContaining({ name: 'ELEVENLABS_API_KEY', enc: before, share: { projects: ['p1', 'p2'] }, destinations: ['exec', 'env-file'], promotedFrom: { projectId: 'p1' } })])
    expect(file.orgGrants).toEqual([expect.objectContaining({ projectId: 'p1', state: 'allowed', destinations: ['exec', 'env-file'], envFile: '.env.local' })])
    const use = await s.checkUse('p1', ['ELEVENLABS_API_KEY'], 'env-file', nora)
    expect(use).toMatchObject({ ok: true, values: { ELEVENLABS_API_KEY: FAKE }, records: [{ envFile: '.env.local', projectId: 'p1' }] })
    expect(disk()).not.toContain(FAKE)
    expect(audit()).not.toContain(FAKE)
    expect(audit()).toMatch(/"event":"promote".*"org":true/)
  })

  it('a project in the share asks once: no grant → the use names the key to ask about; the allow card is one request, deduped', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    const first = await s.checkUse('p2', ['ELEVENLABS_API_KEY'], 'exec', zoe)
    expect(first).toMatchObject({ ok: false, status: 409, ask: 'ELEVENLABS_API_KEY' })
    const a = await s.askOrg(input({ projectId: 'p2', projectName: 'BirdBite', requestedBy: 'Zoe' }))
    expect(a).toMatchObject({ ok: true, existing: false, request: { kind: 'allow', status: 'pending', projectId: 'p2' } })
    expect(await s.askOrg(input({ projectId: 'p2', projectName: 'BirdBite', requestedBy: 'Zoe' }))).toMatchObject({ ok: true, existing: true })
    // While the ask is open a use is refused without naming a second ask.
    expect(await s.checkUse('p2', ['ELEVENLABS_API_KEY'], 'exec', zoe)).not.toHaveProperty('ask')
    // An allow ask is never answered with a value.
    expect(await s.submit((a as { request: { id: string } }).request.id, FAKE2)).toMatchObject({ ok: false, error: expect.stringMatching(/allow or decline/) })
  })

  it('Allow grants that project only, for the destinations asked; the value then flows; use is recorded on the grant', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    await allowP2(s)
    expect(await s.checkUse('p2', ['ELEVENLABS_API_KEY'], 'exec', zoe)).toMatchObject({ ok: true, values: { ELEVENLABS_API_KEY: FAKE } })
    expect(await s.checkUse('p2', ['ELEVENLABS_API_KEY'], 'env-file', zoe)).toMatchObject({ ok: false, status: 403 })
    await s.noteUse('p2', ['ELEVENLABS_API_KEY'], zoe, 'exec exit=0: say hi')
    const snap = await s.orgSnapshot()
    expect(snap.keys[0].grants).toEqual(expect.arrayContaining([expect.objectContaining({ projectId: 'p2', state: 'allowed', lastUsedAt: '2026-10-17T08:00:00.000Z' })]))
    expect(audit()).toMatch(/"event":"use","projectId":"p2","name":"ELEVENLABS_API_KEY".*"org":true/)
    // p3 is not in the share: refused, and nothing to ask.
    expect(await s.checkUse('p3', ['ELEVENLABS_API_KEY'], 'exec', zoe)).toMatchObject({ ok: false, status: 403, error: expect.stringMatching(/not shared/) })
    expect(await s.askOrg(input({ projectId: 'p3' }))).toMatchObject({ ok: false, status: 403 })
  })

  it('an ask for a destination the key may not go to is refused; a wider ask keeps what was allowed', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    expect(await s.askOrg(input({ projectId: 'p2', destinations: ['exec', 'railway'] }))).toMatchObject({ ok: false, status: 403, error: expect.stringMatching(/may not go to railway/) })
    await allowP2(s)
    expect(await s.askOrg(input({ projectId: 'p2' }))).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/already allowed/) })
    const wider = await s.askOrg(input({ projectId: 'p2', destinations: ['exec', 'env-file'] }))
    expect(wider).toMatchObject({ ok: true, request: { destinations: ['exec', 'env-file'] } })
  })

  it('the project key of the same name always wins over the shared key', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s, 'all')
    const { request } = await s.request(input({ projectId: 'p2' }))
    await s.submit(request.id, FAKE2)
    expect(await s.askOrg(input({ projectId: 'p2' }))).toBeNull()
    expect(await s.checkUse('p2', ['ELEVENLABS_API_KEY'], 'exec', zoe)).toMatchObject({ ok: true, values: { ELEVENLABS_API_KEY: FAKE2 } })
    expect((await s.list('p2')).secrets.map((x) => [x.name, x.org ?? null])).toEqual([['ELEVENLABS_API_KEY', null]])
  })

  it('Decline stays declined for that project: a use is refused with no new ask; an explicit ask raises a new card', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    const a = await s.askOrg(input({ projectId: 'p2' }))
    expect(await s.decline((a as { request: { id: string } }).request.id)).toMatchObject({ status: 'declined' })
    expect(await s.checkUse('p2', ['ELEVENLABS_API_KEY'], 'exec', zoe)).toMatchObject({ ok: false, status: 403, error: expect.stringMatching(/declined/) })
    expect((await s.list('p2')).secrets[0]).toMatchObject({ org: true, grant: 'denied' })
    expect(await s.askOrg(input({ projectId: 'p2' }))).toMatchObject({ ok: true, existing: false })
  })

  it('an unanswered ask expires after 24 h; the next use asks again (PM answer a)', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    await s.askOrg(input({ projectId: 'p2' }))
    now += 24 * 60 * 60 * 1000 + 1
    expect((await s.sweepExpired()).map((r) => r.kind)).toEqual(['allow'])
    expect(await s.checkUse('p2', ['ELEVENLABS_API_KEY'], 'exec', zoe)).toMatchObject({ ok: false, status: 409, ask: 'ELEVENLABS_API_KEY' })
  })

  it('stop sharing with a project turns its grant to denied and closes its open ask; the value stays', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s, { projects: ['p2', 'p3'] })
    await allowP2(s)
    const open = await s.askOrg(input({ projectId: 'p3' }))
    const r = await s.orgSetShare('ELEVENLABS_API_KEY', { projects: ['p1'] })
    expect(r).toEqual({ ok: true, closedRequests: [(open as { request: { id: string } }).request.id] })
    expect(await s.checkUse('p2', ['ELEVENLABS_API_KEY'], 'exec', zoe)).toMatchObject({ ok: false, status: 403 })
    expect(await s.checkUse('p1', ['ELEVENLABS_API_KEY'], 'exec', nora)).toMatchObject({ ok: true })
    expect((await s.orgSnapshot()).keys[0].grants.find((g) => g.projectId === 'p2')).toMatchObject({ state: 'denied' })
  })

  it('rotate once: one new ciphertext, every allowed project gets the new value; grants unchanged', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    await allowP2(s)
    const rot = await s.orgRotate('ELEVENLABS_API_KEY', 'Hormesis Labs')
    if (!rot.ok) throw new Error(rot.error)
    expect(rot.request).toMatchObject({ kind: 'rotate', org: true, projectId: ORG_PROJECT })
    expect(await s.submit(rot.request.id, FAKE2)).toMatchObject({ ok: true, rotated: true })
    for (const [p, who] of [['p1', nora], ['p2', zoe]] as const) expect(await s.checkUse(p, ['ELEVENLABS_API_KEY'], 'exec', who)).toMatchObject({ ok: true, values: { ELEVENLABS_API_KEY: FAKE2 } })
    expect(audit().match(/"event":"rotate"/g)).toHaveLength(1)
    expect(disk()).not.toContain(FAKE2)
  })

  it('revoke removes the key from every project and closes its open asks', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s, { projects: ['p2', 'p3'] })
    await allowP2(s)
    const open = await s.askOrg(input({ projectId: 'p3' }))
    const r = await s.revoke(ORG_PROJECT, 'ELEVENLABS_API_KEY', { paneId: null, agent: 'human' })
    expect(r).toEqual({ revoked: true, queued: false, closedRequests: [(open as { request: { id: string } }).request.id] })
    for (const p of ['p1', 'p2', 'p3']) expect(await s.checkUse(p, ['ELEVENLABS_API_KEY'], 'exec', zoe)).toMatchObject({ ok: false, status: 404 })
    expect(Object.keys(JSON.parse(disk()))).not.toContain('orgSecrets')
  })

  it('an agent sees only the shared keys shared with its own project: by name, no last 4, no other project', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    await allowP2(s)
    await s.noteUse('p2', ['ELEVENLABS_API_KEY'], zoe, 'exec')
    const p2 = await s.list('p2')
    expect(p2.secrets).toEqual([expect.objectContaining({ name: 'ELEVENLABS_API_KEY', org: true, grant: 'allowed', last4: '••••', consumers: ['Zoe'] })])
    expect(JSON.stringify(p2)).not.toMatch(/p1|Nora|NOT-REAL|REAL/)
    expect((await s.list('p3')).secrets).toEqual([])
  })

  it('the redactor learns shared values at load; an undecryptable shared key locks the store like a project key', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    resetRedactorForTest()
    const fresh = new SecretStore(dir, cipher(), () => now)
    await fresh.ready()
    expect(redactSecrets(`say ${FAKE}`)).toBe('say [secret:ELEVENLABS_API_KEY]')
    const file = JSON.parse(disk())
    file.orgSecrets[0].enc = 'zz-not-hex'
    writeFileSync(join(dir, 'store.json'), JSON.stringify(file))
    const broken = new SecretStore(dir, { ...cipher(), decrypt: (e) => { if (e === 'zz-not-hex') throw new Error('bad'); return cipher().decrypt(e) } }, () => now)
    expect(await broken.unlockProblem()).toMatch(/ELEVENLABS_API_KEY/)
    expect(await broken.checkUse('p1', ['ELEVENLABS_API_KEY'], 'exec', nora)).toMatchObject({ ok: false, status: 503, locked: true })
    expect(await broken.orgPromote('p1', 'X', 'all')).toMatchObject({ ok: false })
    // The revoke of the shared key clears the lock (queued, applied once nothing undecryptable is left).
    expect(await broken.revoke(ORG_PROJECT, 'ELEVENLABS_API_KEY', { paneId: null, agent: 'human' })).toMatchObject({ revoked: true })
    expect(await broken.unlockProblem()).toBeNull()
  })

  it('promote refuses a key only one agent may use, and a name that is already shared', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input({ name: 'MINE_ONLY', scope: 'requester' }))
    await s.submit(request.id, FAKE)
    expect(await s.orgPromote('p1', 'MINE_ONLY', 'all')).toMatchObject({ ok: false, error: expect.stringMatching(/only by the agent/) })
    await shared(s)
    const second = await s.request(input({ projectId: 'p2' }))
    await s.submit(second.request.id, FAKE2)
    expect(await s.orgPromote('p2', 'ELEVENLABS_API_KEY', 'all')).toMatchObject({ ok: false, error: expect.stringMatching(/already exists/) })
    expect((await s.orgSnapshot()).projectKeys).toEqual(expect.arrayContaining([expect.objectContaining({ projectId: 'p2', name: 'ELEVENLABS_API_KEY', blocked: expect.stringMatching(/already exists/) })]))
  })

  it('usage lists the shared key\'s lines (who, project, what ran), newest first, and never a value', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    await shared(s)
    await allowP2(s)
    now += 1000
    await s.noteUse('p2', ['ELEVENLABS_API_KEY'], zoe, 'exec exit=0: tts --voice calm')
    const lines = await s.orgUsage('ELEVENLABS_API_KEY')
    expect(lines[0]).toMatchObject({ event: 'use', projectId: 'p2', agent: 'Zoe', detail: 'exec exit=0: tts --voice calm' })
    expect(lines.map((l) => l.event)).toEqual(expect.arrayContaining(['allow', 'request', 'promote']))
    expect(JSON.stringify(lines)).not.toContain(FAKE)
  })

  it('a 306 store file with no shared key is written back without org fields', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input())
    await s.submit(request.id, FAKE)
    expect(Object.keys(JSON.parse(disk())).sort()).toEqual(['requests', 'secrets', 'usedPanes', 'version'])
  })
})
