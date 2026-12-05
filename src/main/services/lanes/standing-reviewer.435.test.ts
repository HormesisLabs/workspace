import { expect, it } from 'vitest'
import { standingReviewerFor, type StandingReviewerPorts } from './standing-reviewer'
import type { LaneRecord } from './schema'

// 435 S5b r3 (the agent): one in-flight standing-reviewer spawn per project; a failed spawn releases the slot.
const lane = (owner: string, project = 'p') => ({ id: `auto/${owner}`, project, base: '/repo', owner: { paneId: owner } }) as LaneRecord
function ports(spawnResults: Array<'ok' | 'fail'>) {
  let holder: string | null = null, n = 0
  const gates: Array<() => void> = []
  const p: StandingReviewerPorts & { spawns: () => number; open: () => void } = {
    holderOf: () => holder,
    live: (id) => ({ paneId: id, sessionId: id, name: id }),
    codexAvailable: () => false,
    spawn: async () => { const i = n++; await new Promise<void>((r) => gates.push(r)); return spawnResults[i] === 'fail' ? null : { paneId: `rv-${i}`, sessionId: `rv-${i}`, name: `rv-${i}` } },
    claim: (_role, party) => { holder = party.paneId },
    brief: async () => {},
    spawns: () => n,
    open: () => { for (const g of gates.splice(0)) g() },
  }
  return p
}
const ticks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

it('a failed spawn is shared by the lanes waiting on it, then released: the next delivery spawns again', async () => {
  const p = ports(['fail', 'ok'])
  const a = standingReviewerFor(lane('w-a'), p), b = standingReviewerFor(lane('w-b'), p)
  await ticks(); expect(p.spawns()).toBe(1)
  p.open()
  expect(await a).toMatchObject({ ok: false }); expect(await b).toMatchObject({ ok: false })
  const c = standingReviewerFor(lane('w-c'), p)
  await ticks(); expect(p.spawns()).toBe(2)
  p.open()
  expect(await c).toMatchObject({ ok: true, spawned: true, party: { paneId: 'rv-1' } })
})

it('different projects never share a spawn', async () => {
  const p = ports(['ok', 'ok'])
  const a = standingReviewerFor(lane('w-a', 'p1'), p), b = standingReviewerFor(lane('w-b', 'p2'), p)
  await ticks(); expect(p.spawns()).toBe(2)
  p.open()
  const [ra, rb] = await Promise.all([a, b])
  expect(ra.ok && rb.ok && ra.party.paneId !== rb.party.paneId).toBe(true)
})

it('a live standing reviewer is reused without a spawn, but never for its own lane', async () => {
  const p = ports(['ok'])
  p.claim('Reviewer · p', { paneId: 'w-self', sessionId: 's', name: 'w-self' }, 'p')
  expect(await standingReviewerFor(lane('w-other'), p)).toMatchObject({ ok: true, spawned: false, party: { paneId: 'w-self' } })
  const own = standingReviewerFor(lane('w-self'), p)
  await ticks(); expect(p.spawns()).toBe(1); p.open()
  expect(await own).toMatchObject({ ok: true, spawned: true })
})
