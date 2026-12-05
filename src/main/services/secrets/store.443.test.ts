import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SecretStore, type RequestInput, type SecretCipher } from './store'

/** 443 r1 (PM rule 4): a re-request from a different live agent of the same project takes over as the asker. */
const cipher: SecretCipher = {
  available: () => true,
  encrypt: (p) => Buffer.from([...p].reverse().join(''), 'utf8').toString('hex'),
  decrypt: (e) => [...Buffer.from(e, 'hex').toString('utf8')].reverse().join(''),
}
const input = (over: Partial<RequestInput> = {}): RequestInput => ({
  projectId: 'p1', projectName: 'Roboshop', name: 'META_ADS_TOKEN', purpose: 'post the ads report', scope: 'requester',
  destinations: ['exec'], requesterPaneId: 'pane-old', requesterSessionId: 'sess-old', requestedBy: 'Old agent', ...over,
})

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'hw443-store-')) })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('443 r1 rule 4: the asker of a pending request', () => {
  it('a different live caller takes over (session, name and, for a new secret, its pane); the request id stays', async () => {
    const s = new SecretStore(dir, cipher, () => Date.parse('2026-10-18T07:00:00Z'))
    const first = await s.request(input())
    const again = await s.request(input({ requesterPaneId: 'pane-new', requesterSessionId: 'sess-new', requestedBy: 'New agent' }))
    expect(again).toMatchObject({ existing: true, tookOver: 'Old agent' })
    expect(again.request).toMatchObject({ id: first.request.id, requesterPaneId: 'pane-new', requesterSessionId: 'sess-new', requestedBy: 'New agent' })
    expect((await s.getRequest(first.request.id))?.requesterSessionId, 'saved').toBe('sess-new')
    expect(readFileSync(join(dir, 'audit.jsonl'), 'utf8')).toContain('asker taken over from Old agent')
    // The grant follows the new asker: its pane is the one a 'requester' secret names.
    const set = await s.submit(first.request.id, 'fake-sk-TEST-0443-NOT-REAL')
    expect(set.ok).toBe(true)
    expect((await s.checkUse('p1', ['META_ADS_TOKEN'], 'exec', { paneId: 'pane-new', agent: 'New agent' })).ok).toBe(true)
  })

  it('the same session, or a caller with no session, changes nothing', async () => {
    const s = new SecretStore(dir, cipher, () => Date.parse('2026-10-18T07:00:00Z'))
    await s.request(input())
    expect(await s.request(input())).toMatchObject({ existing: true })
    expect((await s.request(input())).tookOver).toBeUndefined()
    const anon = await s.request(input({ requesterPaneId: null, requesterSessionId: null, requestedBy: 'api' }))
    expect(anon.tookOver).toBeUndefined()
    expect(anon.request).toMatchObject({ requesterSessionId: 'sess-old', requestedBy: 'Old agent' })
  })

  it('a rotation keeps its grant\'s pane; only who is told changes', async () => {
    const s = new SecretStore(dir, cipher, () => Date.parse('2026-10-18T07:00:00Z'))
    const { request } = await s.request(input())
    await s.submit(request.id, 'fake-sk-TEST-0443-NOT-REAL')
    const r1 = await s.rotate('p1', 'META_ADS_TOKEN', { paneId: 'pane-old', sessionId: 'sess-old', agent: 'Old agent', projectName: 'Roboshop' })
    const r2 = await s.rotate('p1', 'META_ADS_TOKEN', { paneId: 'pane-new', sessionId: 'sess-new', agent: 'New agent', projectName: 'Roboshop' })
    expect(r1.ok && r2.ok).toBe(true)
    if (!r2.ok) return
    expect(r2.request).toMatchObject({ requesterPaneId: 'pane-old', requesterSessionId: 'sess-new', requestedBy: 'New agent' })
  })
})

describe('443 r2 ruling 2: the founder\'s Replace is always his rotation', () => {
  it('supersedes an agent\'s open rotation: requestedBy you, no asker session, the grant kept, audited', async () => {
    const s = new SecretStore(dir, cipher, () => Date.parse('2026-10-18T07:00:00Z'))
    const { request } = await s.request(input())
    await s.submit(request.id, 'fake-sk-TEST-0443-NOT-REAL')
    const nora = await s.rotate('p1', 'META_ADS_TOKEN', { paneId: 'pane-nora', sessionId: 'sess-nora', agent: 'Nora', projectName: 'Roboshop' })
    if (!nora.ok) throw new Error('rotate')
    const mine = await s.founderRotate('p1', 'META_ADS_TOKEN', 'Roboshop')
    if (!mine.ok) throw new Error(mine.error)
    expect(mine.request).toMatchObject({ id: nora.request.id, kind: 'rotate', requestedBy: 'you', requesterSessionId: null, requesterPaneId: 'pane-old', scope: 'requester', destinations: ['exec'] })
    expect(mine.superseded).toMatchObject({ requestedBy: 'Nora', requesterSessionId: 'sess-nora' })
    expect((await s.getRequest(nora.request.id))?.requestedBy, 'saved').toBe('you')
    expect(readFileSync(join(dir, 'audit.jsonl'), 'utf8')).toContain("replaced by founder (superseded Nora's request)")
    // Again: already his, nothing superseded.
    const again = await s.founderRotate('p1', 'META_ADS_TOKEN', 'Roboshop')
    expect(again.ok && again.superseded).toBeUndefined()
    // The new value replaces the old; the grant still names the original pane.
    expect((await s.submit(nora.request.id, 'fake-sk-TEST-0443-NEW-VALUE')).ok).toBe(true)
    expect((await s.checkUse('p1', ['META_ADS_TOKEN'], 'exec', { paneId: 'pane-old', agent: 'Old agent' })).ok).toBe(true)
  })

  it('with nothing open it starts his rotation; an unknown name is refused; a sessionless AGENT still takes over nothing', async () => {
    const s = new SecretStore(dir, cipher, () => Date.parse('2026-10-18T07:00:00Z'))
    const { request } = await s.request(input())
    await s.submit(request.id, 'fake-sk-TEST-0443-NOT-REAL')
    const mine = await s.founderRotate('p1', 'META_ADS_TOKEN', 'Roboshop')
    expect(mine.ok && mine.request).toMatchObject({ kind: 'rotate', requestedBy: 'you', requesterSessionId: null, requesterPaneId: 'pane-old' })
    expect(mine.ok && mine.superseded).toBeUndefined()
    expect(await s.founderRotate('p1', 'NOPE', 'Roboshop')).toMatchObject({ ok: false })
    const agent = await s.rotate('p1', 'META_ADS_TOKEN', { paneId: null, sessionId: null, agent: 'api', projectName: 'Roboshop' })
    expect(agent.ok && agent.request.requestedBy, 'ruling 4 unchanged').toBe('you')
  })
})

describe('443 r2 ruling 3: the founder\'s list carries the shared keys shared with the project', () => {
  it('a shared row says how widely it is shared; a key not shared with the project is not listed; no value', async () => {
    const s = new SecretStore(dir, cipher, () => Date.parse('2026-10-18T07:00:00Z'))
    for (const [p, name] of [['p1', 'SHARED_ONE'], ['p1', 'OWN_KEY'], ['p2', 'ELSEWHERE']]) {
      const { request } = await s.request(input({ projectId: p, name, scope: 'project' })) // a 'requester' key cannot be shared
      await s.submit(request.id, `fake-sk-TEST-0443-${name}`)
    }
    expect((await s.orgPromote('p1', 'SHARED_ONE', { projects: ['p1', 'p3'] })).ok).toBe(true)
    expect((await s.orgPromote('p2', 'ELSEWHERE', { projects: ['p2'] })).ok).toBe(true)
    const rows = await s.founderList('p1')
    expect(rows.map((r) => r.name).sort()).toEqual(['OWN_KEY', 'SHARED_ONE'])
    expect(rows.find((r) => r.name === 'SHARED_ONE')).toMatchObject({ org: true, shared: 2, last4: '_ONE' })
    expect(rows.find((r) => r.name === 'OWN_KEY')?.shared).toBeUndefined()
    expect(JSON.stringify(rows)).not.toContain('fake-sk')
  })
})
