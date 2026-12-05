import { expect, it } from 'vitest'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

// 435 S5b r3 (the agent): reviewer assignment is serialized per lane and re-validated after its await, before any write.
type ReviewerResult = Awaited<ReturnType<NonNullable<LaneServicePorts['standingReviewer']>>>
function service() {
  const store = new MemoryLaneStore()
  const pending: Array<(r: ReviewerResult) => void> = []
  const s = new LaneService({
    store, pane: (id) => ({ paneId: id, sessionId: id, name: id, projectId: 'p', lastOutputAt: null }),
    brief: async () => ({ status: 'delivered', detail: '' }), runGate: async () => ({ ok: true, summary: 'clean', durationMs: 1 }),
    sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {}, now: () => 10, log: { info() {}, warn() {} },
    resolveBranch: async () => ({ ok: true, branch: { name: 'hw/w', head: 'c'.repeat(40), main: '/repo', baseBranch: 'main' } }),
    standingReviewer: () => new Promise((r) => pending.push(r)),
  })
  return { s, store, pending }
}
const ticks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

it('two deliveries at once look the reviewer up once; the second reuses the assignment', async () => {
  const { s, store, pending } = service()
  await s.createAuto({ id: 'auto/w', title: 'Worker', owner: 'worker', lead: 'lead', base: '/repo', brief: '/brief.md', project: 'p' })
  const a = s.deliver('auto/w', { branch: 'hw/w', report: '/report.md' }, 'worker')
  const b = s.deliver('auto/w', { branch: 'hw/w', report: '/report.md' }, 'worker')
  await ticks(); expect(pending).toHaveLength(1)
  pending[0]({ ok: true, party: { paneId: 'reviewer-a', sessionId: 'a', name: 'A' }, spawned: true })
  expect((await a).ok).toBe(true); await b
  expect(pending).toHaveLength(1)
  expect(store.get('auto/w')?.reviewer.paneId).toBe('reviewer-a')
})

it('a lane that changed during the lookup gets no reviewer written, and nothing is delivered', async () => {
  const { s, store, pending } = service()
  await s.createAuto({ id: 'auto/w', title: 'Worker', owner: 'worker', lead: 'lead', base: '/repo', brief: '/brief.md', project: 'p' })
  const a = s.deliver('auto/w', { branch: 'hw/w', report: '/report.md' }, 'worker')
  await ticks(); expect(pending).toHaveLength(1)
  const cur = store.get('auto/w')!
  store.put({ ...cur, state: 'dropped' })
  pending[0]({ ok: true, party: { paneId: 'reviewer-a', sessionId: 'a', name: 'A' }, spawned: true })
  expect(await a).toMatchObject({ ok: false, code: 'no-reviewer' })
  expect(store.get('auto/w')?.reviewer.paneId).toBe('pending:reviewer')
  expect(store.get('auto/w')?.state).toBe('dropped')
})
