/** P2 (358, founder capture 4 Dec): getRunStatus was 0.8 s of every 30 s on the main thread, 689 ms of it from the
 *  GRAPH_STATUS IPC (the sidebar's per-project graph tree polls the status of EVERY run each 5 s). Per run, `viewOf`
 *  looked each node's pane up three times (findPaneById; a finished run's panes are gone, so each lookup was a full
 *  store scan) and filtered every run to find the run's children. Counted: one pane lookup per node; the children and
 *  node views are what they were. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const io = vi.hoisted(() => ({ userData: '', lookups: 0, panes: new Map<string, string>() }))
vi.mock('electron', () => ({ app: { getPath: () => io.userData } }))
vi.mock('../../../shared/feature-flags', () => ({ FEATURES: { agentGraphs: true } }))
vi.mock('../logger', () => ({ getLogger: () => ({ info() {}, warn() {}, error() {}, debug() {} }) }))
vi.mock('../pty-manager', () => ({ ptyManager: {
  getAgentStates: () => ({ 'pty-live-0': 'working' }), listSessions: () => [], getAssignedClaudeSessionId: () => null,
} }))
vi.mock('../tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => { io.lookups++; const sid = io.panes.get(id); return sid ? { tabId: `tab-${id}`, leaf: { id, sessionId: sid } } : null },
  findPaneBySessionId: () => null,
} }))

let runner: typeof import('./runner')
const RUNS = 60
const NODES = 4

beforeEach(async () => {
  io.userData = mkdtempSync(join(tmpdir(), 'hw-p2-status-'))
  const dir = join(io.userData, 'graph-runs'); mkdirSync(dir)
  io.lookups = 0; io.panes.clear()
  io.panes.set('pane-0-0', 'pty-live-0')
  for (let r = 0; r < RUNS; r++) {
    const runId = `r_p2run${r}`
    const graph = { name: `g${r % 5}`, nodes: Object.fromEntries(Array.from({ length: NODES }, (_, n) => [`n${n}`, { agent: 'claude', brief: `do ${n}` }])) }
    const nodes = Object.fromEntries(Array.from({ length: NODES }, (_, n) => [`n${n}`, { state: n === 0 && r === 0 ? 'running' : 'passed', attempts: 1, paneId: `pane-${r}-${n}`, sessionId: `pty-old-${r}-${n}` }]))
    writeFileSync(join(dir, `${runId}.json`), JSON.stringify({
      runId, root: '/w/project', graphId: `/w/project/.hormesis/graphs/g${r % 5}.json`, graph, nodes,
      ...(r === 0 ? {} : { finished: { ok: true, at: 1_000 + r, reason: 'completed' } }),
      // Every 3rd run is a child of the run before it; run 1 has several children.
      ...(r % 3 === 0 && r > 0 ? { parentRunId: `r_p2run${r - 1}`, parentNodeId: 'n0' } : {}),
      ...(r > 1 && r % 10 === 5 ? { parentRunId: 'r_p2run1', parentNodeId: 'n1' } : {}),
    }))
  }
  vi.resetModules()
  runner = await import('./runner')
  runner.__resetRuns()
  await runner.restoreRunHistory()
})
afterEach(() => { runner.__resetRuns(); rmSync(io.userData, { recursive: true, force: true }) })

type View = { runId: string; parentRunId?: string; children: Array<{ runId: string }>; nodes: Record<string, { liveSessionId: string; liveAgentState?: string; agentState?: string; paneId?: string }> }

describe('P2 · graph status for every run', () => {
  it(`${RUNS} runs x ${NODES} nodes: one pane lookup per node`, () => {
    io.lookups = 0
    const views = runner.getRunStatus() as View[]
    expect(views).toHaveLength(RUNS)
    expect(io.lookups, 'findPaneById calls for one status read').toBe(RUNS * NODES)
  })

  it('node views and children are what they were: live session from the pane, else the recorded one; children in run order', () => {
    const views = runner.getRunStatus() as View[]
    const byId = new Map(views.map((v) => [v.runId, v]))
    expect(byId.get('r_p2run0')!.nodes.n0).toMatchObject({ liveSessionId: 'pty-live-0', liveAgentState: 'working' })
    expect(byId.get('r_p2run7')!.nodes.n2).toMatchObject({ liveSessionId: 'pty-old-7-2', paneId: 'pane-7-2' })
    expect(byId.get('r_p2run7')!.nodes.n2.liveAgentState).toBeUndefined()
    for (const v of views) {
      const expected = views.filter((c) => c.parentRunId === v.runId).map((c) => c.runId)
      expect(v.children.map((c) => c.runId), v.runId).toEqual(expected)
    }
    expect(byId.get('r_p2run1')!.children.map((c) => c.runId).sort()).toEqual(['r_p2run15', 'r_p2run25', 'r_p2run35', 'r_p2run45', 'r_p2run5', 'r_p2run55'])
    // One run's detailed status still lists its children.
    expect((runner.getRunStatus('r_p2run2') as View).children.map((c) => c.runId)).toEqual(['r_p2run3'])
  })
})
