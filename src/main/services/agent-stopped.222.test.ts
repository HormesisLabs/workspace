import { beforeEach, expect, it, vi } from 'vitest'

/**
 * 222 item 4: a pane whose agent stops mid-task raises a founder-visible item
 * ("<agent> stopped: <last line>"), not silence. Before this, an exited agent
 * was a 12-second toast with no agent notice (never on Home, gone before he
 * looked), and a terminal that exited outright said nothing at all.
 */

const h = vi.hoisted(() => ({ toasts: [] as any[], logs: [] as string[] }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: (m: string) => h.logs.push(m), warn: (m: string) => h.logs.push(m) }) }))
vi.mock('./toast', () => ({ pushToast: (t: unknown) => h.toasts.push(t) }))
vi.mock('./scrollback-journal', () => ({ readScrollback: async () => '' }))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => id === 'pty-nils' ? { tabId: 'tab-nils', leaf: { id: 'pane-nils', agentIdentity: { name: 'Nils L.' } } } : undefined,
  getTabDisplayName: () => 'Nils tab', getTabDomainId: () => 'birdbite',
} }))

import { lastReadableLine, raiseAgentStopped, HUMAN_STOP_GRACE_MS } from './agent-stopped'

beforeEach(() => { h.toasts = []; h.logs = [] })

const TAIL = '\x1b[2K\x1b[1G⏺ Running the v41 harness (21 rows)…\r\n\x1b[38;5;244m────────────────\x1b[0m\r\n> \x1b[7m \x1b[0m\r\n'

it('raises one sticky Needs-you item for the founder, naming the agent and — 237 — a plain reason, never the pane\'s last line', async () => {
  const id = await raiseAgentStopped({ sessionId: 'pty-nils', why: 'its terminal exited (code 1)', now: 10_000_000 }, { scrollback: async () => TAIL })
  expect(id).toBe('stopped:pty-nils')
  expect(h.toasts).toHaveLength(1)
  const t = h.toasts[0]
  expect(t.ttlMs).toBe(0)
  expect(t.quiet).toBeFalsy()
  expect(t.detail).toBe('Nils L. stopped: its terminal exited (code 1)') // 237 (QA-26): after an exit the last line is the shell prompt
  expect(t.source).toEqual({ tabId: 'tab-nils', domainId: 'birdbite' })
  // The standing that keeps it on Home and in the bell until the founder acts.
  expect(t.agentNotice).toMatchObject({ sessionId: 'pty-nils', paneId: 'pane-nils', incidentId: 'stopped:pty-nils', humanRequest: { basis: 'explicit-escalation' } })
  expect(h.logs.some(l => l.includes('[escalate] stopped:pty-nils received'))).toBe(true)
})

it('falls back to the reason when the pane left nothing readable', async () => {
  await raiseAgentStopped({ sessionId: 'pty-nils', why: 'the agent process is gone', now: 1 }, { scrollback: async () => '\x1b[2J\x1b[H' })
  expect(h.toasts[0].detail).toBe('Nils L. stopped: the agent process is gone')
})

it('not raised when the founder typed there just before (his /exit, his Ctrl-C)', async () => {
  const now = 10_000_000
  expect(await raiseAgentStopped({ sessionId: 'pty-nils', why: 'x', now, lastHumanTypedAt: now - 5_000 })).toBeUndefined()
  expect(h.toasts).toHaveLength(0)
  expect(await raiseAgentStopped({ sessionId: 'pty-nils', why: 'x', now, lastHumanTypedAt: now - HUMAN_STOP_GRACE_MS - 1 }, { scrollback: async () => '' })).toBe('stopped:pty-nils')
})

it('lastReadableLine strips escapes and box drawing and clips', () => {
  expect(lastReadableLine(TAIL)).toBe('⏺ Running the v41 harness (21 rows)…')
  expect(lastReadableLine('a'.repeat(300)).length).toBe(140)
})
