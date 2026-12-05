import { beforeEach, describe, expect, it } from 'vitest'
import { HostGovernor, type HostGovernorDeps } from '../host-governor'
import { decide, RETENTION_DEFAULTS, type PolicyEntry } from './policy'
import { describeFreed, freedBytesOf } from './freed'
import { ScratchGcService, type ScratchEntry, type ScratchGcHost } from './service'
import type { ScratchRegistration } from './registry'

/**
 * The janitor (tmp/next177/BRIEF-janitor.md items 2 and 3): what a registered
 * lane copy's life is, what the janitor may never touch, and the governor
 * acting instead of warning.
 *
 * The bug being pinned is a day, not a line of code: on 20 Sep the disk sat at
 * 97 % for hours, 361 lane copies deep, while the governor printed "RED — 14
 * GB free" and did nothing — and six of those copies were still pinning three
 * delivered candidates because a copy only died when its lane SHIPPED.
 */

const H = 3_600_000
const NOW = 1_800_000_000_000
const ROOTS = ['/private/tmp/claude-501', '/private/tmp']
const P = { ...RETENTION_DEFAULTS, hwDirOwnerGoneHours: 2 } // explicit legacy preference; default is now 24 h
const SHA = 'b'.repeat(64)

const entry = (over: Partial<PolicyEntry>): PolicyEntry =>
  ({ path: '/private/tmp/hw-lane-1', kind: 'hw-dir', bytes: 1024 ** 2, mtime: NOW - H, owner: { kind: 'none' }, ...over })

// ── item 2: when a registered copy is reaped, and what is never touched ────

describe('a registered lane copy is reaped when its work is done', () => {
  it('a STAGED lane keeps its copy until the owner is gone and the quiet window expires', () => {
    // `laneOpen` is false from `staged` onward (lanes/host.ts). Waiting for `shipped` is what left
    // six copies pinning candidates 173-176 all of 19-20 Sep (the agent, INBOX 16:15).
    // 311-r2 (PM ruling): a staged lane alone no longer removes the copy — its owner may still be working in it. It goes when
    // its pane is closed or archived + 2 h, or after 24 h untouched (archive first).
    expect(decide(entry({ registered: true, laneOpen: true }), P, NOW).decision).toBe('keep')
    expect(decide(entry({ registered: true, laneOpen: true, mtime: NOW - (P.hwDirIdleHours + 1) * H }), P, NOW)).toMatchObject({ decision: 'keep' })
    expect(decide(entry({ registered: true, laneOpen: true }), P, NOW)).toMatchObject({ decision: 'keep', reason: expect.stringMatching(/^its lane is open/) })
  })

  // 231 listed these for the human and never reaped them; 311 (founder, 3 Oct: 31 clones, 41 GB, nothing removed them) keeps the
  // work instead of proving it absent — every file git does not hold is archived — so they go on their own.
  it('waits 2 h untouched once the pane that made it is gone, then goes (archive first)', () => {
    expect(decide(entry({ registered: true, laneOpen: true, ownerPaneGone: true, mtime: NOW - 60_000 }), P, NOW).decision).toBe('keep')
    expect(decide(entry({ registered: true, laneOpen: true, ownerPaneGone: true, mtime: NOW - (P.hwDirOwnerGoneHours + 1) * H }), P, NOW)).toMatchObject({ decision: 'delete', rule: 'hw-archive' })
  })

  it('keeps a registered copy with unknown lane and owner even after the idle window', () => {
    expect(decide(entry({ registered: true, laneOpen: null, mtime: NOW - (P.hwDirIdleHours + 1) * H }), P, NOW)).toMatchObject({ decision: 'keep' })
    expect(decide(entry({ registered: true, laneOpen: null, mtime: NOW - (P.hwDirIdleHours - 1) * H }), P, NOW).decision).toBe('keep')
  })

  it('never goes while a process holds it or a file is open under it, whatever the lane says', () => {
    expect(decide(entry({ registered: true, laneOpen: false, owner: { kind: 'live' } }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
    expect(decide(entry({ registered: true, laneOpen: false, openFiles: true }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
  })
})

describe('the toolchain store', () => {
  const store = (over: Partial<PolicyEntry> = {}) => entry({ path: `/private/tmp/hw-nm/${SHA}`, kind: 'toolchain-store', ...over })

  it('is kept while any lane copy links to it', () => {
    expect(decide(store({ referenced: true, mtime: NOW - 500 * H }), P, NOW)).toMatchObject({ decision: 'keep', reason: 'a lane copy links to it' })
  })

  it('is reaped once nothing links to it and it has gone cold', () => {
    expect(decide(store({ referenced: false, mtime: NOW - (P.toolchainStoreIdleHours + 1) * H }), P, NOW).decision).toBe('delete')
    // Not the moment the last lane closes: the next lane on the same lockfile would re-materialise it.
    expect(decide(store({ referenced: false, mtime: NOW - H }), P, NOW).decision).toBe('keep')
  })
})

describe('keep the last two — and never delete a founder tree on a timer', () => {
  const tree = (rank: number) => entry({ path: `/private/tmp/hormesis-founder-17${rank}-abc`, kind: 'candidate-tree', rank })

  it('keeps the last two candidate trees and only REPORTS the rest', () => {
    expect(decide(tree(0), P, NOW).decision).toBe('keep')
    expect(decide(tree(1), P, NOW).decision).toBe('keep')
    // the agent, INBOX 10:58: never touch a `hormesis-founder-*` tree except on the integrator's
    // say-so. The rule is computed and shown; the human confirm is what deletes.
    expect(decide(tree(2), P, NOW)).toMatchObject({ decision: 'report', reason: expect.stringMatching(/the integrator confirms/) })
    expect(decide(tree(9), P, NOW).decision).toBe('report')
  })

  it('keeps the last two DMGs plus the one the founder has installed', () => {
    const dmg = (rank: number, installed = false) => entry({ path: `/Users/me/Work/P/dist-pack/${rank}.dmg`, kind: 'dmg', rank, installed })
    expect(decide(dmg(0), P, NOW).decision).toBe('keep')
    expect(decide(dmg(1), P, NOW).decision).toBe('keep')
    expect(decide(dmg(2), P, NOW).decision).toBe('delete')
    expect(decide(dmg(5, true), P, NOW).decision).toBe('keep')
  })
})

// ── the service end to end: what a pass touches, and what it refuses to ────

interface Fake {
  host: ScratchGcHost
  dirs: ScratchEntry[]
  registrations: ScratchRegistration[]
  removed: string[]
  lanes: Record<string, boolean>
  panesGone: Set<string>
  onRemove: (path: string) => void
}

function fake(): Fake {
  const f: Fake = { host: null as unknown as ScratchGcHost, dirs: [], registrations: [], removed: [], lanes: {}, panesGone: new Set(), onRemove: () => {} }
  f.host = {
    policy: () => P,
    listDirs: async () => f.dirs,
    liveSessionIds: async () => new Set<string>(),
    openPaths: async () => new Set<string>(),
    disk: async () => ({ freeBytes: 15 * 1024 ** 3, totalBytes: 926 * 1024 ** 3 }),
    // No trash port: under pressure the service removes outright, which is what a red host does.
    remove: async (p) => { f.removed.push(p); f.onRemove(p) },
    appendLog: () => {},
    registrations: () => f.registrations,
    forgetRegistration: (p) => { f.registrations = f.registrations.filter((r) => r.path !== p) },
    autoEnabled: () => true,
    ownerStatus: () => ({ kind: 'none' }),
    laneOpen: (id) => f.lanes[id] ?? null,
    paneGone: (id) => f.panesGone.has(id),
    proveNoUniqueWork: async () => ({ verdict: 'none', why: 'fixture: proven clean' }),
    containsGit: async () => 'no' as const,
    inspectTestOutput: async () => ({ ok: true as const, files: 1 }),
    protectedRoots: () => ['/Users/me', '/private/tmp/hormesis-founder-177-x2n7nyb7', '/private/tmp/hormesis-founder-176-00sbzxjq'],
    scratchRoots: () => ROOTS,
    now: () => NOW,
    log: { info: () => {}, warn: () => {} },
  }
  return f
}

const hwDir = (name: string, ageH = 1, bytes = 20 * 1024 ** 2): ScratchEntry => ({ path: `/private/tmp/${name}`, kind: 'hw-dir', ownerSessionId: null, mtime: NOW - ageH * H, bytes })
/** 231-r4: test output inside a lane copy — one of the few kinds a pass still deletes on its own (48 h). */
const artifact = (name: string, ageH = 50, bytes = 20 * 1024 ** 2): ScratchEntry => ({ path: `/private/tmp/${name}/test-results`, kind: 'playwright-artifact', ownerSessionId: null, mtime: NOW - ageH * H, bytes })

describe('a janitor pass', () => {
  let f: Fake
  let svc: ScratchGcService
  beforeEach(() => { f = fake(); svc = new ScratchGcService(f.host) })

  // 311-r2: the pass removes (archive first) only the copy whose pane is gone 2 h+; the staged one and the open lane stay.
  it('archives and removes the copy whose pane is gone 2 h+, keeps the staged and the open-lane copies', async () => {
    const archived: string[] = []
    f.host.archiveCopy = async (p) => { archived.push(p); return { ok: true, archive: `/ud/archive/${p.split('/').pop()}.tgz`, files: 2, bytes: 10 } }
    f.host.beginArchive = async (p) => `/ud/archive/.markers/${p.split('/').pop()}`
    f.host.changedSince = async () => false
    f.dirs = [hwDir('hw-janitor-181430'), hwDir('hw-notifications-120000'), hwDir('hw-codex-090000', 3)]
    f.registrations = [
      { path: '/private/tmp/hw-janitor-181430', ownerSessionId: 'pty-1', laneId: '177/janitor', ownerPaneId: 'pane-1', registeredAt: NOW - 2 * H },
      { path: '/private/tmp/hw-notifications-120000', ownerSessionId: 'pty-2', laneId: '177/notify', ownerPaneId: 'pane-2', registeredAt: NOW - 6 * H },
      { path: '/private/tmp/hw-codex-090000', ownerSessionId: 'pty-3', laneId: '177/codex', ownerPaneId: 'pane-3', registeredAt: NOW - 9 * H },
    ]
    f.lanes = { '177/janitor': true, '177/notify': true, '177/codex': true }
    f.panesGone.add('pane-3')

    const report = await svc.pass('governor:amber')
    expect(archived).toEqual(['/private/tmp/hw-codex-090000'])
    expect(f.removed).toEqual(['/private/tmp/hw-codex-090000'])
    const by = Object.fromEntries(report.candidates.map((c) => [c.path.split('/').pop(), [c.decision, c.rule]]))
    expect(by).toEqual({ 'hw-janitor-181430': ['keep', 'hw-dir'], 'hw-notifications-120000': ['keep', 'hw-dir'] })
    // Only the removed copy's registration is forgotten.
    expect(f.registrations.map((r) => r.path)).toEqual(['/private/tmp/hw-janitor-181430', '/private/tmp/hw-notifications-120000'])
  })

  it('never touches an unregistered path: it is not a kind the janitor lists, so no decision can reach it', async () => {
    // /private/tmp/birdbite-debug-zips is the founder's own — not hw-*, not a scratchpad, not a
    // candidate. The listing never produces an entry for it, so no decision can ever reach it.
    f.dirs = [hwDir('hw-janitor-181430')]
    f.registrations = [{ path: '/private/tmp/hw-janitor-181430', ownerSessionId: 'pty-1', laneId: '177/janitor', registeredAt: NOW }]
    f.lanes = { '177/janitor': true }
    const report = await svc.scan()
    expect(report.candidates.map((c) => c.path)).not.toContain('/private/tmp/birdbite-debug-zips')
    // Naming it directly with a confirm does not get it deleted either: it is not in the report.
    const r = await svc.apply({ confirm: true, paths: ['/private/tmp/birdbite-debug-zips'] })
    expect(f.removed).toEqual([])
    expect(r.skipped).toEqual([{ path: '/private/tmp/birdbite-debug-zips', reason: 'not in the current deletable set (rescan, or it is kept)' }])
  })

  it('never deletes a candidate tree on a pass, only lists it', async () => {
    f.dirs = [
      { path: '/private/tmp/hormesis-founder-177-x2n7nyb7', kind: 'candidate-tree', ownerSessionId: null, mtime: NOW - H, bytes: 2 * 1024 ** 3, rank: 0 },
      { path: '/private/tmp/hormesis-founder-174-n1felvnn', kind: 'candidate-tree', ownerSessionId: null, mtime: NOW - 40 * H, bytes: 2 * 1024 ** 3, rank: 3 },
    ]
    await svc.pass('governor:red')
    expect(f.removed).toEqual([])
    const old = (await svc.scan()).candidates.find((c) => c.path.includes('174'))
    expect(old).toMatchObject({ decision: 'report' })
    // …and the human confirm, naming it, does delete it — that is the integrator's say-so.
    await svc.apply({ confirm: true, paths: ['/private/tmp/hormesis-founder-174-n1felvnn'] })
    expect(f.removed).toEqual(['/private/tmp/hormesis-founder-174-n1felvnn'])
  })

  /**
   * r3, the agent's §32 call: the number the founder is told must be the volume's
   * real delta, not the sum of the entries' `du` bytes. `du` counts a cloned
   * block once per clone — 138 lane copies read as ~2 GB each on 20 Sep when
   * the real delta was ~22 MB each. A reap that claims 276 GB and frees 3 is
   * how the founder stops believing the thing.
   */
  it('reports what the VOLUME gained, not what du said the entries weighed', async () => {
    f.dirs = [artifact('hw-a', 50, 2 * 1024 ** 3), artifact('hw-b', 50, 2 * 1024 ** 3)]
    // du says 4 GB; the clones shared blocks, so the volume gains 44 MB. (231-r4: test output, since a pass no longer deletes copies.)
    let free = 15 * 1024 ** 3
    f.host.disk = async () => ({ freeBytes: free, totalBytes: 926 * 1024 ** 3 })
    f.onRemove = () => { free += 22 * 1024 ** 2 }
    await svc.pass('governor:red')
    expect(f.removed).toHaveLength(2)
    const run = svc.report()!.lastRun!
    expect(run.freedBytes).toBe(4 * 1024 ** 3)       // the du figure is still recorded…
    expect(run.deltaBytes).toBe(44 * 1024 ** 2)      // …and this is what is said out loud.
    expect(freedBytesOf(run)).toEqual({ bytes: 44 * 1024 ** 2, measured: true })
    expect(describeFreed(freedBytesOf(run))).toBe('44 MB')
  })

  it('never reports a negative delta when another process writes during the pass', async () => {
    f.dirs = [artifact('hw-a', 50, 2 * 1024 ** 3)]
    let free = 15 * 1024 ** 3
    f.host.disk = async () => ({ freeBytes: free, totalBytes: 926 * 1024 ** 3 })
    f.onRemove = () => { free -= 3 * 1024 ** 3 }
    await svc.pass('governor:red')
    expect(svc.report()!.lastRun!.deltaBytes).toBe(0)
  })

  it('falls back to the du sum ONLY when the disk cannot be read, and says it is an estimate', async () => {
    f.dirs = [artifact('hw-a', 50, 2 * 1024 ** 3)]
    f.host.disk = async () => { throw new Error('statfs failed') }
    await svc.pass('governor:red')
    const run = svc.report()!.lastRun!
    expect(run.deltaBytes).toBeNull()
    expect(freedBytesOf(run)).toEqual({ bytes: 2 * 1024 ** 3, measured: false })
    expect(describeFreed(freedBytesOf(run))).toBe('~2 GB (estimate)')
  })

  it('a trashed entry frees nothing, and the delta says so rather than claiming its size', async () => {
    f.dirs = [artifact('hw-a', 50, 2 * 1024 ** 3)]
    f.host.trash = async (p) => { f.removed.push(`trashed:${p}`); return true }
    f.host.disk = async () => ({ freeBytes: 100 * 1024 ** 3, totalBytes: 926 * 1024 ** 3 })
    await svc.pass('timer')
    const run = svc.report()!.lastRun!
    expect(run.trashedBytes).toBe(2 * 1024 ** 3)
    // A rename onto the same volume moves no blocks: the honest number is zero.
    expect(run.deltaBytes).toBe(0)
  })

  it('lists what would be deleted NEWEST LAST', async () => {
    f.dirs = [hwDir('hw-oldest-000000', 90), hwDir('hw-middle-120000', 40), hwDir('hw-newest-180000', 26)]
    await svc.scan()
    expect(svc.preview().map((e) => e.path)).toEqual(['/private/tmp/hw-oldest-000000', '/private/tmp/hw-middle-120000', '/private/tmp/hw-newest-180000'])
    expect(svc.preview(2).map((e) => e.path)).toEqual(['/private/tmp/hw-middle-120000', '/private/tmp/hw-newest-180000'])
  })
})

// ── item 3: the governor acts ─────────────────────────────────────────────

describe('the governor acts instead of warning', () => {
  const deps = (over: Partial<HostGovernorDeps> = {}): HostGovernorDeps => ({
    now: () => NOW, ps: async () => '', vmStat: async () => '',
    freeDisk: async () => 60 * 1024 ** 3, loadavg: () => 1, cores: () => 12,
    totalMem: () => 64 * 1024 ** 3, freeMem: () => 32 * 1024 ** 3, shells: () => new Map(),
    onRed: () => {}, onClear: () => {}, onAmber: () => {}, ...over,
  })

  it('reaps at amber — the level where the pile-up is still preventable', async () => {
    const fired: string[] = []
    // 40 GB free is amber on disk alone (red is 20 GB): exactly the state the 20 Sep afternoon
    // spent hours in while nothing happened.
    const g = new HostGovernor(deps({ freeDisk: async () => 30 * 1024 ** 3, onAmber: () => fired.push('amber'), onRed: () => fired.push('red') }))
    const sample = await g.sample()
    expect(sample.level).toBe('amber')
    expect(fired).toEqual(['amber'])
    // Once per episode, not once per 30 s sample.
    await g.sample()
    expect(fired).toEqual(['amber'])
  })

  // 451 (PM ruling A): admit no longer refuses. A test or build spawn is a heavy-slot ticket of its kind at any level;
  // the broker queues it by memory headroom (202), never a 503.
  it('a test or build spawn at amber is a heavy-slot ticket, never refused', async () => {
    const g = new HostGovernor(deps({ freeDisk: async () => 30 * 1024 ** 3 }))
    await g.sample()
    expect(g.level()).toBe('amber')
    expect(g.admit('npx vitest run src/main')).toEqual({ ok: true, kind: 'vitest' })
    expect(g.admit('npm run dist:founder')).toEqual({ ok: true, kind: 'build' })
    // Not a harness command: an agent pane costs nothing.
    expect(g.admit('claude')).toEqual({ ok: true })
  })

  /**
   * r2, the agent's required fix (REVIEW-janitor.md §3). r1 tested the raw cwd
   * against `/private/tmp` only, and `cwd` arrives from a request body — so
   * `cd /tmp/hormesis-founder-177-… && npm run dist:founder` was REFUSED at
   * amber and red. Same tree, different spelling, 503 at spawn: the release
   * build does not start. Both spellings, both levels, root and subdirectory.
   */
  const CANDIDATE_CWDS = [
    '/private/tmp/hormesis-founder-177-x2n7nyb7',
    '/private/tmp/hormesis-founder-177-x2n7nyb7/',
    '/private/tmp/hormesis-founder-177-x2n7nyb7/src/main/services',
    '/tmp/hormesis-founder-177-x2n7nyb7',
    '/tmp/hormesis-founder-177-x2n7nyb7/',
    '/tmp/hormesis-founder-177-x2n7nyb7/src/main/services',
  ]

  // 451: "admitted" is now a RELEASE ticket (never queued); everything else heavy is a ticket that may queue.
  it.each(CANDIDATE_CWDS)('admits dist:founder at AMBER from %s', async (cwd) => {
    const g = new HostGovernor(deps({ freeDisk: async () => 30 * 1024 ** 3 }))
    await g.sample()
    expect(g.level()).toBe('amber')
    expect(g.admit('npm run dist:founder', { cwd })).toEqual({ ok: true, kind: 'release' })
  })

  it.each(CANDIDATE_CWDS)('admits dist:founder at RED from %s', async (cwd) => {
    const g = new HostGovernor(deps({ freeDisk: async () => 5 * 1024 ** 3 }))
    await g.sample()
    expect(g.level()).toBe('red')
    expect(g.admit('npm run dist:founder', { cwd })).toEqual({ ok: true, kind: 'release' })
  })

  /**
   * r3, the agent §2: a cwd that does not exist falls back to the raw string,
   * and r2's fallback handed it straight to the regex — so a `..` that ESCAPES
   * the tree still matched the prefix and was admitted. The fallback now goes
   * through the same lexical normalisation that closed the r2 bug.
   */
  it('a non-existent cwd whose .. escapes the candidate tree is no release (a build ticket that may queue)', async () => {
    const g = new HostGovernor(deps({ freeDisk: async () => 5 * 1024 ** 3 }))
    await g.sample()
    for (const cwd of [
      '/private/tmp/hormesis-founder-177-x/../hw-lane-1',
      '/tmp/hormesis-founder-177-x/../hw-lane-1',
      '/private/tmp/hormesis-founder-177-x/../../tmp/hw-lane-1',
      '/private/tmp/hormesis-founder-no-such-tree-9999/../hw-lane-1/src',
    ]) {
      expect(g.admit('npm run dist:founder', { cwd }).kind, `${cwd} escapes the tree and must not be a release`).toBe('build')
    }
    // A non-existent path that really is inside a tree is still a release — the fix closes the
    // escape, it does not close the exception.
    expect(g.admit('npm run dist:founder', { cwd: '/private/tmp/hormesis-founder-no-such-tree-9999/src/./main' }).kind).toBe('release')
    expect(g.admit('npm run dist:founder', { cwd: '/tmp/hormesis-founder-no-such-tree-9999/a/../b' }).kind).toBe('release')
  })

  it('the same command from a lane copy is no release, in either spelling (a ticket that may queue)', async () => {
    const g = new HostGovernor(deps({ freeDisk: async () => 5 * 1024 ** 3 }))
    await g.sample()
    for (const cwd of ['/private/tmp/hw-janitor-181430', '/tmp/hw-janitor-181430', '/private/tmp/hw-janitor-181430/src', undefined]) {
      expect(g.admit('npm run dist:founder', { cwd }).kind, `${cwd} must not be a release`).toBe('build')
      expect(g.admit('npx vitest run', { cwd }).kind).toBe('vitest')
    }
    // the agent, INBOX 10:58: a half-started or half-killed `dist:founder` leaves a signed bundle in
    // an unknown state. The machine being busy is the cheaper problem — but only inside the tree.
    expect(g.admit('npm run dist:founder', { cwd: '/private/tmp/hormesis-founder-177-x2n7nyb7' }).kind).toBe('release')
  })

  it('still says what it found at red, and clears only after two calm samples', async () => {
    const reds: string[] = []
    let free = 5 * 1024 ** 3
    const g = new HostGovernor(deps({ freeDisk: async () => free, onRed: (s) => reds.push(s.reasons[0]), onClear: () => reds.push('clear') }))
    await g.sample()
    expect(reds[0]).toMatch(/free on disk/)
    free = 60 * 1024 ** 3
    await g.sample()
    expect(g.level()).toBe('red')
    await g.sample()
    expect(g.level()).toBe('green')
    expect(reds).toEqual([expect.stringMatching(/free on disk/), 'clear'])
  })
})
