/** 515 guard: the tier pass reads no transcript of a TIERED pane (`runArchiveTierPass` gathers the candidates only).
 *  That is right only while nothing a transcript gives can take a pane out of the tier. The archive gather's transcript
 *  signals are `monitor` (schedule evidence) and `finalReport` (last message). If a test here fails, a transcript-derived
 *  reason now releases tiered panes: either read tiered transcripts again in `runArchiveTierPass`, or take the new reason
 *  from a live fact. release322 read ~1,179 tiered transcripts every pass and stalled main 2–3 s every 5 min. */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import type { GcPane, GcSnapshot } from './agent-gc'
import { planArchiveTier, TIER_RELEASE, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

const NOW = 1_800_000_000_000, H = 3_600_000, TIER = 24 * H

const tieredPane: GcPane = {
  paneId: 't', sessionId: 's-t', tabId: 'tab-t', kind: 'claude', title: 't', projectId: 'proj', group: 'Ops',
  state: 'idle', suspended: true, archived: true, visible: false, pinned: false, conversationId: 'conv-t',
  lastAgentOutputAt: NOW - 48 * H, lastHumanInputAt: 0, lastOutputAt: NOW - 48 * H,
}
const snap = (sig: ArchiveSignals): ArchiveSnapshot => {
  const gc: GcSnapshot = { now: NOW, panes: [tieredPane], runs: [], interactions: [], assignments: [], isResumable: () => true }
  return { gc, signals: new Map([['t', sig]]), shells: [], archived: [] }
}
const judgeTiered = (sig: ArchiveSignals) => planArchiveTier(snap(sig), { olderThanMs: TIER, paneIds: new Set(), tiered: new Set(['t']) })
const judgeCandidate = (sig: ArchiveSignals) => planArchiveTier(snap(sig), { olderThanMs: TIER, paneIds: new Set(['t']) })

/** Every value the transcript half of the gather can give, including none (what a tiered pane now gets). */
const TRANSCRIPT_SIGNALS: ArchiveSignals[] = [
  {},
  { monitor: { active: false, evidence: [] } },
  { monitor: { active: true, evidence: ['ScheduleWakeup due 10:20 (in 20m)'] } },
  { monitor: { active: true, evidence: ['CronCreate */5 * * * *'] } },
  { monitor: { active: true, evidence: ['transcript unreadable; cannot prove no schedule'] } },
  { finalReport: true },
  { finalReport: false },
  { monitor: { active: true, evidence: ['Monitor tail -f build.log'] }, finalReport: true },
]

describe('515 · nothing a transcript gives takes a pane out of the Archived tier', () => {
  it('no transcript signal releases a tiered pane, while a live fact does (the check can see a release)', () => {
    for (const sig of TRANSCRIPT_SIGNALS) expect(judgeTiered(sig).release, JSON.stringify(sig)).toEqual([])
    expect(judgeTiered({ keepAlive: { reason: 'pinned', at: NOW, by: 'human' } }).release.map((e) => e.paneId)).toEqual(['t'])
  })

  it('the keeps transcript signals produce are not release reasons', () => {
    const baseline = new Set(judgeCandidate({ monitor: { active: false, evidence: [] }, finalReport: false }).keeping.flatMap((e) => e.keeps.map((k) => k.code)))
    const fromTranscripts = new Set<string>()
    for (const sig of TRANSCRIPT_SIGNALS) {
      for (const e of judgeCandidate(sig).keeping) for (const k of e.keeps) if (!baseline.has(k.code)) fromTranscripts.add(k.code)
    }
    expect(fromTranscripts).toContain('monitor-or-loop') // the check is not vacuous
    for (const code of fromTranscripts) expect(TIER_RELEASE.has(code as never), code).toBe(false)
  })

  it('the archive gather still has exactly two transcript-derived fields (a new one must be judged here too)', () => {
    const host = readFileSync('src/main/services/pane-archive-host.ts', 'utf8')
    const gathered = host.match(/export interface ArchiveGathered \{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect([...gathered.matchAll(/^\s+(\w+):/gm)].map((m) => m[1])).toEqual(['gc', 'processes', 'schedules', 'finalReports'])
    // The tier pass gathers transcripts for the candidates only.
    expect(host).toMatch(/const g = await gatherArchive\(deps, ids\)/)
  })
})
