import { beforeEach, describe, expect, it } from 'vitest'
import type { Express, Request } from 'express'
import { decide, RETENTION_DEFAULTS, type PolicyEntry } from './policy'
import { ScratchGcService, type ArchiveResult, type ScratchEntry, type ScratchGcHost } from './service'
import { RegistryCore, type ScratchRegistration } from './registry'
import { installScratchGcApi, REGISTER_SCRATCH_NOTE } from './routes'
import { scratchDisk, SCRATCH_THRESHOLDS, type HealthScratch } from '../workspace-health/invariants'
import type { HealthSnapshot } from '../workspace-health/invariants'

/**
 * 311 (founder, 3 Oct: "we keep running out of disk" — today's lanes left 31 APFS clones, 41 GB, in /private/tmp and
 * nothing ever removed them; verifiers are told not to rm their clones). A REGISTERED lane copy now removes itself:
 * 2 h after its owner pane is closed or archived with nothing touched inside, or after 24 h untouched — never with a file
 * open in it, never a release tree, never anything unregistered — and every file git does not already hold is archived
 * (a verified tgz) before the rm.
 */

const H = 3_600_000
const NOW = 1_800_000_000_000
const P = { ...RETENTION_DEFAULTS, hwDirOwnerGoneHours: 2 } // explicit legacy preference; default is now 24 h
const ROOTS = ['/private/tmp/claude-501', '/private/tmp']

const entry = (over: Partial<PolicyEntry>): PolicyEntry =>
  ({ path: '/private/tmp/hw-311-author', kind: 'hw-dir', bytes: 2 * 1024 ** 3, mtime: NOW - H, owner: { kind: 'none' }, registered: true, ...over })

describe('311 policy: when a registered lane copy goes (archive first)', () => {
  it('2 h after its pane is CLOSED with nothing touched inside', () => {
    expect(decide(entry({ ownerPane: 'closed', owner: { kind: 'ended', endedAt: NOW - 3 * H }, mtime: NOW - 2.5 * H }), P, NOW)).toMatchObject({ decision: 'delete', rule: 'hw-archive', basis: 'owner-gone' })
  })

  it('never while its pane is ARCHIVED (534 r2: the pane resumes on a click and expects its copy)', () => {
    expect(decide(entry({ ownerPane: 'archived', owner: { kind: 'ended', endedAt: NOW - 3 * H }, mtime: NOW - 2.5 * H }), P, NOW).decision).toBe('keep')
  })

  it('not before 2 h untouched, even with its pane gone', () => {
    expect(decide(entry({ ownerPane: 'closed', mtime: NOW - 1.5 * H }), P, NOW).decision).toBe('keep')
  })

  it('keeps a running owner even after 24 h untouched', () => {
    expect(decide(entry({ ownerPane: 'open', owner: { kind: 'live' }, mtime: NOW - 25 * H }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
    expect(decide(entry({ ownerPane: 'open', owner: { kind: 'live' }, mtime: NOW - 23 * H }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
  })

  // 311-r2 (PM ruling): a closed lane is not a way in — its owner may still be working in the copy.
  it('a shipped/dropped lane can rescue a copy while a staged lane remains open', () => {
    expect(decide(entry({ laneOpen: true, ownerPane: 'open', mtime: NOW - H }), P, NOW)).toMatchObject({ decision: 'keep' })
    expect(decide(entry({ laneOpen: false, ownerPane: 'closed', mtime: NOW - 3 * H }), P, NOW)).toMatchObject({ decision: 'delete', basis: 'lane-closed' })
  })

  it('never while a file is open in it, or its open files could not be checked — whatever its age', () => {
    expect(decide(entry({ ownerPane: 'closed', openFiles: true, mtime: NOW - 100 * H }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
    expect(decide(entry({ ownerPane: 'closed', openUnknown: true, mtime: NOW - 100 * H }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
  })

  it('never a release tree (hw-*-release), registered or not, however old', () => {
    expect(decide(entry({ path: '/private/tmp/hw-264-release', releaseTree: true, mtime: NOW - 500 * H }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
    expect(decide(entry({ path: '/private/tmp/hw-264-release', releaseTree: true, registered: false, mtime: NOW - 500 * H }), P, NOW).decision).toBe('keep')
  })

  it('never anything unregistered: reported after 24 h, never deleted', () => {
    expect(decide(entry({ registered: false, mtime: NOW - 100 * H }), P, NOW).decision).toBe('report')
    expect(decide(entry({ registered: false, ownerPane: 'closed', mtime: NOW - 100 * H }), P, NOW).decision).toBe('report')
  })
})

// ── the service: archive, verify, then remove ─────────────────────────────

interface Fake {
  host: ScratchGcHost
  dirs: ScratchEntry[]
  regs: ScratchRegistration[]
  live: Set<string>
  open: Set<string>
  panes: Record<string, 'open' | 'archived' | 'closed'>
  calls: string[]
  archive: (path: string, opts: { untouchedForMs: number }) => ArchiveResult
}

function fake(): Fake {
  const f: Fake = {
    host: null as unknown as ScratchGcHost, dirs: [], regs: [], live: new Set(), open: new Set(), panes: {}, calls: [],
    archive: (p) => ({ ok: true, archive: `/ud/scratch-gc/archive/${p.split('/').pop()}-20261003-1617.tgz`, files: 3, bytes: 1234 }),
  }
  f.host = {
    policy: () => P,
    listDirs: async () => f.dirs,
    liveSessionIds: async () => f.live,
    openPaths: async () => f.open,
    disk: async () => ({ freeBytes: 15 * 1024 ** 3, totalBytes: 926 * 1024 ** 3 }),
    remove: async (p) => { f.calls.push(`rm ${p}`) },
    trash: async (p) => { f.calls.push(`trash ${p}`); return true },
    appendLog: (l) => { f.calls.push(`log ${JSON.parse(l).archive ?? ''}`) },
    registrations: () => f.regs,
    forgetRegistration: (p) => { f.regs = f.regs.filter((r) => r.path !== p) },
    autoEnabled: () => true,
    ownerStatus: (id, live) => (live.has(id) ? { kind: 'live' } : { kind: 'ended', endedAt: NOW - 30 * H }),
    paneState: (id) => f.panes[id] ?? 'closed',
    archiveCopy: async (p, opts) => { f.calls.push(`archive ${p} quiet=${opts.untouchedForMs / H}h`); return f.archive(p, opts) },
    beginArchive: async (p) => `/ud/scratch-gc/archive/.markers/${p.split('/').pop()}`,
    changedSince: async () => false,
    endArchive: async () => {},
    containsGit: async () => 'yes' as const,
    protectedRoots: () => ['/Users/me'],
    scratchRoots: () => ROOTS,
    now: () => NOW,
    log: { info: () => {}, warn: () => {} },
  }
  return f
}

const copy = (name: string, ageH: number, bytes = 2 * 1024 ** 3): ScratchEntry => ({ path: `/private/tmp/${name}`, kind: 'hw-dir', ownerSessionId: null, mtime: NOW - ageH * H, bytes })
const reg = (name: string, over: Partial<ScratchRegistration> = {}): ScratchRegistration =>
  ({ path: `/private/tmp/${name}`, ownerSessionId: `pty-${name}`, ownerPaneId: `pane-${name}`, ownerName: `Agent ${name}`, registeredAt: NOW - 30 * H, ...over })

describe('311 service: a pass archives, then removes', () => {
  let f: Fake
  let svc: ScratchGcService
  beforeEach(() => { f = fake(); svc = new ScratchGcService(f.host) })

  it('623: the keeper re-proves two hours quiet even for a closed lane', async () => {
    f.dirs = [copy('hw-623-old', 3)]
    f.regs = [reg('hw-623-old', { laneId: '623' })]
    f.host.laneOpen = () => false
    f.archive = (_path, opts) => opts.untouchedForMs >= 2 * H
      ? { ok: false, why: 'a nested file changed in the last two hours' }
      : { ok: true, archive: '/unsafe.tgz', files: 1, bytes: 1 }
    await svc.scan()
    await svc.apply({ paths: ['/private/tmp/hw-623-old'], minimumIdleMs: 2 * H })
    expect(f.calls).toEqual(['archive /private/tmp/hw-623-old quiet=2h'])
    expect(f.regs).toHaveLength(1)
  })

  it('removes a copy whose pane closed 2 h+ ago — archive first, then rm, then the registration is forgotten', async () => {
    f.dirs = [copy('hw-298-author', 3)]
    f.regs = [reg('hw-298-author')]
    f.panes['pane-hw-298-author'] = 'closed'
    await svc.pass('timer')
    expect(f.calls).toEqual([
      'archive /private/tmp/hw-298-author quiet=2h',
      'rm /private/tmp/hw-298-author',
      'log /ud/scratch-gc/archive/hw-298-author-20261003-1617.tgz',
    ])
    expect(f.regs).toEqual([])
  })

  it('keeps a copy while its owner is running, even after 24 h untouched', async () => {
    f.dirs = [copy('hw-298-vclaude', 26)]
    f.regs = [reg('hw-298-vclaude')]
    f.panes['pane-hw-298-vclaude'] = 'open'
    f.live.add('pty-hw-298-vclaude')
    await svc.pass('timer')
    expect(f.calls).toEqual([])
  })

  it('KEEPS the copy when the archive fails (or finds something written since the scan) — nothing is removed', async () => {
    f.dirs = [copy('hw-311-author', 3)]
    f.regs = [reg('hw-311-author')]
    f.panes['pane-hw-311-author'] = 'closed'
    f.archive = () => ({ ok: false, why: 'written within the last 120 min (src/x.ts)' })
    await svc.pass('timer')
    expect(f.calls).toEqual(['archive /private/tmp/hw-311-author quiet=2h'])
    expect(f.regs).toHaveLength(1)
  })

  it('never touches a copy with a file open in it, a release tree, or an unregistered copy', async () => {
    f.dirs = [copy('hw-open-1', 30), copy('hw-264-release', 300), copy('hw-nobody-1', 300)]
    f.regs = [reg('hw-open-1'), reg('hw-264-release')]
    f.open.add('/private/tmp/hw-open-1/src/main.ts')
    await svc.pass('timer')
    expect(f.calls).toEqual([])
    const c = svc.report()!.candidates
    expect(c.find((x) => x.path.endsWith('hw-open-1'))).toMatchObject({ decision: 'keep', rule: 'guard' })
    expect(c.find((x) => x.path.endsWith('hw-264-release'))).toMatchObject({ decision: 'keep', rule: 'guard' })
    expect(c.find((x) => x.path.endsWith('hw-nobody-1'))).toMatchObject({ decision: 'report' })
  })

  it('a file opened between the scan and the removal stops it', async () => {
    f.dirs = [copy('hw-late-open', 30)]
    f.regs = [reg('hw-late-open')]
    await svc.scan()
    f.open.add('/private/tmp/hw-late-open/x')
    const r = await svc.apply({ trigger: 'test' })
    expect(r.skipped).toEqual([{ path: '/private/tmp/hw-late-open', reason: 'a file is open under it' }])
    expect(f.calls).toEqual([])
  })

  it('a pane re-opened since the scan keeps a copy whose basis was "owner gone"', async () => {
    f.dirs = [copy('hw-back', 3)]
    f.regs = [reg('hw-back')]
    f.panes['pane-hw-back'] = 'closed'
    await svc.scan()
    f.panes['pane-hw-back'] = 'open'
    const r = await svc.apply({ trigger: 'test' })
    expect(r.skipped).toEqual([{ path: '/private/tmp/hw-back', reason: 'its owner pane still exists: kept' }])
    expect(f.calls).toEqual([])
  })

  it('without an archive port nothing is removed (fail closed)', async () => {
    delete f.host.archiveCopy
    f.dirs = [copy('hw-298-author', 30)]
    f.regs = [reg('hw-298-author')]
    await svc.pass('timer')
    expect(f.calls).toEqual([])
    expect(svc.report()!.candidates[0]).toMatchObject({ decision: 'report', rule: 'no-archive' })
  })

  it('the human clean of named copies archives them too (never the trash), and a running young owner is still skipped', async () => {
    f.dirs = [copy('hw-young-closed', 1), copy('hw-young-live', 1)]
    f.regs = [reg('hw-young-closed'), reg('hw-young-live')]
    f.panes['pane-hw-young-closed'] = 'closed'
    f.live.add('pty-hw-young-live')
    await svc.scan()
    expect(svc.copies().map((c) => [c.path, c.decision, c.cleanable])).toEqual([
      ['/private/tmp/hw-young-closed', 'keep', true],
      ['/private/tmp/hw-young-live', 'keep', false],
    ])
    const r = await svc.apply({ confirm: true, paths: ['/private/tmp/hw-young-closed', '/private/tmp/hw-young-live'], reason: 'health-clean-copies' })
    expect(f.calls.slice(0, 2)).toEqual(['archive /private/tmp/hw-young-closed quiet=0h', 'rm /private/tmp/hw-young-closed'])
    expect(f.calls.some((c) => c.startsWith('trash'))).toBe(false)
    expect(r.deleted.map((d) => [d.path, d.archive])).toEqual([['/private/tmp/hw-young-closed', '/ud/scratch-gc/archive/hw-young-closed-20261003-1617.tgz']])
    expect(r.skipped.map((s) => s.path)).toEqual(['/private/tmp/hw-young-live'])
  })
})

// ── registerScratch records the owning pane, agent and lane ───────────────

describe('311 registerScratch', () => {
  type Handler = (req: unknown, res: unknown) => unknown
  function mount(callerPane: (req: Request) => { paneId: string; name: string | null } | null) {
    const routes = new Map<string, Handler>()
    const app = { get: (p: string, _a: unknown, h: Handler) => { routes.set(`GET ${p}`, h) }, post: (p: string, _a: unknown, h: Handler) => { routes.set(`POST ${p}`, h) } } as unknown as Express
    const registry = new RegistryCore([], ROOTS, () => NOW)
    installScratchGcApi(app, (() => {}) as never, {
      copyRoots: () => ['/private/tmp'],
      service: () => ({}) as never, registry: () => registry as never,
      callerSessionId: () => 'pty-lena', callerPane,
    })
    return { routes, registry }
  }
  async function post(h: Handler | undefined, body: unknown) {
    let status = 200, out: unknown
    const res = { status: (s: number) => { status = s; return res }, json: (b: unknown) => { out = b } }
    await h!({ body, header: () => undefined } as unknown as Request, res)
    return { status, body: out as Record<string, unknown> }
  }

  it('records the calling pane, the agent name and the lane — not only the PTY session', async () => {
    const { routes, registry } = mount(() => ({ paneId: 'pane-ce75', name: 'Lena Y. — Agent' }))
    const r = await post(routes.get('POST /api/resources/register-scratch'), { path: '/private/tmp/hw-311-author', lane: '311' })
    expect(r.status).toBe(200)
    expect(registry.list()).toEqual([{ path: '/private/tmp/hw-311-author', ownerSessionId: 'pty-lena', ownerPaneId: 'pane-ce75', ownerName: 'Lena Y. — Agent', laneId: '311', registeredAt: NOW }])
    expect(r.body.note).toBe(REGISTER_SCRATCH_NOTE)
    expect(REGISTER_SCRATCH_NOTE).toMatch(/pane closes or archives with 24 h untouched/)
    expect(REGISTER_SCRATCH_NOTE).toMatch(/Do not rm it yourself/)
  })

  it.each(['/private/tmp/other-review', '/private/tmp/nested/hw-534-review'])('loudly flags registered paths the scanner cannot reclaim: %s', async (path) => {
    const { routes } = mount(() => ({ paneId: 'pane-ce75', name: 'Lena' }))
    const r = await post(routes.get('POST /api/resources/register-scratch'), { path, lane: '534' })
    expect(r.status).toBe(200)
    expect(r.body.cleanupSupported).toBe(false)
    expect(r.body.note).toMatch(/WARNING.*resources.laneCopy/)
  })

  it('still registers when the pane cannot be resolved (owner = the session, as before)', async () => {
    const { routes, registry } = mount(() => { throw new Error('tab store not ready') })
    expect((await post(routes.get('POST /api/resources/register-scratch'), { path: '/private/tmp/hw-x' })).status).toBe(200)
    expect(registry.list()[0]).toEqual({ path: '/private/tmp/hw-x', ownerSessionId: 'pty-lena', registeredAt: NOW })
  })
})

// ── Health: below 30 GB, name the biggest copies and offer one click ───────

describe('311 Health: low disk names the biggest registered copies', () => {
  const GB = 1024 ** 3
  const scratch = (free: number, over: Partial<HealthScratch> = {}): HealthScratch => ({
    scannedAt: NOW, freeBytes: free, totalBytes: 926 * GB, reclaimableBytes: 0, deletableBytes: 0, sessions: 0, unregistered: 0, incomplete: false,
    reportBytes: 0, autoEnabled: true, pressure: free < 10 * GB ? 'pause' : free < 20 * GB ? 'gc' : 'ok',
    copies: [
      { path: '/private/tmp/hw-298-author', bytes: 3.1 * GB, ownerName: 'Lena Y. — Agent', reason: 'worker copy untouched 1 h (< 24 h)', cleanable: true },
      { path: '/private/tmp/hw-298-vclaude', bytes: 2.9 * GB, ownerName: 'Uma P. — Agent', reason: 'a file is open under it', cleanable: false },
      { path: '/private/tmp/hw-265-integrate', bytes: 2.5 * GB, ownerName: null, reason: 'untouched for 30 h — archived first', cleanable: true },
    ],
    ...over,
  })
  const findings = (s: HealthScratch) => scratchDisk({ now: NOW, scratch: s } as unknown as HealthSnapshot)

  it('below 30 GB: one line naming each copy, its owner and why, and a Clean action for the ones no guard holds', () => {
    const f = findings(scratch(25 * GB)).find((x) => x.code === 'low-disk-copies')!
    expect(f).toBeTruthy()
    expect(f.title).toBe('25 GB free — the 3 biggest lane copies hold 8.5 GB')
    expect(f.evidence).toEqual([
      '3.1 GB /private/tmp/hw-298-author — Lena Y. — Agent · worker copy untouched 1 h (< 24 h)',
      '2.9 GB /private/tmp/hw-298-vclaude — Uma P. — Agent · kept: a file is open under it',
      '2.5 GB /private/tmp/hw-265-integrate — owner unknown · untouched for 30 h — archived first',
    ])
    expect(f.actions).toEqual([{ id: 'scratch-clean-copies', kind: 'scratch-clean-copies', label: 'Clean 2 copies (5.6 GB)', mutates: true, humanOnly: true, params: { paths: ['/private/tmp/hw-298-author', '/private/tmp/hw-265-integrate'] } }])
  })

  it('at or above 30 GB: no such line', () => {
    expect(findings(scratch(SCRATCH_THRESHOLDS.copiesFreeBytes)).some((x) => x.code === 'low-disk-copies')).toBe(false)
  })

  it('red under pause pressure (< 10 GB)', () => {
    expect(findings(scratch(8 * GB)).find((x) => x.code === 'low-disk-copies')!.severity).toBe('red')
  })
})

describe('311 pre-311 registrations learn their pane', () => {
  it('adopts the pane (and name) of the still-live owner session, once, and never overwrites a recorded pane', () => {
    const core = new RegistryCore([
      { path: '/private/tmp/hw-309a-raw', ownerSessionId: 'pty-live', label: '309a raw', registeredAt: 1 },
      { path: '/private/tmp/hw-old', ownerSessionId: 'pty-gone', registeredAt: 1 },
      { path: '/private/tmp/hw-new', ownerSessionId: 'pty-live', ownerPaneId: 'pane-recorded', registeredAt: 1 },
    ], ROOTS, () => NOW)
    const resolve = (s: string) => (s === 'pty-live' ? { paneId: 'pane-live', name: 'Felix I. — Agent' } : null)
    expect(core.adoptOwnerPanes(resolve)).toBe(1)
    expect(core.list()).toEqual([
      { path: '/private/tmp/hw-309a-raw', ownerSessionId: 'pty-live', label: '309a raw', registeredAt: 1, ownerPaneId: 'pane-live', ownerName: 'Felix I. — Agent' },
      { path: '/private/tmp/hw-old', ownerSessionId: 'pty-gone', registeredAt: 1 },
      { path: '/private/tmp/hw-new', ownerSessionId: 'pty-live', ownerPaneId: 'pane-recorded', registeredAt: 1 },
    ])
    expect(core.adoptOwnerPanes(resolve)).toBe(0)
  })
})

// ── 311-r2 F1: who may (re-)register a copy ───────────────────────────────

describe('311-r2 registerScratch ownership (VERDICT-311 F1)', () => {
  const core = () => new RegistryCore([{ path: '/private/tmp/hw-busy-verifier', ownerSessionId: 'pty-A', ownerPaneId: 'pane-A', ownerName: 'Grace L. — Agent', laneId: '311', registeredAt: 1 }], ROOTS, () => NOW)

  it('refuses another session while the recorded owner is still there, and keeps the entry as it was', () => {
    const c = core()
    const r = c.register({ path: '/private/tmp/hw-busy-verifier', ownerSessionId: 'pty-B', ownerPaneId: 'pane-B', laneId: '999', ownerActive: (e) => e.ownerSessionId === 'pty-A' })
    expect(r).toMatchObject({ ok: false, error: expect.stringMatching(/already registered to Grace L\. — Agent, whose session or pane is still open/) })
    expect(c.list()[0]).toMatchObject({ ownerSessionId: 'pty-A', laneId: '311' })
  })

  it('a dead owner may be succeeded, but the lane stays the one recorded', () => {
    const c = core()
    expect(c.register({ path: '/private/tmp/hw-busy-verifier', ownerSessionId: 'pty-B', ownerPaneId: 'pane-B', laneId: '999', ownerActive: () => false })).toMatchObject({ ok: true, replaced: true })
    expect(c.list()[0]).toMatchObject({ ownerSessionId: 'pty-B', ownerPaneId: 'pane-B', laneId: '311' })
  })

  it('the same owner may re-register and change its own lane (or keep it by omitting one)', () => {
    const c = core()
    expect(c.register({ path: '/private/tmp/hw-busy-verifier', ownerSessionId: 'pty-A', laneId: '312', ownerActive: () => true }).ok).toBe(true)
    expect(c.list()[0].laneId).toBe('312')
    expect(c.register({ path: '/private/tmp/hw-busy-verifier', ownerSessionId: 'pty-A', ownerActive: () => true }).ok).toBe(true)
    expect(c.list()[0].laneId).toBe('312')
  })

  it('refuses a path born before the caller\'s session started (a dir the founder made by hand)', () => {
    const c = new RegistryCore([], ROOTS, () => NOW)
    expect(c.register({ path: '/private/tmp/hw-founder-notes', ownerSessionId: 'pty-C', pathBornAt: NOW - 10 * H, callerStartedAt: NOW - H })).toMatchObject({ ok: false, error: expect.stringMatching(/was created before your session started/) })
    expect(c.register({ path: '/private/tmp/hw-mine', ownerSessionId: 'pty-C', pathBornAt: NOW - 0.5 * H, callerStartedAt: NOW - H }).ok).toBe(true)
    expect(c.list().map((e) => e.path)).toEqual(['/private/tmp/hw-mine'])
  })
})

// ── 311-r2 F2: anything that changes during the archive keeps the copy ─────

describe('311-r2 changed while archiving (VERDICT-311 F2)', () => {
  it('a file written into the copy while it is archived keeps the copy (real marker, real find -newer)', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } = await import('fs')
    const { tmpdir } = await import('os')
    const { join } = await import('path')
    const ops = await import('./ops')
    const root = mkdtempSync(join(tmpdir(), 'hw311r2-'))
    const copyDir = join(root, 'hw-resumed')
    mkdirSync(copyDir); writeFileSync(join(copyDir, 'old.txt'), 'old')
    const t = (Date.now() - 48 * H) / 1000; utimesSync(join(copyDir, 'old.txt'), t, t); utimesSync(copyDir, t, t)
    const ctx = { archiveRoot: join(root, 'archive') } as never
    const f = fake()
    f.dirs = [{ path: copyDir, kind: 'hw-dir', ownerSessionId: null, mtime: NOW - 30 * H, bytes: 1 }]
    f.regs = [{ path: copyDir, ownerSessionId: 'pty-x', ownerPaneId: 'gone-pane', registeredAt: 1 }]
    f.host.scratchRoots = () => [root]
    f.host.beginArchive = (p) => ops.beginArchive(p, ctx)
    f.host.changedSince = (p, m) => ops.changedSince(p, m)
    f.host.endArchive = (m) => ops.endArchive(m, ctx)
    // The agent resumes in the copy while it is being archived.
    f.archive = () => { writeFileSync(join(copyDir, 'new-work.ts'), 'resumed'); return { ok: true, archive: '/a.tgz', files: 1, bytes: 1 } }
    try {
      const svc = new ScratchGcService(f.host)
      await svc.scan()
      const r = await svc.apply({ trigger: 'test' })
      expect(r.skipped).toEqual([{ path: copyDir, reason: 'changed while archiving: kept' }])
      expect(f.calls.filter((c) => c.startsWith('rm'))).toEqual([])
      expect(f.regs).toHaveLength(1)
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('a file opened in the copy while it is archived keeps the copy', async () => {
    const f = fake()
    f.dirs = [copy('hw-opened-late', 30)]
    f.regs = [reg('hw-opened-late')]
    f.archive = () => { f.open.add('/private/tmp/hw-opened-late/log.txt'); return { ok: true, archive: '/a.tgz', files: 1, bytes: 1 } }
    const svc = new ScratchGcService(f.host)
    await svc.scan()
    const r = await svc.apply({ trigger: 'test' })
    expect(r.skipped).toEqual([{ path: '/private/tmp/hw-opened-late', reason: 'changed while archiving: kept' }])
    expect(f.calls.some((c) => c.startsWith('rm'))).toBe(false)
  })

  it('without the marker ports nothing is removed (fail closed)', async () => {
    const f = fake()
    delete f.host.changedSince
    f.dirs = [copy('hw-no-marker', 30)]
    f.regs = [reg('hw-no-marker')]
    const r = await new ScratchGcService(f.host).pass('timer')
    expect(f.calls.some((c) => c.startsWith('rm'))).toBe(false)
    expect(r.lastRun?.skipped ?? 1).toBeGreaterThan(0)
  })
})

it('keeps a copy when its pane reopens during rescue, even before a process resumes', async () => {
  const f = fake()
  f.dirs = [copy('hw-reopen', 30)]
  f.regs = [reg('hw-reopen')]
  f.panes['pane-hw-reopen'] = 'closed'
  f.archive = () => { f.panes['pane-hw-reopen'] = 'open'; return { ok: true, archive: '/archive/rescue.tgz', files: 1, bytes: 1 } }
  const svc = new ScratchGcService(f.host)
  await svc.scan()
  const result = await svc.apply({ trigger: 'test' })
  expect(result.deleted).toEqual([])
  expect(result.skipped[0].reason).toBe('pane reopened while archiving: kept')
})
