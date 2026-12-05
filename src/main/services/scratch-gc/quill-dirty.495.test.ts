import { describe, expect, it } from 'vitest'
import { decide, RETENTION_DEFAULTS, type PolicyEntry } from './policy'
import { ScratchGcService, type ArchiveResult, type ScratchEntry, type ScratchGcHost } from './service'
import type { ScratchRegistration } from './registry'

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
    paneState: (id) => f.panes[id] ?? null,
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

it('dirty SSD lane copy must survive cleanup even when idle and archived successfully', async () => {
  const f = fake()
  const path = '/Volumes/HormesisSSD0/hormesis-worktrees/billy/scratch/hw-dirty'
  f.dirs = [{ path, kind: 'hw-dir', ownerSessionId: null, mtime: NOW - 30 * H, bytes: 1 }]
  f.regs = [{ path, ownerSessionId: 'gone', ownerPaneId: 'closed-owner', registeredAt: NOW - 30 * H }]
  f.panes['closed-owner'] = 'closed'
  f.host.scratchRoots = () => ['/Volumes/HormesisSSD0/hormesis-worktrees/billy/scratch']
  f.host.proveNoUniqueWork = async () => ({ verdict: 'found', why: 'dirty tracked file' })
  await new ScratchGcService(f.host).pass('timer')
  expect(f.calls.filter(c => c.startsWith('rm ')), 'dirty copies are kept, not archived and removed').toEqual([])
})

it.each(['unknown', 'missing', 'changed', 'confirmed', 'clean'] as const)('SSD archive policy %s stays fail-closed except proven clean', async (kind) => {
  const f = fake(), path = '/Volumes/HormesisSSD0/hormesis-worktrees/billy/scratch/hw-proof'
  f.dirs = [{ path, kind: 'hw-dir', ownerSessionId: null, mtime: NOW - 30 * H, bytes: 1 }]
  f.regs = [{ path, ownerSessionId: 'gone', ownerPaneId: 'closed-owner', registeredAt: NOW - 30 * H }]
  f.panes['closed-owner'] = 'closed'
  f.host.scratchRoots = () => ['/Volumes/HormesisSSD0/hormesis-worktrees/billy/scratch']
  let changed = false
  if (kind !== 'missing') f.host.proveNoUniqueWork = async () => ({ verdict: kind === 'unknown' ? 'unknown' : changed || kind === 'confirmed' ? 'found' : 'none', why: 'probe' })
  f.archive = () => { changed = kind === 'changed'; return { ok: true, archive: '/archive/proof.tgz', files: 1, bytes: 1 } }
  const service = new ScratchGcService(f.host)
  await service.scan()
  await service.apply(kind === 'confirmed' ? { confirm: true, paths: [path] } : {})
  expect(f.calls.filter(c => c.startsWith('rm '))).toEqual(kind === 'clean' ? ['rm ' + path] : [])
})
