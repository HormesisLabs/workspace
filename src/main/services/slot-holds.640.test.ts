import { describe, expect, it } from 'vitest'
import { describeSlotHolds, type SlotHoldRow } from './slot-holds'
import { CapacityStopTeller, capacityStopNote } from './capacity-stop-lead'
import { releasedClaims } from './agent-graph/scheduled-pane-lifecycle'

/** 640: the words and bookkeeping around "slots held by agents doing nothing" (founder, 14 Nov). */

const NOW = 1_794_640_000_000
const MIN = 60_000
const row = (o: Partial<SlotHoldRow> & { sessionId: string }): SlotHoldRow => ({ name: o.sessionId, state: 'idle', visible: false, suspended: false, idleMs: 5 * MIN, ...o })

describe('640: workspace.heavy.status says why each live slot is held', () => {
  it('names every live slot, lists stopped agents apart (no slot), counts reasons', () => {
    const holds = describeSlotHolds([
      row({ sessionId: 'w', state: 'working' }),
      row({ sessionId: 'b', state: 'blocked' }),
      row({ sessionId: 'v', visible: true }),
      row({ sessionId: 'k', idleMs: 90 * MIN }),
      row({ sessionId: 'u', idleMs: 10 * MIN }),
      row({ sessionId: 'x', idleMs: 90 * MIN }),
      row({ sessionId: 's', state: 'blocked', stop: { kind: 'usage', at: NOW - 3 * 60 * MIN } }),
      row({ sessionId: 'l', state: 'blocked', stop: { kind: 'login', at: NOW - 60 * MIN } }),
      row({ sessionId: 'z', suspended: true }),
    ], new Map([['k', { at: NOW - 2 * MIN, keeps: ['pending-messages: 5 messages not yet delivered to it', 'open-lane: owes the next move on lane L as integrator (passed)'] }]]),
    { budget: 40, idleSuspendMinutes: 30, queued: 2, now: NOW })
    expect(holds.live).toBe(6)
    expect(holds.queued).toBe(2)
    expect(holds.stopped.map((s) => s.name)).toEqual(['s', 'l'])
    expect(holds.stopped[0].why).toMatch(/usage limit since .*holds no slot/)
    expect(holds.stopped[1].why).toMatch(/sign-in prompt/)
    const why = Object.fromEntries(holds.held.map((h) => [h.name, h.why]))
    expect(why.w).toBe('working on a turn')
    expect(why.b).toMatch(/blocked at a prompt/)
    expect(why.v).toBe('on screen')
    expect(why.k).toMatch(/kept \(checked 2 min ago\): pending-messages: 5 messages/)
    expect(why.u).toBe('idle 10 min: next to sleep for a waiting agent') // 709: 2 queued, so the row quotes the queue's 5 min rule, not the 30 min timer
    expect(why.x).toMatch(/not yet checked/)
    expect(holds.byReason).toMatchObject({ working: 1, blocked: 1, 'on-screen': 1, 'kept:pending-messages': 1, 'idle-under-timer': 1, 'idle-unchecked': 1 })
  })
})

describe('640: the lead of a stopped agent is told once per stop', () => {
  it('due once per (pane, stop); a new stop or a pane that came back and stopped again is due again', () => {
    const t = new CapacityStopTeller()
    expect(t.due([{ paneId: 'a', at: 1 }, { paneId: 'b', at: 1 }])).toEqual(['a', 'b'])
    t.noteTold('a', 1)
    expect(t.due([{ paneId: 'a', at: 1 }, { paneId: 'b', at: 1 }])).toEqual(['b'])
    t.noteTold('b', 1)
    expect(t.due([{ paneId: 'a', at: 2 }, { paneId: 'b', at: 1 }])).toEqual(['a'])
    // b recovered (gone from the list), then stopped at the same instant record again: told again.
    expect(t.due([])).toEqual([])
    expect(t.due([{ paneId: 'b', at: 1 }])).toEqual(['b'])
  })

  it('the note names the stop, the waiting messages and both remedies, on one plain line', () => {
    const usage = capacityStopNote({ paneId: 'p-1', name: 'Nora N. (2) — Builder', kind: 'usage', account: 'Claude MAX2', text: "You've hit your weekly limit · resets Nov 17 at 9pm (Europe/Bucharest)", pending: 4 })
    expect(usage).toMatch(/^Nora N\. \(2\) — Builder stopped at its usage limit on Claude MAX2 \("You've hit your weekly limit/)
    expect(usage).toMatch(/no longer holds a live slot\. Its 4 waiting messages stay queued and go when it resumes\./)
    expect(usage).toContain("workspace.agents.switchAccount({ paneId: 'p-1'")
    expect(usage).toContain("workspace.agents.archive({ paneIds: ['p-1'], keepUndelivered: true, dryRun: false })")
    expect(usage).not.toMatch(/[\n\r@]/)
    const login = capacityStopNote({ paneId: 'p-2', name: 'Daniel X. (2)', kind: 'login', account: null, text: 'Please run /login · API Error: 403 user@example', pending: 0 })
    expect(login).toMatch(/stopped at a sign-in prompt \("Please run \/login/)
    expect(login).toMatch(/Signing in is the human's/)
    expect(login).not.toContain('waiting message')
    expect(login).not.toContain('@')
  })
})

describe("640: a scheduled run that failed before 640 recorded no reason, and still releases its panes (446)", () => {
  const record = (finished: { ok: boolean; at: number; reason?: string }) => ({
    runId: 'r_old', scheduled: true, startedAt: NOW - 60 * MIN, finished,
    nodes: { capture: { paneId: 'pane-1', sessionId: 'pty-1', state: 'failed' } },
  })
  it('ok:false with no reason reads failed; completed and stopped-by-success are not released', () => {
    expect(releasedClaims(record({ ok: false, at: NOW }))).toHaveLength(1)
    expect(releasedClaims(record({ ok: false, at: NOW, reason: 'failed' }))).toHaveLength(1)
    expect(releasedClaims(record({ ok: false, at: NOW, reason: 'stopped' }))).toHaveLength(0)
    expect(releasedClaims(record({ ok: true, at: NOW, reason: 'completed' }))).toHaveLength(0)
  })
})
