import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * 341 through the real pushToast: only declared asks reach Needs you (intendedResponder human, not quiet, a
 * "Not a question" button); every other kind goes where its class belongs. Fakes: electron, the tab store (a project
 * with one lead), the PTY manager (queueInput records the lead's hook-only line), settings (learned rules in memory).
 */
const sent = vi.hoisted(() => [] as Array<Record<string, any>>)
const relays = vi.hoisted(() => [] as Array<{ sessionId: string; text: string; meta: Record<string, unknown> }>)
const learned = vi.hoisted(() => [] as Array<{ agent: string; kind: string; at: number }>)
const panes = vi.hoisted(() => ({ list: [] as Array<Record<string, unknown>> }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn() }) }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isFocused: () => true, isMinimized: () => false, isDestroyed: () => false, webContents: { send: (_c: string, p: Record<string, any>) => sent.push(p) } }] },
  Notification: class { static isSupported() { return false } on() {} show() {} },
  app: { focus: vi.fn(), getName: () => 'Hormesis Workspace', getPath: () => '/tmp' },
}))
vi.mock('./agent-graph/runner', () => ({ getRunStatus: () => [] }))
vi.mock('./settings', () => ({
  getNotificationPrefsSync: () => ({ nativeEnabled: false, muteAll: false, minSeverity: 'info', agentModes: {}, agentRelationships: {} }),
  getAttentionPolicySync: () => ({ rules: [], mode: 'normal', offHours: { enabled: false, start: '22:00', end: '08:00' }, digestTimes: [] }),
  setAttentionPolicy: vi.fn(async () => undefined),
  getNeedsYouLearnedSync: () => learned,
  addNeedsYouLearned: vi.fn(async (r: { agent: string; kind: string }) => { learned.push({ ...r, at: Date.now() }) }),
}))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (s: string) => panes.list.find(p => p.sessionId === s) ? { tabId: `${(panes.list.find(p => p.sessionId === s) as any).paneId}-tab`, leaf: { id: (panes.list.find(p => p.sessionId === s) as any).paneId, paneKind: 'claude', userTitle: (panes.list.find(p => p.sessionId === s) as any).title } } : null,
  findPaneById: () => null,
  getTabDisplayName: (tabId: string) => (panes.list.find(p => `${p.paneId}-tab` === tabId) as any)?.title,
  getTabDomainId: () => 'roboshop',
  listActiveAgentPanes: () => panes.list,
} }))
vi.mock('./pty-manager', () => ({ ptyManager: {
  queueInput: (sessionId: string, text: string, meta: Record<string, unknown>) => { relays.push({ sessionId, text, meta }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve() } },
  humanKeyAt: () => undefined,
  listSessions: () => [],
} }))
vi.mock('./database', () => ({ domains: {}, getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ get: () => ({ name: 'Roboshop' }) }) }) }) }) }))
vi.mock('drizzle-orm', () => ({ eq: () => ({}) }))
vi.mock('./attention-policy-host', () => ({ attentionPolicyHost: () => ({ apply: (p: unknown) => ({ payload: p, item: { class: 'question' }, decision: { channel: 'now', rule: 'test' } }) }) }))

const { pushToast } = await import('./toast')
const { reroutedNotices } = await import('./needs-you-reroute')
const { dispatchToastAction } = await import('./toast-actions')
const { permaNeedsYou } = await import('../../shared/needs-you-class')

const LEAD = { paneId: 'lead-pane', sessionId: 'lead-s', domainId: 'roboshop', title: 'PM Roboshop', group: 'Lead', tabTitle: 'PM Roboshop', lastActivityMs: 1 }
const WORKER = { paneId: 'mila-pane', sessionId: 'mila-s', domainId: 'roboshop', title: 'Mila G.', group: null, tabTitle: 'Mila G.', lastActivityMs: 1 }
const last = () => sent.filter(p => p.title).at(-1)
const isAsk = (p: Record<string, any> | undefined) => !!p && p.intendedResponder?.kind === 'human' && !p.quiet

beforeEach(() => { sent.length = 0; relays.length = 0; learned.length = 0; panes.list = [LEAD, WORKER] })

describe('341: declared asks reach Needs you', () => {
  it('a real AskUserQuestion: an ask, titled by the question, with Not a question', () => {
    pushToast({ severity: 'warn', title: 'Claude needs you', detail: 'Which of the three branches should I merge first?', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'claude-hook:notification', sessionId: 'mila-s', incidentId: 'approval:1:in-pane', humanRequest: { basis: 'native-permission', reason: 'The agent asked you a question' } } })
    const p = last()
    expect(isAsk(p)).toBe(true)
    expect(p!.title).toMatch(/needs your answer: Which of the three branches should I merge first\?/)
    expect(`${p!.title} ${p!.detail ?? ''}`).not.toMatch(/why:/)
    expect(p!.actions.map((a: { label: string }) => a.label)).toContain('Not a question')
  })

  it('4: a routing reason in the detail never becomes the title', () => {
    pushToast({ severity: 'warn', title: 'Claude needs you', detail: 'why: a question from one of your leads (default)', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'claude-hook:notification', sessionId: 'mila-s', incidentId: 'approval:2:in-pane', humanRequest: { basis: 'native-permission', reason: 'The agent asked you a question' } } })
    expect(`${last()!.title} ${last()!.detail ?? ''}`).not.toMatch(/why:/)
  })

  it('a judge card and a declared escalate are asks', () => {
    pushToast({ severity: 'warn', title: 'needs a decision: Pick a layout', ttlMs: 0, judge: { cardId: 'c1', version: 1, choices: ['A', 'B'] },
      agentNotice: { kind: 'question', sourceEvent: 'judge-card', incidentId: 'judge:c1', sessionId: 'mila-s', humanRequest: { basis: 'explicit-escalation', reason: 'Pick a layout' } } })
    expect(isAsk(last())).toBe(true)
    pushToast({ severity: 'warn', title: 'Needs you · Roboshop', detail: 'Record the onboarding demo', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', incidentId: 'escalation:9', sessionId: 'lead-s', needsYou: { ask: 'escalation', need: 'real-world' }, humanRequest: { basis: 'explicit-escalation', reason: 'Record the onboarding demo' } } })
    expect(isAsk(last())).toBe(true)
  })
})

describe('341: everything else never asks', () => {
  it("the screenshot's sale-watch receipt ('typed, but the agent read none of it') goes to Health, not Needs you", () => {
    const incidentId = 'perma:/r::sale-watch:turn'
    pushToast({ severity: 'warn', title: 'Needs you · Roboshop · vânzări noi', detail: 'typed, but the agent read none of it', ttlMs: 0, source: { domainId: 'roboshop' },
      agentNotice: { kind: 'question', sourceEvent: 'perma-agent', incidentId, needsYou: permaNeedsYou(incidentId), humanRequest: { basis: 'explicit-escalation', reason: 'did not take its turn' } } })
    expect(sent.filter(p => p.title)).toHaveLength(0)
    expect(reroutedNotices().find(r => r.key === incidentId)).toMatchObject({ cls: 'health', detail: 'typed, but the agent read none of it' })
  })

  it("339's daily-report lateness goes to the project's lead as a hook-only line, never typed, never to the founder", () => {
    const incidentId = 'perma:/r::daily-report:liveness'
    pushToast({ severity: 'warn', title: 'Needs you · Roboshop · raport zilnic', detail: '.hormesis/daily-report/last.json is missing', ttlMs: 0, source: { domainId: 'roboshop' },
      agentNotice: { kind: 'question', sourceEvent: 'perma-agent', incidentId, needsYou: permaNeedsYou(incidentId), humanRequest: { basis: 'explicit-escalation', reason: 'late' } } })
    expect(sent.filter(p => p.title)).toHaveLength(0)
    expect(relays).toHaveLength(1)
    expect(relays[0]).toMatchObject({ sessionId: 'lead-s', meta: { hookOnly: true, source: 'needs-you' } })
    expect(relays[0].text).toMatch(/^\[liveness\].*last\.json is missing/)
  })

  it('liveness with no lead to tell lands in Health', () => {
    panes.list = [WORKER]
    pushToast({ severity: 'error', title: 'Mila G. stopped', detail: 'Mila G. stopped: exited', ttlMs: 0,
      agentNotice: { kind: 'failure', sourceEvent: 'agent-stopped', incidentId: 'stopped:mila-s', sessionId: 'mila-s', humanRequest: { basis: 'explicit-escalation', reason: 'stopped' } } })
    expect(sent.filter(p => p.title)).toHaveLength(0)
    expect(reroutedNotices().find(r => r.key === 'stopped:mila-s')).toMatchObject({ cls: 'liveness' })
  })

  it('unspecified-agent-event never alerts: it is a quiet routine row with no human responder', () => {
    pushToast({ severity: 'warn', title: 'Needs you', detail: 'something happened', ttlMs: 0, agentNotice: { kind: 'question', sessionId: 'mila-s' } })
    const p = last()
    expect(p).toBeDefined()
    expect(isAsk(p)).toBe(false)
    expect(p!.quiet).toBe(true)
    expect(p!.agentNotice.kind).toBe('routine')
  })

  it('undeclared escalations stay quiet, including question-shaped prose', () => {
    pushToast({ severity: 'warn', title: 'Needs you · Roboshop', detail: 'Lane 331 design ready', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', incidentId: 'escalation:a', sessionId: 'lead-s', humanRequest: { basis: 'explicit-escalation', reason: 'Lane 331 design ready' } } })
    expect(isAsk(last())).toBe(false)
    pushToast({ severity: 'warn', title: 'Needs you · Roboshop', detail: 'Merge the hotfix before the push, or after?', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'tasks-escalate', incidentId: 'escalation:b', sessionId: 'lead-s', humanRequest: { basis: 'explicit-escalation', reason: 'Merge the hotfix before the push, or after?' } } })
    expect(isAsk(last())).toBe(false)
  })

  it('a Codex turn end that reads like a question is card state, not an ask', () => {
    pushToast({ severity: 'warn', title: 'Codex asked you something', detail: 'Want me to continue?', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'codex-hook:stop', sessionId: 'mila-s', turnWait: { kind: 'question', rule: 'r', summary: 's', ask: 'Want me to continue?', tail: 't' } as never, humanRequest: { basis: 'founder-route', reason: 'x' } } })
    expect(isAsk(last())).toBe(false)
  })
})

describe('341 (5): Not a question', () => {
  // 489: learning applies to an INFERRED ask (a turn that ended on a question); explicit asks are below.
  it('one click: learns (agent, kind), closes the item, and the next one from that agent is not an ask', async () => {
    const ask = () => pushToast({ severity: 'warn', title: 'Claude needs you', detail: 'Is the report OK?', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'claude-hook:stop', sessionId: 'mila-s', incidentId: `turn:${Math.random()}`, turnWait: { kind: 'question', summary: 'Is the report OK?', rule: 'asks-reader' } as never,
        // as pushAttributedAgentToast hands a pane with no owner to the founder (founderRouted)
        humanRequest: { basis: 'founder-route', reason: 'no owner' } } })
    ask()
    const card = last()!
    const button = card.actions.find((a: { label: string }) => a.label === 'Not a question')
    sent.length = 0
    expect(dispatchToastAction(button.action, card.id)).toBe(true)
    await new Promise(r => setTimeout(r, 10))
    expect(learned).toEqual([expect.objectContaining({ agent: 'pane:mila-pane', kind: 'question:claude-hook:stop' })])
    expect(sent.some(p => p.resolvedAttentionKey === card.attentionKey)).toBe(true)
    ask()
    expect(isAsk(last())).toBe(false)
    // Another agent's question, or this agent's permission, still asks.
    pushToast({ severity: 'warn', title: 'Claude needs approval', detail: 'npm publish', ttlMs: 0,
      agentNotice: { kind: 'permission', sourceEvent: 'claude-hook:notification', sessionId: 'mila-s', incidentId: 'perm:1', humanRequest: { basis: 'native-permission', reason: 'p' } } })
    expect(isAsk(last())).toBe(true)
  })

  it('489: on a question the pane is stopped on, the click closes that item and learns nothing; the next one still asks', async () => {
    const ask = () => pushToast({ severity: 'warn', title: 'Claude needs you', detail: 'Is the report OK?', ttlMs: 0,
      agentNotice: { kind: 'question', sourceEvent: 'claude-hook:notification', sessionId: 'mila-s', incidentId: `approval:${Math.random()}:in-pane`, humanRequest: { basis: 'native-permission', reason: 'q' } } })
    ask()
    const card = last()!
    const button = card.actions.find((a: { label: string }) => a.label === 'Not a question')
    sent.length = 0
    expect(dispatchToastAction(button.action, card.id)).toBe(true)
    await new Promise(r => setTimeout(r, 10))
    expect(learned).toEqual([])
    expect(sent.some(p => p.resolvedAttentionKey === card.attentionKey)).toBe(true)
    ask()
    expect(isAsk(last())).toBe(true)
  })
})
