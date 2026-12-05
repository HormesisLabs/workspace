import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ClosedAgentRecord } from './agent-gc'

/**
 * 375: the live host's resume of a closed asker. The new pane keeps the original paneId (so the Needs-you item and
 * everything keyed by the pane resolve to it again), runs `claude --resume <id>` in the recorded folder, keeps its
 * name and group, and never starts a second writer on a conversation another process holds.
 */
const w = vi.hoisted(() => ({
  panes: new Map<string, { tabId: string; leaf: Record<string, unknown> }>(),
  outside: [] as Array<{ agent: string; sessionId: string; workspaceOwned?: boolean; pid: number }>,
  created: [] as Array<Record<string, unknown>>,
  tabs: [] as Array<Record<string, unknown>>,
  groups: [] as Array<[string, string]>,
  killed: [] as string[],
  closed: [] as ClosedAgentRecord[],
  // accounts
  profiles: {} as Record<string, { id: string; label: string; folderGone?: boolean; signedOut?: boolean }>,
  holder: null as string | null,
  // transfer
  panesList: [] as Array<Record<string, unknown>>,
  queued: [] as Array<{ sessionId: string; text: string; opts: Record<string, unknown> }>,
  published: [] as Array<Record<string, any>>,
  transfer: vi.fn(),
  unanswerable: vi.fn(),
}))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('./agent-adapters', () => ({ listActiveAgentProcesses: async () => w.outside }))
vi.mock('./agent-gc-host', () => ({ listClosedAgents: async () => w.closed }))
vi.mock('./pane-archive-host', () => ({ unarchivePanes: (ids: string[]) => ids.map((paneId) => ({ paneId, ok: true, sessionId: 'woken' })) }))
vi.mock('./toast', () => ({ rebindEscalations: vi.fn(), transferEscalation: (...a: unknown[]) => w.transfer(...a), markEscalationUnanswerable: (...a: unknown[]) => w.unanswerable(...a) }))
vi.mock('./memory', () => ({ memoryRequest: async (r: Record<string, any>) => { w.published.push(r); return { status: 'available' } } }))
vi.mock('./accounts/profiles', () => ({ accountStore: () => ({
  profileForClaudeSession: () => (w.holder ? w.profiles[w.holder] ?? null : null),
  claudeSpawnTarget: (id: string) => { const p = w.profiles[id]; return !p ? { ok: false, error: `account profile missing: ${id}` } : p.folderGone ? { ok: false, error: `The folder for account "${p.label}" is missing` } : { ok: true, profile: p, projectsDir: '/x' } },
}) }))
vi.mock('./accounts/identity-host', () => ({ signInProblem: (p: { signedOut?: boolean; label: string }) => (p.signedOut ? `account "${p.label}" is signed out` : null) }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  create: (o: Record<string, unknown>) => { w.created.push(o); return 'resumed-s' },
  kill: (id: string) => { w.killed.push(id) },
  queueInput: (sessionId: string, text: string, opts: Record<string, unknown>) => { w.queued.push({ sessionId, text, opts }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() } },
} }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneById: (id: string) => w.panes.get(id) ?? null,
  findPaneBySessionId: () => null,
  addTab: (p: Record<string, unknown>) => { w.tabs.push(p); return { id: 'new-tab', activePaneId: (p.paneId as string) ?? 'minted-pane' } },
  setTabGroup: (id: string, g: string) => { w.groups.push([id, g]) },
  listActiveAgentPanes: () => w.panesList,
  openPreviewInRegion: () => ({ tabId: 'dock', paneId: 'preview', reused: false }),
  // canonical-resume: no pane holds this conversation yet.
  resumeCanonicalProvider: () => null,
} }))

const { openAskerLive } = await import('./needs-you-asker-host')

const CONV = '0f8fad5b-d9cb-469f-a165-70867728950e'
const FELIX: ClosedAgentRecord = { paneId: 'felix-pane', tabId: 'felix-tab', kind: 'claude', title: 'Felix D. — Agent', projectId: 'birdbite', group: 'Ops',
  cwd: '/w/BirdBite', conversationId: CONV, resumeCommand: `claude --resume ${CONV}`, transcriptPath: null, closedAt: 1, planId: 'p', reasons: [] }

beforeEach(() => {
  w.panes.clear(); w.outside = []; w.created = []; w.tabs = []; w.groups = []; w.killed = []; w.closed = [FELIX]
  w.profiles = { default: { id: 'default', label: 'Default Claude' }, 'acct-2': { id: 'acct-2', label: 'Second' } }; w.holder = 'default'
  w.panesList = []; w.queued = []; w.published = []; w.transfer.mockReset(); w.unanswerable.mockReset()
})

describe('375 · live host: resume a closed asker', () => {
  it('spawns `claude --resume` in its folder and registers the tab under the ORIGINAL paneId, name and group', async () => {
    const r = await openAskerLive({ paneId: 'felix-pane', sessionId: 'felix-s', name: 'Felix D.' })
    expect(r).toMatchObject({ ok: true, how: 'reopened', tabId: 'new-tab', paneId: 'felix-pane' })
    expect(w.created).toEqual([expect.objectContaining({ cwd: '/w/BirdBite', domainId: 'birdbite', kind: 'claude', autoCommand: `claude --resume ${CONV}`, demand: 'spawn', accountProfileId: 'default' })])
    expect(w.tabs).toEqual([expect.objectContaining({ sessionId: 'resumed-s', paneId: 'felix-pane', agentName: 'Felix D.', claudeSessionId: CONV, paneKind: 'claude' })])
    expect(w.groups).toEqual([['new-tab', 'Ops']])
  })

  it('another process still writes that conversation: no second writer; the answer goes elsewhere', async () => {
    w.outside = [{ agent: 'claude', sessionId: CONV, pid: 42 }]
    const r = await openAskerLive({ paneId: 'felix-pane', name: 'Felix D.' })
    expect(w.created).toEqual([])
    expect(r.how).not.toBe('reopened')
    expect(r.note).toContain('its conversation is open in another process')
  })

  it('a codex asker resumes with `codex resume`', async () => {
    w.closed = [{ ...FELIX, kind: 'codex', resumeCommand: `codex resume ${CONV}` }]
    await openAskerLive({ paneId: 'felix-pane' })
    expect(w.created[0]).toMatchObject({ kind: 'codex', autoCommand: `codex resume ${CONV}` })
    expect(w.created[0]).not.toHaveProperty('accountProfileId') // codex panes hold no Claude account
    expect(w.tabs[0]).toMatchObject({ codexSessionId: CONV })
  })
})

describe('375 r2 · the resumed conversation runs on ITS Claude account, never the default by omission', () => {
  it('a record closed on a second account resumes on that account (the tab takes it from the PTY)', async () => {
    w.closed = [{ ...FELIX, accountProfileId: 'acct-2' }]; w.holder = 'acct-2'
    const r = await openAskerLive({ paneId: 'felix-pane', name: 'Felix D.' })
    expect(r.how).toBe('reopened')
    expect(w.created[0]).toMatchObject({ accountProfileId: 'acct-2' })
  })

  it('a legacy record (no account written) resolves the account by which profile holds the transcript', async () => {
    w.holder = 'acct-2' // FELIX carries no accountProfileId
    await openAskerLive({ paneId: 'felix-pane' })
    expect(w.created[0]).toMatchObject({ accountProfileId: 'acct-2' })
  })

  it.each([
    ['removed', () => { w.closed = [{ ...FELIX, accountProfileId: 'acct-gone' }] }, 'its Claude account is no longer available'],
    ['folder missing', () => { w.closed = [{ ...FELIX, accountProfileId: 'acct-2' }]; w.profiles['acct-2'].folderGone = true }, 'its Claude account is no longer available'],
    ['signed out', () => { w.closed = [{ ...FELIX, accountProfileId: 'acct-2' }]; w.profiles['acct-2'].signedOut = true }, 'its Claude account cannot be used'],
    ['transcript held by no profile', () => { w.holder = null }, 'no Claude account on this machine holds its conversation any more'],
  ])('account %s: nothing is spawned; the truthful fallback says why', async (_name, arrange, why) => {
    arrange()
    const r = await openAskerLive({ paneId: 'felix-pane', name: 'Felix D.' })
    expect(w.created).toEqual([])
    expect(r.how).not.toBe('reopened')
    expect(r.note).toContain(why)
  })
})

describe('375 r2 · live transfer to the project lead', () => {
  const LEAD = { paneId: 'lead-pane', sessionId: 'lead-s', tabId: 'lead-tab', domainId: 'birdbite', title: 'Big Lead — Lead', group: 'Lead', lastActivityMs: 5 }
  beforeEach(() => { w.closed = [{ ...FELIX, conversationId: null }]; w.panesList = [LEAD] })

  it('moves the selected ask, stores its text in the lead\'s inbox, and tells the lead by a hook-only line (never typed into the composer)', async () => {
    w.transfer.mockReturnValue({ ok: true, already: false, ref: 'prod-daily-report-2026-10-08-0700', question: 'Vanja (922) exported 22 months unsorted: write to them?' })
    const r = await openAskerLive({ paneId: 'felix-pane', name: 'Felix D.', projectId: 'birdbite', attentionKey: 'key-vanja' })
    expect(r).toMatchObject({ ok: true, how: 'lead', transferred: true, tabId: 'lead-tab', paneId: 'lead-pane', actor: 'Big Lead' })
    expect(w.transfer).toHaveBeenCalledWith('key-vanja', expect.objectContaining({ paneId: 'lead-pane', sessionId: 'lead-s', name: 'Big Lead' }))
    expect(w.published).toEqual([expect.objectContaining({ action: 'publishUpdate', params: expect.objectContaining({ recipientId: 'pane:lead-pane', requestKey: 'needs-you-transfer:prod-daily-report-2026-10-08-0700' }) })])
    expect(JSON.parse(w.published[0].params.content)).toMatchObject({ kind: 'transferred-ask', from: 'Felix D.', question: 'Vanja (922) exported 22 months unsorted: write to them?' })
    expect(w.queued).toEqual([{ sessionId: 'lead-s', text: expect.stringContaining('Vanja (922) exported 22 months unsorted'), opts: { source: 'needs-you', hookOnly: true } }])
    // r5: the lead is told how the ask closes (nothing typed in its pane does).
    expect(w.queued[0].text).toContain('close it with workspace.questions.answer({ id: "prod-daily-report-2026-10-08-0700"')
  })

  it('Open pressed again on an ask the lead already holds: the lead is not told twice', async () => {
    w.transfer.mockReturnValue({ ok: true, already: true, ref: 'prod-daily-report-2026-10-08-0700', question: 'q' })
    const r = await openAskerLive({ paneId: 'felix-pane', name: 'Felix D.', projectId: 'birdbite', attentionKey: 'key-vanja' })
    expect(r).toMatchObject({ how: 'lead', transferred: true })
    expect(w.published).toEqual([]); expect(w.queued).toEqual([])
  })

  it('not an open escalation: nothing is published or queued, and the result says it was not handed over', async () => {
    w.transfer.mockReturnValue({ ok: false })
    const r = await openAskerLive({ paneId: 'felix-pane', name: 'Felix D.', projectId: 'birdbite', attentionKey: 'key-x' })
    expect(r).toMatchObject({ how: 'lead', transferred: false })
    expect(w.published).toEqual([]); expect(w.queued).toEqual([])
  })

  it('no lead in the project: the card is marked unanswerable', async () => {
    w.panesList = []
    const r = await openAskerLive({ paneId: 'felix-pane', name: 'Felix D.', projectId: 'birdbite', attentionKey: 'key-vanja' })
    expect(r.ok).toBe(false)
    expect(w.unanswerable).toHaveBeenCalledWith('key-vanja')
  })
})
