import { describe, expect, it, vi } from 'vitest'
import { briefOutcome } from './events'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import { reviewerStartBudget } from './review-policy'
import { leadLine, mustWake } from './lead-events'
import { parseLaneRecord } from './store'

const party = (paneId: string) => ({ paneId, sessionId: paneId, name: paneId })
function rig(extra: Partial<LaneServicePorts> = {}, tier: 1 | 2 = 1) {
  const store = new MemoryLaneStore()
  let now = 100
  const emit = vi.fn()
  const ports = { store, now: () => now, pane: (id: string) => ({ ...party(id), projectId: 'p', lastOutputAt: null }),
    brief: async () => briefOutcome({ typed: false, submitted: false, method: 'hook' }),
    crossModelReviewer: async () => ({ ok: true, party: party('cross'), spawned: false }),
    fileExists: () => true, sha256: async () => 'a'.repeat(64),
    runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
    escalate: vi.fn(), inbox: vi.fn(), log: { info() {}, warn() {} },
    leadBus: { emit }, ...extra } as unknown as LaneServicePorts
  const svc = new LaneService(ports)
  return { svc, store, emit, ports, advance: (ms: number) => { now += ms },
    async deliver(gate = '', beforeDelivery?: () => void) {
      await svc.create({ id: '562/test', title: 'test', owner: 'owner', reviewer: 'reviewer', integrator: 'lead', base: '/base', brief: '/brief', tier, gate }, 'lead')
      beforeDelivery?.()
      await svc.deliver('562/test', { patch: '/patch', sha: 'a'.repeat(64), report: '/report' }, 'owner')
      await new Promise(resolve => setTimeout(resolve, 0))
    },
    lane: () => store.get('562/test')!,
  }
}

describe('562 reviewer delivery cannot replace review', () => {
  it('counts a hook receipt as delivered', () => {
    expect(briefOutcome({ typed: false, submitted: false, method: 'hook' }).status).toBe('delivered')
    expect(briefOutcome({ typed: false, submitted: false, method: 'raw' }).status).toBe('failed')
    expect(briefOutcome({ typed: false, submitted: false, method: 'raw', retained: true }).status).toBe('parked')
  })
  it.each(['', 'test'])('keeps the hook-reached reviewer assigned until its verdict (gate %s)', async gate => {
    const r = rig(); await r.deliver(gate)
    expect(r.lane().state).not.toBe('passed')
    expect(r.lane().reviewer.paneId).toBe('reviewer')
    r.advance(reviewerStartBudget(1) + 1); r.svc.tick()
    expect(r.emit.mock.calls.some(c => c[1] === 'review-unavailable')).toBe(false)
    expect(await r.svc.review('562/test', { verdict: 'PASS', reviewPath: '/review' }, 'reviewer')).toMatchObject({ ok: true, lane: { state: 'passed' } })
  })
  it.each(['failed', 'parked', 'throw', 'gone'])('keeps %s delivery reviewing and tells the lead once after the start budget', async status => {
    const r = rig({ brief: async (_p, _t, kind) => {
      if (kind !== 'delivered') return { status: 'delivered', detail: '' }
      if (status === 'throw') throw new Error('delivery failed')
      return { status: status === 'parked' ? 'parked' : 'failed', detail: 'unreachable' }
    } })
    await r.deliver('', () => {
      if (status === 'gone') r.ports.pane = id => id === 'reviewer' ? null : ({ ...party(id), projectId: 'p', lastOutputAt: null })
    })
    expect(r.lane().state).toBe('reviewing')
    r.svc.tick()
    expect(r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')).toHaveLength(0)
    r.advance(reviewerStartBudget(1) + 1); r.svc.tick()
    r.advance(60_000); r.svc.tick()
    expect(r.lane().state).toBe('reviewing')
    expect(r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')).toHaveLength(1)
    expect(r.lane().reviewer.paneId).toBe('reviewer')
  })
  it('cannot waive one T2 reviewer when the other passes', async () => {
    const r = rig({ brief: async (p) => ({ status: p.paneId === 'cross' ? 'failed' : 'delivered', detail: '' }) }, 2)
    await r.deliver('test')
    await r.svc.review('562/test', { verdict: 'PASS', reviewPath: '/review' }, 'reviewer')
    expect(r.lane().state).toBe('reviewing')
    expect(r.lane().additionalReviewer?.paneId).toBe('cross')
  })
  it('does not escalate for a long gate before reviewer briefing starts', async () => {
    const r = rig({ runGate: () => new Promise(() => {}) })
    await r.deliver('test')
    r.advance(120_000); r.svc.tick()
    expect(r.lane().state).toBe('delivered')
    expect(r.lane().reviewStart).toBeNull()
    expect(r.emit.mock.calls.some(c => c[1] === 'review-unavailable')).toBe(false)
  })
  it('does not count sleep against the reviewer start budget', async () => {
    const r = rig({ brief: async () => ({ status: 'failed', detail: 'gone' }), asleep: () => 120_000 })
    await r.deliver('test')
    r.advance(120_000 + reviewerStartBudget(1) - 1); r.svc.tick()
    expect(r.emit.mock.calls.some(c => c[1] === 'review-unavailable')).toBe(false)
    r.advance(1); r.svc.tick()
    expect(r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')).toHaveLength(1)
  })
  it('preserves the once-only notice across a store reload, and routes a decision that wakes the lead', async () => {
    const r = rig({ brief: async () => ({ status: 'failed', detail: 'gone' }) })
    await r.deliver('test')
    r.advance(reviewerStartBudget(1)); r.svc.tick()
    r.store.put(parseLaneRecord(JSON.stringify(r.lane()))!)
    const restarted = new LaneService(r.ports)
    r.advance(60_000); restarted.tick()
    expect(r.emit.mock.calls.filter(c => c[1] === 'review-unavailable')).toHaveLength(1)
    expect(leadLine(r.lane(), 'review-unavailable')).toBe('562/test: reviewer unavailable: workspace.lanes.assignReviewer({ id, paneId, slot: "primary" })')
    expect(mustWake(r.lane(), 'review-unavailable')).toBe(true)
  })
  it('accepts a late hook receipt after timeout without waiving the reviewer', async () => {
    vi.useFakeTimers()
    try {
      let finish!: (value: ReturnType<typeof briefOutcome>) => void
      const pending = new Promise<ReturnType<typeof briefOutcome>>(resolve => { finish = resolve })
      const r = rig({ brief: async (_p, _t, kind) => kind === 'delivered' ? pending : { status: 'delivered', detail: '' } })
      const delivery = r.deliver()
      await vi.advanceTimersByTimeAsync(reviewerStartBudget(1) + 1)
      await delivery
      r.advance(reviewerStartBudget(1)); r.svc.tick()
      expect(r.lane().state).toBe('reviewing')
      finish(briefOutcome({ method: 'hook', typed: false, submitted: false }))
      await vi.advanceTimersByTimeAsync(0)
      expect(r.lane().reviewStart?.reached).toEqual(['reviewer'])
      expect(await r.svc.review('562/test', { verdict: 'PASS', reviewPath: '/late' }, 'reviewer')).toMatchObject({ ok: true, lane: { state: 'passed' } })
    } finally { vi.useRealTimers() }
  })
})
