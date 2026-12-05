import { describe, expect, it } from 'vitest'
import {
  HEAVY_FLOORS, SLOT_STALE_SAMPLES, acquire, bind, budgetForCores, createState, describeSlots, describeWait,
  drain, findViolations, reconcile, release,
  type HeavySlotsState, type SampledProcess, SLOT_START_GRACE_MS,
} from './heavy-slots'

const GREEN = { availableMem: 8 * 1024 ** 3, freeDisk: 400 * 1024 ** 3 }

const owner = (role: string, paneId?: string) => ({ role, paneId: paneId ?? null, title: role })

const proc = (p: Partial<SampledProcess> & { pid: number }): SampledProcess => ({
  ppid: 1, cls: 'vitest', command: 'node /repo/node_modules/.bin/vitest run', owner: null, ...p,
})

/** Take `n` slots, each already bound to a pid, and hand back the state. */
function fill(state: HeavySlotsState, n: number, now = 0): { state: HeavySlotsState; ids: string[] } {
  const ids: string[] = []
  let s = state
  for (let i = 0; i < n; i++) {
    const r = acquire(s, { kind: 'vitest', owner: owner(`role-${i}`), pid: 100 + i }, now)
    s = r.state
    ids.push(r.result.ticket.id)
  }
  return { state: s, ids }
}

describe('budget', () => {
  it('is one slot per four cores, never zero', () => {
    expect(budgetForCores(12)).toBe(3)
    expect(budgetForCores(8)).toBe(2)
    expect(budgetForCores(2)).toBe(1)
    expect(budgetForCores(0)).toBe(1)
  })
})

describe('acquire / queue', () => {
  it('the fourth heavy action queues rather than starting, and is told its position', () => {
    const { state } = fill(createState({ cores: 12 }), 3)
    expect(state.granted).toHaveLength(3)

    const { result } = acquire(state, { kind: 'tsc', owner: owner('card-sizing') }, 1_000)
    expect(result.granted).toBe(false)
    if (result.granted) return
    expect(result.position).toBe(1)
    expect(result.reason).toBe('3 of 3 heavy slots in use')
    expect(describeWait(result)).toContain('0 ahead')
    // The words matter (BRIEF item 4): an agent must never read this as a failed test.
    expect(describeWait(result)).toContain('not a failure')
  })

  it('queues FIFO and starts the head when a slot frees', () => {
    const { state, ids } = fill(createState({ cores: 12 }), 3)
    const a = acquire(state, { kind: 'tsc', owner: owner('a') }, 1)
    const b = acquire(a.state, { kind: 'render', owner: owner('b') }, 2)
    expect(b.result.granted).toBe(false)
    if (b.result.granted) return
    expect(b.result.position).toBe(2)

    const freed = release(b.state, ids[0], 10)
    expect(freed.started.map((t) => t.owner.role)).toEqual(['a'])
    expect(freed.state.queue.map((t) => t.owner.role)).toEqual(['b'])
    expect(freed.state.granted).toHaveLength(3)
  })

  it('a caller that gives up while waiting leaves the queue without freeing a slot', () => {
    const { state } = fill(createState({ cores: 12 }), 3)
    const q = acquire(state, { kind: 'tsc', owner: owner('gives-up') }, 1)
    const gone = release(q.state, q.result.ticket.id, 2)
    expect(gone.state.queue).toHaveLength(0)
    expect(gone.state.granted).toHaveLength(3)
    expect(gone.started).toHaveLength(0)
  })

  it('releasing an unknown ticket changes nothing', () => {
    const { state } = fill(createState({ cores: 12 }), 3)
    const r = release(state, 'vitest-999', 5)
    expect(r.state).toBe(state)
    expect(r.started).toHaveLength(0)
  })
})

describe('reclaim — the slot follows the process, not the pane', () => {
  it('reclaims after exactly two missed samples — the grace is 60 s, not "eventually"', () => {
    // Written with the literal, not the constant: a test that loops
    // SLOT_STALE_SAMPLES times passes even when the constant is raised to 99
    // and reclamation never happens at all. (It survived that mutation once.)
    expect(SLOT_STALE_SAMPLES).toBe(2)
    const { state } = fill(createState({ cores: 12 }), 1)
    const one = reconcile(state, { procs: [], host: GREEN, now: 1 })
    expect(one.state.granted).toHaveLength(1)
    const two = reconcile(one.state, { procs: [], host: GREEN, now: 2 })
    expect(two.reclaimed).toHaveLength(1)
    expect(two.state.granted).toHaveLength(0)
  })

  it("reclaims a dead owner's slot", () => {
    const { state, ids } = fill(createState({ cores: 12 }), 1)
    const alive = reconcile(state, { procs: [proc({ pid: 100 })], host: GREEN, now: 1 })
    expect(alive.reclaimed).toHaveLength(0)
    expect(alive.state.granted).toHaveLength(1)

    // The process is gone — crash, rotation, close: the sample cannot tell and does not need to.
    let s = alive.state
    for (let i = 0; i < SLOT_STALE_SAMPLES - 1; i++) {
      const held = reconcile(s, { procs: [], host: GREEN, now: 2 + i })
      expect(held.reclaimed).toHaveLength(0)
      s = held.state
    }
    const last = reconcile(s, { procs: [], host: GREEN, now: 100 })
    expect(last.reclaimed.map((t) => t.id)).toEqual(ids)
    expect(last.state.granted).toHaveLength(0)
    expect(last.state.reclaimed).toBe(1)
  })

  it('one missed ps sample does not cost a running run its slot', () => {
    const { state } = fill(createState({ cores: 12 }), 1)
    const missed = reconcile(state, { procs: [], host: GREEN, now: 1 })
    expect(missed.state.granted).toHaveLength(1)
    const back = reconcile(missed.state, { procs: [proc({ pid: 100 })], host: GREEN, now: 2 })
    expect(back.state.granted[0].missed).toBe(0)
    expect(back.reclaimed).toHaveLength(0)
  })

  it('a grant is alive while only its CHILDREN are running (vitest workers, chromium helpers)', () => {
    const { state } = fill(createState({ cores: 12 }), 1)
    const workers = [proc({ pid: 200, ppid: 100 }), proc({ pid: 201, ppid: 200 })]
    let s = state
    for (let i = 0; i < 3; i++) s = reconcile(s, { procs: workers, host: GREEN, now: i }).state
    expect(s.granted).toHaveLength(1)
  })

  it('a reclaimed slot starts the head of the queue', () => {
    const { state } = fill(createState({ cores: 12 }), 3)
    const q = acquire(state, { kind: 'tsc', owner: owner('next-up') }, 1)
    let s = q.state
    for (let i = 0; i < 2; i++) s = reconcile(s, { procs: [], host: GREEN, now: 10 + i }).state
    expect(s.granted.map((t) => t.owner.role)).toEqual(['next-up'])
  })

  it('a grant whose process never appears is reclaimed too — it cannot hold a slot forever', () => {
    const s0 = createState({ cores: 12 })
    const a = acquire(s0, { kind: 'vitest', owner: owner('never-spawns') }, 0)
    let s = a.state
    // 541: an unseen grant is held for SLOT_START_GRACE_MS from admission (a detached launch can take a minute to
    // show in `ps`), so two empty samples inside the grace keep it; the first sample after the grace reclaims it.
    for (let i = 0; i < 2; i++) s = reconcile(s, { procs: [], host: GREEN, now: 30_000 * (i + 1) }).state
    expect(s.granted).toHaveLength(1)
    s = reconcile(s, { procs: [], host: GREEN, now: SLOT_START_GRACE_MS }).state
    expect(s.granted).toHaveLength(0)
    expect(s.reclaimed).toBe(1)
  })

  it('attributes on the ROLE, so a successor pane inherits the accounting', () => {
    // The role holds the slot; the pane is a lease. A rotation changes the pane
    // and nothing about the budget.
    const s0 = createState({ cores: 12 })
    const a = acquire(s0, { kind: 'vitest', owner: owner('lane:180/host-budget#owner', 'pane-old'), pid: 100 }, 0)
    const after = reconcile(a.state, { procs: [proc({ pid: 100, owner: { paneId: 'pane-new', tabId: 't', title: 'Sara J.' } })], host: GREEN, now: 1 })
    expect(after.state.granted[0].owner.role).toBe('lane:180/host-budget#owner')
    expect(after.reclaimed).toHaveLength(0)
  })

  it('adopts the unclaimed heavy process in the pane that was granted the slot', () => {
    const s0 = createState({ cores: 12 })
    const a = acquire(s0, { kind: 'vitest', owner: owner('shell-typer', 'pane-7') }, 0)
    const typed = proc({ pid: 555, owner: { paneId: 'pane-7', tabId: 't', title: 'Sara J.' } })
    const r = reconcile(a.state, { procs: [typed], host: GREEN, now: 1 })
    expect(r.state.granted[0].pid).toBe(555)
    expect(r.violations).toHaveLength(0)
  })

  it('bind gives a grant its process explicitly', () => {
    const s0 = createState({ cores: 12 })
    const a = acquire(s0, { kind: 'vitest', owner: owner('helper') }, 0)
    const bound = bind(a.state, a.result.ticket.id, 4242, 1)
    expect(bound.granted[0].pid).toBe(4242)
    const r = reconcile(bound, { procs: [proc({ pid: 4242 })], host: GREEN, now: 2 })
    expect(r.reclaimed).toHaveLength(0)
  })
})

describe('release builds', () => {
  it('starts immediately and holds the budget; in-flight runs finish naturally', () => {
    const { state, ids } = fill(createState({ cores: 12 }), 2)
    const rel = acquire(state, { kind: 'release', owner: owner('release-integrator'), command: 'npm run dist:founder' }, 5)
    // Never blocked, never queued — a half-started signed bundle is the worse problem.
    expect(rel.result.granted).toBe(true)
    expect(rel.state.granted).toHaveLength(3)

    // Nothing else starts while it runs...
    const blocked = acquire(rel.state, { kind: 'vitest', owner: owner('someone') }, 6)
    expect(blocked.result.granted).toBe(false)
    if (blocked.result.granted) return
    expect(blocked.result.reason).toContain('release build holds the budget')

    // ...and freeing a slot does NOT start the queue while the barrier is up.
    const freed = release(blocked.state, ids[0], 7)
    expect(freed.started).toHaveLength(0)
    expect(freed.state.queue).toHaveLength(1)

    // The queue starts when the release build ends.
    const done = release(freed.state, rel.result.ticket.id, 8)
    expect(done.started.map((t) => t.owner.role)).toEqual(['someone'])
  })

  it('waits for safe floors before release admission', () => {
    const s0 = createState({ cores: 12 })
    const floored = reconcile(s0, { procs: [], host: { availableMem: 100 * 1024 ** 2, freeDisk: 1024 ** 3 }, now: 0 })
    const rel = acquire(floored.state, { kind: 'release', owner: owner('release-integrator') }, 1)
    expect(rel.result.granted).toBe(false)
  })

  it('is not reclaimed by the sampler: it ends when its caller releases it', () => {
    const s0 = createState({ cores: 12 })
    const rel = acquire(s0, { kind: 'release', owner: owner('release-integrator') }, 0)
    let s = rel.state
    for (let i = 0; i < 5; i++) s = reconcile(s, { procs: [], host: GREEN, now: i }).state
    expect(s.granted).toHaveLength(1)
  })
})

describe('floors', () => {
  it('grants nothing below the RAM floor, and says why', () => {
    const s0 = createState({ cores: 12 })
    const low = reconcile(s0, { procs: [], host: { availableMem: HEAVY_FLOORS.availableMem - 1, freeDisk: GREEN.freeDisk }, now: 0 })
    expect(low.state.blocked).toContain('MB of RAM available')

    const a = acquire(low.state, { kind: 'vitest', owner: owner('anyone') }, 1)
    expect(a.result.granted).toBe(false)
    if (a.result.granted) return
    expect(a.result.reason).toContain('no slots below')
    expect(describeSlots(a.state)).toContain('holding:')
  })

  it('grants nothing below the disk floor', () => {
    const s0 = createState({ cores: 12 })
    const low = reconcile(s0, { procs: [], host: { availableMem: GREEN.availableMem, freeDisk: HEAVY_FLOORS.freeDisk - 1 }, now: 0 })
    expect(low.state.blocked).toContain('GB free on disk')
    expect(acquire(low.state, { kind: 'tsc', owner: owner('anyone') }, 1).result.granted).toBe(false)
  })

  it('holds the queue while the floor is closed, and starts it when the floor lifts', () => {
    const s0 = createState({ cores: 12 })
    const low = reconcile(s0, { procs: [], host: { availableMem: 100 * 1024 ** 2, freeDisk: GREEN.freeDisk }, now: 0 })
    const q = acquire(low.state, { kind: 'vitest', owner: owner('waiting') }, 1)
    expect(q.state.queue).toHaveLength(1)

    const held = reconcile(q.state, { procs: [], host: { availableMem: 100 * 1024 ** 2, freeDisk: GREEN.freeDisk }, now: 2 })
    expect(held.started).toHaveLength(0)

    const lifted = reconcile(held.state, { procs: [], host: GREEN, now: 3 })
    expect(lifted.state.blocked).toBeNull()
    expect(lifted.started.map((t) => t.owner.role)).toEqual(['waiting'])
  })

  it('a null free-disk read (statfs failed) does not close the gate on its own', () => {
    const s0 = createState({ cores: 12 })
    const r = reconcile(s0, { procs: [], host: { availableMem: GREEN.availableMem, freeDisk: null }, now: 0 })
    expect(r.state.blocked).toBeNull()
  })
})

describe('violations — the honest half', () => {
  it('reports an unbudgeted heavy process with its pane', () => {
    const s0 = createState({ cores: 12 })
    const rogue = proc({ pid: 900, command: 'node /repo/node_modules/.bin/vitest run src/x', owner: { paneId: 'pane-3', tabId: 't3', title: 'Priya I. — Agent' } })
    const r = reconcile(s0, { procs: [rogue], host: GREEN, now: 7 })
    expect(r.violations).toHaveLength(1)
    expect(r.violations[0]).toMatchObject({ pid: 900, cls: 'vitest', at: 7 })
    expect(r.violations[0].owner?.title).toBe('Priya I. — Agent')
  })

  it('does not report the workers of a process that HAS a slot', () => {
    const { state } = fill(createState({ cores: 12 }), 1)
    const procs = [proc({ pid: 100 }), proc({ pid: 200, ppid: 100 }), proc({ pid: 201, ppid: 200 })]
    const r = reconcile(state, { procs, host: GREEN, now: 1 })
    expect(r.violations).toHaveLength(0)
  })

  it('never reports a run inside a release-candidate tree', () => {
    const s0 = createState({ cores: 12 })
    const inCandidate = proc({ pid: 901, command: 'node /private/tmp/hormesis-founder-179-x/node_modules/.bin/vitest run' })
    const alsoTmpSpelling = proc({ pid: 902, command: 'sh -c cd /tmp/hormesis-founder-179-x/ && npm run dist:founder' })
    const r = reconcile(s0, { procs: [inCandidate, alsoTmpSpelling], host: GREEN, now: 1 })
    expect(r.violations).toHaveLength(0)
  })

  it("does not charge the founder's own browser — only automation chromium", () => {
    // From the live probe, 20:50: twelve Chrome helpers, every one of them
    // classified `chromium` by the governor and none of them work we can queue.
    const s0 = createState({ cores: 12 })
    const browser = [
      proc({ pid: 2305, cls: 'chromium', command: 'Google Chrome Helper (Renderer) --type=renderer --top-chrome-webui --origin-trial-disabled-features=CanvasTextNg' }),
      proc({ pid: 58232, cls: 'chromium', command: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }),
      proc({ pid: 58432, cls: 'chromium', command: 'chrome_crashpad_handler --monitor-self-annotation=ptype=crashpad-handler' }),
    ]
    expect(findViolations(s0, browser, 1)).toHaveLength(0)

    const headless = proc({ pid: 700, cls: 'chromium', command: '/x/chrome-mac-arm64/Chromium --remote-debugging-port=9222 --headless' })
    expect(findViolations(s0, [headless], 1).map((v) => v.pid)).toEqual([700])
  })

  it('never names a release build, wherever it runs from', () => {
    // Also from the probe: the agent's 180 build was running as `npm run
    // dist:founder` out of the CHECKOUT, so no candidate path appears in the
    // command and the tree exemption alone did not cover it.
    const s0 = createState({ cores: 12 })
    const build = [
      proc({ pid: 14524, cls: 'other', command: 'npm run dist:founder 180 --graphs --no-mount' }),
      proc({ pid: 14546, ppid: 14524, cls: 'node', command: 'node founder-build.mjs 180 --graphs --no-mount' }),
    ]
    expect(findViolations(s0, build, 1)).toHaveLength(0)
  })

  it('reports one run as ONE line, not one per process in its tree', () => {
    // The probe reported a single `npm test` as five violations: the shell, npm,
    // the vitest CLI and two workers.
    const s0 = createState({ cores: 12 })
    const tree = [
      proc({ pid: 14589, cls: 'other', ppid: 1, command: 'npm test --maxWorkers=2', owner: { paneId: 'p1', tabId: 't1', title: 'Zoe C. — Agent' } }),
      proc({ pid: 15321, cls: 'vitest', ppid: 14589, command: 'zsh -c source /x/snapshot-zsh && npx vitest run' }),
      proc({ pid: 15347, cls: 'vitest', ppid: 15321, command: 'node vitest run src/shared/x.test.ts' }),
      proc({ pid: 15349, cls: 'vitest', ppid: 15347, command: 'node --experimental-import-meta-resolve /x/worker.js' }),
    ]
    const v = findViolations(s0, tree, 1)
    expect(v.map((x) => x.pid)).toEqual([14589])
    expect(v[0].owner?.title).toBe('Zoe C. — Agent')
  })

  it('catches a harness the classifier calls something else, by its command', () => {
    const s0 = createState({ cores: 12 })
    const harness = proc({ pid: 903, cls: 'node', command: 'node /repo/node_modules/.bin/playwright test --project=electron' })
    const idle = proc({ pid: 904, cls: 'node', command: 'node /repo/scripts/watch.mjs' })
    // `electron-builder` matches HARNESS_COMMAND too, and is exempt anyway: it IS the release build.
    const builder = proc({ pid: 905, cls: 'node', command: 'node /repo/node_modules/.bin/electron-builder --mac' })
    expect(findViolations(s0, [harness, idle, builder], 1).map((v) => v.pid)).toEqual([903])
  })
})

describe('status line', () => {
  it('says slots in use, what is running and who is waiting', () => {
    const { state } = fill(createState({ cores: 12 }), 2)
    const q = acquire(state, { kind: 'tsc', owner: owner('card-sizing') }, 1)
    const full = acquire(q.state, { kind: 'render', owner: owner('map-polish') }, 2)
    const line = describeSlots(full.state)
    expect(line).toContain('3/3 slots')
    expect(line).toContain('1 waiting')
    expect(line).toContain('vitest (role-0)')
  })

  it('reads empty when nothing is running', () => {
    expect(describeSlots(createState({ cores: 12 }))).toBe('0/3 slots')
  })
})

describe('drain is idempotent', () => {
  it('grants nothing twice', () => {
    const { state, ids } = fill(createState({ cores: 12 }), 3)
    const q = acquire(state, { kind: 'tsc', owner: owner('a') }, 1)
    expect(q.state.queue).toHaveLength(1)

    // `release` drains already; a second drain must not grant the same ticket again.
    const freed = release(q.state, ids[0], 2)
    expect(freed.started).toHaveLength(1)
    const again = drain(freed.state, 3)
    expect(again.started).toHaveLength(0)
    expect(again.state.granted).toHaveLength(3)
    expect(again.state.queue).toHaveLength(0)
  })
})
