import { afterAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'

const { createAuto } = vi.hoisted(() => ({ createAuto: vi.fn(async () => ({ ok: true })) }))
vi.mock('./host', () => ({ lanes: () => ({ createAuto }) }))

/** 527 (BirdBite, 29 Oct): an automatic lane merged into whatever branch the main checkout had at spawn, and nothing on
 *  the lane said which; `lanes.repoint` took only names of letters, digits and . _ / -, and never asked whether the
 *  branch exists, so a typo surfaced at the next delivery. The lane records its target, and a target is any branch
 *  name git takes that exists in the lane's repository (local or remote-tracking). */
const root = realpathSync(mkdtempSync(join(tmpdir(), 'hw-527-lane-')))
afterAll(() => rmSync(root, { recursive: true, force: true }))

function rig(branches: Set<string> | null) {
  const store = new MemoryLaneStore()
  const ports: LaneServicePorts = {
    store, pane: (id) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'birdbite', lastOutputAt: null }),
    brief: async () => ({ status: 'delivered', detail: '' }), runGate: async () => ({ ok: true, summary: 'merges clean', durationMs: 1 }),
    sha256: async () => null, fileExists: () => true, escalate: () => {}, inbox: () => {}, now: () => 1, log: { info() {}, warn() {} },
    ...(branches ? { branchExists: async (_lane: unknown, name: string) => branches.has(name) } : {}),
  }
  const svc = new LaneService(ports)
  const lane = () => svc.create({ id: 'v41/papercut', title: 'Papercut', owner: 'p-owner', reviewer: 'p-rev', base: '/BirdBite', brief: '/BRIEF.md' }, 'p-lead')
  return { svc, store, lane }
}

describe('527: a lane\'s target is any existing branch', () => {
  it('repoint takes a branch name with characters git allows (+, @, unicode) when the branch exists', async () => {
    const r = rig(new Set(['release/v4+hotfix', 'user@fix', 'feature/über', 'origin/main']))
    await r.lane()
    for (const target of ['release/v4+hotfix', 'user@fix', 'feature/über', 'origin/main']) {
      expect(await r.svc.repoint('v41/papercut', { target }, 'p-lead'), target).toMatchObject({ ok: true, lane: { target } })
    }
  })

  it('a target that is not a branch in the lane\'s repository is refused at once, and the lane keeps its target', async () => {
    const r = rig(new Set(['main']))
    await r.lane()
    const res = await r.svc.repoint('v41/papercut', { target: 'mian' }, 'p-lead')
    expect(res).toMatchObject({ ok: false, code: 'bad-input' })
    if (!res.ok) expect(res.error).toBe("target: mian is not a branch in lane v41/papercut's repository (local or remote-tracking): nothing was changed")
    expect(r.store.get('v41/papercut')!.target ?? null).toBeNull()
    // Without the port (a store that cannot read git), the name alone decides, as before.
    const blind = rig(null)
    await blind.lane()
    expect(await blind.svc.repoint('v41/papercut', { target: 'mian' }, 'p-lead')).toMatchObject({ ok: true, lane: { target: 'mian' } })
  })

  it('names git refuses stay refused, before git is asked', async () => {
    const asked: string[] = []
    const r = rig(null)
    const store = new MemoryLaneStore()
    const svc = new LaneService({ ...(r.svc as unknown as { p: LaneServicePorts }).p, store, branchExists: async (_l, n) => { asked.push(n); return true } })
    await svc.create({ id: 'v41/papercut', title: 'Papercut', owner: 'p-owner', reviewer: 'p-rev', base: '/BirdBite', brief: '/BRIEF.md' }, 'p-lead')
    for (const target of ['a..b', '-x', 'x.lock', 'a b', 'x~1', 'x^', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a//b', '.hidden', 'x/.y', 'x/', 'x.', '@', 'a@{1}', 'x'.repeat(201)]) {
      expect(await svc.repoint('v41/papercut', { target }, 'p-lead'), target).toMatchObject({ ok: false, code: 'bad-input' })
    }
    expect(asked).toEqual([])
  })

  it('createAuto records the target it is given (the tree\'s base branch)', async () => {
    const r = rig(null)
    const res = await r.svc.createAuto({ id: 'auto/w-1', title: 'Fix', owner: 'p-owner', lead: 'p-lead', base: '/BirdBite', brief: '/b.md', project: 'birdbite', target: 'main' })
    expect(res).toMatchObject({ ok: true, lane: { auto: true, target: 'main' } })
  })

  it('the automatic lane at spawn names the tree\'s base branch as its target', async () => {
    const { autoLaneForSpawn } = await import('./auto-lane')
    createAuto.mockClear()
    await autoLaneForSpawn({ ownerPaneId: 'p-owner', leadPaneId: 'p-lead', isolation: { tree: '/t', branch: 'hw/fix-1', main: '/BirdBite', baseBranch: 'main' }, title: 'Fix', projectId: 'birdbite', userData: join(root, 'ud') })
    expect(createAuto).toHaveBeenCalledWith(expect.objectContaining({ id: 'auto/fix-1', base: '/BirdBite', target: 'main' }))
  })
})

describe('527: laneTargetExists against real git', () => {
  const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, {}) }).trim()
  it('a local branch or a remote-tracking one exists; a typo does not; a folder outside any repository is unknown', async () => {
    const { laneTargetExists } = await import('./branch')
    const { gitRun, repoFacts } = await import('../worker-trees/host')
    const repo = join(root, 'repo')
    mkdirSync(repo, { recursive: true })
    g(repo, 'init', '-q', '-b', 'main')
    writeFileSync(join(repo, 'a.txt'), 'a\n'); g(repo, 'add', 'a.txt'); g(repo, 'commit', '-q', '-m', 'init')
    g(repo, 'branch', 'release/v4+hotfix')
    g(repo, 'update-ref', 'refs/remotes/origin/main', g(repo, 'rev-parse', 'HEAD'))
    const facts = (d: string) => repoFacts(d, gitRun)
    expect(await laneTargetExists(repo, 'release/v4+hotfix', gitRun, facts)).toBe(true)
    expect(await laneTargetExists(repo, 'origin/main', gitRun, facts)).toBe(true)
    expect(await laneTargetExists(repo, 'mian', gitRun, facts)).toBe(false)
    const plain = join(root, 'plain'); mkdirSync(plain, { recursive: true })
    expect(await laneTargetExists(plain, 'main', gitRun, facts)).toBeNull()
  })
})

// 527 r1 (Reviewer R1): a repoint that gives a new base AND a target checks the target in the NEW base's repository; a
// refusal leaves the lane as it was.
it('X1 repoint validates a simultaneous new base and target against the new repository',async()=>{
 const r=rig(null);await r.lane();
 const ports=(r.svc as any).p;
 ports.branchExists=async(lane:any,name:string)=>lane.base==='/NewRepo'&&name==='new-main';
 const result=await r.svc.repoint('v41/papercut',{base:'/NewRepo',target:'new-main'},'p-lead');
 expect(result).toMatchObject({ok:true,lane:{base:'/NewRepo',target:'new-main'}});
});
it('X2 a branch existing only in the old repository is not accepted for the new base',async()=>{
 const r=rig(null);await r.lane();
 (r.svc as any).p.branchExists=async(lane:any,name:string)=>lane.base==='/BirdBite'&&name==='old-only';
 expect(await r.svc.repoint('v41/papercut',{base:'/NewRepo',target:'old-only'},'p-lead')).toMatchObject({ok:false,code:'bad-input'});
 expect(r.store.get('v41/papercut')?.base).toBe('/BirdBite');
});

// 527 r2 (the agent, 29 Oct): the effective target must always exist in the effective base. A new base with no target
// checks the KEPT target there; a missing one refuses and the lane keeps both. Clearing the target ('') always works.
it('a new base without a target checks the kept target in the new repository', async () => {
  const r = rig(null); await r.lane()
  const facts: Record<string, string[]> = { '/BirdBite': ['main'], '/NewRepo': ['trunk'], '/Mirror': ['main'] }
  ;(r.svc as any).p.branchExists = async (lane: { base: string }, name: string) => (facts[lane.base] ?? []).includes(name)
  expect(await r.svc.repoint('v41/papercut', { target: 'main' }, 'p-lead')).toMatchObject({ ok: true, lane: { target: 'main' } })
  const res = await r.svc.repoint('v41/papercut', { base: '/NewRepo' }, 'p-lead')
  expect(res).toMatchObject({ ok: false, code: 'bad-input' })
  if (!res.ok) expect(res.error).toBe("target main doesn't exist in /NewRepo: pass a target or clear it")
  expect(r.store.get('v41/papercut')).toMatchObject({ base: '/BirdBite', target: 'main' })
  expect(await r.svc.repoint('v41/papercut', { base: '/Mirror' }, 'p-lead')).toMatchObject({ ok: true, lane: { base: '/Mirror', target: 'main' } })
  expect(await r.svc.repoint('v41/papercut', { base: '/NewRepo', target: '' }, 'p-lead')).toMatchObject({ ok: true, lane: { base: '/NewRepo' } })
  expect(r.store.get('v41/papercut')!.target ?? null).toBeNull()
})

// RC 327 F2 (Kip G. (2), Codex): the target check awaits git, and another repoint may change the lane meanwhile. What
// was checked (the base and the kept target) must be what is applied; otherwise the repoint refuses, nothing changed.
it('RC327 X7 concurrent repoints never commit a target validated against a superseded base',async()=>{
 const r=rig(null);await r.lane();const p=(r.svc as any).p;
 let release!:()=>void,entered!:()=>void;const gate=new Promise<void>(f=>{release=f}),started=new Promise<void>(f=>{entered=f});
 p.branchExists=async(lane:any,target:string)=>{if(target==='old-only'){entered();await gate;return lane.base==='/BirdBite'}return lane.base==='/NewRepo'&&target==='new-main'};
 const first=r.svc.repoint('v41/papercut',{target:'old-only'},'p-lead');await started;
 expect(await r.svc.repoint('v41/papercut',{base:'/NewRepo',target:'new-main'},'p-lead')).toMatchObject({ok:true});
 release();await first;
 expect(r.store.get('v41/papercut')).toMatchObject({base:'/NewRepo',target:'new-main'});
});

it('a new base that keeps the target refuses when the target changed while it was checked', async () => {
  const r = rig(null); await r.lane()
  const p = (r.svc as any).p
  const facts: Record<string, string[]> = { '/BirdBite': ['main', 'dev'], '/Mirror': ['main'] }
  let release!: () => void, entered!: () => void
  const gate = new Promise<void>((f) => { release = f }), started = new Promise<void>((f) => { entered = f })
  p.branchExists = async (lane: { base: string }, name: string) => {
    if (lane.base === '/Mirror') { entered(); await gate }
    return (facts[lane.base] ?? []).includes(name)
  }
  expect(await r.svc.repoint('v41/papercut', { target: 'main' }, 'p-lead')).toMatchObject({ ok: true })
  const moving = r.svc.repoint('v41/papercut', { base: '/Mirror' }, 'p-lead') // checks the kept `main` in /Mirror
  await started
  expect(await r.svc.repoint('v41/papercut', { target: 'dev' }, 'p-lead')).toMatchObject({ ok: true, lane: { target: 'dev' } })
  release()
  const res = await moving
  expect(res).toMatchObject({ ok: false, code: 'conflict' })
  if (!res.ok) expect(res.error).toBe('lane v41/papercut changed while its target was checked (another repoint): nothing was changed; read it again and retry')
  expect(r.store.get('v41/papercut')).toMatchObject({ base: '/BirdBite', target: 'dev' })
})
