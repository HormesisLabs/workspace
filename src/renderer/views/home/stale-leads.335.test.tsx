/** 335 · stale leads (founder, 5 Oct, founder-stale-leads-0510.png: BirdBite Leads shows 7 leads, 6 long asleep, one a
 *  Codex pair). On the map: a Codex pair, Codex reviewer or inspector is never a lead; r4 (founder, 6 Oct): it sits in its
 *  partner's group right after the partner, marked by the `paired` icon only (no new text); with no known partner it is an
 *  ordinary agent. Each project's main lead is never folded away unless archived by hand; other stale leads in the
 *  Archived tier leave the map; promote and demote are one click. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { homeMapModel, type HomeAgent } from '../home-map-model'
import { foldAsleep } from './fold-rule'
import { agentMenuBlocked } from './lead-and-wake'
import { afterPartners, partnerOf, placePairs, placeSideRole } from './lead-placement'
import type { AgentInteraction } from '../../../shared/agent-interactions'

const bb = { projectId: 'birdbite', projectName: 'BirdBite' }
const id = (name: string, role: string, source: 'user' | 'automatic' = 'automatic', promotedFrom?: { role?: string; group?: string | null }) =>
  ({ name: `${name} — ${role}`, role, source, ...(promotedFrom ? { promotedFrom } : {}) })
const biglead: HomeAgent = { ...bb, paneId: 'big', sessionId: 'pty-big', tabId: 't-big', title: 'BirdBite BigLead', displayName: 'BirdBite BigLead', state: 'idle', group: 'Lead', agentIdentity: id('BirdBite BigLead', 'Lead', 'user') }
const asleepLead = (paneId: string, name: string, o: Partial<HomeAgent> = {}): HomeAgent =>
  ({ ...bb, paneId, sessionId: `pty-${paneId}`, tabId: `t-${paneId}`, title: name, displayName: name, state: 'asleep', asleep: true, asleepLead: true, group: 'Lead', agentIdentity: id(name, 'Lead', 'user'), ...o })
const hana: HomeAgent = { ...bb, paneId: 'hana', sessionId: 'pty-hana', tabId: 't-hana', title: 'Hana Z. — Codex pair', displayName: 'Hana Z. — Codex pair', state: 'idle', group: 'Lead', agentIdentity: id('Hana Z.', 'Codex pair'), spawnedBy: 'big' }
const promotedPair: HomeAgent = { ...hana, paneId: 'pp', sessionId: 'pty-pp', tabId: 't-pp', title: 'Kip — Lead', displayName: 'Kip — Lead', agentIdentity: id('Kip', 'Lead', 'user', { role: 'Codex pair', group: 'Lead' }) }
const worker: HomeAgent = { ...bb, paneId: 'w', sessionId: 'pty-w', tabId: 't-w', title: 'Ops worker', state: 'working', group: 'Ops' }

const where = (agents: HomeAgent[], paneId: string, receipts: AgentInteraction[] = []) => {
  const n = homeMapModel([], agents, receipts).nodes.find(x => x.agent?.paneId === paneId)!
  return { leadership: !!n.leadership, group: n.agent?.group ?? null }
}
const order = (agents: HomeAgent[], receipts: AgentInteraction[] = []) =>
  homeMapModel([], agents, receipts).nodes.filter(n => n.kind === 'agent').map(n => `${n.leadership ? 'L:' : `${n.agent?.group ?? '-'}:`}${n.agent!.paneId}`)
const link = (kind: string, from: string, to: string, at: number) => ({ kind, status: 'delivered', at, source: { paneId: from }, target: { paneId: to } }) as unknown as AgentInteraction
const opsLead: HomeAgent = { ...worker, paneId: 'ops', sessionId: 'pty-ops', tabId: 't-ops', title: 'Ops worker 2', group: 'Ops', state: 'idle' }

describe('335 r4 · a Codex pair sits beside its partner, in its group, never as a lead', () => {
  it("the founder's Hana Z. — Codex pair (spawned by BigLead) is drawn in Leads right after BigLead; Leads counts BigLead only", () => {
    const m = homeMapModel([], [biglead, worker, hana], [])
    expect(order([biglead, worker, hana])).toEqual(['L:big', 'L:hana', 'Ops:w'])
    expect(m.nodes.find(n => n.agent?.paneId === 'hana')).toMatchObject({ leadership: true, pairedWith: { paneId: 'big', name: 'BirdBite BigLead' } })
    expect(m.nodes.find(n => n.agent?.paneId === 'big')?.pairs).toEqual([{ paneId: 'hana', name: 'Hana Z. — Codex pair' }])
    expect(m.groups.find(g => g.key === 'birdbite::@leadership')?.activity?.total).toBe(1)
    expect(m.groups.filter(g => g.kind === 'group').map(g => g.key)).toEqual(['birdbite::@leadership', 'birdbite::Ops'])
  })

  it("a worker's pair sits in the worker's group, right after it", () => {
    const pair: HomeAgent = { ...hana, paneId: 'p2', sessionId: 'pty-p2', tabId: 't-p2', group: 'Lead', spawnedBy: 'w' }
    expect(order([biglead, worker, opsLead, pair])).toEqual(['L:big', 'Ops:w', 'Ops:p2', 'Ops:ops'])
  })

  it('the partner, without a spawn record: the first agent it worked with (a delegation or review, either way); never a pair, never another project', () => {
    const orphan: HomeAgent = { ...hana, spawnedBy: undefined }
    expect(partnerOf(orphan, [biglead, worker, orphan], [link('review', 'hana', 'w', 2), link('delegation', 'big', 'hana', 1)])?.paneId).toBe('big')
    expect(partnerOf(orphan, [biglead, worker, orphan], [link('message', 'big', 'hana', 1), link('review', 'w', 'hana', 2)])?.paneId).toBe('w')
    const other: HomeAgent = { ...worker, paneId: 'x', projectId: 'other', projectName: 'Other' }
    const pair2: HomeAgent = { ...hana, paneId: 'p3', spawnedBy: undefined }
    expect(partnerOf(orphan, [other, pair2, orphan], [link('delegation', 'x', 'hana', 1), link('delegation', 'p3', 'hana', 2)])).toBeUndefined()
  })

  it('no known partner: an ordinary agent (Other agents when filed under a lead group), no icon, no relationship invented', () => {
    const orphan: HomeAgent = { ...hana, spawnedBy: undefined }
    expect(where([biglead, orphan], 'hana')).toEqual({ leadership: false, group: null })
    const n = homeMapModel([], [biglead, orphan], []).nodes.find(x => x.agent?.paneId === 'hana')!
    expect(n.pairedWith).toBeUndefined()
    expect(placeSideRole(placeSideRole(orphan)).group).toBeNull()
  })

  it('a pair promoted once is still not a lead; an inspector filed elsewhere stays there; placement is idempotent', () => {
    expect(where([biglead, { ...promotedPair, spawnedBy: undefined }], 'pp')).toEqual({ leadership: false, group: null })
    const inspector: HomeAgent = { ...worker, paneId: 'insp', sessionId: 'pty-insp', group: 'Design', agentIdentity: id('Ida', 'Inspector') }
    expect(where([biglead, inspector], 'insp')).toEqual({ leadership: false, group: 'Design' })
    const once = placePairs([biglead, worker, hana]).agents
    expect(placePairs(once).agents).toEqual(once)
    expect(afterPartners([hana, worker, biglead], new Map([['hana', biglead]])).map(a => a.paneId)).toEqual(['w', 'big', 'hana'])
  })
})

describe('335 · a lead in the Archived tier leaves the map; the main lead stays', () => {
  const facts = { now: Date.now(), windowMs: 3_600_000, recent: {}, open: new Set<string>() }
  it("the founder's six stale BirdBite leads, tiered by main, are not cards; BigLead (the main lead) is", () => {
    const stale = ['V4', 'USER Profiling', 'PROD Lead', 'PM BirdBite', 'Ravi Z. — Agent'].map((n, i) => asleepLead(`s${i}`, n, { archivedTier: true }))
    const hanaAsleep: HomeAgent = { ...hana, state: 'asleep', asleep: true, archivedTier: true }
    const r = foldAsleep([biglead, ...stale, hanaAsleep].map(placeSideRole), facts)
    expect(r.shown.map(a => a.paneId)).toEqual(['big'])
    expect(r.archivedTier.map(a => a.paneId).sort()).toEqual(['hana', 's0', 's1', 's2', 's3', 's4'])
  })
  // r4 (founder 6 Oct: "main leads agents in projects should not be hidden even if asleep").
  it("each project's main lead is never folded away: asleep for a month, even with a stale tier stamp; the other stale leads still leave", () => {
    const month = 30 * 86_400_000
    const main = asleepLead('main', 'BigLead', { mainLead: true, archivedTier: true, archivedAt: Date.now() - month })
    const stale = asleepLead('s', 'V4', { archivedTier: true, archivedAt: Date.now() - month })
    const r = foldAsleep([main, stale], { ...facts, showGroup: () => false })
    expect(r.shown.map(a => a.paneId)).toEqual(['main'])
    expect(r.archivedTier.map(a => a.paneId)).toEqual(['s'])
  })
  it('a main lead the human archived by hand is not forced back: the tier rule applies to it as to any lead', () => {
    const byHand = asleepLead('main', 'BigLead', { mainLead: true, archivedByHand: true, archivedTier: true })
    expect(foldAsleep([byHand], facts).archivedTier.map(a => a.paneId)).toEqual(['main'])
  })
  it('an asleep lead not (yet) in the tier is still a card, as before; one the human opened stays a card even tiered', () => {
    const r = foldAsleep([asleepLead('fresh', 'Fresh'), asleepLead('opened', 'Opened', { archivedTier: true })], { ...facts, open: new Set(['opened']) })
    expect(r.shown.map(a => a.paneId)).toEqual(['fresh', 'opened'])
  })
})

describe('335 · promote and demote are one click on the card', () => {
  it('the row reasons: a lead is demotable asleep or awake; a run coordinator is not; a pair cannot be promoted', () => {
    expect(agentMenuBlocked({ leadership: true, agent: biglead })).toBeUndefined()
    expect(agentMenuBlocked({ leadership: true, agent: asleepLead('a', 'A') })).toBeUndefined()
    expect(agentMenuBlocked({ leadership: true, agent: worker })).toBe('leads by its run')
    expect(agentMenuBlocked({ leadership: false, agent: hana })).toBe('not a lead role')
    expect(agentMenuBlocked({ leadership: false, agent: worker })).toBeUndefined()
  })

  const promoteLead = vi.fn(async () => ({ tabId: 't-w', paneId: 'w', group: 'Lead', changed: true }))
  const demoteLead = vi.fn(async () => ({ tabId: 't-big', paneId: 'big', group: null, changed: true }))
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const w = window as unknown as { workspace?: Record<string, unknown> }
    w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), unarchivePane: vi.fn() }, agents: { ...((w.workspace?.agents as object) ?? {}), promoteLead, demoteLead }, archive: { counts: async () => ({ total: 0 }) } }
    promoteLead.mockClear(); demoteLead.mockClear()
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
  const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
  const card = (label: RegExp) => [...document.querySelectorAll<SVGGElement>('[data-home-agent]')].find(el => label.test(el.getAttribute('aria-label') ?? ''))!
  const menu = () => screen.queryByRole('menu', { name: /^Agent / })

  // No new text (founder, 6 Oct: "it readded text next to the icons"); r4: the pairing is an ICON on the pair's card.
  it('the pair card: the paired icon (tooltip "Paired with BirdBite BigLead"), no tag, no lead chrome, no "pair" text on the map', () => {
    render(<HomeActivityMap {...props} agents={[biglead, hana, worker]} />)
    const pair = card(/Hana Z/), lead = card(/BirdBite BigLead/)
    const icon = pair.querySelector('[data-icon="paired"]')!
    expect(icon.getAttribute('aria-label')).toBe('Paired with BirdBite BigLead')
    expect(pair.querySelectorAll('[data-icon="paired"]')).toHaveLength(1)
    expect(lead.querySelector('[data-icon="paired"]')).toBeNull()
    expect(pair.querySelector('.home-card-metadata')).toBeNull()
    expect(pair.querySelector('[aria-label="Lead"], [aria-label="Runs a graph"], [aria-label="Pair"], [data-prominent="true"]')).toBeNull()
    expect(screen.queryByText(/pairs?\b/i, { selector: '.home-map-group-name, .home-map-group-counts, .home-map-label, .home-map-name' })).toBeNull()
    expect(screen.queryByText('Leads & pairs')).toBeNull()
  })

  // r3 (verifier R2-F3, verify-r2-pair-coordinator probe): a pair that launched a graph still has no lead chrome.
  it('a pair that launched a graph: no crown, no lead styling; the graph stays on it as a run badge', () => {
    const run = { runId: 'pair-run', graph: 'Review', root: '/bb', domainId: 'birdbite', activityCheckedAt: Date.now(), startedAt: Date.now() - 60_000, status: 'running', launchedBy: { sessionId: 'pty-hana', paneId: 'hana', title: 'Hana' }, nodes: {}, edges: {}, verifies: {} } as never
    const node = homeMapModel([run], [biglead, hana], []).nodes.find(n => n.agent?.paneId === 'hana')!
    expect(node.pairedWith?.paneId).toBe('big')
    expect(node.lead).toBeUndefined()
    expect(node.runBadges?.map(b => b.runId)).toEqual(['pair-run'])
    render(<HomeActivityMap {...props} runs={[run]} agents={[biglead, hana]} />)
    const pair = card(/Hana Z/)
    expect(pair.querySelector('[aria-label="Runs a graph"]')).toBeNull()
    expect(pair.querySelector('[aria-label="Lead"]')).toBeNull()
    expect(pair.querySelector('[data-icon="lead"]')).toBeNull()
    expect(pair.querySelector('[data-prominent="true"]')).toBeNull()
    expect(pair.querySelector('.home-card-metadata')).toBeNull()
  })

  it('right-click a lead → "Remove as lead of BirdBite" → demoteLead (one click); right-click a worker → Make lead → promoteLead', () => {
    render(<HomeActivityMap {...props} agents={[biglead, hana, worker]} />)
    fireEvent.contextMenu(card(/BirdBite BigLead/))
    fireEvent.click(within(menu()!).getByRole('menuitem', { name: 'Remove as lead of BirdBite' }))
    expect(demoteLead).toHaveBeenCalledWith('big')
    fireEvent.contextMenu(card(/Ops worker/))
    fireEvent.click(within(menu()!).getByRole('menuitem', { name: 'Make lead of BirdBite' }))
    expect(promoteLead).toHaveBeenCalledWith('w')
  })

  it('right-click the Codex pair → Make lead is disabled with its reason; nothing is called', () => {
    render(<HomeActivityMap {...props} agents={[biglead, hana]} />)
    fireEvent.contextMenu(card(/Hana Z/))
    expect(within(menu()!).queryByRole('menuitem', { name: /Remove as lead/ })).toBeNull()
    const item = within(menu()!).getByRole('menuitem', { name: 'Make lead of BirdBite' })
    expect(item).toBeDisabled()
    expect(within(item).getByText('not a lead role')).toBeTruthy()
    fireEvent.click(item)
    expect(promoteLead).not.toHaveBeenCalled()
  })
})
