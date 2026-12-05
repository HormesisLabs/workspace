import { describe, it, expect, vi, beforeEach } from 'vitest'

/** The live decision (tab-store roles, lead lookup, "founder in conversation") and the relay to the lead, over mocks. */

const f = { panes: [] as any[], sessions: [] as any[], mutes: [] as any[], queued: [] as Array<{ sessionId: string; text: string; source?: string }>, relation: {} as Record<string, 'user'> }
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => f.panes, findPaneBySessionId: (id: string) => { const p = f.panes.find((x) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId } } : undefined }, findPaneById: (id: string) => { const p = f.panes.find((x) => x.paneId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined } } }))
vi.mock('./pty-manager', () => ({ ptyManager: { listSessions: () => f.sessions, queueInput: (sessionId: string, text: string, meta?: { source?: string }) => { f.queued.push({ sessionId, text, source: meta?.source }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true, method: 'typed' }) } } } }))
vi.mock('./settings', () => ({ getAttentionMutesSync: () => f.mutes, setAttentionMutes: async (m: any[]) => { f.mutes = m }, getNotificationPrefsSync: () => ({ agentRelationships: f.relation }) }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))

import { applyAttention, decideAttention } from './attention-host'
import { leadOfPane, paneOwnership } from './lead-ownership'
import { intendedResponder, notificationContext, quietAgentNotice } from '../../shared/agent-notification-policy'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null; domainId: string; lastActivityMs: number; sessionId: string; agentIdentity: any; spawnedByPaneId: string; fleetId: string; fleetRole: 'chief' | 'worker' }> = {}) => ({ tabId: `t-${paneId}`, paneId, sessionId: over.sessionId ?? `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId, tabTitle: paneId, group: over.group ?? null, domainId: over.domainId ?? 'birdbite', lastActivityMs: over.lastActivityMs ?? 1, agentIdentity: over.agentIdentity, cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null, spawnedByPaneId: over.spawnedByPaneId, fleetId: over.fleetId, fleetRole: over.fleetRole })
const NOW = 1_800_000_000_000

describe('decideAttention + applyAttention', () => {
  beforeEach(() => { f.panes = []; f.sessions = []; f.mutes = []; f.queued = []; f.relation = {} })

  it("a BirdBite worker's question goes to BIG LEAD's pane (relayed, source 'attention'); the founder gets a quiet board item with why + buttons", async () => {
    f.panes = [pane('p-elena', { title: 'Elena H.' }), pane('p-big', { title: 'BIG LEAD', group: 'Lead', lastActivityMs: 5 }), pane('p-old-lead', { title: 'Old lead', group: 'lead', lastActivityMs: 2 }), pane('p-hw-lead', { title: 'HW PM', group: 'Lead', domainId: 'hw' })]
    const d = decideAttention({ kind: 'question', paneId: 'p-elena' }, 'p-elena', { title: 'Elena H. — Agent · Needs your answer', detail: 'Should we raise the stop to $16.50?' }, NOW)!
    expect(d.route).toMatchObject({ to: 'lead', rule: 'worker-question-to-lead', lead: { name: 'BIG LEAD', sessionId: 's-p-big' } })
    expect(d.ask.leads.map((l) => l.name)).toEqual(['BIG LEAD', 'Old lead']) // same project only, most recent first
    const out = await applyAttention(d, { severity: 'warn', title: 'x', detail: 'Should we raise the stop to $16.50?', ttlMs: 0 })
    expect(out).toMatchObject({ quiet: true, nativeFallback: false, ttlMs: 20_000, attention: { to: 'lead', rule: 'worker-question-to-lead', lead: 'BIG LEAD' } })
    // 341 (4): the why rides on attention.why; the detail stays the question the founder reads.
    expect(out.detail).toBe('Should we raise the stop to $16.50?')
    expect(out.attention!.why).toMatch(/Elena H\. is not a lead: its question goes to BIG LEAD/)
    expect(out.actions!.map((a) => a.action)).toEqual(['attention:mute:question:birdbite'])
    expect(f.queued).toEqual([{ sessionId: 's-p-big', text: expect.stringMatching(/^\[attention\] Elena H\. asks: Should we raise the stop to \$16\.50\? — answer in its pane \(p-elena\)/), source: 'attention' }])
  })

  it("a lead's question reaches the founder with why and a 'send to lead' button when another lead exists; not when the founder just typed there", async () => {
    f.panes = [pane('p-pm', { title: 'Hormesis Workspace PM', group: 'Lead', domainId: 'hw' }), pane('p-orch', { title: 'Orchestrator', group: 'Lead', domainId: 'hw' })]
    let d = decideAttention({ kind: 'question' }, 'p-pm', { detail: 'Ship 165 tonight or wait?' }, NOW)!
    expect(d.route).toMatchObject({ to: 'founder', rule: 'lead-question' })
    let out = await applyAttention(d, { severity: 'warn', title: 'x', ttlMs: 0 })
    expect(out.quiet).toBeUndefined(); expect(out.ttlMs).toBe(0)
    expect(out.actions!.map((a) => a.label)).toEqual(['Mute questions today (this project)', 'Send to Orchestrator'])
    // 409: "just typed there" is his own keys (lastHumanActedAt); lastHumanInputAt is every terminal write, reports included.
    f.sessions = [{ id: 's-p-pm', lastHumanInputAt: NOW - 60_000, lastHumanActedAt: NOW - 60_000 }]
    d = decideAttention({ kind: 'question' }, 'p-pm', { detail: 'Ship 165 tonight or wait?' }, NOW)!
    expect(d.route).toMatchObject({ to: 'board', rule: 'lead-in-conversation' })
    f.sessions = [{ id: 's-p-pm', lastHumanInputAt: NOW - 11 * 60_000, lastHumanActedAt: NOW - 11 * 60_000 }]
    expect(decideAttention({ kind: 'question' }, 'p-pm', {}, NOW)!.route.to).toBe('founder')
    f.sessions = [{ id: 's-p-pm', lastHumanInputAt: NOW - 13_000 }] // only a terminal report was written
    expect(decideAttention({ kind: 'question' }, 'p-pm', {}, NOW)!.route).toMatchObject({ to: 'founder', rule: 'lead-question' })
    expect(f.queued).toEqual([])
  })

  it('a direct-user pane counts as a lead; an explicit escalation stays human-bound with a Send-to-lead button; permissions and routine are untouched', async () => {
    f.panes = [pane('p-w', { title: 'Worker' }), pane('p-big', { title: 'BIG LEAD', group: 'Lead' })]
    f.relation = { 'pane:p-w': 'user' }
    expect(decideAttention({ kind: 'question' }, 'p-w', {}, NOW)!.route.rule).toBe('lead-question')
    f.relation = {}
    const esc = decideAttention({ kind: 'question', humanRequest: { basis: 'explicit-escalation', reason: 'x' } }, 'p-w', { detail: 'Deploy blocked' }, NOW)!
    expect(esc.route).toMatchObject({ to: 'founder', rule: 'escalation' })
    expect((await applyAttention(esc, { severity: 'warn', title: 'x', ttlMs: 0 })).actions!.map((a) => a.label)).toEqual(['Mute escalations today (this project)', 'Send to BIG LEAD'])
    expect(decideAttention({ kind: 'permission', humanRequest: { basis: 'native-permission', reason: 'x' } }, 'p-w', {}, NOW)!.route.to).toBe('founder')
    expect(decideAttention({ kind: 'routine' }, 'p-w', {}, NOW)).toBeNull()
    expect(decideAttention({ kind: 'failure' }, 'p-w', {}, NOW)).toBeNull()
  })

  it('an active mute puts even a lead\'s question on the board and says so', async () => {
    f.panes = [pane('p-pm', { title: 'PM', group: 'Lead', domainId: 'hw' })]
    f.mutes = [{ class: 'question', projectId: 'hw', until: NOW + 3_600_000 }]
    const d = decideAttention({ kind: 'question' }, 'p-pm', {}, NOW)!
    expect(d.route).toMatchObject({ to: 'board', rule: 'mute' })
    expect(d.route.why).toMatch(/you muted questions from this project until/)
  })

  it('ownership: the spawn chain wins over the project\'s most active lead; then the fleet chief; a lead pane owns nobody', () => {
    f.panes = [pane('p-w', { spawnedByPaneId: 'p-mid' }), pane('p-mid', { spawnedByPaneId: 'p-big' }), pane('p-big', { title: 'BIG LEAD', group: 'Lead', lastActivityMs: 1 }), pane('p-pm', { title: 'PROD Lead', group: 'Lead', lastActivityMs: 9 }), pane('p-f', { fleetId: 'F', fleetRole: 'worker' }), pane('p-chief', { fleetId: 'F', fleetRole: 'chief' })]
    expect(leadOfPane('p-w')).toMatchObject({ paneId: 'p-big', via: 'spawn-chain' })
    expect(leadOfPane('p-f')).toMatchObject({ paneId: 'p-chief', via: 'fleet-chief' })
    expect(leadOfPane('p-mid')).toMatchObject({ paneId: 'p-big', via: 'spawn-chain' })
    expect(leadOfPane('p-big')).toBeUndefined()
    f.panes = [pane('p-w'), pane('p-pm', { title: 'PROD Lead', group: 'Lead', lastActivityMs: 9 })]
    expect(leadOfPane('p-w')).toMatchObject({ paneId: 'p-pm', via: 'project-lead' })
    f.panes = [pane('p-w', { domainId: 'birdbite' }), pane('p-hw', { title: 'HW PM', group: 'Lead', domainId: 'hw' })]
    expect(leadOfPane('p-w')).toBeUndefined() // another project's lead is not this pane's lead
  })
})

describe('policy path: an openClaudePane-spawned worker\'s question → lead, not human (the root cause)', () => {
  it('notificationContext with ownership finds the lead where the graph chain finds nothing; quietAgentNotice quiets it; human-bound bases stay human', () => {
    f.panes = [pane('p-w', { title: 'Elena H.', spawnedByPaneId: 'p-big' }), pane('p-big', { title: 'BIG LEAD', group: 'Lead' })]
    const live = (id: string) => f.panes.some((p) => p.sessionId === id)
    const notice = { kind: 'question' as const, paneId: 'p-w', sessionId: 's-p-w', sourceEvent: 'claude-hook:stop' }
    const without = notificationContext(notice, [], live)
    expect(without.currentLeadSessionId).toBeUndefined()
    expect(intendedResponder(notice, without)).toEqual({ kind: 'unknown' })
    expect(quietAgentNotice(notice, without)).toBe(false) // today: the founder gets it
    const withOwner = notificationContext(notice, [], live, paneOwnership)
    expect(withOwner).toMatchObject({ currentLeadSessionId: 's-p-big', leadVia: 'spawn-chain', delegated: false })
    expect(intendedResponder(notice, withOwner)).toEqual({ kind: 'lead', sessionId: 's-p-big' })
    expect(quietAgentNotice(notice, withOwner)).toBe(true)
    // a lead that is not live is no lead; routine work is not quieted by ownership alone
    expect(notificationContext(notice, [], () => false, paneOwnership).currentLeadSessionId).toBeUndefined()
    expect(quietAgentNotice({ ...notice, kind: 'routine' }, notificationContext({ ...notice, kind: 'routine' }, [], live, paneOwnership), { 'pane:p-w': 'follow' })).toBe(false)
    // human-bound bases are never quieted by ownership
    for (const basis of ['native-permission', 'explicit-escalation', 'direct-user'] as const) {
      const n = { ...notice, kind: basis === 'native-permission' ? 'permission' as const : 'question' as const, humanRequest: { basis, reason: 'x' } }
      expect(intendedResponder(n, notificationContext(n, [], live, paneOwnership)).kind).toBe('human')
    }
  })
})
