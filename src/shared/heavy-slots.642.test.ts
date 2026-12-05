/**
 * 642 (14 Nov kernel panic): a heavy ticket follows its whole run, and heavy grants close on the memory admission
 * gate. The process shapes are BirdBite's e2e runs of that morning (tmp/rc-20261114b/e2e/PROGRESS.md):
 *  - container-348: `zsh -c` (run_in_background) → `python3 tools/hold.py` → `bash run_r1.sh` → a smoke Playwright run,
 *    then the matrix. The ticket adopted the smoke's Playwright by name and was reclaimed when it ended (173 s);
 *  - container-352: taken for the matrix already running; it adopted a short-lived child and lapsed after 82 s;
 *  - container-358 / r1 at 07:21Z: a detached holder outside the pane; heavy.bind refused it ("does not match ticket
 *    kind container") and refused the `bash` root ("cannot bind an agent or idle shell").
 * Only APIs the base already had are used, so this file runs RED on 33841874.
 */
import { describe, expect, it } from 'vitest'
import { acquire, createState, detachedBindingProblem, bind, reconcile, type HeavyKind, type HeavySlotsState, type HostReading, type SampledProcess } from './heavy-slots'
import type { HostProcessClass } from './host-governor'

const GB = 1024 ** 3
const A = 10_000_000
const pane = { paneId: 'e2e', tabId: 't', title: 'BirdBite e2e' }
const host: HostReading = { availableMem: 30 * GB, totalMem: 36 * GB, freeDisk: 100 * GB, memPressure: 'normal' }
const p = (pid: number, ppid: number, cls: HostProcessClass, command: string, startedAt: number, pgid = pid, owned = true): SampledProcess =>
  ({ pid, ppid, cls, command, owner: owned ? pane : null, startedAt, pgid, tpgid: 0, rss: 2e8 })
const agent = p(50, 1, 'agent', 'claude', A - 3_600_000)

function ticketAt(kind: HeavyKind, now = A): { state: HeavySlotsState; id: string } {
  const ready = reconcile(createState({ budget: 3 }), { procs: [agent], host, now: now - 1000 }).state
  const r = acquire(ready, { kind, owner: { role: 'birdbite-e2e', paneId: pane.paneId, title: pane.title } }, now)
  expect(r.result.granted).toBe(true)
  return { state: r.state, id: r.result.ticket.id }
}

/** Feed samples every 30 s from A + 30 s; returns when the ticket was reclaimed (null if never) and the last state. */
function replay(start: HeavySlotsState, phases: SampledProcess[][]): { reclaimedAt: number | null; state: HeavySlotsState; violations: number[][] } {
  let state = start
  let reclaimedAt: number | null = null
  const violations: number[][] = []
  phases.forEach((procs, i) => {
    const now = A + (i + 1) * 30_000
    const r = reconcile(state, { procs, host, now })
    state = r.state
    violations.push(r.violations.map((v) => v.pid))
    if (r.reclaimed.length && reclaimedAt === null) reclaimedAt = now
  })
  return { reclaimedAt, state, violations }
}

describe('642 · a ticket follows its whole run', () => {
  it('brief fixture: the root exits while a child lives; held until the child exits, and the orphan is not "unbudgeted"', () => {
    const { state } = ticketAt('vitest')
    const wrapper = p(60, 50, 'other', '/bin/zsh -c npx vitest run', A + 1000)
    const main = p(61, 60, 'vitest', 'node node_modules/.bin/vitest run', A + 2000, 60)
    const worker = p(62, 61, 'vitest', 'node node_modules/vitest/dist/workers/forks.js', A + 3000, 60)
    const orphan = { ...worker, ppid: 1, owner: null }
    const r = replay(state, [
      [agent, wrapper, main, worker],
      [agent, orphan], [agent, orphan], [agent, orphan],
      [agent], [agent], [agent],
    ])
    expect(r.violations.slice(1, 4)).toEqual([[], [], []])
    // Seen last at A+120 s: missed at A+150 s, reclaimed at A+180 s.
    expect(r.reclaimedAt).toBe(A + 180_000)
  })

  it('container-348: the smoke Playwright run ends and the matrix goes on in the same run: held to the end of the run', () => {
    const { state } = ticketAt('container')
    const run = [
      p(60, 50, 'other', "/bin/zsh -c eval 'python3 tools/hold.py run_r1.sh'", A + 1000),
      p(61, 60, 'other', 'python3 tools/hold.py run_r1.sh', A + 1000, 60),
      p(62, 61, 'other', 'bash run_r1.sh', A + 2000, 60),
    ]
    const smoke = [p(63, 62, 'node', 'node node_modules/.bin/playwright test e2e/smoke', A + 5000, 60), p(64, 63, 'chromium', 'chrome-headless-shell --headless', A + 6000)]
    const gap = [p(67, 62, 'other', 'sleep 5', A + 55_000, 60)]
    const matrix = [p(65, 62, 'node', 'node node_modules/.bin/playwright test --project=matrix', A + 80_000, 60), p(66, 65, 'chromium', 'chrome-headless-shell --headless', A + 81_000)]
    const r = replay(state, [
      [agent, ...run, ...smoke], [agent, ...run, ...gap], [agent, ...run, ...matrix], [agent, ...run, ...matrix], [agent, ...run, ...matrix],
      [agent], [agent], [agent],
    ])
    expect(r.reclaimedAt).toBe(A + 210_000)
  })

  it('container-352: taken for a matrix already running, it adopts a fresh child and still holds the whole run', () => {
    const before = A - 600_000
    const run = [
      p(60, 50, 'other', "/bin/zsh -c eval 'python3 tools/hold.py run_r1.sh'", before),
      p(61, 60, 'other', 'python3 tools/hold.py run_r1.sh', before, 60),
      p(62, 61, 'other', 'bash run_r1.sh', before, 60),
      p(77791, 62, 'node', 'npm exec playwright test --project=matrix', A - 300_000, 60),
      p(77890, 77791, 'node', 'node node_modules/.bin/playwright test --project=matrix', A - 300_000, 60),
    ]
    const browser = (pid: number, at: number) => p(pid, 77890, 'chromium', 'chrome-headless-shell --headless', at)
    const { state } = ticketAt('container')
    const r = replay(state, [
      [agent, ...run, browser(17833, A + 20_000)],
      [agent, ...run], [agent, ...run, browser(17901, A + 70_000)], [agent, ...run], [agent, ...run],
      [agent], [agent], [agent],
    ])
    expect(r.reclaimedAt).toBe(A + 210_000)
  })

  it('container-358 / detached: heavy.bind takes a python holder or a `bash` script root, and an orphaned compose child keeps the ticket', () => {
    const { state } = ticketAt('container')
    const holder = p(80, 1, 'other', 'python3 tools/hold.py run_r1.sh', A + 5000, 80, false)
    const script = p(81, 80, 'other', 'bash run_r1.sh', A + 5000, 80, false)
    const compose = p(82, 81, 'other', '/usr/local/bin/docker compose -p birdbite-e2e up --build', A + 9000, 80, false)
    const plugin = p(83, 82, 'other', '/Applications/Docker.app/Contents/Resources/cli-plugins/docker-compose compose -p birdbite-e2e up', A + 9000, 80, false)
    const procs = [agent, holder, script, compose, plugin]
    const granted = state.granted[0]
    expect(detachedBindingProblem(state, granted, 80, procs)).toBeNull()
    expect(detachedBindingProblem(state, granted, 81, procs)).toBeNull()
    const bound = bind(state, granted.id, 80, A + 10_000)
    const orphans = [{ ...compose, ppid: 1 }, { ...plugin }]
    const r = replay(bound, [procs, [agent, ...orphans], [agent, ...orphans], [agent], [agent], [agent]])
    expect(r.reclaimedAt).toBe(A + 150_000)
  })

  it('a member that leads a process group brings the group: a never-seen process of it keeps the ticket after its leader is gone', () => {
    const { state } = ticketAt('test')
    const root = p(90, 50, 'other', '/bin/zsh -c ./run.sh', A + 1000)
    const step = p(91, 90, 'node', 'node build.mjs', A + 2000, 90)
    const late = p(95, 1, 'node', 'node worker.mjs', A + 40_000, 90, false)
    const r = replay(state, [[agent, root, step], [agent, late], [agent, late], [agent], [agent], [agent]])
    expect(r.reclaimedAt).toBe(A + 150_000)
  })
})

describe('642 · heavy grants close on the memory admission gate', () => {
  const ask = (s: HeavySlotsState, now: number) => acquire(s, { kind: 'test', owner: { role: 'r', paneId: 'p' }, memoryMb: 256 }, now)

  it('r2 (review r1): a broker that awaits its first sample grants nothing before it, however late it comes; the first sample drains the queue', () => {
    let s = createState({ budget: 3, awaitSample: true })
    const early = ask(s, A)
    expect(early.result.granted).toBe(false)
    if (!early.result.granted) expect(early.result.reason).toMatch(/no memory sample yet/)
    s = early.state
    const late = ask(s, A + 10 * 60_000) // the first sample is ten minutes late
    expect(late.result.granted).toBe(false)
    s = late.state
    const first = reconcile(s, { procs: [], host, now: A + 10 * 60_000 + 1 })
    expect(first.started).toHaveLength(2)
    // Standalone callers (no flag) keep "the ceiling only" before a reading.
    expect(ask(createState({ budget: 3 }), A).result.granted).toBe(true)
  })

  // 669 (PM, 20 Nov) supersedes "warn holds whatever RAM says": warn admits at ≥ 8 GB of RAM headroom
  // (heavy-slots.669.test.ts); below it a fitting ticket still waits, with the reason.
  it('warn pressure with under 8 GB of RAM headroom holds a fitting ticket, with the reason', () => {
    const s = reconcile(createState({ budget: 3 }), { procs: [], host: { ...host, availableMem: 9 * GB, memPressure: 'warn' }, now: A }).state
    const r = ask(s, A + 1000)
    expect(r.result.granted).toBe(false)
    if (!r.result.granted) expect(r.result.reason).toMatch(/kernel memory pressure is warn/)
  })

  it('a governor sample older than 60 s holds new grants; a fresh one admits', () => {
    const s = reconcile(createState({ budget: 3 }), { procs: [], host, now: A }).state
    expect(ask(s, A + 60_000).result.granted).toBe(true)
    const late = ask(s, A + 61_000)
    expect(late.result.granted).toBe(false)
    if (!late.result.granted) expect(late.result.reason).toMatch(/no memory sample for 61 s/)
    // The next sample drains it.
    expect(reconcile(late.state, { procs: [], host, now: A + 62_000 }).started).toHaveLength(1)
  })

  it('the recovery window after a Jetsam event holds grants at normal pressure, naming the event', () => {
    const jetsamAt = Date.parse('2026-11-14T10:55:31Z')
    const admission = { pressure: 'normal' as const, sampleAt: jetsamAt + 60_000, recovering: true, trippedBy: 'jetsam' as const, trippedAt: jetsamAt, normalSince: jetsamAt - 120_000, lastJetsamAt: jetsamAt }
    const s = reconcile(createState({ budget: 3 }), { procs: [], host: { ...host, admission }, now: jetsamAt + 60_000 }).state
    const r = ask(s, jetsamAt + 61_000)
    expect(r.result.granted).toBe(false)
    if (!r.result.granted) expect(r.result.reason).toMatch(/recovering from a Jetsam event at 10:55Z/)
  })
})
