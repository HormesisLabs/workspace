import { describe, expect, it } from 'vitest'
import { SLOT_START_GRACE_MS, SLOT_STALE_SAMPLES, acquire, createState, reconcile, type HeavySlotsState, type SampledProcess } from './heavy-slots'

/**
 * 509 item 2 (26 Oct, FOLLOWUPS 07:47 + 498): HEAVY grants were adopted only by NAME (`isHeavy` + `matchesKind`), so a
 * run whose processes did not match its ticket's kind had nothing to hold its slot: the agent (2)'s gate (`python
 * run-gate.py` → typecheck, then vitest, then guards) under a `vitest` ticket, the agent (2)'s plain Electron rig under
 * a `browser` ticket. Two samples later the slot was "reclaimed" with the run alive, heavy_status read 0/3, and other
 * lanes started on top of it. Now a grant with no name match adopts its pane's RUN by tree: the topmost process its pane
 * started after the ticket was asked for, whose tree does work (a node, test, browser or Electron process), never the
 * agent itself, its MCP servers or an idle shell; and a run adopted that way may be re-adopted when its root changes.
 */
const GB = 1024 ** 3
const host = { availableMem: 20 * GB, freeDisk: 100 * GB, swapUsed: 0, swapTotal: 0 }
const T0 = 1_000_000_000
const pane = (id: string) => ({ paneId: id, tabId: 't', title: id })
const proc = (pid: number, ppid: number, cls: SampledProcess['cls'], command: string, startedAt: number, paneId = 'p-lena'): SampledProcess =>
  ({ pid, ppid, cls, command, owner: pane(paneId), rss: 100 * 1024 ** 2, startedAt })
const sample = (s: HeavySlotsState, procs: SampledProcess[], now: number) => reconcile(s, { procs, host, now })

// A Claude agent pane, long before any ticket: its shell, the agent, two MCP servers.
const agentPane = (paneId = 'p-lena') => [
  proc(10, 1, 'other', '-zsh', T0 - 3_600_000, paneId),
  proc(11, 10, 'agent', 'claude --resume abc', T0 - 3_600_000, paneId),
  proc(12, 11, 'node', 'node /Users/x/mcp-server/dist/server.js', T0 - 3_600_000, paneId),
  proc(13, 11, 'node', 'node /opt/homebrew/lib/node_modules/@playwright/mcp/cli.js', T0 - 3_600_000, paneId),
]

function granted(kind: 'vitest' | 'browser', paneId = 'p-lena') {
  let s = sample(createState({ budget: 3 }), [], T0 - 1).state
  const a = acquire(s, { kind, owner: { role: 'lane', paneId } }, T0)
  expect(a.result.granted).toBe(true)
  s = a.state
  return s
}

describe('509 item 2 · a grant holds its pane\'s run, whatever the run is called', () => {
  it('Lena\'s gate under a vitest ticket: typecheck first, vitest, a gap, vitest again; held throughout, then given back', () => {
    let s = granted('vitest')
    const wrapper = proc(20, 11, 'other', '/bin/zsh -c python3 tmp/run-gate.py', T0 + 5_000)
    const python = proc(21, 20, 'other', 'python3 tmp/run-gate.py', T0 + 5_000)
    const steps: SampledProcess[][] = [
      [proc(22, 21, 'tsc', 'node node_modules/.bin/tsc --build', T0 + 6_000)],
      [proc(22, 21, 'tsc', 'node node_modules/.bin/tsc --build', T0 + 6_000)],
      [proc(22, 21, 'tsc', 'node node_modules/.bin/tsc --build', T0 + 6_000)],
      [proc(23, 21, 'vitest', 'node node_modules/.bin/vitest run --maxWorkers=1', T0 + 100_000)],
      [], // python between two runs
      [],
      [proc(24, 21, 'vitest', 'node node_modules/.bin/vitest run src/**/*.guard*.test.ts', T0 + 190_000)],
    ]
    steps.forEach((step, i) => {
      const r = sample(s, [...agentPane(), wrapper, python, ...step], T0 + (i + 1) * 30_000)
      s = r.state
      expect(r.reclaimed, `sample ${i + 1}`).toEqual([])
      expect(s.granted).toHaveLength(1)
    })
    expect(s.granted[0].pid).toBe(20) // the run's root, not the agent, not an MCP server
    // The gate ends: only the agent pane is left. Given back after the usual two samples.
    for (let i = 0; i < SLOT_STALE_SAMPLES; i++) s = sample(s, agentPane(), T0 + (10 + i) * 30_000).state
    expect(s.granted).toHaveLength(0)
  })

  it('Martin\'s plain Electron rig under a browser ticket is held while it runs', () => {
    let s = granted('browser', 'p-martin')
    const rig = [
      proc(30, 11, 'other', '/bin/zsh -c node scripts/typing-rig.mjs', T0 + 2_000, 'p-martin'),
      proc(31, 30, 'node', 'node scripts/typing-rig.mjs', T0 + 2_000, 'p-martin'),
      proc(32, 31, 'electron', '/x/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron out/main/index.js', T0 + 3_000, 'p-martin'),
      proc(33, 32, 'electron', '/x/Electron.app/Contents/Frameworks/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)', T0 + 3_000, 'p-martin'),
    ]
    for (let i = 1; i <= 6; i++) {
      const r = sample(s, [...agentPane('p-martin'), ...rig], T0 + i * 30_000)
      s = r.state
      expect(r.reclaimed).toEqual([])
    }
    expect(s.granted[0].pid).toBe(30)
  })

  it('adopts nothing that was there before the ticket, nothing idle and nothing that does no work: no slot is held forever', () => {
    let s = granted('vitest')
    const idle = [
      ...agentPane(),
      proc(40, 11, 'other', '/bin/zsh -c tail -f /tmp/gate.log', T0 + 4_000), // a watcher the agent started after
      proc(41, 40, 'other', 'tail -f /tmp/gate.log', T0 + 4_000),
      proc(42, 10, 'other', '-zsh', T0 + 4_000), // a subshell at its prompt
    ]
    for (let i = 0; i < SLOT_STALE_SAMPLES; i++) s = sample(s, idle, T0 + (i + 1) * 30_000).state
    expect(s.granted[0].pid).toBeNull() // 541: startup grace must not adopt pre-existing helpers.
    s = sample(s, idle, T0 + SLOT_START_GRACE_MS).state
    expect(s.granted).toHaveLength(0)
  })

  it('a bare vitest is still adopted by name, as before', () => {
    let s = granted('vitest')
    const r = sample(s, [...agentPane(), proc(50, 11, 'other', '/bin/zsh -c npx vitest run', T0 + 2_000), proc(51, 50, 'vitest', 'node node_modules/.bin/vitest run', T0 + 2_000)], T0 + 30_000)
    s = r.state
    expect(s.granted[0].pid).toBe(51)
  })

  it('two grants in one pane each hold their own run, never the same one', () => {
    let s = granted('browser')
    s = acquire(s, { kind: 'vitest', owner: { role: 'lane', paneId: 'p-lena' } }, T0 + 60_000).state
    const runA = [proc(60, 11, 'other', '/bin/zsh -c node rig.mjs', T0 + 2_000), proc(61, 60, 'electron', 'Electron rig.js', T0 + 2_000)]
    const runB = [proc(62, 11, 'other', '/bin/zsh -c python3 run-gate.py', T0 + 70_000), proc(63, 62, 'tsc', 'node tsc --build', T0 + 70_000)]
    s = sample(s, [...agentPane(), ...runA], T0 + 30_000).state
    s = sample(s, [...agentPane(), ...runA, ...runB], T0 + 90_000).state
    expect(Object.fromEntries(s.granted.map((t) => [t.kind, t.pid]))).toEqual({ browser: 60, vitest: 62 })
  })
})
