import { mkdtempSync, writeFileSync, existsSync, readFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createHash } from 'crypto'
import { describe, expect, it } from 'vitest'
import { trackTempDir } from '../../test-support/temp-dirs'
import { LaneService, type LanePaneInfo, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

function harness() {
  const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-skill-481-')))
  const file = (n: string, body: string) => { const p = join(dir, n); writeFileSync(p, body); return p }
  const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex')
  const base = join(dir, 'base'); mkdirSync(base)
  const brief = file('BRIEF.md', '# b'), review = file('REVIEW.md', 'VERDICT: PASS')
  const patch = (n: number) => file(`r${n}.patch`, `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+${n}\n`)
  const briefs: Array<{ to: string; kind: string; text: string }> = []
  const panes = new Map<string, LanePaneInfo>()
  for (const id of ['o', 'r', 'i']) panes.set(id, { paneId: id, sessionId: `s-${id}`, name: id, projectId: 'p', lastOutputAt: null })
  const ports: LaneServicePorts & { readText: (p: string) => string | null } = {
    store: new MemoryLaneStore(), pane: (id) => panes.get(id) ?? null,
    brief: async (t, text, kind) => { briefs.push({ to: t.paneId, kind, text }); return { status: 'delivered', detail: 'typed' } },
    runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
    sha256: async (p) => { try { return sha(p) } catch { return null } },
    fileExists: (p) => existsSync(p),
    readText: (p) => { try { return readFileSync(p, 'utf8') } catch { return null } },
    escalate: () => {}, inbox: () => {}, now: () => Date.now(), log: { info: () => {}, warn: () => {} },
  }
  const service = new LaneService(ports)
  const flush = () => new Promise((r) => setTimeout(r, 5))
  return { file, sha, base, brief, review, patch, briefs, service, flush, store: ports.store }
}


describe('probe (Oscar D.): a permission prompt is not approved work', () => {
  it('round 2 of a NON-visible lane: the REVIEWER\'s permission prompt, approved, makes the lane owe a skill', async () => {
    const h = harness()
    const report = h.file('DELIVERY.md', '# d')
    await h.service.create({ id: 'p/perm', title: 't', owner: 'o', reviewer: 'r', integrator: 'i', base: h.base, brief: h.brief, maxRounds: 3, tier: 1 }, 'lead')
    const p1 = h.patch(1), p2 = h.patch(2)
    expect((await h.service.deliver('p/perm', { patch: p1, sha: h.sha(p1), report }, 'o')).ok).toBe(true)
    await h.flush()
    expect((await h.service.review('p/perm', { verdict: 'FAIL', reviewPath: h.review, required: ['fix it'] }, 'r')).ok).toBe(true)
    expect((await h.service.deliver('p/perm', { patch: p2, sha: h.sha(p2), report }, 'o')).ok).toBe(true)
    await h.flush()
    // the reviewer runs its probe and hits a permission prompt (posted with provenance.paneId = the reviewer's pane)
    expect((await h.service.judgePosted({ id: 'perm-1', title: 'Allow r to run shasum?', paneId: 'r', lane: null }))?.id).toBe('p/perm')
    h.briefs.length = 0
    await h.service.judgeDecided({ id: 'perm-1', title: 'Allow r to run shasum?', choice: 'approve' })
    const ownerBriefs = h.briefs.filter((b) => b.to === 'o').map((b) => b.text)
    expect((await h.service.review('p/perm', { verdict: 'PASS', reviewPath: h.review }, 'r')).ok).toBe(true)
    const st = await h.service.stage('p/perm', 'i')
    console.log('PROBE1 round', h.store.get('p/perm')!.round, 'skillDue', Reflect.get(h.store.get('p/perm')!, 'skillDue'), 'ownerBriefs', JSON.stringify(ownerBriefs), 'stage', JSON.stringify(st))
    expect(st.ok).toBe(true)
  })

  it('round 1: two permission cards then one Approve → polished (cards ≥ 2)', async () => {
    const h = harness()
    const report = h.file('DELIVERY.md', '# d')
    await h.service.create({ id: 'p/two', title: 't', owner: 'o', reviewer: 'r', integrator: 'i', base: h.base, brief: h.brief, maxRounds: 3, tier: 1 }, 'lead')
    await h.service.judgePosted({ id: 'perm-a', title: 'Allow o to run git?', paneId: 'o', lane: null })
    await h.service.judgeDecided({ id: 'perm-a', title: 'Allow o to run git?', choice: 'reject' })
    await h.service.judgePosted({ id: 'perm-b', title: 'Allow o to run npm?', paneId: 'o', lane: null })
    await h.service.judgeDecided({ id: 'perm-b', title: 'Allow o to run npm?', choice: 'approve' })
    const r = h.store.get('p/two')!
    const p1 = h.patch(1)
    const d = await h.service.deliver('p/two', { patch: p1, sha: h.sha(p1), report }, 'o')
    console.log('PROBE2 skillDue', Reflect.get(r, 'skillDue'), 'cards', Reflect.get(r, 'judgeCards'), 'deliver', JSON.stringify(d))
    expect(d.ok).toBe(true)
  })
})
