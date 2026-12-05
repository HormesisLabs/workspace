import { describe, it, expect, vi } from 'vitest'
import { StartupScheduler, classify, viewportRank, type RestorePaneFacts, type StartupTask } from './startup-scheduler'

const QUIT = 1_800_000_000_000
const facts = (over: Partial<RestorePaneFacts> & { paneId: string }): RestorePaneFacts => ({
  tabId: 't', projectId: 'p', kind: 'claude', isActivePane: false, isActiveTab: false, isActiveProject: false, isLead: false, needsYou: false,
  lastOutputAt: 0, lastInteractionAt: 0, archived: false, ...over,
})

describe('classification (step 2: the rule)', () => {
  it.each<[string, Partial<RestorePaneFacts>, Set<string>, Pick<StartupTask, 'cls' | 'rank'>]>([
    ['the active pane is P0 even when it is idle', { isActivePane: true, isActiveTab: true, isActiveProject: true }, new Set(), { cls: 0, rank: 0 }],
    ['viewport needs-you', { needsYou: true, isLead: true }, new Set(['x']), { cls: 1, rank: 0 }],
    ['viewport working beats lead', { isLead: true, lastOutputAt: QUIT - 60_000 }, new Set(['x']), { cls: 1, rank: 1 }],
    ['viewport lead', { isLead: true }, new Set(['x']), { cls: 1, rank: 2 }],
    ['viewport idle', {}, new Set(['x']), { cls: 1, rank: 3 }],
    ['other terminal of the active tab', { isActiveTab: true, isActiveProject: true }, new Set(), { cls: 2, rank: 0 }],
    ['rest of the active project', { isActiveProject: true }, new Set(), { cls: 2, rank: 1 }],
    ['needs-you elsewhere goes first among the P3 agents', { needsYou: true }, new Set(), { cls: 3, rank: 0 }],
    ['working agent elsewhere', { lastOutputAt: QUIT - 5 * 60_000 }, new Set(), { cls: 3, rank: 1 }],
    ['an agent that went quiet 11 min before the quit is idle', { lastOutputAt: QUIT - 11 * 60_000 }, new Set(), { cls: 4, rank: 1 }],
    ['idle lead elsewhere goes before idle workers', { isLead: true }, new Set(), { cls: 4, rank: 0 }],
    ['a shell that was busy is still P4 (not an agent)', { kind: 'shell', lastOutputAt: QUIT - 1000 }, new Set(), { cls: 4, rank: 1 }],
    ['archived: metadata only, nothing to spawn', { archived: true, needsYou: true }, new Set(['x']), { cls: 5, rank: 0 }],
  ])('%s', (_name, over, viewport, want) => {
    const t = classify(facts({ paneId: 'x', ...over }), viewport, QUIT)
    expect({ cls: t.cls, rank: t.rank }).toEqual(want)
    expect(t.kind).toBe(over.archived ? 'none' : 'pty')
  })

  it('viewport order: needs-you → working → lead → idle', () => {
    expect(viewportRank({ needsYou: true, isLead: false, lastOutputAt: QUIT }, QUIT)).toBe('needs-you')
    expect(viewportRank({ needsYou: false, isLead: true, lastOutputAt: QUIT - 1000 }, QUIT)).toBe('working')
    expect(viewportRank({ needsYou: false, isLead: true, lastOutputAt: 0 }, QUIT)).toBe('lead')
    expect(viewportRank({ needsYou: false, isLead: false, lastOutputAt: 0 }, QUIT)).toBe('idle')
  })
})

describe('the queue (step 3)', () => {
  const task = (id: string, cls: StartupTask['cls'], rank = 0, recency = 0, kind: StartupTask['kind'] = 'pty'): StartupTask => ({ id, cls, rank, recency, kind })

  it('runs by class, then rank, then recency; at most 2 PTY spawns in flight; a lower class never takes a slot a higher one is waiting for', () => {
    vi.useFakeTimers()
    const s = new StartupScheduler({ pty: 2, read: 4 }, () => Date.now())
    const started: string[] = []
    const add = (t: StartupTask) => s.add(t, () => { started.push(t.id) })
    add(task('idle-a', 4, 1, 10)); add(task('idle-b', 4, 1, 20)); add(task('lead', 4, 0)); add(task('vp-idle', 1, 3)); add(task('vp-needs', 1, 0)); add(task('active', 0)); add(task('split', 2)); add(task('working', 3))
    expect(started).toEqual([]) // one tick: the batch is ordered before anything starts
    s.flush()
    expect(started).toEqual(['active', 'vp-needs'])
    expect(s.inFlightIds()).toEqual(['active', 'vp-needs'])
    s.settle('active')
    expect(started).toEqual(['active', 'vp-needs', 'vp-idle'])
    s.settle('vp-needs'); s.settle('vp-idle')
    expect(started.slice(3)).toEqual(['split', 'working'])
    s.settle('split'); s.settle('working')
    expect(started.slice(5)).toEqual(['lead', 'idle-b'])
    s.settle('lead'); s.settle('idle-b')
    expect(started.slice(7)).toEqual(['idle-a'])
    expect(s.pending()).toEqual([])
    vi.useRealTimers()
  })

  it('a clicked pane jumps the queue and runs past the cap; reprioritising moves viewport panes into P1', () => {
    vi.useFakeTimers()
    const s = new StartupScheduler({ pty: 2, read: 4 }, () => Date.now())
    const started: string[] = []
    for (const t of [task('a', 0), task('b', 1), task('c', 4), task('d', 4), task('e', 4)]) s.add(t, () => { started.push(t.id) })
    s.flush()
    expect(started).toEqual(['a', 'b'])
    expect(s.focus('e')).toBe(true)
    expect(started).toEqual(['a', 'b', 'e'])
    expect(s.usage().pty).toBe(3)
    expect(s.focus('zzz')).toBe(false)
    s.reprioritize([{ id: 'd', rank: 0 }])
    s.flush()
    expect(s.pending().map((t) => t.id)).toEqual(['d', 'c'])
    s.settle('a') // b and the promoted e still hold both slots
    expect(started.at(-1)).toBe('e')
    s.settle('e')
    expect(started.at(-1)).toBe('d')
    vi.useRealTimers()
  })

  it('reads have their own cap of 4 and do not wait for PTY classes; cap-free tasks run at once', () => {
    vi.useFakeTimers()
    const s = new StartupScheduler({ pty: 2, read: 4 }, () => Date.now())
    const started: string[] = []
    for (let i = 0; i < 6; i++) s.add(task(`r${i}`, 4, 0, 0, 'read'), () => { started.push(`r${i}`) })
    s.add(task('meta', 5, 0, 0, 'none'), () => { started.push('meta') })
    s.add(task('p', 0), () => { started.push('p') })
    s.flush()
    expect(started.filter((x) => x.startsWith('r'))).toHaveLength(4)
    expect(started).toContain('meta'); expect(started).toContain('p')
    expect(s.usage()).toEqual({ pty: 1, read: 4 })
    s.settle('r0')
    expect(started.filter((x) => x.startsWith('r'))).toHaveLength(5)
    vi.useRealTimers()
  })

  it('a task that never settles frees its slot on the timeout; a throwing run frees it at once; settle is idempotent', () => {
    vi.useFakeTimers()
    const s = new StartupScheduler({ pty: 1, read: 4 }, () => Date.now(), 1000)
    const started: string[] = []
    s.add(task('stuck', 0), () => { started.push('stuck') })
    s.add(task('boom', 1), () => { started.push('boom'); throw new Error('spawn failed') })
    s.add(task('next', 2), () => { started.push('next') })
    s.flush()
    expect(started).toEqual(['stuck'])
    vi.advanceTimersByTime(1000)
    expect(started).toEqual(['stuck', 'boom', 'next'])
    expect(s.settle('stuck')).toBe(false)
    expect(s.timeline().map((e) => e.event)).toContain('timeout')
    vi.useRealTimers()
  })

  it('background waits for P0–P3 to drain and ≥ min ms, and never past max ms', async () => {
    vi.useFakeTimers()
    const s = new StartupScheduler({ pty: 2, read: 4 }, () => Date.now(), 60_000)
    s.add(task('a', 0), () => {}); s.add(task('idle', 4), () => {})
    s.flush()
    let released = false
    void s.whenSettled(5000, 30_000).then(() => { released = true })
    await vi.advanceTimersByTimeAsync(5000)
    expect(released).toBe(false) // 'a' still in flight
    s.settle('a')
    await vi.advanceTimersByTimeAsync(0)
    expect(released).toBe(true) // P4 'idle' still in flight does not hold background work
    const s2 = new StartupScheduler({ pty: 2, read: 4 }, () => Date.now(), 60_000)
    s2.add(task('never', 0), () => {})
    s2.flush()
    let r2 = false
    void s2.whenSettled(5000, 30_000).then(() => { r2 = true })
    await vi.advanceTimersByTimeAsync(29_999); expect(r2).toBe(false)
    await vi.advanceTimersByTimeAsync(1); expect(r2).toBe(true)
    vi.useRealTimers()
  })

  it('a task that settles synchronously inside its own run never double-starts, and the accounting stays exact (review fix)', () => {
    vi.useFakeTimers()
    const s = new StartupScheduler({ pty: 2, read: 4 }, () => Date.now())
    const runs: Record<string, number> = {}
    const sync = (id: string, cls: StartupTask['cls']) => s.add(task(id, cls), () => { runs[id] = (runs[id] ?? 0) + 1; s.settle(id) })
    const live = (id: string, cls: StartupTask['cls']) => s.add(task(id, cls), () => { runs[id] = (runs[id] ?? 0) + 1 })
    // the agent's probe: A settles inside run, B settles inside run, C stays live.
    sync('A', 2); sync('B', 4); live('C', 4)
    s.flush()
    expect(runs).toEqual({ A: 1, B: 1, C: 1 })
    expect(s.inFlightIds()).toEqual(['C']); expect(s.usage().pty).toBe(1)
    s.settle('C')
    expect(s.usage().pty).toBe(0); expect(s.inFlightIds()).toEqual([])
    // Real-shaped tail: six shells / suspended agents (sync) then a live agent; later adds get both slots.
    for (let i = 0; i < 6; i++) sync(`S${i}`, 4)
    live('AG', 4)
    s.flush()
    expect(Object.values(runs).every((n) => n === 1)).toBe(true)
    expect(s.timeline().filter((e) => e.event === 'started').map((e) => e.id)).toEqual(['A', 'B', 'C', 'S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'AG'])
    expect(s.usage().pty).toBe(1); expect(s.inFlightIds()).toEqual(['AG'])
    expect(s.settle('AG')).toBe(true)
    expect(s.usage().pty).toBe(0)
    live('X', 4); live('Y', 4); live('Z', 4)
    s.flush()
    expect(s.inFlightIds()).toEqual(['X', 'Y']) // two slots, not one
    expect(s.usage().pty).toBe(2)
    // A settle that arrives from inside a run while the pump is mid-pass still counts once.
    let nested = 0
    const t = new StartupScheduler({ pty: 1, read: 4 }, () => Date.now())
    t.add(task('outer', 0), () => { nested++; t.settle('outer') })
    t.add(task('next', 1), () => { nested++ })
    t.flush()
    expect(nested).toBe(2); expect(t.usage().pty).toBe(1); expect(t.inFlightIds()).toEqual(['next'])
    vi.useRealTimers()
  })

  it('50 fake panes restore in class order with ≤ 2 spawns in flight at every step and nothing dropped', () => {
    vi.useFakeTimers()
    const s = new StartupScheduler({ pty: 2, read: 4 }, () => Date.now())
    const order: string[] = []
    let maxInFlight = 0
    const panes: StartupTask[] = []
    for (let i = 0; i < 50; i++) panes.push(task(`p${i}`, (i === 7 ? 0 : i < 12 ? 1 : i < 20 ? 2 : i < 30 ? 3 : 4) as StartupTask['cls'], i % 4, 1000 - i))
    const runs = new Map<string, number>()
    for (const p of panes.sort(() => Math.random() - 0.5)) s.add(p, () => {
      runs.set(p.id, (runs.get(p.id) ?? 0) + 1); order.push(p.id); maxInFlight = Math.max(maxInFlight, s.usage().pty)
      if (Number(p.id.slice(1)) % 3 === 0) s.settle(p.id) // every third pane is a shell: settles inside its own run
    })
    s.flush()
    while (s.inFlightIds().length) s.settle(s.inFlightIds()[0])
    expect(order).toHaveLength(50)
    expect([...runs.values()].every((n) => n === 1)).toBe(true)
    expect(s.usage()).toEqual({ pty: 0, read: 0 })
    expect(maxInFlight).toBe(2)
    const clsOf = (id: string) => panes.find((p) => p.id === id)!.cls
    for (let i = 1; i < order.length; i++) expect(clsOf(order[i])).toBeGreaterThanOrEqual(clsOf(order[i - 1]))
    expect(order[0]).toBe('p7')
    vi.useRealTimers()
  })
})

import { restoreSignals } from './startup-scheduler'
describe('restore signals from persisted records', () => {
  const NOW = 1_800_000_000_000
  const i = (id: string, target: string, over: Record<string, unknown> = {}) => ({ id, at: NOW - 60_000, kind: 'delegation', status: 'delivered', target: { paneId: target }, source: { paneId: 'lead' }, ...over })
  it('an unanswered handoff within 3 days marks its target; a reply, a failure, a withdrawal or an old one does not', () => {
    const s = restoreSignals([
      i('a', 'p1'),
      i('b', 'p2'), { ...i('b-reply', 'lead', { kind: 'reply', replyTo: 'b', source: { paneId: 'p2' } }) },
      i('c', 'p3', { status: 'failed' }),
      i('w', 'p6', { status: 'withdrawn' }), // 524: taken back before it reached p6
      i('d', 'p4', { at: NOW - 4 * 24 * 3600_000 }),
      i('e', 'p5', { target: {} }),
    ], [], NOW)
    expect([...s.needsYou]).toEqual(['p1'])
    expect(s.delegatedBy?.has('p6')).toBe(false)
  })
  it('an open graph node marks its pane; finished runs do not', () => {
    const s = restoreSignals([], [
      { finished: false, nodes: [{ state: 'running', paneId: 'w1' }, { state: 'passed', paneId: 'w2' }, { state: 'awaiting-verify', paneId: 'w3' }, { state: 'pending' }] },
      { finished: true, nodes: [{ state: 'running', paneId: 'old' }] },
    ], NOW)
    expect([...s.graphOpen].sort()).toEqual(['w1', 'w3'])
  })
})
