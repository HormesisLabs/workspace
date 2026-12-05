import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const testData = mkdtempSync(join(tmpdir(), 'hw-retire-host-'))
afterAll(() => rmSync(testData, { recursive: true, force: true }))
vi.mock('electron', () => ({ app: { getPath: () => testData } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneById: vi.fn(() => null), get: vi.fn(() => undefined), archiveLeaf: vi.fn(() => ({ ok: true })), getLandingTabs: () => ({ focusedTabId: null, projectActiveTabIds: new Set() }), listLiveShellPanes: () => [], listArchivedPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getInboxSnapshot: () => ({}), getSessionRuntime: () => undefined } }))
vi.mock('./lanes/host', () => ({ lanes: () => ({ list: () => [] }) }))
vi.mock('./pane-archive-host', () => ({ liveArchiveDeps: {}, gatherArchive: vi.fn(), archiveSnapshotNow: vi.fn(), logArchiveEvent: vi.fn() }))
import { buildRecord, decideAll, filesTouched, fitRecord, inboxLinesOf, refreshRetireReport, retireReport, runRetirePass, stopRetire, type RetireHostDeps, type RetirementRecord } from './retire-host'
import { gatherArchive, archiveSnapshotNow } from './pane-archive-host'
import { tabStore } from './tab-store'
import type { ArchiveSnapshot, ArchiveSignals } from './pane-archive'
import type { GcPane, GcRun, GcInteraction } from './agent-gc'
import type { LaneRecord } from '../../shared/lanes'
import { RETIRE_DEFAULTS } from '../../shared/retire-policy'

const NOW = 1_800_000_000_000, MIN = 60_000, H = 3_600_000
const pane = (id: string, o: Partial<GcPane> = {}): GcPane => ({ paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'proj', group: 'Backend', state: 'idle', suspended: false, visible: false, pinned: false, conversationId: `conv-${id}`, lastAgentOutputAt: NOW - 2 * H, lastHumanInputAt: 0, lastOutputAt: NOW - 2 * H, ...o })
const quiet: ArchiveSignals = { monitor: { active: false, evidence: [] } }
const snap = (panes: GcPane[], o: { signals?: Record<string, ArchiveSignals>; runs?: GcRun[]; interactions?: GcInteraction[] } = {}): ArchiveSnapshot => ({
  gc: { now: NOW, panes, runs: o.runs ?? [], interactions: o.interactions ?? [], assignments: [] } as never,
  signals: new Map(panes.map(p => [p.paneId, o.signals?.[p.paneId] ?? quiet])), shells: [], archived: [],
})
const lane = (id: string, owner: string, reviewer: string, state: LaneRecord['state'], extra: Partial<LaneRecord> = {}): LaneRecord => ({ id, project: 'proj', release: 154, title: `Lane ${id}`, owner: { paneId: owner, sessionId: null }, reviewer: { paneId: reviewer, sessionId: null }, integrator: null, lead: null, base: 'b', baseSha: null, brief: `tmp/${id}/BRIEF.md`, state, round: 1, maxRounds: 3, artifacts: { patch: `tmp/${id}/x.patch`, sha: 'abc', report: `tmp/${id}/REPORT.md`, review: null }, gate: '', gateResult: null, stalled: null, required: [], events: [], tokens: { owner: 0, reviewer: 0 }, createdAt: NOW - H, updatedAt: NOW - H, stateSince: NOW - H, ...extra } as LaneRecord)
const opts = (over: Partial<Parameters<typeof decideAll>[1]> = {}): Parameters<typeof decideAll>[1] => ({ settings: RETIRE_DEFAULTS, lanes: [], parked: () => 0, draft: () => false, mode: 'live', ...over })

describe('decideAll — the snapshot feeds the policy', () => {
  it('an idle pane with quiet signals retires; each keep carries a glyph', () => {
    const out = decideAll(snap([pane('a'), pane('b', { lastAgentOutputAt: NOW - 5 * MIN })]), opts())
    expect(out.find(c => c.paneId === 'a')!.decision.retire).toBe(true)
    const b = out.find(c => c.paneId === 'b')!; expect(b.decision.retire).toBe(false); expect(b.decision.keeps[0].code).toBe('recently-active'); expect(b.glyphs).toEqual(['working'])
  })
  it('lanes from the store: an open lane keeps its owner and reviewer; closed lanes make them candidates after 10 min', () => {
    const lanes = [lane('L1', 'a', 'b', 'working'), lane('L2', 'c', 'd', 'passed')]
    const out = decideAll(snap([pane('a'), pane('b'), pane('c', { lastAgentOutputAt: NOW - 12 * MIN }), pane('d', { lastAgentOutputAt: NOW - 12 * MIN })]), opts({ lanes }))
    expect(out.find(c => c.paneId === 'a')!.decision.keeps.map(k => k.code)).toEqual(['open-lane'])
    expect(out.find(c => c.paneId === 'b')!.decision.keeps.map(k => k.code)).toEqual(['open-lane'])
    expect(out.find(c => c.paneId === 'c')!.decision).toMatchObject({ retire: true, fastPath: true })
    expect(out.find(c => c.paneId === 'd')!.decision).toMatchObject({ retire: true, fastPath: true })
  })
  it('unfinished graph nodes, monitors, leads (fleet role, group or title role), pins, parked messages and drafts keep', () => {
    const runs: GcRun[] = [{ runId: 'r', graph: 'QC', active: true, nodes: [{ nodeId: 'prepare', state: 'running', paneId: 'g' }, { nodeId: 'done', state: 'passed', paneId: 'h' }] } as never]
    const out = decideAll(snap([pane('g'), pane('h'), pane('m'), pane('lead1'), pane('lead2', { group: 'Lead' }), pane('pin', { pinned: true }), pane('park'), pane('draft', { lastHumanInputAt: NOW - H })], { runs, signals: { m: { monitor: { active: true, evidence: ['cron'] } }, lead1: { ...quiet, fleetRole: 'chief' } } }), opts({ parked: id => (id === 'park' ? 2 : 0), draft: () => undefined }))
    const codes = (id: string) => out.find(c => c.paneId === id)!.decision.keeps.map(k => k.code)
    expect(codes('g')).toEqual(['open-graph-node']); expect(out.find(c => c.paneId === 'h')!.decision.retire).toBe(true)
    expect(codes('m')).toEqual(['monitor-or-loop']); expect(codes('lead1')).toEqual(['lead']); expect(codes('lead2')).toEqual(['lead'])
    expect(codes('pin')).toEqual(['pinned']); expect(codes('park')).toEqual(['parked-message']); expect(codes('draft')).toEqual(['human-draft'])
  })
  it('live mode fails closed on missing monitor evidence and on a visible pane; the dry run reports instead', () => {
    const s = snap([pane('x'), pane('v', { visible: true })], { signals: { x: {} , v: quiet } })
    const live = decideAll(s, opts()); expect(live.find(c => c.paneId === 'x')!.decision.keeps.map(k => k.code)).toEqual(['evidence-missing']); expect(live.find(c => c.paneId === 'v')!.decision.keeps.map(k => k.code)).toEqual(['recently-active'])
    const dry = decideAll(s, opts({ mode: 'dry-run' })); expect(dry.find(c => c.paneId === 'x')!.decision).toMatchObject({ retire: true, unchecked: ['monitor'] })
  })
  it('without a lane store the ledger decides: an unanswered delegation < 24 h keeps', () => {
    const interactions: GcInteraction[] = [{ id: 'i1', at: NOW - H, updatedAt: NOW - H, kind: 'delegation', status: 'delivered', source: { paneId: 'pm', title: 'PM' }, target: { paneId: 'a', title: 'a' } }]
    const out = decideAll(snap([pane('a'), pane('pm', { group: 'Lead' })], { interactions }), opts({ lanes: undefined }))
    expect(out.find(c => c.paneId === 'a')!.decision.keeps.map(k => k.code)).toEqual(['open-delegation'])
  })
  it('archived panes are not candidates; the caller is kept', () => {
    const out = decideAll(snap([pane('z', { archived: true }), pane('me')]), opts({ callerSessionId: 's-me' }))
    expect(out.map(c => c.paneId)).toEqual(['me']); expect(out[0].decision.keeps.map(k => k.code)).toEqual(['caller'])
  })
})

describe('the retirement record', () => {
  const src = { lanes: (id: string) => [lane('hr-x', id, 'rev', 'passed', { judge: { cardId: 'c1', title: 't', choice: 'Approve', verdict: 'approved', comment: null } as never }), lane('hr-y', 'other', id, 'failed')], readFile: (p: string) => (p.endsWith('x.patch') ? '--- a/src/a.ts\n+++ b/src/a.ts\n--- a/src/b.css\n+++ b/src/b.css\n' : null), inboxText: () => '## 06:19 hr-x (Amira A.) → Orchestrator: DELIVERED …\n- detail\n## 06:52 Someone else\n## 07:00 Amira A. → Orchestrator: judge approved\n', transcriptPath: async () => '/t/conv.jsonl' }
  it('holds identity, lanes with verdicts and pointers, files touched, first brief, inbox lines, reason — from a fake lane store', async () => {
    const r = await buildRecord({ paneId: 'p1', tabId: 't1', title: 'Amira A. — Agent', role: 'Agent', group: 'Frontend', projectId: 'proj', projectName: 'HW', account: 'acct', sessionId: 's', conversationId: 'conv', cwd: '/w' }, { paneId: 'p1', retire: true, reason: 'Its lanes closed and it has been idle 12 min', keeps: [], idleMs: 0, floorMs: 0, fastPath: true, unchecked: [] }, src, NOW)
    expect(r).toMatchObject({ version: 1, name: 'Amira A. — Agent', projectId: 'proj', account: 'acct', transcriptPath: '/t/conv.jsonl', retiredAt: NOW, reason: 'Its lanes closed and it has been idle 12 min', firstBrief: 'tmp/hr-x/BRIEF.md' })
    expect(r.lanes.map(l => [l.id, l.role, l.verdict, l.sha])).toEqual([['hr-x', 'owner', 'Approve', 'abc'], ['hr-y', 'reviewer', 'FAIL', 'abc']])
    expect(r.files).toEqual(['src/a.ts', 'src/b.css'])
    expect(r.inboxLines).toEqual(['06:19 hr-x (Amira A.) → Orchestrator: DELIVERED …', '07:00 Amira A. → Orchestrator: judge approved'])
    expect(JSON.stringify(r).length).toBeLessThanOrEqual(4000)
  })
  it('never exceeds the 1 k-token budget: files, inbox lines and lane pointers shrink, identity stays', () => {
    const big: RetirementRecord = { version: 1, paneId: 'p', tabId: 't', name: 'N', role: null, group: null, projectId: null, projectName: null, account: null, sessionId: null, conversationId: null, transcriptPath: null, cwd: null, lanes: Array.from({ length: 30 }, (_, i) => ({ id: `lane-${i}`, role: 'owner' as const, state: 'passed', title: 'x'.repeat(100), patch: 'p'.repeat(80), sha: 's'.repeat(64), brief: 'b'.repeat(80), report: 'r'.repeat(80), review: null })), files: Array.from({ length: 40 }, (_, i) => `src/very/long/path/number/${i}/file.ts`), firstBrief: 'brief', inboxLines: ['l'.repeat(240), 'm'.repeat(240), 'n'.repeat(240)], retiredAt: NOW, reason: 'r' }
    const fit = fitRecord(big)
    expect(JSON.stringify(fit).length).toBeLessThanOrEqual(4000); expect(fit.name).toBe('N'); expect(fit.retiredAt).toBe(NOW); expect(fit.files.length).toBeGreaterThan(0); expect(fit.lanes.length).toBeGreaterThan(0)
  })
  it('filesTouched and inboxLinesOf are best-effort', () => {
    expect(filesTouched(['nope'], () => null)).toEqual([])
    expect(inboxLinesOf(null, 'X')).toEqual([]); expect(inboxLinesOf('## 1 Y\n', '')).toEqual([])
  })
})

describe("Health's view — the cached dry run and the manual pass", () => {
  // The snapshot is what pane-archive-host would build (mocked: `arm` sets it).
  const deps = (enabled = false): RetireHostDeps => ({
    archive: {} as never, lanes: () => [], prefs: () => ({ enabled, idleMin: 45 }), parked: () => 0, draft: () => undefined,
    record: { lanes: () => [], readFile: () => null, inboxText: () => null, transcriptPath: async () => null }, now: () => NOW,
  })
  const arm = (panes: GcPane[]) => { vi.mocked(gatherArchive).mockResolvedValue({} as never); vi.mocked(archiveSnapshotNow).mockReturnValue(snap(panes)) }

  it('is null before the first dry run; after one it counts who would retire, who is kept and why', async () => {
    stopRetire()
    expect(retireReport(NOW)).toBeNull()
    arm([pane('a'), pane('b'), pane('lead', { group: 'Lead' }), pane('busy', { lastAgentOutputAt: NOW - MIN })])
    await refreshRetireReport(deps())
    expect(retireReport(NOW)).toMatchObject({ enabled: false, idleMin: 45, wouldRetire: 2, kept: 2, unknown: 0, keepCounts: { lead: 1, 'recently-active': 1 }, names: ['a', 'b'] })
  })

  it('the pass is off by default; a paneIds list (the Health button) runs through the live policy anyway and archives with reason retire', async () => {
    arm([pane('a'), pane('lead', { group: 'Lead' })])
    expect(await runRetirePass(deps())).toMatchObject({ ok: true, outcomes: [], skipped: 'retire.enabled is off' })
    const r = await runRetirePass(deps(), { paneIds: ['a', 'lead'] })
    expect(r.outcomes.map(o => [o.paneId, o.outcome])).toEqual([['a', 'retired'], ['lead', 'kept']])
    expect(vi.mocked(tabStore.archiveLeaf)).toHaveBeenCalledWith('t-a', 'a', 'retire')
  })
})

describe('191: one retirement record per context rotation', () => {
  it('writeRecord with a per-rotation key keeps both records of a pane rotated twice; the default key is still the pane id', async () => {
    const { writeRecord, listRecords, retiredDir } = await import('./retire-host')
    const { rmSync, readdirSync } = await import('fs')
    rmSync(retiredDir(), { recursive: true, force: true })
    const base = { version: 1, paneId: 'pane-ben', tabId: 't', name: 'Ben D. — Agent', role: null, group: null, projectId: null, projectName: null, account: null, sessionId: null, conversationId: 'conv', transcriptPath: null, cwd: null, lanes: [], files: [], firstBrief: null, inboxLines: [], reason: 'context cap (soft)', handoff: null } as unknown as RetirementRecord
    writeRecord({ ...base, retiredAt: 1 }, 'pane-ben-1')
    writeRecord({ ...base, retiredAt: 2, dies: ['Monitor (CI watch)'] }, 'pane-ben-2')
    expect(readdirSync(retiredDir()).sort()).toEqual(['pane-ben-1.json', 'pane-ben-2.json'])
    expect(listRecords().map((r) => r.retiredAt)).toEqual([2, 1])
    expect(listRecords()[0].dies).toEqual(['Monitor (CI watch)'])
    writeRecord({ ...base, retiredAt: 3 })
    expect(readdirSync(retiredDir())).toContain('pane-ben.json')
    rmSync(retiredDir(), { recursive: true, force: true })
  })
})
