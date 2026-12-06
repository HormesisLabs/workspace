import { describe, it, expect } from 'vitest'
import {
  buildResourceLedger, parseSinceParam, projectForCwd, resolveLedgerWindow, OTHER_PROJECT,
  type LedgerInput, type LedgerPaneInput, type LedgerUsageInput,
} from './ledger'
import type { TokenCounts } from './token-usage'

const NOW = Date.parse('2026-09-15T12:00:00.000Z')
const DAY = Date.parse('2026-09-15T00:00:00.000Z')
const tok = (freshIn: number, cacheRead: number, out: number, turns = 1): TokenCounts => ({ freshIn, cacheWrite: 0, cacheRead, out, turns })

const projects = [
  { id: 'hw', name: 'HormesisWorkspace', path: '/w/HormesisWorkspace' },
  { id: 'bb', name: 'BirdBite', path: '/w/BirdBite' },
  { id: 'bbv', name: 'BirdBite vnext', path: '/w/BirdBite/vnext' },
  { id: 'nopath', name: 'No path', path: null },
]

const pane = (over: Partial<LedgerPaneInput> & { sessionId: string }): LedgerPaneInput => ({
  paneId: `p-${over.sessionId}`, kind: 'claude', projectId: 'hw', group: 'Backend', displayName: over.sessionId, role: null,
  state: 'idle', conversationId: `conv-${over.sessionId}`, accountProfileId: 'acct_default_claude', ...over,
})

const usage = (over: Partial<LedgerUsageInput> & { conversationId: string }): LedgerUsageInput => ({
  provider: 'claude', cwd: null, accountProfileId: null, tokens: tok(0, 0, 0, 0), workingMs: 0, ...over,
})

function build(over: Partial<LedgerInput>): ReturnType<typeof buildResourceLedger> {
  return buildResourceLedger({
    window: { kind: 'today', start: DAY, end: NOW + 1 }, now: NOW, projects, panes: [], terminals: [], usage: [], ...over,
  })
}

describe('resolveLedgerWindow', () => {
  it('today starts at the host midnight, 7d seven days back, since at the given instant', () => {
    expect(resolveLedgerWindow({ kind: 'today' }, NOW, DAY)).toEqual({ kind: 'today', start: DAY, end: NOW + 1 })
    expect(resolveLedgerWindow({ kind: '7d' }, NOW, DAY)).toEqual({ kind: '7d', start: NOW - 7 * 86_400_000, end: NOW + 1 })
    expect(resolveLedgerWindow({ kind: 'since', sinceAt: NOW - 5000 }, NOW, DAY)).toEqual({ kind: 'since', start: NOW - 5000, end: NOW + 1 })
  })

  it('refuses since without an instant, in the future, and unknown kinds', () => {
    expect(resolveLedgerWindow({ kind: 'since' }, NOW, DAY)).toHaveProperty('error')
    expect(resolveLedgerWindow({ kind: 'since', sinceAt: NOW + 1 }, NOW, DAY)).toHaveProperty('error')
    expect(resolveLedgerWindow({ kind: 'week' as never }, NOW, DAY)).toHaveProperty('error')
  })
})

describe('parseSinceParam', () => {
  it('accepts ISO, epoch ms and epoch seconds', () => {
    expect(parseSinceParam('2026-09-15T10:00:00Z')).toBe(Date.parse('2026-09-15T10:00:00Z'))
    expect(parseSinceParam('1757930400000')).toBe(1757930400000)
    expect(parseSinceParam('1757930400')).toBe(1757930400000)
    expect(parseSinceParam('yesterday')).toBeNull()
    expect(parseSinceParam(undefined)).toBeNull()
  })
})

describe('projectForCwd', () => {
  it('picks the longest project path that contains the cwd', () => {
    expect(projectForCwd('/w/BirdBite/vnext/src', projects)).toBe('bbv')
    expect(projectForCwd('/w/BirdBite/src', projects)).toBe('bb')
    expect(projectForCwd('/w/BirdBite', projects)).toBe('bb')
    expect(projectForCwd('/w/BirdBiter', projects)).toBeNull()
    expect(projectForCwd(null, projects)).toBeNull()
  })

  it('counts a Windows subfolder, worktree and case variant to its project', () => {
    const win = [{ id: 'a', name: 'A', path: 'D:\\Work\\A' }, { id: 'sub', name: 'Sub', path: 'D:\\Work\\A\\sub' }]
    expect(projectForCwd('D:\\Work\\A\\src', win)).toBe('a')
    expect(projectForCwd('d:\\work\\a\\.claude\\worktrees\\x', win)).toBe('a')
    expect(projectForCwd('D:/Work/A/sub/x', win)).toBe('sub')
    expect(projectForCwd('D:\\Work\\AB', win)).toBeNull()
  })
})

describe('buildResourceLedger', () => {
  it('rolls agents into groups into projects: panes by state, terminals, tokens per provider, working hours', () => {
    const panes = [
      pane({ sessionId: 's1', state: 'working', group: 'Backend' }),
      pane({ sessionId: 's2', state: 'idle', group: 'Backend' }),
      pane({ sessionId: 's3', state: 'blocked', group: 'Lead', kind: 'codex', accountProfileId: null }),
      pane({ sessionId: 's4', state: 'idle', group: null, projectId: 'bb' }),
    ]
    const terminals = [
      { sessionId: 's1', projectId: 'hw', kind: 'claude' }, { sessionId: 's2', projectId: 'hw', kind: 'claude' },
      { sessionId: 's3', projectId: 'hw', kind: 'codex' }, { sessionId: 's4', projectId: 'bb', kind: 'claude' },
      { sessionId: 'sh1', projectId: 'hw', kind: 'shell' }, { sessionId: 'sh2', projectId: null, kind: 'shell' },
    ]
    const ledger = build({
      panes, terminals, ptys: { live: 6, ptmxMax: 511 },
      usage: [
        usage({ conversationId: 'conv-s1', tokens: tok(1000, 50_000, 300), workingMs: 3600_000, accountProfileId: 'acct_default_claude' }),
        usage({ conversationId: 'conv-s2', tokens: tok(100, 5000, 20), workingMs: 1800_000, accountProfileId: 'acct_default_claude' }),
        usage({ conversationId: 'conv-s3', provider: 'codex', tokens: tok(400, 9000, 40), workingMs: 900_000 }),
        usage({ conversationId: 'conv-s4', tokens: tok(10, 10, 10), workingMs: 60_000, accountProfileId: 'acct_two' }),
      ],
    })
    expect(ledger.totals).toEqual({
      panes: 4, byState: { working: 1, idle: 2, blocked: 1 }, terminals: 6, ptys: { live: 6, ptmxMax: 511 },
      tokens: { claude: tok(1110, 55_010, 330, 3), codex: tok(400, 9000, 40) }, workingMs: 6_360_000, workingHours: 1.77,
    })
    expect(ledger.projects.map((p) => p.name)).toEqual(['HormesisWorkspace', 'BirdBite', OTHER_PROJECT])
    const hw = ledger.projects[0]
    expect(hw.panes).toBe(3)
    expect(hw.byState).toEqual({ working: 1, idle: 1, blocked: 1 })
    expect(hw.terminals).toBe(4) // three agent PTYs and the shell
    expect(hw.tokens).toEqual({ claude: tok(1100, 55_000, 320, 2), codex: tok(400, 9000, 40) })
    expect(hw.byAccount).toEqual({ acct_default_claude: tok(1100, 55_000, 320, 2) })
    expect(hw.workingHours).toBe(1.75)
    expect(hw.groups.map((g) => g.group)).toEqual(['Backend', 'Lead'])
    const backend = hw.groups[0]
    expect(backend.panes).toBe(2)
    expect(backend.terminals).toBe(2)
    expect(backend.agents.map((a) => a.sessionId)).toEqual(['s1', 's2'])
    expect(backend.agents[0]).toMatchObject({ state: 'working', terminals: 1, tokens: tok(1000, 50_000, 300), workingMs: 3600_000, workingHours: 1 })
    const other = ledger.projects[2]
    expect(other).toMatchObject({ projectId: null, panes: 0, terminals: 1 })
    expect(ledger.projects[1].byAccount).toEqual({ acct_two: tok(10, 10, 10) })
  })

  it('attributes a conversation no pane owns to the project by cwd, under unowned', () => {
    const ledger = build({
      panes: [pane({ sessionId: 's1', state: 'idle' })],
      terminals: [{ sessionId: 's1', projectId: 'hw', kind: 'claude' }],
      usage: [
        usage({ conversationId: 'gone-1', cwd: '/w/BirdBite/vnext/app', tokens: tok(5, 5, 5), workingMs: 1000 }),
        usage({ conversationId: 'gone-2', cwd: '/elsewhere', provider: 'codex', tokens: tok(7, 7, 7), workingMs: 0 }),
      ],
    })
    const byName = Object.fromEntries(ledger.projects.map((p) => [p.name, p]))
    expect(byName['BirdBite vnext']).toMatchObject({ panes: 0, unowned: { conversations: 1, workingMs: 1000 } })
    expect(byName['BirdBite vnext'].unowned.tokens.claude).toEqual(tok(5, 5, 5))
    expect(byName['BirdBite vnext'].tokens.claude).toEqual(tok(5, 5, 5))
    expect(byName['BirdBite vnext'].groups).toEqual([])
    expect(byName[OTHER_PROJECT].unowned.tokens.codex).toEqual(tok(7, 7, 7))
    expect(byName['HormesisWorkspace'].unowned.conversations).toBe(0)
  })

  it('lists archived panes for attribution without counting them, and lets the live copy own a shared conversation', () => {
    const ledger = build({
      panes: [
        pane({ sessionId: 'old', state: 'archived', conversationId: 'conv-shared', accountProfileId: 'acct_default_claude' }),
        pane({ sessionId: 'live', state: 'working', conversationId: 'conv-shared', accountProfileId: 'acct_two' }),
        pane({ sessionId: 'arch2', state: 'archived', conversationId: 'conv-arch2' }),
      ],
      terminals: [{ sessionId: 'live', projectId: 'hw', kind: 'claude' }],
      usage: [
        usage({ conversationId: 'conv-shared', tokens: tok(1, 2, 3), accountProfileId: 'acct_two', workingMs: 10 }),
        usage({ conversationId: 'conv-arch2', tokens: tok(4, 5, 6) }),
      ],
    })
    const hw = ledger.projects[0]
    expect(hw.panes).toBe(1)
    expect(hw.byState).toEqual({ working: 1 })
    const agents = hw.groups[0].agents
    expect(agents.find((a) => a.sessionId === 'live')?.tokens).toEqual(tok(1, 2, 3))
    expect(agents.find((a) => a.sessionId === 'old')?.tokens).toEqual(tok(0, 0, 0, 0))
    expect(agents.find((a) => a.sessionId === 'arch2')).toMatchObject({ state: 'archived', tokens: tok(4, 5, 6) })
    expect(hw.unowned.conversations).toBe(0)
    expect(hw.byAccount).toEqual({ acct_two: tok(1, 2, 3), acct_default_claude: tok(4, 5, 6) })
  })

  it('does not double count a Codex conversation id that equals a Claude one', () => {
    const ledger = build({
      panes: [pane({ sessionId: 'c', kind: 'claude', conversationId: 'same' }), pane({ sessionId: 'x', kind: 'codex', conversationId: 'same', accountProfileId: null })],
      usage: [usage({ conversationId: 'same', tokens: tok(1, 1, 1) }), usage({ conversationId: 'same', provider: 'codex', tokens: tok(2, 2, 2) })],
    })
    const agents = ledger.projects[0].groups[0].agents
    expect(agents.find((a) => a.sessionId === 'c')?.tokens).toEqual(tok(1, 1, 1))
    expect(agents.find((a) => a.sessionId === 'x')?.tokens).toEqual(tok(2, 2, 2))
  })

  it('omits projects with nothing in the window and empty groups', () => {
    const ledger = build({ panes: [], usage: [] })
    expect(ledger.projects).toEqual([])
    expect(ledger.totals.panes).toBe(0)
    expect(ledger.notes.length).toBeGreaterThan(0)
    expect(ledger.source).toBe('transcripts-undocumented')
  })
})
