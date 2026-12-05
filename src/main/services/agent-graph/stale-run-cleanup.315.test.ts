import { describe, expect, it } from 'vitest'
import { cleanupStaleRuns, forceWaivable, type ArchivedRunNodes, type StaleCleanupDeps } from './stale-run-cleanup'

// 315 (4) + (5), on the founder's case shape (3 Oct): the 310 apply archived 44 runs, but their node panes stayed live —
// kept by "unstaged-work … transcript is unreadable; edit ownership unknown" and "monitor-or-loop … transcript not found;
// cannot prove no schedule". (5) force archives exactly those; (4) a node PTY no tab holds is closed by the cleanup itself.

const UNKNOWN = { code: 'unstaged-work', detail: 'uncommitted changes in shared working tree and its transcript is unreadable; edit ownership unknown' }
const NO_SCHEDULE = { code: 'monitor-or-loop', detail: 'transcript not found; cannot prove no schedule' }
const OWN_EDITS = { code: 'unstaged-work', detail: 'uncommitted edits this pane wrote: backend/scripts/prod_daily_report.py' }
const CHILD = { code: 'monitor-or-loop', detail: 'live child process: sleep 600; transcript not found; cannot prove no schedule' }
const HUMAN = { code: 'recent-human-input', detail: 'typed 2 h ago' }

const archived: ArchivedRunNodes[] = [
  { runId: 'r_muslg0g9_vb7a', graph: 'founder-hourly-brief', nodes: [{ nodeId: 'brief', paneId: 'f6287d1a', sessionId: 's1' }] },
  { runId: 'r_mup0acu6_um6m', graph: 'prod-daily-report', nodes: [{ nodeId: 'check', paneId: '243ac31a', sessionId: 's2' }] },
  { runId: 'r_muqgi0c0_nacq', graph: 'debug-capture-queue', nodes: [{ nodeId: 'capture', paneId: '9fafefde', sessionId: 's3' }] },
  { runId: 'r_muq5sd63_737c', graph: 'debug-capture-queue', nodes: [{ nodeId: 'capture', paneId: 'gone', sessionId: 'old' }] },
  { runId: 'r_tabless', graph: 'nightly-audit', nodes: [{ nodeId: 'audit', paneId: 'no-leaf', sessionId: 'pty-orphan' }] },
]
const KEEPS: Record<string, Array<{ code: string; detail: string }>> = {
  f6287d1a: [UNKNOWN], // Codex brief node: only the missing-transcript keep
  '243ac31a': [OWN_EDITS, NO_SCHEDULE], // its own edit: never forced
  '9fafefde': [NO_SCHEDULE, HUMAN], // a human typed there: never forced
}

function harness() {
  const calls = { archive: [] as Array<{ ids: string[]; waived: boolean }>, closed: [] as string[] }
  const d: StaleCleanupDeps = {
    now: () => 0, runs: () => [],
    stop: () => ({ ok: true }), archiveRun: () => ({ ok: true }),
    paneLive: (id) => ({ live: id in KEEPS, title: id, tabId: `tab-${id}` }),
    evaluate: async (ids) => ids.map(paneId => ({ paneId, wouldArchive: !(KEEPS[paneId] ?? []).length, keeps: KEEPS[paneId] ?? [] })),
    archivePanes: async (ids, waive) => {
      calls.archive.push({ ids, waived: !!waive })
      return ids.map(paneId => {
        const held = (KEEPS[paneId] ?? []).filter(k => !waive?.(k))
        return held.length ? { paneId, outcome: 'skipped', detail: 'kept', keeps: held } : { paneId, outcome: 'archived', detail: waive ? 'waived' : 'idle' }
      })
    },
    archivedRuns: () => archived,
    tablessSession: (n) => (n.sessionId === 'pty-orphan' ? 'pty-orphan' : null),
    closeSession: (sid) => { calls.closed.push(sid) },
  }
  return { d, calls }
}

describe('315 (5) force: only the keeps a missing transcript creates', () => {
  it('waives unknown ownership and an unprovable schedule; never own edits, a live child, or any other keep', () => {
    expect(forceWaivable(UNKNOWN)).toBe(true)
    expect(forceWaivable(NO_SCHEDULE)).toBe(true)
    expect(forceWaivable({ code: 'monitor-or-loop', detail: 'no conversation id; cannot prove no schedule' })).toBe(true)
    expect(forceWaivable(OWN_EDITS)).toBe(false)
    expect(forceWaivable({ code: 'unstaged-work', detail: 'uncommitted changes in its own working tree: a.ts' })).toBe(false)
    expect(forceWaivable(CHILD)).toBe(false)
    expect(forceWaivable({ code: 'monitor-or-loop', detail: 'process tree unreadable: ps failed' })).toBe(false)
    expect(forceWaivable(HUMAN)).toBe(false)
    expect(forceWaivable({ code: 'live-state', detail: 'agent is monitoring' })).toBe(false)
    // r2 F4: only the exact texts a MISSING transcript creates. Every other "ownership unknown" / "cannot prove" holds.
    for (const detail of [
      'wrote into more than 8 other repositories; edit ownership unknown', // its transcript WAS read
      'git status failed for /Users/alexmorgan/Work/BirdBite/backend; edit ownership unknown',
      'git status failed in its working tree; edit ownership unknown',
      'could not read its working tree or transcript; edit ownership unknown',
      'uncommitted changes in working tree; edit ownership unknown',
      'uncommitted changes in shared working tree (4 panes); edit ownership unknown',
    ]) expect(forceWaivable({ code: 'unstaged-work', detail })).toBe(false)
    for (const detail of [
      'transcript unreadable (EACCES: permission denied); cannot prove no schedule', // exists but cannot be read: 2b keeps it too
      'process tree unavailable; transcript not found; cannot prove no schedule',
      'monitor/loop evidence not gathered; cannot prove none',
    ]) expect(forceWaivable({ code: 'monitor-or-loop', detail })).toBe(false)
    expect(forceWaivable({ code: 'recent-human-input', detail: NO_SCHEDULE.detail })).toBe(false) // the text alone is not enough
  })
})

describe('315: already-archived runs whose node panes are still live', () => {
  it('dry run (default): lists them with their tab, marks what force would archive, closes nothing', async () => {
    const { d, calls } = harness()
    const r = await cleanupStaleRuns(d)
    expect(r.runs.map(x => x.runId)).toEqual(['r_muslg0g9_vb7a', 'r_mup0acu6_um6m', 'r_muqgi0c0_nacq', 'r_tabless']) // r_muq5sd63: its pane is gone
    expect(r.runs[0]).toMatchObject({ why: 'run already archived; its node panes are still live', panes: [{ paneId: 'f6287d1a', tabId: 'tab-f6287d1a', action: `kept: ${UNKNOWN.code}: ${UNKNOWN.detail} — force:true would archive it (only its missing transcript holds it)` }] })
    expect(r.runs[1].panes[0].action).toBe(`kept: ${OWN_EDITS.code}: ${OWN_EDITS.detail}; ${NO_SCHEDULE.code}: ${NO_SCHEDULE.detail}`) // own edits: never forceable
    expect(r.runs[2].panes[0].action).toBe(`kept: ${NO_SCHEDULE.code}: ${NO_SCHEDULE.detail}; ${HUMAN.code}: ${HUMAN.detail}`)
    expect(r.runs[3].panes[0].action).toBe('tabless: its PTY (pty-orphan) is alive in no tab; would close it')
    expect(calls.archive).toEqual([]); expect(calls.closed).toEqual([])
    expect(r.summary).toMatch(/^0 stale run\(s\) and 4 archived run\(s\) with live panes; 0 pane\(s\) would be archived, 3 kept, 1 tabless PTY\(s\) would be closed\. Dry run/)
  })

  it('dry run with force: the same pane reads "would archive with force"; the others are still kept', async () => {
    const { d, calls } = harness()
    const r = await cleanupStaleRuns(d, { force: true })
    expect(r.runs[0].panes[0].action).toBe('would archive with force (resumable; waives unstaged-work)')
    expect(r.runs[1].panes[0].action).toMatch(/^kept: unstaged-work: uncommitted edits this pane wrote/)
    expect(calls.archive).toEqual([])
  })

  it('dryRun:false without force: the archive policy decides (all three stay kept); (4) the tabless PTY is closed', async () => {
    const { d, calls } = harness()
    const r = await cleanupStaleRuns(d, { dryRun: false })
    expect(calls.archive.every(c => !c.waived)).toBe(true)
    expect(calls.closed).toEqual(['pty-orphan'])
    expect(r.runs[0].panes[0].action).toBe(`skipped: kept (${UNKNOWN.code}: ${UNKNOWN.detail})`)
    expect(r.runs[3].panes[0].action).toBe('tabless: closed its PTY (pty-orphan)')
  })

  it('dryRun:false + force: archives the pane kept only by its missing transcript; own edits and human input still hold', async () => {
    const { d, calls } = harness()
    const r = await cleanupStaleRuns(d, { dryRun: false, force: true })
    expect(calls.archive.filter(c => c.waived).map(c => c.ids)).toEqual([['f6287d1a']]) // only it is retried with the waiver
    expect(r.runs[0].panes[0].action).toBe('archived: waived')
    expect(r.runs[1].panes[0].action).toMatch(/^skipped: kept \(unstaged-work: uncommitted edits this pane wrote/)
    expect(r.runs[2].panes[0].action).toMatch(/recent-human-input/)
    expect(r.summary).toBe('0 stale run(s) and 4 archived run(s) with live panes handled; 1 pane(s) archived, 2 kept or failed, 1 tabless PTY(s) closed.')
  })
})
