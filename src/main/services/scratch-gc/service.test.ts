import { trackTempDir } from '../../test-support/temp-dirs'
import { describe, it, expect, beforeEach, afterAll } from 'vitest'
import { lsofKnownMissing, resetLsofMissingForTests, LSOF_MISSING_MESSAGE } from '../lsof-missing'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { parseRegistryFile, RegistryCore, ScratchRegistry } from './registry'
import { PROOFS_PER_SCAN, ScratchGcService, type ScratchEntry, type ScratchGcHost } from './service'
import { applyBashEditDiffCap, decide, parsePolicy, pressureLevel, RETENTION_DEFAULTS, type OwnerStatus, type PolicyEntry } from './policy'
import { SessionLedger } from './sessions'
import type { WorkProof } from './unique-work'

const H = 3_600_000
const NOW = 1_800_000_000_000
const ROOTS = ['/private/tmp/claude-501', '/private/tmp']

// ── registry ──────────────────────────────────────────────────────────────

describe('RegistryCore', () => {
  it('records the calling pane as owner, only for absolute paths under the scratch roots', () => {
    const r = new RegistryCore([], ROOTS, () => NOW)
    expect(r.register({ path: '/private/tmp/hw-lane-101010/', ownerSessionId: 'pty-1', label: 'lane copy' })).toMatchObject({ ok: true, entry: { path: '/private/tmp/hw-lane-101010', ownerSessionId: 'pty-1', label: 'lane copy', registeredAt: NOW }, replaced: false })
    expect(r.register({ path: '/private/tmp/hw-lane-101010', ownerSessionId: 'pty-2' })).toMatchObject({ ok: true, replaced: true })
    expect(r.ownerOf('/private/tmp/hw-lane-101010/')?.ownerSessionId).toBe('pty-2')
    expect(r.register({ path: '/private/tmp/hw-x', ownerSessionId: null })).toMatchObject({ ok: false })
    expect((r.register({ path: '/private/tmp/hw-x', ownerSessionId: null }) as { error: string }).error).toMatch(/calling pane/)
    expect(r.register({ path: 'relative/dir', ownerSessionId: 'pty-1' })).toMatchObject({ ok: false, error: 'path must be absolute' })
    expect(r.register({ path: '/private/tmp/../etc', ownerSessionId: 'pty-1' })).toMatchObject({ ok: false })
    expect(r.register({ path: '/Users/me/Work/Proj', ownerSessionId: 'pty-1' })).toMatchObject({ ok: false })
    expect((r.register({ path: '/Users/me/Work/Proj', ownerSessionId: 'pty-1' }) as { error: string }).error).toMatch(/only scratch under/)
    expect(r.register({ path: '/private/tmp', ownerSessionId: 'pty-1' })).toMatchObject({ ok: false }) // the root itself is not scratch
    expect(r.register({ path: '', ownerSessionId: 'pty-1' })).toMatchObject({ ok: false, error: 'path required' })
  })

  it('prunes entries whose dir is gone and removes on request', () => {
    const r = new RegistryCore([], ROOTS, () => NOW)
    r.register({ path: '/private/tmp/hw-a', ownerSessionId: 'p' }); r.register({ path: '/private/tmp/hw-b', ownerSessionId: 'p' })
    expect(r.prune((p) => p.endsWith('hw-b'))).toBe(1)
    expect(r.list().map((e) => e.path)).toEqual(['/private/tmp/hw-b'])
    expect(r.remove('/private/tmp/hw-b')).toBe(true)
    expect(r.remove('/private/tmp/hw-b')).toBe(false)
  })

  it('parses only well-formed files', () => {
    expect(parseRegistryFile(null)).toEqual([])
    expect(parseRegistryFile('{')).toEqual([])
    expect(parseRegistryFile(JSON.stringify({ version: 2, entries: [] }))).toEqual([])
    expect(parseRegistryFile(JSON.stringify({ version: 1, entries: [{ path: '/private/tmp/hw-a', ownerSessionId: 'p', registeredAt: 1 }, { path: 1 }] }))).toHaveLength(1)
  })
})

describe('ScratchRegistry (file)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hw-scratch-reg-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  it('persists atomically and reloads', () => {
    const file = join(dir, 'nested', 'registry.json')
    const a = new ScratchRegistry(file, ROOTS, () => NOW)
    expect(a.register({ path: '/private/tmp/hw-lane-1', ownerSessionId: 'pty-1', label: 'x' }).ok).toBe(true)
    expect(existsSync(file)).toBe(true)
    expect(existsSync(`${file}.tmp`)).toBe(false)
    const b = new ScratchRegistry(file, ROOTS, () => NOW)
    expect(b.list()).toEqual([{ path: '/private/tmp/hw-lane-1', ownerSessionId: 'pty-1', label: 'x', registeredAt: NOW }])
    b.remove('/private/tmp/hw-lane-1')
    expect(new ScratchRegistry(file, ROOTS).list()).toEqual([])
  })

  it('a corrupt file reads as empty and is overwritten on the next write', () => {
    const file = join(dir, 'corrupt.json')
    writeFileSync(file, '{ nope')
    const r = new ScratchRegistry(file, ROOTS, () => NOW)
    expect(r.list()).toEqual([])
    r.register({ path: '/private/tmp/hw-z', ownerSessionId: 'p' })
    expect(JSON.parse(readFileSync(file, 'utf8')).entries).toHaveLength(1)
  })
})

// ── policy (s2) ───────────────────────────────────────────────────────────

describe('retention policy', () => {
  const P = { ...RETENTION_DEFAULTS, hwDirOwnerGoneHours: 2 } // explicit legacy preference; default is now 24 h
  const e = (over: Partial<PolicyEntry>): PolicyEntry => ({ path: '/private/tmp/claude-501/p/s', kind: 'scratchpad', bytes: 1, mtime: NOW - 100 * H, owner: { kind: 'ended', endedAt: NOW - 100 * H }, ...over })

  it('guards win over every rule: protected, open file, this session, a live session', () => {
    expect(decide(e({ protected: true }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
    expect(decide(e({ openFiles: true }), P, NOW)).toMatchObject({ decision: 'keep', rule: 'guard' })
    expect(decide(e({ openUnknown: true }), P, NOW)).toMatchObject({ decision: 'keep', reason: 'could not check its open files', rule: 'guard' })
    expect(decide(e({ owner: { kind: 'current' } }), P, NOW)).toMatchObject({ decision: 'keep', reason: "this app's own session" })
    expect(decide(e({ owner: { kind: 'live' } }), P, NOW)).toMatchObject({ decision: 'keep', reason: 'its session is running' })
  })

  it('scratchpads: ended > 24 h → rescued first; younger → keep; foreign → report after 7 d', () => {
    expect(decide(e({}), P, NOW)).toMatchObject({ decision: 'delete', rule: 'hw-archive', basis: 'session-ended' })
    expect(decide(e({ owner: { kind: 'ended', endedAt: NOW - 23 * H } }), P, NOW).decision).toBe('keep')
    expect(decide(e({ owner: { kind: 'ended', endedAt: NOW - 30 * H }, mtime: NOW - 2 * H }), P, NOW).decision).toBe('keep') // written after it "ended"
    expect(decide(e({ owner: { kind: 'foreign' }, mtime: NOW - 8 * 24 * H }), P, NOW)).toMatchObject({ decision: 'report', rule: 'foreign' })
    expect(decide(e({ owner: { kind: 'foreign' }, mtime: NOW - 2 * 24 * H }), P, NOW).decision).toBe('keep')
  })

  it('bash-edit-diff: 48 h by birth, or when its session ended 24 h ago', () => {
    expect(decide(e({ kind: 'bash-edit-diff', owner: { kind: 'none' }, birth: NOW - 49 * H, mtime: NOW - H }), P, NOW).decision).toBe('delete')
    expect(decide(e({ kind: 'bash-edit-diff', owner: { kind: 'none' }, birth: NOW - 47 * H }), P, NOW).decision).toBe('keep')
    expect(decide(e({ kind: 'bash-edit-diff', owner: { kind: 'ended', endedAt: NOW - 25 * H }, birth: NOW - 26 * H }), P, NOW)).toMatchObject({ decision: 'delete', reason: /its session ended/ })
  })

  // 311 (founder, 3 Oct) replaces 231's "listed, never reaped": a REGISTERED copy goes by archive-then-delete (rule hw-archive) when
  // its lane closes, 2 h after its pane is closed or archived, or after 24 h untouched. Unregistered copies are still only listed.
  it('worker copies: lane closed → archive+delete; pane gone past configured quiet window → archive+delete; open or unknown owner → keep; young → keep; unregistered → listed', () => {
    // 311-r2 (PM ruling): a closed lane alone keeps the copy (its owner may still work in it).
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'ended', endedAt: NOW - H }, registered: true, laneOpen: false, mtime: NOW - H }), P, NOW).decision).toBe('delete')
    // The pane that cut the copy is gone: kept for 2 h untouched, then archived and removed.
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: true, laneOpen: true, ownerPaneGone: true, mtime: NOW - H }), P, NOW).decision).toBe('keep')
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: true, laneOpen: true, ownerPaneGone: true, mtime: NOW - 3 * H }), P, NOW)).toMatchObject({ decision: 'delete', rule: 'hw-archive', basis: 'owner-gone' })
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: false, ownerPaneGone: true, mtime: NOW - H }), P, NOW).decision).toBe('keep')
    // 24 h untouched goes whatever the lane says.
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: true, laneOpen: true, mtime: NOW - 30 * H }), P, NOW)).toMatchObject({ decision: 'keep' })
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: true, laneOpen: true, mtime: NOW - 2 * H }), P, NOW)).toMatchObject({ decision: 'keep', reason: 'its lane is open' })
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: true, laneOpen: null, mtime: NOW - 30 * H }), P, NOW).decision).toBe('keep')
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: true, laneOpen: null, mtime: NOW - 2 * H }), P, NOW).decision).toBe('keep')
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: false, mtime: NOW - 30 * H }), P, NOW)).toMatchObject({ decision: 'report', reason: 'unregistered worker copy idle 30 h — may hold undelivered work, you confirm' })
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'none' }, registered: false, mtime: NOW - 3 * H }), P, NOW).decision).toBe('keep')
    expect(decide(e({ kind: 'hw-dir', owner: { kind: 'live' }, registered: false, mtime: NOW - 300 * H }), P, NOW).decision).toBe('keep')
  })

  it('candidates keep 3, DMGs keep 2 plus the installed one, playwright 7 d, trash 24 h', () => {
    expect(decide(e({ kind: 'candidate-dist-pack', owner: { kind: 'none' }, rank: 2 }), P, NOW).decision).toBe('keep')
    expect(decide(e({ kind: 'candidate-dist-pack', owner: { kind: 'none' }, rank: 3 }), P, NOW).decision).toBe('delete')
    // 177 janitor: "keep the last two DMGs *and* the installed one" — the founder was on 172 while
    // 173-177 were published, so rank alone would have dropped the only build he could reinstall.
    expect(decide(e({ kind: 'dmg', owner: { kind: 'none' }, rank: 1 }), P, NOW).decision).toBe('keep')
    expect(decide(e({ kind: 'dmg', owner: { kind: 'none' }, rank: 2 }), P, NOW).decision).toBe('delete')
    expect(decide(e({ kind: 'dmg', owner: { kind: 'none' }, rank: 9, installed: true }), P, NOW)).toMatchObject({ decision: 'keep', reason: 'the build that is installed' })
    expect(decide(e({ kind: 'playwright-artifact', owner: { kind: 'none' }, mtime: NOW - 8 * 24 * H }), P, NOW).decision).toBe('delete')
    expect(decide(e({ kind: 'trash', owner: { kind: 'none' }, birth: NOW - 25 * H }), P, NOW).decision).toBe('delete')
    expect(decide(e({ kind: 'trash', owner: { kind: 'none' }, birth: NOW - 2 * H }), P, NOW).decision).toBe('keep')
  })

  it('the bash-edit-diff cap deletes the oldest kept entries until the bucket fits; guarded ones never', () => {
    const GB = 1024 ** 3
    const b = (n: string, ageH: number, bytes: number, decision: 'keep' | 'delete' = 'keep', guarded = false) => ({ path: n, kind: 'bash-edit-diff' as const, bytes, birth: NOW - ageH * H, mtime: NOW, decision, reason: '', rule: 'bash-edit-diff', guarded })
    const out = applyBashEditDiffCap([b('old', 40, 2 * GB), b('mid', 30, 2 * GB), b('new', 1, 1.5 * GB), b('open', 47, 2 * GB, 'keep', true), b('gone', 50, 1 * GB, 'delete'), { ...b('sp', 1, 9 * GB), kind: 'scratchpad' as const }], { ...RETENTION_DEFAULTS, bashEditDiffCapGB: 4 })
    expect(out.map((e) => [e.path, e.decision])).toEqual([['old', 'delete'], ['mid', 'delete'], ['new', 'keep'], ['open', 'keep'], ['gone', 'delete'], ['sp', 'keep']])
    expect(out[0].rule).toBe('bash-edit-diff-cap')
    expect(applyBashEditDiffCap([b('a', 1, 1 * GB)], RETENTION_DEFAULTS)[0].decision).toBe('keep')
  })

  it('policy overrides are bounded; pressure lines are 20 / 10 GB', () => {
    expect(parsePolicy({ scratchpadHours: 6, dmgsKeep: 0, bashEditDiffHours: 'x', extra: 1 })).toEqual({ scratchpadHours: 6 })
    expect(pressureLevel(null)).toBe('ok'); expect(pressureLevel(25 * 1024 ** 3)).toBe('ok'); expect(pressureLevel(15 * 1024 ** 3)).toBe('gc'); expect(pressureLevel(9 * 1024 ** 3)).toBe('pause')
  })
})

describe('session ledger', () => {
  it('observes panes, ends archived ones, closes the gone, keeps foreign unknown; round-trips through its file', () => {
    const dir = trackTempDir(mkdtempSync(join(tmpdir(), 'hw-ledger-')))
    let now = NOW
    const l = new SessionLedger(join(dir, 'sessions.json'), () => now)
    l.observe('A', { paneId: 'p1' })
    l.observe('B', { paneId: 'p2', endedAt: NOW - 30 * H, endReason: 'pane-archived' })
    const live = new Set(['a']), current = new Set(['a'])
    expect(l.status('A', live, current)).toEqual({ kind: 'current' })
    expect(l.status('B', live, new Set())).toEqual({ kind: 'ended', endedAt: NOW - 30 * H })
    expect(l.status('Z', live, new Set())).toEqual({ kind: 'foreign' })
    now += H
    expect(l.reconcile(new Set(['b']), new Set())).toEqual(['a']) // A no longer on a pane, no process → ended now
    expect(l.status('A', new Set(), new Set())).toEqual({ kind: 'ended', endedAt: now })
    l.observe('A', { paneId: 'p1' }) // woken: alive again
    expect(l.status('A', new Set(), new Set())).toEqual({ kind: 'live' })
    const again = new SessionLedger(join(dir, 'sessions.json'), () => now)
    expect(again.size()).toBe(2)
    rmSync(dir, { recursive: true, force: true })
  })
})

// ── service end to end with a fake host ───────────────────────────────────

interface Fake {
  host: ScratchGcHost
  dirs: ScratchEntry[]
  live: Set<string>
  open: Set<string>
  removed: string[]
  trashed: string[]
  log: string[]
  auto: boolean
  free: number
  statuses: Record<string, OwnerStatus>
  lanes: Record<string, boolean>
  failLsof: boolean
  failPs: boolean
  /** 231-r2: the unique-work proof per hw copy (default: proven clean). */
  proofs: Record<string, WorkProof>
  /** 231-r4: `.git` under a path (default: none). */
  gits: Record<string, 'yes' | 'no' | 'unknown'>
  /** 231-r5: test-output inspection per path (default: only known artifacts). */
  outputs: Record<string, string>
}
function fake(): Fake {
  const f: Fake = { host: null as unknown as ScratchGcHost, dirs: [], live: new Set(), open: new Set(), removed: [], trashed: [], log: [], auto: true, free: 100 * 1024 ** 3, statuses: {}, lanes: {}, failLsof: false, failPs: false, proofs: {}, gits: {}, outputs: {} }
  f.host = {
    listDirs: async () => f.dirs,
    liveSessionIds: async () => { if (f.failPs) throw new Error('ps failed'); return f.live },
    openPaths: async () => { if (f.failLsof) throw new Error('lsof timed out'); return f.open },
    disk: async () => ({ freeBytes: f.free, totalBytes: 900 * 1024 ** 3 }),
    remove: async (p) => { f.removed.push(p) },
    trash: async (p) => { f.trashed.push(p); return true },
    appendLog: (l) => { f.log.push(l) },
    registrations: () => [{ path: '/private/tmp/hw-lane-1', ownerSessionId: 'pty-1', laneId: '158/x', registeredAt: NOW - 50 * H }],
    forgetRegistration: () => {},
    autoEnabled: () => f.auto,
    ownerStatus: (id, live) => f.statuses[id] ?? (live.has(id) ? { kind: 'live' } : { kind: 'foreign' }),
    laneOpen: (id) => f.lanes[id] ?? null,
    proveNoUniqueWork: async (p) => f.proofs[p] ?? { verdict: 'none', why: 'fixture: proven clean' },
    containsGit: async (p) => f.gits[p] ?? 'no',
    inspectTestOutput: async (p) => (f.outputs[p] ? { ok: false as const, why: f.outputs[p] } : { ok: true as const, files: 1 }),
    protectedRoots: () => ['/Users/me', '/private/tmp/hormesis-founder-1'],
    scratchRoots: () => ROOTS,
    now: () => NOW,
    log: { info: () => {}, warn: () => {} },
  }
  return f
}
const sp = (sid: string, ageH: number, bytes = 1024 ** 3): ScratchEntry => ({ path: `/private/tmp/claude-501/proj/${sid}`, kind: 'scratchpad', ownerSessionId: sid, mtime: NOW - ageH * H, bytes })
/** Test output in a lane copy: one of the few kinds a pass still deletes on its own (231-r4 allowlist, 48 h). */
const bed = (name: string, ageH: number, bytes = 1024 ** 3): ScratchEntry => ({ path: `/private/tmp/hw-t/${name}`, kind: 'playwright-artifact', ownerSessionId: null, mtime: NOW - ageH * H, bytes })

describe('ScratchGcService (s2 policy)', () => {
  let f: Fake
  let svc: ScratchGcService
  beforeEach(() => { f = fake(); svc = new ScratchGcService(f.host) })

  it('classifies every kind: only allowlisted kinds go; lane copies, scratchpads (r5), dist-packs, DMGs, edit snapshots only report', async () => {
    f.dirs = [sp('ended', 30), sp('young', 30), sp('foreign', 10 * 24), sp('live', 100), sp('mine', 100), sp('recent-foreign', 2 * 24),
      { path: '/private/tmp/claude-501/bash-edit-diff/e1', kind: 'bash-edit-diff', ownerSessionId: null, mtime: NOW - H, birth: NOW - 50 * H, bytes: 70 * 1024 ** 2 },
      { path: '/private/tmp/hw-lane-1', kind: 'hw-dir', ownerSessionId: null, mtime: NOW - H, bytes: 5 * 1024 ** 2 },
      { path: '/private/tmp/hw-unreg', kind: 'hw-dir', ownerSessionId: null, mtime: NOW - 30 * H, bytes: 5 * 1024 ** 2 },
      { path: '/private/tmp/hormesis-founder-1/dist-pack', kind: 'candidate-dist-pack', ownerSessionId: null, mtime: NOW - H, bytes: 500 * 1024 ** 2, rank: 4 },
      { path: '/Users/me/Work/P/dist-pack/old.dmg', kind: 'dmg', ownerSessionId: null, mtime: NOW - H, bytes: 120 * 1024 ** 2, rank: 6 }]
    f.statuses = { ended: { kind: 'ended', endedAt: NOW - 30 * H }, young: { kind: 'ended', endedAt: NOW - 20 * H }, mine: { kind: 'current' } }
    f.live = new Set(['live']); f.lanes['158/x'] = false
    const r = await svc.scan()
    const by = Object.fromEntries(r.candidates.map((c) => [c.path.split('/').pop(), [c.decision, c.rule]]))
    expect(by).toEqual({
      ended: ['report', 'no-archive'], young: ['keep', 'scratchpad'], foreign: ['report', 'foreign'], live: ['keep', 'guard'], mine: ['keep', 'guard'], 'recent-foreign': ['keep', 'foreign'],
      // 311-r2: a staged lane copy 1 h old is kept (no lane-closed basis any more).
      e1: ['report', 'not-allowlisted'], 'hw-lane-1': ['report', 'no-archive'], 'hw-unreg': ['report', 'hw-dir'], 'dist-pack': ['report', 'not-allowlisted'], 'old.dmg': ['report', 'not-allowlisted'],
    })
    expect(r.foreign).toBe(1); expect(r.unregistered).toBe(1); expect(r.pressure).toBe('ok')
    expect(r.byKind.scratchpad).toMatchObject({ count: 6, deletable: 0 })
    expect(r.deletableBytes).toBe(0) // nothing here is a cache or a known test artifact
    expect(r.summary).toMatch(/reclaimable · .* by policy · .* needs your call \(1 foreign\) \(1 unregistered hw\) · 100 GB free/)
  })

  it('a pass deletes by policy once automatic GC is on, trashes when the disk has room, logs rule + reason, and reports report-only entries untouched', async () => {
    f.dirs = [bed('e1', 50), sp('ended', 30), sp('foreign', 10 * 24)]
    f.statuses = { ended: { kind: 'ended', endedAt: NOW - 30 * H } }
    const r = await svc.pass('timer')
    expect(f.trashed).toEqual(['/private/tmp/hw-t/e1']); expect(f.removed).toEqual([])
    expect(JSON.parse(f.log[0])).toMatchObject({ kind: 'playwright-artifact', rule: 'playwright', reason: 'auto:timer', trashed: true })
    expect(r.lastRun).toMatchObject({ trigger: 'timer', deleted: 1, trashedBytes: 1024 ** 3, freedBytes: 0 })
    // 231-r5: the ended session's scratch is listed for the founder, not reaped.
    expect(r.candidates.map((c) => [c.path.split('/').pop(), c.decision])).toEqual([['ended', 'report'], ['foreign', 'report']])
    expect(r.summary).toMatch(/last GC \d\d:\d\d freed 1 GB/)
  })

  it('under pressure nothing goes to the trash; below 10 GB the level is pause and the pressure tick runs a pass at most every 15 min', async () => {
    f.free = 9 * 1024 ** 3
    f.dirs = [bed('e1', 50)]
    expect(await svc.pressureTick()).toBe('pause')
    expect(f.removed).toEqual(['/private/tmp/hw-t/e1']); expect(f.trashed).toEqual([])
    expect(svc.pressure()).toBe('pause')
    f.dirs = [bed('e2', 50)]
    await svc.pressureTick()
    expect(f.removed).toHaveLength(1) // within the 15 min gap: no second pass
  })

  it('before the first confirm a pass only reports; a confirm deletes and may name report-only entries; a stale or foreign path is refused', async () => {
    f.auto = false
    withRescue(f.host)
    f.dirs = [sp('ended', 30), sp('foreign', 10 * 24)]
    f.statuses = { ended: { kind: 'ended', endedAt: NOW - 30 * H } }
    await svc.pass('startup')
    expect(f.trashed).toEqual([]); expect(f.removed).toEqual([])
    expect((await svc.apply({})).error).toBe('not confirmed')
    const r = await svc.apply({ confirm: true, paths: ['/private/tmp/claude-501/proj/foreign', '/private/tmp/claude-501/proj/ended', '/nope'] })
    expect(r.deleted.map((d) => d.path.split('/').pop()).sort()).toEqual(['ended', 'foreign'])
    expect(r.skipped).toEqual([{ path: '/nope', reason: 'not in the current deletable set (rescan, or it is kept)' }])
  })

  it('re-checks at rm time: an owner running again, this app\'s own session or an open file is skipped; a failing rm is reported', async () => {
    withRescue(f.host)
    f.dirs = [sp('a', 30), sp('b', 30), sp('c', 30), sp('d', 30)]
    for (const id of ['a', 'b', 'c', 'd']) f.statuses[id] = { kind: 'ended', endedAt: NOW - 30 * H }
    await svc.scan()
    f.live = new Set(['a']); f.statuses.b = { kind: 'current' }; f.open = new Set(['/private/tmp/claude-501/proj/c/x.log'])
    f.host.trash = async () => false
    f.host.remove = async (p) => { if (p.endsWith('/d')) throw new Error('EPERM'); f.removed.push(p) }
    const r = await svc.apply({ confirm: true, paths: f.dirs.map((d) => d.path) })
    expect(r.deleted).toEqual([])
    expect(r.skipped.map((s) => [s.path.split('/').pop(), s.reason])).toEqual([['a', 'owner is running again'], ['b', "this app's own session"], ['c', 'a file is open under it'], ['d', 'archive or rm failed: EPERM']])
  })

  it('a missing lsof binary blocks every deletion, reaches the main log once across scans, and is remembered for the health check', async () => {
    resetLsofMissingForTests()
    const warned: string[] = []
    f.host.log = { info: () => {}, warn: (m: string) => { warned.push(m) } }
    f.dirs = [bed('e1', 50)]
    f.host.openPaths = async (paths) => ({ open: new Set(), unchecked: new Set(paths), method: 'per-dir', notes: [], lsofMissing: true })
    const r = await svc.pass('timer')
    expect(r.deletableBytes).toBe(0); expect(f.trashed).toEqual([]); expect(f.removed).toEqual([])
    await svc.pass('timer')
    expect(f.trashed).toEqual([])
    expect(warned.filter((m) => m.includes(LSOF_MISSING_MESSAGE))).toHaveLength(1)
    expect(lsofKnownMissing()).toBe(true)
    resetLsofMissingForTests()
  })

  it('when lsof fails outright nothing is deletable; when ps fails every owner counts as live; a scan with no live set never deletes', async () => {
    f.dirs = [bed('e1', 50)]
    f.failLsof = true
    let r = await svc.pass('timer')
    expect(r.errors[0]).toMatch(/open files/); expect(r.deletableBytes).toBe(0); expect(f.trashed).toEqual([])
    f.failLsof = false
    expect((await svc.scan()).deletableBytes).toBe(1024 ** 3) // the same entry IS deletable once lsof answers
    f.dirs = [sp('ended', 30)]; f.statuses = { ended: { kind: 'ended', endedAt: NOW - 30 * H } }
    f.failPs = true
    r = await svc.pass('timer')
    expect(r.errors[0]).toMatch(/processes/); expect(r.candidates[0].decision).toBe('keep'); expect(f.trashed).toEqual([])
  })

  /**
   * 231: `lsof +D /private/tmp/claude-501` took 71 s against a 30 s timeout on the founder's Mac and turned
   * every pass into "0 B reclaimable" at 13 GB free. An entry whose check fails is kept ON ITS OWN; the
   * scan stays complete and the rest of it proceeds.
   */
  it('one entry whose open-file check fails is kept on its own; the rest of the pass still deletes (231)', async () => {
    f.dirs = [bed('stuck', 50), bed('free', 50), bed('busy', 50)]
    const asked: string[][] = []
    f.host.openPaths = async (paths) => {
      asked.push([...paths])
      return { open: new Set(['/private/tmp/hw-t/busy/x']), unchecked: new Set(['/private/tmp/hw-t/stuck']), method: 'per-dir' as const, notes: ['1 of 3 entries unchecked (kept)'] }
    }
    const r = await svc.pass('pressure:gc')
    expect(r.errors).toEqual([])
    expect(r.unchecked).toBe(1)
    expect(Object.fromEntries(r.candidates.map((c) => [c.path.split('/').pop(), c.reason]))).toEqual({ stuck: 'could not check its open files', busy: 'a file is open under it' })
    expect(f.trashed).toEqual(['/private/tmp/hw-t/free'])
    expect(r.lastRun).toMatchObject({ deleted: 1 })
    // The scan asks about the ENTRIES (not the roots); apply re-asks about exactly what it will delete.
    expect(asked).toEqual([f.dirs.map((d) => d.path), ['/private/tmp/hw-t/free']])
  })

  it('apply re-checks the entry it is about to delete and skips one that became uncheckable', async () => {
    f.dirs = [bed('a', 50), bed('b', 50)]
    await svc.scan()
    f.host.openPaths = async () => ({ open: new Set<string>(), unchecked: new Set(['/private/tmp/hw-t/a']), method: 'per-dir' as const, notes: [] })
    const r = await svc.apply({ confirm: true })
    expect(r.deleted.map((d) => d.path.split('/').pop())).toEqual(['b'])
    expect(r.skipped).toEqual([{ path: '/private/tmp/hw-t/a', reason: 'could not check its open files' }])
  })

  /**
   * 231-r4 (PM ruling, after VERDICT-223-janitor-r3.md): no proof of emptiness makes a lane copy deletable by a pass —
   * r1-r3 each found a new place to hide work (a dirty worktree, an unpushed commit, a repo 8 levels deep, an ignored
   * out/REPORT.md, a reflog-only commit, node_modules/.notes). A pass REPORTS every copy; its unique-work line says why.
   */
  // 311-r2: hw copies the human decides on (here an unregistered one, idle 30 h) are never deleted by a pass, whatever the
  // unique-work check says; the check still words the report line.
  it('an unregistered lane copy is never deleted by a pass, whatever its unique-work check says; the check words the report line (231-r4)', async () => {
    const hw = (n: string): ScratchEntry => ({ path: `/private/tmp/${n}`, kind: 'hw-dir', ownerSessionId: null, mtime: NOW - 30 * H, bytes: 2 * 1024 ** 3 })
    f.dirs = [hw('hw-lane-2')]
    for (const [proof, line] of [
      [{ verdict: 'none', why: 'equals its base + the delivered patch (3 file(s))' }, /no unique work found \(equals its base/],
      [{ verdict: 'found', why: 'commit 038002e in . survives only in the reflog' }, /holds work: commit 038002e in \. survives only in the reflog/],
      [{ verdict: 'unknown', why: 'no registered base to compare with' }, /unique work not ruled out: no registered base/],
    ] as Array<[WorkProof, RegExp]>) {
      f.proofs['/private/tmp/hw-lane-2'] = proof
      const r = await new ScratchGcService(f.host).pass('pressure:gc')
      expect(r.candidates[0]).toMatchObject({ decision: 'report', rule: 'hw-dir', proof, reason: expect.stringMatching(line) })
      expect(r.deletableBytes).toBe(0)
    }
    expect(f.trashed).toEqual([]); expect(f.removed).toEqual([])
  })

  it('an allowlisted entry holding a git repository — or one that could not be searched — is reported, at scan and again at removal (231-r4/r5)', async () => {
    const tr = (n: string): ScratchEntry => ({ path: `/u/trash/${n}`, kind: 'trash', ownerSessionId: null, mtime: NOW - 30 * H, birth: NOW - 30 * H, bytes: 1024 ** 2 })
    f.dirs = [bed('a', 50), tr('b'), tr('c')]
    f.gits['/private/tmp/hw-t/a'] = 'yes'; f.gits['/u/trash/b'] = 'unknown'
    f.auto = false
    const r = await svc.pass('timer')
    expect(Object.fromEntries(r.candidates.map((c) => [c.path.split('/').pop(), [c.decision, c.rule]]))).toEqual({ a: ['report', 'contains-git'], b: ['report', 'contains-git'], c: ['delete', 'trash'] })
    expect(r.candidates[0].reason).toMatch(/it contains a git repository/); expect(r.candidates[1].reason).toMatch(/could not be checked for a git repository/)
    // A repo appears under c after the scan: the automatic delete is refused at the moment of removal.
    f.gits['/u/trash/c'] = 'yes'
    const a = await svc.apply({ confirm: true })
    expect(a.deleted).toEqual([]); expect(a.skipped).toEqual([{ path: '/u/trash/c', reason: expect.stringMatching(/it contains a git repository/) }])
    // A host with no git check deletes nothing automatically.
    delete f.host.containsGit; delete f.gits['/u/trash/c']
    expect((await new ScratchGcService(f.host).scan()).deletableBytes).toBe(0)
  })

  it('test output goes only when everything in it is a known artifact older than 48 h; anything else is reported (231-r5)', async () => {
    f.dirs = [bed('clean', 50), bed('notes', 50), bed('fresh', 50)]
    f.outputs['/private/tmp/hw-t/notes'] = 'NOTES.md is not a known test artifact'
    f.outputs['/private/tmp/hw-t/fresh'] = 'video.webm is younger than 48 h'
    const r = await svc.pass('pressure:gc')
    expect(Object.fromEntries(svc.report()!.candidates.map((c) => [c.path.split('/').pop(), [c.decision, c.rule]]))).toEqual({ notes: ['report', 'test-output'], fresh: ['report', 'test-output'] })
    expect(f.trashed).toEqual(['/private/tmp/hw-t/clean'])
    expect(r.candidates[0].reason).toMatch(/NOTES\.md is not a known test artifact — you confirm/)
    // No inspection available → nothing in test output is deleted automatically.
    delete f.host.inspectTestOutput
    f.dirs = [bed('clean2', 50)]
    expect((await new ScratchGcService(f.host).scan()).candidates[0]).toMatchObject({ decision: 'report', reason: expect.stringMatching(/no test-output inspection available/) })
  })

  it('the unique-work check is report detail with a bounded cost: at most PROOFS_PER_SCAN new checks a scan, cached by mtime (231-r4)', async () => {
    let calls = 0
    f.host.proveNoUniqueWork = async () => { calls++; return { verdict: 'unknown', why: 'fixture' } }
    f.dirs = Array.from({ length: PROOFS_PER_SCAN + 3 }, (_, i) => ({ path: `/private/tmp/hw-idle-${i}`, kind: 'hw-dir' as const, ownerSessionId: null, mtime: NOW - 30 * H, bytes: 1024 ** 2 }))
    let r = await svc.scan()
    expect(calls).toBe(PROOFS_PER_SCAN)
    expect(r.candidates.filter((c) => /check pending/.test(c.reason))).toHaveLength(3)
    r = await svc.scan()
    expect(calls).toBe(PROOFS_PER_SCAN + 3) // only the 3 pending ones; the rest come from the cache
    expect(r.candidates.every((c) => c.decision === 'report' && /unique work not ruled out/.test(c.reason))).toBe(true)
  })

  it('an entry that is a link, or reached through one, is listed and never deleted — not by a pass, not by a confirm (231-r2)', async () => {
    const through = { path: '/private/tmp/hw-vd231-link/test-results', kind: 'playwright-artifact' as const, ownerSessionId: null, mtime: NOW - 10 * 24 * H, bytes: 0, link: true, linkTarget: '/Users/me/outside-repo/test-results' }
    f.dirs = [through]
    const r = await svc.pass('pressure:gc')
    expect(r.candidates[0]).toMatchObject({ decision: 'report', rule: 'link', reason: expect.stringMatching(/symbolic link → \/Users\/me\/outside-repo\/test-results: never followed/) })
    const a = await svc.apply({ confirm: true, paths: [through.path] })
    expect(a.deleted).toEqual([]); expect(a.skipped).toEqual([{ path: through.path, reason: 'a symbolic link: never deleted' }])
    expect(f.trashed).toEqual([]); expect(f.removed).toEqual([])
  })

  it('concurrent scans share one pass', async () => {
    let calls = 0
    f.host.listDirs = async () => { calls++; return [] }
    await Promise.all([svc.scan(), svc.scan(), svc.scan()])
    expect(calls).toBe(1)
  })
})


function withRescue(host: ScratchGcHost): void {
  host.archiveCopy = async () => ({ ok: true, archive: '/fixture/rescue.tgz', files: 1, bytes: 1 })
  host.beginArchive = async () => 'marker'
  host.changedSince = async () => false
}
