import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
import { homeMapModel, type HomeAgent } from './home-map-model'
import { asleepAgents } from './home/readiness'
import type { TerminalTab } from '../stores/terminalStore'

/** 211: the founder's HormesisLabs lead was a claude he started in a shell pane. It needs (a) to be a lead the moment
 *  its tab is in the Lead group, (b) a one-click way to become one when the project has none, and (c) to stay on the
 *  map when it is archived: dimmed, asleep, one click from waking. */
const labs = (over: Partial<HomeAgent> = {}): HomeAgent => ({ paneId: 'labs-1', sessionId: 'pty-labs', tabId: 'tab-labs', title: 'Finish LogRaven landing page', displayName: 'Amira N. — Agent',
  agentIdentity: { name: 'Amira N. — Agent', role: 'Agent', source: 'automatic' }, state: 'working', projectId: 'labs', projectName: 'HormesisLabs', group: null, ...over })
const scout: HomeAgent = { paneId: 'labs-2', sessionId: 'pty-scout', tabId: 'tab-scout', title: 'Revenue scout', state: 'idle', projectId: 'labs', projectName: 'HormesisLabs', group: 'Research' }
const hwLead: HomeAgent = { paneId: 'hw-1', sessionId: 'pty-hw', tabId: 'tab-hw', title: 'HW PM', state: 'working', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Lead' }
const projectHeader = (m: ReturnType<typeof homeMapModel>, key: string) => m.groups.find(g => g.kind === 'project' && g.key === key)!

describe('lead membership on the map (211)', () => {
  it('a promoted pane whose tab is in the Lead group heads its project\'s Leads', () => {
    const before = homeMapModel([], [labs(), scout], [])
    expect(before.groups.some(g => g.projectKey === 'labs' && g.leadership)).toBe(false)
    const after = homeMapModel([], [labs({ group: 'Lead' }), scout], [])
    const leads = after.groups.find(g => g.projectKey === 'labs' && g.leadership)
    expect(leads).toBeDefined()
    expect(after.nodes.find(n => n.id === 'labs-1')).toMatchObject({ leadership: true })
    expect(after.nodes.find(n => n.id === 'labs-2')?.leadership).toBeFalsy()
  })

  it('"Make lead" is offered only for a project with no lead, on its first live agent', () => {
    const m = homeMapModel([], [labs(), scout, hwLead], [])
    // The project's first agent as the map draws it (named groups first, then the ungrouped).
    expect(projectHeader(m, 'labs').makeLead).toEqual({ paneId: 'labs-2', name: 'Revenue scout' })
    expect(projectHeader(homeMapModel([], [labs()], []), 'labs').makeLead).toEqual({ paneId: 'labs-1', name: 'Amira N. — Agent' })
    expect(projectHeader(m, 'hw').makeLead).toBeUndefined()
    // A project whose lead is asleep still has a lead: nothing is offered.
    const asleepLead = homeMapModel([], [labs({ group: 'Lead', state: 'asleep', asleep: true }), scout], [])
    expect(projectHeader(asleepLead, 'labs').makeLead).toBeUndefined()
    // An asleep agent is never the one offered.
    const onlyAsleep = homeMapModel([], [labs({ state: 'asleep', asleep: true }), scout], [])
    expect(projectHeader(onlyAsleep, 'labs').makeLead).toEqual({ paneId: 'labs-2', name: 'Revenue scout' })
  })
})

describe('archived agents are asleep on the map (211)', () => {
  const leaf = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/Work/HormesisLabs', ...over })
  const tab = (id: string, group: string | undefined, tree: unknown): TerminalTab => ({ id, domainId: 'labs', title: 'HormesisLabs Lead', cwd: '/Work/HormesisLabs', tree, activePaneId: 'x', group } as unknown as TerminalTab)

  it('an archived agent leaf becomes an asleep member of its project and group; a live or shell leaf does not', () => {
    const rows = asleepAgents([
      tab('t1', 'Lead', leaf('p1', { agentIdentity: { name: 'Amira N. — Agent', role: 'Agent', source: 'automatic' }, archived: { at: 1, reason: 'startup' } })),
      tab('t2', undefined, leaf('p2')),
      tab('t3', undefined, leaf('p3', { paneKind: 'shell', archived: { at: 1, reason: 'idle' } })),
    ], () => 'HormesisLabs')
    expect(rows).toEqual([expect.objectContaining({ paneId: 'p1', tabId: 't1', group: 'Lead', projectId: 'labs', projectName: 'HormesisLabs', state: 'asleep', asleep: true, displayName: 'Amira N. — Agent' })])
    // It is drawn in its project, at the head of its Leads, and counted idle — never as work.
    const m = homeMapModel([], [...rows, scout], [])
    expect(m.nodes.find(n => n.id === 'p1')).toMatchObject({ projectKey: 'labs', leadership: true, work: 'idle' })
  })
})

describe('the map draws them (211)', () => {
  const props = { runs: [], receipts: [], query: '', onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
  const unarchivePane = vi.fn(async () => ({ ok: true, sessionId: 'pty-new' }))
  const promoteLead = vi.fn(async () => ({ tabId: 'tab-labs', paneId: 'labs-1', group: 'Lead', changed: true }))
  beforeEach(() => {
    vi.stubGlobal('PointerEvent', MouseEvent); vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const w = window as unknown as { workspace?: Record<string, unknown> }
    w.workspace = { ...(w.workspace ?? {}), tabs: { ...((w.workspace?.tabs as object) ?? {}), unarchivePane }, agents: { ...((w.workspace?.agents as object) ?? {}), promoteLead }, archive: { counts: async () => ({ total: 0 }) } }
    unarchivePane.mockClear(); promoteLead.mockClear()
  })
  afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('a project with no lead says so quietly; Make lead is on the agent card\'s right-click (224), never a header button', () => {
    // 373: "no lead" shows once the project has more than one agent to lead (a single agent is a new user's first Home).
    render(<HomeActivityMap {...props} agents={[labs(), scout, hwLead]} />)
    expect(screen.queryByRole('button', { name: /^Make .* the lead of / })).toBeNull()
    expect(document.querySelector('.home-project-no-lead')?.textContent).toBe('no lead')
    const tile = [...document.querySelectorAll('[data-home-agent]')].find(el => el.getAttribute('aria-label')?.includes('Amira N.'))!
    fireEvent.contextMenu(tile)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make lead of HormesisLabs' }))
    expect(promoteLead).toHaveBeenCalledWith('labs-1')
  })

  it('an asleep agent is drawn dimmed, says it is asleep, and a click on it resumes it (270: no Wake button)', () => {
    render(<HomeActivityMap {...props} agents={[labs({ group: 'Lead', state: 'asleep', asleep: true }), scout]} />)
    const tile = document.querySelector('[data-home-agent][data-layout-key*="labs-1"]') ?? [...document.querySelectorAll('[data-home-agent]')].find(el => el.getAttribute('aria-label')?.includes('Asleep'))
    expect(tile).toBeTruthy()
    expect(tile!.hasAttribute('data-asleep')).toBe(true)
    expect(tile!.getAttribute('aria-label')).toMatch(/Asleep/)
    expect(within(tile as HTMLElement).queryByRole('button', { name: /^Wake / })).toBeNull()
    fireEvent.click(tile!)
    expect(unarchivePane).toHaveBeenCalledWith('tab-labs', 'labs-1')
    // No "Make lead" while the lead sleeps.
    expect(screen.queryByRole('button', { name: /^Make .* the lead of / })).toBeNull()
  })
})
