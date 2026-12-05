import { describe, it, expect, vi, beforeEach } from 'vitest'

/** 416: a worker's question in a project with NO lead is held by nobody: it reaches the founder as a real Needs-you row
 *  (pending, addressed to him), never a quiet board item that left its pane a hand with no row. Same mocks as
 *  attention-host.test.ts. */

const f = { panes: [] as any[], sessions: [] as any[], mutes: [] as any[], queued: [] as Array<{ sessionId: string; text: string; source?: string }>, relation: {} as Record<string, 'user'> }
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => f.panes, findPaneBySessionId: (id: string) => { const p = f.panes.find((x) => x.sessionId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, paneKind: 'claude', sessionId: p.sessionId } } : undefined }, findPaneById: (id: string) => { const p = f.panes.find((x) => x.paneId === id); return p ? { tabId: p.tabId, leaf: { id: p.paneId, sessionId: p.sessionId } } : undefined } } }))
vi.mock('./pty-manager', () => ({ ptyManager: { listSessions: () => f.sessions, queueInput: (sessionId: string, text: string, meta?: { source?: string }) => { f.queued.push({ sessionId, text, source: meta?.source }); return { decided: Promise.resolve({ parked: false }), delivery: Promise.resolve({ typed: true, method: 'typed' }) } } } }))
vi.mock('./settings', () => ({ getAttentionMutesSync: () => f.mutes, setAttentionMutes: async (m: any[]) => { f.mutes = m }, getNotificationPrefsSync: () => ({ agentRelationships: f.relation }) }))
vi.mock('./toast-actions', () => ({ registerToastActionPrefix: () => () => {} }))

import { applyAttention, decideAttention } from './attention-host'

const pane = (paneId: string, over: Partial<{ title: string; group: string | null; domainId: string; lastActivityMs: number; sessionId: string; agentIdentity: any; spawnedByPaneId: string; fleetId: string; fleetRole: 'chief' | 'worker' }> = {}) => ({ tabId: `t-${paneId}`, paneId, sessionId: over.sessionId ?? `s-${paneId}`, kind: 'claude', displayName: over.title ?? paneId, title: over.title ?? paneId, tabTitle: paneId, group: over.group ?? null, domainId: over.domainId ?? 'birdbite', lastActivityMs: over.lastActivityMs ?? 1, agentIdentity: over.agentIdentity, cwd: '/x', claudeSessionId: null, codexSessionId: null, tabColorId: null, spawnedByPaneId: over.spawnedByPaneId, fleetId: over.fleetId, fleetRole: over.fleetRole })
const NOW = 1_800_000_000_000

describe('416: a question held by nobody reaches the founder', () => {
  beforeEach(() => { f.panes = []; f.sessions = []; f.mutes = []; f.queued = []; f.relation = {} })

  it('a worker in a project with no lead: the route stays the board\'s, the toast is his ask (not quiet, sticky)', async () => {
    f.panes = [pane('p-w', { title: 'Lone worker', domainId: 'solo' })]
    const notice = { kind: 'question' as const, sessionId: 's-p-w', paneId: 'p-w' }
    const d = decideAttention(notice, 'p-w', { detail: 'Which bucket should the export go to?' }, NOW)!
    expect(d.route).toMatchObject({ to: 'board', rule: 'worker-question-no-lead' })
    const out = await applyAttention(d, { severity: 'warn', title: 'Lone worker asks', detail: 'Which bucket should the export go to?', ttlMs: 0 })
    expect(out.quiet).toBeUndefined()
    expect(out.ttlMs).toBe(0)
    expect(out.attention).toMatchObject({ to: 'board', rule: 'worker-question-no-lead' })
    expect(f.queued).toEqual([])
  })

  it('unchanged: a question the founder muted, or typed under, stays a quiet board item', async () => {
    f.panes = [pane('p-pm', { title: 'Orchestrator', group: 'Lead' })]
    f.sessions = [{ id: 's-p-pm', lastHumanInputAt: NOW - 60_000, lastHumanActedAt: NOW - 60_000 }]
    const d = decideAttention({ kind: 'question' }, 'p-pm', { detail: 'Ship 165 tonight or wait?' }, NOW)!
    expect(d.route).toMatchObject({ to: 'board', rule: 'lead-in-conversation' })
    const out = await applyAttention(d, { severity: 'warn', title: 'x', ttlMs: 0 })
    expect(out.quiet).toBe(true); expect(out.ttlMs).toBe(20_000)
  })
})
