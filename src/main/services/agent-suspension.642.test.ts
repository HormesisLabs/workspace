import { describe, expect, it } from 'vitest'
import { awakeReasons, pickSuspensionCandidates, SUSPEND_IDLE_FLOOR_MS, type SuspensionRow } from './agent-suspension'

const NOW = Date.parse('2026-11-14T10:50:20Z')
const row = (i: number, over: Partial<SuspensionRow>): SuspensionRow => ({
  sessionId: `s${i}`, kind: 'claude', visible: false, busy: false, suspended: false, resumable: true,
  lastVisibleAt: 0, lastOutputAt: NOW - 30 * 60_000, lastHumanInputAt: 0, obligations: [], ...over,
})

describe('642 · why live agents stay awake at memory red', () => {
  it('names each live row\'s first reason, obligations by code, and the candidates the picker takes', () => {
    const rows: SuspensionRow[] = [
      row(1, { visible: true }), row(2, { busy: true }), row(3, { busy: true }),
      row(4, { lastOutputAt: NOW - 60_000 }), row(5, { resumable: false }),
      row(6, { lastHumanInputAt: NOW - 10 * 60_000 }), row(7, { obligations: undefined }),
      row(8, { obligations: ['open-lane: owes the next move on lane 640 as owner (working)', 'unstaged-work: uncommitted changes'] }),
      row(9, { obligations: ['open-lane: owes the next move on lane 641 as owner (working)'] }),
      row(10, {}), row(11, { suspended: true }),
    ]
    expect(awakeReasons(rows, SUSPEND_IDLE_FLOOR_MS, NOW)).toBe(
      'busy=2 open-lane=2 visible=1 under-floor=1 not-resumable=1 recent-human-input=1 obligations-unread=1 unstaged-work=1 candidate=1')
    // The histogram's "candidate" is exactly what the budget's reclaim pass may take.
    expect(pickSuspensionCandidates(rows, { liveAgentBudget: 1, idleSuspendMinutes: 0 }, NOW)).toEqual(['s10'])
  })
})
