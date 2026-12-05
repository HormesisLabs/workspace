import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { trackTempDir } from '../../test-support/temp-dirs'
import { gitRun, type GitRun } from '../worker-trees/host'
import { rowState } from './board'
import { briefFor } from './events'
import { leadLine, type LeadBus } from './lead-events'
import { newLane } from './machine'
import { LaneService, type LaneServicePorts } from './service'
import { laneMergedCheck, laneWorkFacts, proveMerged, type LaneWorkFacts } from './ship-proof'
import { MemoryLaneStore } from './store'
import type { LaneBranch, LaneRecord, LaneShippedIn } from './schema'
import { laneMergeFacts } from '../../../shared/lanes'

/**
 * 694 lane 5a. r4 (the agent's ruling, after three review rounds): NOTHING closes a lane on its own. There is no ship tick
 * and `drop({ because: 'shipped' })` runs no proof: it records the lead's word ("closed by its lead as shipped, not
 * verified"). Lanes ship as they did, when a lead merges or ships them. The backlog gets a READ-ONLY report instead
 * (`lanes.status({ mergedReport: true })`): open lanes whose delivered commit is an ancestor of the target tip, with
 * branch, sha, merge commit, age and the dirty/untracked state of the branch's checkout or the owner's tree. Kept from
 * r1–r3: merged ≠ released in words, the single 48 h nudge, no fold (a lane leaves Pulse only when closed), and the lane
 * bus fixes (697: the review as it was; 705: no T2 pass on a waiver over an assigned reviewer). r5 (the ruling after
 * round 4): the drop and its work check are base 482's again; what they miss on base is listed as follow-ups.
 */

// ── real git ────────────────────────────────────────────────────────────
const root = trackTempDir(realpathSync(mkdtempSync(join(tmpdir(), 'hw-694-5-'))))
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }) }).trim()
let n = 0
const T0 = Date.parse('2026-10-20T00:00:00Z')
const write = (dir: string, rel: string, text: string) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text) }

/** main with two files; lane branch `hw/w` in its own worktree: two commits (a.ts, then b.ts) plus lane evidence. */
function rig() {
  const repo = join(root, `repo${n++}`)
  mkdirSync(repo, { recursive: true })
  g(repo, 'init', '-q', '-b', 'main')
  write(repo, 'a.ts', 'export const a = 1\n// keep a\n'); write(repo, 'b.ts', 'export const b = 1\n// keep b\n'); write(repo, 'c.ts', 'export const c = 1\n')
  g(repo, 'add', '.'); g(repo, 'commit', '-q', '-m', 'init')
  const tree = `${repo}-wt`
  g(repo, 'worktree', 'add', '-q', '-b', 'hw/w', tree)
  write(tree, 'a.ts', 'export const a = 2\n// keep a\n'); g(tree, 'add', '.'); g(tree, 'commit', '-q', '-m', 'lane: a = 2')
  write(tree, 'b.ts', 'export const b = 2\n// keep b\n'); write(tree, 'tmp/next/lane/DELIVERY.md', 'evidence\n'); g(tree, 'add', '.'); g(tree, 'commit', '-q', '-m', 'lane: b = 2, delivery note')
  const head = g(tree, 'rev-parse', 'HEAD')
  return { repo, tree, head }
}
// The report's merged check (`proveMerged`); `findShipped` is base 482's again in r5 (the work check's discount).
const proof = async (r: { repo: string; head: string }) => (await proveMerged({ git: gitRun, repo: r.repo, baseRef: 'refs/heads/main', head: r.head, since: T0 })).proof
const onMain = (r: { repo: string }, files: Record<string, string>, subject: string) => {
  for (const [rel, text] of Object.entries(files)) write(r.repo, rel, text)
  g(r.repo, 'add', '.'); g(r.repo, 'commit', '-q', '-m', subject)
  return g(r.repo, 'rev-parse', 'HEAD')
}
/** Another branch merged into main (a later, unrelated merge commit). */
const mergeOther = (r: { repo: string }, name: string) => {
  g(r.repo, 'branch', name, 'main'); g(r.repo, 'checkout', '-q', name)
  write(r.repo, `${name}.ts`, `export const ${name} = 1\n`); g(r.repo, 'add', '.'); g(r.repo, 'commit', '-q', '-m', `${name} work`)
  g(r.repo, 'checkout', '-q', 'main'); g(r.repo, 'merge', '-q', '--no-ff', '-m', `Merge ${name}`, name)
  return g(r.repo, 'rev-parse', 'HEAD')
}
/** r3 has no fold field; a record an r1/r2 build wrote may still carry one. */
const folded = (r: unknown) => (r as { foldedFromPulse?: unknown } | undefined)?.foldedFromPulse

describe('694 5a r4: the report\'s merged check (read only): the delivered commit is in the base, nothing else', () => {
  it('a merge of the passed commit is found, naming the merge commit (how: commit)', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--no-ff', '-m', 'Merge hw/w', 'hw/w')
    expect(await proof(r)).toMatchObject({ how: 'commit', sha: g(r.repo, 'rev-parse', 'HEAD'), release: null, on: 'main' })
  })

  it('a fast-forward (the passed head is on the base, no merge commit) is proof by the commit itself', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--ff-only', 'hw/w')
    expect(await proof(r)).toMatchObject({ how: 'commit', sha: r.head })
  })

  it('the commit that BROUGHT it in is named: after a fast-forward, a later unrelated merge is not its merge; after two merges, the first is', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--ff-only', 'hw/w')
    mergeOther(r, 'other')
    expect(await proof(r)).toMatchObject({ how: 'commit', sha: r.head })
    const s = rig()
    g(s.repo, 'merge', '-q', '--no-ff', '-m', 'Merge hw/w', 'hw/w')
    const first = g(s.repo, 'rev-parse', 'HEAD')
    mergeOther(s, 'later')
    expect(await proof(s)).toMatchObject({ how: 'commit', sha: first })
  })

  it('r3: a squash is no proof (no commit of the lane is on the base), with or without its evidence: the lane stays open', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--squash', 'hw/w'); g(r.repo, 'rm', '-q', '-r', '--cached', 'tmp'); g(r.repo, 'commit', '-q', '-m', 'Squash 694-5 (lane hygiene)')
    expect(await proof(r)).toBeNull()
    const s = rig()
    g(s.repo, 'merge', '-q', '--squash', 'hw/w'); g(s.repo, 'commit', '-q', '-m', 'Squash with notes')
    expect(await proof(s)).toBeNull()
  })

  it('r3: the lane commits cherry-picked one by one (a rebase merge) are no proof either', async () => {
    const r = rig()
    const [first, second] = g(r.repo, 'rev-list', '--reverse', 'main..hw/w').split('\n')
    onMain(r, { 'c.ts': 'export const c = 2\n' }, 'another lane')
    g(r.repo, 'cherry-pick', first); g(r.repo, 'cherry-pick', second)
    expect(await proof(r)).toBeNull()
  })

  it('r3: the same content in a release commit is no proof: the lane says why and stays open', async () => {
    const r = rig()
    onMain(r, { 'a.ts': 'export const a = 2\n// keep a\n', 'b.ts': 'export const b = 2\n// keep b\n' }, 'release: release999 (alpha) — the lane, by content')
    const p = await proveMerged({ git: gitRun, repo: r.repo, baseRef: 'refs/heads/main', head: r.head, since: T0 })
    expect(p.proof).toBeNull()
    expect(p.why).toMatch(/is not in main/)
  })

  it('an unrelated commit with the same subject line is no proof; nor is a partly merged change', async () => {
    const r = rig()
    onMain(r, { 'c.ts': 'export const c = 2\n' }, 'lane: b = 2, delivery note')
    expect(await proof(r)).toBeNull()
    const s = rig()
    g(s.repo, 'cherry-pick', g(s.repo, 'rev-list', '--reverse', 'main..hw/w').split('\n')[0])
    expect(await proof(s)).toBeNull()
  })

  it('merged on the remote is merged: a merge on origin/main, before local main is pulled, is found there', async () => {
    const r = rig()
    g(r.repo, 'branch', 'pushed', 'main'); g(r.repo, 'checkout', '-q', 'pushed')
    g(r.repo, 'merge', '-q', '--no-ff', '-m', 'Merge hw/w (pushed)', 'hw/w')
    const merge = g(r.repo, 'rev-parse', 'HEAD')
    g(r.repo, 'update-ref', 'refs/remotes/origin/main', merge); g(r.repo, 'checkout', '-q', 'main'); g(r.repo, 'branch', '-q', '-D', 'pushed')
    expect(await proof(r)).toMatchObject({ how: 'commit', sha: merge, on: 'origin/main' })
  })

  it('merged is not released: a plain merge names no release; a release tag that holds it names one', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--no-ff', '-m', 'Merge hw/w', 'hw/w')
    expect((await proof(r))?.release ?? null).toBeNull()
    g(r.repo, 'tag', 'founder.347')
    expect(await proof(r)).toMatchObject({ how: 'commit', release: 'founder.347' })
  })

  it('r3: a base that moves while the proof runs is no proof this time (rewound: nothing; advanced: found on the next check)', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--no-ff', '-m', 'Merge hw/w', 'hw/w')
    let move: (() => void) | null = () => { g(r.repo, 'reset', '-q', '--hard', 'HEAD^') }
    // The move lands right after git said the commit is in the base, before the proof is returned.
    const git: GitRun = async (cwd, args, limit) => {
      const out = await gitRun(cwd, args, limit)
      if (move && args[0] === 'merge-base' && args[1] === '--is-ancestor' && args[2] === r.head && out.ok) { const m = move; move = null; m() }
      return out
    }
    const input = { git, repo: r.repo, baseRef: 'refs/heads/main', head: r.head, since: T0 }
    expect((await proveMerged(input)).proof, 'rewound while it was checked').toBeNull()
    expect(await proof(r), 'and indeed not merged now').toBeNull()
    const s = rig()
    g(s.repo, 'merge', '-q', '--no-ff', '-m', 'Merge hw/w', 'hw/w')
    move = () => { onMain(s, { 'c.ts': 'export const c = 5\n' }, 'another lane, meanwhile') }
    const moving = { ...input, repo: s.repo, head: s.head }
    const git2: GitRun = async (cwd, args, limit) => {
      const out = await gitRun(cwd, args, limit)
      if (move && args[0] === 'merge-base' && args[1] === '--is-ancestor' && args[2] === s.head && out.ok) { const m = move; move = null; m() }
      return out
    }
    expect((await proveMerged({ ...moving, git: git2 })).proof, 'advanced while it was checked: asked again next time').toBeNull()
    expect((await proveMerged({ ...moving, git: git2 })).proof, 'the next check, on still tips').toMatchObject({ how: 'commit' })
  })
})

// ── the service, with fake ports ─────────────────────────────────────────
const NOW = Date.parse('2026-11-25T12:00:00Z')
const H = 3_600_000
const B: LaneBranch = { name: 'hw/w', head: 'c'.repeat(40), main: '/repo', baseBranch: 'main' }
const MERGED: LaneShippedIn = { release: null, sha: 'e'.repeat(40), at: NOW - H, how: 'commit', on: 'main' }
const CLEAN: LaneWorkFacts = { repo: '/repo', branch: 'hw/w', tip: B.head, baseRef: 'refs/heads/main', tree: '/wt', unreleased: [], uncommitted: [], shipped: null }

function svcRig(over: Partial<LaneServicePorts> = {}) {
  const clock = { now: NOW }
  const store = new MemoryLaneStore()
  const briefs: Array<{ to: string; kind: string; text: string }> = []
  const lead: Array<{ kind: string; line: string }> = []
  const checks: string[] = []
  let proofNow: LaneShippedIn | null = null
  const leadBus = { emit: (r: LaneRecord, kind: string, extra?: { reason?: string }) => { lead.push({ kind, line: extra?.reason ?? r.id }); return null }, note() {}, watch: () => ({ events: [], cursor: 0 }) } as unknown as LeadBus
  const ports: LaneServicePorts = {
    store,
    pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'p', lastOutputAt: null }),
    brief: async (t, text, kind) => { briefs.push({ to: t.paneId, kind, text }); return { status: 'delivered', detail: 'typed' } },
    runGate: async () => ({ ok: true, summary: 'ok', durationMs: 1 }),
    sha256: async () => 'a'.repeat(64), fileExists: () => true, escalate: () => {}, inbox: () => {},
    laneWork: async () => CLEAN,
    mergedCheck: async (r) => { checks.push(r.id); return proofNow ? { proof: proofNow } : { proof: null, why: 'not in main' } },
    leadBus, now: () => clock.now, log: { info() {}, warn() {} },
    ...over,
  }
  const svc = new LaneService(ports)
  const passed = (id: string, o: Partial<LaneRecord> = {}): LaneRecord => {
    const l = newLane({ id, title: id, project: 'p', release: null, owner: { paneId: `o-${id}`, sessionId: null, name: `Owner ${id}` }, reviewer: { paneId: 'rv', sessionId: null, name: 'Rev' }, integrator: { paneId: 'pm', sessionId: null, name: 'Lena T.' }, lead: { paneId: 'pm', sessionId: null, name: 'Lena T.' }, base: '/repo', baseSha: null, brief: '/B.md', gate: '' }, clock.now)
    const r: LaneRecord = { ...l, state: 'passed', artifacts: { patch: null, sha: B.head, report: '/R.md', review: '/V.md', branch: B }, ...o }
    store.put(r)
    return r
  }
  return { svc, store, briefs, lead, clock, checks, passed, setProof: (p: LaneShippedIn | null) => { proofNow = p } }
}
/** Run every periodic tick the service has: none of them closes a lane. */
const allTicks = async (svc: LaneService) => { svc.tick(); svc.nudgeTick(); await svc.startTick() }
const SOURCES = ['src/main/services/lanes/service.ts', 'src/main/services/lanes/machine.ts', 'src/main/services/lanes/host.ts']

describe('694 5a r4 item 1: nothing closes a lane on its own', () => {
  it('there is no ship tick and no close-shipped command: the service\'s ticks leave a merged, clean, passed lane passed', async () => {
    const r = svcRig()
    r.passed('694/a', { stateSince: NOW - 50 * H }); r.setProof(MERGED)
    for (let i = 0; i < 3; i++) { await allTicks(r.svc); r.clock.now += 10 * 60_000 }
    expect(r.store.get('694/a')!.state).toBe('passed')
    expect(r.checks, 'no tick asks the merged check').toEqual([])
    expect('shipTick' in r.svc).toBe(false)
    for (const f of SOURCES) expect(readFileSync(f, 'utf8'), f).not.toMatch(/shipTick|close-shipped|\bshipProof\b(?!Live)/)
  })

  it('"shipped" runs no proof: the lane is dropped on the lead\'s word, never closed as merged, even when its commit is in the base', async () => {
    const r = svcRig()
    r.passed('694/b'); r.setProof(MERGED)
    const res = await r.svc.drop('694/b', 'pm', 'merged into release347', { because: 'shipped' } as never)
    expect(res).toMatchObject({ ok: true, lane: { state: 'dropped', closedAs: 'lead-says-shipped' } })
    expect(r.store.get('694/b')!.shippedIn ?? null).toBeNull()
    expect(r.checks).toEqual([])
    expect(rowState(r.store.get('694/b')!).label).toBe('closed by its lead as shipped, not verified')
  })

  it('a lane still being worked, dropped as shipped: its owner is told to stop, once', async () => {
    const r = svcRig()
    r.passed('694/w', { state: 'working' })
    expect(await r.svc.drop('694/w', 'pm', 'already merged', { because: 'shipped' } as never)).toMatchObject({ ok: true, lane: { state: 'dropped', closedAs: 'lead-says-shipped' } })
    await new Promise((res) => setTimeout(res, 0))
    const told = r.briefs.filter((b) => b.to === 'o-694/w')
    expect(told).toHaveLength(1)
    expect(told[0].text).toMatch(/was dropped by .*Stop work on it/)
  })

  it('the drop still never loses work: unreleased commits or a dirty tree refuse it (because: shipped too)', async () => {
    const r = svcRig({ laneWork: async () => ({ ...CLEAN, uncommitted: ['?? pending.ts'] }) })
    r.passed('694/dirty')
    expect(await r.svc.drop('694/dirty', 'pm', 'merged', { because: 'shipped' } as never)).toMatchObject({ ok: false, code: 'unreleased-work' })
    expect(r.store.get('694/dirty')!.state).toBe('passed')
  })

  it('duplicate | replaced | abandoned are recorded; anything else is refused; no because is today\'s drop', async () => {
    const r = svcRig()
    r.passed('694/d'); r.passed('694/e'); r.passed('694/f')
    expect(await r.svc.drop('694/d', 'pm', 'same as 694/x', { because: 'duplicate' } as never)).toMatchObject({ ok: true, lane: { state: 'dropped', closedAs: 'duplicate' } })
    expect(await r.svc.drop('694/e', 'pm', 'gone', { because: 'merged-ish' } as never)).toMatchObject({ ok: false, code: 'bad-input' })
    const plain = await r.svc.drop('694/f', 'pm', 'not needed')
    expect(plain).toMatchObject({ ok: true, lane: { state: 'dropped' } })
    expect((plain as { lane: LaneRecord }).lane.closedAs ?? null).toBeNull()
  })

})

describe('694 5a r4 item 2: the merged report (lanes.status({ mergedReport: true })) is read only', () => {
  it('lists open branch lanes whose delivered commit is in the target: branch, sha, merge commit, age, dirty and untracked; it changes nothing', async () => {
    const work: Record<string, LaneWorkFacts> = {
      '694/m1': CLEAN,
      '694/m2': { ...CLEAN, tree: '/wt2', uncommitted: ['?? new.ts', ' M a.ts'], unreleased: [{ sha: 'abcdef012345', subject: 'after the pass' }] },
    }
    const r = svcRig({ laneWork: async (l) => work[l.id] ?? CLEAN, mergedCheck: async (l) => l.id.startsWith('694/m') ? { proof: MERGED } : { proof: null, why: 'cccccccc is not in main' } })
    r.passed('694/m1', { stateSince: NOW - 3 * H }); r.passed('694/m2', { state: 'staged' }); r.passed('694/open')
    r.passed('694/patch', { artifacts: { patch: '/p.patch', sha: 'a'.repeat(64), report: '/R.md', review: '/V.md', branch: null } })
    r.passed('694/done', { state: 'shipped' })
    const before = JSON.stringify(r.store.list())
    const rep = await r.svc.mergedReport({})
    expect(JSON.stringify(r.store.list()), 'read only').toBe(before)
    expect(rep).toMatchObject({ checked: 3, notMerged: 1, patchLanes: 1 })
    expect(rep.rows.map((x) => x.id)).toEqual(['694/m1', '694/m2'])
    expect(rep.rows[0]).toMatchObject({ id: '694/m1', state: 'passed', branch: 'hw/w', sha: B.head, mergedIn: { sha: MERGED.sha, on: 'main', release: null }, ageMs: 3 * H, clean: true, untracked: 0, modified: 0, unreleased: 0 })
    expect(rep.rows[0].drop).toBe("workspace.lanes.drop({ id: '694/m1', reason: '<why>', because: 'shipped' })")
    expect(rep.rows[1]).toMatchObject({ state: 'staged', tree: '/wt2', clean: false, untracked: 1, modified: 1, unreleased: 1, uncommitted: ['?? new.ts', ' M a.ts'] })
  })

  it('717: open lanes the installed build holds are listed as shippable with the close a person makes; nothing changes', async () => {
    const r = svcRig({ laneWork: async () => ({ ...CLEAN, uncommitted: ['?? note'] }), mergedCheck: async () => ({ proof: null, why: 'not in main' }), installed: { commit: 'f'.repeat(40), check: async (l) => l.id === '717/in' ? { sha: B.head, tip: B.head } : null } })
    r.passed('717/in'); r.passed('717/out')
    const before = JSON.stringify(r.store.list())
    const rep = await r.svc.mergedReport({})
    expect(JSON.stringify(r.store.list())).toBe(before)
    expect(rep.rows).toEqual([])
    expect(rep.installed).toMatchObject({ commit: 'f'.repeat(40), shippable: [{ id: '717/in', state: 'passed', sha: B.head, uncommitted: 1, close: "workspace.lanes.drop({ id: '717/in', reason: '<why>', because: 'shipped', keepWork: true })" }] })
    expect(rep.installed!.shippable).toHaveLength(1)
  })

  it('a project filter, and a work check that cannot be read is said, never taken as clean', async () => {
    const r = svcRig({ laneWork: async () => ({ ...CLEAN, error: 'the worktree status could not be read' }) })
    r.setProof(MERGED)
    r.passed('694/here'); r.passed('694/there', { project: 'q' })
    const rep = await r.svc.mergedReport({ project: 'p' })
    expect(rep.rows.map((x) => x.id)).toEqual(['694/here'])
    expect(rep.rows[0]).toMatchObject({ clean: false, error: 'the worktree status could not be read' })
  })
})

describe('694 5a item 2: merged is not released, in words (records merged or shipped by hand, and older ones)', () => {
  const shipped = (s: LaneShippedIn | null): LaneRecord => ({ ...newLane({ id: '694/w', title: 'w', project: 'p', release: null, owner: { paneId: 'o', sessionId: null }, reviewer: { paneId: 'v', sessionId: null }, integrator: null, base: '/b', baseSha: null, brief: '/B.md', gate: '' }, NOW), state: 'shipped', shippedIn: s })

  it('the board row and the lead line say "merged" while no release holds it, "released in ⟨name⟩" once one does', () => {
    expect(rowState(shipped(MERGED)).label).toBe('merged')
    expect(leadLine(shipped(MERGED), 'shipped')).toContain('merged')
    expect(leadLine(shipped(MERGED), 'shipped')).not.toContain('shipped')
    const released = shipped({ ...MERGED, release: 'release347' })
    expect(rowState(released).label).toBe('released in release347')
    expect(leadLine(released, 'shipped')).toContain('released in release347')
  })

  it('Pulse reads merged and released apart (laneMergeFacts): merged with no release name, released only with one', () => {
    expect(laneMergeFacts(shipped(MERGED))).toEqual({ merged: { at: MERGED.at, revision: MERGED.sha }, released: null })
    expect(laneMergeFacts(shipped({ ...MERGED, release: 'release347' })).released).toEqual({ at: MERGED.at, release: 'release347', revision: MERGED.sha })
    expect(laneMergeFacts({ ...shipped(null), state: 'passed' })).toEqual({ merged: null, released: null })
  })

  it('an old shipped record with no release reads as merged; nothing is rewritten', () => {
    const old = shipped({ release: null, sha: 'f'.repeat(40), at: NOW, how: 'same-content' })
    const before = JSON.stringify(old)
    expect(rowState(old).label).toBe('merged')
    expect(JSON.stringify(old)).toBe(before)
  })
})

describe('694 5a item 4: passed 48 h: one nudge; it leaves Pulse only when it is closed', () => {
  it('one nudge across three ticks; the state unchanged; no fold is written', async () => {
    const r = svcRig()
    r.passed('694/g', { integrator: { paneId: 'pm', sessionId: null, name: 'Lena T.' } })
    r.clock.now = NOW + 49 * H
    for (let i = 0; i < 3; i++) { await allTicks(r.svc); r.clock.now += 10 * 60_000 }
    expect(r.lead.filter((l) => l.kind === 'nudge')).toHaveLength(1)
    expect(r.store.get('694/g')!.state).toBe('passed')
    expect(folded(r.store.get('694/g'))).toBeUndefined()
    expect(r.lead.find((l) => l.kind === 'nudge')!.line).not.toMatch(/fold/i)
  })

  it('with an integrator who is not the lead, that one nudge goes to the integrator', async () => {
    const r = svcRig()
    r.passed('694/h', { integrator: { paneId: 'int', sessionId: null, name: 'Sam Z.' } })
    r.clock.now = NOW + 49 * H
    for (let i = 0; i < 3; i++) { r.svc.tick(); await Promise.resolve(); r.clock.now += 10 * 60_000 }
    await new Promise((res) => setTimeout(res, 0))
    expect(r.briefs.filter((b) => b.to === 'int')).toHaveLength(1)
    expect(r.lead.filter((l) => l.kind === 'nudge')).toHaveLength(0)
    expect(r.store.get('694/h')!.state).toBe('passed')
    expect(folded(r.store.get('694/h'))).toBeUndefined()
  })
})

// ── the lane bus (697, FOLLOWUPS 705) ────────────────────────────────────
const party = (paneId: string) => ({ paneId, sessionId: paneId, name: paneId === 'leo' ? 'Leo Z.' : paneId })
function busRig(standing: () => Promise<{ ok: true; party: ReturnType<typeof party>; spawned: boolean; waiver?: string } | { ok: false; error: string }>) {
  const store = new MemoryLaneStore(), emit = vi.fn(), brief = vi.fn(async (..._a: unknown[]) => ({ status: 'delivered' as const, detail: '' }))
  const kinds: Record<string, 'claude' | 'codex'> = { owner: 'codex', primary: 'codex', primary2: 'codex', leo: 'claude', cross: 'claude', lead: 'claude' }
  const ports = { store, brief, standingReviewer: vi.fn(standing), crossModelReviewer: vi.fn(async () => ({ ok: false, error: 'cross-model start budget expired' })),
    reviewerKind: (id: string) => kinds[id] ?? null,
    pane: (id: string) => kinds[id] ? ({ ...party(id), projectId: 'p', lastOutputAt: null }) : null,
    now: () => NOW, fileExists: () => true, sha256: async () => 'a'.repeat(64),
    runGate: async () => ({ ok: true, summary: 'green', durationMs: 1 }),
    leadBus: { emit }, escalate() {}, inbox: vi.fn(), log: { info() {}, warn() {} },
  } as unknown as LaneServicePorts
  const svc = new LaneService(ports)
  const lane = () => store.get('697/t')!
  return { svc, store, emit, brief, lane,
    async deliver() {
      await svc.create({ id: '697/t', title: 'Codex trust', owner: 'owner', reviewer: '', integrator: 'lead', base: '/base', brief: '/brief', tier: 2, gate: 'test' }, 'lead')
      await svc.deliver('697/t', { patch: '/patch', sha: 'a'.repeat(64), report: '/report' }, 'owner')
      await new Promise((res) => setTimeout(res, 0))
    },
  }
}

describe('694 5a: the lane bus says what the review was (697)', () => {
  it('a lead-assigned reviewer\'s PASS after "reviewer unavailable" is told as that review, never as a waiver', async () => {
    const r = busRig(async () => ({ ok: false, error: 'reviewer absent' }))
    await r.deliver()
    expect(r.lane().reviewWaivers?.[0]).toMatch(/reviewer unavailable/)
    expect(await r.svc.assignReviewer('697/t', { paneId: 'leo', slot: 'primary' }, 'lead')).toMatchObject({ ok: true })
    expect(await r.svc.review('697/t', { verdict: 'PASS', reviewPath: '/REVIEW-OPUS.md' }, 'leo')).toMatchObject({ ok: true, lane: { state: 'passed' } })
    const passedLine = leadLine(r.lane(), 'passed')
    expect(passedLine).not.toMatch(/unavailable|exception/)
    const integratorBrief = briefFor(r.lane(), { kind: 'brief-integrator-passed' })
    expect(integratorBrief?.text ?? '').not.toMatch(/unavailable|exception/)
    expect(integratorBrief?.text ?? '').toContain('/REVIEW-OPUS.md')
    expect(r.lane().reviewWaivers ?? []).toEqual([])
  })
})

describe('694 5a: a T2 lane never passes on a waiver over an assigned reviewer (705)', () => {
  const waived = async () => ({ ok: true as const, party: party('primary'), spawned: false, waiver: 'same-provider review waiver: claude unavailable (quota); using codex' })

  it('the lead can still assign the cross-model reviewer, and the lane then waits for that verdict', async () => {
    const r = busRig(waived)
    await r.deliver()
    expect(r.lane()).toMatchObject({ state: 'reviewing', reviewer: { paneId: 'primary' } })
    expect(await r.svc.assignReviewer('697/t', { paneId: 'cross', slot: 'crossModel' }, 'lead')).toMatchObject({ ok: true, lane: { additionalReviewer: { paneId: 'cross' } } })
    expect(await r.svc.review('697/t', { verdict: 'PASS', reviewPath: '/primary.md' }, 'primary')).toMatchObject({ ok: true, lane: { state: 'reviewing' } })
    expect(await r.svc.review('697/t', { verdict: 'PASS', reviewPath: '/cross.md' }, 'cross')).toMatchObject({ ok: true, lane: { state: 'passed' } })
  })

  it('a waiver arriving with a new primary never drops an assigned cross-model reviewer', async () => {
    const r = busRig(async () => ({ ok: false, error: 'reviewer absent' }))
    await r.deliver()
    expect(await r.svc.assignReviewer('697/t', { paneId: 'primary', slot: 'primary' }, 'lead')).toMatchObject({ ok: true })
    expect(await r.svc.assignReviewer('697/t', { paneId: 'cross', slot: 'crossModel' }, 'lead')).toMatchObject({ ok: true })
    r.store.put({ ...r.lane(), reviewWaivers: ['same-provider review waiver: claude unavailable (quota); using codex'] })
    // A second same-provider primary: the cross-model reviewer the lead assigned is still owed its verdict.
    expect(await r.svc.assignReviewer('697/t', { paneId: 'primary2', slot: 'primary' }, 'lead')).toMatchObject({ ok: true, lane: { additionalReviewer: { paneId: 'cross' } } })
    expect(await r.svc.review('697/t', { verdict: 'PASS', reviewPath: '/p2.md' }, 'primary2')).toMatchObject({ ok: true, lane: { state: 'reviewing' } })
  })
})


// ── the round-1 review's ten checks (tmp/reviews/694-5a-35121750). r4: the close cases now check that nothing closes;
//    the proof cases check the report's merged check; the two release and turn-taking cases went with the ship tick ──
describe('694 5a r2: independent 5a review', () => {
  it('an older remote-tracking ref must not resurrect a locally reverted squash', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--squash', 'hw/w')
    g(r.repo, 'commit', '-q', '-m', 'squashed')
    g(r.repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
    g(r.repo, 'revert', '--no-edit', 'HEAD')
    expect(await proof(r)).toBeNull()
  })

  it('a historical same-content match for a reverted squash must not close the lane', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--squash', 'hw/w')
    g(r.repo, 'commit', '-q', '-m', 'release: release347')
    g(r.repo, 'revert', '--no-edit', 'HEAD')
    expect(await proof(r)).toBeNull()
  })

  it.each(['ticks'] as const)('r4: a stale %s check cannot close the next passed delivery (r5: the drop variant is a base follow-up)', async (entry) => {
    let finish!: (value: LaneWorkFacts) => void
    const pending = new Promise<LaneWorkFacts>(resolve => { finish = resolve })
    const r = svcRig({ laneWork: () => pending })
    r.setProof(MERGED)
    const id = '694/review'
    const first = r.passed(id)
    const closing = allTicks(r.svc); void entry
    expect((await r.svc.reopen(id, 'pm', 'new work')).ok).toBe(true)
    const sha = 'a'.repeat(64)
    expect((await r.svc.deliver(id, { patch: '/second.patch', report: '/second.md', sha }, first.owner.paneId)).ok).toBe(true)
    expect(await r.svc.review(id, { verdict: 'PASS', reviewPath: '/second-review.md' }, 'rv')).toMatchObject({ ok: true, lane: { state: 'passed', artifacts: { sha } } })
    finish(CLEAN)
    await closing
    expect(r.svc.get(id)).toMatchObject({ state: 'passed', artifacts: { sha } })
  })

  it('a merged lane held open for unsaved work stays visible after 48 hours (r4: and the report says why)', async () => {
    const r = svcRig({ laneWork: async () => ({ ...CLEAN, uncommitted: [' M source.ts'] }) })
    r.setProof(MERGED)
    r.passed('694/dirty', { stateSince: NOW - 50 * H })
    await allTicks(r.svc)
    expect(folded(r.svc.get('694/dirty'))).not.toBe(true)
    expect(r.svc.get('694/dirty')!.state).toBe('passed')
    expect((await r.svc.mergedReport({})).rows[0]).toMatchObject({ id: '694/dirty', clean: false, modified: 1 })
  })

  it('one nudge over a passed episode crossing 12 and 48 hours', () => {
    const r = svcRig()
    r.passed('694/person')
    r.clock.now = NOW + 13 * H
    const first = r.svc.nudgeTick()
    r.clock.now = NOW + 49 * H
    const second = r.svc.nudgeTick()
    expect([...first, ...second].length).toBe(1)
  })

  it('r4: every legal lane ID is in the report (no proof cap to take turns over)', async () => {
    const r = svcRig()
    r.setProof(MERGED)
    for (let i = 0; i < 25; i++) r.passed('694/a' + String(i).padStart(2, '0'))
    r.passed('694/Z')
    const rep = await r.svc.mergedReport({})
    expect(rep.rows.map((x) => x.id)).toContain('694/Z')
    expect(rep.rows).toHaveLength(26)
  })
})

describe('694 5a r2: independent 5a host cache and patch identity (r4: the report\'s live merged check, laneMergedCheck)', () => {
  const live = async (r: LaneRecord) => (await laneMergedCheck(r, gitRun)).proof

  it('a fetched merge invalidates a negative proof with the local base still unchanged', async () => {
    const r = rig()
    const row = svcRig().passed('694/cache')
    const rec = { ...row, artifacts: { ...row.artifacts, sha: r.head, branch: { ...B, main: r.repo, head: r.head } } }
    expect(await live(rec)).toBeNull()
    g(r.repo, 'update-ref', 'refs/remotes/origin/main', r.head)
    expect(await proof(r)).toMatchObject({ sha: r.head })
    expect(await live(rec)).toMatchObject({ sha: r.head })
  })

  it('a patch file replaced after review cannot prove the original patch was merged', async () => {
    const { createHash } = await import('node:crypto')
    const r = rig()
    const original = g(r.repo, 'diff', 'main', 'hw/w', '--', 'a.ts') + '\n'
    const patchPath = join(root, 'handoff.patch')
    writeFileSync(patchPath, original)
    const sha = createHash('sha256').update(original).digest('hex')
    const row = svcRig().passed('694/patch')
    const rec = { ...row, project: r.repo, artifacts: { ...row.artifacts, sha, branch: null, patch: patchPath } }
    onMain(r, { 'c.ts': 'export const c = 3\n' }, 'independent C change')
    writeFileSync(patchPath, g(r.repo, 'diff', 'HEAD^', 'HEAD', '--', 'c.ts') + '\n')
    expect(await live(rec)).toBeNull()
  })
})

describe('694 5a r2/r3: ambiguous stays open (controls around the reviews\' checks)', () => {
  const live = async (r: LaneRecord) => (await laneMergedCheck(r, gitRun)).proof

  it('a diverged origin/main (local has commits it lacks) is never read: its merge proves nothing', async () => {
    const r = rig()
    g(r.repo, 'branch', 'far', 'main'); g(r.repo, 'checkout', '-q', 'far')
    g(r.repo, 'merge', '-q', '--no-ff', '-m', 'Merge on the remote only', 'hw/w')
    g(r.repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); g(r.repo, 'checkout', '-q', 'main'); g(r.repo, 'branch', '-q', '-D', 'far')
    onMain(r, { 'c.ts': 'export const c = 9\n' }, 'local only')
    expect(await proof(r)).toBeNull()
  })

  it('a patch lane is never reported merged, even with its exact change on the base', async () => {
    const { createHash } = await import('node:crypto')
    const r = rig()
    const original = g(r.repo, 'diff', 'main', 'hw/w', '--', 'a.ts') + '\n'
    const patchPath = join(root, `same-${n}.patch`)
    writeFileSync(patchPath, original)
    const row = svcRig().passed('694/samepatch')
    const rec = { ...row, project: r.repo, artifacts: { ...row.artifacts, sha: createHash('sha256').update(original).digest('hex'), branch: null, patch: patchPath } }
    onMain(r, { 'a.ts': 'export const a = 2\n// keep a\n' }, 'the patch, applied')
    expect(await live(rec)).toBeNull()
  })

  it('the check is not cached: main rewound after the merge is seen', async () => {
    const r = rig()
    g(r.repo, 'merge', '-q', '--no-ff', '-m', 'Merge hw/w', 'hw/w')
    const row = svcRig().passed('694/cached')
    const rec = { ...row, artifacts: { ...row.artifacts, sha: r.head, branch: { ...B, main: r.repo, head: r.head } } }
    expect(await live(rec)).toMatchObject({ how: 'commit' })
    g(r.repo, 'reset', '-q', '--hard', 'HEAD^')
    expect(await live(rec)).toBeNull()
  })
})

// ── the round-2 review's five checks (tmp/reviews/694-5a-4df59db4). r4: there is no close to race ─────────────────
describe('694 5a r3: round two independent close and fold checks (r4: nothing closes automatically)', () => {
  it('a base that moves during the checks cannot close the lane: the ticks close nothing, and the report changes nothing', async () => {
    const gits = rig()
    g(gits.repo, 'merge', '--ff-only', 'hw/w')
    let moved = false
    const h = svcRig({ mergedCheck: async (lane) => { const p = await laneMergedCheck(lane, gitRun); if (!moved) { onMain(gits, { 'extra.txt': 'advance\n' }, 'other merge'); g(gits.repo, 'reset', '-q', '--hard', 'HEAD~2'); moved = true } return p },
      laneWork: (lane) => laneWorkFacts(lane, { git: gitRun, repoOf: async () => gits.repo }) })
    const id = 'review/moving-base'
    h.passed(id, { artifacts: { patch: null, report: '/report', review: '/review', sha: gits.head, branch: { name: 'hw/w', main: gits.repo, head: gits.head, baseBranch: 'main' } } })
    await allTicks(h.svc)
    await h.svc.mergedReport({})
    expect(moved).toBe(true)
    expect(await proof(gits)).toBeNull()
    expect(h.svc.get(id)?.state).toBe('passed')
  })

  it.each(['report', 'shipped drop'] as const)('%s keeps the lane open when new work arrives during the work check', async (operation) => {
    const git = rig()
    g(git.repo, 'merge', '--ff-only', 'hw/w')
    const h = svcRig({ mergedCheck: (lane) => laneMergedCheck(lane, gitRun), laneWork: lane => {
      write(git.tree, 'pending.ts', 'export const pending = true\n')
      return laneWorkFacts(lane, { git: gitRun, repoOf: async () => git.repo })
    } })
    const id = 'review/working-tree'
    const row = h.passed(id, { artifacts: { patch: null, report: '/report', review: '/review', sha: git.head, branch: { name: 'hw/w', main: git.repo, head: git.head, baseBranch: 'main' } } })
    if (operation === 'report') expect((await h.svc.mergedReport({})).rows[0]).toMatchObject({ untracked: 1, clean: false })
    else expect(await h.svc.drop(id, 'pm', 'already merged', { because: 'shipped' })).toMatchObject({ ok: false, code: 'unreleased-work' })
    expect((await laneWorkFacts(row, { git: gitRun, repoOf: async () => git.repo })).uncommitted).toContain('?? pending.ts')
    expect(h.svc.get(id)?.state).toBe('passed')
  })

  it('a missing patch cannot confirm an unmerged delivery or fold its lane', async () => {
    const gits = rig()
    const h = svcRig({ mergedCheck: (lane) => laneMergedCheck(lane, gitRun) })
    const id = 'review/missing'
    h.passed(id, { project: gits.repo, stateSince: NOW - 50 * H, artifacts: { patch: join(root, 'absent.patch'), sha: '1'.repeat(64), branch: null, review: '/verdict', report: '/report' } })
    await allTicks(h.svc); await h.svc.mergedReport({})
    expect(folded(h.svc.get(id))).not.toBe(true)
    expect(h.svc.get(id)?.state).toBe('passed')
  })

  it('a lane folded earlier is in Pulse again while it is open; a merge held open for dirty work keeps it there', async () => {
    // r3/r4 (the agent's ruling): there is no fold, so the reviewer's first step (fold it, then find the merge) cannot
    // happen. Its point is checked on a record an r1/r2 build folded.
    const h = svcRig({ laneWork: async () => ({ ...CLEAN, uncommitted: [' M src.ts'] }) })
    const id = 'review/later-held'
    const row = h.passed(id, { stateSince: NOW - 50 * H })
    h.store.put({ ...row, foldedFromPulse: true, foldedFromPulseAt: NOW - H } as LaneRecord)
    await allTicks(h.svc)
    h.setProof(MERGED); await allTicks(h.svc); await h.svc.mergedReport({})
    expect(h.svc.get(id)?.state).toBe('passed')
    // What Pulse reads of a lane (pulse-streams `isOpenLane`: state and laneMergeFacts): open, not merged.
    expect(laneMergeFacts(h.svc.get(id)!)).toEqual({ merged: null, released: null })
    for (const f of ['src/shared/lanes.ts', 'src/shared/pulse-streams.ts', 'src/main/services/lanes/service.ts', 'src/main/services/lanes/open-work.ts', 'src/main/services/lanes/board.ts', 'src/main/services/lanes/machine.ts']) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/foldedFromPulse|laneFoldedFromPulse/)
    }
    const fresh = h.passed('review/never-folded', { stateSince: NOW - 50 * H })
    await allTicks(h.svc)
    expect(folded(h.svc.get(fresh.id))).toBeUndefined()
  })

})

// ── the round-3 review's nine checks (tmp/reviews/694-5a-a7d91f63/closing-checks.txt). r4: the `shipTick` mode is the
//    read-only report now (it runs the same git reads and must close nothing). r5: the drop and its work check are base
//    482's again, so the drop mode keeps only the case base refuses; the other three are base follow-ups (DELIVERY r5),
//    and the report's `clean` is asserted only where base's work check can see the change ────────────────────────
describe('694 5a r4: round three end-to-end close checks: nothing closes automatically', () => {
  const modes = ['report', 'shipped-drop'] as const
  const cases = ['target rewinds before the history check', 'file arrives after status', 'new commit arrives after the tip read', 'dirty detached owner tree'] as const
  for (const mode of modes) it.each(mode === 'report' ? cases : (['target rewinds before the history check'] as const))(mode + ' keeps the lane open when %s', async scenario => {
    const r = rig()
    const initial = g(r.repo, 'rev-parse', 'main')
    g(r.repo, 'merge', '--ff-only', 'hw/w')
    const fresh = async (lane: LaneRecord) => (await laneMergedCheck(lane, gitRun)).proof
    let changed = false
    if (scenario === 'dirty detached owner tree') {
      g(r.tree, 'checkout', '--detach', r.head)
      write(r.tree, 'pending.ts', 'untracked source\n')
      changed = true
    }
    const workGit: GitRun = async (cwd, args, timeout) => {
      if (!changed && args[0] === 'log' && args.includes('--not')) {
        if (scenario === 'target rewinds before the history check') {
          g(r.repo, 'update-ref', 'refs/heads/main', initial, r.head)
        } else if (scenario === 'file arrives after status') {
          write(r.tree, 'pending.ts', 'untracked source\n')
        } else {
          write(r.tree, 'pending.ts', 'undelivered work\n')
          g(r.tree, 'add', 'pending.ts'); g(r.tree, 'commit', '-qm', 'follow-up work')
        }
        changed = true
      }
      return gitRun(cwd, args, timeout)
    }
    const h = svcRig({ mergedCheck: (lane) => laneMergedCheck(lane, gitRun), laneWork: lane => laneWorkFacts(lane, {
      git: workGit, repoOf: async () => r.repo,
      isolation: { tree: r.tree, branch: 'hw/w', main: r.repo },
    }) })
    const id = 'review/close'
    const row = h.passed(id, { artifacts: { sha: r.head, branch: { main: r.repo, head: r.head, name: 'hw/w', baseBranch: 'main' }, patch: null, report: '/report', review: '/review' } })
    if (mode === 'report') {
      const rep = await h.svc.mergedReport({})
      expect(rep.rows.map((x) => x.id), 'its commit was in main when the report checked').toEqual([id])
      if (scenario === 'target rewinds before the history check') expect(rep.rows[0].clean).toBe(false)
    } else await h.svc.drop(id, 'pm', 'confirmed merge', { because: 'shipped' })
    expect(changed).toBe(true)
    if (scenario === 'target rewinds before the history check') expect(await fresh(row)).toBeNull()
    else if (scenario === 'new commit arrives after the tip read') expect(g(r.tree, 'rev-list', '--count', 'main..HEAD')).toBe('1')
    else expect(g(r.tree, 'status', '--porcelain', '--untracked-files=all')).toContain('?? pending.ts')
    expect(h.svc.get(id)?.state).toBe('passed')
  })

  it.each(modes)('%s leaves a lane with a new untracked evidence file open', async (mode) => {
    const r = rig()
    g(r.repo, 'merge', '--ff-only', 'hw/w')
    write(r.tree, 'tmp/new-evidence.md', 'additional work\n')
    const h = svcRig({ mergedCheck: (lane) => laneMergedCheck(lane, gitRun), laneWork: lane => laneWorkFacts(lane, { git: gitRun, repoOf: async () => r.repo }) })
    const id = 'review/evidence'
    h.passed(id, { artifacts: { sha: r.head, branch: { main: r.repo, head: r.head, name: 'hw/w', baseBranch: 'main' }, patch: null, report: '/report', review: '/review' } })
    if (mode === 'report') expect((await h.svc.mergedReport({})).rows[0]).toMatchObject({ untracked: 1, uncommitted: ['?? tmp/new-evidence.md'] })
    else expect(await h.svc.drop(id, 'pm', 'merged', { because: 'shipped' })).toMatchObject({ ok: false, code: 'unreleased-work' })
    expect(g(r.tree, 'status', '--porcelain', '--untracked-files=all')).toContain('?? tmp/new-evidence.md')
    expect(h.svc.get(id)?.state).toBe('passed')
  })
})

// ── the round-4 review's probes (tmp/reviews/694-5a-e93c843d/review-controls.txt), as classified in DELIVERY r5: the
//    one 5a caused (r4 moved status after the history read) is kept here; the pre-existing ones are follow-ups ─────
describe('694 5a r5: the round-4 probe 5a caused, fixed by reverting the work check to base', () => {
  it('drop refuses a target rewind after history (r4 read status after history; base reads it before)', async () => {
    const r = rig()
    const original = g(r.repo, 'rev-parse', 'main')
    g(r.repo, 'merge', '--ff-only', 'hw/w')
    let changed = false
    const git: GitRun = async (cwd, args, timeout) => {
      if (args.includes('status') && !changed) { g(r.repo, 'update-ref', 'refs/heads/main', original, r.head); changed = true }
      return gitRun(cwd, args, timeout)
    }
    const h = svcRig({ mergedCheck: (l) => laneMergedCheck(l, git), laneWork: (l) => laneWorkFacts(l, { isolation: { tree: r.tree, branch: 'hw/w', main: r.repo }, git, repoOf: async () => r.repo }) })
    const row = h.passed('review/drop', { artifacts: { patch: null, sha: r.head, branch: { name: 'hw/w', head: r.head, main: r.repo, baseBranch: 'main' }, report: '/D', review: '/R' } })
    const res = await h.svc.drop(row.id, 'pm', 'close delivery', { because: 'shipped' })
    expect(changed).toBe(true)
    expect(g(r.repo, 'rev-list', '--count', 'main..hw/w')).toBe('2')
    expect([res.ok, h.svc.get(row.id)?.state]).toEqual([false, 'passed'])
  })
})
