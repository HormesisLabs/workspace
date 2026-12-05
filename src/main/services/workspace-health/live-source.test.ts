import { registerParkedInteractionReader } from '../interaction-parked-reader'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  readAgentLastMessage: vi.fn(async () => ({ found: true, turnEnded: true, timestamp: 1234 })),
  agentOwnsForeground: vi.fn(async (pid: number) => pid === 100),
  resumeNeeds: vi.fn(async () => ({ ok: true, needs: [{ node: 'verify', reason: 'restart' }] })),
  /** The leaf's conversation now, when a test switched it after Health sampled the pane. */
  leafConversation: {} as Record<string, string>,
}))
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../pty-manager', () => ({ ptyManager: {} }))
vi.mock('../tab-store', () => ({ tabStore: { findPaneBySessionId: (id: string) => ({ tabId: 't', leaf: { id: `p-${id}`, sessionId: id, paneKind: 'claude', claudeSessionId: h.leafConversation[id] ?? `c-${id}`, cwd: '/w' } }) } }))
vi.mock('../agent-interactions', () => ({ interactions: () => ({}) }))
vi.mock('../toast', () => ({ notificationStats: () => null }))
vi.mock('../agent-graph/runner', () => ({ resumeNeeds: h.resumeNeeds }))
vi.mock('../claude-discovery', () => ({ agentOwnsForeground: h.agentOwnsForeground }))
vi.mock('../agent-last-message', () => ({ readAgentLastMessage: h.readAgentLastMessage }))
vi.mock('../conversation-tail', () => ({ resolveConversationPath: async () => __filename }))
vi.mock('../codex-discovery', () => ({}))

import { countPtmxInLsof, countTtyEntries, LiveHealthSource, toHealthInteractions, TRANSCRIPT_CACHE_MS, TRANSCRIPT_READS_PER_TICK } from './live-source'
import type { HealthPane, HealthSnapshot } from './invariants'
import { filterHealthReport } from './report'
import type { HealthReport } from '../../../shared/workspace-health'

describe('live source — parsing', () => {
  it('counts /dev/ptmx descriptors in lsof -Fn output', () => {
    const out = ['p49159', 'fcwd', 'n/', 'f31', 'n/dev/ptmx', 'f32', 'n/dev/ptmx', 'f33', 'n/dev/ttys004', 'f40', 'n/dev/ptmx'].join('\n')
    expect(countPtmxInLsof(out)).toBe(3)
  })

  it('counts machine-wide tty entries per platform', () => {
    expect(countTtyEntries(['ttys000', 'ttys511', 'ttyp0', 'ptmx', 'tty'], 'darwin')).toBe(2)
    expect(countTtyEntries(['0', '1', 'ptmx'], 'linux')).toBe(2)
  })

  it('maps the interaction ledger, marking handoffs a reply answered', () => {
    const base = { updatedAt: 1, status: 'delivered' as const, text: '', truncated: false }
    const rows = toHealthInteractions([
      { ...base, id: 'a', at: 1, kind: 'review', confirmation: 'unconfirmed', source: { sessionId: 's-lead', paneId: 'lead', title: 'Lead' }, target: { sessionId: 's1', paneId: 'p1', title: 'Ada' } },
      { ...base, id: 'b', at: 2, kind: 'reply', replyTo: 'a', source: { sessionId: 's1', paneId: 'p1', title: 'Ada' }, target: { sessionId: 's-lead', paneId: 'lead', title: 'Lead' } },
    ])
    expect(rows[0]).toMatchObject({ id: 'a', answered: true, confirmation: 'unconfirmed', sourceKey: 'lead', target: { paneId: 'p1', title: 'Ada' } })
    expect(rows[1].answered).toBe(false)
  })
})

describe('live source — enrichment', () => {
  const pane = (sessionId: string): HealthPane => ({ paneId: `p-${sessionId}`, sessionId, tabId: 't', projectId: null, group: null, title: sessionId, kind: 'claude', state: 'starting', suspended: false, conversationId: `c-${sessionId}`, spawnedAt: 0, agentStartedAt: 0, lastAgentOutputAt: 0, lastHumanInputAt: 0, blockedSince: null, stateSince: null })

  it('501: retains a detected stop between bounded scan turns, then clears it on a newer transcript', async () => {
    const source = new LiveHealthSource(), stop = { kind: 'model', model: 'Fable', at: 1234 }
    const snapshot = (now: number): HealthSnapshot => ({ now, bootAt: 0, panes: [pane('limited')], runs: [], interactions: [], terminals: null, notifications: null })
    h.readAgentLastMessage.mockResolvedValueOnce({ found: true, turnEnded: true, timestamp: 1234, limitStop: stop } as never)
    const first = snapshot(10000)
    await source.enrich(first, { foreground: [], transcript: ['limited'], resumeRuns: [] })
    const unscanned = snapshot(20000)
    await source.enrich(unscanned, { foreground: [], transcript: [], resumeRuns: [] })
    expect(unscanned.panes[0].transcript?.limitStop).toEqual(stop)
    const recovered = snapshot(10000 + TRANSCRIPT_CACHE_MS + 1)
    await source.enrich(recovered, { foreground: [], transcript: ['limited'], resumeRuns: [] })
    expect(recovered.panes[0].transcript?.limitStop).toBeUndefined()
    h.readAgentLastMessage.mockClear()
  })

  it('K1 r4 (Codex review r2 item 1): a transcript names the conversation it was read from, fresh, cached, and kept between scans', async () => {
    const source = new LiveHealthSource(), loginError = { reason: 'time-limit', at: 10 }
    // Sampled in c-sw; the same PTY switched to B before the read.
    const snapshot = (now: number): HealthSnapshot => ({ now, bootAt: 0, panes: [pane('sw')], runs: [], interactions: [], terminals: null, notifications: null })
    h.leafConversation.sw = 'B'
    h.readAgentLastMessage.mockResolvedValue({ found: true, turnEnded: true, timestamp: 1234, loginError } as never)
    try {
      const fresh = snapshot(50_000)
      await source.enrich(fresh, { foreground: [], transcript: ['sw'], resumeRuns: [] })
      expect(fresh.panes[0].conversationId).toBe('c-sw')
      expect(fresh.panes[0].transcript).toMatchObject({ conversationId: 'B', loginError })
      const cached = snapshot(50_001)
      await source.enrich(cached, { foreground: [], transcript: ['sw'], resumeRuns: [] })
      expect(h.readAgentLastMessage).toHaveBeenCalledTimes(1)
      expect(cached.panes[0].transcript).toMatchObject({ conversationId: 'B' })
      const unscanned = snapshot(50_002)
      await source.enrich(unscanned, { foreground: [], transcript: [], resumeRuns: [] })
      expect(unscanned.panes[0].transcript).toMatchObject({ conversationId: 'B', loginError })
    } finally {
      delete h.leafConversation.sw
      h.readAgentLastMessage.mockReset()
      h.readAgentLastMessage.mockImplementation(async () => ({ found: true, turnEnded: true, timestamp: 1234 }))
    }
  })

  it('does only what the plan asks, and caps fresh transcript reads per tick with a short cache', async () => {
    const source = new LiveHealthSource()
    ;(source as unknown as { pids: Map<string, unknown> }).pids = new Map([['a', { pid: 100, kind: 'claude' }], ['b', { pid: 200, kind: 'claude' }]])
    const ids = Array.from({ length: TRANSCRIPT_READS_PER_TICK + 5 }, (_, i) => `s${i}`)
    const snap = { now: 1_000_000, bootAt: 0, panes: [pane('a'), pane('b'), ...ids.map(pane)], runs: [], interactions: [], terminals: null, notifications: null } as HealthSnapshot
    await source.enrich(snap, { foreground: ['a', 'b'], transcript: ids, resumeRuns: ['r1'] })
    expect(snap.panes.find((p) => p.sessionId === 'a')?.ownsForeground).toBe(true)
    expect(snap.panes.find((p) => p.sessionId === 'b')?.ownsForeground).toBe(false)
    expect(h.readAgentLastMessage).toHaveBeenCalledTimes(TRANSCRIPT_READS_PER_TICK)
    expect(snap.panes.find((p) => p.sessionId === 's0')?.transcript).toMatchObject({ turnEnded: true, lastAt: 1234 })
    expect(snap.panes.find((p) => p.sessionId === `s${TRANSCRIPT_READS_PER_TICK}`)?.transcript).toBeUndefined()
    expect(snap.resumeNeeds).toEqual({ r1: [{ node: 'verify', reason: 'restart' }] })

    // Next tick: cached answers are reused, only the remainder is read.
    h.readAgentLastMessage.mockClear()
    const next = { ...snap, now: snap.now + 60_000, panes: snap.panes.map((p) => ({ ...p, transcript: undefined })) }
    await source.enrich(next, { foreground: [], transcript: ids, resumeRuns: [] })
    expect(h.readAgentLastMessage).toHaveBeenCalledTimes(5)
    expect(next.panes.every((p) => !ids.includes(p.sessionId) || p.transcript)).toBe(true)

    // After the cache window they are read again.
    h.readAgentLastMessage.mockClear()
    await source.enrich({ ...next, now: next.now + TRANSCRIPT_CACHE_MS }, { foreground: [], transcript: ids.slice(0, 3), resumeRuns: [] })
    expect(h.readAgentLastMessage).toHaveBeenCalledTimes(3)
  })
})

describe('no heavy work on a hot thread', () => {
  it('workspace-health main code never blocks the event loop (no sync subprocess or sync fs)', () => {
    const dir = __dirname
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const src = readFileSync(join(dir, file), 'utf8')
      expect(src, file).not.toMatch(/\b(execSync|execFileSync|spawnSync|readFileSync|readdirSync|statSync|writeFileSync)\b/)
    }
  })

  it('the renderer store holds a pushed report and never evaluates or polls', () => {
    const store = readFileSync(join(__dirname, '../../../renderer/stores/workspaceHealth.ts'), 'utf8')
    expect(store).toContain('onUpdated')
    expect(store).not.toMatch(/setInterval|evaluateInvariants|invariants'/)
  })
})

describe('report filter for tool results', () => {
  const report: HealthReport = {
    evaluatedAt: 1000, durationMs: 5, status: 'red', counts: { red: 1, amber: 1 }, sourceErrors: [], dismissed: 0,
    findings: [
      { id: 'terminal-budget:ptmx-budget:app', invariant: 'terminal-budget', code: 'ptmx-budget', severity: 'red', title: 'Terminals 495 of 511 in use (97%)', detail: '', evidence: [], subject: {}, since: 1000 - 120_000, firstSeenAt: 1000, lastSeenAt: 1000,
        actions: [{ id: 'archive-idle', kind: 'archive-idle', label: 'Archive idle panes', mutates: true }, { id: 'restart-app', kind: 'restart-app', label: 'Restart Workspace', mutates: true, humanOnly: true }] },
      { id: 'handoff:input-failed:i1', invariant: 'handoff', code: 'input-failed', severity: 'amber', title: 'failed', detail: '', evidence: [], subject: {}, since: 1000, firstSeenAt: 1000, lastSeenAt: 1000, actions: [] },
    ],
  }

  it('filters by severity and invariant, and renders one line per finding in compact mode', () => {
    expect(filterHealthReport(report, { severity: 'amber' })).toMatchObject({ findings: [{ id: 'handoff:input-failed:i1' }] })
    expect(filterHealthReport(report, { invariant: 'terminal-budget,stuck-state' })).toMatchObject({ findings: [{ code: 'ptmx-budget' }] })
    const compact = filterHealthReport(report, { compact: true }, 1000) as { findings: string[] }
    expect(compact.findings[0]).toBe('red | terminal-budget | 2m | terminal-budget:ptmx-budget:app | Terminals 495 of 511 in use (97%) | archive-idle: Archive idle panes*, restart-app: Restart Workspace* (human only)')
  })
})

it('uses the registered exact parked projection when building health interactions', () => {
  const item = { id: 'a', at: 1, updatedAt: 1, status: 'pending' as const, kind: 'review' as const, text: '', truncated: false, source: { sessionId: 'lead', title: 'Lead' }, target: { sessionId: 'worker', title: 'Worker' } }
  registerParkedInteractionReader(items => items.map(i => i.id === 'a' ? { ...i, parked: { inboxItemId: 'exact', queuePosition: 1, draft: true, reason: 'human draft' } } : i))
  try { expect(toHealthInteractions([item])[0].parked).toMatchObject({ draft: true, reason: 'human draft' }) }
  finally { registerParkedInteractionReader(items => items) }
  expect(toHealthInteractions([item])[0].parked).toBeUndefined()
})
