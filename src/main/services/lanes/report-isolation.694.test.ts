import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { trackTempDir } from '../../test-support/temp-dirs'
import * as workers from '../worker-trees/host'
import { newLane } from './machine'
import { LaneService, type LaneServicePorts } from './service'
import { MemoryLaneStore } from './store'
import type { LaneRecord } from './schema'

/**
 * 694 5a r6 (round 5 review, the agent's report controls, tmp/reviews/694-5a-a5542a97/report-controls.txt): the merged
 * report is read only ACROSS requests too. Its work check runs on the host's live adapter (`host.ts` `laneWorkLive`),
 * whose `shipped` discount caches proofs; the report must not write that shared cache, or a later drop reads the
 * report's answer. These run the real host adapters, with electron and the app's stores mocked out.
 */
const f = vi.hoisted(() => ({ temp: '' }))
vi.mock('electron', () => ({ app: { getPath: () => f.temp }, BrowserWindow: {}, ipcMain: {} }))
vi.mock('../database', () => ({ domains: {}, getDb: vi.fn() }))
vi.mock('../logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }))
vi.mock('../pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneById: () => null, get: () => null, getTabDomainId: () => null, listActiveAgentPanes: () => [], listArchivedAgentPanes: () => [] } }))
vi.mock('../toast', () => ({ pushToast: vi.fn() }))
vi.mock('../surface-service', () => ({}))
vi.mock('../scratch-gc/host', () => ({ diskPressure: () => 'ok', setLaneDeliveryResolver: vi.fn(), setLaneOpenResolver: vi.fn() }))

const root = trackTempDir(realpathSync(mkdtempSync(join(tmpdir(), 'hw-694-r6-'))))
f.temp = root
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env: hermeticEnv(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }) }).trim()
let n = 0
const NOW = Date.parse('2026-11-25T12:00:00Z')
const write = (dir: string, rel: string, text: string) => { mkdirSync(join(dir, rel, '..'), { recursive: true }); writeFileSync(join(dir, rel), text) }
function rig() {
  const repo = join(root, `repo${n++}`)
  mkdirSync(repo, { recursive: true })
  g(repo, 'init', '-q', '-b', 'main')
  write(repo, 'a.ts', 'export const a = 1\n// keep a\n'); write(repo, 'b.ts', 'export const b = 1\n// keep b\n')
  g(repo, 'add', '.'); g(repo, 'commit', '-q', '-m', 'init')
  const tree = `${repo}-wt`
  g(repo, 'worktree', 'add', '-q', '-b', 'hw/w', tree)
  write(tree, 'a.ts', 'export const a = 2\n// keep a\n'); g(tree, 'add', '.'); g(tree, 'commit', '-q', '-m', 'lane: a = 2')
  write(tree, 'b.ts', 'export const b = 2\n// keep b\n'); g(tree, 'add', '.'); g(tree, 'commit', '-q', '-m', 'lane: b = 2')
  return { repo, tree, head: g(tree, 'rev-parse', 'HEAD') }
}
function svcRig(over: Partial<LaneServicePorts>) {
  const store = new MemoryLaneStore()
  const briefs: unknown[] = [], lead: unknown[] = []
  const ports = {
    store,
    pane: (id: string) => ({ paneId: id, sessionId: `s-${id}`, name: id, projectId: 'p', lastOutputAt: null }),
    brief: async (...a: unknown[]) => { briefs.push(a); return { status: 'delivered', detail: 'typed' } },
    runGate: async () => ({ ok: true, summary: 'ok', durationMs: 1 }),
    sha256: async () => 'a'.repeat(64), fileExists: () => true, escalate: () => {}, inbox: () => {},
    leadBus: { emit: (...a: unknown[]) => { lead.push(a); return null }, note() {}, watch: () => ({ events: [], cursor: 0 }) },
    now: () => NOW, log: { info() {}, warn() {} },
    ...over,
  } as unknown as LaneServicePorts
  const svc = new LaneService(ports)
  const passed = (id: string, o: Partial<LaneRecord> = {}): LaneRecord => {
    const l = newLane({ id, title: id, project: 'p', release: null, owner: { paneId: `o-${id}`, sessionId: null, name: `Owner ${id}` }, reviewer: { paneId: 'rv', sessionId: null, name: 'Rev' }, integrator: { paneId: 'pm', sessionId: null, name: 'Lena T.' }, lead: { paneId: 'pm', sessionId: null, name: 'Lena T.' }, base: '/repo', baseSha: null, brief: '/B.md', gate: '' }, NOW)
    const r: LaneRecord = { ...l, state: 'passed', ...o }
    store.put(r)
    return r
  }
  return { svc, store, briefs, lead, passed }
}

describe('694 5a r6: the merged report writes no shared state (the round-5 report controls, on the real host adapters)', () => {
  it('preserves durable state on a local merge with untracked work', async () => {
    const { laneWorkLive, mergedCheckLive } = await import('./host')
    const r = rig(); g(r.repo, 'merge', '--ff-only', 'hw/w'); write(r.tree, 'pending.ts', 'untracked\n')
    const h = svcRig({ laneWork: laneWorkLive, mergedCheck: mergedCheckLive })
    h.passed('review/local', { artifacts: { patch: null, sha: r.head, branch: { name: 'hw/w', head: r.head, main: r.repo, baseBranch: 'main' }, report: '/D', review: '/R' } })
    const index = g(r.tree, 'rev-parse', '--absolute-git-dir') + '/index'
    const snapshot = () => JSON.stringify([h.store.list(), h.briefs, h.lead, g(r.repo, 'show-ref'), readFileSync(index, 'hex'), statSync(index, { bigint: true }).mtimeNs.toString(), readFileSync(r.tree + '/pending.ts', 'utf8')])
    const before = snapshot()
    const report = await h.svc.mergedReport({})
    expect(report.rows).toMatchObject([{ id: 'review/local', clean: false, untracked: 1 }])
    expect(snapshot()).toBe(before)
  })

  it('reading the report cannot change whether a later drop refuses two outstanding commits (with a cold control lane)', async () => {
    const { laneWorkLive, mergedCheckLive } = await import('./host')
    const r = rig()
    const base = g(r.repo, 'rev-parse', 'main')
    g(r.repo, 'checkout', '-qb', 'temp-integration')
    g(r.repo, 'merge', '-q', '--no-ff', '-m', 'Merge work', 'hw/w')
    const merged = g(r.repo, 'rev-parse', 'HEAD')
    g(r.repo, 'checkout', '-q', 'main')
    g(r.repo, 'branch', '-D', 'temp-integration')
    g(r.repo, 'update-ref', 'refs/remotes/origin/main', merged)
    const actual = workers.gitRun
    let updated = false
    const spy = vi.spyOn(workers, 'gitRun').mockImplementation(async (cwd, args, timeout) => {
      const result = await actual(cwd, args, timeout)
      // The proof adapter just read the local tip to key its cache: a concurrent fast-forward of local main.
      if (!updated && cwd === r.repo && args.join(' ') === 'rev-parse --verify --quiet refs/heads/main') {
        expect(result.out.trim()).toBe(base)
        g(r.repo, 'update-ref', 'refs/heads/main', merged, base); updated = true
      }
      return result
    })
    try {
      const h = svcRig({ laneWork: laneWorkLive, mergedCheck: mergedCheckLive })
      const artifacts = { patch: null, sha: r.head, branch: { name: 'hw/w', head: r.head, main: r.repo, baseBranch: 'main' }, report: '/D', review: '/R' }
      h.passed('review/reported', { artifacts })
      const rep = await h.svc.mergedReport({})
      expect(updated).toBe(true)
      expect(rep.rows).toMatchObject([{ id: 'review/reported' }])
      g(r.repo, 'update-ref', 'refs/heads/main', base, merged)
      g(r.repo, 'update-ref', 'refs/remotes/origin/main', base, merged)
      expect(g(r.repo, 'rev-list', '--count', 'hw/w', '--not', 'main', 'origin/main')).toBe('2')
      h.passed('review/control', { artifacts })
      const control = await h.svc.drop('review/control', 'pm', 'close delivery', { because: 'shipped' })
      expect(control).toMatchObject({ ok: false, code: 'unreleased-work' })
      const result = await h.svc.drop('review/reported', 'pm', 'close delivery', { because: 'shipped' })
      expect(result, 'the same verdict as the control: the report left nothing behind').toMatchObject({ ok: false, code: 'unreleased-work' })
      expect(h.svc.get('review/reported')?.state).toBe('passed')
    } finally { spy.mockRestore() }
  })
})
