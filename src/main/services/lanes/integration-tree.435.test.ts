import { afterAll, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { closeSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { gitRun, type GitRun } from '../worker-trees/host'
import { INTEGRATION_TRASH_DIR, listKeptIntegrationTrees, mergeFromObjects, ownedIntegrationTree, runBranchGate, trashIntegrationTree } from './branch'
import { newLane } from './machine'
import { LaneService } from './service'
import { MemoryLaneStore } from './store'

// 435 S4 r2 (Quill Z.'s REJECT (4); the agent's rulings 1–3): the integration tree is bound to what Workspace made, and a
// gate result and a brief to the delivery they were made for.
const root = realpathSync(mkdtempSync(join(tmpdir(), 's4-r2-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
/** r7: the Trash copies (tree folders, not their `.git-admin`) in the default lane Trash under `ud`. */
const trashOf = (ud: string) => { const d = join(ud, INTEGRATION_TRASH_DIR); return existsSync(d) ? readdirSync(d).filter((x) => !x.endsWith('.git-admin')).map((x) => join(d, x)) : [] }
function fixture() {
  const main = join(root, `repo${n++}`); mkdirSync(main)
  g(main, 'init', '-q', '-b', 'main'); writeFileSync(join(main, 'base.txt'), 'base\n'); g(main, 'add', '.'); g(main, 'commit', '-qm', 'base')
  g(main, 'checkout', '-qb', 'worker'); writeFileSync(join(main, 'worker.txt'), 'w\n'); g(main, 'add', '.'); g(main, 'commit', '-qm', 'worker'); const head = g(main, 'rev-parse', 'HEAD'); g(main, 'checkout', '-q', 'main')
  const r = newLane({ id: `t/r2-${n}`, title: 't', project: null, release: null, owner: { paneId: 'o', sessionId: 'o', name: 'o' }, reviewer: { paneId: 'r', sessionId: 'r', name: 'r' }, integrator: null, base: main, baseSha: null, brief: '/b', gate: 'probe' }, 1)
  r.artifacts = { ...r.artifacts, sha: head, branch: { name: 'worker', head, main, baseBranch: 'main' } }
  return { main, head, r, ud: join(root, `ud${n}`) }
}

it('the merge is built from objects: M has the base tip and the pinned commit as parents, and no worktree is touched', async () => {
  const s = fixture()
  const tip = g(s.main, 'rev-parse', 'main')
  const m = await mergeFromObjects(gitRun, s.main, tip, s.head, 'probe merge')
  if (!m.ok) throw new Error(m.sentence)
  expect(g(s.main, 'rev-parse', `${m.commit}^1`, `${m.commit}^2`, `${m.commit}^{tree}`).split('\n')).toEqual([tip, s.head, m.tree])
  expect(g(s.main, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length).toBe(1)
  expect(g(s.main, 'rev-parse', 'main')).toBe(tip)
})

it('cleanup keeps a tree whose admin folder no longer points back to it, and removes nothing', async () => {
  const s = fixture()
  const ir = join(s.ud, 'lane-integration'); mkdirSync(ir, { recursive: true })
  const dir = join(ir, 'x'); g(s.main, 'worktree', 'add', '-q', '--detach', dir, 'main')
  const t = await ownedIntegrationTree(gitRun, s.main, ir, dir)
  if ('code' in t) throw new Error(t.sentence)
  writeFileSync(join(t.gitdir, 'gitdir'), `${join(root, 'elsewhere', '.git')}\n`)
  const m = { commit: g(s.main, 'rev-parse', 'main'), tree: g(s.main, 'rev-parse', 'main^{tree}') }
  expect(await trashIntegrationTree(gitRun, s.main, ir, join(s.ud, 'trash'), t, m)).toMatchObject({ code: 'tree-changed', at: dir })
  expect(readFileSync(join(dir, 'base.txt'), 'utf8')).toBe('base\n')
})

it('a gate that changes a tracked file is not green: the tree after it is no longer the merge', async () => {
  const s = fixture()
  const out = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async (cwd) => { writeFileSync(join(cwd, 'base.txt'), 'changed by the gate\n'); return { ok: true, output: 'green' } } })
  expect(out.ok).toBe(false)
  expect(out.summary).toMatch(/^merge check refused right after the gate \(tracked-changes\): tracked files in the integration tree were changed\./)
  // r4 (ruling 1): a refused tree is kept, said, and listed for the suggest-only cleanup with its reason.
  expect(out.summary).toContain('integration tree kept: tracked-changes')
  expect(listKeptIntegrationTrees(s.ud)).toMatchObject([{ lane: s.r.id, code: 'tracked-changes', sentence: 'tracked files in it were changed' }])
  expect(readFileSync(join(listKeptIntegrationTrees(s.ud)[0].tree, 'base.txt'), 'utf8')).toBe('changed by the gate\n')
})

it('r4: an unchanged tree is removed only after the final proof, and a green result carries no gate output', async () => {
  const s = fixture()
  let dir = ''
  const out = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async (cwd) => { dir = cwd; writeFileSync(join(cwd, 'out.txt'), 'untracked output\n'); return { ok: true, output: `ran in ${cwd}` } } })
  expect(out.ok).toBe(true)
  expect(out.summary).toContain('tests passed on the merged tree')
  expect(out.summary).not.toContain(dir)
  expect(out.gateLog).toBe(`ran in ${dir}`)
  expect(existsSync(dir)).toBe(false)
  expect(listKeptIntegrationTrees(s.ud)).toEqual([])
})

it('r4: a red gate keeps its tree for the reviewer (listed), and the next check removes it once it proves unchanged', async () => {
  const s = fixture()
  const red = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async () => ({ ok: false, output: 'boom' }) })
  expect(red.ok).toBe(false)
  expect(listKeptIntegrationTrees(s.ud)).toMatchObject([{ tree: red.clone, code: 'red-gate' }])
  const green = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async () => ({ ok: true, output: '' }) })
  expect(green.ok).toBe(true)
  expect(existsSync(red.clone!)).toBe(false)
  expect(listKeptIntegrationTrees(s.ud)).toEqual([])
})

it('r4: a red tree the reviewer changed is not removed at the next check: kept, said and listed', async () => {
  const s = fixture()
  const red = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async () => ({ ok: false, output: 'boom' }) })
  writeFileSync(join(red.clone!, 'base.txt'), 'the reviewer tried a fix\n')
  const next = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async () => ({ ok: true, output: '' }) })
  expect(next.summary).toContain("the previous check's integration tree kept: tracked-changes")
  expect(readFileSync(join(red.clone!, 'base.txt'), 'utf8')).toBe('the reviewer tried a fix\n')
  expect(listKeptIntegrationTrees(s.ud)).toMatchObject([{ tree: red.clone, code: 'tracked-changes' }])
})

it('r4: index flags are refused before the proof (index-flags), and the tree is kept', async () => {
  const s = fixture()
  let dir = ''
  const out = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async (cwd) => { dir = cwd; g(cwd, 'update-index', '--skip-worktree', 'base.txt'); return { ok: true, output: '' } } })
  expect(out).toMatchObject({ ok: false, code: 'index-flags' })
  expect(out.summary).toContain('integration tree kept: index-flags')
  expect(existsSync(dir)).toBe(true)
})

it('a parked brief for an earlier delivery is withdrawn once the lane is delivered again', async () => {
  const store = new MemoryLaneStore()
  const wanted: Array<{ kind: string; still: () => boolean }> = []
  let sha = 'a'.repeat(40)
  const svc = new LaneService({ store, pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'p', lastOutputAt: null }),
    brief: async (_t, _text, kind, _lane, still) => { if (still) wanted.push({ kind, still }); return { status: 'parked', detail: 'behind a draft' } },
    runGate: async () => ({ ok: true, summary: 'checked', durationMs: 1 }), resolveBranch: async () => ({ ok: true, branch: { name: 'hw/w', head: sha, main: '/repo', baseBranch: 'main' } }),
    sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {}, now: () => 1, log: { info() {}, warn() {} } })
  expect((await svc.create({ id: 'q/brief', title: 'b', owner: 'owner', reviewer: 'reviewer', base: '/repo', brief: '/brief' }, 'lead')).ok).toBe(true)
  expect((await svc.deliver('q/brief', { branch: 'hw/w', report: '/r1' }, 'owner')).ok).toBe(true)
  for (let i = 0; i < 40; i++) await Promise.resolve()
  const reviewerBrief = wanted.find((w) => w.kind === 'delivered')!
  expect(reviewerBrief.still()).toBe(true)
  expect((await svc.review('q/brief', { verdict: 'FAIL', reviewPath: '/v', required: ['x'] }, 'reviewer')).ok).toBe(true)
  sha = 'b'.repeat(40)
  expect((await svc.deliver('q/brief', { branch: 'hw/w', report: '/r2' }, 'owner')).ok).toBe(true)
  expect(reviewerBrief.still(), 'the round-1 brief must not land on the round-2 delivery').toBe(false)
})

it('r4 (ruling 2): the gate log is read by lane id, and a branch gate that throws is a code and a sentence, not its words', async () => {
  const store = new MemoryLaneStore()
  const logs = new Map<string, string>([['log-1', 'the raw gate output']])
  const warned: string[] = []
  let throwIt = false
  const svc = new LaneService({ store, pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'p', lastOutputAt: null }),
    brief: async () => ({ status: 'delivered', detail: '' }),
    runGate: async () => { if (throwIt) throw new Error('spawn failed in /Users/someone/private path'); return { ok: true, summary: 'merges clean\ntests passed on the merged tree', durationMs: 1, log: 'log-1' } },
    readGateLog: (id) => logs.get(id) ?? null,
    resolveBranch: async () => ({ ok: true, branch: { name: 'hw/w', head: 'a'.repeat(40), main: '/repo', baseBranch: 'main' } }),
    sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {}, now: () => 1, log: { info() {}, warn(m: string) { warned.push(m) } } })
  expect((await svc.create({ id: 'q/log', title: 'l', owner: 'owner', reviewer: 'reviewer', base: '/repo', brief: '/brief', gate: 'npm test' }, 'lead')).ok).toBe(true)
  expect((await svc.deliver('q/log', { branch: 'hw/w', report: '/r1' }, 'owner')).ok).toBe(true)
  for (let i = 0; i < 40 && !store.get('q/log')?.gateResult; i++) await new Promise((r) => setTimeout(r, 5))
  expect(store.get('q/log')?.gateResult).toMatchObject({ ok: true, log: 'log-1' })
  expect(svc.gateLog('q/log')).toEqual({ ok: true, log: 'log-1', text: 'the raw gate output' })
  expect(svc.gateLog('q/none')).toMatchObject({ ok: false })
  expect((await svc.review('q/log', { verdict: 'FAIL', reviewPath: '/v', required: ['x'] }, 'reviewer')).ok).toBe(true)
  throwIt = true
  expect((await svc.deliver('q/log', { branch: 'hw/w', report: '/r2' }, 'owner')).ok).toBe(true)
  for (let i = 0; i < 40 && store.get('q/log')?.gateResult?.ok !== false; i++) await new Promise((r) => setTimeout(r, 5))
  const g2 = store.get('q/log')!.gateResult!
  expect(g2.summary).toBe("merge check could not run (gate-error): the check stopped with an error; the detail is in Workspace's log.")
  expect(warned.some((w) => w.includes('spawn failed'))).toBe(true)
})

it('r5: a flag set in the middle of the bracket (between the two flag reads) refuses, and the final proof keeps the tree', async () => {
  const s = fixture()
  let fired = 0, dir = ''
  const git: GitRun = async (cwd, args, t) => {
    const out = await gitRun(cwd, args, t)
    // the proof right after the gate: the flag and the edit land after that bracket's first ls-files
    if (out.ok && args.includes('write-tree') && cwd === dir && fired++ === 0) { g(cwd, 'update-index', '--skip-worktree', 'base.txt'); writeFileSync(join(cwd, 'base.txt'), 'hidden edit\n') }
    return out
  }
  const out = await runBranchGate({ r: s.r, base: s.ud, git, runGate: async (cwd) => { dir = realpathSync(cwd); return { ok: true, output: '' } } })
  expect(fired).toBeGreaterThan(0)
  expect(out.ok).toBe(false)
  expect(out.code === 'index-flags' || out.code === 'index-changed').toBe(true)
  expect(readFileSync(join(dir, 'base.txt'), 'utf8')).toBe('hidden edit\n')
  expect(listKeptIntegrationTrees(s.ud)).toMatchObject([{ lane: s.r.id }])
})

it('r5: a tree whose ownership cannot be proven is kept as "unproven", said and listed (never removed)', async () => {
  const s = fixture()
  let dir = ''
  const git: GitRun = async (cwd, args, t) => {
    if (args[0] === 'worktree' && args[1] === 'list') return { ok: false, out: '', err: 'read failure' }
    const out = await gitRun(cwd, args, t)
    if (args[0] === 'worktree' && args[1] === 'add' && out.ok) dir = args[3]
    return out
  }
  const out = await runBranchGate({ r: s.r, base: s.ud, git, runGate: async () => ({ ok: true, output: '' }) })
  expect(out).toMatchObject({ ok: false, code: 'tree-not-owned' })
  expect(out.summary).toContain('integration tree kept: unproven')
  expect(listKeptIntegrationTrees(s.ud)).toEqual([expect.objectContaining({ tree: dir, code: 'unproven', sentence: 'Workspace could not prove it is the tree it made; listed only, Workspace never removes it' })])
  const again = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async () => ({ ok: true, output: '' }) })
  expect(again.ok).toBe(true)
  expect(existsSync(dir)).toBe(true)
})

for (const nth of [3, 4]) it(`r5: a flag set after ls-files read ${nth} (proof 2, after prepare) refuses before the gate; the edit is kept and listed`, async () => {
  const s = fixture()
  let count = 0, tree = '', ran = false
  const git: GitRun = async (cwd, args, t) => {
    const out = await gitRun(cwd, args, t)
    if (out.ok && args.includes('ls-files') && args.includes('-v') && ++count === nth) { tree = cwd; g(cwd, 'update-index', '--skip-worktree', 'base.txt'); writeFileSync(join(cwd, 'base.txt'), 'concurrent local config edit\n'); g(cwd, 'write-tree') }
    return out
  }
  const out = await runBranchGate({ r: s.r, base: s.ud, git, runGate: async () => { ran = true; return { ok: true, output: '' } } })
  expect(ran).toBe(false)
  expect(out.ok).toBe(false)
  expect(readFileSync(join(tree, 'base.txt'), 'utf8')).toBe('concurrent local config edit\n')
  expect(listKeptIntegrationTrees(s.ud)).toMatchObject([{ lane: s.r.id }])
})

it('r6: removal goes through quarantine: after the move a writer by the old path cannot reach the tree, and it goes (r7: to the Trash)', async () => {
  const s = fixture()
  let dir = '', moved = '', oldPathWrite = ''
  const git: GitRun = async (cwd, args, t) => {
    const out = await gitRun(cwd, args, t)
    if (out.ok && args[0] === 'worktree' && args[1] === 'move' && !moved) {
      moved = args[3]
      try { writeFileSync(join(args[2], 'base.txt'), 'late writer by the old path\n') } catch (err) { oldPathWrite = (err as NodeJS.ErrnoException).code ?? 'error' }
    }
    return out
  }
  const out = await runBranchGate({ r: s.r, base: s.ud, git, runGate: async (cwd) => { dir = realpathSync(cwd); return { ok: true, output: '' } } })
  expect(out.ok).toBe(true)
  expect(moved).toMatch(/\.removing-[0-9a-f]{12}$/)
  expect(moved.startsWith(dir)).toBe(true)
  expect(oldPathWrite).toBe('ENOENT')
  expect(existsSync(dir)).toBe(false)
  expect(existsSync(moved)).toBe(false)
  expect(listKeptIntegrationTrees(s.ud)).toEqual([])
  expect(trashOf(s.ud)).toHaveLength(1)
})

it('r6: a move that fails keeps the tree where it was ("move-failed"), said and listed', async () => {
  const s = fixture()
  let dir = ''
  const git: GitRun = async (cwd, args, t) => (args[0] === 'worktree' && args[1] === 'move' ? { ok: false, out: '', err: 'simulated' } : gitRun(cwd, args, t))
  const out = await runBranchGate({ r: s.r, base: s.ud, git, runGate: async (cwd) => { dir = cwd; return { ok: true, output: '' } } })
  expect(out.ok).toBe(true)
  expect(out.summary).toContain('integration tree kept: move-failed')
  expect(existsSync(dir)).toBe(true)
  expect(listKeptIntegrationTrees(s.ud)).toMatchObject([{ code: 'move-failed' }])
})

it('r6: a quarantined tree that fails its proof and cannot be moved back stays there, listed as quarantined', async () => {
  const s = fixture()
  let moves = 0
  const git: GitRun = async (cwd, args, t) => {
    if (args[0] === 'worktree' && args[1] === 'move' && ++moves === 2) return { ok: false, out: '', err: 'simulated' }
    const out = await gitRun(cwd, args, t)
    if (out.ok && args[0] === 'worktree' && args[1] === 'move') writeFileSync(join(args[3], 'base.txt'), 'edited in quarantine\n')
    return out
  }
  const out = await runBranchGate({ r: s.r, base: s.ud, git, runGate: async () => ({ ok: true, output: '' }) })
  expect(out.summary).toContain('integration tree kept: quarantined')
  const kept = listKeptIntegrationTrees(s.ud)
  expect(kept).toMatchObject([{ code: 'quarantined' }])
  expect(kept[0].tree).toMatch(/\.removing-[0-9a-f]{12}$/)
  expect(readFileSync(join(kept[0].tree, 'base.txt'), 'utf8')).toBe('edited in quarantine\n')
})

it('r6: a gate whose process group would not stop is refused ("gate-alive"), and its tree is kept and listed', async () => {
  const s = fixture()
  let dir = ''
  const out = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async (cwd) => { dir = cwd; return { ok: true, output: 'green', settled: false } } })
  expect(out).toMatchObject({ ok: false, code: 'gate-alive' })
  expect(out.summary).toContain('integration tree kept: gate-alive')
  expect(existsSync(dir)).toBe(true)
  expect(listKeptIntegrationTrees(s.ud)).toMatchObject([{ code: 'gate-alive', sentence: 'a process the gate started would not stop' }])
})

it('r7: a proven tree goes to the Trash with its admin folder and pinned refs; nothing is deleted, git no longer lists it', async () => {
  const s = fixture()
  let dir = ''
  const out = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, runGate: async (cwd) => { dir = realpathSync(cwd); writeFileSync(join(cwd, 'out.txt'), 'untracked gate output\n'); return { ok: true, output: '' } } })
  expect(out.ok).toBe(true)
  expect(existsSync(dir)).toBe(false)
  const [copy] = trashOf(s.ud)
  expect(readFileSync(join(copy, 'out.txt'), 'utf8')).toBe('untracked gate output\n')
  expect(readFileSync(join(copy, 'base.txt'), 'utf8')).toBe('base\n')
  expect(existsSync(`${copy}.git-admin`)).toBe(true)
  expect(g(s.main, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length).toBe(1)
  const refs = g(s.main, 'for-each-ref', '--format=%(refname)', 'refs/hw-trash').split('\n')
  expect(refs.some((x) => x.endsWith('/head'))).toBe(true)
  expect(refs.some((x) => x.endsWith('/index'))).toBe(true)
  expect(listKeptIntegrationTrees(s.ud)).toEqual([])
})

it('r7: a write through a file opened before the Trash move lands in the Trash copy', async () => {
  const s = fixture()
  let fd = -1
  const git: GitRun = async (cwd, args, t) => {
    // the last git read before the rename (the pins' final HEAD read) in the quarantined tree
    if (fd >= 0 && args[0] === 'reflog' && /\.removing-[0-9a-f]{12}$/.test(cwd)) { const out = await gitRun(cwd, args, t); writeSync(fd, 'held-open writer\n'); return out }
    return gitRun(cwd, args, t)
  }
  try {
    const out = await runBranchGate({ r: s.r, base: s.ud, git, runGate: async (cwd) => { fd = openSync(join(cwd, 'base.txt'), 'r+'); return { ok: true, output: '' } } })
    expect(out.ok).toBe(true)
    writeSync(fd, 'and after the move\n'); fsyncSync(fd)
  } finally { if (fd >= 0) closeSync(fd) }
  const [copy] = trashOf(s.ud)
  expect(readFileSync(join(copy, 'base.txt'), 'utf8')).toMatch(/^held-open writer\n.*and after the move\n/s)
})

it('r7: a move back that git reports done but that did not land there is not "moved back": kept and listed where it is', async () => {
  const s = fixture()
  let moves = 0
  const git: GitRun = async (cwd, args, t) => {
    if (args[0] === 'worktree' && args[1] === 'move' && ++moves === 2) return { ok: true, out: '', err: '' }
    const out = await gitRun(cwd, args, t)
    if (out.ok && args[0] === 'worktree' && args[1] === 'move') writeFileSync(join(args[3], 'base.txt'), 'edited in quarantine\n')
    return out
  }
  const out = await runBranchGate({ r: s.r, base: s.ud, git, runGate: async () => ({ ok: true, output: '' }) })
  expect(out.summary).toContain('integration tree kept: quarantined')
  const kept = listKeptIntegrationTrees(s.ud)
  expect(kept).toMatchObject([{ code: 'quarantined', lane: s.r.id }])
  expect(kept[0].tree).toMatch(/\.removing-[0-9a-f]{12}$/)
  expect(readFileSync(join(kept[0].tree, 'base.txt'), 'utf8')).toBe('edited in quarantine\n')
})

it('r7: with no Trash folder a proven tree is moved back, kept ("no-trash") and listed', async () => {
  const s = fixture()
  let dir = ''
  const out = await runBranchGate({ r: s.r, base: s.ud, git: gitRun, trash: join(s.ud, 'no-such-trash'), runGate: async (cwd) => { dir = cwd; return { ok: true, output: '' } } })
  expect(out.ok).toBe(true)
  expect(out.summary).toContain('integration tree kept: no-trash')
  expect(readFileSync(join(dir, 'base.txt'), 'utf8')).toBe('base\n')
  expect(listKeptIntegrationTrees(s.ud)).toMatchObject([{ tree: dir, code: 'no-trash' }])
})
