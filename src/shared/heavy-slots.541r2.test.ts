// 541 r2: Opus R1/S1/S2 and Sonnet R1/S1/S2 at 31c46a16, reviewed in tmp/reviews/541-r1. The probes are the reviewers'
// own (Opus probe.mjs, Sonnet sonnet-541.probe.test.ts A1/A2/D1/D2), ported verbatim in shape.
import { describe, expect, it } from 'vitest'
import { acquire, bind, createState, detachedBindingProblem, reconcile, release, type HeavyKind, type HeavyTicket, type SampledProcess } from './heavy-slots'
import type { HostProcessClass } from './host-governor'

const GB = 1024 ** 3
const host = { availableMem: 30 * GB, totalMem: 36 * GB, freeDisk: 100 * GB }
const t0 = 1_000_000
const owner = (p: string) => ({ role: p, paneId: p, title: p })
const pane = (p: string) => ({ paneId: p, tabId: 't', title: p })
const proc = (pid: number, ppid: number, cls: HostProcessClass, command: string, paneId: string | null, ageSec = 10): SampledProcess =>
  ({ pid, ppid, cls, command, owner: paneId ? pane(paneId) : null, rss: 1e8, pgid: pid, tpgid: pid, startedAt: t0 + 60_000 - ageSec * 1000 })
const fresh = () => reconcile(createState({ budget: 3 }), { procs: [], host, now: t0 }).state
const take = (s: ReturnType<typeof fresh>, kind: HeavyKind, role: string, now = t0) => acquire(s, { kind, owner: owner(role) }, now)
const ticketOf = (r: ReturnType<typeof acquire>): HeavyTicket => (r.result as { ticket: HeavyTicket }).ticket

/** Opus R1 probe: the ticket's fate over seven samples while the pane runs `procs`. 678: an unused grant now leaves the
 *  slot by going back to the front of the queue (once) instead of being reclaimed: `reclaimedAt` is when the slot was freed. */
function heldOver(kind: HeavyKind, procs: SampledProcess[]): { reclaimedAt: number | null; pid: number | null } {
  const a = take(fresh(), kind, 'A')
  let s = a.state
  const id = ticketOf(a).id
  let pid: number | null = null
  for (const sec of [30, 60, 90, 120, 150, 180, 210]) {
    const r = reconcile(s, { procs, host, now: t0 + sec * 1000 })
    s = r.state
    if (r.reclaimed.some(t => t.id === id) || r.requeued.some(t => t.id === id)) return { reclaimedAt: sec, pid }
    pid = s.granted.find(t => t.id === id)?.pid ?? null
  }
  return { reclaimedAt: null, pid }
}

describe('541 r2: a background ticket adopts its pane\'s low-CPU job and never a heavy run', () => {
  it('Opus R1: a plain python job in the pane holds the background ticket past the 120 s grace', () => {
    const procs = [proc(50, 1, 'agent', 'claude', 'A', 500), proc(51, 50, 'other', 'zsh -c python3 anaf.py', 'A', 20), proc(52, 51, 'other', 'python3 anaf.py', 'A', 19)]
    expect(heldOver('background', procs)).toEqual({ reclaimedAt: null, pid: 51 })
  })
  it('Opus R1: a node job in the pane holds it too (as before)', () => {
    const procs = [proc(50, 1, 'agent', 'claude', 'A', 500), proc(51, 50, 'node', 'node pass.js', 'A', 20)]
    expect(heldOver('background', procs)).toEqual({ reclaimedAt: null, pid: 51 })
  })
  it('an idle shell, the agent, or a job started before the ask never holds a background ticket', () => {
    const procs = [proc(50, 1, 'agent', 'claude', 'A', 500), proc(53, 50, 'other', 'zsh', 'A', 20), proc(54, 50, 'other', 'python3 old.py', 'A', 400)]
    expect(heldOver('background', procs)).toEqual({ reclaimedAt: 120, pid: null })
  })
  it('Sonnet R1 (A1): a background ticket granted first leaves the pane\'s vitest run to the vitest ticket', () => {
    let s = acquire(fresh(), { kind: 'background', owner: { role: 'x', paneId: 'p' } }, t0 + 1000).state
    s = acquire(s, { kind: 'vitest', owner: { role: 'x', paneId: 'p' } }, t0 + 2000).state
    const procs: SampledProcess[] = [
      { pid: 20, ppid: 5, cls: 'other', command: 'zsh -c npx vitest run', owner: pane('p'), startedAt: t0 + 3000 },
      { pid: 21, ppid: 20, cls: 'vitest', command: 'vitest run', owner: pane('p'), startedAt: t0 + 3000 },
    ]
    const r = reconcile(s, { host, procs, now: t0 + 10_000 })
    expect(r.state.granted.map(t => [t.kind, t.pid])).toEqual([['background', null], ['vitest', 21]])
    expect(r.violations).toEqual([])
  })
  it('the wrapper shell above a run bound by name is that run, not a violation; a second heavy run under it still is', () => {
    const s = acquire(fresh(), { kind: 'vitest', owner: { role: 'x', paneId: 'p' } }, t0 + 2000).state
    const wrapper: SampledProcess = { pid: 20, ppid: 5, cls: 'other', command: 'zsh -c npx vitest run', owner: pane('p'), startedAt: t0 + 3000 }
    const run: SampledProcess = { pid: 21, ppid: 20, cls: 'vitest', command: 'vitest run', owner: pane('p'), startedAt: t0 + 3000 }
    const one = reconcile(s, { host, procs: [wrapper, run], now: t0 + 10_000 })
    expect(one.state.granted[0].pid).toBe(21)
    expect(one.violations).toEqual([])
    const second: SampledProcess = { pid: 22, ppid: 20, cls: 'tsc', command: 'tsc --build', owner: pane('p'), startedAt: t0 + 4000 }
    const two = reconcile(s, { host, procs: [wrapper, run, second], now: t0 + 10_000 })
    expect(two.violations.map(v => v.pid)).toEqual([20])
  })
  it('Sonnet R1 (A2): the vitest ticket is never reclaimed while its vitest runs beside a background ticket', () => {
    let s = acquire(fresh(), { kind: 'background', owner: { role: 'x', paneId: 'p' } }, t0 + 1000).state
    s = acquire(s, { kind: 'vitest', owner: { role: 'x', paneId: 'p' } }, t0 + 2000).state
    const procs: SampledProcess[] = [
      { pid: 20, ppid: 5, cls: 'other', command: 'zsh -c npx vitest run', owner: pane('p'), startedAt: t0 + 3000 },
      { pid: 21, ppid: 20, cls: 'vitest', command: 'vitest run', owner: pane('p'), startedAt: t0 + 3000 },
    ]
    const gone: string[] = []
    for (let t = 10; t <= 200; t += 30) {
      const r = reconcile(s, { host, procs, now: t0 + 2000 + t * 1000 })
      s = r.state
      gone.push(...r.reclaimed.map(x => x.kind), ...r.requeued.map(x => x.kind)) // 678: unused → back in the queue, slot freed
    }
    expect(gone).toEqual(['background'])
  })
  it('a heavy tree in the pane is no background job: the ticket waits for its own (Lena ruling 1)', () => {
    const procs = [proc(50, 1, 'agent', 'claude', 'A', 500), proc(51, 50, 'other', 'zsh -c npx tsc --build', 'A', 20), proc(52, 51, 'tsc', 'tsc --build', 'A', 19)]
    expect(heldOver('background', procs)).toEqual({ reclaimedAt: 120, pid: null })
  })
})

describe('541 r2: heavy.bind takes only the run launched for the ticket', () => {
  it('Opus S1: an unowned vitest started 70 min before the ask is refused', () => {
    const a = take(fresh(), 'vitest', 'A', t0 + 600_000)
    const old = { ...proc(70, 1, 'vitest', 'node vitest run', null), startedAt: t0 - 3_600_000 }
    expect(detachedBindingProblem(a.state, ticketOf(a), 70, [old])).toMatch(/started before/)
    const mine = { ...old, startedAt: t0 + 601_000 }
    expect(detachedBindingProblem(a.state, ticketOf(a), 70, [mine])).toBeNull()
  })
  it('Opus S3 (r3): a run started while the ticket queued, 20 min before the grant, is refused; one started after the grant binds', () => {
    const held = acquire(reconcile(createState({ budget: 1 }), { procs: [], host, now: t0 }).state, { kind: 'vitest', owner: owner('B') }, t0)
    const queued = acquire(held.state, { kind: 'vitest', owner: owner('A') }, t0)
    expect(queued.result.granted).toBe(false)
    const grantAt = t0 + 20 * 60_000
    // 642: the governor samples every 30 s; a release 20 min after the last sample would find the broker stale.
    const sampledNow = { ...queued.state, memory: { ...queued.state.memory!, at: grantAt - 1000 } }
    const freed = release(sampledNow, ticketOf(held).id, grantAt)
    const mine = freed.state.granted.find(t => t.owner.role === 'A')!
    expect(mine.grantedAt).toBe(grantAt)
    const early = { ...proc(70, 1, 'vitest', 'node vitest run', null), startedAt: t0 + 60_000 }
    expect(detachedBindingProblem(freed.state, mine, 70, [early])).toMatch(/before this ticket was granted/)
    const after = { ...early, startedAt: grantAt + 1000 }
    expect(detachedBindingProblem(freed.state, mine, 70, [after])).toBeNull()
  })
  it('Sonnet S1 (D1): a root with no start time in the sample is refused', () => {
    const g = take(fresh(), 'vitest', 'mine', t0 + 1000)
    const procs: SampledProcess[] = [
      { pid: 700, ppid: 1, cls: 'node', command: 'node someone-elses-run.mjs', owner: null },
      { pid: 701, ppid: 700, cls: 'vitest', command: 'vitest run', owner: null },
    ]
    expect(detachedBindingProblem(g.state, ticketOf(g), 700, procs)).not.toBeNull()
  })
  it('Sonnet S2 (D2): a browser ticket binds automation chromium only, never Electron; background never a system process', () => {
    const b = take(fresh(), 'browser', 'm', t0 + 1000)
    const bg = take(b.state, 'background', 'm', t0 + 1000)
    const now = t0 + 2000
    const procs: SampledProcess[] = [
      { pid: 800, ppid: 1, cls: 'electron', command: '/Applications/Hormesis Workspace.app/Contents/MacOS/Hormesis Workspace', owner: null, startedAt: now },
      { pid: 801, ppid: 1, cls: 'other', command: '/usr/sbin/mds', owner: null, startedAt: t0 - 86_400_000 },
      { pid: 802, ppid: 1, cls: 'chromium', command: 'chrome --headless --remote-debugging-pipe', owner: null, startedAt: now },
      { pid: 803, ppid: 1, cls: 'other', command: 'python3 watch.py', owner: null, startedAt: now },
    ]
    expect(detachedBindingProblem(bg.state, ticketOf(b), 800, procs)).toMatch(/does not match/)
    expect(detachedBindingProblem(bg.state, ticketOf(bg), 801, procs)).toMatch(/started before/)
    expect(detachedBindingProblem(bg.state, ticketOf(b), 802, procs)).toBeNull()
    expect(detachedBindingProblem(bg.state, ticketOf(bg), 803, procs)).toBeNull()
  })
  it('642 (PM ruling 14 Nov, replaces Opus S2): a bound root that exits keeps its ticket while its orphan lives, and ends within two samples after it', () => {
    const b = take(fresh(), 'render', 'A')
    let s = bind(b.state, ticketOf(b).id, 80, t0 + 1000)
    const kid = proc(81, 80, 'chromium', 'chrome --headless --remote-debugging-pipe', null)
    s = reconcile(s, { procs: [proc(80, 1, 'node', 'node render.js', null), kid], host, now: t0 + 30_000 }).state
    expect(s.granted[0].pid).toBe(80)
    const orphan = { ...kid, ppid: 1 }
    const ends: number[] = []
    for (const sec of [60, 90, 120]) {
      const r = reconcile(s, { procs: [orphan], host, now: t0 + sec * 1000 })
      s = r.state
      if (r.reclaimed.length) ends.push(sec)
    }
    expect(ends).toEqual([])
    expect(s.granted[0]).toMatchObject({ pid: 81, missed: 0 })
    for (const sec of [150, 180, 210]) {
      const r = reconcile(s, { procs: [], host, now: t0 + sec * 1000 })
      s = r.state
      if (r.reclaimed.length) ends.push(sec)
    }
    expect(ends).toEqual([180])
  })
})
