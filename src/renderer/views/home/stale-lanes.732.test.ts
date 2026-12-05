/** 732 · the founder's BirdBite map on 1 Dec (release354): his saved map drew 25 BirdBite cards; 16 of them were archived or
 *  suspended workers and reviewers kept a card only because a lane naming them still read "in flight" (assigned, working,
 *  failed, escalated, reviewing) though nobody had moved it for 8 to 41 days. Through the real path: saved tabs →
 *  `asleepAgents` → `placePairs` → `foldAsleep`, with the lane keep as `AgentInteractions` builds it. */
import { describe, expect, it } from 'vitest'
import { asleepAgents } from './readiness'
import { foldAsleep, type FoldFacts } from './fold-rule'
import { placePairs } from './lead-placement'
import { laneCardPanes } from '../../lib/asleep-age'
import type { HomeAgent } from '../home-map-model'
import type { TerminalTab } from '../../stores/terminalStore'
import type { LaneRecord } from '../../../shared/lanes'
import { BIRDBITE_LANES_1DEC, BIRDBITE_MAP_1DEC as PANES, FOUNDER_732_NOW as now, type Founder732Pane } from './stale-lanes.732.fixture'

const DAY = 86_400_000, MIN = 60_000
const identity = (p: Founder732Pane) => ({ name: `${p.paneId} — ${p.role ?? 'Agent'}`, role: p.role ?? 'Agent', source: p.identitySource ?? 'automatic' })
const asleepTab = (p: Founder732Pane): TerminalTab => ({
  id: `t-${p.paneId}`, title: p.paneId, cwd: '/bb', domainId: 'bb', group: p.group,
  tree: { kind: 'leaf', id: p.paneId, sessionId: `s-${p.paneId}`, paneKind: p.kind, agentIdentity: identity(p), ...(p.spawnedBy ? { spawnedByPaneId: p.spawnedBy } : {}),
    ...(p.mainLead ? { mainLead: true } : {}), archived: { at: now - p.asleepDays! * DAY, reason: 'suspend' } },
} as unknown as TerminalTab)
const liveRow = (p: Founder732Pane): HomeAgent => ({
  paneId: p.paneId, sessionId: `s-${p.paneId}`, tabId: `t-${p.paneId}`, title: p.paneId, displayName: identity(p).name, projectId: 'bb', projectName: 'BirdBite',
  group: p.group, agentIdentity: identity(p), spawnedBy: p.spawnedBy ?? null, ...(p.mainLead ? { mainLead: true } : {}),
  ...(p.suspended ? { state: 'unknown', availability: 'suspended' } : { state: p.live!, lastOutputAt: now - (p.outputMinutesAgo ?? 0) * MIN }),
} as HomeAgent)
// 733: his lanes are automatic (`auto/…`): read 2 Dec from his lane store, all 11 escalated ones, the 4 BirdBite ones here
// included, raise their ask to their lead (`laneNoticeAudience` 'lead'), so none has a Needs-you row that keeps its owner.
const lanes = BIRDBITE_LANES_1DEC.map((l, i) => ({ id: `lane-${i}`, auto: true, state: l.state, stateSince: now - l.movedDaysAgo * DAY, updatedAt: now - l.movedDaysAgo * DAY,
  owner: { paneId: l.owner }, reviewer: { paneId: l.reviewer }, additionalReviewer: l.additionalReviewer ? { paneId: l.additionalReviewer } : null }) as unknown as LaneRecord)
const pins = PANES.filter(p => p.pinned).map(p => p.paneId)

function birdbiteCards(open: string[]): string[] {
  const sleepers = asleepAgents(PANES.filter(p => p.asleepDays != null).map(asleepTab), () => 'BirdBite', { tierAt: {}, mainLead: {} })
  const pool = placePairs([...PANES.filter(p => p.asleepDays == null).map(liveRow), ...sleepers]).agents
  const facts: FoldFacts = { now, windowMs: 2 * 3_600_000, recent: {}, open: new Set(open), showGroup: () => false, liveProjects: new Set(['bb']) }
  return foldAsleep(pool, facts).shown.map(a => a.paneId!).sort()
}

describe("732 · the founder's BirdBite map, 1 Dec", () => {
  it('the fixture is his map: 25 cards, 8 with a process, 15 archived (one pinned), 2 suspended', () => {
    expect(PANES).toHaveLength(25)
    expect(PANES.filter(p => p.live)).toHaveLength(8)
    expect(PANES.filter(p => p.asleepDays != null)).toHaveLength(15)
    expect(PANES.filter(p => p.suspended)).toHaveLength(2)
    expect(PANES.filter(p => p.pinned && !p.live).map(p => p.paneId)).toEqual(['b507cb5c'])
  })

  it('stale lanes keep nothing: his map draws the 8 agents with a process and his pinned sleeper; the 16 past workers and reviewers fold', () => {
    const cards = birdbiteCards([...laneCardPanes(lanes, now), ...pins])
    const expected = [...PANES.filter(p => p.live).map(p => p.paneId), 'b507cb5c'].sort()
    expect(cards).toEqual(expected)
    expect(cards).toHaveLength(9)
  })

  it('the same lanes moved within the day (live work in flight): every party is still a card, as 674 r2 wants', () => {
    const fresh = lanes.map(l => ({ ...l, stateSince: now - 3_600_000, updatedAt: now - 3_600_000 }))
    expect(birdbiteCards([...laneCardPanes(fresh, now), ...pins])).toHaveLength(25)
  })
})
