import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ORG_PROJECT, SecretStore } from './store'
import { resetRedactorForTest } from './redactor'

/**
 * 439 s2 r2 (the agent's REJECT, PM rulings): Founder only is sticky through rotation, promotion and Undo; a use authorized
 * at its start is audited when it completes even if Undo removed its grant meanwhile; each key has an incarnation id,
 * and an Undo whose key was revoked or replaced since is refused with nothing changed. Every value here is made up.
 */
const NAME = 'R2_KEY'
const lead = { paneId: 'pane-lead', agent: 'Synthetic Lead' }
let dir: string
let store: SecretStore
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hw439s2r2-'))
  store = new SecretStore(dir, { available: () => true, encrypt: (s) => Buffer.from(s).toString('hex'), decrypt: (s) => Buffer.from(s, 'hex').toString() })
})
afterEach(() => { resetRedactorForTest(); rmSync(dir, { recursive: true, force: true }) })

async function seed(projectId = 'a', value = 'fake-r2-value-0000-not-real') {
  const { request } = await store.request({ projectId, projectName: projectId, name: NAME, purpose: 'synthetic', scope: 'project', destinations: ['exec'], requesterPaneId: lead.paneId, requesterSessionId: 's', requestedBy: lead.agent })
  expect((await store.submit(request.id, value)).ok).toBe(true)
}
const share = (projectId = 'a', toProjects = ['b']) => store.agentShare({ projectId, name: NAME, toProjects, ...lead })
const audit = () => readFileSync(join(dir, 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { event: string; projectId: string; detail?: string })
const file = () => readFileSync(join(dir, 'store.json'), 'utf8')

describe('439 s2 r2: Founder only is cleared only by the human\'s toggle', () => {
  it('turning it off lets a lead share again; a shared key\'s own rotation keeps it on', async () => {
    await seed()
    await store.setFounderOnly('a', NAME, true)
    expect(await share()).toMatchObject({ ok: false, status: 403 })
    await store.setFounderOnly('a', NAME, false)
    expect((await share()).ok).toBe(true)
    await store.setFounderOnly(ORG_PROJECT, NAME, true)
    const rot = await store.orgRotate(NAME, 'Org')
    expect(rot.ok && (await store.submit(rot.request.id, 'fake-r2-rotated-1111-not-real')).ok).toBe(true)
    expect((await store.orgSnapshot()).keys[0]).toMatchObject({ founderOnly: true })
    expect(await share('a', ['c'])).toMatchObject({ ok: false, status: 403 })
  })
})

describe('439 s2 r2: Undo is bound to the key incarnation it shared', () => {
  it('an old Undo after the key was revoked and made again in the same project is refused, and changes nothing', async () => {
    await seed()
    const old = await share(); if (!old.ok) throw new Error(old.error)
    await store.revoke(ORG_PROJECT, NAME, { paneId: null, agent: 'human' })
    await seed('a', 'fake-r2-second-2222-not-real')
    const now = await share('a', ['c']); if (!now.ok) throw new Error(now.error)
    expect(now.record.inc).toBeTruthy()
    expect(now.record.inc).not.toBe(old.record.inc)
    // The human narrows the new key back to its own project: an Undo of the OLD row must not demote it.
    await store.orgSetShare(NAME, { projects: ['a'] })
    const before = file()
    expect(await store.orgUndoShare(old.record.id)).toEqual({ ok: false, error: expect.stringMatching(/this key has changed since; nothing undone/i) })
    expect(file()).toBe(before)
    expect((await store.orgSnapshot()).shares.find((x) => x.id === old.record.id)?.undoBlocked).toMatch(/changed since/)
    // The current row still undoes its own share.
    expect(await store.orgUndoShare(now.record.id)).toMatchObject({ ok: true })
  })
})

describe('439 s2 r2: every authorized use is audited when it completes', () => {
  it('a use authorized before a project-key rotation completes after it: one use line, and the key records it', async () => {
    await seed()
    const use = await store.checkUse('a', [NAME], 'exec', lead)
    if (!use.ok) throw new Error(use.error)
    const rot = await store.rotate('a', NAME, { ...lead, sessionId: 's', projectName: 'a' })
    expect(rot.ok && (await store.submit(rot.request.id, 'fake-r2-rotated-3333-not-real')).ok).toBe(true)
    await store.noteUse('a', [NAME], lead, 'exec exit=0', use.auth)
    expect(audit().filter((e) => e.event === 'use')).toEqual([expect.objectContaining({ projectId: 'a', detail: 'exec exit=0' })])
    expect((await store.orgSnapshot()).projectKeys[0].lastUsedAt).toBeTruthy()
  })

  it('a use authorized before the key was revoked and made again is audited, and the new key does not take its record', async () => {
    await seed()
    const use = await store.checkUse('a', [NAME], 'exec', lead)
    if (!use.ok) throw new Error(use.error)
    await store.revoke('a', NAME, { paneId: null, agent: 'human' })
    await seed('a', 'fake-r2-fresh-4444-not-real')
    await store.noteUse('a', [NAME], lead, 'exec exit=0', use.auth)
    const uses = audit().filter((e) => e.event === 'use')
    expect(uses).toHaveLength(1)
    expect(uses[0].detail).toMatch(/authorized at its start; that key or grant has changed since/)
    expect((await store.orgSnapshot()).projectKeys[0].lastUsedAt).toBeNull()
  })

  it('a shared-key use authorized before Undo, reported with its capture, is audited once and recreates nothing', async () => {
    await seed()
    const r = await share(); if (!r.ok) throw new Error(r.error)
    const use = await store.checkUse('b', [NAME], 'exec', { paneId: 'pane-b', agent: 'B worker' })
    if (!use.ok) throw new Error(use.error)
    expect(use.auth).toEqual([expect.objectContaining({ name: NAME, projectId: 'b', paneId: 'pane-b', org: true, inc: r.record.inc, grantId: expect.any(String) })])
    expect((await store.orgUndoShare(r.record.id)).ok).toBe(true)
    await store.noteUse('b', [NAME], { paneId: 'pane-b', agent: 'B worker' }, 'exec exit=0', use.auth)
    // a second report of the same capture is not a second use
    await store.noteUse('b', [NAME], { paneId: 'pane-b', agent: 'B worker' }, 'exec exit=0', use.auth)
    expect(audit().filter((e) => e.event === 'use' && e.projectId === 'b')).toHaveLength(1)
    const snap = await store.orgSnapshot()
    expect(snap.keys).toEqual([])
    expect(snap.projectKeys.map((k) => k.projectId)).toEqual(['a'])
    expect((await store.checkUse('b', [NAME], 'exec', { paneId: 'pane-b', agent: 'B worker' })).ok).toBe(false)
  })
})
