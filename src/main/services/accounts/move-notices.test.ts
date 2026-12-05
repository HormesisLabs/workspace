import { describe, it, expect } from 'vitest'
import { GROUP_MAX_MS, GROUP_QUIET_MS, MoveAnnouncer, groupedMoveToasts, type MoveEvent, type MoveToast } from './move-notices'

// 263: the batch announcer over a fake clock.
function rig() {
  let now = 0
  const timers: Array<{ at: number; fn: () => void; id: number }> = []
  let seq = 0
  const toasts: MoveToast[] = []
  const pending: Array<{ paneId: string; batchId?: string }> = []
  const a = new MoveAnnouncer({
    toast: (t) => toasts.push(t),
    setTimer: (fn, ms) => { const id = ++seq; timers.push({ at: now + ms, fn, id }); return id },
    clearTimer: (h) => { const i = timers.findIndex((t) => t.id === h); if (i >= 0) timers.splice(i, 1) },
    now: () => now,
  })
  a.setPendingSource(() => pending)
  const advance = (ms: number) => {
    now += ms
    for (const t of [...timers].sort((x, y) => x.at - y.at)) if (t.at <= now && timers.includes(t)) { timers.splice(timers.indexOf(t), 1); t.fn() }
  }
  return { a, toasts, advance, pending, timers }
}
const moved = (i: number, o: { to?: string; armed?: boolean; batchId?: string } = {}): MoveEvent => ({ kind: 'moved', paneId: `p${i}`, title: `Agent ${i}`, toId: (o.to ?? 'MAX2').toLowerCase(), toLabel: o.to ?? 'MAX2', armed: o.armed ?? false, batchId: o.batchId })
const notice = (i: number): MoveToast => ({ severity: 'warn', title: `Agent ${i} couldn't move: x`, ttlMs: 0, attentionKey: `move-dropped:p${i}:max2` })
const drop = (i: number, reason = 'x', batchId?: string): MoveEvent => ({ kind: 'dropped', paneId: `p${i}`, title: `Agent ${i}`, toId: 'max2', toLabel: 'MAX2', reason, notice: notice(i), batchId })

describe('MoveAnnouncer: loose moves (no batch)', () => {
  it('moves within the quiet window are one toast per target account', () => {
    const { a, toasts, advance } = rig()
    for (let i = 1; i <= 5; i++) { a.add(moved(i, { armed: i === 2 })); advance(500) }
    a.add(moved(6, { to: 'Work' }))
    expect(toasts).toEqual([])
    advance(GROUP_QUIET_MS)
    expect(toasts.map((t) => t.title)).toEqual(['Moved 5 agents to MAX2 · 1 will re-arm background work', 'Agent 6 moved to Work'])
    expect(toasts[0].detail).toBe('Agent 1, Agent 2, Agent 3 and 2 more. Each pane\'s history has the details.')
  })

  it('a steady trickle is never held longer than GROUP_MAX_MS', () => {
    const { a, toasts, advance } = rig()
    for (let t = 0; t < GROUP_MAX_MS + 5_000; t += 1_000) { a.add(moved(t)); advance(1_000) }
    expect(toasts.length).toBeGreaterThanOrEqual(1)
    expect(toasts[0].title).toMatch(/^Moved 1[45] agents to MAX2$/)
  })

  it('P1-2: a drop followed by a successful retry announces only the move (one outcome per agent, across kinds)', () => {
    const { a, toasts, advance } = rig()
    a.add(drop(77))
    advance(500)
    a.add(moved(77))
    advance(GROUP_QUIET_MS)
    expect(toasts.map((t) => t.title)).toEqual(['Agent 77 moved to MAX2'])
  })

  it('no duplicate notices: a pane that drops, is retried and drops again is one entry', () => {
    expect(groupedMoveToasts([drop(1), drop(1)])).toEqual([notice(1)])
    const two = groupedMoveToasts([drop(1), drop(2), drop(1)])
    expect(two).toHaveLength(1)
    expect(two[0]).toMatchObject({ title: "2 agents couldn't move to MAX2", ttlMs: 0, attentionKey: 'move-dropped-batch:max2', actions: [{ label: 'Retry all when idle', action: 'move-when-idle:retry-all:max2' }] })
  })

  it('expired moves group the same way; headlines carry no arrows (§16.4)', () => {
    const exp = (i: number): MoveEvent => ({ kind: 'expired', paneId: `p${i}`, title: `Agent ${i}`, toId: 'max2', toLabel: 'MAX2' })
    const out = groupedMoveToasts([exp(1), exp(2), moved(3)])
    expect(out.map((t) => t.title)).toEqual(['Agent 3 moved to MAX2', "2 agents couldn't move to MAX2: never idle in time"])
    for (const t of out) expect(`${t.title} ${t.detail ?? ''}`).not.toMatch(/[⇄→←]/)
  })
})

describe('MoveAnnouncer: explicit batches ("Move all")', () => {
  it('P1-3: a batch opened after a loose event (its timer already scheduled) shows nothing of the batch before release', () => {
    const { a, toasts, advance } = rig()
    a.add(moved(99, { to: 'Work' })) // loose, timer armed
    const b = a.openBatch('b1')
    b.member('p1'); a.add(moved(1, { batchId: 'b1' }))
    advance(GROUP_QUIET_MS * 5) // the loose timer fires; the batch must not
    expect(toasts.map((t) => t.title)).toEqual(['Agent 99 moved to Work'])
    b.member('p2'); a.add(moved(2, { batchId: 'b1' }))
    b.release()
    expect(toasts.map((t) => t.title)).toEqual(['Agent 99 moved to Work', 'Moved 2 agents to MAX2'])
    advance(GROUP_QUIET_MS * 5)
    expect(toasts).toHaveLength(2)
  })

  it('P1-3: members that reach idle hours apart keep the batch: ONE summary, then in-place updates (no new toast)', () => {
    const { a, toasts, advance, pending } = rig()
    const b = a.openBatch('b2')
    for (let i = 1; i <= 4; i++) b.member(`p${i}`)
    a.add(moved(1, { batchId: 'b2' }))
    pending.push({ paneId: 'p2', batchId: 'b2' }, { paneId: 'p3', batchId: 'b2' }, { paneId: 'p4', batchId: 'b2' })
    b.release()
    expect(toasts).toEqual([expect.objectContaining({ title: 'Moved 1 of 4 agents to MAX2 · 3 waiting for their idle moment', attentionKey: 'move-batch:b2' })])
    advance(60 * 60_000)
    pending.splice(0, 1); a.add(moved(2, { batchId: 'b2', armed: true }))
    advance(3 * 60 * 60_000)
    pending.splice(0, 1); a.add(moved(3, { batchId: 'b2' }))
    pending.splice(0, 1); a.add(moved(4, { batchId: 'b2' }))
    // Every later change is an update of the same summary, never a new toast.
    expect(toasts.slice(1).every((t) => t.updateOnly === true && t.attentionKey === 'move-batch:b2')).toBe(true)
    expect(toasts.at(-1)?.title).toBe('Moved 4 agents to MAX2 · 1 will re-arm background work')
    expect(a.isOpen('b2')).toBe(false)
  })

  it('a member that moved silently (asleep) or was re-queued elsewhere is not "waiting" at release', () => {
    const { a, toasts, pending } = rig()
    const b = a.openBatch('b3')
    b.member('p1'); b.member('p2'); b.member('p3')
    a.add(moved(1, { batchId: 'b3' }))
    pending.push({ paneId: 'p3', batchId: 'other' }) // p2 moved silently (not pending); p3 now belongs to another batch
    b.release()
    expect(toasts.map((t) => t.title)).toEqual(['Agent 1 moved to MAX2'])
    expect(a.isOpen('b3')).toBe(false)
  })

  it('failures in a batch are shown once each, grouped; later failures group over the quiet window; a summary appears once something moved', () => {
    const { a, toasts, pending, advance } = rig()
    const b = a.openBatch('b4')
    for (let i = 1; i <= 5; i++) b.member(`p${i}`)
    a.add(drop(1, 'gone', 'b4')); a.add(drop(2, 'gone', 'b4'))
    pending.push({ paneId: 'p3', batchId: 'b4' }, { paneId: 'p4', batchId: 'b4' }, { paneId: 'p5', batchId: 'b4' })
    b.release()
    expect(toasts.map((t) => t.title)).toEqual(["2 agents couldn't move to MAX2"])
    // Two more fail a minute later, a moment apart: one grouped notice, not two.
    advance(60_000)
    pending.splice(0, 2); a.add(drop(3, 'gone', 'b4')); advance(300); a.add(drop(4, 'gone', 'b4'))
    expect(toasts).toHaveLength(1)
    advance(GROUP_QUIET_MS)
    expect(toasts.map((t) => t.title)).toEqual(["2 agents couldn't move to MAX2", "2 agents couldn't move to MAX2"])
    pending.length = 0
    a.add(moved(5, { batchId: 'b4' }))
    expect(toasts.slice(2).map((t) => [t.title, t.updateOnly ?? false])).toEqual([["Moved 1 of 5 agents to MAX2 · 4 couldn't move", false]])
    expect(a.isOpen('b4')).toBe(false)
  })

  it('A-r3: a member whose attempt already FAILED stays in the batch on leave() and its failure is announced', () => {
    const { a, toasts } = rig()
    const b = a.openBatch('b6')
    b.member('p1'); a.add(drop(1, 'no transcript', 'b6')); b.leave('p1')
    b.member('p2'); a.add(drop(2, 'no transcript', 'b6')); b.leave('p2')
    b.member('p3'); b.leave('p3') // never attempted (refused before queueing): not a member
    b.release()
    expect(toasts.map((t) => t.title)).toEqual(["2 agents couldn't move to MAX2"])
    expect(a.isOpen('b6')).toBe(false)
  })

  it('A-r3: a successful retry elsewhere supersedes an UNANNOUNCED failure held by a batch (no resurrection on flush)', () => {
    const { a, toasts, pending, advance } = rig()
    const b = a.openBatch('b7')
    b.member('p1'); b.member('p2')
    pending.push({ paneId: 'p1', batchId: 'b7' }, { paneId: 'p2', batchId: 'b7' })
    b.release()
    pending.splice(0, 1)
    a.add(drop(1, 'temporary', 'b7')) // failure buffered behind the batch's quiet window
    a.add(moved(1)) // the retry lands (loose)
    advance(GROUP_QUIET_MS * 3)
    expect(toasts.map((t) => t.title)).toEqual(['Agent 1 moved to MAX2'])
    pending.length = 0
    a.add(moved(2, { batchId: 'b7' }))
    expect(toasts.map((t) => t.title)).toEqual(['Agent 1 moved to MAX2', 'Agent 2 moved to MAX2'])
  })

  it('A-r3: a failure ALREADY announced is not taken back by a later success (the host resolves that notice)', () => {
    const { a, toasts, pending } = rig()
    const b = a.openBatch('b8')
    b.member('p1'); b.member('p2')
    a.add(drop(1, 'gone', 'b8'))
    pending.push({ paneId: 'p2', batchId: 'b8' })
    b.release()
    expect(toasts.map((t) => t.title)).toEqual(["Agent 1 couldn't move: x"])
    a.add(moved(1))
    pending.length = 0
    a.add(moved(2, { batchId: 'b8' }))
    expect(a.isOpen('b8')).toBe(false)
  })

  it('cancelled members complete the batch without a toast of their own', () => {
    const { a, toasts, pending } = rig()
    const b = a.openBatch('b5')
    b.member('p1'); b.member('p2')
    a.add(moved(1, { batchId: 'b5' }))
    pending.push({ paneId: 'p2', batchId: 'b5' })
    b.release()
    pending.length = 0
    a.add({ kind: 'cancelled', paneId: 'p2', toId: 'max2', batchId: 'b5' })
    expect(toasts.map((t) => t.title)).toEqual(['Moved 1 of 2 agents to MAX2 · 1 waiting for their idle moment', 'Moved 1 of 2 agents to MAX2'])
    expect(a.isOpen('b5')).toBe(false)
  })
})
