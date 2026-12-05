/** 674 · only real leads are lead cards; long-asleep agents fold away (founder 20 Nov: "why does BirdBite show ~50
 *  leads"; "we need to hide asleep agents based on how long they've been asleep, correct?"). Founder shape: BirdBite's 31
 *  Lead-group panes from his workspace.db (20 Nov ~10:30Z), through the real path: saved tabs → `asleepAgents` →
 *  `placePairs` → `foldAsleep` → `homeMapModel`. */
import { describe, expect, it } from 'vitest'
import { asleepAgents } from './readiness'
import { foldAsleep, type FoldFacts } from './fold-rule'
import { placePairs } from './lead-placement'
import { isLeadCard } from './lead-card'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import type { TerminalTab } from '../../stores/terminalStore'
import { BIRDBITE_LEAD_GROUP_20NOV as PANES, BIRDBITE_REAL_LEADS, type FounderLeadGroupPane } from '../../../shared/lead-membership.674.fixture'

const now = Date.parse('2026-11-20T10:30:00Z'), DAY = 86_400_000
const MAIN = '9320776d'
const identity = (p: FounderLeadGroupPane) => p.identity ? { name: p.name, ...p.identity } : undefined
const tabOf = (p: FounderLeadGroupPane): TerminalTab => ({
  id: `t-${p.paneId}`, title: p.name, cwd: '/bb', domainId: 'bb', group: 'Lead',
  tree: { kind: 'leaf', id: p.paneId, sessionId: `s-${p.paneId}`, paneKind: p.kind, ...(identity(p) ? { agentIdentity: identity(p) } : { userTitle: p.name }),
    ...(p.spawnedBy ? { spawnedByPaneId: p.spawnedBy } : {}), archived: { at: now - (p.asleepDays ?? 0) * DAY, reason: 'suspend' } },
} as unknown as TerminalTab)
const liveRow = (p: FounderLeadGroupPane): HomeAgent => ({ paneId: p.paneId, sessionId: `s-${p.paneId}`, tabId: `t-${p.paneId}`, title: p.name, displayName: p.name,
  projectId: 'bb', projectName: 'BirdBite', group: 'Lead', state: 'idle', agentIdentity: identity(p) ?? null, spawnedBy: p.spawnedBy ?? null, ...(p.paneId === MAIN ? { mainLead: true } : {}) })

/** The BirdBite map: the four panes with no `asleepDays` are live rows (BigLead, PROD Lead, and two restored asleep, which
 *  the founder's poll lists), the 27 others are asleep from the saved tabs. */
function birdbite(overrides: { asleepAll?: boolean; perma?: string } = {}) {
  const asleepPanes = PANES.filter(p => overrides.asleepAll || p.asleepDays != null)
  const live = overrides.asleepAll ? [] : PANES.filter(p => p.asleepDays == null).map(liveRow)
  const tabs = asleepPanes.map(p => tabOf(p.asleepDays == null ? { ...p, asleepDays: 2 } : p))
  if (overrides.perma) for (const t of tabs) if ((t.tree as { id: string }).id === overrides.perma) Object.assign(t.tree, { permaAgentId: 'birdbite-morning-card' })
  const sleepers = asleepAgents(tabs, () => 'BirdBite', { tierAt: {}, mainLead: { [MAIN]: true } })
  return { live, sleepers, pool: placePairs([...live, ...sleepers]).agents }
}
const facts = (o: Partial<FoldFacts> = {}): FoldFacts => ({ now, windowMs: 2 * 3_600_000, open: new Set(), showGroup: () => false, liveProjects: new Set(['bb']), ...o })
const asleepCards = (shown: HomeAgent[]) => shown.filter(a => a.asleep).map(a => a.paneId!).sort()
const leadCards = (shown: HomeAgent[]) => homeMapModel([], shown, [], { now }).nodes.filter(n => n.kind === 'agent' && isLeadCard(n)).map(n => n.agent!.paneId!).sort()

describe('674 · BirdBite at founder shape', () => {
  it('only real leads are lead cards; of the 9 asleep, only the one asleep under a week stays (founder pick c759faa9); the 20 helpers fold', () => {
    const { pool } = birdbite()
    const { shown, foldedAgents } = foldAsleep(pool, facts())
    const realAsleep = BIRDBITE_REAL_LEADS.filter(id => PANES.find(p => p.paneId === id)!.asleepDays != null)
    expect(realAsleep).toHaveLength(9)
    // the agent (2) — UI Lead, asleep 1.6 days; the other 8 slept 13 to 65 days and sit behind the ☾ chip.
    expect(asleepCards(shown)).toEqual(['388860c3'])
    expect(leadCards(shown)).toEqual(['16d23fda', '388860c3', '9320776d'])
    // Every helper is behind the ☾ chip, none is a card: the 18 asleep, and the two live idle ones (Rule C, no lead keep).
    const helpers = PANES.filter(p => !BIRDBITE_REAL_LEADS.includes(p.paneId)).map(p => p.paneId)
    expect(helpers).toHaveLength(20)
    const longLeads = realAsleep.filter(id => id !== '388860c3')
    expect(foldedAgents.map(a => a.paneId!).sort()).toEqual([...helpers, ...longLeads].sort())
  })

  it('"show asleep on map" (his explicit show) draws the helpers as workers beside the lead that spawned them, never as leads', () => {
    const { pool } = birdbite()
    const { shown } = foldAsleep(pool, facts({ showGroup: () => true }))
    const helpers = PANES.filter(p => p.asleepDays != null && !BIRDBITE_REAL_LEADS.includes(p.paneId) && p.spawnedBy === MAIN).map(p => p.paneId)
    expect(helpers.length).toBeGreaterThan(10)
    const nodes = homeMapModel([], shown, [], { now }).nodes
    for (const id of helpers) {
      const n = nodes.find(x => x.agent?.paneId === id)!
      expect(isLeadCard(n), id).toBe(false)
      expect(n.pairedWith?.paneId, id).toBe(MAIN)
    }
    expect(leadCards(shown)).toEqual([...BIRDBITE_REAL_LEADS].sort())
  })

  it('r2 (review): a helper the regroup moved out of Lead (`leftLeadAt`, stamped by that move) is still drawn beside BigLead', () => {
    const { live, sleepers } = birdbite()
    const id = '9e667fcf'
    const owner = (moved: Partial<HomeAgent>) => {
      const agents = [...live, ...sleepers].map(a => a.paneId === id ? { ...a, ...moved } : a)
      const { shown } = foldAsleep(placePairs(agents).agents, facts({ showGroup: () => true }))
      return homeMapModel([], shown, [], { now }).nodes.find(n => n.agent?.paneId === id)?.pairedWith?.paneId
    }
    expect(owner({})).toBe(MAIN)
    expect(owner({ group: null, leftLeadAt: now - DAY })).toBe(MAIN)
    // The human's own move (no stamp) is his group choice: an ordinary agent there.
    expect(owner({ group: 'Research' })).toBeUndefined()
  })

  it('a project with no live agent: its real leads asleep a day or more fold too; its main lead never does', () => {
    const { pool } = birdbite({ asleepAll: true })
    const { shown } = foldAsleep(pool, facts({ liveProjects: new Set() }))
    expect(asleepCards(shown)).toEqual([MAIN])
    // With the project live again the leads asleep under a week come back as cards (the fold closes and archives nothing).
    // (Here every pane sleeps: PROD Lead, live in his fleet, is asleep 2 days.)
    expect(asleepCards(foldAsleep(pool, facts()).shown)).toEqual(['16d23fda', '388860c3', MAIN].sort())
  })

  it('never folded: an end of open work (a lane it owns, a card, a question) and a permanent agent', () => {
    const consultant = '9e667fcf', poster = 'b3ae922f'
    const { pool } = birdbite({ perma: poster })
    const { shown } = foldAsleep(pool, facts({ open: new Set([consultant]) }))
    expect(asleepCards(shown)).toEqual(expect.arrayContaining([consultant, poster]))
    // A permanent agent outside the Lead group (BirdBite Morning Card's owner sits in Ops) stays a card too: before 674 it
    // folded like any sleeper.
    const ownerTab = { ...tabOf({ paneId: 'a5463fe4', kind: 'claude', name: 'BirdBite Morning Card — Owner', identity: { role: 'Owner', source: 'automatic' }, asleepDays: 3 }), group: 'Ops' }
    Object.assign(ownerTab.tree, { permaAgentId: 'birdbite-morning-card' })
    const owner = asleepAgents([ownerTab], () => 'BirdBite')
    expect(asleepCards(foldAsleep(owner, facts()).shown)).toEqual(['a5463fe4'])
  })
})
