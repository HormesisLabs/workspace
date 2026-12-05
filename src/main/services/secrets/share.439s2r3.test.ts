import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SecretStore } from './store'
import { resetRedactorForTest } from './redactor'

/**
 * 439 s2 r3 (the agent's re-review, PM rulings): keys from before r2 get an incarnation once, at first load; a history row
 * with none can never be undone; an outstanding use capture is never dropped (over 1000, new uses are refused before
 * any value leaves); completing an unknown capture is an error. Every value here is made up.
 */
const NAME = 'R3_KEY'
const lead = { paneId: 'pane-lead', agent: 'Synthetic Lead' }
const cipher = { available: () => true, encrypt: (s: string) => Buffer.from(s).toString('hex'), decrypt: (s: string) => Buffer.from(s, 'hex').toString() }
let dir: string
let store: SecretStore
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw439s2r3-')); store = new SecretStore(dir, cipher) })
afterEach(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })

const file = () => readFileSync(join(dir, 'store.json'), 'utf8')
const audit = () => readFileSync(join(dir, 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string; detail?: string })
async function seed(projectId = 'a') {
  const { request } = await store.request({ projectId, projectName: projectId, name: NAME, purpose: 'synthetic', scope: 'project', destinations: ['exec'], requesterPaneId: lead.paneId, requesterSessionId: 's', requestedBy: lead.agent })
  expect((await store.submit(request.id, 'fake-r3-value-0000-not-real')).ok).toBe(true)
}
/** The store file as s2 (before r2) wrote it: no incarnations, no grant ids. */
function asBeforeR2() {
  const f = JSON.parse(file())
  for (const s of [...(f.secrets ?? []), ...(f.orgSecrets ?? [])]) delete s.inc
  for (const x of f.orgShares ?? []) { delete x.inc; if (x.promoted) delete x.promoted.inc }
  for (const g of f.orgGrants ?? []) delete g.id
  writeFileSync(join(dir, 'store.json'), JSON.stringify(f))
  store = new SecretStore(dir, cipher)
}

describe('439 s2 r3: migration', () => {
  it('first load gives every key and grant an identity, written once before the first value leaves; later loads keep it', async () => {
    await seed()
    expect((await store.agentShare({ projectId: 'a', name: NAME, toProjects: ['b'], ...lead })).ok).toBe(true)
    asBeforeR2()
    await store.ready()
    const legacy = file() // loading alone writes nothing (a refusal right after stays write-free)
    const use = await store.checkUse('a', [NAME], 'exec', lead)
    if (!use.ok) throw new Error(use.error)
    expect(file()).not.toBe(legacy)
    const once = JSON.parse(file())
    expect(once.orgSecrets[0].inc).toEqual(use.auth[0].inc)
    expect(once.orgGrants.every((g: { id?: string }) => typeof g.id === 'string')).toBe(true)
    expect(once.orgShares[0].inc).toBeUndefined() // a history row is never stamped with the current key's identity
    const bytes = file(), mtime = statSync(join(dir, 'store.json')).mtimeMs
    store = new SecretStore(dir, cipher)
    const again = await store.checkUse('a', [NAME], 'exec', lead)
    expect(again.ok && again.auth[0].inc).toBe(use.auth[0].inc)
    expect(file()).toBe(bytes)
    expect(statSync(join(dir, 'store.json')).mtimeMs).toBe(mtime)
  })

  it('a history row from before r2 is refused with the reason, writes nothing, and its Keys-tab row says so', async () => {
    await seed()
    const r = await store.agentShare({ projectId: 'a', name: NAME, toProjects: ['b'], ...lead }); if (!r.ok) throw new Error(r.error)
    asBeforeR2()
    await store.ready()
    const before = file()
    expect(await store.orgUndoShare(r.record.id)).toEqual({ ok: false, error: expect.stringMatching(/made before this version; change sharing in Settings → Secrets instead/) })
    expect(file()).toBe(before)
    expect((await store.orgSnapshot()).shares[0].undoBlocked).toMatch(/made before this version/)
  })
})

describe('439 s2 r3: outstanding uses are never dropped', () => {
  it('over 1000 outstanding, a new use is refused before any value leaves; reporting one lets the next through', async () => {
    await seed()
    const first = await store.checkUse('a', [NAME], 'exec', lead)
    if (!first.ok) throw new Error(first.error)
    for (let i = 0; i < 1000; i++) expect((await store.checkUse('a', [NAME], 'exec', lead)).ok).toBe(true)
    const refused = await store.checkUse('a', [NAME], 'exec', lead)
    expect(refused).toMatchObject({ ok: false, status: 503, error: expect.stringMatching(/over 1000 uses .* not reported/) })
    expect('values' in refused).toBe(false)
    expect(audit().at(-1)).toMatchObject({ event: 'denied', detail: expect.stringMatching(/over 1000/) })
    await store.noteUse('a', [NAME], lead, 'exec exit=0', first.auth)
    expect((await store.checkUse('a', [NAME], 'exec', lead)).ok).toBe(true)
  })

  it('completing a capture this store never issued is an error; a reported one is a no-op', async () => {
    await seed()
    const use = await store.checkUse('a', [NAME], 'exec', lead)
    if (!use.ok) throw new Error(use.error)
    await expect(store.noteUse('a', [NAME], lead, 'exec exit=0', [{ ...use.auth[0], id: 'not-issued' }])).rejects.toThrow(/unknown use authorization/)
    await store.noteUse('a', [NAME], lead, 'exec exit=0', use.auth)
    await store.noteUse('a', [NAME], lead, 'exec exit=0', use.auth)
    expect(audit().filter((e) => e.event === 'use')).toHaveLength(1)
  })

  it('a use refused after its check (deny with the capture) is released, audited once as denied', async () => {
    await seed()
    const use = await store.checkUse('a', [NAME], 'env-file' as never, lead)
    expect(use.ok).toBe(false) // granted for exec only: refused, nothing captured
    const ok = await store.checkUse('a', [NAME], 'exec', lead)
    if (!ok.ok) throw new Error(ok.error)
    await store.deny('a', [NAME], lead, 'exec refused after the check', ok.auth)
    await store.noteUse('a', [NAME], lead, 'late report', ok.auth) // already settled: no use line
    expect(audit().filter((e) => e.event === 'use')).toHaveLength(0)
    expect(audit().filter((e) => e.event === 'denied' && e.detail === 'exec refused after the check')).toHaveLength(1)
  })
})
