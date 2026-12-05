import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SecretStore, type RequestInput, type SecretCipher } from './store'

const FAKE = 'fake-sk-TEST-0000-NOT-REAL'
const FAKE2 = 'fake-sk-TEST-1111-NOT-REAL'

/** A reversible fake cipher whose ciphertext never contains the plaintext. */
const cipher = (available = true): SecretCipher => ({
  available: () => available,
  encrypt: (p) => Buffer.from([...p].reverse().join(''), 'utf8').toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString('utf8')].reverse().join(''),
})

const input = (over: Partial<RequestInput> = {}): RequestInput => ({
  projectId: 'p1', projectName: 'Acme', name: 'API_KEY', purpose: 'call the test API', scope: 'project',
  destinations: ['exec'], requesterPaneId: 'pane-a', requesterSessionId: 'sess-a', requestedBy: 'Nora', ...over,
})

let dir: string
let now: number
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw306-store-')); now = Date.parse('2026-10-07T08:00:00Z') })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const files = () => ({
  store: readFileSync(join(dir, 'store.json'), 'utf8'),
  audit: readFileSync(join(dir, 'audit.jsonl'), 'utf8'),
})

describe('306 secret store', () => {
  it('request → submit stores ciphertext only, audits without the value, and lists last 4', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const { request, existing } = await s.request(input())
    expect(existing).toBe(false)
    const again = await s.request(input({ purpose: 'other' }))
    expect(again).toMatchObject({ existing: true, request: { id: request.id } })
    const r = await s.submit(request.id, FAKE)
    expect(r).toMatchObject({ ok: true, rotated: false })
    const { store, audit } = files()
    expect(store).not.toContain(FAKE)
    expect(audit).not.toContain(FAKE)
    expect(audit.trim().split('\n').map((l) => JSON.parse(l).event)).toEqual(['request', 'set'])
    expect(statSync(join(dir, 'store.json')).mode & 0o777).toBe(0o600)
    const list = await s.list('p1')
    expect(list.secrets).toEqual([expect.objectContaining({ name: 'API_KEY', last4: 'REAL', lastUsedAt: null, consumers: [] })])
    expect(JSON.stringify(list)).not.toContain(FAKE)
    expect(list.requests[0]).toMatchObject({ status: 'set' })
  })

  it('refuses short values and an unavailable keychain without writing anything', async () => {
    const s = new SecretStore(dir, cipher(false), () => now)
    const { request } = await s.request(input())
    expect(await s.submit(request.id, 'short')).toMatchObject({ ok: false })
    expect(await s.submit(request.id, FAKE)).toMatchObject({ ok: false, error: expect.stringMatching(/keychain/) })
    expect(files().store).not.toContain('"enc"')
  })

  it('checkUse enforces project, requester scope and destination, and audits each denial', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input({ scope: 'requester', destinations: ['exec'] }))
    expect(await s.checkUse('p1', ['API_KEY'], 'exec', { paneId: 'pane-a', agent: 'Nora' })).toMatchObject({ ok: false, status: 409 })
    await s.submit(request.id, FAKE)
    // 439 s2 r2: an allowed use also carries what authorized it (noteUse audits the use from that capture). 587: and its
    // file secrets, none here (a typed value is never in `files`).
    expect(await s.checkUse('p1', ['API_KEY'], 'exec', { paneId: 'pane-a', agent: 'Nora' })).toEqual({ ok: true, values: { API_KEY: FAKE }, files: {}, records: [expect.any(Object)], auth: [expect.objectContaining({ name: 'API_KEY', projectId: 'p1', paneId: 'pane-a', org: false })] })
    expect(await s.checkUse('p1', ['API_KEY'], 'exec', { paneId: 'pane-b', agent: 'Ivo' })).toMatchObject({ ok: false, status: 403 })
    expect(await s.checkUse('p2', ['API_KEY'], 'exec', { paneId: 'pane-a', agent: 'Nora' })).toMatchObject({ ok: false, status: 404 })
    expect(await s.checkUse('p1', ['API_KEY'], 'env-file', { paneId: 'pane-a', agent: 'Nora' })).toMatchObject({ ok: false, status: 403 })
    const events = files().audit.trim().split('\n').map((l) => JSON.parse(l).event)
    expect(events.filter((e) => e === 'denied')).toHaveLength(4)
    expect(files().audit).not.toContain(FAKE)
  })

  it('noteUse records last used and consumers; rotate replaces the value; revoke deletes it', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input())
    await s.submit(request.id, FAKE)
    now += 60_000
    await s.noteUse('p1', ['API_KEY'], { paneId: 'pane-b', agent: 'Ivo' }, 'exec exit=0 12ms: npm run deploy')
    let v = (await s.list('p1')).secrets[0]
    expect(v).toMatchObject({ lastUsedAt: new Date(now).toISOString(), consumers: ['Ivo'] })
    const rot = await s.rotate('p1', 'API_KEY', { paneId: 'pane-b', sessionId: 's-b', agent: 'Ivo', projectName: 'Acme' })
    expect(rot).toMatchObject({ ok: true, request: { kind: 'rotate', destinations: ['exec'] } })
    if (!rot.ok) throw new Error('rotate')
    expect(await s.submit(rot.request.id, FAKE2)).toMatchObject({ ok: true, rotated: true })
    expect(await s.checkUse('p1', ['API_KEY'], 'exec', { paneId: 'x', agent: 'X' })).toMatchObject({ values: { API_KEY: FAKE2 } })
    v = (await s.list('p1')).secrets[0]
    expect(v.consumers).toEqual(['Ivo'])
    expect(await s.revoke('p1', 'API_KEY', { paneId: 'pane-b', agent: 'Ivo' })).toEqual({ revoked: true, queued: false, closedRequests: [] })
    expect((await s.list('p1')).secrets).toEqual([])
    const events = files().audit.trim().split('\n').map((l) => JSON.parse(l).event)
    expect(events).toEqual(['request', 'set', 'use', 'request', 'rotate', 'revoke'])
    const { store, audit } = files()
    for (const text of [store, audit]) { expect(text).not.toContain(FAKE); expect(text).not.toContain(FAKE2) }
  })

  it('expires a pending request after 24 h and declines on request', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const a = await s.request(input({ name: 'A_KEY' }))
    const b = await s.request(input({ name: 'B_KEY' }))
    expect(await s.decline(b.request.id)).toMatchObject({ status: 'declined' })
    now += 24 * 60 * 60 * 1000 + 1
    const expired = await s.sweepExpired()
    expect(expired.map((r) => r.id)).toEqual([a.request.id])
    expect(await s.submit(a.request.id, FAKE)).toMatchObject({ ok: false, error: 'This request is expired.' })
  })

  it('serializes concurrent mutations (no lost update)', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const reqs = await Promise.all(Array.from({ length: 12 }, (_, i) => s.request(input({ name: `KEY_${i}` }))))
    await Promise.all(reqs.map((r, i) => s.submit(r.request.id, `${FAKE}-${i}`)))
    const fresh = new SecretStore(dir, cipher(), () => now)
    expect((await fresh.list('p1')).secrets).toHaveLength(12)
    expect((await fresh.allForRedaction()).map((x) => x.value).sort()).toEqual(Array.from({ length: 12 }, (_, i) => `${FAKE}-${i}`).sort())
  })
})

describe('306 r2 store', () => {
  it('F4: opening the store teaches the redactor every stored value before anything else runs', async () => {
    const { redactSecrets, resetRedactorForTest } = await import('./redactor')
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input())
    await s.submit(request.id, FAKE)
    resetRedactorForTest() // a fresh process
    const restarted = new SecretStore(dir, cipher(), () => now)
    expect(redactSecrets(FAKE)).toBe(FAKE)
    await restarted.ready()
    expect(redactSecrets(FAKE)).toBe('[secret:API_KEY]')
    resetRedactorForTest()
  })

  it('F6: caller-supplied metadata (purpose, agent, use detail) is redacted in store.json and audit.jsonl', async () => {
    const { addSecretForRedaction, resetRedactorForTest } = await import('./redactor')
    const s = new SecretStore(dir, cipher(), () => now)
    const a = await s.request(input())
    await s.submit(a.request.id, FAKE)
    addSecretForRedaction('API_KEY', FAKE)
    await s.request(input({ name: 'OTHER_KEY', purpose: `like ${FAKE}`, requestedBy: `agent ${FAKE}` }))
    await s.noteUse('p1', ['API_KEY'], { paneId: 'p', agent: `x${FAKE}` }, `curl -d ${FAKE}`)
    const { store, audit } = files()
    expect(store).not.toContain(FAKE)
    expect(audit).not.toContain(FAKE)
    expect(store).toContain('[secret:API_KEY]')
    resetRedactorForTest()
  })

  it('F5: a revoke closes a pending rotation; its late value is refused and the grant stays gone', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const a = await s.request(input())
    await s.submit(a.request.id, FAKE)
    const rot = await s.rotate('p1', 'API_KEY', { paneId: 'pane-a', sessionId: 's', agent: 'Nora', projectName: 'Acme' })
    if (!rot.ok) throw new Error('rotate')
    expect(await s.revoke('p1', 'API_KEY', { paneId: 'pane-a', agent: 'Nora' })).toEqual({ revoked: true, queued: false, closedRequests: [rot.request.id] })
    expect(await s.submit(rot.request.id, FAKE2)).toMatchObject({ ok: false })
    expect(await s.checkUse('p1', ['API_KEY'], 'exec', { paneId: 'pane-a', agent: 'Nora' })).toMatchObject({ ok: false, status: 404 })
    expect((await s.getRequest(rot.request.id))?.status).toBe('revoked')
  })
})

describe('306 r4 store: locked = feature off, nothing rewritten', () => {
  it('while a value cannot be decrypted: no request, use or sweep touches store.json; a revoke is queued until it clears the lock', async () => {
    const { writeFileSync } = await import('node:fs')
    const okEnc = cipher().encrypt(FAKE)
    const rec = (name: string, enc: string) => ({ projectId: 'p1', name, enc, last4: 'REAL', createdAt: '', updatedAt: '', lastUsedAt: null, consumers: [], scope: 'project', requesterPaneId: null, destinations: ['exec'], purpose: 'p', requestedBy: 'Nora' })
    const expired = { id: 'r-old', kind: 'new', status: 'pending', projectId: 'p1', projectName: 'Acme', name: 'WANTED', purpose: 'p', scope: 'project', destinations: ['exec'], requesterPaneId: null, requesterSessionId: null, requestedBy: 'Nora', createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-02T00:00:00Z' }
    writeFileSync(join(dir, 'store.json'), JSON.stringify({ version: 1, requests: [expired], secrets: [rec('GOOD_KEY', okEnc), rec('BAD_KEY', 'zz-not-hex'), rec('OTHER_KEY', okEnc)], usedPanes: ['pane-a'] }))
    const before = readFileSync(join(dir, 'store.json'), 'utf8')
    const s = new SecretStore(dir, { ...cipher(), decrypt: (e) => { if (e === 'zz-not-hex') throw new Error('undecryptable'); return cipher().decrypt(e) } }, () => now)
    expect(await s.unlockProblem()).toMatch(/BAD_KEY/)
    await s.list('p1') // would expire `r-old` if unlocked
    await expect(s.request(input({ name: 'NEW_KEY' }))).rejects.toThrow(/secrets are off/)
    expect(await s.checkUse('p1', ['GOOD_KEY'], 'exec', { paneId: 'pane-a', agent: 'Nora' })).toMatchObject({ ok: false, status: 503, locked: true })
    expect(await s.revoke('p1', 'OTHER_KEY', { paneId: 'pane-a', agent: 'Nora' })).toEqual({ revoked: false, queued: true, closedRequests: [] })
    expect(readFileSync(join(dir, 'store.json'), 'utf8')).toBe(before)
    // Revoking the undecryptable one clears the lock: both queued revokes apply in one unlocked write.
    expect(await s.revoke('p1', 'BAD_KEY', { paneId: 'pane-a', agent: 'Nora' })).toMatchObject({ revoked: true, queued: false })
    const after = JSON.parse(readFileSync(join(dir, 'store.json'), 'utf8')) as { secrets: Array<{ name: string; projectId: string; enc: string }>; usedPanes: string[] }
    expect(after.secrets).toEqual([expect.objectContaining({ projectId: 'p1', name: 'GOOD_KEY', enc: okEnc })])
    expect(after.usedPanes).toEqual(['pane-a'])
    expect(await s.checkUse('p1', ['GOOD_KEY'], 'exec', { paneId: 'pane-a', agent: 'Nora' })).toMatchObject({ ok: true })
  })

  it('noteUse records the pane that used a secret (held back in a later locked session)', async () => {
    const { usedPanesOf } = await import('./store')
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input())
    await s.submit(request.id, FAKE)
    await s.noteUse('p1', ['API_KEY'], { paneId: 'pane-x', agent: 'Ivo' }, 'exec')
    expect(usedPanesOf(JSON.parse(files().store))).toEqual(['pane-x'])
  })
})

describe('306 r5 store: exposure recorded before use, never evicted by count', () => {
  it('F4.1: checkUse persists the pane BEFORE returning a value; if it cannot persist, no value comes back', async () => {
    const { chmodSync } = await import('node:fs')
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input())
    await s.submit(request.id, FAKE)
    const use = await s.checkUse('p1', ['API_KEY'], 'exec', { paneId: 'pane-r5', agent: 'Nora' })
    expect(use.ok).toBe(true)
    expect(JSON.parse(files().store).usedPanes).toContain('pane-r5') // on disk before the caller injects anything
    chmodSync(dir, 0o500) // the store can no longer write
    try {
      const refused = await s.checkUse('p1', ['API_KEY'], 'exec', { paneId: 'pane-new', agent: 'Ivo' })
      expect(refused).toMatchObject({ ok: false, status: 503 })
      expect('values' in refused).toBe(false)
    } finally { chmodSync(dir, 0o700) }
  })

  it('F4.2: 1,000 panes are all kept; pruning removes only panes whose history is gone', async () => {
    const s = new SecretStore(dir, cipher(), () => now)
    const { request } = await s.request(input())
    await s.submit(request.id, FAKE)
    for (let i = 0; i < 1000; i++) await s.noteUse('p1', ['API_KEY'], { paneId: `pane-${i}`, agent: 'Nora' }, 'exec')
    expect((await s.usedPanes()).length).toBe(1000)
    expect(await s.pruneUsedPanes((p) => p !== 'pane-7')).toEqual(['pane-7'])
    const kept = JSON.parse(files().store).usedPanes as string[]
    expect(kept.length).toBe(999)
    expect(kept).toContain('pane-0')
    expect(kept).not.toContain('pane-7')
  })
})
