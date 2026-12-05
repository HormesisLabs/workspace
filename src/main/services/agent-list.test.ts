import { describe, expect, it } from 'vitest'
import { buildAgentList, compactAgentLine, formatAge, parseAgentListQuery, COMPACT_COLUMNS, type ActiveAgentPane, type AgentListFilters, type AgentRow } from './agent-list'
import type { AgentActivitySnapshot } from './pty-manager'
import type { AgentPaneState } from '../../shared/agent-busy'

function pane(i: number, over: Partial<ActiveAgentPane> = {}): ActiveAgentPane {
  return {
    tabId: `tab-${i}`,
    paneId: `pane-${i}`,
    sessionId: `pty-${i}`,
    claudeSessionId: `11111111-2222-3333-4444-${String(i).padStart(12, '0')}`,
    codexSessionId: null,
    kind: 'claude',
    displayName: `Lena ${i}. — Reviewer`,
    agentIdentity: { name: `Lena ${i}. — Reviewer`, role: 'Reviewer', source: 'automatic' },
    group: 'Testing',
    domainId: 'proj-hw',
    cwd: '/Users/someone/Work/HormesisWorkspace/tmp/next135/some/deep/worktree',
    title: null,
    tabTitle: `Review candidate ${i}`,
    tabColorId: null,
    lastActivityMs: 1000 + i,
    ...over,
  }
}

const names: Record<string, string> = { 'proj-hw': 'HormesisWorkspace', 'proj-bb': 'BirdBite' }
const activity = (entries: Array<[string, Partial<AgentActivitySnapshot>]>) =>
  new Map(entries.map(([id, a]) => [id, { state: 'idle' as AgentPaneState, lastHumanInputAt: null, lastAgentOutputAt: null, ...a }]))

const NOW = 1_789_400_000_000

function list(panes: ActiveAgentPane[], act = activity([]), filters?: AgentListFilters, selfSession: string | null = null) {
  return buildAgentList({ panes, activity: act, selfSession, resolveProjectName: (id) => (id ? names[id] ?? null : null), filters, now: NOW })
}

describe('buildAgentList: rows (D3)', () => {
  it('carries the status-bar state, both activity stamps and the stable role', () => {
    const { agents } = list(
      [pane(1, { displayName: 'Renamed by human' })],
      activity([['pty-1', { state: 'blocked', lastHumanInputAt: 500, lastAgentOutputAt: 900 }]]),
    )
    expect(agents[0]).toMatchObject({
      sessionId: 'pty-1', state: 'blocked', lastHumanInputAt: 500, lastAgentOutputAt: 900,
      role: 'Reviewer', displayName: 'Renamed by human', project: 'HormesisWorkspace', projectId: 'proj-hw', isSelf: false,
    })
  })

  it('keeps every field the listing had before, so existing callers are unaffected', () => {
    const row = list([pane(1)]).agents[0] as AgentRow
    for (const key of ['sessionId', 'tabId', 'paneId', 'kind', 'group', 'projectId', 'claudeSessionId', 'codexSessionId', 'project', 'cwd', 'title', 'displayName', 'agentIdentity', 'lastActivityMs', 'isSelf']) {
      expect(row).toHaveProperty(key)
    }
    expect(row.title).toBe('Review candidate 1') // falls back to the tab title
  })

  it("a listed pane with no agent-kind PTY session (promoted shell) is 'gone', as the status bar reports it", () => {
    // TERMINAL_AGENT_PANES: state: states[p.sessionId] ?? 'gone'
    const row = list([pane(1, { agentIdentity: undefined })], activity([['some-other-pty', { state: 'working' }]])).agents[0] as AgentRow
    expect(row.state).toBe('gone')
    expect(row.role).toBeNull()
    expect(row.lastHumanInputAt).toBeNull()
    expect(list([pane(1)], activity([]), { states: ['gone'] }).matched).toBe(1)
    expect(list([pane(1)], activity([]), { compact: true }).agents[0]).toContain(' | gone | ')
  })

  it('flags the caller and sorts most-recently-active first', () => {
    const { agents } = list([pane(1), pane(3), pane(2)], undefined, undefined, 'pty-2')
    expect(agents.map((a) => a.sessionId)).toEqual(['pty-3', 'pty-2', 'pty-1'])
    expect((agents as AgentRow[]).find((a) => a.sessionId === 'pty-2')?.isSelf).toBe(true)
  })
})

describe('buildAgentList: status reports (579)', () => {
  const report = (state: 'working' | 'done' | 'blocked', kind?: 'permission') => ({
    state: (state === 'done' ? 'idle' : state) as AgentPaneState,
    statusSource: 'osc7501' as const,
    programStatus: { state, ...(kind ? { kind } : {}), app: 'claude-code', at: 900 },
  })

  it('shows the protocol state when the report decided the row', () => {
    expect(list([pane(1)], activity([['pty-1', report('working')]])).agents[0]).toMatchObject({
      state: 'working', statusSource: 'osc7501', programStatus: { state: 'working', app: 'claude-code', at: 900 },
    })
  })
  it('keeps done apart from idle, which the row alone cannot', () => {
    expect(list([pane(1)], activity([['pty-1', report('done')]])).agents[0]).toMatchObject({ state: 'idle', programStatus: { state: 'done' } })
  })
  it('adds neither key when no report decided the row', () => {
    const row = list([pane(1)], activity([['pty-1', { state: 'working' }]])).agents[0] as AgentRow
    expect(row).not.toHaveProperty('statusSource')
    expect(row).not.toHaveProperty('programStatus')
  })
  it('671 r1: when the listing replaced the state the report gave, the row says inferred and keeps the report', () => {
    const row = list([pane(1, { restoring: true })], activity([['pty-1', report('working')]])).agents[0] as AgentRow
    expect(row.state).not.toBe('working')
    expect(row).toMatchObject({ statusSource: 'inferred', programStatus: { state: 'working', app: 'claude-code' } })
  })
  it('says so at the end of a compact line, with the kind when blocked', () => {
    const row = (a: Partial<AgentActivitySnapshot>) => list([pane(1)], activity([['pty-1', a]])).agents[0] as AgentRow
    expect(compactAgentLine(row(report('blocked', 'permission')), NOW).endsWith('| osc7501:blocked/permission')).toBe(true)
    expect(compactAgentLine(row(report('done')), NOW).endsWith('| osc7501:done')).toBe(true)
    expect(compactAgentLine(row({ state: 'working' }), NOW)).not.toContain('osc7501')
  })
  it('671 D3: an inferred row says so, with the report beside it when the run has one', () => {
    const inferred = list([pane(1)], activity([['pty-1', { state: 'awaiting', statusSource: 'inferred', programStatus: { state: 'done', app: 'claude-code', at: 900 } }]])).agents[0] as AgentRow
    expect(inferred).toMatchObject({ state: 'awaiting', statusSource: 'inferred', programStatus: { state: 'done' } })
    expect(compactAgentLine(inferred, NOW).endsWith('| osc7501:done (inferred)')).toBe(true)
    const never = list([pane(1)], activity([['pty-1', { state: 'working', statusSource: 'inferred' }]])).agents[0] as AgentRow
    expect(never.statusSource).toBe('inferred')
    expect(compactAgentLine(never, NOW)).not.toContain('osc7501')
  })
})

describe('buildAgentList: filters (D4)', () => {
  const panes = [
    pane(1),
    pane(2, { domainId: 'proj-bb', group: 'Frontend', agentIdentity: { name: 'Lior A. — Frontend lead', role: 'Frontend lead', source: 'automatic' }, displayName: 'Lior A. — Frontend lead' }),
    pane(3, { kind: 'codex', group: null, codexSessionId: 'x', claudeSessionId: null }),
  ]
  const act = activity([['pty-1', { state: 'working' }], ['pty-2', { state: 'blocked' }], ['pty-3', { state: 'idle' }]])
  const ids = (f: AgentListFilters) => list(panes, act, f).agents.map((a) => a.sessionId)

  it('project by name (case-insensitive) or id', () => {
    expect(ids({ project: 'birdbite' })).toEqual(['pty-2'])
    expect(ids({ project: 'proj-hw' })).toEqual(['pty-3', 'pty-1'])
  })
  it('group, case-insensitive; ungrouped panes never match a group', () => {
    expect(ids({ group: 'testing' })).toEqual(['pty-1'])
  })
  it('state accepts several', () => {
    expect(ids({ states: ['working', 'blocked'] })).toEqual(['pty-2', 'pty-1'])
  })
  it('query spans name, role, project and ids', () => {
    expect(ids({ query: 'frontend LEAD' })).toEqual(['pty-2'])
    expect(ids({ query: 'pty-3' })).toEqual(['pty-3'])
  })
  it('filters combine, and total/matched describe the cut', () => {
    const r = list(panes, act, { project: 'HormesisWorkspace', states: ['idle'] })
    expect(r.agents.map((a) => a.sessionId)).toEqual(['pty-3'])
    expect(r.total).toBe(3)
    expect(r.matched).toBe(1)
  })
})

describe('compact mode (D4)', () => {
  it('one line per agent: sessionId, state, kind, project/group, name, ages; anchored by now + columns', () => {
    const r = list(
      [pane(1, { group: null }), pane(2, { displayName: '⠹ Fix race | HormesisWorkspace', agentIdentity: undefined })],
      activity([['pty-1', { state: 'idle', lastAgentOutputAt: NOW - 42_000 }], ['pty-2', { state: 'working', lastHumanInputAt: NOW - 5 * 3600_000, lastAgentOutputAt: NOW - 90_000 }]]),
      { compact: true },
      'pty-2',
    )
    expect(r).toEqual({
      total: 2, matched: 2, now: NOW, columns: COMPACT_COLUMNS,
      agents: [
        // Spinner glyph stripped, '|' in a value can't break the columns.
        'pty-2 | working | claude | HormesisWorkspace/Testing | Fix race / HormesisWorkspace | 5h | 1m | acct_default_claude(pin) | self',
        'pty-1 | idle | claude | HormesisWorkspace | Lena 1. — Reviewer | - | 42s | acct_default_claude(pin)',
      ],
    })
  })

  it('adds the role only when the name lacks it, and caps long names', () => {
    const base = list([pane(1)]).agents[0] as AgentRow
    expect(compactAgentLine({ ...base, displayName: 'Custom rename' }, NOW)).toContain('| Custom rename (Reviewer) |')
    const long = compactAgentLine({ ...base, displayName: 'x'.repeat(200), role: null }, NOW)
    expect(long).toContain(`| ${'x'.repeat(59)}… |`)
  })

  it('437: an asleep pane is listed "asleep" (row, compact line and state filter), never "unknown"', () => {
    const asleep = pane(1, { restoringAsleep: true } as Partial<ActiveAgentPane>)
    const queued = pane(2, { restoring: true } as Partial<ActiveAgentPane>)
    const rows = list([asleep, queued]).agents as AgentRow[]
    const byPane = (id: string) => rows.find(r => r.paneId === id)!
    expect([byPane(asleep.paneId), byPane(queued.paneId)].map(r => [r.state, r.availability])).toEqual([['asleep', 'suspended'], ['starting', 'pending']])
    expect((list([asleep], activity([]), { compact: true }).agents as string[])[0].split(' | ')[1]).toBe('asleep')
    expect((list([asleep, queued], activity([]), { states: ['asleep'] }).agents as AgentRow[]).map(r => r.paneId)).toEqual([asleep.paneId])
    expect(list([asleep], activity([]), { states: ['unknown'] }).agents).toEqual([])
    expect(parseAgentListQuery({ state: 'asleep,idle' })).toMatchObject({ states: ['asleep', 'idle'] })
  })

  it('formatAge', () => {
    expect([null, NOW, NOW - 59_000, NOW - 60_000, NOW - 47 * 3600_000, NOW - 3 * 86400_000].map((t) => formatAge(t, NOW)))
      .toEqual(['-', '0s', '59s', '1m', '47h', '3d'])
  })

  // Row shapes taken from the live 197-pane fleet (2026-09-14): UUID PTY ids,
  // mean displayName 34 chars, max 69, identity names that repeat long roles,
  // Claude titles with spinner glyphs and '|', 13 groups, several projects.
  const uuid = (i: number) => `${(0x8f642b37 + i * 7919).toString(16).padStart(8, '0')}-38e4-48d0-a3d3-${String(i).padStart(12, '0')}`
  const NAMES = [
    'Nora D. — Agent', 'PM BirdBite', '⠹ Implement Home layout persistence | HormesisWorkspace',
    'Ada S. — Throughput Measurement Specialist, coordinated by Atlas Lead', 'Norah B. — Agent',
    '✳ Review candidate founder.135 notification routing', 'Grace D. — Independent release reviewer',
    'Codex rollout detection worker', 'Sam — Integration and packaging lead for founder builds',
  ]
  const PROJECTS = ['HormesisWorkspace', 'BirdBite', 'Roboshop', 'HormesisLabs Marketing Site']
  const GROUPS = ['Testing', 'Frontend', 'BirdBite Frontend', '▦ nightly-audit', 'Research', null]
  const STATES: AgentPaneState[] = ['working', 'idle', 'blocked', 'awaiting', 'starting', 'gone']
  function fleet(n: number, name: (i: number) => string) {
    const panes = Array.from({ length: n }, (_, i) => {
      const displayName = name(i)
      const identity = displayName.includes(' — ') ? { name: displayName, role: displayName.split(' — ')[1], source: 'automatic' as const } : undefined
      return pane(i, {
        sessionId: uuid(i), paneId: uuid(i + 10_000), tabId: uuid(i + 20_000), displayName, agentIdentity: identity,
        domainId: `proj-${i % PROJECTS.length}`, group: GROUPS[i % GROUPS.length], kind: i % 3 ? 'claude' : 'codex',
      })
    })
    const act = new Map(panes.map((p, i) => [p.sessionId, { state: STATES[i % STATES.length], lastHumanInputAt: i % 4 ? NOW - i * 3_700_000 : null, lastAgentOutputAt: NOW - i * 61_000 }]))
    const resolveProjectName = (id: string | null) => (id ? PROJECTS[Number(id.split('-')[1])] : null)
    const size = (compact: boolean) => JSON.stringify(buildAgentList({ panes, activity: act, selfSession: null, resolveProjectName, filters: { compact }, now: NOW }), null, 2).length
    return { panes, size }
  }

  it('200 realistic panes fit well under the 66k-char result Claude Code already spilled to a file', () => {
    const { panes, size } = fleet(200, (i) => NAMES[i % NAMES.length])
    const meanName = panes.reduce((s, p) => s + p.displayName.length, 0) / panes.length
    expect(meanName).toBeGreaterThanOrEqual(33) // at least as heavy as the live fleet
    // The MCP server pretty-prints results (JSON.stringify(result, null, 2)).
    // Measured: full 174k chars, compact 28k. Live 197-pane fleet: 26.1k (object rows were 71.8k).
    expect(size(false)).toBeGreaterThan(66_000)
    expect(size(true)).toBeLessThan(35_000)
  })

  it('worst case — every name at the cap — still fits 200 panes under 45k (measured 32.8k)', () => {
    const { size } = fleet(200, (i) => `${NAMES[3]} and ${i} more words of title`)
    expect(size(true)).toBeLessThan(45_000)
  })
})

describe('parseAgentListQuery', () => {
  it('reads filters from a GET query', () => {
    expect(parseAgentListQuery({ project: ' HW ', group: 'Lead', state: 'working,Blocked', query: 'lena', compact: 'true' })).toEqual({
      project: 'HW', group: 'Lead', states: ['working', 'blocked'], query: 'lena', compact: true,
    })
    expect(parseAgentListQuery({ state: ['idle', 'awaiting'] })).toMatchObject({ states: ['idle', 'awaiting'], compact: false })
    expect(parseAgentListQuery({})).toEqual({ project: undefined, group: undefined, states: undefined, query: undefined, compact: false })
  })
  it('rejects an unknown state instead of silently returning nothing', () => {
    expect(parseAgentListQuery({ state: 'busy' })).toEqual({ error: expect.stringContaining("'busy'") })
  })
})

describe('buildAgentList: archived panes (founder.139)', () => {
  const archivedPane = (i: number) => ({ ...pane(i), archived: true as const, archivedAt: NOW - 3_600_000, archiveReason: 'idle' })
  const withArchived = (filters?: AgentListFilters) =>
    buildAgentList({ panes: [pane(1)], archived: [archivedPane(2)], activity: activity([['pty-1', { state: 'working' }]]), selfSession: null, resolveProjectName: () => null, filters, now: NOW })

  it('lists archived panes with archived: true, their reason and an idle state', () => {
    const { agents, total } = withArchived() as { agents: AgentRow[]; total: number }
    expect(total).toBe(2)
    expect(agents.find((a) => a.paneId === 'pane-2')).toMatchObject({ archived: true, archivedAt: NOW - 3_600_000, archiveReason: 'idle', state: 'idle', sessionId: 'pty-2' })
    expect(agents.find((a) => a.paneId === 'pane-1')?.archived).toBeUndefined()
  })

  it("filters with archived 'exclude' / 'only', and compact shows the state as archived", () => {
    expect((withArchived({ archived: 'exclude' }).agents as AgentRow[]).map((a) => a.paneId)).toEqual(['pane-1'])
    expect((withArchived({ archived: 'only' }).agents as AgentRow[]).map((a) => a.paneId)).toEqual(['pane-2'])
    const lines = withArchived({ compact: true }).agents as string[]
    expect(lines.find((l) => l.startsWith('pty-2'))).toContain('| archived |')
  })

  it('parses and validates the archived query parameter', () => {
    expect(parseAgentListQuery({ archived: 'only' })).toMatchObject({ archived: 'only' })
    expect(parseAgentListQuery({ archived: 'maybe' })).toEqual({ error: "archived must be 'include', 'exclude' or 'only'" })
  })
})

describe('buildAgentList: lead membership (#107 gap 3)', () => {
  it('reports lead:true for the Lead group or a user-sourced Lead identity, never for the automatic role label', () => {
    const { agents } = list([
      pane(1, { group: 'Lead' }),
      pane(2, { group: 'Backend', agentIdentity: { name: 'Mila Z. — Lead', role: 'Lead', source: 'user' } }),
      pane(3, { group: 'Backend', agentIdentity: { name: 'Leo F. — Lead', role: 'Lead', source: 'automatic' } }),
      pane(4, { group: null }),
    ]) as { agents: AgentRow[] }
    const byPane = Object.fromEntries(agents.map((a) => [a.paneId, { lead: a.lead, leadVia: a.leadVia }]))
    expect(byPane).toEqual({
      'pane-1': { lead: true, leadVia: 'lead-group' },
      'pane-2': { lead: true, leadVia: 'lead-identity' },
      'pane-3': { lead: false, leadVia: null },
      'pane-4': { lead: false, leadVia: null },
    })
  })
})

describe('account-truth fields', () => {
  const pane = (i: number, over: Record<string, unknown> = {}): ActiveAgentPane => ({
    tabId: `tab-${i}`, paneId: `pane-${i}`, sessionId: `pty-${i}`, claudeSessionId: null, codexSessionId: null,
    kind: 'claude', displayName: `Agent ${i}`, agentIdentity: undefined, group: null, domainId: null, cwd: '/w', title: null, tabTitle: `Tab ${i}`, tabColorId: null, lastActivityMs: i, accountProfileId: 'acct_default_claude', ...over,
  } as unknown as ActiveAgentPane)
  const base = { archived: [], activity: new Map(), selfSession: null, resolveProjectName: () => null, now: 1_000_000 }

  it('Claude rows carry the effective account and its source (observed beats the pin); Codex rows carry none; compact shows label(obs|pin)', () => {
    const facts = (paneId: string, pinned: string | null | undefined) => (paneId === 'pane-1' ? { accountProfileId: 'acct_max2', accountSource: 'observed' as const } : { accountProfileId: pinned ?? 'acct_default_claude', accountSource: 'pinned' as const })
    const label = (id: string) => (id === 'acct_max2' ? 'MAX2' : 'Default')
    const r = buildAgentList({ ...base, panes: [pane(1), pane(2), pane(3, { kind: 'codex', accountProfileId: null })], accountFacts: facts, accountLabel: label }) as unknown as { agents: Array<Record<string, unknown>> }
    const by = Object.fromEntries(r.agents.map((a) => [a.paneId as string, a]))
    expect(by['pane-1']).toMatchObject({ accountProfileId: 'acct_max2', accountSource: 'observed', accountLabel: 'MAX2' })
    expect(by['pane-2']).toMatchObject({ accountProfileId: 'acct_default_claude', accountSource: 'pinned', accountLabel: 'Default' })
    expect(by['pane-3']).not.toHaveProperty('accountProfileId')
    const c = buildAgentList({ ...base, panes: [pane(1), pane(3, { kind: 'codex', accountProfileId: null })], accountFacts: facts, accountLabel: label, filters: { compact: true } }) as unknown as { agents: string[]; columns: string }
    expect(c.columns).toBe(COMPACT_COLUMNS)
    expect(c.agents.find((l) => l.startsWith('pty-1'))).toMatch(/\| MAX2\(obs\)$/)
    expect(c.agents.find((l) => l.startsWith('pty-3'))).toMatch(/\| -$/)
  })

  it('without a facts source the pin is reported as pinned', () => {
    const r = buildAgentList({ ...base, panes: [pane(1, { accountProfileId: 'acct_x' })] }) as unknown as { agents: Array<Record<string, unknown>> }
    expect(r.agents[0]).toMatchObject({ accountProfileId: 'acct_x', accountSource: 'pinned', accountLabel: null })
  })
})

describe('activity timestamp contract', () => {
  it.each([NOW - 90_000, NOW + 5_000, 0, Number.NaN, undefined])('keeps the legacy epoch and exposes explicit age for %s', (stamp) => {
    const row = list([pane(1, { lastActivityMs: stamp as number })]).agents[0] as AgentRow
    const known = typeof stamp === 'number' && Number.isFinite(stamp) && stamp > 0
    expect(row).toMatchObject({ lastActivityAt: known ? stamp : null, idleForMs: known ? Math.max(0, NOW - stamp!) : null })
    expect(row.lastActivityMs).toBe(stamp)
  })
})

it('exposes unavailable execution as unknown work despite a live CLI in full and compact lists', () => {
  const capability = { state: 'runtime-unavailable' as const, checkedAt: NOW, reason: 'missing-host' }
  const input = { panes: [pane(1)], activity: activity([['pty-1', { state: 'idle' }]]), selfSession: null, resolveProjectName: () => null, now: NOW, liveness: () => ({ liveness: 'live' as const, cause: null, detail: 'CLI process exists', capability }) }
  const row = buildAgentList(input).agents[0] as AgentRow
  expect(row).toMatchObject({ liveness: 'live', state: 'unknown', availability: 'runtime-unavailable', runtimeCapability: capability })
  expect(compactAgentLine(row, NOW)).toContain('runtime:unavailable')
})
